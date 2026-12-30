import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import AgentRegistry from '@deepseek-ai/dsh-agent'
import AgentLoop from '@deepseek-ai/dsh-agent-loop'
import LlmRuntime, {
  createUserMessage,
  type GenerateOptions,
  LlmAdapter,
  type StreamChunk,
} from '@deepseek-ai/dsh-llm'
import ScheduleService from '@deepseek-ai/dsh-schedule'
import { checkSessionLog, type SessionHeader, type SessionId } from '@deepseek-ai/dsh-session'
import type {
  SessionData,
  SessionDataCreateOptions,
  SessionDataReadOptions,
  SessionDataWriteOptions,
} from '@deepseek-ai/dsh-session-data'
import {
  ArraySessionData,
  appendInheritedSeedMarker,
  SessionDataService,
} from '@deepseek-ai/dsh-session-data'
import { SessionPersistenceNotFoundError } from '@deepseek-ai/dsh-session-persistence'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import SessionStore from '@deepseek-ai/dsh-session-store'
import {
  type KvUnit,
  type KvUnitDescriptor,
  Storage,
  type StorageBackend,
  storageBackendServiceKey,
} from '@deepseek-ai/dsh-storage'
import * as StorageDomain from '@deepseek-ai/dsh-storage-domain'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import * as NativeToolRegistry from '@deepseek-ai/dsh-tool-registry-native'
import ToolRuntime from '@deepseek-ai/dsh-tools'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  type AutomationPlacementRuntime,
  installAutomationPlacement,
  type PlacementLeadershipSnapshot,
} from '../../src/host/automation-placement.js'

const tempDirs: string[] = []
const contexts: Context[] = []
const adapters: TestAdapter[] = []

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-placement-integration-'))
  tempDirs.push(dir)
  return dir
}

afterEach(async () => {
  for (const adapter of adapters.splice(0)) adapter.abort()
  for (const ctx of contexts.splice(0)) {
    await ctx.fiber.dispose().catch(() => undefined)
  }
  vi.useRealTimers()
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

class TestAdapter extends LlmAdapter {
  readonly requests: GenerateOptions[] = []
  private readonly holds: { promise: Promise<void>; release: () => void }[] = []

  holdNext(): () => void {
    let release: () => void = () => undefined
    const promise = new Promise<void>((resolve) => {
      release = resolve
    })
    this.holds.push({ promise, release })
    return release
  }

  abort(): void {
    for (const hold of this.holds.splice(0)) hold.release()
  }

  async *stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
    this.requests.push(options)
    const hold = this.holds.shift()
    if (hold !== undefined) await hold.promise
    yield { type: 'block-start', index: 0, blockType: 'text' }
    yield { type: 'text-delta', index: 0, text: 'OK' }
    yield { type: 'block-end', index: 0, block: { type: 'text', text: 'OK' } }
    yield { type: 'usage', usage: { inputTokens: 1, outputTokens: 1 } }
    yield { type: 'finish', reason: { kind: 'stop' } }
  }
}

class MemorySessionDataService extends SessionDataService {
  protected override createData(
    header: SessionHeader,
    options: SessionDataCreateOptions,
  ): Promise<SessionData> {
    return Promise.resolve().then(() => {
      const log = checkSessionLog(
        header.id,
        header,
        options.seed,
        options.inheritedEventCount,
        'snapshot',
      )
      if (options.parentSource !== undefined) appendInheritedSeedMarker(log)
      return new ArraySessionData(log, this)
    })
  }

  open(id: SessionId, _options: SessionDataWriteOptions | SessionDataReadOptions): Promise<never> {
    return Promise.resolve().then(() => {
      this.assertLive(id)
      throw new SessionPersistenceNotFoundError(id)
    })
  }
}

class MemoryStorageBackend implements StorageBackend {
  private readonly units = new Map<string, MemoryStorageUnit>()
  private closed = false

  readonly kv = {
    open: async (descriptor: KvUnitDescriptor): Promise<KvUnit> => {
      if (this.closed) throw new Error('memory storage backend is closed')
      if (this.units.has(descriptor.name)) {
        throw new Error(`unit '${descriptor.name}' is already open`)
      }
      const unit = new MemoryStorageUnit(descriptor, () => this.units.delete(descriptor.name))
      this.units.set(descriptor.name, unit)
      return unit
    },
  }

  async close(): Promise<void> {
    this.closed = true
    for (const unit of this.units.values()) await unit.close()
  }
}

class MemoryStorageUnit implements KvUnit {
  private tables: Record<string, Record<string, unknown>>
  private global: unknown = null
  private closed = false

  constructor(
    descriptor: KvUnitDescriptor,
    private readonly onClose: () => void,
  ) {
    this.tables = Object.fromEntries(descriptor.tables.map((table) => [table, {}]))
  }

  async loadAll() {
    this.assertOpen()
    return structuredClone({ tables: this.tables, global: this.global })
  }

  async putRecord(table: string, key: string, value: unknown): Promise<void> {
    this.assertOpen()
    this.table(table)[key] = structuredClone(value)
  }

  async deleteRecord(table: string, key: string): Promise<void> {
    this.assertOpen()
    delete this.table(table)[key]
  }

  async deleteRecords(table: string, keys: readonly string[]): Promise<void> {
    this.assertOpen()
    for (const key of keys) delete this.table(table)[key]
  }

  async setGlobal(value: unknown): Promise<void> {
    this.assertOpen()
    this.global = structuredClone(value)
  }

  async close(): Promise<void> {
    if (this.closed) return
    this.closed = true
    this.onClose()
  }

  private table(name: string): Record<string, unknown> {
    const table = this.tables[name]
    if (table === undefined) throw new Error(`unknown memory storage table '${name}'`)
    return table
  }

  private assertOpen(): void {
    if (this.closed) throw new Error('memory storage unit is closed')
  }
}

interface ScheduleView {
  readonly id: string
  readonly scheduledAt: string
  readonly status: string
  readonly target: { readonly kind: string; readonly sessionId?: string }
  readonly lastDelivery?: {
    readonly messageId: string
    readonly scheduledAt: string
    readonly targetSessionId: string
    readonly deliveredAt: string
  }
}

interface ScheduleClient {
  create(
    request: Record<string, unknown>,
    actorSessionId?: SessionId,
  ): Promise<{ readonly id: string }>
  run(input: { readonly id: string }): Promise<unknown>
  submit(id: string, candidate: { readonly text: string }): Promise<void>
  view(input: { readonly id: string }): Promise<ScheduleView>
}

function scheduleOf(ctx: Context): ScheduleClient {
  return ctx.get('schedule') as unknown as ScheduleClient
}

async function installPlacementPlugin(
  ctx: Context,
  stateDir: string,
  isActiveLeader: () => boolean,
  getLeadershipSnapshot?: () => PlacementLeadershipSnapshot,
) {
  let runtime: AutomationPlacementRuntime | undefined
  const fiber = ctx.plugin(
    {
      name: 'test-automation-placement',
      apply(pluginCtx: Context, _config: Record<string, never>) {
        runtime = installAutomationPlacement(pluginCtx as never, {
          stateDir,
          isActiveLeader,
          ...(getLeadershipSnapshot === undefined ? {} : { getLeadershipSnapshot }),
          warn: () => undefined,
        })
      },
    },
    {},
  )
  for (let attempt = 0; attempt < 100 && runtime === undefined; attempt += 1) {
    await Promise.resolve()
  }
  if (runtime === undefined) throw new Error('automation placement plugin did not apply')
  return { fiber, runtime }
}

async function mountHost(
  dir: string,
  isActiveLeader: () => boolean,
  getLeadershipSnapshot?: () => PlacementLeadershipSnapshot,
) {
  const ctx = new Context()
  contexts.push(ctx)
  await ctx.plugin(LlmRuntime)
  await ctx.plugin(SessionStore)
  await ctx.plugin(MemorySessionDataService)
  await ctx.plugin(SessionProjectionRegistry)
  await ctx.plugin(SystemPrompt, {})
  await ctx.plugin(ToolRuntime)
  await ctx.plugin(NativeToolRegistry)
  await ctx.plugin(AgentRegistry)
  await ctx.plugin(AgentLoop, {})
  ;(ctx as unknown as { on(name: string, listener: () => Promise<boolean>): unknown }).on(
    'session/flush',
    async () => true,
  )
  const adapter = new TestAdapter()
  adapters.push(adapter)
  ctx.llm.registerAdapter(['test'], adapter)
  await ctx.plugin(Storage)
  await ctx.plugin(
    {
      name: 'test-memory-storage',
      inject: ['storage'],
      apply(pluginCtx: Context, _config: Record<string, never>) {
        const backend = new MemoryStorageBackend()
        const unregister = pluginCtx.storage.backend.register('memory', backend)
        pluginCtx.effect(() => async () => {
          unregister()
          await backend.close()
        })
        pluginCtx.provide(storageBackendServiceKey('memory'), backend)
      },
    },
    {},
  )
  await ctx.plugin(StorageDomain, { backend: 'memory' })

  const controller = {
    async create(request: {
      readonly sessionId: SessionId
      readonly cwd?: string
      readonly workspaceId?: string
      readonly agentPreset?: string
    }) {
      await ctx.agents.create({
        sessionId: request.sessionId,
        agentOptions: { provider: 'test', model: 'test' },
      })
    },
    async resolveAgent(sessionId: SessionId) {
      const agent = ctx.agents.get(sessionId)
      return agent === undefined
        ? { error: new SessionPersistenceNotFoundError(sessionId) }
        : { agent }
    },
  }
  ;(ctx.provide as unknown as (name: string, value: unknown) => unknown)(
    'sessionController',
    controller,
  )
  ;(ctx.provide as unknown as (name: string, value: unknown) => unknown)('sessionPersistence', {
    async stat() {
      return undefined
    },
  })
  await ctx.plugin(ScheduleService, {})
  const placementDir = join(dir, 'placement')
  const mounted = await installPlacementPlugin(
    ctx,
    placementDir,
    isActiveLeader,
    getLeadershipSnapshot,
  )
  return {
    ctx,
    adapter,
    schedule: scheduleOf(ctx),
    placementDir,
    fiber: mounted.fiber,
    placement: mounted.runtime,
  }
}

async function createMarkedSessionTask(
  schedule: ScheduleClient,
  placement: AutomationPlacementRuntime,
  sessionId: SessionId,
  title: string,
  prompt: string,
  timing: Record<string, unknown>,
): Promise<{ readonly id: string }> {
  const task = await schedule.create(
    {
      title,
      prompt,
      timing,
      target: { kind: 'session', sessionId },
    },
    sessionId,
  )
  await placement.service.setLeaderOnly(task.id)
  return task
}

async function waitUntil(predicate: () => boolean | Promise<boolean>): Promise<void> {
  for (let attempt = 0; attempt < 1000; attempt += 1) {
    if (await predicate()) return
    await new Promise((resolve) => setImmediate(resolve))
  }
  throw new Error('condition was not reached')
}

async function settleAgents(ctx: Context): Promise<void> {
  for (let attempt = 0; attempt < 20; attempt += 1) {
    const agents = ctx.agents.list()
    await Promise.all(agents.map((agent) => agent.whenIdle()))
    if (ctx.agents.list().every((agent) => agent.status === 'idle')) return
  }
  throw new Error('agents did not become idle')
}

function modelText(request: GenerateOptions): string {
  return JSON.stringify(request.messages)
}

function sessionUserMessagesJson(agent: ReturnType<Context['agents']['list']>[number]): string {
  return JSON.stringify(
    agent.session.snapshotEvents().filter((event) => event.type === 'user/message'),
  )
}

function sessionEventCount(
  agent: ReturnType<Context['agents']['list']>[number],
  type: string,
): number {
  return agent.session.snapshotEvents().filter((event) => event.type === type).length
}

describe('automation placement with real DSH Agent, Session, and Schedule', () => {
  it('delivers Run now on the leader and suppresses it on a follower', async () => {
    const dir = tempDir()
    let leader = true
    const { ctx, adapter, placement, schedule } = await mountHost(dir, () => leader)
    const leaderTask = await placement.service.createLeaderTask({
      title: 'Leader run now',
      prompt: 'RUN_NOW_LEADER_PROMPT',
      timing: { kind: 'every', every_seconds: 60 },
    })
    const leaderBefore = await schedule.view({ id: leaderTask.id })
    await schedule.run({ id: leaderTask.id })
    await waitUntil(() => adapter.requests.length === 1)
    await settleAgents(ctx)
    const leaderView = await schedule.view({ id: leaderTask.id })
    expect(leaderView.lastDelivery).toBeDefined()
    expect(leaderView.scheduledAt).toBe(leaderBefore.scheduledAt)
    const leaderAgent = ctx.agents.get(leaderView.target.sessionId as SessionId)
    expect(leaderAgent).toBeDefined()
    if (leaderAgent === undefined) return
    expect(sessionEventCount(leaderAgent, 'user/message')).toBeGreaterThan(0)
    expect(sessionEventCount(leaderAgent, 'step/start')).toBeGreaterThan(0)
    expect(modelText(adapter.requests[0] as GenerateOptions)).toContain('RUN_NOW_LEADER_PROMPT')

    leader = false
    const followerTask = await placement.service.createLeaderTask({
      title: 'Follower run now',
      prompt: 'RUN_NOW_FOLLOWER_PROMPT',
      timing: { kind: 'every', every_seconds: 60 },
    })
    const followerBefore = await schedule.view({ id: followerTask.id })
    await schedule.run({ id: followerTask.id })
    await settleAgents(ctx)
    await waitUntil(() => ctx.agents.list().length === 2)
    const followerView = await schedule.view({ id: followerTask.id })
    expect(followerView.lastDelivery).toBeDefined()
    expect(followerView.scheduledAt).toBe(followerBefore.scheduledAt)
    const followerAgent = ctx.agents.get(followerView.target.sessionId as SessionId)
    expect(followerAgent).toBeDefined()
    if (followerAgent === undefined) return
    expect(sessionEventCount(followerAgent, 'user/message')).toBe(0)
    expect(sessionEventCount(followerAgent, 'step/start')).toBe(0)
    expect(adapter.requests).toHaveLength(1)
  })

  it('runs timed recurring deliveries on the leader and advances receipts after suppression on a follower', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    const dir = tempDir()
    let leader = true
    const { ctx, adapter, placement, schedule } = await mountHost(dir, () => leader)
    const taskA = await placement.service.createLeaderTask({
      title: 'Timed A',
      prompt: 'TIMED_PROMPT_A',
      timing: { kind: 'every', every_seconds: 60 },
    })
    const taskB = await placement.service.createLeaderTask({
      title: 'Timed B',
      prompt: 'TIMED_PROMPT_B',
      timing: { kind: 'every', every_seconds: 60 },
    })
    const initialA = await schedule.view({ id: taskA.id })
    const initialB = await schedule.view({ id: taskB.id })
    await vi.advanceTimersByTimeAsync(60_500)
    await waitUntil(() => adapter.requests.length === 2)
    await settleAgents(ctx)
    expect(ctx.agents.list()).toHaveLength(2)
    const afterLeaderA = await schedule.view({ id: taskA.id })
    const afterLeaderB = await schedule.view({ id: taskB.id })
    expect(afterLeaderA.lastDelivery).toBeDefined()
    expect(afterLeaderB.lastDelivery).toBeDefined()
    expect(Date.parse(afterLeaderA.scheduledAt) - Date.parse(initialA.scheduledAt)).toBe(60_000)
    expect(Date.parse(afterLeaderB.scheduledAt) - Date.parse(initialB.scheduledAt)).toBe(60_000)
    expect(modelText(adapter.requests[0] as GenerateOptions)).toMatch(/TIMED_PROMPT_[AB]/)
    expect(modelText(adapter.requests[1] as GenerateOptions)).toMatch(/TIMED_PROMPT_[AB]/)

    const agents = ctx.agents.list()
    const userCounts = agents.map((agent) => sessionEventCount(agent, 'user/message'))
    const stepCounts = agents.map((agent) => sessionEventCount(agent, 'step/start'))
    leader = false
    await vi.advanceTimersByTimeAsync(60_500)
    await waitUntil(async () => {
      const nextA = await schedule.view({ id: taskA.id })
      const nextB = await schedule.view({ id: taskB.id })
      return (
        nextA.scheduledAt !== afterLeaderA.scheduledAt &&
        nextB.scheduledAt !== afterLeaderB.scheduledAt
      )
    })
    await settleAgents(ctx)
    expect(adapter.requests).toHaveLength(2)
    const afterFollowerA = await schedule.view({ id: taskA.id })
    const afterFollowerB = await schedule.view({ id: taskB.id })
    expect(Date.parse(afterFollowerA.scheduledAt)).toBe(
      Date.parse(afterLeaderA.scheduledAt) + 60_000,
    )
    expect(Date.parse(afterFollowerB.scheduledAt)).toBe(
      Date.parse(afterLeaderB.scheduledAt) + 60_000,
    )
    expect(afterFollowerA.lastDelivery?.deliveredAt).not.toBe(
      afterLeaderA.lastDelivery?.deliveredAt,
    )
    expect(afterFollowerB.lastDelivery?.deliveredAt).not.toBe(
      afterLeaderB.lastDelivery?.deliveredAt,
    )
    expect(ctx.agents.list().map((agent) => sessionEventCount(agent, 'user/message'))).toEqual(
      userCounts,
    )
    expect(ctx.agents.list().map((agent) => sessionEventCount(agent, 'step/start'))).toEqual(
      stepCounts,
    )
  })

  it('suppresses submit on a follower and preserves its observation on the leader', async () => {
    const dir = tempDir()
    let leader = false
    const { ctx, adapter, placement, schedule } = await mountHost(dir, () => leader)
    const followerTask = await placement.service.createLeaderTask({
      title: 'Follower submit',
      prompt: 'SUBMIT_FOLLOWER_PROMPT',
      timing: { kind: 'every', every_seconds: 60 },
    })
    await schedule.submit(followerTask.id, { text: 'FOLLOWER_OBSERVATION' })
    await settleAgents(ctx)
    const followerView = await schedule.view({ id: followerTask.id })
    expect(followerView.lastDelivery).toBeDefined()
    const followerAgent = ctx.agents.get(followerView.target.sessionId as SessionId)
    expect(followerAgent).toBeDefined()
    if (followerAgent === undefined) return
    expect(sessionEventCount(followerAgent, 'user/message')).toBe(0)
    expect(sessionEventCount(followerAgent, 'step/start')).toBe(0)
    expect(adapter.requests).toHaveLength(0)

    leader = true
    const leaderTask = await placement.service.createLeaderTask({
      title: 'Leader submit',
      prompt: 'SUBMIT_LEADER_PROMPT',
      timing: { kind: 'every', every_seconds: 60 },
    })
    await schedule.submit(leaderTask.id, { text: 'LEADER_OBSERVATION' })
    await waitUntil(() => adapter.requests.length === 1)
    await settleAgents(ctx)
    expect(modelText(adapter.requests[0] as GenerateOptions)).toContain('LEADER_OBSERVATION')
    expect(modelText(adapter.requests[0] as GenerateOptions)).toContain('SUBMIT_LEADER_PROMPT')
    const leaderView = await schedule.view({ id: leaderTask.id })
    expect(leaderView.lastDelivery).toBeDefined()
  })

  it('rewrites a timed mixed batch on a follower and passes it whole on the leader', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    const dir = tempDir()
    let leader = false
    const { ctx, adapter, placement, schedule } = await mountHost(dir, () => leader)
    const sessionId = 'mixed-session' as SessionId
    await ctx.agents.create({
      sessionId,
      agentOptions: { provider: 'test', model: 'test' },
    })
    const leaderTask = await schedule.create(
      {
        title: 'Leader batch',
        prompt: 'LEADER_BATCH_PROMPT',
        timing: { kind: 'every', every_seconds: 60 },
        target: { kind: 'session', sessionId },
      },
      sessionId,
    )
    const ordinaryTask = await schedule.create(
      {
        title: 'Ordinary batch',
        prompt: 'ORDINARY_BATCH_PROMPT',
        timing: { kind: 'every', every_seconds: 60 },
        target: { kind: 'session', sessionId },
      },
      sessionId,
    )
    await placement.service.setLeaderOnly(leaderTask.id)
    const initialLeader = await schedule.view({ id: leaderTask.id })
    const initialOrdinary = await schedule.view({ id: ordinaryTask.id })
    await vi.advanceTimersByTimeAsync(60_500)
    await waitUntil(() => adapter.requests.length === 1)
    await settleAgents(ctx)
    expect(modelText(adapter.requests[0] as GenerateOptions)).toContain('ORDINARY_BATCH_PROMPT')
    expect(modelText(adapter.requests[0] as GenerateOptions)).not.toContain('LEADER_BATCH_PROMPT')
    const agent = ctx.agents.get(sessionId)
    expect(agent).toBeDefined()
    if (agent === undefined) return
    expect(sessionUserMessagesJson(agent)).toContain('ORDINARY_BATCH_PROMPT')
    expect(sessionUserMessagesJson(agent)).not.toContain('LEADER_BATCH_PROMPT')
    const followerLeaderView = await schedule.view({ id: leaderTask.id })
    const followerOrdinaryView = await schedule.view({ id: ordinaryTask.id })
    expect(followerLeaderView.lastDelivery?.messageId).toBe(
      followerOrdinaryView.lastDelivery?.messageId,
    )
    expect(Date.parse(followerLeaderView.scheduledAt) - Date.parse(initialLeader.scheduledAt)).toBe(
      60_000,
    )
    expect(
      Date.parse(followerOrdinaryView.scheduledAt) - Date.parse(initialOrdinary.scheduledAt),
    ).toBe(60_000)

    leader = true
    await vi.advanceTimersByTimeAsync(60_500)
    await waitUntil(() => adapter.requests.length === 2)
    await settleAgents(ctx)
    expect(modelText(adapter.requests[1] as GenerateOptions)).toContain('ORDINARY_BATCH_PROMPT')
    expect(modelText(adapter.requests[1] as GenerateOptions)).toContain('LEADER_BATCH_PROMPT')
  })

  it('continues a queued ordinary message after a suppressed reminder in a busy real Session', async () => {
    const dir = tempDir()
    const { ctx, adapter, placement, schedule } = await mountHost(dir, () => false)
    const sessionId = 'busy-session' as SessionId
    const { agent } = await ctx.agents.create({
      sessionId,
      agentOptions: { provider: 'test', model: 'test' },
    })
    const releaseHold = adapter.holdNext()
    agent.followup(
      createUserMessage({
        content: [{ type: 'text', text: 'BUSY_TURN_PROMPT' }],
        source: { kind: 'user' },
      }),
    )
    await waitUntil(() => adapter.requests.length === 1)
    const task = await schedule.create(
      {
        title: 'Queued leader task',
        prompt: 'SUPPRESSED_QUEUED_PROMPT',
        timing: { kind: 'every', every_seconds: 60 },
        target: { kind: 'session', sessionId },
      },
      sessionId,
    )
    await placement.service.setLeaderOnly(task.id)
    await schedule.run({ id: task.id })
    agent.followup(
      createUserMessage({
        content: [{ type: 'text', text: 'QUEUED_ORDINARY_PROMPT' }],
        source: { kind: 'user' },
      }),
    )
    releaseHold()
    await waitUntil(() => adapter.requests.length === 2)
    await settleAgents(ctx)
    const secondRequest = modelText(adapter.requests[1] as GenerateOptions)
    expect(secondRequest).toContain('QUEUED_ORDINARY_PROMPT')
    expect(secondRequest).not.toContain('SUPPRESSED_QUEUED_PROMPT')
    const userMessages = sessionUserMessagesJson(agent)
    expect(userMessages).toContain('BUSY_TURN_PROMPT')
    expect(userMessages).toContain('QUEUED_ORDINARY_PROMPT')
    expect(userMessages).not.toContain('SUPPRESSED_QUEUED_PROMPT')
    expect(sessionEventCount(agent, 'step/start')).toBe(2)
    expect((await schedule.view({ id: task.id })).lastDelivery).toBeDefined()
  })

  it('runs pending tasks as ordinary while unloaded and restores persisted marks after reload', async () => {
    const dir = tempDir()
    let leader = false
    const { ctx, adapter, placement, placementDir, fiber, schedule } = await mountHost(
      dir,
      () => leader,
    )
    const unloadedTask = await placement.service.createLeaderTask({
      title: 'Unloaded',
      prompt: 'UNLOADED_PROMPT',
      timing: { kind: 'every', every_seconds: 60 },
    })
    const followerTask = await placement.service.createLeaderTask({
      title: 'Follower after reload',
      prompt: 'RELOAD_FOLLOWER_PROMPT',
      timing: { kind: 'every', every_seconds: 60 },
    })
    const leaderTask = await placement.service.createLeaderTask({
      title: 'Leader after reload',
      prompt: 'RELOAD_LEADER_PROMPT',
      timing: { kind: 'every', every_seconds: 60 },
    })
    await fiber.dispose()
    await schedule.run({ id: unloadedTask.id })
    await waitUntil(() => adapter.requests.length === 1)
    await settleAgents(ctx)
    const unloadedView = await schedule.view({ id: unloadedTask.id })
    const unloadedAgent = ctx.agents.get(unloadedView.target.sessionId as SessionId)
    expect(unloadedAgent).toBeDefined()
    if (unloadedAgent === undefined) return
    expect(sessionUserMessagesJson(unloadedAgent)).toContain('UNLOADED_PROMPT')

    const remounted = await installPlacementPlugin(ctx, placementDir, () => leader)
    expect(remounted.runtime.service.list()).toEqual(
      expect.arrayContaining([unloadedTask.id, followerTask.id, leaderTask.id]),
    )
    await schedule.run({ id: followerTask.id })
    await settleAgents(ctx)
    expect(adapter.requests).toHaveLength(1)
    const followerView = await schedule.view({ id: followerTask.id })
    const followerAgent = ctx.agents.get(followerView.target.sessionId as SessionId)
    expect(followerAgent).toBeDefined()
    if (followerAgent === undefined) return
    expect(sessionEventCount(followerAgent, 'user/message')).toBe(0)

    leader = true
    await schedule.run({ id: leaderTask.id })
    await waitUntil(() => adapter.requests.length === 2)
    await settleAgents(ctx)
    expect(modelText(adapter.requests[1] as GenerateOptions)).toContain('RELOAD_LEADER_PROMPT')
    expect((await schedule.view({ id: leaderTask.id })).lastDelivery).toBeDefined()
  })

  it('runs the full two-session lifecycle across leader, follower, unload/reload, and lease regain', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    const dir = tempDir()
    let leader = true
    const lease = {
      quorum: true,
      leaderNodeId: 'pc-leader' as string | null,
      term: 1,
      epoch: 1 as number | null,
    }
    let failLeadershipSnapshot = false
    const getLeadershipSnapshot = (): PlacementLeadershipSnapshot => {
      if (failLeadershipSnapshot) throw new Error('lease snapshot unavailable')
      return {
        activeLeader: leader,
        quorum: lease.quorum,
        leaderNodeId: lease.leaderNodeId,
        term: lease.term,
        epoch: lease.epoch,
      }
    }
    const { ctx, adapter, placement, placementDir, fiber, schedule } = await mountHost(
      dir,
      () => leader,
      getLeadershipSnapshot,
    )
    const sessionA = 'lifecycle-a' as SessionId
    const sessionB = 'lifecycle-b' as SessionId
    const { agent: agentB } = await ctx.agents.create({
      sessionId: sessionB,
      agentOptions: { provider: 'test', model: 'test' },
    })

    const leaderSubmitTask = await createMarkedSessionTask(
      schedule,
      placement,
      sessionB,
      'Lifecycle leader submit',
      'LEADER_PHASE_SUBMIT_PROMPT',
      { kind: 'every', every_seconds: 60 },
    )
    const leaderSubmitInitial = await schedule.view({ id: leaderSubmitTask.id })
    await schedule.submit(leaderSubmitTask.id, { text: 'LEADER_PHASE_OBSERVATION' })
    await waitUntil(() => adapter.requests.length === 1)
    await settleAgents(ctx)
    const leaderSubmitRequest = modelText(adapter.requests[0] as GenerateOptions)
    expect(leaderSubmitRequest).toContain('LEADER_PHASE_SUBMIT_PROMPT')
    expect(leaderSubmitRequest).toContain('LEADER_PHASE_OBSERVATION')
    const leaderSubmitView = await schedule.view({ id: leaderSubmitTask.id })
    expect(leaderSubmitView.lastDelivery).toBeDefined()
    expect(leaderSubmitView.scheduledAt).toBe(leaderSubmitInitial.scheduledAt)

    const leaderOneShotTask = await createMarkedSessionTask(
      schedule,
      placement,
      sessionB,
      'Lifecycle leader one-shot',
      'LEADER_ONE_SHOT_PROMPT',
      { kind: 'after', after_seconds: 1 },
    )
    const leaderOneShotInitial = await schedule.view({ id: leaderOneShotTask.id })
    await vi.advanceTimersByTimeAsync(1_500)
    await waitUntil(() => adapter.requests.length === 2)
    await settleAgents(ctx)
    expect(modelText(adapter.requests[1] as GenerateOptions)).toContain('LEADER_ONE_SHOT_PROMPT')
    const leaderOneShotView = await schedule.view({ id: leaderOneShotTask.id })
    expect(leaderOneShotView.lastDelivery).toBeDefined()
    expect(leaderOneShotView.status).toBe('ended')
    expect(leaderOneShotView.scheduledAt).toBe(leaderOneShotInitial.scheduledAt)
    expect(placement.service.suppressionObservations()).toEqual([])

    lease.quorum = true
    lease.leaderNodeId = 'pc-leader'
    lease.term = 2
    lease.epoch = 2
    leader = false
    const { agent: agentA } = await ctx.agents.create({
      sessionId: sessionA,
      agentOptions: { provider: 'test', model: 'test' },
    })
    const releaseABusy = adapter.holdNext()
    agentA.followup(
      createUserMessage({
        content: [{ type: 'text', text: 'A_BUSY_FIRST' }],
        source: { kind: 'user' },
      }),
    )
    await waitUntil(() => adapter.requests.length === 3)
    expect(modelText(adapter.requests[2] as GenerateOptions)).toContain('A_BUSY_FIRST')

    const leaderBatchTask = await createMarkedSessionTask(
      schedule,
      placement,
      sessionA,
      'Lifecycle leader batch',
      'LEADER_BATCH_PROMPT',
      { kind: 'every', every_seconds: 60 },
    )
    const ordinaryBatchTask = await schedule.create(
      {
        title: 'Lifecycle ordinary batch',
        prompt: 'ORDINARY_BATCH_PROMPT',
        timing: { kind: 'every', every_seconds: 60 },
        target: { kind: 'session', sessionId: sessionA },
      },
      sessionA,
    )
    const followerRecurringTask = await createMarkedSessionTask(
      schedule,
      placement,
      sessionB,
      'Lifecycle follower recurring',
      'FOLLOWER_RECURRING_PROMPT',
      { kind: 'every', every_seconds: 60 },
    )
    const followerOneShotTask = await createMarkedSessionTask(
      schedule,
      placement,
      sessionB,
      'Lifecycle follower one-shot',
      'FOLLOWER_ONE_SHOT_PROMPT',
      { kind: 'after', after_seconds: 1 },
    )
    const leaderBatchInitial = await schedule.view({ id: leaderBatchTask.id })
    const ordinaryBatchInitial = await schedule.view({ id: ordinaryBatchTask.id })
    const followerRecurringInitial = await schedule.view({ id: followerRecurringTask.id })
    const followerOneShotInitial = await schedule.view({ id: followerOneShotTask.id })
    const bStepsBefore = sessionEventCount(agentB, 'step/start')
    const bMessagesBefore = sessionUserMessagesJson(agentB)
    const requestsBeforeFollowerAdvance = adapter.requests.length
    const observationsBeforeFollowerAdvance = placement.service.suppressionObservations().length

    await vi.advanceTimersByTimeAsync(60_500)
    await waitUntil(async () => {
      const recurring = await schedule.view({ id: followerRecurringTask.id })
      const oneShot = await schedule.view({ id: followerOneShotTask.id })
      const batchLeader = await schedule.view({ id: leaderBatchTask.id })
      const batchOrdinary = await schedule.view({ id: ordinaryBatchTask.id })
      const submitDue = await schedule.view({ id: leaderSubmitTask.id })
      return (
        recurring.lastDelivery !== undefined &&
        oneShot.status === 'ended' &&
        batchLeader.lastDelivery !== undefined &&
        batchOrdinary.lastDelivery !== undefined &&
        submitDue.lastDelivery?.messageId !== leaderSubmitView.lastDelivery?.messageId
      )
    })
    await waitUntil(
      () =>
        agentB.status === 'idle' &&
        agentB.inbox.nextTurn.length === 0 &&
        agentB.inbox.nextStep.length === 0,
    )
    expect(adapter.requests).toHaveLength(requestsBeforeFollowerAdvance)
    expect(sessionEventCount(agentB, 'step/start')).toBe(bStepsBefore)
    expect(sessionUserMessagesJson(agentB)).toBe(bMessagesBefore)
    const leaderBatchAfterFollower = await schedule.view({ id: leaderBatchTask.id })
    const ordinaryBatchAfterFollower = await schedule.view({ id: ordinaryBatchTask.id })
    const followerRecurringAfter = await schedule.view({ id: followerRecurringTask.id })
    const followerOneShotAfter = await schedule.view({ id: followerOneShotTask.id })
    expect(
      Date.parse(leaderBatchAfterFollower.scheduledAt) - Date.parse(leaderBatchInitial.scheduledAt),
    ).toBe(60_000)
    expect(
      Date.parse(ordinaryBatchAfterFollower.scheduledAt) -
        Date.parse(ordinaryBatchInitial.scheduledAt),
    ).toBe(60_000)
    expect(
      Date.parse(followerRecurringAfter.scheduledAt) -
        Date.parse(followerRecurringInitial.scheduledAt),
    ).toBe(60_000)
    expect(followerOneShotAfter.status).toBe('ended')
    expect(followerOneShotAfter.scheduledAt).toBe(followerOneShotInitial.scheduledAt)
    expect(followerOneShotAfter.lastDelivery).toBeDefined()
    expect(followerRecurringAfter.lastDelivery).toBeDefined()
    expect(leaderBatchAfterFollower.lastDelivery?.messageId).toBe(
      ordinaryBatchAfterFollower.lastDelivery?.messageId,
    )

    agentA.followup(
      createUserMessage({
        content: [{ type: 'text', text: 'A_QUEUED_ORDINARY' }],
        source: { kind: 'user' },
      }),
    )
    const listenerContext = 'LATE_PRE_STEP_CONTEXT'
    type PreStepDecision =
      | { readonly kind: 'reject' }
      | {
          readonly kind: 'enter'
          readonly messages: readonly ReturnType<typeof createUserMessage>[]
        }
    ;(
      ctx as unknown as {
        on(
          name: string,
          listener: (
            payload: unknown,
            next: () => Promise<PreStepDecision>,
          ) => Promise<PreStepDecision>,
        ): unknown
      }
    ).on('agent/pre-step', async (_payload, next) => {
      const decision = await next()
      if (decision.kind !== 'enter') return decision
      return {
        ...decision,
        messages: [
          ...decision.messages,
          createUserMessage({
            content: [{ type: 'text', text: listenerContext }],
            source: { kind: 'user' },
          }),
        ],
      }
    })

    const requestsBeforeARelease = adapter.requests.length
    releaseABusy()
    await waitUntil(() => adapter.requests.length > requestsBeforeARelease)
    await settleAgents(ctx)
    const aFollowerRequests = adapter.requests.slice(requestsBeforeARelease).map(modelText)
    expect(aFollowerRequests.some((text) => text.includes('ORDINARY_BATCH_PROMPT'))).toBe(true)
    expect(aFollowerRequests.some((text) => text.includes('LEADER_BATCH_PROMPT'))).toBe(false)
    expect(aFollowerRequests.some((text) => text.includes('A_QUEUED_ORDINARY'))).toBe(true)
    expect(aFollowerRequests.some((text) => text.includes(listenerContext))).toBe(true)
    const aMessages = sessionUserMessagesJson(agentA)
    expect(aMessages).toContain('A_BUSY_FIRST')
    expect(aMessages).toContain('ORDINARY_BATCH_PROMPT')
    expect(aMessages).not.toContain('LEADER_BATCH_PROMPT')
    expect(aMessages).toContain('A_QUEUED_ORDINARY')
    const followerObservations = placement.service
      .suppressionObservations()
      .slice(observationsBeforeFollowerAdvance)
    const followerLeadership: PlacementLeadershipSnapshot = {
      activeLeader: false,
      quorum: true,
      leaderNodeId: 'pc-leader',
      term: 2,
      epoch: 2,
    }
    expect(followerObservations.length).toBeGreaterThan(0)
    for (const observation of followerObservations) {
      expect(observation.cause).toBe('non-leader-active-leader')
      expect(observation.leadership).toEqual(followerLeadership)
      expect(observation.taskId).not.toBe(ordinaryBatchTask.id)
      expect(Number.isNaN(Date.parse(observation.recordedAt))).toBe(false)
    }
    expect(followerObservations.some((item) => item.taskId === leaderBatchTask.id)).toBe(true)
    expect(
      followerObservations.some(
        (item) =>
          item.taskId === followerRecurringTask.id ||
          item.taskId === followerOneShotTask.id ||
          item.taskId === leaderSubmitTask.id,
      ),
    ).toBe(true)

    const freshSubmitTask = await createMarkedSessionTask(
      schedule,
      placement,
      sessionB,
      'Lifecycle follower submit',
      'FOLLOWER_SUBMIT_PROMPT',
      { kind: 'every', every_seconds: 60 },
    )
    const freshSubmitInitial = await schedule.view({ id: freshSubmitTask.id })
    const requestsBeforeFreshSubmit = adapter.requests.length
    await schedule.submit(freshSubmitTask.id, { text: 'FOLLOWER_SUBMIT_OBSERVATION' })
    await waitUntil(
      () =>
        agentB.status === 'idle' &&
        agentB.inbox.nextTurn.length === 0 &&
        agentB.inbox.nextStep.length === 0,
    )
    await settleAgents(ctx)
    expect(adapter.requests).toHaveLength(requestsBeforeFreshSubmit)
    const freshSubmitAfter = await schedule.view({ id: freshSubmitTask.id })
    expect(freshSubmitAfter.lastDelivery).toBeDefined()
    expect(freshSubmitAfter.scheduledAt).toBe(freshSubmitInitial.scheduledAt)
    expect(sessionUserMessagesJson(agentB)).not.toContain('FOLLOWER_SUBMIT_OBSERVATION')
    expect(placement.service.suppressionObservations().at(-1)).toMatchObject({
      taskId: freshSubmitTask.id,
      cause: 'non-leader-active-leader',
      leadership: followerLeadership,
    })

    lease.quorum = false
    lease.leaderNodeId = null
    lease.term = 3
    lease.epoch = null
    const noQuorumTask = await createMarkedSessionTask(
      schedule,
      placement,
      sessionB,
      'Lifecycle no quorum',
      'NO_QUORUM_PROMPT',
      { kind: 'every', every_seconds: 3600 },
    )
    const observationsBeforeNoQuorum = placement.service.suppressionObservations().length
    await schedule.submit(noQuorumTask.id, { text: 'NO_QUORUM_OBSERVATION' })
    await waitUntil(
      () => placement.service.suppressionObservations().length > observationsBeforeNoQuorum,
    )
    await waitUntil(
      () =>
        agentB.status === 'idle' &&
        agentB.inbox.nextTurn.length === 0 &&
        agentB.inbox.nextStep.length === 0,
    )
    await settleAgents(ctx)
    const noQuorumObservations = placement.service
      .suppressionObservations()
      .slice(observationsBeforeNoQuorum)
    expect(noQuorumObservations.length).toBeGreaterThan(0)
    expect(
      noQuorumObservations.every(
        (item) =>
          item.taskId === noQuorumTask.id &&
          item.cause === 'no-quorum' &&
          item.leadership.activeLeader === false &&
          item.leadership.quorum === false &&
          item.leadership.leaderNodeId === null &&
          item.leadership.term === 3 &&
          item.leadership.epoch === null,
      ),
    ).toBe(true)
    expect(sessionUserMessagesJson(agentB)).not.toContain('NO_QUORUM_OBSERVATION')

    lease.quorum = true
    lease.leaderNodeId = null
    lease.term = 4
    const noLeaderTask = await createMarkedSessionTask(
      schedule,
      placement,
      sessionB,
      'Lifecycle no active leader',
      'NO_ACTIVE_LEADER_PROMPT',
      { kind: 'every', every_seconds: 3600 },
    )
    const observationsBeforeNoLeader = placement.service.suppressionObservations().length
    await schedule.submit(noLeaderTask.id, { text: 'NO_ACTIVE_LEADER_OBSERVATION' })
    await waitUntil(
      () => placement.service.suppressionObservations().length > observationsBeforeNoLeader,
    )
    await waitUntil(
      () =>
        agentB.status === 'idle' &&
        agentB.inbox.nextTurn.length === 0 &&
        agentB.inbox.nextStep.length === 0,
    )
    await settleAgents(ctx)
    const noLeaderObservations = placement.service
      .suppressionObservations()
      .slice(observationsBeforeNoLeader)
    expect(noLeaderObservations.length).toBeGreaterThan(0)
    expect(
      noLeaderObservations.every(
        (item) =>
          item.taskId === noLeaderTask.id &&
          item.cause === 'no-active-leader' &&
          item.leadership.activeLeader === false &&
          item.leadership.quorum === true &&
          item.leadership.leaderNodeId === null &&
          item.leadership.term === 4,
      ),
    ).toBe(true)
    expect(sessionUserMessagesJson(agentB)).not.toContain('NO_ACTIVE_LEADER_OBSERVATION')

    lease.quorum = true
    lease.leaderNodeId = 'pc-leader'
    lease.term = 5
    lease.epoch = 5
    const snapshotFailureTask = await createMarkedSessionTask(
      schedule,
      placement,
      sessionB,
      'Lifecycle snapshot failure',
      'SNAPSHOT_FAILURE_PROMPT',
      { kind: 'every', every_seconds: 3600 },
    )
    failLeadershipSnapshot = true
    const observationsBeforeSnapshotFailure = placement.service.suppressionObservations().length
    await schedule.submit(snapshotFailureTask.id, { text: 'SNAPSHOT_FAILURE_OBSERVATION' })
    await waitUntil(
      () => placement.service.suppressionObservations().length > observationsBeforeSnapshotFailure,
    )
    await waitUntil(
      () =>
        agentB.status === 'idle' &&
        agentB.inbox.nextTurn.length === 0 &&
        agentB.inbox.nextStep.length === 0,
    )
    await settleAgents(ctx)
    const snapshotFailureObservations = placement.service
      .suppressionObservations()
      .slice(observationsBeforeSnapshotFailure)
    expect(snapshotFailureObservations.length).toBeGreaterThan(0)
    expect(
      snapshotFailureObservations.every(
        (item) =>
          item.taskId === snapshotFailureTask.id &&
          item.cause === 'unknown' &&
          item.leadership.activeLeader === false &&
          !('quorum' in item.leadership),
      ),
    ).toBe(true)
    expect(sessionUserMessagesJson(agentB)).not.toContain('SNAPSHOT_FAILURE_OBSERVATION')
    failLeadershipSnapshot = false
    lease.term = 6
    lease.epoch = 6

    const unloadTask = await createMarkedSessionTask(
      schedule,
      placement,
      sessionA,
      'Lifecycle unloaded pending',
      'UNLOADED_PENDING_PROMPT',
      { kind: 'every', every_seconds: 60 },
    )
    const unloadInitial = await schedule.view({ id: unloadTask.id })
    const reloadTask = await createMarkedSessionTask(
      schedule,
      placement,
      sessionB,
      'Lifecycle reload pending',
      'RELOAD_PENDING_PROMPT',
      { kind: 'every', every_seconds: 60 },
    )
    const reloadInitial = await schedule.view({ id: reloadTask.id })

    const releaseASecond = adapter.holdNext()
    agentA.followup(
      createUserMessage({
        content: [{ type: 'text', text: 'A_SECOND_BUSY' }],
        source: { kind: 'user' },
      }),
    )
    const requestsBeforeASecondBusy = adapter.requests.length
    await waitUntil(() => adapter.requests.length === requestsBeforeASecondBusy + 1)
    await schedule.submit(unloadTask.id, { text: 'UNLOADED_OBSERVATION' })
    await waitUntil(
      async () => (await schedule.view({ id: unloadTask.id })).lastDelivery !== undefined,
    )
    agentA.followup(
      createUserMessage({
        content: [{ type: 'text', text: 'A_SECOND_QUEUED' }],
        source: { kind: 'user' },
      }),
    )
    const observationsBeforeUnload = placement.service.suppressionObservations()
    await fiber.dispose()
    releaseASecond()
    await waitUntil(() => adapter.requests.length > requestsBeforeASecondBusy + 1)
    await settleAgents(ctx)
    const unloadedRequests = adapter.requests.slice(requestsBeforeASecondBusy + 1).map(modelText)
    expect(unloadedRequests.some((text) => text.includes('UNLOADED_PENDING_PROMPT'))).toBe(true)
    expect(unloadedRequests.some((text) => text.includes('UNLOADED_OBSERVATION'))).toBe(true)
    expect(unloadedRequests.some((text) => text.includes('A_SECOND_QUEUED'))).toBe(true)
    expect(unloadedRequests.some((text) => text.includes(listenerContext))).toBe(true)
    const unloadedAfter = await schedule.view({ id: unloadTask.id })
    expect(unloadedAfter.lastDelivery).toBeDefined()
    expect(unloadedAfter.scheduledAt).toBe(unloadInitial.scheduledAt)
    expect(sessionUserMessagesJson(agentA)).toContain('UNLOADED_PENDING_PROMPT')
    expect(sessionUserMessagesJson(agentA)).toContain('UNLOADED_OBSERVATION')
    expect(sessionUserMessagesJson(agentA)).toContain('A_SECOND_QUEUED')
    expect(placement.service.suppressionObservations()).toEqual(observationsBeforeUnload)

    const releaseBBusy = adapter.holdNext()
    agentB.followup(
      createUserMessage({
        content: [{ type: 'text', text: 'B_BUSY_RELOAD' }],
        source: { kind: 'user' },
      }),
    )
    const requestsBeforeBBusy = adapter.requests.length
    await waitUntil(() => adapter.requests.length === requestsBeforeBBusy + 1)
    await schedule.submit(reloadTask.id, { text: 'RELOAD_OBSERVATION' })
    await waitUntil(
      async () => (await schedule.view({ id: reloadTask.id })).lastDelivery !== undefined,
    )
    agentB.followup(
      createUserMessage({
        content: [{ type: 'text', text: 'B_QUEUED_ORDINARY' }],
        source: { kind: 'user' },
      }),
    )
    const remounted = await installPlacementPlugin(
      ctx,
      placementDir,
      () => leader,
      getLeadershipSnapshot,
    )
    expect(remounted.runtime.service.list()).toEqual(
      expect.arrayContaining([
        leaderSubmitTask.id,
        followerRecurringTask.id,
        followerOneShotTask.id,
        leaderBatchTask.id,
        freshSubmitTask.id,
        unloadTask.id,
        reloadTask.id,
      ]),
    )
    expect(remounted.runtime.service.suppressionObservations()).toEqual(observationsBeforeUnload)
    releaseBBusy()
    await waitUntil(() => adapter.requests.length > requestsBeforeBBusy + 1)
    await settleAgents(ctx)
    const reloadRequests = adapter.requests.slice(requestsBeforeBBusy + 1).map(modelText)
    expect(reloadRequests.some((text) => text.includes('RELOAD_PENDING_PROMPT'))).toBe(false)
    expect(reloadRequests.some((text) => text.includes('RELOAD_OBSERVATION'))).toBe(false)
    expect(reloadRequests.some((text) => text.includes('B_QUEUED_ORDINARY'))).toBe(true)
    expect(reloadRequests.some((text) => text.includes(listenerContext))).toBe(true)
    const bMessages = sessionUserMessagesJson(agentB)
    expect(bMessages).toContain('B_BUSY_RELOAD')
    expect(bMessages).toContain('B_QUEUED_ORDINARY')
    expect(bMessages).not.toContain('RELOAD_PENDING_PROMPT')
    expect(bMessages).not.toContain('RELOAD_OBSERVATION')
    const reloadAfter = await schedule.view({ id: reloadTask.id })
    expect(reloadAfter.lastDelivery).toBeDefined()
    expect(reloadAfter.scheduledAt).toBe(reloadInitial.scheduledAt)
    const observationsAfterReload = remounted.runtime.service.suppressionObservations()
    expect(observationsAfterReload.slice(0, observationsBeforeUnload.length)).toEqual(
      observationsBeforeUnload,
    )
    const reloadObservations = observationsAfterReload.slice(observationsBeforeUnload.length)
    expect(reloadObservations.some((item) => item.taskId === reloadTask.id)).toBe(true)
    expect(
      reloadObservations.every(
        (item) => item.cause === 'non-leader-active-leader' && item.leadership.term === 6,
      ),
    ).toBe(true)

    leader = true
    const observationsBeforeRegain = remounted.runtime.service.suppressionObservations().length
    const recurringIds = [
      leaderSubmitTask.id,
      followerRecurringTask.id,
      leaderBatchTask.id,
      ordinaryBatchTask.id,
      freshSubmitTask.id,
      unloadTask.id,
      reloadTask.id,
    ]
    const beforeLeader = new Map<string, ScheduleView>()
    for (const id of recurringIds) beforeLeader.set(id, await schedule.view({ id }))
    const requestsBeforeLeader = adapter.requests.length
    await vi.advanceTimersByTimeAsync(60_500)
    await waitUntil(async () => {
      for (const id of recurringIds) {
        const view = await schedule.view({ id })
        const previous = beforeLeader.get(id) as ScheduleView
        if (view.lastDelivery?.messageId === previous.lastDelivery?.messageId) return false
        if (Date.parse(view.scheduledAt) - Date.parse(previous.scheduledAt) !== 60_000) return false
      }
      return true
    })
    await settleAgents(ctx)
    const leaderRequests = adapter.requests.slice(requestsBeforeLeader).map(modelText)
    for (const marker of [
      'LEADER_PHASE_SUBMIT_PROMPT',
      'FOLLOWER_RECURRING_PROMPT',
      'LEADER_BATCH_PROMPT',
      'ORDINARY_BATCH_PROMPT',
      'FOLLOWER_SUBMIT_PROMPT',
      'UNLOADED_PENDING_PROMPT',
      'RELOAD_PENDING_PROMPT',
    ]) {
      expect(leaderRequests.some((text) => text.includes(marker))).toBe(true)
    }
    expect(
      leaderRequests.some(
        (text) => text.includes('LEADER_BATCH_PROMPT') && text.includes('ORDINARY_BATCH_PROMPT'),
      ),
    ).toBe(true)
    expect(leaderRequests.some((text) => text.includes(listenerContext))).toBe(true)
    const leaderBatchFinal = await schedule.view({ id: leaderBatchTask.id })
    const ordinaryBatchFinal = await schedule.view({ id: ordinaryBatchTask.id })
    expect(leaderBatchFinal.lastDelivery?.messageId).toBe(
      ordinaryBatchFinal.lastDelivery?.messageId,
    )
    for (const id of recurringIds) {
      const view = await schedule.view({ id })
      const previous = beforeLeader.get(id) as ScheduleView
      expect(view.lastDelivery).toBeDefined()
      expect(view.lastDelivery?.deliveredAt).not.toBe(previous.lastDelivery?.deliveredAt)
    }
    expect(remounted.runtime.service.suppressionObservations()).toHaveLength(
      observationsBeforeRegain,
    )
  })
})
