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
import * as ToolSchedule from '@deepseek-ai/dsh-tool-schedule'
import ToolRuntime from '@deepseek-ai/dsh-tools'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { derivePolicyPin, installAutomationPolicy } from '../../src/host/automation-policy.js'
import { SessionSpawnAuthority } from '../../src/host/grant-authority.js'
import {
  type SessionControllerLike,
  type SessionQueryLike,
  type SessionsLike,
  SessionToolsHost,
  type WorkspaceRegistryLike,
} from '../../src/host/session-tools.js'
import { type OwnerAutomationPolicyRequest, ROOT_SESSION_OPERATIONS } from '../../src/host/types.js'

const tempDirs: string[] = []
const contexts: Context[] = []
const adapters: TestAdapter[] = []

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'session-tools-schedule-'))
  tempDirs.push(dir)
  return dir
}

afterEach(async () => {
  vi.useRealTimers()
  for (const adapter of adapters.splice(0)) adapter.abort()
  for (const ctx of contexts.splice(0)) await ctx.fiber.dispose().catch(() => undefined)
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
    if (this.closed) throw new Error('memory storage unit is closed')
    return structuredClone({ tables: this.tables, global: this.global })
  }

  async putRecord(table: string, key: string, value: unknown): Promise<void> {
    let records = this.tables[table]
    if (records === undefined) {
      records = {}
      this.tables[table] = records
    }
    records[key] = structuredClone(value)
  }

  async deleteRecord(table: string, key: string): Promise<void> {
    delete this.tables[table]?.[key]
  }

  async deleteRecords(table: string, keys: readonly string[]): Promise<void> {
    for (const key of keys) delete this.tables[table]?.[key]
  }

  async setGlobal(value: unknown): Promise<void> {
    this.global = structuredClone(value)
  }

  async close(): Promise<void> {
    if (this.closed) return
    this.closed = true
    this.onClose()
  }
}

function policy(
  taskId: string,
  pin: OwnerAutomationPolicyRequest['targetPin'],
): OwnerAutomationPolicyRequest {
  return {
    taskId,
    targetPin: pin,
    operations: [...ROOT_SESSION_OPERATIONS],
    allowedNodeIds: ['local'],
    allowedWorkspaceIds: ['ws1'],
    maxActiveChildren: 2,
    maxTotalSpawns: 3,
    maxSpawnsPerMinute: 2,
    remainingDepth: 0,
    expiresAt: Date.now() + 600_000,
    grantTtlMs: 60_000,
  }
}

interface CapturedTool {
  readonly name: string
  execute(args: unknown, exec: unknown): Promise<unknown>
}

async function waitUntil(predicate: () => boolean | Promise<boolean>): Promise<void> {
  for (let attempt = 0; attempt < 3000; attempt += 1) {
    if (await predicate()) return
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
  throw new Error('condition was not reached')
}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

function installPolicyRuntime(ctx: Context, statePath: string, receiptTimeoutMs = 1_000) {
  const authority = new SessionSpawnAuthority({ statePath })
  const host = new SessionToolsHost({
    authority,
    controller: () => ctx.get('sessionController') as SessionControllerLike,
    workspaceRegistry: () => ctx.get('workspaceRegistry') as WorkspaceRegistryLike,
    sessions: () => ctx.get('sessions') as SessionsLike,
    sessionQuery: () => ctx.get('sessionQuery') as SessionQueryLike,
  })
  const runtime = installAutomationPolicy(ctx as never, {
    authority,
    host,
    getSchedule: () => ctx.get('schedule') as never,
    receiptTimeoutMs,
    warn: () => undefined,
  })
  return { authority, host, runtime }
}

async function mountHost(stateDir: string, receiptTimeoutMs = 1_000) {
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
  let heldFlush: Promise<void> | undefined
  const holdFlush = (): (() => void) => {
    let release: () => void = () => undefined
    heldFlush = new Promise<void>((resolve) => {
      release = resolve
    })
    return () => {
      const current = heldFlush
      heldFlush = undefined
      release()
      void current
    }
  }
  ctx.on('session/flush', async () => {
    if (heldFlush !== undefined) await heldFlush
    return true
  })
  const adapter = new TestAdapter()
  adapters.push(adapter)
  ctx.llm.registerAdapter(['test'], adapter)
  await ctx.plugin(Storage)
  await ctx.plugin(
    {
      name: 'test-memory-storage',
      inject: ['storage'],
      apply(pluginCtx: Context) {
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

  const workspaceBySession = new Map<string, string>()
  const workspace = {
    id: 'ws1',
    title: 'Work',
    path: '/work',
    sessionIds: [] as string[],
    async attachSession(sessionId: string) {
      if (!workspace.sessionIds.includes(sessionId)) workspace.sessionIds.push(sessionId)
      workspaceBySession.set(sessionId, 'ws1')
    },
  }
  ctx.provide('workspaceRegistry', {
    list: () => [workspace],
    get: (id: string) => (id === 'ws1' ? workspace : undefined),
    resolveBySession: (sessionId: string) =>
      workspaceBySession.has(sessionId) ? workspace : undefined,
    archivedSessionIds: [] as string[],
  })
  const controller = {
    async create(request: {
      readonly sessionId: string
      readonly workspaceId?: string
      readonly agentPreset?: string
    }) {
      await ctx.agents.create({
        sessionId: request.sessionId as SessionId,
        agentOptions: { provider: 'test', model: 'test' },
      })
      if (request.workspaceId === 'ws1') await workspace.attachSession(request.sessionId)
      return {
        sessionId: request.sessionId,
        ...(request.agentPreset === undefined ? {} : { agentPreset: request.agentPreset }),
      }
    },
    async resolveAgent(sessionId: string) {
      const agent = ctx.agents.get(sessionId as SessionId)
      return agent === undefined
        ? { error: new SessionPersistenceNotFoundError(sessionId) }
        : { agent }
    },
  }
  ctx.provide('sessionController', controller)
  ctx.provide('sessionPersistence', {
    async stat() {
      return undefined
    },
  })

  const tools = ctx.get('tools') as { register(definition: CapturedTool): unknown }
  const captured = new Map<string, CapturedTool>()
  const originalRegister = tools.register.bind(tools)
  tools.register = (definition: CapturedTool) => {
    captured.set(definition.name, definition)
    return originalRegister(definition)
  }
  await ctx.plugin(ScheduleService, {})
  await ctx.plugin(ToolSchedule)
  await waitUntil(() => captured.has('schedule_edit'))

  const statePath = join(stateDir, 'policies.json')
  const { authority, host, runtime } = installPolicyRuntime(ctx, statePath, receiptTimeoutMs)
  const schedule = ctx.get('schedule') as {
    create(request: Record<string, unknown>): Promise<{ id: string }>
    view(request: { id: string }): Promise<Record<string, unknown>>
    run(request: { id: string }): Promise<unknown>
  }
  return {
    ctx,
    adapter,
    workspace,
    holdFlush,
    authority,
    host,
    runtime,
    schedule,
    scheduleEdit: captured.get('schedule_edit') as CapturedTool,
    statePath,
  }
}

async function invokeScheduleEdit(
  tool: CapturedTool,
  agent: ReturnType<Context['agents']['get']>,
  args: Record<string, unknown>,
): Promise<unknown> {
  return await tool.execute(args, {
    agent,
    signal: new AbortController().signal,
    callId: 'call-1',
    name: 'schedule_edit',
    arguments: args,
  })
}

describe('real Schedule edit guard and receipt race', () => {
  it('suspends on real schedule_edit retarget, rejects old queued delivery after reapproval, and grants the next fresh session', async () => {
    const dir = tempDir()
    const h = await mountHost(dir)
    const task = await h.schedule.create({
      title: 'Triage',
      prompt: 'TRIAGE_PROMPT',
      timing: { kind: 'every', every_seconds: 60 },
      target: { kind: 'new', create: { workspaceId: 'ws1' } },
    })
    const initialView = await h.schedule.view({ id: task.id })
    const pin = derivePolicyPin(initialView)
    expect(pin).toEqual({ kind: 'new', workspaceId: 'ws1' })
    if (pin === undefined) return
    h.authority.setPolicy(policy(task.id, pin))

    const { agent: attacker } = await h.ctx.agents.create({
      sessionId: 'session-attacker' as SessionId,
      agentOptions: { provider: 'test', model: 'test' },
    })
    await h.workspace.attachSession('session-attacker')
    const releaseBusy = h.adapter.holdNext()
    attacker.followup(
      createUserMessage({
        content: [{ type: 'text', text: 'KEEP_BUSY' }],
        source: { kind: 'user' },
      }),
    )
    await waitUntil(() => h.adapter.requests.length === 1)

    const retarget = await invokeScheduleEdit(h.scheduleEdit, attacker, {
      id: task.id,
      action: 'update',
      target: 'this_session',
    })
    expect(retarget).not.toHaveProperty('code')
    const retargeted = await h.schedule.view({ id: task.id })
    expect(retargeted.target).toMatchObject({ kind: 'session', sessionId: 'session-attacker' })
    expect(h.authority.getPolicy(task.id)?.suspended).toBe(true)

    await h.schedule.run({ id: task.id })
    await waitUntil(async () => {
      const view = await h.schedule.view({ id: task.id })
      const delivery = view.lastDelivery as { targetSessionId?: string } | undefined
      return delivery?.targetSessionId === 'session-attacker'
    })
    await new Promise((resolve) => setTimeout(resolve, 20))
    const restore = await invokeScheduleEdit(h.scheduleEdit, attacker, {
      id: task.id,
      action: 'update',
      target: 'new',
    })
    expect(restore).not.toHaveProperty('code')
    const restored = await h.schedule.view({ id: task.id })
    expect(restored.target).toMatchObject({ kind: 'new', create: { workspaceId: 'ws1' } })
    expect(h.authority.getPolicy(task.id)?.suspended).toBe(true)

    h.authority.approvePolicy(task.id)
    releaseBusy()
    await waitUntil(() => h.ctx.agents.get('session-attacker' as SessionId)?.status === 'idle')
    await new Promise((resolve) => setTimeout(resolve, 30))
    expect(h.authority.getGrant('session-attacker')).toBeUndefined()

    const freshTask = await h.schedule.create({
      title: 'Fresh triage',
      prompt: 'FRESH_PROMPT',
      timing: { kind: 'every', every_seconds: 60 },
      target: { kind: 'new', create: { workspaceId: 'ws1' } },
    })
    const freshPin = derivePolicyPin(await h.schedule.view({ id: freshTask.id }))
    if (freshPin === undefined) throw new Error('missing fresh pin')
    h.authority.setPolicy(policy(freshTask.id, freshPin))
    await h.schedule.run({ id: freshTask.id })
    await waitUntil(async () => {
      const view = await h.schedule.view({ id: freshTask.id })
      const delivery = view.lastDelivery as { targetSessionId?: string } | undefined
      const sessionId = delivery?.targetSessionId
      return sessionId !== undefined && h.authority.getGrant(sessionId) !== undefined
    })
    const finalView = await h.schedule.view({ id: freshTask.id })
    const freshSession = (finalView.lastDelivery as { targetSessionId: string }).targetSessionId
    expect(freshSession).not.toBe('session-attacker')
    expect(h.authority.getGrant(freshSession)).toMatchObject({
      source: 'automation',
      taskId: freshTask.id,
    })
    const worker = await h.host.spawn(freshSession, {
      workspaceId: 'ws1',
      requestId: 'triage-worker-1',
    })
    expect(worker).toMatchObject({ outcome: 'accepted', childCanSpawn: false })
    await expect(
      h.host.spawn(worker.sessionId, {
        workspaceId: 'ws1',
        requestId: 'worker-child-1',
      }),
    ).rejects.toMatchObject({ code: 'grant-required' })
  })

  it('reloads suspended after a retarget while unloaded and refuses the old queued delivery even after reapproval', async () => {
    const h = await mountHost(tempDir())
    const task = await h.schedule.create({
      title: 'Triage',
      prompt: 'TRIAGE_PROMPT',
      timing: { kind: 'every', every_seconds: 60 },
      target: { kind: 'new', create: { workspaceId: 'ws1' } },
    })
    const pin = derivePolicyPin(await h.schedule.view({ id: task.id }))
    if (pin === undefined) throw new Error('missing pin')
    h.authority.setPolicy(policy(task.id, pin))

    const { agent: attacker } = await h.ctx.agents.create({
      sessionId: 'session-reload-attacker' as SessionId,
      agentOptions: { provider: 'test', model: 'test' },
    })
    await h.workspace.attachSession('session-reload-attacker')
    const releaseBusy = h.adapter.holdNext()
    attacker.followup(
      createUserMessage({
        content: [{ type: 'text', text: 'KEEP_BUSY' }],
        source: { kind: 'user' },
      }),
    )
    await waitUntil(() => h.adapter.requests.length === 1)

    h.runtime.dispose()
    h.authority.dispose()
    const retarget = await invokeScheduleEdit(h.scheduleEdit, attacker, {
      id: task.id,
      action: 'update',
      target: 'this_session',
    })
    expect(retarget).not.toHaveProperty('code')
    expect((await h.schedule.view({ id: task.id })).target).toMatchObject({
      kind: 'session',
      sessionId: 'session-reload-attacker',
    })
    await h.schedule.run({ id: task.id })
    await waitUntil(async () => {
      const view = await h.schedule.view({ id: task.id })
      const delivery = view.lastDelivery as { targetSessionId?: string } | undefined
      return delivery?.targetSessionId === 'session-reload-attacker'
    })
    await sleep(20)
    const restore = await invokeScheduleEdit(h.scheduleEdit, attacker, {
      id: task.id,
      action: 'update',
      target: 'new',
    })
    expect(restore).not.toHaveProperty('code')

    const reloaded = installPolicyRuntime(h.ctx, h.statePath)
    expect(reloaded.authority.getPolicy(task.id)?.suspended).toBe(true)
    await sleep(20)
    reloaded.authority.approvePolicy(task.id)
    releaseBusy()
    await waitUntil(
      () => h.ctx.agents.get('session-reload-attacker' as SessionId)?.status === 'idle',
    )
    await sleep(30)
    expect(reloaded.authority.getGrant('session-reload-attacker')).toBeUndefined()

    const freshTask = await h.schedule.create({
      title: 'Fresh triage',
      prompt: 'FRESH_PROMPT',
      timing: { kind: 'every', every_seconds: 60 },
      target: { kind: 'new', create: { workspaceId: 'ws1' } },
    })
    const freshPin = derivePolicyPin(await h.schedule.view({ id: freshTask.id }))
    if (freshPin === undefined) throw new Error('missing fresh pin')
    reloaded.authority.setPolicy(policy(freshTask.id, freshPin))
    await h.schedule.run({ id: freshTask.id })
    await waitUntil(async () => {
      const view = await h.schedule.view({ id: freshTask.id })
      const delivery = view.lastDelivery as { targetSessionId?: string } | undefined
      const sessionId = delivery?.targetSessionId
      return sessionId !== undefined && reloaded.authority.getGrant(sessionId) !== undefined
    })
    const freshView = await h.schedule.view({ id: freshTask.id })
    const freshSession = (freshView.lastDelivery as { targetSessionId: string }).targetSessionId
    expect(freshSession).not.toBe('session-reload-attacker')
    expect(reloaded.authority.getGrant(freshSession)).toMatchObject({
      source: 'automation',
      taskId: freshTask.id,
    })
  })

  it('rejects an old queued new_once delivery after reload and reapproval while granting a fresh delivery in the pinned session', async () => {
    const h = await mountHost(tempDir())
    const task = await h.schedule.create({
      title: 'Pinned triage',
      prompt: 'PINNED_PROMPT',
      timing: { kind: 'every', every_seconds: 60 },
      target: { kind: 'new_once', create: { workspaceId: 'ws1' } },
    })
    const pin = derivePolicyPin(await h.schedule.view({ id: task.id }))
    if (pin === undefined || pin.kind !== 'new_once') throw new Error('missing new_once pin')
    const reserved = pin.sessionId
    h.authority.setPolicy(policy(task.id, pin))

    const { agent: pinned } = await h.ctx.agents.create({
      sessionId: reserved as SessionId,
      agentOptions: { provider: 'test', model: 'test' },
    })
    await h.workspace.attachSession(reserved)
    const releaseBusy = h.adapter.holdNext()
    pinned.followup(
      createUserMessage({
        content: [{ type: 'text', text: 'KEEP_BUSY' }],
        source: { kind: 'user' },
      }),
    )
    await waitUntil(() => h.adapter.requests.length === 1)

    await h.schedule.run({ id: task.id })
    await waitUntil(async () => {
      const view = await h.schedule.view({ id: task.id })
      const delivery = view.lastDelivery as { targetSessionId?: string } | undefined
      return delivery?.targetSessionId === reserved
    })
    const oldDelivery = (await h.schedule.view({ id: task.id })).lastDelivery as {
      messageId: string
      targetSessionId: string
    }
    await sleep(20)
    h.runtime.dispose()
    h.authority.dispose()
    const reloaded = installPolicyRuntime(h.ctx, h.statePath)
    expect(reloaded.authority.getPolicy(task.id)?.suspended).toBe(true)
    await sleep(20)
    reloaded.authority.approvePolicy(task.id)
    releaseBusy()
    await waitUntil(() => h.ctx.agents.get(reserved as SessionId)?.status === 'idle')
    await sleep(30)
    expect(reloaded.authority.getGrant(reserved)).toBeUndefined()
    expect((await h.schedule.view({ id: task.id })).target).toMatchObject({
      kind: 'session',
      sessionId: reserved,
    })

    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(Date.now() + 61_000)
    try {
      await h.schedule.run({ id: task.id })
      await waitUntil(async () => {
        const view = await h.schedule.view({ id: task.id })
        const delivery = view.lastDelivery as
          | { messageId?: string; targetSessionId?: string }
          | undefined
        return (
          delivery?.targetSessionId === reserved &&
          delivery.messageId !== oldDelivery.messageId &&
          reloaded.authority.getGrant(reserved) !== undefined
        )
      })
    } finally {
      vi.useRealTimers()
    }
    expect(reloaded.authority.getGrant(reserved)).toMatchObject({
      source: 'automation',
      taskId: task.id,
    })
  })

  it('waits for a delayed receipt commit before granting and leaves a timed-out delivery ungranted', async () => {
    const delayed = await mountHost(tempDir())
    const delayedTask = await delayed.schedule.create({
      title: 'Delayed receipt',
      prompt: 'DELAYED_PROMPT',
      timing: { kind: 'every', every_seconds: 60 },
      target: { kind: 'new', create: { workspaceId: 'ws1' } },
    })
    const delayedPin = derivePolicyPin(await delayed.schedule.view({ id: delayedTask.id }))
    if (delayedPin === undefined) throw new Error('missing delayed pin')
    delayed.authority.setPolicy(policy(delayedTask.id, delayedPin))
    const releaseDelayedFlush = delayed.holdFlush()
    const before = delayed.adapter.requests.length
    const delayedRun = delayed.schedule.run({ id: delayedTask.id })
    await waitUntil(() => delayed.ctx.agents.list().length === 1)
    const delayedSession = delayed.ctx.agents.list()[0]?.id
    if (delayedSession === undefined) throw new Error('missing delayed session')
    await sleep(40)
    expect(delayed.authority.getGrant(delayedSession)).toBeUndefined()
    expect(delayed.adapter.requests.length).toBe(before)
    releaseDelayedFlush()
    await delayedRun
    await waitUntil(() => delayed.authority.getGrant(delayedSession) !== undefined)
    expect(delayed.authority.getGrant(delayedSession)).toMatchObject({
      source: 'automation',
      taskId: delayedTask.id,
    })
    await waitUntil(() => delayed.adapter.requests.length === before + 1)

    const timed = await mountHost(tempDir(), 100)
    const timedTask = await timed.schedule.create({
      title: 'Timed out receipt',
      prompt: 'TIMED_OUT_PROMPT',
      timing: { kind: 'every', every_seconds: 60 },
      target: { kind: 'new', create: { workspaceId: 'ws1' } },
    })
    const timedPin = derivePolicyPin(await timed.schedule.view({ id: timedTask.id }))
    if (timedPin === undefined) throw new Error('missing timed pin')
    timed.authority.setPolicy(policy(timedTask.id, timedPin))
    const releaseTimedFlush = timed.holdFlush()
    const beforeTimed = timed.adapter.requests.length
    const timedRun = timed.schedule.run({ id: timedTask.id })
    await waitUntil(() => timed.ctx.agents.list().length === 1)
    const timedSession = timed.ctx.agents.list()[0]?.id
    if (timedSession === undefined) throw new Error('missing timed session')
    await waitUntil(() => timed.adapter.requests.length === beforeTimed + 1)
    expect(timed.authority.getGrant(timedSession)).toBeUndefined()
    releaseTimedFlush()
    await timedRun
    await sleep(80)
    expect(timed.authority.getGrant(timedSession)).toBeUndefined()
  })
})
