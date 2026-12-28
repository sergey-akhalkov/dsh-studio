import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { join, relative, resolve, sep } from 'node:path'
import {
  type AdapterCaller,
  type AdapterCreateRequest,
  type AdapterCreateResult,
  type AdapterPromptContentPart,
  type AdapterPromptRequest,
  type AdapterPromptResult,
  type AdapterResourceSlot,
  type AdapterSessionRow,
  type AdapterStopRequest,
  type AdapterStopResult,
  InteractionAuthority,
  NodeEventQueue,
} from '@dsh-studio/mesh-core'
import { afterEach, describe, expect, it } from 'vitest'
import {
  applyBoardCommand,
  type BoardCommand,
  type BoardCommandResult,
  type BoardState,
  emptyBoardState,
} from '../../src/host/board.js'
import {
  createOrchestrationTools,
  type LeadCaller,
  type LeaderLeaseStatus,
  type OrchestrationLeadService,
  type OrchestrationTools,
  type OrchestrationWorker,
  type OrchestrationWorkers,
  REMOTE_AGENT_TOOL_NAMES,
  type RemoteAgentToolDefinition,
  registerOrchestrationTools,
  type WorkerPlacementInfo,
} from '../../src/host/tools.js'
import {
  type WorkerNodeAdapter,
  WorkerSupervisor,
  type WorkerSupervisorOptions,
  type WorkerTaskRequest,
  type WorkerWorkspace,
} from '../../src/host/worker.js'

const fixtureRoots: string[] = []

afterEach(() => {
  const base = resolve('.tmp')
  const targets = fixtureRoots.splice(0)
  for (const target of targets) {
    const resolved = resolve(target)
    const rel = relative(base, resolved)
    if (
      rel !== '' &&
      !rel.startsWith('..') &&
      !rel.startsWith(sep) &&
      rel.includes('remote-agents-tools-')
    ) {
      rmSync(resolved, { recursive: true, force: true })
    }
  }
})

interface FakeSessionState {
  readonly sessionId: string
  readonly cwd?: string
  running: boolean
  readonly prompts: { readonly requestId: string; readonly text: string }[]
}

class FakeWorkerAdapter implements WorkerNodeAdapter {
  readonly sessions = new Map<string, FakeSessionState>()
  readonly creates = new Map<string, string>()
  readonly promptRequests = new Map<string, { readonly sessionId: string; readonly text: string }>()
  readonly stopRequests = new Map<string, boolean>()
  createCalls = 0
  promptCalls = 0
  stopCalls = 0
  stopConfirmed = true
  onPrompt: (() => void) | undefined

  async create(
    _caller: AdapterCaller,
    request: AdapterCreateRequest,
  ): Promise<AdapterCreateResult> {
    const existing = this.creates.get(request.requestId)
    if (existing !== undefined) return { sessionId: existing }
    this.createCalls += 1
    const sessionId = `helper-${this.createCalls}`
    this.creates.set(request.requestId, sessionId)
    this.sessions.set(sessionId, {
      sessionId,
      ...(request.cwd === undefined ? {} : { cwd: request.cwd }),
      running: true,
      prompts: [],
    })
    return { sessionId }
  }

  async prompt(
    _caller: AdapterCaller,
    request: AdapterPromptRequest,
  ): Promise<AdapterPromptResult> {
    if (this.promptRequests.has(request.requestId)) {
      return { accepted: true, outcome: 'delivered' }
    }
    const session = this.sessions.get(request.sessionId)
    if (session === undefined) {
      return { accepted: true, outcome: 'unavailable', notice: 'session is missing' }
    }
    let text = request.text ?? ''
    if (request.content !== undefined) {
      text = request.content
        .map((part: AdapterPromptContentPart) => (part.type === 'text' ? part.text : ''))
        .join('')
    }
    this.promptCalls += 1
    this.promptRequests.set(request.requestId, { sessionId: request.sessionId, text })
    session.prompts.push({ requestId: request.requestId, text })
    this.onPrompt?.()
    return { accepted: true, outcome: 'delivered' }
  }

  async stopRun(_caller: AdapterCaller, request: AdapterStopRequest): Promise<AdapterStopResult> {
    const existing = this.stopRequests.get(request.requestId)
    if (existing !== undefined) {
      return existing ? { stopped: true } : { stopped: false, notice: 'stop not confirmed' }
    }
    this.stopCalls += 1
    if (!this.stopConfirmed) {
      this.stopRequests.set(request.requestId, false)
      return { stopped: false, notice: 'stop not confirmed' }
    }
    this.stopRequests.set(request.requestId, true)
    const session = this.sessions.get(request.sessionId)
    if (session !== undefined) session.running = false
    return { stopped: true }
  }

  async listSessions(_caller: AdapterCaller): Promise<readonly AdapterSessionRow[]> {
    return [...this.sessions.values()].map((session) => ({
      sessionId: session.sessionId,
      title: session.sessionId,
      running: session.running,
      archived: false,
      ...(session.cwd === undefined ? {} : { cwd: session.cwd }),
    }))
  }
}

interface WorkerFixtureOptions {
  readonly nodeId: string
  readonly dirRoot: string
  readonly maxConcurrentRuns?: number
  readonly resourceSlots?: readonly AdapterResourceSlot[]
  readonly os?: string
  readonly labels?: readonly string[]
  readonly workspaces?: readonly string[]
  readonly presets?: readonly string[]
  readonly defaultTimeBudgetMs?: number
  readonly maxTimeBudgetMs?: number
  readonly now?: number
}

class WorkerFixture {
  readonly nodeId: string
  readonly root: string
  readonly workspacePath: string
  readonly adapter = new FakeWorkerAdapter()
  readonly events: NodeEventQueue
  readonly interactions: InteractionAuthority
  readonly supervisor: WorkerSupervisor
  readonly resources: readonly AdapterResourceSlot[]
  readonly os: string
  readonly labels: readonly string[]
  readonly workspaces: readonly string[]
  readonly presets: readonly string[]
  now: number

  constructor(options: WorkerFixtureOptions) {
    this.nodeId = options.nodeId
    this.root = join(options.dirRoot, options.nodeId)
    this.workspacePath = join(this.root, 'workspace')
    mkdirSync(this.workspacePath, { recursive: true })
    this.now = options.now ?? 10_000
    this.os = options.os ?? 'linux'
    this.labels = options.labels ?? []
    this.workspaces = options.workspaces ?? ['project']
    this.presets = options.presets ?? ['standard']
    this.resources = options.resourceSlots ?? []
    this.events = new NodeEventQueue({
      statePath: join(this.root, 'events.json'),
      maxEntries: 128,
      maxBytes: 1_000_000,
      reserveBytesPerEvent: 4096,
    })
    this.interactions = new InteractionAuthority({
      nodeId: this.nodeId,
      statePath: join(this.root, 'interactions.json'),
    })
    const workspaces: WorkerWorkspace[] = this.workspaces.map((id) => ({
      id,
      title: id,
      path: this.workspacePath,
    }))
    const supervisorOptions: WorkerSupervisorOptions = {
      nodeId: this.nodeId,
      statePath: join(this.root, 'supervisor.json'),
      adapter: this.adapter,
      events: this.events,
      interactions: this.interactions,
      workspaces,
      allowedWorkspaceRoots: [this.root],
      resourceSlots: this.resources,
      maxConcurrentRuns: options.maxConcurrentRuns ?? 4,
      defaultTimeBudgetMs: options.defaultTimeBudgetMs ?? 60_000,
      defaultCostBudget: 1_000_000,
      clock: () => this.now,
      ...(options.maxTimeBudgetMs === undefined
        ? {}
        : { maxTimeBudgetMs: options.maxTimeBudgetMs }),
    }
    this.supervisor = new WorkerSupervisor(supervisorOptions)
  }

  placementInfo(): WorkerPlacementInfo {
    const status = this.supervisor.status()
    return {
      nodeId: this.nodeId,
      online: status.online,
      revoked: status.revoked,
      os: this.os,
      labels: [...this.labels],
      workspaces: [...this.workspaces],
      presets: [...this.presets],
      resources: this.resources.map((slot) => {
        const capacity = slot.capacity ?? 1
        const locked = status.resourceLocks.filter((lock) => lock.resource === slot.id).length
        return {
          id: slot.id,
          capacity,
          available: Math.max(0, capacity - locked),
          ...(slot.labels === undefined ? {} : { labels: [...slot.labels] }),
        }
      }),
      maxConcurrentRuns: status.maxConcurrentRuns,
      activeRuns: status.activeRuns,
      availableRuns: status.availableRuns,
      saturated: status.saturated,
      queueBackpressured: status.queue.backpressured,
      resourceLocks: status.resourceLocks.map((lock) => ({ ...lock })),
    }
  }
}

class TestWorkerDirectory implements OrchestrationWorkers {
  readonly fixtures = new Map<string, WorkerFixture>()
  private readonly overrides = new Map<string, OrchestrationWorker>()

  add(fixture: WorkerFixture): WorkerFixture {
    this.fixtures.set(fixture.nodeId, fixture)
    return fixture
  }

  overrideEndpoint(nodeId: string, endpoint: OrchestrationWorker | undefined): void {
    if (endpoint === undefined) this.overrides.delete(nodeId)
    else this.overrides.set(nodeId, endpoint)
  }

  list(): readonly WorkerPlacementInfo[] {
    return [...this.fixtures.values()].map((fixture) => fixture.placementInfo())
  }

  get(nodeId: string): OrchestrationWorker | undefined {
    const override = this.overrides.get(nodeId)
    if (override !== undefined) return override
    return this.fixtures.get(nodeId)?.supervisor
  }
}

class TestLead implements OrchestrationLeadService {
  state: BoardState = emptyBoardState()
  lease: LeaderLeaseStatus = {
    active: true,
    quorum: true,
    term: 1,
    epoch: 1,
    leaderNodeId: 'leader-a',
  }
  readonly sessions = new Map<string, LeadCaller>()
  readonly commands: BoardCommand[] = []
  authorityChecks = 0

  registerSession(caller: LeadCaller): void {
    this.sessions.set(caller.sessionId, { ...caller })
  }

  updateSession(caller: LeadCaller): void {
    this.sessions.set(caller.sessionId, { ...caller })
  }

  bind(caller: LeadCaller, commandId: string): void {
    const applied = applyBoardCommand(this.state, {
      id: commandId,
      kind: 'lead.bind',
      nodeId: caller.nodeId,
      sessionId: caller.sessionId,
      term: caller.term,
      epoch: caller.epoch,
      at: 1,
    })
    this.state = applied.state
    if (!applied.result.ok) throw new Error(`bind failed: ${applied.result.code}`)
  }

  direct(command: BoardCommand): BoardCommandResult {
    const applied = applyBoardCommand(this.state, command)
    this.state = applied.state
    return applied.result
  }

  leaseStatus(): LeaderLeaseStatus {
    return { ...this.lease }
  }

  async resolveLeadCaller(input: {
    readonly sessionId: string
    readonly nodeId?: string
  }): Promise<LeadCaller> {
    const caller = this.sessions.get(input.sessionId)
    if (caller === undefined) {
      const error = new Error('caller session is not a bound lead session') as Error & {
        code?: string
      }
      error.code = 'not-bound-lead'
      throw error
    }
    return { ...caller }
  }

  assertLeadAuthority(caller: LeadCaller): LeadCaller {
    this.authorityChecks += 1
    return { ...caller }
  }

  boardState(): BoardState {
    return this.state
  }

  async applyBoardCommand(caller: LeadCaller, command: BoardCommand): Promise<BoardCommandResult> {
    if (command.kind === 'lead.bind') {
      const error = new Error('lead binding is admin-only') as Error & { code?: string }
      error.code = 'admin-forbidden'
      throw error
    }
    const current = this.sessions.get(caller.sessionId)
    if (
      current === undefined ||
      current.nodeId !== caller.nodeId ||
      current.term !== caller.term ||
      current.epoch !== caller.epoch
    ) {
      const error = new Error('caller no longer matches the authenticated session') as Error & {
        code?: string
      }
      error.code = 'stale-leadership'
      throw error
    }
    const binding = this.state.leadBinding
    if (
      binding === undefined ||
      binding.nodeId !== caller.nodeId ||
      binding.sessionId !== caller.sessionId ||
      binding.term !== caller.term ||
      binding.epoch !== caller.epoch
    ) {
      const error = new Error('caller is not the bound lead') as Error & { code?: string }
      error.code = 'not-bound-lead'
      throw error
    }
    this.commands.push(command)
    const applied = applyBoardCommand(this.state, command)
    this.state = applied.state
    return applied.result
  }
}

interface HarnessOptions {
  readonly workerA?: Partial<Omit<WorkerFixtureOptions, 'nodeId' | 'dirRoot'>>
  readonly workerB?: Partial<Omit<WorkerFixtureOptions, 'nodeId' | 'dirRoot'>>
  readonly bind?: boolean
}

interface Harness {
  readonly root: string
  readonly clock: { value: number }
  readonly lead: TestLead
  readonly directory: TestWorkerDirectory
  readonly workerA: WorkerFixture
  readonly workerB: WorkerFixture
  readonly runtime: OrchestrationTools
  readonly leader1: LeadCaller
  readonly leader2: LeadCaller
  setSleepHook(hook: ((ms: number) => void | Promise<void>) | undefined): void
}

function makeHarness(options: HarnessOptions = {}): Harness {
  const base = resolve('.tmp')
  mkdirSync(base, { recursive: true })
  const root = mkdtempSync(join(base, 'remote-agents-tools-'))
  fixtureRoots.push(root)
  const directory = new TestWorkerDirectory()
  const workerA = directory.add(
    new WorkerFixture({ ...options.workerA, nodeId: 'worker-a', dirRoot: root }),
  )
  const workerB = directory.add(
    new WorkerFixture({ ...options.workerB, nodeId: 'worker-b', dirRoot: root }),
  )
  const lead = new TestLead()
  const leader1: LeadCaller = {
    nodeId: 'leader-a',
    sessionId: 'leader-session-1',
    term: 1,
    epoch: 1,
  }
  const leader2: LeadCaller = {
    nodeId: 'leader-a',
    sessionId: 'leader-session-2',
    term: 1,
    epoch: 1,
  }
  lead.registerSession(leader1)
  lead.registerSession(leader2)
  if (options.bind !== false) lead.bind(leader1, 'bind-term-1')
  const clock = { value: 1000 }
  let sleepHook: ((ms: number) => void | Promise<void>) | undefined
  let idCounter = 0
  const runtime = createOrchestrationTools({
    lead,
    workers: directory,
    now: () => clock.value,
    newId: () => `id-${++idCounter}`,
    sleep: async (ms) => {
      const hook = sleepHook
      if (hook !== undefined) {
        sleepHook = undefined
        await hook(ms)
      }
      clock.value += ms
    },
  })
  return {
    root,
    clock,
    lead,
    directory,
    workerA,
    workerB,
    runtime,
    leader1,
    leader2,
    setSleepHook: (hook) => {
      sleepHook = hook
    },
  }
}

type JsonRecord = Record<string, unknown>

function asRecord(value: unknown): JsonRecord {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error('expected an object')
  }
  return value as JsonRecord
}

function asArray(value: unknown): unknown[] {
  if (!Array.isArray(value)) throw new Error('expected an array')
  return value
}

function findTool(runtime: OrchestrationTools, name: string): RemoteAgentToolDefinition {
  const definition = runtime.definitions.find((item) => item.name === name)
  if (definition === undefined) throw new Error(`tool ${name} is not registered`)
  return definition
}

function makeExec(sessionId: string): { readonly agent: unknown } {
  return { agent: { session: { id: sessionId } } }
}

async function callTool(
  runtime: OrchestrationTools,
  name: string,
  args: unknown,
  sessionId = 'leader-session-1',
): Promise<JsonRecord> {
  const definition = findTool(runtime, name)
  const value = await definition.execute(args, makeExec(sessionId))
  return asRecord(value)
}

async function expectRefusal(promise: Promise<unknown>, code: string): Promise<void> {
  await expect(promise).rejects.toMatchObject({ code })
}

async function settle(
  promise: Promise<unknown>,
): Promise<
  { readonly ok: true; readonly value: unknown } | { readonly ok: false; readonly code?: unknown }
> {
  try {
    return { ok: true, value: await promise }
  } catch (error) {
    return { ok: false, code: isRecordLike(error) ? error.code : undefined }
  }
}

function isRecordLike(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function taskFrom(result: unknown, taskId: string): JsonRecord {
  const record = asRecord(result)
  const single = record.task
  if (isRecordLike(single) && single.id === taskId) return single as JsonRecord
  const task = asArray(record.tasks)
    .map(asRecord)
    .find((item) => item.id === taskId)
  if (task === undefined) throw new Error(`task ${taskId} missing from status`)
  return task
}

function attentionFrom(result: unknown): JsonRecord[] {
  return asArray(asRecord(result).attention).map(asRecord)
}

function attemptOf(task: JsonRecord): JsonRecord {
  const attempts = asArray(task.attempts).map(asRecord)
  const last = attempts.at(-1)
  if (last === undefined) throw new Error('task has no attempts')
  return last
}

async function createTask(
  runtime: OrchestrationTools,
  taskId: string,
  sessionId = 'leader-session-1',
): Promise<JsonRecord> {
  return await callTool(
    runtime,
    'remote_agents_create_task',
    { taskId, title: `Task ${taskId}`, commandId: `create-${taskId}` },
    sessionId,
  )
}

describe('remote-agents orchestration tools', () => {
  it('registers only strict model orchestration tools and refuses admin or approval fields', async () => {
    const h = makeHarness()
    expect(h.runtime.definitions.map((definition) => definition.name)).toEqual([
      ...REMOTE_AGENT_TOOL_NAMES,
    ])
    const forbiddenName = /(approve|reject|bind|replace|admin|revoke|pair|enroll|role)/i
    for (const definition of h.runtime.definitions) {
      expect(forbiddenName.test(definition.name)).toBe(false)
      expect(definition.description.length).toBeGreaterThan(20)
      expect(definition.parameters).toMatchObject({
        type: 'object',
        additionalProperties: false,
      })
      expect(definition.output.schema).toMatchObject({ type: 'object' })
      const rendered = definition.output.render({}, { ok: true })
      expect(asRecord(rendered[0]).type).toBe('text')
      expect(typeof definition.execute).toBe('function')
    }
    const registered: RemoteAgentToolDefinition[] = []
    const disposed: string[] = []
    const dispose = h.runtime.register({
      register(definition: RemoteAgentToolDefinition) {
        registered.push(definition)
        return () => {
          disposed.push(definition.name)
        }
      },
    })
    expect(registered.map((definition) => definition.name)).toEqual([...REMOTE_AGENT_TOOL_NAMES])
    dispose()
    expect(disposed).toEqual([...REMOTE_AGENT_TOOL_NAMES])

    const secondRegistry: RemoteAgentToolDefinition[] = []
    const registeredRuntime = registerOrchestrationTools(
      {
        register(definition: RemoteAgentToolDefinition) {
          secondRegistry.push(definition)
        },
      },
      { lead: h.lead, workers: h.directory },
    )
    expect(registeredRuntime.definitions).toHaveLength(REMOTE_AGENT_TOOL_NAMES.length)
    expect(secondRegistry).toHaveLength(REMOTE_AGENT_TOOL_NAMES.length)

    for (const definition of h.runtime.definitions) {
      await expectRefusal(
        definition.execute(
          { approve: true, decision: 'allow', action: 'bind' },
          makeExec('leader-session-1'),
        ),
        'invalid-arguments',
      )
      await expectRefusal(
        definition.execute(
          { nodeId: 'leader-a', sessionId: 'leader-session-1', term: 1, epoch: 1 },
          makeExec('leader-session-1'),
        ),
        'invalid-arguments',
      )
    }
    expect(h.lead.state.revision).toBe(1)
    expect(h.lead.commands).toHaveLength(0)
    expect(h.workerA.adapter.promptCalls).toBe(0)
    expect(h.workerB.adapter.promptCalls).toBe(0)
  })

  it('refuses every non-bound, stale, offline and no-quorum caller before mutation', async () => {
    const h = makeHarness()
    const baseState = JSON.stringify(h.lead.state)
    const baseCommands = h.lead.commands.length
    for (const definition of h.runtime.definitions) {
      await expectRefusal(definition.execute({}, makeExec('leader-session-2')), 'not-bound-lead')
    }
    await expectRefusal(
      findTool(h.runtime, 'remote_agents_status').execute({}, {}),
      'unauthenticated',
    )
    await expectRefusal(
      callTool(h.runtime, 'remote_agents_status', {}, 'helper-session-x'),
      'not-bound-lead',
    )
    h.lead.registerSession({
      nodeId: 'worker-a',
      sessionId: 'helper-session',
      term: 1,
      epoch: 1,
    })
    await expectRefusal(
      callTool(h.runtime, 'remote_agents_status', {}, 'helper-session'),
      'not-leader',
    )
    h.lead.lease = { ...h.lead.lease, term: 2 }
    await expectRefusal(
      callTool(h.runtime, 'remote_agents_create_task', { title: 'stale' }),
      'stale-leadership',
    )
    h.lead.lease = {
      active: true,
      quorum: true,
      term: 1,
      epoch: 1,
      leaderNodeId: 'leader-a',
    }
    const leaseCases: readonly [Partial<LeaderLeaseStatus>, string][] = [
      [{ online: false }, 'offline'],
      [{ quorum: false }, 'no-quorum'],
      [{ active: false }, 'no-active-lease'],
      [{ leaderNodeId: 'leader-b' }, 'not-leader'],
    ]
    for (const [patch, code] of leaseCases) {
      const original = h.lead.lease
      h.lead.lease = { ...original, ...patch }
      await expectRefusal(callTool(h.runtime, 'remote_agents_create_task', { title: 'nope' }), code)
      h.lead.lease = original
    }
    expect(JSON.stringify(h.lead.state)).toBe(baseState)
    expect(h.lead.commands).toHaveLength(baseCommands)
    expect(h.workerA.adapter.promptCalls + h.workerB.adapter.promptCalls).toBe(0)

    const unboundLead = new TestLead()
    unboundLead.registerSession({
      nodeId: 'leader-a',
      sessionId: 'leader-session-1',
      term: 1,
      epoch: 1,
    })
    const unboundRuntime = createOrchestrationTools({
      lead: unboundLead,
      workers: h.directory,
      now: () => h.clock.value,
      newId: () => 'unbound-id',
    })
    await expectRefusal(callTool(unboundRuntime, 'remote_agents_status', {}), 'lead-not-bound')
    expect(unboundLead.commands).toHaveLength(0)

    await createTask(h.runtime, 'fence-task')
    const beforeFence = JSON.stringify(h.lead.state)
    const beforeCommands = h.lead.commands.length
    h.workerA.adapter.onPrompt = () => {
      h.lead.lease = { ...h.lead.lease, active: false }
    }
    await expectRefusal(
      callTool(h.runtime, 'remote_agents_assign_task', {
        taskId: 'fence-task',
        workerId: 'worker-a',
        workspaceId: 'project',
        prompt: 'do the fenced work',
      }),
      'no-active-lease',
    )
    h.workerA.adapter.onPrompt = undefined
    h.lead.lease = {
      active: true,
      quorum: true,
      term: 1,
      epoch: 1,
      leaderNodeId: 'leader-a',
    }
    expect(JSON.stringify(h.lead.state)).toBe(beforeFence)
    expect(h.lead.commands).toHaveLength(beforeCommands)
    expect(h.workerA.supervisor.attempt('fence-task')?.status).toBe('stopped')
  })

  it('enforces dependency gating and exposes blocked reasons and unsatisfied prerequisites', async () => {
    const h = makeHarness()
    for (const taskId of ['a', 'b', 'c']) await createTask(h.runtime, taskId)
    const revisionBeforeDuplicate = h.lead.state.revision
    const duplicateCreate = await createTask(h.runtime, 'a')
    expect(duplicateCreate.duplicate).toBe(true)
    expect(h.lead.state.revision).toBe(revisionBeforeDuplicate)
    await callTool(h.runtime, 'remote_agents_add_dependency', {
      commandId: 'edge-a-b',
      prerequisite: 'a',
      dependent: 'b',
    })
    await callTool(h.runtime, 'remote_agents_add_dependency', {
      commandId: 'edge-b-c',
      prerequisite: 'b',
      dependent: 'c',
    })
    const duplicate = await callTool(h.runtime, 'remote_agents_add_dependency', {
      commandId: 'edge-a-b',
      prerequisite: 'a',
      dependent: 'b',
    })
    expect(duplicate.duplicate).toBe(true)
    const blockedStatus = await callTool(h.runtime, 'remote_agents_status', {})
    expect(taskFrom(blockedStatus, 'b')).toMatchObject({
      status: 'blocked',
      dependencies: ['a'],
      unsatisfiedPrerequisites: ['a'],
      blockedReasons: [{ dependency: 'a', status: 'accepted' }],
    })
    expect(taskFrom(blockedStatus, 'c')).toMatchObject({
      status: 'blocked',
      dependencies: ['b'],
      unsatisfiedPrerequisites: ['b'],
      blockedReasons: [{ dependency: 'b', status: 'blocked' }],
    })
    await expectRefusal(
      callTool(h.runtime, 'remote_agents_add_dependency', {
        prerequisite: 'a',
        dependent: 'a',
      }),
      'self-dependency',
    )
    await expectRefusal(
      callTool(h.runtime, 'remote_agents_add_dependency', {
        prerequisite: 'a',
        dependent: 'missing',
      }),
      'unknown-task',
    )
    await expectRefusal(
      callTool(h.runtime, 'remote_agents_add_dependency', {
        prerequisite: 'c',
        dependent: 'a',
      }),
      'dependency-cycle',
    )
    await expectRefusal(
      callTool(h.runtime, 'remote_agents_assign_task', {
        taskId: 'b',
        workerId: 'worker-a',
        workspaceId: 'project',
        prompt: 'blocked work',
      }),
      'task-not-ready',
    )
    expect(h.workerA.adapter.promptCalls).toBe(0)
    const assignedA = await callTool(h.runtime, 'remote_agents_assign_task', {
      commandId: 'assign-a',
      taskId: 'a',
      workerId: 'worker-a',
      workspaceId: 'project',
      prompt: 'do a',
      attemptId: 'attempt-a',
    })
    expect(assignedA.started).toBe(true)
    const runningA = taskFrom(await callTool(h.runtime, 'remote_agents_status', {}), 'a')
    expect(runningA.status).toBe('running')
    expect(attemptOf(runningA)).toMatchObject({
      attemptId: 'attempt-a',
      workerId: 'worker-a',
      term: 1,
      epoch: 1,
    })
    await expectRefusal(
      callTool(h.runtime, 'remote_agents_add_dependency', {
        prerequisite: 'c',
        dependent: 'a',
      }),
      'task-in-progress',
    )
    await h.workerA.supervisor.finishAttempt({
      taskId: 'a',
      attemptId: 'attempt-a',
      term: 1,
      epoch: 1,
      outcome: 'done',
      reference: { commit: 'abc' },
    })
    const afterA = await callTool(h.runtime, 'remote_agents_status', {})
    expect(taskFrom(afterA, 'a')).toMatchObject({
      status: 'done',
      result: { outcome: 'done', reference: { commit: 'abc' } },
    })
    expect(taskFrom(afterA, 'b').status).toBe('accepted')
    expect(taskFrom(afterA, 'c')).toMatchObject({
      status: 'blocked',
      unsatisfiedPrerequisites: ['b'],
      blockedReasons: [{ dependency: 'b', status: 'accepted' }],
    })
    await expectRefusal(
      callTool(h.runtime, 'remote_agents_add_dependency', {
        prerequisite: 'b',
        dependent: 'a',
      }),
      'task-in-progress',
    )

    for (const taskId of ['d', 'e']) await createTask(h.runtime, taskId)
    await callTool(h.runtime, 'remote_agents_add_dependency', {
      prerequisite: 'd',
      dependent: 'e',
    })
    await callTool(h.runtime, 'remote_agents_assign_task', {
      taskId: 'd',
      workerId: 'worker-a',
      workspaceId: 'project',
      prompt: 'do d',
      attemptId: 'attempt-d',
    })
    const stopped = await callTool(h.runtime, 'remote_agents_stop', {
      taskId: 'd',
      commandId: 'stop-d',
    })
    expect(stopped.stopped).toBe(true)
    const stoppedStatus = await callTool(h.runtime, 'remote_agents_status', {})
    expect(taskFrom(stoppedStatus, 'd').status).toBe('stopped')
    expect(taskFrom(stoppedStatus, 'e')).toMatchObject({
      status: 'blocked',
      unsatisfiedPrerequisites: ['d'],
      blockedReasons: [{ dependency: 'd', status: 'stopped' }],
    })
    const unlinked = await callTool(h.runtime, 'remote_agents_remove_dependency', {
      prerequisite: 'd',
      dependent: 'e',
    })
    expect(taskFrom(unlinked, 'e').status).toBe('accepted')

    for (const taskId of ['f', 'g']) await createTask(h.runtime, taskId)
    await callTool(h.runtime, 'remote_agents_add_dependency', {
      prerequisite: 'f',
      dependent: 'g',
    })
    await callTool(h.runtime, 'remote_agents_assign_task', {
      taskId: 'f',
      workerId: 'worker-b',
      workspaceId: 'project',
      prompt: 'do f',
      attemptId: 'attempt-f',
    })
    h.lead.direct({
      id: 'seed-unknown-f',
      kind: 'task.unknown',
      taskId: 'f',
      attemptId: 'attempt-f',
      at: 50,
    })
    const unknownStatus = await callTool(h.runtime, 'remote_agents_status', {})
    expect(taskFrom(unknownStatus, 'f').status).toBe('unknown')
    expect(taskFrom(unknownStatus, 'g')).toMatchObject({
      status: 'blocked',
      unsatisfiedPrerequisites: ['f'],
      blockedReasons: [{ dependency: 'f', status: 'unknown' }],
    })
    await h.workerB.supervisor.finishAttempt({
      taskId: 'f',
      attemptId: 'attempt-f',
      term: 1,
      epoch: 1,
      outcome: 'done',
      reference: { commit: 'f-result' },
    })
    const reconciled = await callTool(h.runtime, 'remote_agents_reconcile', {
      taskId: 'f',
      commandId: 'reconcile-f',
    })
    expect(reconciled.outcome).toBe('done')
    const afterF = await callTool(h.runtime, 'remote_agents_status', {})
    expect(taskFrom(afterF, 'f')).toMatchObject({
      status: 'done',
      result: { outcome: 'done', reference: { commit: 'f-result' } },
    })
    expect(taskFrom(afterF, 'g').status).toBe('accepted')
  })

  it('places tasks by explicit worker or constraints and exposes live capacity and refusals', async () => {
    const h = makeHarness({
      workerA: {
        maxConcurrentRuns: 2,
        resourceSlots: [{ id: 'build', capacity: 1, labels: ['heavy'] }],
        os: 'linux',
        labels: ['docker'],
        workspaces: ['project', 'reports'],
      },
      workerB: {
        maxConcurrentRuns: 1,
        resourceSlots: [{ id: 'build', capacity: 1 }],
        os: 'windows',
        labels: ['windows'],
        workspaces: ['project'],
      },
    })
    const all = await callTool(h.runtime, 'remote_agents_placement', {})
    const allWorkers = asArray(all.workers).map(asRecord)
    expect(allWorkers).toHaveLength(2)
    const placementA = allWorkers.find((worker) => worker.nodeId === 'worker-a')
    const placementB = allWorkers.find((worker) => worker.nodeId === 'worker-b')
    expect(placementA).toMatchObject({
      eligible: true,
      availableRuns: 2,
      saturated: false,
      os: 'linux',
    })
    expect(placementA?.resources).toEqual([
      { id: 'build', capacity: 1, available: 1, labels: ['heavy'] },
    ])
    expect(placementB).toMatchObject({ eligible: true, availableRuns: 1, os: 'windows' })

    const linuxOnly = await callTool(h.runtime, 'remote_agents_placement', {
      constraints: { os: 'linux' },
    })
    const linuxWorkers = asArray(linuxOnly.workers).map(asRecord)
    expect(linuxWorkers.find((worker) => worker.nodeId === 'worker-a')?.eligible).toBe(true)
    expect(linuxWorkers.find((worker) => worker.nodeId === 'worker-b')).toMatchObject({
      eligible: false,
      reasons: ['os-mismatch'],
    })
    const reports = await callTool(h.runtime, 'remote_agents_placement', {
      constraints: { workspace: 'reports' },
    })
    expect(
      asArray(reports.workers)
        .map(asRecord)
        .find((worker) => worker.nodeId === 'worker-b'),
    ).toMatchObject({ eligible: false, reasons: ['workspace-missing'] })
    const heavy = await callTool(h.runtime, 'remote_agents_placement', {
      constraints: { resources: ['heavy'] },
    })
    const heavyWorkers = asArray(heavy.workers).map(asRecord)
    expect(heavyWorkers.find((worker) => worker.nodeId === 'worker-a')?.eligible).toBe(true)
    expect(heavyWorkers.find((worker) => worker.nodeId === 'worker-b')).toMatchObject({
      eligible: false,
      reasons: ['resource-missing:heavy'],
    })
    const windows = await callTool(h.runtime, 'remote_agents_placement', {
      constraints: { labels: ['windows'] },
    })
    const windowsWorkers = asArray(windows.workers).map(asRecord)
    expect(windowsWorkers.find((worker) => worker.nodeId === 'worker-b')?.eligible).toBe(true)
    expect(windowsWorkers.find((worker) => worker.nodeId === 'worker-a')).toMatchObject({
      eligible: false,
      reasons: ['label-missing:windows'],
    })

    await createTask(h.runtime, 't1')
    const taskPlacement = await callTool(h.runtime, 'remote_agents_placement', {
      taskId: 't1',
      constraints: { os: 'linux', workspace: 'project', resources: ['build'] },
    })
    expect(taskPlacement.task).toMatchObject({ id: 't1', assignable: true })
    expect(
      asArray(taskPlacement.candidates)
        .map(asRecord)
        .map((item) => item.nodeId),
    ).toEqual(['worker-a'])
    const t1 = await callTool(h.runtime, 'remote_agents_assign_task', {
      commandId: 'assign-t1',
      taskId: 't1',
      attemptId: 'attempt-t1',
      constraints: { os: 'linux', workspace: 'project', resources: ['build'] },
      prompt: 't1 work',
    })
    expect(t1).toMatchObject({
      started: true,
      workerId: 'worker-a',
      attemptId: 'attempt-t1',
    })
    expect(h.workerA.adapter.promptCalls).toBe(1)

    const busyBuild = await callTool(h.runtime, 'remote_agents_placement', {
      constraints: { resources: ['build'] },
    })
    expect(
      asArray(busyBuild.workers)
        .map(asRecord)
        .find((worker) => worker.nodeId === 'worker-a'),
    ).toMatchObject({
      eligible: false,
      reasons: expect.arrayContaining(['resource-busy:build']),
    })
    expect(
      asArray(busyBuild.candidates)
        .map(asRecord)
        .map((item) => item.nodeId),
    ).toEqual(['worker-b'])

    await createTask(h.runtime, 'missing-workspace')
    await expectRefusal(
      callTool(h.runtime, 'remote_agents_assign_task', {
        taskId: 'missing-workspace',
        workerId: 'worker-a',
        workspaceId: 'missing',
        prompt: 'no workspace',
      }),
      'workspace-not-allowed',
    )
    expect(h.workerA.adapter.createCalls).toBe(1)
    expect(h.workerA.adapter.promptCalls).toBe(1)
    expect(
      taskFrom(
        await callTool(h.runtime, 'remote_agents_status', { taskId: 'missing-workspace' }),
        'missing-workspace',
      ).status,
    ).toBe('accepted')

    await createTask(h.runtime, 'resource-conflict-a')
    await expectRefusal(
      callTool(h.runtime, 'remote_agents_assign_task', {
        taskId: 'resource-conflict-a',
        workerId: 'worker-a',
        workspaceId: 'project',
        resources: ['build'],
        prompt: 'conflict on a',
      }),
      'resource-busy',
    )
    expect(h.workerA.adapter.createCalls).toBe(1)
    expect(h.workerA.adapter.promptCalls).toBe(1)
    expect(
      taskFrom(
        await callTool(h.runtime, 'remote_agents_status', { taskId: 'resource-conflict-a' }),
        'resource-conflict-a',
      ).status,
    ).toBe('accepted')

    await createTask(h.runtime, 't2')
    const t2 = await callTool(h.runtime, 'remote_agents_assign_task', {
      commandId: 'assign-t2',
      taskId: 't2',
      attemptId: 'attempt-t2',
      workerId: 'worker-a',
      workspaceId: 'project',
      prompt: 't2 work',
    })
    expect(t2.workerId).toBe('worker-a')
    expect(h.workerA.supervisor.status().saturated).toBe(true)
    await createTask(h.runtime, 'saturated')
    await expectRefusal(
      callTool(h.runtime, 'remote_agents_assign_task', {
        taskId: 'saturated',
        workerId: 'worker-a',
        workspaceId: 'project',
        prompt: 'too much',
      }),
      'saturated',
    )
    expect(h.workerA.adapter.createCalls).toBe(2)

    await createTask(h.runtime, 't3')
    const t3 = await callTool(h.runtime, 'remote_agents_assign_task', {
      commandId: 'assign-t3',
      taskId: 't3',
      attemptId: 'attempt-t3',
      constraints: { resources: ['build'] },
      workspaceId: 'project',
      prompt: 't3 work',
    })
    expect(t3.workerId).toBe('worker-b')
    expect(h.workerB.adapter.promptCalls).toBe(1)

    h.workerB.supervisor.setOnline(false)
    const offline = await callTool(h.runtime, 'remote_agents_placement', {})
    expect(
      asArray(offline.workers)
        .map(asRecord)
        .find((worker) => worker.nodeId === 'worker-b'),
    ).toMatchObject({ eligible: false, reasons: ['worker-offline', 'saturated'] })
    await createTask(h.runtime, 'offline-task')
    await expectRefusal(
      callTool(h.runtime, 'remote_agents_assign_task', {
        taskId: 'offline-task',
        workerId: 'worker-b',
        workspaceId: 'project',
        prompt: 'offline',
      }),
      'worker-offline',
    )
    h.workerB.supervisor.setOnline(true)
    h.workerB.supervisor.revoke()
    await createTask(h.runtime, 'revoked-task')
    await expectRefusal(
      callTool(h.runtime, 'remote_agents_assign_task', {
        taskId: 'revoked-task',
        workerId: 'worker-b',
        workspaceId: 'project',
        prompt: 'revoked',
      }),
      'worker-revoked',
    )
  })

  it('delivers follow-ups to the same helper session, handles attention, and waits for events', async () => {
    const h = makeHarness()
    await createTask(h.runtime, 't1')
    const started = await callTool(h.runtime, 'remote_agents_assign_task', {
      commandId: 'assign-t1',
      taskId: 't1',
      workerId: 'worker-a',
      workspaceId: 'project',
      prompt: 'initial prompt',
      attemptId: 'attempt-t1',
    })
    expect(started).toMatchObject({
      started: true,
      helperSessionId: 'helper-1',
      attemptId: 'attempt-t1',
    })
    expect(h.workerA.adapter.createCalls).toBe(1)
    expect(h.workerA.adapter.promptCalls).toBe(1)
    expect([...h.workerA.adapter.sessions.values()][0]?.prompts.map((item) => item.text)).toEqual([
      'initial prompt',
    ])

    await createTask(h.runtime, 'late')
    const assignedOnly = await callTool(h.runtime, 'remote_agents_assign_task', {
      commandId: 'assign-late',
      taskId: 'late',
      workerId: 'worker-b',
      attemptId: 'attempt-late',
    })
    expect(assignedOnly.started).toBe(false)
    expect(taskFrom(assignedOnly, 'late').status).toBe('assigned')
    expect(h.workerB.adapter.createCalls).toBe(0)
    const lateStarted = await callTool(h.runtime, 'remote_agents_prompt', {
      commandId: 'start-late',
      taskId: 'late',
      prompt: 'late prompt',
      workspaceId: 'project',
    })
    expect(lateStarted).toMatchObject({
      started: true,
      helperSessionId: 'helper-1',
      attemptId: 'attempt-late',
    })
    expect(taskFrom(lateStarted, 'late').status).toBe('running')
    expect([...h.workerB.adapter.sessions.values()][0]?.prompts.map((item) => item.text)).toEqual([
      'late prompt',
    ])

    const followUp = await callTool(h.runtime, 'remote_agents_prompt', {
      taskId: 't1',
      prompt: 'follow up prompt',
      requestId: 'req-1',
    })
    expect(followUp).toMatchObject({
      delivered: true,
      followUp: true,
      helperSessionId: 'helper-1',
      attemptId: 'attempt-t1',
    })
    expect(h.workerA.adapter.promptCalls).toBe(2)
    const session = [...h.workerA.adapter.sessions.values()][0]
    expect(session?.prompts.map((item) => item.text)).toEqual([
      'initial prompt',
      'follow up prompt',
    ])
    const retriedFollowUp = await callTool(h.runtime, 'remote_agents_prompt', {
      taskId: 't1',
      prompt: 'follow up prompt',
      requestId: 'req-1',
    })
    expect(retriedFollowUp.delivered).toBe(true)
    expect(h.workerA.adapter.promptCalls).toBe(2)
    await expectRefusal(
      callTool(h.runtime, 'remote_agents_prompt', {
        taskId: 't1',
        attemptId: 'wrong-attempt',
        prompt: 'stale follow up',
      }),
      'stale-attempt',
    )
    expect(h.workerA.adapter.promptCalls).toBe(2)
    expect(h.workerB.adapter.promptCalls).toBe(1)

    const attention = h.workerA.supervisor.requestAttention({
      interactionId: 'ask-1',
      taskId: 't1',
      attemptId: 'attempt-t1',
      kind: 'approval',
      request: { tool: 'shell', command: 'build' },
      requestId: 'request-ask-1',
      expiresAt: h.workerA.now + 10_000,
    })
    expect(attention.accepted).toBe(true)
    const waitingStatus = await callTool(h.runtime, 'remote_agents_status', {})
    expect(taskFrom(waitingStatus, 't1')).toMatchObject({
      status: 'waiting-human',
      attention: { id: 'ask-1' },
    })
    expect(attentionFrom(waitingStatus)).toEqual([
      {
        taskId: 't1',
        attentionId: 'ask-1',
        openedAt: 1000,
        status: 'waiting-human',
        kind: 'approval',
        attemptId: 'attempt-t1',
        expiresAt: 20_000,
        decisionState: 'pending',
      },
    ])
    expect(h.workerA.supervisor.pendingEvents().some((event) => event.kind === 'attention')).toBe(
      true,
    )
    await expectRefusal(
      callTool(h.runtime, 'remote_agents_prompt', { taskId: 't1', prompt: 'bypass' }),
      'attention-pending',
    )
    await expectRefusal(
      callTool(h.runtime, 'remote_agents_prompt', {
        taskId: 't1',
        prompt: 'approve please',
        approve: true,
      }),
      'invalid-arguments',
    )
    expect(h.workerA.supervisor.pendingInteractions().map((item) => item.id)).toEqual(['ask-1'])
    expect(h.workerA.adapter.promptCalls).toBe(2)

    const decided = h.workerA.supervisor.decideLocally({
      interactionId: 'ask-1',
      value: { allow: true },
      now: h.workerA.now,
    })
    expect(decided.status).toBe('answered')
    const resolvedWait = await callTool(h.runtime, 'remote_agents_wait', {
      taskId: 't1',
      timeoutMs: 0,
    })
    expect(resolvedWait).toMatchObject({ changed: true, timedOut: false })
    expect(asArray(resolvedWait.attention)).toHaveLength(0)
    expect(
      asArray(resolvedWait.events)
        .map(asRecord)
        .some((event) => event.action === 'attention-resolved'),
    ).toBe(true)
    const resumed = taskFrom(resolvedWait, 't1')
    expect(resumed.status).toBe('running')
    expect(resumed.attention).toBeUndefined()
    expect(h.workerA.supervisor.pendingEvents()).toHaveLength(0)

    const secondAttention = h.workerA.supervisor.requestAttention({
      interactionId: 'ask-2',
      taskId: 't1',
      attemptId: 'attempt-t1',
      kind: 'question',
      request: { question: 'proceed?' },
      requestId: 'request-ask-2',
      expiresAt: h.workerA.now + 10_000,
    })
    expect(secondAttention.accepted).toBe(true)
    await callTool(h.runtime, 'remote_agents_status', { taskId: 't1' })
    h.setSleepHook(() => {
      h.workerA.supervisor.decideLocally({
        interactionId: 'ask-2',
        value: { allow: false },
        now: h.workerA.now,
      })
    })
    const polledWait = await callTool(h.runtime, 'remote_agents_wait', {
      taskId: 't1',
      timeoutMs: 1000,
      pollMs: 10,
    })
    expect(polledWait).toMatchObject({ changed: true, timedOut: false })
    expect(taskFrom(polledWait, 't1').status).toBe('running')
    expect(h.workerA.supervisor.pendingEvents()).toHaveLength(0)

    const timedOut = await callTool(h.runtime, 'remote_agents_wait', {
      taskId: 't1',
      timeoutMs: 30,
      pollMs: 10,
    })
    expect(timedOut).toMatchObject({ changed: false, timedOut: true })
    expect(taskFrom(timedOut, 't1').status).toBe('running')

    const finished = await h.workerA.supervisor.finishAttempt({
      taskId: 't1',
      attemptId: 'attempt-t1',
      term: 1,
      epoch: 1,
      outcome: 'done',
      reference: { commit: 't1-result' },
    })
    expect(finished.ok).toBe(true)
    const terminalWait = await callTool(h.runtime, 'remote_agents_wait', {
      taskId: 't1',
      timeoutMs: 0,
    })
    expect(terminalWait).toMatchObject({ changed: true, timedOut: false })
    expect(taskFrom(terminalWait, 't1')).toMatchObject({
      status: 'done',
      result: { outcome: 'done', reference: { commit: 't1-result' } },
    })
    expect(
      asArray(terminalWait.events)
        .map(asRecord)
        .some((event) => event.action === 'task-completed'),
    ).toBe(true)
    expect(h.workerA.supervisor.pendingEvents()).toHaveLength(0)
    const stable = await callTool(h.runtime, 'remote_agents_status', {})
    expect(stable.revision).toBe(terminalWait.revision)
    expect(taskFrom(stable, 'late').status).toBe('running')
    await expectRefusal(
      callTool(h.runtime, 'remote_agents_stop', {
        taskId: 'late',
        attemptId: 'wrong-attempt',
      }),
      'stale-attempt',
    )
    h.workerB.adapter.stopConfirmed = false
    await expectRefusal(
      callTool(h.runtime, 'remote_agents_stop', {
        taskId: 'late',
        commandId: 'stop-late-1',
      }),
      'stop-not-confirmed',
    )
    expect(
      taskFrom(await callTool(h.runtime, 'remote_agents_status', { taskId: 'late' }), 'late')
        .status,
    ).toBe('running')
    h.workerB.adapter.stopConfirmed = true
    const stoppedLate = await callTool(h.runtime, 'remote_agents_stop', {
      taskId: 'late',
      commandId: 'stop-late-2',
    })
    expect(stoppedLate).toMatchObject({ stopped: true, acknowledged: true })
    expect(taskFrom(stoppedLate, 'late').status).toBe('stopped')
  })

  it('reconciles stale and unknown outcomes without bypassing worker fencing or budgets', async () => {
    const h = makeHarness({
      workerA: { maxTimeBudgetMs: 5_000 },
    })
    await createTask(h.runtime, 'budget')
    const budgetAssigned = await callTool(h.runtime, 'remote_agents_assign_task', {
      commandId: 'assign-budget',
      taskId: 'budget',
      workerId: 'worker-a',
      workspaceId: 'project',
      prompt: 'long run',
      attemptId: 'attempt-budget',
      timeBudgetMs: 60_000,
    })
    expect(budgetAssigned.started).toBe(true)
    expect(h.workerA.supervisor.attempt('budget')?.timeBudgetMs).toBe(5_000)
    h.workerA.now += 6_000
    const enforced = await h.workerA.supervisor.sweep(h.workerA.now)
    expect(enforced[0]).toMatchObject({ taskId: 'budget', reason: 'time-budget' })
    expect(h.workerA.supervisor.result('budget')).toMatchObject({
      outcome: 'stopped',
      reason: 'time-budget',
    })
    expect(h.lead.state.tasks.budget?.status).toBe('running')

    const newLeader: LeadCaller = {
      nodeId: 'leader-a',
      sessionId: 'leader-session-2',
      term: 2,
      epoch: 1,
    }
    h.lead.updateSession(newLeader)
    h.lead.lease = {
      active: true,
      quorum: true,
      term: 2,
      epoch: 1,
      leaderNodeId: 'leader-a',
    }
    h.lead.bind(newLeader, 'bind-term-2')
    const stateBeforeOldCall = JSON.stringify(h.lead.state)
    const commandsBeforeOldCall = h.lead.commands.length
    await expectRefusal(
      callTool(h.runtime, 'remote_agents_status', {}, 'leader-session-1'),
      'stale-leadership',
    )
    expect(JSON.stringify(h.lead.state)).toBe(stateBeforeOldCall)
    expect(h.lead.commands).toHaveLength(commandsBeforeOldCall)

    const reconciled = await callTool(
      h.runtime,
      'remote_agents_reconcile',
      { taskId: 'budget', commandId: 'reconcile-budget' },
      'leader-session-2',
    )
    expect(reconciled).toMatchObject({
      reconciled: true,
      outcome: 'stopped',
      attemptId: 'attempt-budget',
    })
    const stopped = taskFrom(reconciled, 'budget')
    expect(stopped.status).toBe('stopped')
    expect(stopped.result).toMatchObject({
      attemptId: 'attempt-budget',
      term: 1,
      epoch: 1,
      outcome: 'stopped',
    })
    const duplicateReconcile = await callTool(
      h.runtime,
      'remote_agents_reconcile',
      { taskId: 'budget', commandId: 'reconcile-budget' },
      'leader-session-2',
    )
    expect(duplicateReconcile.duplicate).toBe(true)
    expect(duplicateReconcile.revision).toBe(reconciled.revision)
    const syncedBudget = await callTool(h.runtime, 'remote_agents_status', {}, 'leader-session-2')
    expect(syncedBudget.revision).toBe(reconciled.revision)
    expect(h.workerA.supervisor.pendingEventsForTask('budget')).toHaveLength(0)

    await callTool(
      h.runtime,
      'remote_agents_create_task',
      { taskId: 'inflight', title: 'Inflight', commandId: 'create-inflight' },
      'leader-session-2',
    )
    await callTool(
      h.runtime,
      'remote_agents_assign_task',
      {
        commandId: 'assign-inflight',
        taskId: 'inflight',
        workerId: 'worker-b',
        workspaceId: 'project',
        prompt: 'inflight work',
        attemptId: 'attempt-inflight',
      },
      'leader-session-2',
    )
    await h.workerB.supervisor.finishAttempt({
      taskId: 'inflight',
      attemptId: 'attempt-inflight',
      term: 2,
      epoch: 1,
      outcome: 'done',
      reference: { commit: 'inflight-result' },
    })
    expect(h.lead.state.tasks.inflight?.status).toBe('running')
    const inflight = await callTool(
      h.runtime,
      'remote_agents_reconcile',
      { taskId: 'inflight', commandId: 'reconcile-inflight' },
      'leader-session-2',
    )
    expect(inflight.outcome).toBe('done')
    expect(taskFrom(inflight, 'inflight')).toMatchObject({
      status: 'done',
      result: { outcome: 'done', reference: { commit: 'inflight-result' } },
    })

    await callTool(
      h.runtime,
      'remote_agents_create_task',
      { taskId: 'unconfirmed', title: 'Unconfirmed', commandId: 'create-unconfirmed' },
      'leader-session-2',
    )
    await callTool(
      h.runtime,
      'remote_agents_assign_task',
      {
        commandId: 'assign-unconfirmed',
        taskId: 'unconfirmed',
        workerId: 'worker-a',
        workspaceId: 'project',
        prompt: 'unconfirmed work',
        attemptId: 'attempt-unconfirmed',
      },
      'leader-session-2',
    )
    h.lead.direct({
      id: 'seed-unknown-unconfirmed',
      kind: 'task.unknown',
      taskId: 'unconfirmed',
      attemptId: 'attempt-unconfirmed',
      at: 60,
    })
    const observedRunning = await callTool(
      h.runtime,
      'remote_agents_reconcile',
      { taskId: 'unconfirmed', commandId: 'reconcile-unconfirmed-running' },
      'leader-session-2',
    )
    expect(observedRunning).toMatchObject({ outcome: 'running', reconciled: true })
    expect(taskFrom(observedRunning, 'unconfirmed').status).toBe('running')

    const sessionA = [...h.workerA.adapter.sessions.values()].at(-1)
    if (sessionA === undefined) throw new Error('missing worker-a helper session')
    sessionA.running = false
    h.lead.direct({
      id: 'seed-unknown-unconfirmed-2',
      kind: 'task.unknown',
      taskId: 'unconfirmed',
      attemptId: 'attempt-unconfirmed',
      at: 61,
    })
    const boardBeforeUnknown = JSON.stringify(h.lead.state)
    const stillUnknown = await callTool(
      h.runtime,
      'remote_agents_reconcile',
      { taskId: 'unconfirmed', commandId: 'reconcile-unconfirmed-idle' },
      'leader-session-2',
    )
    expect(stillUnknown).toMatchObject({
      outcome: 'unknown',
      observedRun: 'idle',
      reconciled: false,
    })
    expect(taskFrom(stillUnknown, 'unconfirmed').status).toBe('unknown')
    expect(JSON.stringify(h.lead.state)).toBe(boardBeforeUnknown)

    const baseEndpoint = h.workerB.supervisor
    h.directory.overrideEndpoint('worker-a', {
      admit: (request: WorkerTaskRequest) => baseEndpoint.admit(request),
      followUp: (request) => baseEndpoint.followUp(request),
      cancel: (request) => baseEndpoint.cancel(request),
      reconcile: async (request) => ({
        ok: true,
        taskId: request.taskId,
        attempt: {
          taskId: 'unconfirmed',
          attemptId: 'attempt-unconfirmed',
          nodeId: 'worker-a',
          leaderNodeId: 'leader-a',
          term: 2,
          epoch: 1,
          status: 'running',
          workspacePath: h.workerA.workspacePath,
          cwd: h.workerA.workspacePath,
          resources: [],
          timeBudgetMs: 60_000,
          costBudget: 1_000_000,
          startedAt: 1,
          deadlineAt: 2,
          createdAt: 1,
          updatedAt: 1,
        },
        result: {
          taskId: 'unconfirmed',
          attemptId: 'wrong-attempt',
          term: 1,
          epoch: 1,
          outcome: 'done',
          references: [],
          finishedAt: 1,
        },
        pendingEvents: [],
      }),
    })
    await expectRefusal(
      callTool(
        h.runtime,
        'remote_agents_reconcile',
        { taskId: 'unconfirmed', commandId: 'reconcile-stale' },
        'leader-session-2',
      ),
      'stale-attempt',
    )
    expect(JSON.stringify(h.lead.state)).toBe(boardBeforeUnknown)
    h.directory.overrideEndpoint('worker-a', {
      admit: (request) => baseEndpoint.admit(request),
      followUp: (request) => baseEndpoint.followUp(request),
      cancel: (request) => baseEndpoint.cancel(request),
      reconcile: async () => ({
        ok: false,
        code: 'stale-leadership',
        message: 'worker refused stale leader fence',
      }),
    })
    await expectRefusal(
      callTool(
        h.runtime,
        'remote_agents_reconcile',
        { taskId: 'unconfirmed', commandId: 'reconcile-refused' },
        'leader-session-2',
      ),
      'stale-leadership',
    )
    expect(JSON.stringify(h.lead.state)).toBe(boardBeforeUnknown)
    h.directory.overrideEndpoint('worker-a', undefined)
  })

  it('runs two lead sessions and two remote helpers through concurrent prompts, approvals, stops and failover without leakage', async () => {
    const h = makeHarness({
      workerA: { maxConcurrentRuns: 2 },
      workerB: { maxConcurrentRuns: 2 },
    })
    const secondSession = 'leader-session-2'
    const intruder = await settle(
      callTool(
        h.runtime,
        'remote_agents_create_task',
        { taskId: 'intruder', title: 'Intruder', commandId: 'create-intruder' },
        secondSession,
      ),
    )
    expect(intruder).toMatchObject({ ok: false, code: 'not-bound-lead' })
    await Promise.all([
      callTool(h.runtime, 'remote_agents_create_task', {
        taskId: 'load-1',
        title: 'Load one',
        commandId: 'create-load-1',
      }),
      callTool(h.runtime, 'remote_agents_create_task', {
        taskId: 'load-2',
        title: 'Load two',
        commandId: 'create-load-2',
      }),
    ])
    const refusedWhileWorking = await Promise.all(
      [
        () =>
          callTool(
            h.runtime,
            'remote_agents_prompt',
            { taskId: 'load-1', prompt: 'alpha intrude' },
            secondSession,
          ),
        () =>
          callTool(
            h.runtime,
            'remote_agents_assign_task',
            {
              taskId: 'load-2',
              workerId: 'worker-a',
              workspaceId: 'project',
              prompt: 'beta intrude',
            },
            secondSession,
          ),
        () => callTool(h.runtime, 'remote_agents_status', {}, secondSession),
        () => callTool(h.runtime, 'remote_agents_placement', {}, secondSession),
        () => callTool(h.runtime, 'remote_agents_summary', {}, secondSession),
        () =>
          callTool(
            h.runtime,
            'remote_agents_wait',
            { taskId: 'load-1', timeoutMs: 0 },
            secondSession,
          ),
      ].map(async (invoke) => await settle(invoke())),
    )
    for (const refused of refusedWhileWorking) {
      expect(refused).toMatchObject({ ok: false, code: 'not-bound-lead' })
    }
    expect(Object.keys(h.lead.state.tasks).sort()).toEqual(['load-1', 'load-2'])

    const [alpha, beta] = await Promise.all([
      callTool(h.runtime, 'remote_agents_assign_task', {
        commandId: 'assign-alpha',
        taskId: 'load-1',
        workerId: 'worker-a',
        workspaceId: 'project',
        prompt: 'alpha initial',
        attemptId: 'attempt-alpha',
      }),
      callTool(h.runtime, 'remote_agents_assign_task', {
        commandId: 'assign-beta',
        taskId: 'load-2',
        workerId: 'worker-b',
        workspaceId: 'project',
        prompt: 'beta initial',
        attemptId: 'attempt-beta',
      }),
    ])
    expect(alpha).toMatchObject({
      started: true,
      workerId: 'worker-a',
      helperSessionId: 'helper-1',
    })
    expect(beta).toMatchObject({ started: true, workerId: 'worker-b', helperSessionId: 'helper-1' })
    expect(
      [...h.workerA.adapter.sessions.values()].map((session) => session.prompts.map((p) => p.text)),
    ).toEqual([['alpha initial']])
    expect(
      [...h.workerB.adapter.sessions.values()].map((session) => session.prompts.map((p) => p.text)),
    ).toEqual([['beta initial']])

    await Promise.all([
      callTool(h.runtime, 'remote_agents_prompt', {
        taskId: 'load-1',
        prompt: 'alpha follow',
        requestId: 'alpha-follow-1',
      }),
      callTool(h.runtime, 'remote_agents_prompt', {
        taskId: 'load-2',
        prompt: 'beta follow',
        requestId: 'beta-follow-1',
      }),
    ])
    const alphaSession = [...h.workerA.adapter.sessions.values()][0]
    const betaSession = [...h.workerB.adapter.sessions.values()][0]
    expect(alphaSession?.prompts.map((item) => item.text)).toEqual([
      'alpha initial',
      'alpha follow',
    ])
    expect(betaSession?.prompts.map((item) => item.text)).toEqual(['beta initial', 'beta follow'])
    expect(h.workerA.adapter.createCalls).toBe(1)
    expect(h.workerB.adapter.createCalls).toBe(1)
    expect(h.workerA.adapter.promptCalls).toBe(2)
    expect(h.workerB.adapter.promptCalls).toBe(2)
    await expectRefusal(
      callTool(h.runtime, 'remote_agents_prompt', {
        taskId: 'load-1',
        attemptId: 'attempt-beta',
        prompt: 'cross attempt',
      }),
      'stale-attempt',
    )

    const approvalA = h.workerA.supervisor.requestAttention({
      interactionId: 'alpha-approval',
      taskId: 'load-1',
      attemptId: 'attempt-alpha',
      kind: 'approval',
      request: { tool: 'shell', command: 'build' },
      requestId: 'alpha-approval-request',
      expiresAt: h.workerA.now + 10_000,
    })
    const approvalB = h.workerB.supervisor.requestAttention({
      interactionId: 'beta-approval',
      taskId: 'load-2',
      attemptId: 'attempt-beta',
      kind: 'approval',
      request: { tool: 'shell', command: 'deploy' },
      requestId: 'beta-approval-request',
      expiresAt: h.workerB.now + 10_000,
    })
    expect(approvalA.accepted).toBe(true)
    expect(approvalB.accepted).toBe(true)
    const waiting = await callTool(h.runtime, 'remote_agents_status', {})
    expect(taskFrom(waiting, 'load-1')).toMatchObject({
      status: 'waiting-human',
      attention: { id: 'alpha-approval' },
    })
    expect(taskFrom(waiting, 'load-2')).toMatchObject({
      status: 'waiting-human',
      attention: { id: 'beta-approval' },
    })
    expect(
      attentionFrom(waiting)
        .map((item) => [item.taskId, item.attentionId, item.attemptId, item.decisionState])
        .sort(),
    ).toEqual([
      ['load-1', 'alpha-approval', 'attempt-alpha', 'pending'],
      ['load-2', 'beta-approval', 'attempt-beta', 'pending'],
    ])
    expect(h.workerA.supervisor.pendingEvents().map((event) => event.taskId)).toEqual(['load-1'])
    expect(h.workerB.supervisor.pendingEvents().map((event) => event.taskId)).toEqual(['load-2'])
    await expectRefusal(
      callTool(h.runtime, 'remote_agents_status', { approve: true }),
      'invalid-arguments',
    )
    await expectRefusal(
      callTool(h.runtime, 'remote_agents_prompt', {
        taskId: 'load-1',
        prompt: 'skip approval',
        approve: true,
      }),
      'invalid-arguments',
    )
    await expectRefusal(
      callTool(h.runtime, 'remote_agents_prompt', { taskId: 'load-1', prompt: 'skip approval' }),
      'attention-pending',
    )
    expect(h.workerA.adapter.promptCalls).toBe(2)
    expect(h.workerB.adapter.promptCalls).toBe(2)
    expect(h.workerA.supervisor.pendingInteractions().map((item) => item.id)).toEqual([
      'alpha-approval',
    ])
    expect(h.workerB.supervisor.pendingInteractions().map((item) => item.id)).toEqual([
      'beta-approval',
    ])

    h.workerA.supervisor.decideLocally({
      interactionId: 'alpha-approval',
      value: { allow: true },
      now: h.workerA.now,
    })
    h.workerB.supervisor.decideLocally({
      interactionId: 'beta-approval',
      value: { allow: false },
      now: h.workerB.now,
    })
    const resolved = await callTool(h.runtime, 'remote_agents_wait', { timeoutMs: 0 })
    expect(resolved).toMatchObject({ changed: true, timedOut: false })
    expect(asArray(resolved.attention)).toHaveLength(0)
    expect(taskFrom(resolved, 'load-1').status).toBe('running')
    expect(taskFrom(resolved, 'load-2').status).toBe('running')
    expect(h.workerA.supervisor.interactions.get('alpha-approval')).toMatchObject({
      status: 'answered',
      decision: { value: { allow: true }, source: 'local-owner-ui' },
    })
    expect(h.workerB.supervisor.interactions.get('beta-approval')).toMatchObject({
      status: 'answered',
      decision: { value: { allow: false }, source: 'local-owner-ui' },
    })
    expect(h.workerA.supervisor.pendingEvents()).toHaveLength(0)
    expect(h.workerB.supervisor.pendingEvents()).toHaveLength(0)

    const [stopAlpha] = await Promise.all([
      callTool(h.runtime, 'remote_agents_stop', {
        taskId: 'load-1',
        commandId: 'stop-alpha',
      }),
      Promise.resolve().then(async () => {
        const finished = await h.workerB.supervisor.finishAttempt({
          taskId: 'load-2',
          attemptId: 'attempt-beta',
          term: 1,
          epoch: 1,
          outcome: 'done',
          reference: { commit: 'beta-result' },
        })
        expect(finished.ok).toBe(true)
      }),
    ])
    expect(stopAlpha).toMatchObject({ stopped: true, acknowledged: true })
    expect(taskFrom(stopAlpha, 'load-1').status).toBe('stopped')
    const afterStops = await callTool(h.runtime, 'remote_agents_wait', { timeoutMs: 0 })
    expect(afterStops).toMatchObject({ changed: true, timedOut: false })
    expect(taskFrom(afterStops, 'load-1')).toMatchObject({
      status: 'stopped',
      result: { outcome: 'stopped', attemptId: 'attempt-alpha' },
    })
    expect(taskFrom(afterStops, 'load-2')).toMatchObject({
      status: 'done',
      result: { outcome: 'done', reference: { commit: 'beta-result' } },
    })
    expect(alphaSession?.running).toBe(false)
    expect(h.workerB.adapter.stopRequests.size).toBe(0)
    expect(h.workerA.adapter.promptCalls).toBe(2)
    expect(h.workerB.adapter.promptCalls).toBe(2)
    expect(h.workerA.supervisor.pendingEvents()).toHaveLength(0)
    expect(h.workerB.supervisor.pendingEvents()).toHaveLength(0)

    const newLeader: LeadCaller = {
      nodeId: 'leader-a',
      sessionId: secondSession,
      term: 2,
      epoch: 1,
    }
    h.lead.updateSession(newLeader)
    h.lead.lease = {
      active: true,
      quorum: true,
      term: 2,
      epoch: 1,
      leaderNodeId: 'leader-a',
    }
    h.lead.bind(newLeader, 'bind-term-2')
    const stateBeforeOldLeader = JSON.stringify(h.lead.state)
    const commandsBeforeOldLeader = h.lead.commands.length
    await expectRefusal(
      callTool(h.runtime, 'remote_agents_create_task', { title: 'old leader' }, 'leader-session-1'),
      'stale-leadership',
    )
    await expectRefusal(
      callTool(h.runtime, 'remote_agents_status', {}, 'leader-session-1'),
      'stale-leadership',
    )
    await expectRefusal(
      callTool(
        h.runtime,
        'remote_agents_prompt',
        { taskId: 'load-1', prompt: 'old leader prompt' },
        'leader-session-1',
      ),
      'stale-leadership',
    )
    expect(JSON.stringify(h.lead.state)).toBe(stateBeforeOldLeader)
    expect(h.lead.commands).toHaveLength(commandsBeforeOldLeader)
    expect(h.workerA.adapter.promptCalls).toBe(2)
    expect(h.workerB.adapter.promptCalls).toBe(2)

    const summary = await callTool(h.runtime, 'remote_agents_summary', {}, secondSession)
    expect(summary.boundLead).toMatchObject({
      nodeId: 'leader-a',
      sessionId: secondSession,
      term: 2,
      epoch: 1,
    })
    expect(summary.counts).toMatchObject({ stopped: 1, done: 1, running: 0 })
    expect(asArray(summary.attention)).toHaveLength(0)
    expect(
      asArray(summary.tasks)
        .map(asRecord)
        .map((task) => [task.id, task.status])
        .sort(),
    ).toEqual([
      ['load-1', 'stopped'],
      ['load-2', 'done'],
    ])
    expect(
      [...h.workerA.adapter.sessions.values()].flatMap((session) =>
        session.prompts.map((prompt) => prompt.text),
      ),
    ).toEqual(['alpha initial', 'alpha follow'])
    expect(
      [...h.workerB.adapter.sessions.values()].flatMap((session) =>
        session.prompts.map((prompt) => prompt.text),
      ),
    ).toEqual(['beta initial', 'beta follow'])
    expect(h.workerA.supervisor.interactions.get('beta-approval')).toBeUndefined()
    expect(h.workerB.supervisor.interactions.get('alpha-approval')).toBeUndefined()
  })

  it('replicates assignment dispatch and reservations and recovers saved dispatch after failover', async () => {
    const h = makeHarness()
    await createTask(h.runtime, 'saved')
    const dispatch = {
      workspaceId: 'project',
      repo: { commit: 'abc123', branch: 'feature/saved' },
      agentPreset: 'standard',
      resources: ['build'],
      timeBudgetMs: 5000,
      costBudget: 250_000,
    }
    const reservation = {
      taskId: 'saved',
      workerId: 'worker-a',
      attemptId: 'attempt-saved',
      resources: ['build'],
      reservedAt: 1000,
    }
    const assigned = await callTool(h.runtime, 'remote_agents_assign_task', {
      commandId: 'assign-saved',
      taskId: 'saved',
      workerId: 'worker-a',
      attemptId: 'attempt-saved',
      ...dispatch,
    })
    expect(assigned).toMatchObject({
      started: false,
      taskId: 'saved',
      workerId: 'worker-a',
      attemptId: 'attempt-saved',
    })
    expect(h.lead.commands.find((item) => item.id === 'assign-saved')).toMatchObject({
      kind: 'task.assign',
      taskId: 'saved',
      workerId: 'worker-a',
      attemptId: 'attempt-saved',
      dispatch,
    })
    expect(h.lead.state.tasks.saved).toMatchObject({
      status: 'assigned',
      dispatch,
      reservation,
    })
    const status = await callTool(h.runtime, 'remote_agents_status', { taskId: 'saved' })
    expect(taskFrom(status, 'saved')).toMatchObject({
      status: 'assigned',
      dispatch,
      reservation,
    })
    const placed = await callTool(h.runtime, 'remote_agents_placement', { taskId: 'saved' })
    expect(placed.task).toMatchObject({
      id: 'saved',
      status: 'assigned',
      assignable: false,
      dispatch,
      reservation,
    })

    await createTask(h.runtime, 'conflict')
    await expectRefusal(
      callTool(h.runtime, 'remote_agents_assign_task', {
        commandId: 'assign-conflict',
        taskId: 'conflict',
        workerId: 'worker-a',
        workspaceId: 'project',
        resources: ['build'],
      }),
      'resource-busy',
    )
    expect(h.lead.state.tasks.conflict?.status).toBe('accepted')
    expect(h.lead.state.tasks.conflict?.reservation).toBeUndefined()

    const restoredLead = new TestLead()
    restoredLead.state = JSON.parse(JSON.stringify(h.lead.state)) as BoardState
    restoredLead.registerSession(h.leader1)
    restoredLead.registerSession(h.leader2)
    const restoredRuntime = createOrchestrationTools({
      lead: restoredLead,
      workers: h.directory,
      now: () => h.clock.value,
      newId: () => 'restored-id',
    })
    let admitRequest: WorkerTaskRequest | undefined
    const base = h.workerA.supervisor
    h.directory.overrideEndpoint('worker-a', {
      admit: async (request) => {
        admitRequest = request
        return {
          accepted: true,
          attempt: {
            taskId: request.taskId,
            attemptId: request.attemptId,
            nodeId: 'worker-a',
            leaderNodeId: request.leaderNodeId,
            term: request.term,
            epoch: request.epoch,
            status: 'running',
            ...(request.workspaceId === undefined ? {} : { workspaceId: request.workspaceId }),
            workspacePath: h.workerA.workspacePath,
            cwd: h.workerA.workspacePath,
            ...(request.repo === undefined ? {} : { repo: request.repo }),
            resources: [...(request.resources ?? [])],
            sessionId: 'helper-restored',
            ...(request.agentPreset === undefined ? {} : { agentPreset: request.agentPreset }),
            timeBudgetMs: request.timeBudgetMs ?? 60_000,
            costBudget: request.costBudget ?? 1_000_000,
            startedAt: 1,
            deadlineAt: 2,
            createdAt: 1,
            updatedAt: 1,
          },
        }
      },
      followUp: (request) => base.followUp(request),
      cancel: (request) => base.cancel(request),
      reconcile: (request) => base.reconcile(request),
    })
    const started = await callTool(restoredRuntime, 'remote_agents_prompt', {
      taskId: 'saved',
      commandId: 'prompt-saved',
      prompt: 'resume from replicated dispatch',
    })
    expect(started).toMatchObject({
      started: true,
      duplicate: false,
      workerId: 'worker-a',
      attemptId: 'attempt-saved',
      helperSessionId: 'helper-restored',
    })
    expect(admitRequest).toMatchObject({
      taskId: 'saved',
      attemptId: 'attempt-saved',
      leaderNodeId: 'leader-a',
      term: 1,
      epoch: 1,
      workspaceId: 'project',
      repo: dispatch.repo,
      agentPreset: 'standard',
      resources: ['build'],
      timeBudgetMs: 5000,
      costBudget: 250_000,
      prompt: 'resume from replicated dispatch',
    })
    expect(restoredLead.state.tasks.saved).toMatchObject({
      status: 'running',
      dispatch,
      reservation,
    })
    h.directory.overrideEndpoint('worker-a', undefined)
  })

  it('returns a recorded prompt command result instead of repeating a worker follow-up', async () => {
    const h = makeHarness()
    const base = h.workerA.supervisor
    let followUps = 0
    h.directory.overrideEndpoint('worker-a', {
      admit: (request) => base.admit(request),
      followUp: (request) => {
        followUps += 1
        return base.followUp(request)
      },
      cancel: (request) => base.cancel(request),
      reconcile: (request) => base.reconcile(request),
    })
    await createTask(h.runtime, 'prompt-once')
    await callTool(h.runtime, 'remote_agents_assign_task', {
      commandId: 'assign-prompt-once',
      taskId: 'prompt-once',
      workerId: 'worker-a',
      attemptId: 'attempt-prompt-once',
      workspaceId: 'project',
    })
    const first = await callTool(h.runtime, 'remote_agents_prompt', {
      taskId: 'prompt-once',
      commandId: 'prompt-cmd-1',
      prompt: 'start once',
    })
    expect(first).toMatchObject({ ok: true, started: true, duplicate: false })
    expect(h.workerA.adapter.promptCalls).toBe(1)
    expect(followUps).toBe(0)
    const retried = await callTool(h.runtime, 'remote_agents_prompt', {
      taskId: 'prompt-once',
      commandId: 'prompt-cmd-1',
      requestId: 'other-request-id',
      prompt: 'start once',
    })
    expect(retried).toMatchObject({
      ok: true,
      duplicate: true,
      started: true,
      taskId: 'prompt-once',
      workerId: 'worker-a',
      attemptId: 'attempt-prompt-once',
    })
    expect(retried.command).toMatchObject({ ok: true, code: 'ok' })
    expect(followUps).toBe(0)
    expect(h.workerA.adapter.promptCalls).toBe(1)
    expect(taskFrom(retried, 'prompt-once').status).toBe('running')
    h.directory.overrideEndpoint('worker-a', undefined)
  })
})
