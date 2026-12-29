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
} from '../../src/host/automation-placement.js'

const tempDirs: string[] = []
const contexts: Context[] = []

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-placement-integration-'))
  tempDirs.push(dir)
  return dir
}

afterEach(async () => {
  for (const ctx of contexts.splice(0)) {
    await ctx.fiber.dispose().catch(() => undefined)
  }
  vi.useRealTimers()
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

class TestAdapter extends LlmAdapter {
  readonly requests: GenerateOptions[] = []
  holdFirst?: Promise<void>
  private held = false

  async *stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
    this.requests.push(options)
    if (this.holdFirst !== undefined && !this.held) {
      this.held = true
      await this.holdFirst
    }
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
  create(request: Record<string, unknown>): Promise<{ readonly id: string }>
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
) {
  let runtime: AutomationPlacementRuntime | undefined
  const fiber = ctx.plugin(
    {
      name: 'test-automation-placement',
      apply(pluginCtx: Context, _config: Record<string, never>) {
        runtime = installAutomationPlacement(pluginCtx as never, {
          stateDir,
          isActiveLeader,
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

async function mountHost(dir: string, isActiveLeader: () => boolean) {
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
  const mounted = await installPlacementPlugin(ctx, placementDir, isActiveLeader)
  return {
    ctx,
    adapter,
    schedule: scheduleOf(ctx),
    placementDir,
    fiber: mounted.fiber,
    placement: mounted.runtime,
  }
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
    const leaderTask = await schedule.create({
      title: 'Leader batch',
      prompt: 'LEADER_BATCH_PROMPT',
      timing: { kind: 'every', every_seconds: 60 },
      target: { kind: 'session', sessionId },
    })
    const ordinaryTask = await schedule.create({
      title: 'Ordinary batch',
      prompt: 'ORDINARY_BATCH_PROMPT',
      timing: { kind: 'every', every_seconds: 60 },
      target: { kind: 'session', sessionId },
    })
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
    let releaseHold: () => void = () => undefined
    adapter.holdFirst = new Promise<void>((resolve) => {
      releaseHold = resolve
    })
    agent.followup(
      createUserMessage({
        content: [{ type: 'text', text: 'BUSY_TURN_PROMPT' }],
        source: { kind: 'user' },
      }),
    )
    await waitUntil(() => adapter.requests.length === 1)
    const task = await schedule.create({
      title: 'Queued leader task',
      prompt: 'SUPPRESSED_QUEUED_PROMPT',
      timing: { kind: 'every', every_seconds: 60 },
      target: { kind: 'session', sessionId },
    })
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
})
