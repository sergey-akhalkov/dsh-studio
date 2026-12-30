import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import AgentRegistry, { type Agent } from '@deepseek-ai/dsh-agent'
import AgentLoop from '@deepseek-ai/dsh-agent-loop'
import GoalService from '@deepseek-ai/dsh-goal'
import * as GoalRoundDriver from '@deepseek-ai/dsh-goal-round-driver'
import LlmRuntime, {
  type GenerateOptions,
  LlmAdapter,
  type StreamChunk,
} from '@deepseek-ai/dsh-llm'
import ScheduleService from '@deepseek-ai/dsh-schedule'
import { checkSessionLog, type SessionHeader, type SessionId } from '@deepseek-ai/dsh-session'
import {
  ArraySessionData,
  type SessionData,
  type SessionDataCreateOptions,
  type SessionDataReadOptions,
  SessionDataService,
  type SessionDataWriteOptions,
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
import * as ToolGoal from '@deepseek-ai/dsh-tool-goal'
import * as NativeToolRegistry from '@deepseek-ai/dsh-tool-registry-native'
import ToolRuntime from '@deepseek-ai/dsh-tools'
import { afterEach, describe, expect, it } from 'vitest'
import { apply as applyDependencies } from '../../plugin-dependencies/src/host/index.js'
import { readJournal } from '../../plugin-dependencies/src/host/state.js'
import { fakeGit } from '../../plugin-dependencies/test/host/fakes.js'
import * as GoalLoop from '../src/host/index.js'

const tempDirs: string[] = []
const contexts: Context[] = []

afterEach(async () => {
  for (const ctx of contexts.splice(0)) await ctx.fiber.dispose().catch(() => undefined)
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

class ScriptedAdapter extends LlmAdapter {
  readonly requests: GenerateOptions[] = []
  script?: (options: GenerateOptions, index: number, ctx: Context) => readonly StreamChunk[]

  async *stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
    const index = this.requests.length
    this.requests.push(options)
    const chunks = this.script?.(options, index, this.ctx)
    if (chunks !== undefined) {
      for (const chunk of chunks) yield chunk
      return
    }
    yield { type: 'block-start', index: 0, blockType: 'text' }
    yield { type: 'text-delta', index: 0, text: 'Done.' }
    yield { type: 'block-end', index: 0, block: { type: 'text', text: 'Done.' } }
    yield { type: 'usage', usage: { inputTokens: 1, outputTokens: 1 } }
    yield { type: 'finish', reason: { kind: 'stop' } }
  }

  constructor(private readonly ctx: Context) {
    super()
  }
}

class MemorySessionDataService extends SessionDataService {
  protected override createData(
    header: SessionHeader,
    options: SessionDataCreateOptions,
  ): Promise<SessionData> {
    return Promise.resolve().then(
      () =>
        new ArraySessionData(
          checkSessionLog(header.id, header, options.seed, options.inheritedEventCount, 'snapshot'),
          this,
        ),
    )
  }

  open(id: SessionId, _options: SessionDataWriteOptions | SessionDataReadOptions): Promise<never> {
    return Promise.reject(new SessionPersistenceNotFoundError(id))
  }
}

class MemoryStorageBackend implements StorageBackend {
  private readonly units = new Map<string, MemoryStorageUnit>()
  private closed = false

  readonly kv = {
    open: async (descriptor: KvUnitDescriptor): Promise<KvUnit> => {
      if (this.closed) throw new Error('closed')
      if (this.units.has(descriptor.name)) throw new Error(`unit '${descriptor.name}' open`)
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
    if (this.closed) throw new Error('closed')
    return structuredClone({ tables: this.tables, global: this.global })
  }

  async putRecord(table: string, key: string, value: unknown) {
    const records = this.tables[table] ?? {}
    records[key] = structuredClone(value)
    this.tables[table] = records
  }

  async deleteRecord(table: string, key: string) {
    delete this.tables[table]?.[key]
  }

  async deleteRecords(table: string, keys: readonly string[]) {
    for (const key of keys) delete this.tables[table]?.[key]
  }

  async setGlobal(value: unknown) {
    this.global = structuredClone(value)
  }

  async close() {
    if (this.closed) return
    this.closed = true
    this.onClose()
  }
}

function toolCallChunks(id: string, name: string, args: string): readonly StreamChunk[] {
  return [
    { type: 'block-start', index: 0, blockType: 'tool-call' },
    { type: 'tool-call-delta', index: 0, id: id as never, name, argumentsDelta: args },
    {
      type: 'block-end',
      index: 0,
      block: { type: 'tool-call', id: id as never, name, arguments: args },
    },
    { type: 'usage', usage: { inputTokens: 1, outputTokens: 1 } },
    { type: 'finish', reason: { kind: 'stop' } },
  ]
}

function textChunks(text: string): readonly StreamChunk[] {
  return [
    { type: 'block-start', index: 0, blockType: 'text' },
    { type: 'text-delta', index: 0, text },
    { type: 'block-end', index: 0, block: { type: 'text', text } },
    { type: 'usage', usage: { inputTokens: 1, outputTokens: 1 } },
    { type: 'finish', reason: { kind: 'stop' } },
  ]
}

async function waitFor(
  predicate: () => boolean | Promise<boolean>,
  timeoutMs = 5_000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (!(await predicate())) {
    if (Date.now() > deadline) throw new Error('timed out')
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
}

async function mountHost(workspace: string, _stateDir: string) {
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
  ctx.on('session/flush', async () => undefined)
  const adapter = new ScriptedAdapter(ctx)
  ctx.llm.registerAdapter(['test'], adapter)
  await ctx.plugin(GoalService, { defaultMaxGoalRounds: 2 })
  await ctx.plugin(ToolGoal, { blockedAfterConsecutiveRounds: 1 })
  await ctx.plugin(GoalRoundDriver)
  await ctx.plugin(GoalLoop)
  await ctx.plugin(Storage)
  await ctx.plugin({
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
  })
  await ctx.plugin(StorageDomain as never, { backend: 'memory' } as never)
  const workspaceValue = {
    id: 'ws1',
    title: 'Work',
    path: workspace,
    sessionIds: [] as string[],
    async attachSession(sessionId: string) {
      if (!workspaceValue.sessionIds.includes(sessionId)) workspaceValue.sessionIds.push(sessionId)
    },
  }
  ;(ctx.provide as unknown as (name: string, value: unknown) => unknown)('workspaceRegistry', {
    list: () => [workspaceValue],
    get: (id: string) => (id === 'ws1' ? workspaceValue : undefined),
    resolveBySession: () => (workspaceValue.sessionIds.length > 0 ? workspaceValue : undefined),
    archivedSessionIds: [] as string[],
  })
  ;(ctx.provide as unknown as (name: string, value: unknown) => unknown)('sessionController', {
    async create(request: { readonly sessionId: string; readonly workspaceId?: string }) {
      await ctx.agents.create({
        sessionId: request.sessionId as SessionId,
        agentOptions: { provider: 'test', model: 'test' },
      })
      if (request.workspaceId === 'ws1') await workspaceValue.attachSession(request.sessionId)
      return { sessionId: request.sessionId }
    },
    async resolveAgent(sessionId: string) {
      const agent = ctx.agents.get(sessionId as SessionId)
      return agent === undefined
        ? { error: new SessionPersistenceNotFoundError(sessionId as SessionId) }
        : { agent }
    },
  })
  ;(ctx.provide as unknown as (name: string, value: unknown) => unknown)('sessionPersistence', {
    async stat() {
      return undefined
    },
  })
  await ctx.plugin(ScheduleService, {})
  await waitFor(() => ctx.get('schedule') !== undefined)
  return { ctx, adapter }
}

describe('real ScheduleService delivery with goal-loop', () => {
  it('delivers a target-new automation task and creates its goal before the model request', async () => {
    const workspace = mkdtempSync(join(tmpdir(), 'dsh-goal-schedule-ws-'))
    const stateDir = mkdtempSync(join(tmpdir(), 'dsh-goal-schedule-state-'))
    tempDirs.push(workspace, stateDir)
    const { ctx, adapter } = await mountHost(workspace, stateDir)
    const schedule = ctx.get('schedule') as unknown as {
      create(request: Record<string, unknown>): Promise<{ id: string }>
      view(request: { id: string }): Promise<Record<string, unknown>>
      run(request: { id: string }): Promise<unknown>
    }
    const observed: Array<{ phase?: string; activation?: string; objective?: string }> = []
    adapter.script = (_options, index, innerCtx) => {
      const agent = innerCtx.agents.list()[0]
      const goal = agent === undefined ? undefined : innerCtx.goals.get(agent)
      if (index === 0) {
        observed.push({
          ...(goal?.phase === undefined ? {} : { phase: goal.phase }),
          ...(goal?.activation === undefined ? {} : { activation: goal.activation }),
          ...(goal?.objective === undefined ? {} : { objective: goal.objective }),
        })
        return textChunks('Work remains.')
      }
      if (index === 1 && agent !== undefined && goal !== undefined) {
        return toolCallChunks(
          'call-complete',
          'update_goal',
          JSON.stringify({ goal_id: goal.id, revision: goal.revision, action: 'complete' }),
        )
      }
      return textChunks('Goal completed.')
    }
    const task = await schedule.create({
      title: 'Scheduled work',
      prompt: 'Do the real scheduled task',
      timing: { kind: 'every', every_seconds: 60 },
      target: { kind: 'new', create: { workspaceId: 'ws1' } },
    })
    await schedule.run({ id: task.id })
    await waitFor(() => {
      const goal =
        ctx.agents.list()[0] === undefined
          ? undefined
          : ctx.goals.get(ctx.agents.list()[0] as Agent)
      return goal?.phase === 'complete'
    })
    expect(observed).toHaveLength(1)
    expect(observed[0]).toMatchObject({
      phase: 'active',
      activation: 'armed',
    })
    expect(observed[0]?.objective).toContain('Do the real scheduled task')
    const view = await schedule.view({ id: task.id })
    expect((view.lastDelivery as { targetSessionId?: string } | undefined)?.targetSessionId).toBe(
      ctx.agents.list()[0]?.id,
    )
    const sessionEvents = ctx.agents.list()[0]?.session.snapshotEvents() ?? []
    expect(
      sessionEvents.some(
        (event) =>
          event.type === 'user/message' &&
          (event.data.source as { kind?: string } | undefined)?.kind === 'schedule',
      ),
    ).toBe(true)
    expect(adapter.requests.length).toBe(3)
  }, 15_000)

  it('does not create a hook goal for a reminder delivered to an existing session', async () => {
    const workspace = mkdtempSync(join(tmpdir(), 'dsh-goal-schedule-human-ws-'))
    const stateDir = mkdtempSync(join(tmpdir(), 'dsh-goal-schedule-human-state-'))
    tempDirs.push(workspace, stateDir)
    const { ctx, adapter } = await mountHost(workspace, stateDir)
    const handle = await ctx.agents.create({
      sessionId: 'human-session' as SessionId,
      meta: { cwd: workspace },
      agentOptions: { provider: 'test', model: 'test' },
    })
    const human = handle.agent
    const schedule = ctx.get('schedule') as unknown as {
      create(request: Record<string, unknown>): Promise<{ id: string }>
      run(request: { id: string }): Promise<unknown>
    }
    const task = await schedule.create({
      title: 'Reminder',
      prompt: 'Just a reminder',
      timing: { kind: 'every', every_seconds: 60 },
      target: { kind: 'session', sessionId: 'human-session' },
    })
    adapter.script = () => textChunks('Reminder received.')
    await schedule.run({ id: task.id })
    await waitFor(() => adapter.requests.length >= 1)
    await human.whenIdle().catch(() => undefined)
    expect(ctx.goals.get(human)).toBeUndefined()
    expect(adapter.requests).toHaveLength(1)
  }, 15_000)

  it('runs Dependencies admission and finish from a real ScheduleService delivery', async () => {
    const workspace = mkdtempSync(join(tmpdir(), 'dsh-goal-schedule-deps-ws-'))
    const stateDir = mkdtempSync(join(tmpdir(), 'dsh-goal-schedule-deps-state-'))
    const dependencyState = join(workspace, 'dependencies-state')
    tempDirs.push(workspace, stateDir, dependencyState)
    const { ctx, adapter } = await mountHost(workspace, stateDir)
    const schedule = ctx.get('schedule') as unknown as {
      catalog(): Promise<readonly { readonly id: string }[]>
      run(request: { id: string }): Promise<unknown>
    }
    applyDependencies(ctx as never, { remoteAgentsStateDir: join(workspace, 'remote-agents') }, {
      stateDir: dependencyState,
      now: () => Date.now(),
      timeZone: 'UTC',
      git: fakeGit({
        [workspace]: { git: true, remote: 'https://github.com/Org/RepoA.git' },
      }),
      log: () => undefined,
      reconcileIntervalMs: 0,
    } as never)
    await waitFor(async () => (await schedule.catalog()).length === 1)
    const task = (await schedule.catalog())[0]
    if (task === undefined) throw new Error('dependencies schedule task missing')
    adapter.script = (_options, index, innerCtx) => {
      const agent = innerCtx.agents.list()[0]
      const goal = agent === undefined ? undefined : innerCtx.goals.get(agent)
      if (index === 0) return toolCallChunks('call-real-admit', 'dependencies_admit', '{}')
      if (index === 1) return textChunks('Work remains.')
      if (index === 2)
        return toolCallChunks(
          'call-real-finish',
          'dependencies_finish',
          JSON.stringify({ outcome: 'completed', summary: 'real schedule' }),
        )
      if (index === 3 && agent !== undefined && goal !== undefined) {
        return toolCallChunks(
          'call-real-complete',
          'update_goal',
          JSON.stringify({ goal_id: goal.id, revision: goal.revision, action: 'complete' }),
        )
      }
      return textChunks('Goal completed.')
    }
    await schedule.run({ id: task.id })
    await waitFor(() => {
      const agent = ctx.agents.list()[0]
      return agent !== undefined && ctx.goals.get(agent as Agent)?.phase === 'complete'
    }, 15_000)
    const occurrence = Object.values(readJournal(dependencyState).occurrences)[0]
    expect(occurrence).toMatchObject({ state: 'completed', summary: 'real schedule' })
    expect(adapter.requests.length).toBe(5)
    const results = ctx.agents
      .list()[0]
      ?.session.snapshotEvents()
      .filter((event) => event.type === 'tool/result')
      .flatMap((event) => {
        const content = (event.data as { message?: { content?: unknown } }).message?.content
        return Array.isArray(content)
          ? content.map((block) =>
              typeof block === 'object' && block !== null && 'text' in block
                ? String((block as { text?: unknown }).text ?? '')
                : '',
            )
          : []
      })
    expect((results ?? []).some((text) => text.includes('"recorded": true'))).toBe(true)
  }, 20_000)
})
