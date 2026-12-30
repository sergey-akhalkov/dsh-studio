import { rmSync } from 'node:fs'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import AgentRegistry from '@deepseek-ai/dsh-agent'
import AgentLoop from '@deepseek-ai/dsh-agent-loop'
import LlmRuntime, {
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
import { vi } from 'vitest'
import { installAutomationPolicy } from '../../../plugin-session-tools/src/host/automation-policy.js'
import { SessionSpawnAuthority } from '../../../plugin-session-tools/src/host/grant-authority.js'
import {
  type SessionControllerLike,
  type SessionQueryLike,
  type SessionsLike,
  SessionToolsHost,
  type WorkspaceRegistryLike,
} from '../../../plugin-session-tools/src/host/session-tools.js'
import {
  type OwnerAutomationPolicyRequest,
  ROOT_SESSION_OPERATIONS,
} from '../../../plugin-session-tools/src/host/types.js'

const tempDirs: string[] = []
const contexts: Context[] = []
const adapters: TestAdapter[] = []

export async function cleanupScheduleHarness(): Promise<void> {
  vi.useRealTimers()
  for (const adapter of adapters.splice(0)) adapter.abort()
  for (const ctx of contexts.splice(0)) await ctx.fiber.dispose().catch(() => undefined)
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true })
}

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

export function policy(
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

export const sleep = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms))

export function installPolicyRuntime(ctx: Context, statePath: string, receiptTimeoutMs = 1_000) {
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

export async function mountHost(stateDir: string, receiptTimeoutMs = 1_000) {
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

export async function invokeScheduleEdit(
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
