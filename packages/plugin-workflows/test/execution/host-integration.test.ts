import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { HEALTH_ROUTE, RUNS_ROUTE } from '../../src/host/api.ts'
import { HostAuth } from '../../src/host/host-auth.ts'
import { apply } from '../../src/host/index.ts'

type Listener = (...args: unknown[]) => unknown

const cleanups: Array<() => Promise<void> | void> = []

afterEach(async () => {
  delete process.env.DSH_WORKFLOWS_HOST_KEY
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
})

async function tempWorkspace(): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), 'workflows-execution-host-'))
  cleanups.push(() =>
    rm(directory, { recursive: true, force: true, maxRetries: 20, retryDelay: 50 }),
  )
  return directory
}

function fakeHost(workspace: string) {
  process.env.DSH_WORKFLOWS_HOST_KEY = 'b'.repeat(64)
  const listeners = new Map<string, Listener[]>()
  const agentListeners = new Map<string, Listener[]>()
  const disposers: Array<() => void> = []
  const provided = new Map<string, unknown>()
  const routes: Array<{ path: string; fetch(request: Request): Promise<Response> }> = []
  const events: unknown[] = []
  const steered: unknown[] = []
  const removedInbox: string[] = []
  const runtimeRef: { current?: unknown } = {}
  let agentStatus = 'idle'
  const tools: Record<string, unknown> = {
    get: () => undefined,
    register: () => () => undefined,
  }
  const agent: Record<string, unknown> = {
    id: 'session-1',
    session: {
      id: 'session-1',
      header: { origin: 'root', cwd: workspace },
      snapshotEvents: () => events,
      on: () => () => {},
    },
    ctx: {
      on: (name: string, listener: Listener): (() => void) => {
        const list = agentListeners.get(name) ?? []
        list.push(listener)
        agentListeners.set(name, list)
        return () => {}
      },
    },
    steer: (message: unknown) => {
      steered.push(message)
    },
    cancel: () => {},
    inbox: {
      remove: (id: unknown) => {
        removedInbox.push(String(id))
        return true
      },
    },
  }
  Object.defineProperty(agent, 'status', {
    enumerable: true,
    get: () => agentStatus,
    set: (value: string) => {
      agentStatus = value
    },
  })
  const agents = [agent]
  const ctx = {
    get(name: string): unknown {
      if (name === 'agents') {
        return {
          get: (id: string) => agents.find((entry) => entry.id === id),
          list: () => agents,
        }
      }
      if (name === 'workingDirectory') return { get: () => workspace }
      if (name === 'fs') return { watch: async () => async () => {} }
      if (name === 'connection') {
        return {
          fetch: {
            register: (route: { path: string; fetch(request: Request): Promise<Response> }) => {
              routes.push(route)
              return () => {}
            },
          },
        }
      }
      if (name === 'tools') return tools
      if (name === 'subagents') return runtimeRef.current
      if (name === 'systemPrompt') return { context: () => () => {} }
      if (name === 'commands') return { register: () => () => {} }
      if (name === 'delegationRulesStatus') {
        return {
          workflowOwned: false,
          specReview: true,
          taskProgress: true,
          laneFanout: true,
        }
      }
      if (provided.has(name)) return provided.get(name)
      return undefined
    },
    provide(name: string, value: unknown): void {
      provided.set(name, value)
    },
    on(name: string, listener: Listener): () => void {
      const list = listeners.get(name) ?? []
      list.push(listener)
      listeners.set(name, list)
      return () => {}
    },
    effect(callback: () => () => void): () => void {
      const disposer = callback()
      if (typeof disposer === 'function') disposers.push(disposer)
      return () => {}
    },
  }
  const emit = async (name: string, ...args: unknown[]): Promise<unknown> => {
    if (name === 'tools/pre-execute') {
      const [payload, finalNext] = args
      let next: () => unknown = finalNext as () => unknown
      for (const listener of [...(listeners.get(name) ?? [])].reverse()) {
        const following = next
        next = () => listener(payload, following)
      }
      return next()
    }
    let result: unknown
    for (const listener of listeners.get(name) ?? []) result = await listener(...args)
    return result
  }
  const emitAgent = async (name: string, ...args: unknown[]): Promise<unknown> => {
    let result: unknown
    for (const listener of agentListeners.get(name) ?? []) result = await listener(...args)
    return result
  }
  cleanups.push(() => {
    for (let index = disposers.length - 1; index >= 0; index -= 1) {
      try {
        disposers[index]?.()
      } catch {
        // teardown is best-effort
      }
    }
  })
  return {
    ctx,
    agent,
    agents,
    provided,
    routes,
    emit,
    emitAgent,
    events,
    steered,
    removedInbox,
    runtimeRef,
    setAgentStatus: (value: string) => {
      agentStatus = value
    },
    dispose: () => {
      for (let index = disposers.length - 1; index >= 0; index -= 1) {
        try {
          disposers.splice(index, 1)[0]?.()
        } catch {
          // teardown is best-effort
        }
      }
    },
  }
}

const HOST_KEY = 'b'.repeat(64)
const STATE_DOMAIN = 'workflows/execution-state/v1'
const CONFIG = {
  continuousExecution: { enabled: true, maxWriteLanes: 8, assessmentIntervalSeconds: 900 },
} as const
const TEST_QUALIFICATION = {
  unattendedExecution: true,
  reasons: ['controlled Host integration fixture'],
} as const

function hostAuth(): HostAuth {
  return HostAuth.fromKey(Buffer.from(HOST_KEY, 'hex'))
}

function statePath(workspace: string): string {
  return join(workspace, '.dsh', 'workflows', 'execution', 'workflows-state.json')
}

async function addChange(
  workspace: string,
  name: string,
  tasks = '## 1. Work\n- [ ] 1.1 Task\n',
): Promise<void> {
  await mkdir(join(workspace, 'openspec', 'changes', name), { recursive: true })
  await writeFile(join(workspace, 'openspec', 'changes', name, 'tasks.md'), tasks, 'utf8')
}

function fakeRuntime() {
  let sequence = 0
  const starts: Array<{ childId: string; runId: string; prompt: string }> = []
  const interrupts: Array<{ target: string; authority: unknown }> = []
  const resident = new Map<string, Record<string, unknown>>()
  const runtime = {
    manager: { resident, materializations: new Set<unknown>() },
    config: { maxActiveSubagents: { get: () => 8 } },
    getProvider: () => ({ name: 'spawn' }),
    interrupt: (target: string, authority: unknown) => {
      interrupts.push({ target, authority })
    },
    async startActivation(spec: { parent: { id: string }; prompt: Array<{ text?: string }> }) {
      sequence += 1
      const childId = `child-${String(sequence)}`
      const runId = `run-${String(sequence)}`
      const prompt = spec.prompt.map((block) => block.text ?? '').join('\n')
      starts.push({ childId, runId, prompt })
      resident.set(childId, {
        childId,
        runId,
        provider: 'spawn',
        root: { id: spec.parent.id },
        accepted: true,
        kind: 'local',
      })
      return {
        childId,
        messageId: `message-${String(sequence)}`,
        result: Promise.resolve({ stopReason: 'completed' }),
        dispose: async () => {
          resident.delete(childId)
        },
      }
    },
  }
  return { runtime, starts, interrupts, resident }
}

interface HostExecutionService {
  recordOwnerEvent(event: Record<string, unknown>): Promise<Record<string, unknown>>
  begin(
    caller: Record<string, unknown>,
    input: Record<string, unknown>,
  ): Promise<Record<string, unknown>>
  status(
    caller: Record<string, unknown>,
    input: Record<string, unknown>,
  ): Promise<Record<string, unknown>>
  stop(
    caller: Record<string, unknown>,
    input: Record<string, unknown>,
  ): Promise<Record<string, unknown>>
  completionRefusal(request: Record<string, unknown>): Promise<string | undefined>
  reconcileNow(workspace: string): Promise<void>
  recordSessionMilestone(
    workspace: string,
    sessionId: string,
    kind: string,
    observedAt?: number,
    attemptKey?: string,
  ): Promise<void>
  recordWorkspaceMilestone(
    workspace: string,
    kind: string,
    observedAt?: number,
    attemptKey?: string,
  ): Promise<void>
  deliverLeadReturns(workspace: string): Promise<void>
  observeSessionPrompt(input: Record<string, unknown>): Promise<{ ok: boolean }>
  recordSessionActivity(input: Record<string, unknown>): Promise<void>
  snapshotState(workspace: string): Promise<{
    sessionReviews?: {
      sessions: Record<string, { due?: boolean; activeMs?: number }>
    }
  }>
  projection(
    workspace: string,
    now?: number,
  ): Promise<{
    readonly executions: { readonly total: number; readonly items: readonly unknown[] }
  }>
}

function executionOf(host: ReturnType<typeof fakeHost>): HostExecutionService {
  return host.provided.get('workflowsExecution') as HostExecutionService
}

function enableHost(host: ReturnType<typeof fakeHost>, config: Record<string, unknown> = {}): void {
  apply(host.ctx as never, { ...CONFIG, ...config } as never, {
    executionQualification: TEST_QUALIFICATION,
  })
}

async function signedState(workspace: string): Promise<{
  version: 1
  state: Record<string, unknown>
  signature: string
}> {
  return JSON.parse(await readFile(statePath(workspace), 'utf8')) as {
    version: 1
    state: Record<string, unknown>
    signature: string
  }
}

async function mutateSignedState(
  workspace: string,
  mutate: (state: Record<string, unknown>) => void,
): Promise<void> {
  const envelope = await signedState(workspace)
  mutate(envelope.state)
  envelope.signature = hostAuth().sign(STATE_DOMAIN, envelope.state)
  await writeFile(statePath(workspace), JSON.stringify(envelope), 'utf8')
}

async function waitFor(predicate: () => boolean, timeoutMs = 3_000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (!predicate() && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 15))
  }
}

async function seedLeadReturnHost(workspace: string) {
  await addChange(workspace, 'add-alpha')
  const host = fakeHost(workspace)
  enableHost(host)
  const service = executionOf(host)
  const intake = await service.recordOwnerEvent({
    eventId: `lead-${workspace.slice(-8)}`,
    sourceKind: 'direct_owner_event',
    rootSessionId: 'session-1',
    originTurn: 1,
    workspaceId: workspace,
    repositoryId: workspace,
    scope: { kind: 'changes', changes: ['add-alpha'] },
  })
  expect(intake.status).toBe('authorized')
  if (intake.status !== 'authorized') return undefined
  const executionId = String(intake.executionId)
  await mutateSignedState(workspace, (state) => {
    const executions = state.executions as Record<
      string,
      { state: string; lanes: Array<Record<string, unknown>> }
    >
    const summary = executions[executionId]
    if (summary === undefined) return
    summary.state = 'running'
    const lane = summary.lanes[0]
    if (lane !== undefined) {
      lane.state = 'running'
      lane.worktree = workspace
      state.assignments = {
        'assignment-a': {
          assignmentId: 'assignment-a',
          executionId,
          laneId: lane.id,
          kind: 'activation',
          attemptState: 'exited',
          parentSessionId: 'session-1',
          childId: 'child-a',
          runId: 'run-a',
          root: workspace,
          fingerprint: lane.fingerprint,
          tag: `lane-tag: ${String(lane.id)}`,
          generation: 1,
          startedAt: 1,
          confirmedAt: 2,
          endedAt: 3,
        },
      }
    }
  })
  await host.emit('agent/created', { agent: host.agent })
  return { host, service, executionId }
}

describe('continuous execution Host integration', () => {
  it('wires the managed completion guard into goal completion without task-review', async () => {
    const workspace = await tempWorkspace()
    await mkdir(join(workspace, 'openspec', 'changes', 'alpha'), { recursive: true })
    await writeFile(
      join(workspace, 'openspec', 'changes', 'alpha', 'tasks.md'),
      '## 1. Alpha\n- [ ] 1.1 Alpha task\n',
      'utf8',
    )
    const host = fakeHost(workspace)
    apply(
      host.ctx as never,
      {
        continuousExecution: { enabled: true, maxWriteLanes: 8, assessmentIntervalSeconds: 900 },
      } as never,
      { executionQualification: TEST_QUALIFICATION },
    )
    const execution = host.provided.get('workflowsExecution') as {
      recordOwnerEvent(event: Record<string, unknown>): Promise<{ status: string }>
    }
    const intake = await execution.recordOwnerEvent({
      eventId: 'event-1',
      sourceKind: 'direct_owner_event',
      rootSessionId: 'session-1',
      originTurn: 1,
      workspaceId: workspace,
      repositoryId: workspace,
      scope: { kind: 'changes', changes: ['alpha'] },
    })
    expect(intake.status).toBe('authorized')
    let decision: { kind?: string; reason?: string } | undefined
    for (let attempt = 0; attempt < 1200; attempt += 1) {
      decision = (await host.emit(
        'tools/pre-execute',
        {
          agent: host.agent,
          callId: 'call-complete',
          name: 'update_goal',
          arguments: { action: 'complete' },
        },
        async () => ({ kind: 'continue' }),
      )) as { kind?: string; reason?: string } | undefined
      if (decision?.reason?.includes('managed completion refused') === true) break
      await new Promise((resolve) => setTimeout(resolve, 50))
    }
    expect(decision?.kind).toBe('deny')
    expect(decision?.reason).toContain('managed completion refused')
  })

  it('serves a populated read-only execution panel through HEALTH_ROUTE', async () => {
    const workspace = await tempWorkspace()
    await mkdir(join(workspace, 'openspec', 'changes', 'alpha'), { recursive: true })
    await writeFile(
      join(workspace, 'openspec', 'changes', 'alpha', 'tasks.md'),
      '## 1. Alpha\n- [ ] 1.1 Alpha task\n',
      'utf8',
    )
    const host = fakeHost(workspace)
    apply(
      host.ctx as never,
      {
        continuousExecution: { enabled: true, maxWriteLanes: 8, assessmentIntervalSeconds: 900 },
      } as never,
      { executionQualification: TEST_QUALIFICATION },
    )
    const execution = host.provided.get('workflowsExecution') as {
      recordOwnerEvent(event: Record<string, unknown>): Promise<{ status: string }>
    }
    expect(
      (
        await execution.recordOwnerEvent({
          eventId: 'event-1',
          sourceKind: 'direct_owner_event',
          rootSessionId: 'session-1',
          originTurn: 1,
          workspaceId: workspace,
          repositoryId: workspace,
          scope: { kind: 'changes', changes: ['alpha'] },
        })
      ).status,
    ).toBe('authorized')
    const file = join(workspace, '.dsh', 'workflows', 'execution', 'workflows-state.json')
    const before = await readFile(file, 'utf8')
    const route = host.routes.find((entry) => entry.path === HEALTH_ROUTE)
    expect(route).toBeDefined()
    const response = await route?.fetch(
      new Request(`http://localhost${HEALTH_ROUTE}?session=session-1`),
    )
    expect(response?.status).toBe(200)
    const body = (await response?.json()) as {
      execution?: { availability: string; executions: { total: number } }
    }
    expect(body.execution?.availability).toBe('available')
    expect(body.execution?.executions.total).toBe(1)
    expect(await readFile(file, 'utf8')).toBe(before)
    const runsRoute = host.routes.find((entry) => entry.path === RUNS_ROUTE)
    expect(runsRoute).toBeDefined()
    const runsResponse = await runsRoute?.fetch(
      new Request(`http://localhost${RUNS_ROUTE}?session=session-1`),
    )
    expect(runsResponse?.status).toBe(200)
    const runsBody = (await runsResponse?.json()) as {
      runs?: Array<{ id: string; source?: string }>
    }
    expect(runsBody.runs?.some((row) => row.source === 'execution')).toBe(true)
    expect(await readFile(file, 'utf8')).toBe(before)
  })

  it('does not start managed work for a research request observed in agent/pre-step', async () => {
    const workspace = await tempWorkspace()
    await addChange(workspace, 'add-alpha')
    const host = fakeHost(workspace)
    const fake = fakeRuntime()
    host.runtimeRef.current = fake.runtime
    enableHost(host)
    host.events.push({
      type: 'user/message',
      seq: 1,
      data: {
        turn: 1,
        source: { kind: 'user' },
        text: 'Explain how to implement add-alpha. Do not implement anything.',
      },
    })
    await host.emit(
      'agent/pre-step',
      {
        agent: host.agent,
        turn: 1,
        step: 1,
        messages: [],
      },
      async () => ({ kind: 'continue' }),
    )
    const service = executionOf(host)
    expect(fake.starts).toHaveLength(0)
    expect((await service.projection(workspace)).executions.total).toBe(0)
  })

  it('retains every obligation after a priority clarification and both completion guards see it', async () => {
    const workspace = await tempWorkspace()
    for (const name of ['add-alpha', 'add-beta', 'add-gamma']) await addChange(workspace, name)
    const host = fakeHost(workspace)
    enableHost(host)
    const service = executionOf(host)
    const first = await service.recordOwnerEvent({
      eventId: 'priority-1',
      sourceKind: 'direct_owner_event',
      rootSessionId: 'session-1',
      originTurn: 1,
      workspaceId: workspace,
      repositoryId: workspace,
      scope: { kind: 'changes', changes: ['add-alpha', 'add-beta', 'add-gamma'] },
    })
    expect(first.status).toBe('authorized')
    const followUp = await service.recordOwnerEvent({
      eventId: 'priority-2',
      sourceKind: 'direct_owner_event',
      rootSessionId: 'session-1',
      originTurn: 2,
      workspaceId: workspace,
      repositoryId: workspace,
      scope: { kind: 'changes', changes: ['add-alpha'] },
    })
    expect(followUp.status).toBe('authorized')
    if (first.status !== 'authorized' || followUp.status !== 'authorized') return
    expect(followUp.scopeRevision).toBe(1)
    const executionId = String(first.executionId)
    const caller = { sessionId: 'session-1', workspace, repositoryId: workspace }
    const status = await service.status(caller, { executionId })
    expect(status.ok).toBe(true)
    if (status.ok) {
      expect(status.scopeRevision).toBe(1)
      expect((status.units as Array<{ id: string }>).map((unit) => unit.id)).toEqual([
        'add-alpha',
        'add-beta',
        'add-gamma',
      ])
    }
    const envelope = await signedState(workspace)
    const state = envelope.state as {
      authorizations: Record<string, { units: string[]; scopeRevision: number }>
      executions: Record<string, { authorizationId: string }>
    }
    const savedAuthorization =
      state.authorizations[state.executions[executionId]?.authorizationId ?? ''] ??
      Object.values(state.authorizations)[0]
    expect(savedAuthorization?.units).toEqual(['add-alpha', 'add-beta', 'add-gamma'])
    expect(savedAuthorization?.scopeRevision).toBe(1)
    const refusal = await service.completionRefusal({
      workspace,
      sessionId: 'session-1',
      turn: 2,
      checkpointId: 'checkpoint-2-abcdefgh',
      callId: 'call-2',
      outcome: 'done',
      arguments: { outcome: 'done', next: 'finish' },
      legacyAutomation: false,
    })
    expect(refusal).toContain('managed completion refused')
    expect(refusal).toContain('add-beta')
    expect(refusal).toContain('add-gamma')
    let decision: { kind?: string; reason?: string } | undefined
    for (let attempt = 0; attempt < 500; attempt += 1) {
      decision = (await host.emit(
        'tools/pre-execute',
        {
          agent: host.agent,
          callId: 'call-goal',
          name: 'update_goal',
          arguments: { action: 'complete' },
        },
        async () => ({ kind: 'continue' }),
      )) as { kind?: string; reason?: string } | undefined
      if (decision?.reason?.includes('managed completion refused') === true) break
      await new Promise((resolve) => setTimeout(resolve, 20))
    }
    expect(decision?.kind).toBe('deny')
    expect(decision?.reason).toContain('managed completion refused')
    expect(decision?.reason).toContain('add-beta')
    expect(decision?.reason).toContain('add-gamma')
  })

  it('keeps one processed owner event pinned across two Host instances and restart', async () => {
    const workspace = await tempWorkspace()
    await addChange(workspace, 'add-alpha')
    await addChange(workspace, 'add-beta')
    const firstHost = fakeHost(workspace)
    enableHost(firstHost)
    const first = await executionOf(firstHost).recordOwnerEvent({
      eventId: 'user:1',
      sourceKind: 'direct_owner_event',
      rootSessionId: 'session-1',
      originTurn: 1,
      workspaceId: workspace,
      repositoryId: workspace,
      scope: { kind: 'active_changes' },
    })
    expect(first.status).toBe('authorized')
    if (first.status !== 'authorized') return
    expect((first.authorization as { units: string[] }).units).toEqual(['add-alpha', 'add-beta'])
    await addChange(workspace, 'add-gamma')
    const secondHost = fakeHost(workspace)
    enableHost(secondHost)
    const replay = await executionOf(secondHost).recordOwnerEvent({
      eventId: 'user:1',
      sourceKind: 'direct_owner_event',
      rootSessionId: 'session-1',
      originTurn: 1,
      workspaceId: workspace,
      repositoryId: workspace,
      scope: { kind: 'active_changes' },
    })
    expect(replay.status).toBe('authorized')
    if (replay.status !== 'authorized') return
    expect(replay.created).toBe(false)
    expect(replay.scopeRevision).toBe(1)
    expect((replay.authorization as { units: string[] }).units).toEqual(['add-alpha', 'add-beta'])
    const status = await executionOf(secondHost).status(
      { sessionId: 'session-1', workspace, repositoryId: workspace },
      { executionId: String(first.executionId) },
    )
    expect(status.ok).toBe(true)
    if (status.ok) {
      expect((status.units as Array<{ id: string }>).map((unit) => unit.id)).toEqual([
        'add-alpha',
        'add-beta',
      ])
      expect(status.scopeRevision).toBe(1)
    }
    const executionId = String(first.executionId)
    await executionOf(firstHost).recordSessionMilestone(
      workspace,
      'session-1',
      'turn_close',
      undefined,
      'turn:1',
    )
    const replayTurn = await executionOf(firstHost).recordSessionMilestone(
      workspace,
      'session-1',
      'turn_close',
      undefined,
      'turn:1',
    )
    void replayTurn
    await executionOf(firstHost).recordSessionMilestone(
      workspace,
      'session-1',
      'turn_close',
      undefined,
      'turn:2',
    )
    await executionOf(secondHost).recordSessionMilestone(
      workspace,
      'session-1',
      'turn_close',
      undefined,
      'turn:3',
    )
    const envelope = await signedState(workspace)
    const triggers = (
      envelope.state.triggers as Record<string, Array<{ triggerId: string; kind: string }>>
    )[executionId]?.filter((trigger) => trigger.kind === 'turn_close')
    expect(triggers).toHaveLength(3)
    expect(new Set(triggers?.map((trigger) => trigger.triggerId)).size).toBe(3)
  })

  it('enforces current authorization on root writes and withholds unconfined channels while an execution is active', async () => {
    const workspace = await tempWorkspace()
    const host = fakeHost(workspace)
    enableHost(host)
    const service = executionOf(host)
    const intake = await service.recordOwnerEvent({
      eventId: 'scope-1',
      sourceKind: 'structured_owner_action',
      rootSessionId: 'session-1',
      originTurn: 1,
      workspaceId: workspace,
      repositoryId: workspace,
      scope: { kind: 'task', description: 'Add alpha', paths: ['src/add-alpha'] },
      completion: 'implement',
    })
    expect(intake.status).toBe('authorized')
    const decide = async (callId: string, name: string, args: Record<string, unknown>) => {
      let nextCalled = false
      const decision = (await host.emit(
        'tools/pre-execute',
        {
          agent: host.agent,
          callId,
          name,
          arguments: args,
        },
        async () => {
          nextCalled = true
          return { kind: 'continue' }
        },
      )) as { kind?: string; reason?: string } | undefined
      return { decision, nextCalled }
    }
    for (const [label, name, args] of [
      ['write-outside', 'write', { file_path: 'src/add-beta/a.md' }],
      ['edit-outside', 'edit', { file_path: 'src/add-beta/a.md' }],
      ['normalized-outside', 'write', { path: 'src/add-alpha/../add-beta/a.md' }],
      ['backslash-outside', 'write', { path: 'src\\add-beta\\a.md' }],
      ['absolute-outside', 'write', { file_path: join(workspace, 'src', 'add-beta', 'a.md') }],
    ] as const) {
      const { decision, nextCalled } = await decide(`call-${label}`, name, args)
      expect(decision?.kind, label).toBe('deny')
      expect(decision?.reason, label).toContain('outside the current authorized write scope')
      expect(nextCalled, label).toBe(false)
    }
    for (const [label, name, args] of [
      ['allowed', 'write', { file_path: 'src/add-alpha/a.ts' }],
      ['allowed-normalized', 'edit', { path: 'src/add-alpha/../add-alpha/a.ts' }],
    ] as const) {
      const { decision, nextCalled } = await decide(`call-${label}`, name, args)
      expect(decision?.kind, label).toBe('continue')
      expect(nextCalled, label).toBe(true)
    }
    const directSubagent = await decide('call-direct-subagent', 'subagent', {
      description: 'Inspect the repository',
      prompt: 'List the files.',
    })
    expect(directSubagent.decision?.kind).toBe('continue')
    expect(directSubagent.nextCalled).toBe(true)
    for (const [name, args] of [
      ['run_code', { code: 'require("fs").readFileSync("x", "utf8")' }],
      ['pwsh', { command: 'Get-ChildItem' }],
    ] as const) {
      const { decision, nextCalled } = await decide(`call-root-${name}`, name, args)
      expect(decision?.kind, name).toBe('deny')
      expect(decision?.reason, name).toContain('opaque write channel')
      expect(nextCalled, name).toBe(false)
    }
  })

  it('withholds managed writes without accepted scope while read-only discovery stays available', async () => {
    const workspace = await tempWorkspace()
    const host = fakeHost(workspace)
    enableHost(host)
    const decide = async (callId: string, name: string, args: Record<string, unknown>) => {
      let nextCalled = false
      const decision = (await host.emit(
        'tools/pre-execute',
        { agent: host.agent, callId, name, arguments: args },
        async () => {
          nextCalled = true
          return { kind: 'continue' }
        },
      )) as { kind?: string; reason?: string } | undefined
      return { decision, nextCalled }
    }
    // The catalog is loaded in the background; until proven ready a tool call
    // fails closed with a retryable refusal instead of waiting on disk.
    for (let attempt = 0; attempt < 100; attempt += 1) {
      const probe = await decide('call-catalog-load', 'read', { path: 'README.md' })
      if (probe.decision?.kind === 'continue') break
      await new Promise((resolve) => setTimeout(resolve, 10))
    }
    const unregistered = await decide('call-unregistered', 'write', {
      file_path: 'src/unregistered.ts',
    })
    expect(unregistered.decision?.kind).toBe('deny')
    expect(unregistered.decision?.reason).toContain('registration must resolve first')
    expect(unregistered.nextCalled).toBe(false)
    const readOnly = await decide('call-read', 'read', { path: 'README.md' })
    expect(readOnly.decision?.kind).toBe('continue')
    expect(readOnly.nextCalled).toBe(true)

    const pending = await executionOf(host).recordOwnerEvent({
      eventId: 'user:pending',
      sourceKind: 'direct_owner_event',
      rootSessionId: 'session-1',
      originTurn: 1,
      workspaceId: workspace,
      repositoryId: workspace,
      text: 'Implement the widget',
    })
    expect(pending.status).toBe('unresolved')
    const allowedWrite = await decide('call-pending', 'write', { file_path: 'src/widget.ts' })
    expect(allowedWrite.decision?.kind).toBe('deny')
    expect(allowedWrite.decision?.reason).toContain('registration must resolve first')
    expect(allowedWrite.nextCalled).toBe(false)
    const opaque = await decide('call-pending-shell', 'pwsh', { command: 'Get-ChildItem' })
    expect(opaque.decision?.kind).toBe('deny')
    expect(opaque.decision?.reason).toContain('opaque write channel')
    expect(opaque.nextCalled).toBe(false)
  })

  it('enforces current authorization at the tool execution write fallthrough without a Change Lead assignment', async () => {
    const workspace = await tempWorkspace()
    const host = fakeHost(workspace)
    enableHost(host)
    const intake = await executionOf(host).recordOwnerEvent({
      eventId: 'scope-execute-1',
      sourceKind: 'structured_owner_action',
      rootSessionId: 'session-1',
      originTurn: 1,
      workspaceId: workspace,
      repositoryId: workspace,
      scope: { kind: 'task', description: 'Add alpha', paths: ['src/add-alpha'] },
      completion: 'implement',
    })
    expect(intake.status).toBe('authorized')
    const executeWrite = async (callId: string, args: Record<string, unknown>) => {
      for (let attempt = 0; attempt < 200; attempt += 1) {
        let nextCalled = false
        const result = await host.emit(
          'tools/execute',
          { agent: host.agent, callId, name: 'write', arguments: args },
          async () => {
            nextCalled = true
            return {
              isError: false,
              value: { text: 'written' },
              content: [{ type: 'text', text: 'written' }],
            }
          },
        )
        if (!JSON.stringify(result ?? '').includes('being prepared; retry the call')) {
          return { result, nextCalled }
        }
        await new Promise((resolve) => setTimeout(resolve, 10))
      }
      throw new Error('write admission did not settle')
    }
    const outside = await executeWrite('call-execute-outside', {
      file_path: 'src/add-alpha/../add-beta/a.md',
    })
    expect(outside.result).toMatchObject({ isError: true })
    expect(JSON.stringify(outside.result)).toContain('outside the current authorized write scope')
    const allowed = await executeWrite('call-execute-allowed', {
      file_path: 'src/add-alpha/a.ts',
    })
    expect(allowed.result).toMatchObject({ isError: false })
    expect(allowed.nextCalled).toBe(true)
  })

  it('does not reject direct subagents at the tool guard even when child agents are forbidden', async () => {
    const workspace = await tempWorkspace()
    const host = fakeHost(workspace)
    enableHost(host)
    const service = executionOf(host)
    const intake = await service.recordOwnerEvent({
      eventId: 'child-ban',
      sourceKind: 'structured_owner_action',
      rootSessionId: 'session-1',
      originTurn: 1,
      workspaceId: workspace,
      repositoryId: workspace,
      scope: { kind: 'task', description: 'Change alpha', paths: ['src/alpha'] },
      completion: 'implement',
      childDelegation: 'forbidden',
    })
    expect(intake.status).toBe('authorized')
    let nextCalled = false
    const decision = (await host.emit(
      'tools/pre-execute',
      {
        agent: host.agent,
        callId: 'call-forbidden-subagent',
        name: 'subagent',
        arguments: { description: 'Inspect files', prompt: 'List the files.' },
      },
      async () => {
        nextCalled = true
        return { kind: 'continue' }
      },
    )) as { kind?: string; reason?: string } | undefined
    expect(decision?.kind).toBe('continue')
    expect(nextCalled).toBe(true)
  })

  it('confines confirmed worker writes to current authorization and withholds unassigned or opaque channels', async () => {
    const workspace = await tempWorkspace()
    const host = fakeHost(workspace)
    enableHost(host)
    const service = executionOf(host)
    const intake = await service.recordOwnerEvent({
      eventId: 'scope-worker',
      sourceKind: 'structured_owner_action',
      rootSessionId: 'session-1',
      originTurn: 1,
      workspaceId: workspace,
      repositoryId: workspace,
      scope: { kind: 'task', description: 'Add alpha', paths: ['src/add-alpha'] },
      completion: 'implement',
    })
    expect(intake.status).toBe('authorized')
    if (intake.status !== 'authorized') return
    let generation = 1
    await mutateSignedState(workspace, (state) => {
      const executions = state.executions as Record<string, Record<string, unknown>>
      const summary = executions[String(intake.executionId)]
      if (summary === undefined) throw new Error('execution fixture missing')
      summary.state = 'running'
      generation = Number(summary.generation)
      const assignments = state.assignments as Record<string, unknown>
      assignments['assignment-1'] = {
        assignmentId: 'assignment-1',
        executionId: intake.executionId,
        laneId: 'lane-1',
        kind: 'activation',
        attemptState: 'confirmed',
        parentSessionId: 'session-1',
        childId: 'child-1',
        root: workspace,
        fingerprint: 'fp-1',
        tag: 'checkpoint-lane: checkpoint-1-abcdefgh/lane-1',
        generation,
        scope: ['src/add-alpha'],
        metadata: {
          assignmentId: 'assignment-1',
          executionId: intake.executionId,
          laneId: 'lane-1',
          tag: 'checkpoint-lane: checkpoint-1-abcdefgh/lane-1',
          fingerprint: 'fp-1',
          parentSessionId: 'session-1',
          root: workspace,
          generation,
          owner: 'session-1',
          mode: 'write',
          scope: ['src/add-alpha'],
          checkpointId: 'checkpoint-1-abcdefgh',
          originTurn: 1,
        },
      }
    })
    const childAgent = (id: string) => ({
      id,
      session: {
        id,
        header: { origin: 'subagent', parentSession: 'session-1', cwd: workspace },
        snapshotEvents: () => [],
        on: () => () => {},
      },
      ctx: { on: () => () => {} },
      status: 'running',
      inbox: { remove: () => true },
    })
    host.agents.push(childAgent('child-1') as never, childAgent('child-2') as never)
    const decide = async (agent: unknown, callId: string, name: string, args: unknown) => {
      let nextCalled = false
      const decision = (await host.emit(
        'tools/pre-execute',
        { agent, callId, name, arguments: args },
        async () => {
          nextCalled = true
          return { kind: 'continue' }
        },
      )) as { kind?: string; reason?: string } | undefined
      return { decision, nextCalled }
    }
    const allowed = await decide(host.agents[1], 'call-child-ok', 'write', {
      file_path: 'src/add-alpha/a.ts',
    })
    expect(allowed.decision?.kind).toBe('continue')
    expect(allowed.nextCalled).toBe(true)
    const outside = await decide(host.agents[1], 'call-child-out', 'write', {
      file_path: 'src/add-beta/b.ts',
    })
    expect(outside.decision?.kind).toBe('deny')
    expect(outside.decision?.reason).toContain('outside the current authorized write scope')
    expect(outside.nextCalled).toBe(false)
    const normalizedOutside = await decide(host.agents[1], 'call-child-normalized-out', 'write', {
      path: 'src/add-alpha/../add-beta/b.ts',
    })
    expect(normalizedOutside.decision?.kind).toBe('deny')
    expect(normalizedOutside.decision?.reason).toContain(
      'outside the current authorized write scope',
    )
    expect(normalizedOutside.nextCalled).toBe(false)
    const edited = await decide(host.agents[1], 'call-child-edit', 'edit', {
      file_path: 'src/add-alpha/a.ts',
    })
    expect(edited.decision?.kind).toBe('continue')
    expect(edited.nextCalled).toBe(true)
    const shell = await decide(host.agents[1], 'call-child-shell', 'pwsh', {
      command: 'Write-Output ok',
    })
    expect(shell.decision?.kind).toBe('deny')
    expect(shell.decision?.reason).toContain('opaque write channel')
    expect(shell.nextCalled).toBe(false)
    const unassigned = await decide(host.agents[2], 'call-foreign-child', 'write', {
      file_path: 'src/add-alpha/a.ts',
    })
    expect(unassigned.decision?.kind).toBe('deny')
    expect(unassigned.decision?.reason).toContain('no current write authorization')
    expect(unassigned.nextCalled).toBe(false)
  })

  it('does not persist a blocking intake and still accepts an authenticated OpenSpec command', async () => {
    const workspace = await tempWorkspace()
    await addChange(workspace, 'add-alpha')
    const firstHost = fakeHost(workspace)
    enableHost(firstHost)
    const first = await executionOf(firstHost).recordOwnerEvent({
      eventId: 'user:1',
      sourceKind: 'direct_owner_event',
      rootSessionId: 'session-1',
      originTurn: 1,
      workspaceId: workspace,
      repositoryId: workspace,
      text: 'Implement the widget',
    })
    expect(first.status).toBe('unresolved')
    if (first.status === 'unresolved') expect(first.code).toBe('OWNER_DECISION_REQUIRED')
    // The live owner-intake queue has one writer per workspace; hand the queue
    // to the second host as a restart would, rather than running two owners.
    firstHost.dispose()
    await new Promise((resolve) => setTimeout(resolve, 100))
    const secondHost = fakeHost(workspace)
    enableHost(secondHost)
    const refusal = await executionOf(secondHost).completionRefusal({
      workspace,
      sessionId: 'session-1',
      turn: 1,
      checkpointId: 'checkpoint-1-abcdefgh',
      callId: 'call-1',
      outcome: 'done',
      arguments: { outcome: 'done', next: 'finish' },
      legacyAutomation: false,
    })
    expect(refusal).toBeUndefined()
    secondHost.events.push({
      type: 'user/message',
      seq: 2,
      data: {
        turn: 1,
        source: { kind: 'user-question-reply', callId: 'ask-1' },
        text: '/openspec-apply-change add-alpha',
      },
    })
    await secondHost.emit(
      'agent/pre-step',
      {
        agent: secondHost.agent,
        turn: 1,
        step: 1,
        messages: [],
      },
      async () => ({ kind: 'continue' }),
    )
    type IntegrationState = {
      pendingIntakes?: Record<string, unknown>
      executions: Record<string, { outcomes: Array<{ id: string }> }>
      authorizations: Record<string, { scopeKind: string; allowedPaths: Record<string, string[]> }>
    }
    let state: IntegrationState | undefined
    for (let attempt = 0; attempt < 100; attempt += 1) {
      try {
        const candidate = (await signedState(workspace)).state as IntegrationState
        if (Object.keys(candidate.authorizations).length > 0) {
          state = candidate
          break
        }
      } catch {
        // The background owner observation is still persisting its first state.
      }
      await new Promise((resolve) => setTimeout(resolve, 20))
    }
    if (state === undefined) throw new Error('owner observation state did not become available')
    expect(state.pendingIntakes ?? {}).toEqual({})
    const authorization = Object.values(state.authorizations)[0]
    expect(authorization?.scopeKind).toBe('changes')
    expect(Object.values(authorization?.allowedPaths ?? {}).flat()).toEqual([
      'openspec/changes/add-alpha',
    ])
    expect(Object.keys(state.executions)).toHaveLength(1)
  })

  it('enforces no-subagent restrictions and persisted begin restrictions before real starts', async () => {
    const restrictedWorkspace = await tempWorkspace()
    await addChange(restrictedWorkspace, 'add-alpha')
    await addChange(restrictedWorkspace, 'add-beta')
    const restrictedHost = fakeHost(restrictedWorkspace)
    enableHost(restrictedHost)
    const restricted = await executionOf(restrictedHost).recordOwnerEvent({
      eventId: 'ban-1',
      sourceKind: 'direct_owner_event',
      rootSessionId: 'session-1',
      originTurn: 1,
      workspaceId: restrictedWorkspace,
      repositoryId: restrictedWorkspace,
      scope: { kind: 'changes', changes: ['add-alpha', 'add-beta'] },
      parallel: false,
      childDelegation: 'forbidden',
    })
    expect(restricted.status).toBe('authorized')
    if (restricted.status !== 'authorized') return
    expect((restricted.authorization as { parallel: boolean }).parallel).toBe(false)
    await mutateSignedState(restrictedWorkspace, (state) => {
      const executions = state.executions as Record<
        string,
        { lanes: Array<Record<string, unknown>> }
      >
      for (const summary of Object.values(executions)) {
        for (const lane of summary.lanes) lane.worktree = restrictedWorkspace
      }
    })
    const restrictedRuntime = fakeRuntime()
    restrictedHost.runtimeRef.current = restrictedRuntime.runtime
    await executionOf(restrictedHost).reconcileNow(restrictedWorkspace)
    expect(restrictedRuntime.starts).toHaveLength(0)

    const positiveWorkspace = await tempWorkspace()
    await addChange(positiveWorkspace, 'add-alpha')
    const positiveHost = fakeHost(positiveWorkspace)
    enableHost(positiveHost)
    const positive = await executionOf(positiveHost).recordOwnerEvent({
      eventId: 'positive-1',
      sourceKind: 'direct_owner_event',
      rootSessionId: 'session-1',
      originTurn: 1,
      workspaceId: positiveWorkspace,
      repositoryId: positiveWorkspace,
      scope: { kind: 'changes', changes: ['add-alpha'] },
    })
    expect(positive.status).toBe('authorized')
    await mutateSignedState(positiveWorkspace, (state) => {
      const executions = state.executions as Record<
        string,
        { lanes: Array<Record<string, unknown>> }
      >
      for (const summary of Object.values(executions)) {
        for (const lane of summary.lanes) lane.worktree = positiveWorkspace
      }
    })
    const positiveRuntime = fakeRuntime()
    positiveHost.runtimeRef.current = positiveRuntime.runtime
    await executionOf(positiveHost).reconcileNow(positiveWorkspace)
    expect(positiveRuntime.starts.length).toBeGreaterThan(0)

    const beginWorkspace = await tempWorkspace()
    await addChange(beginWorkspace, 'add-alpha')
    await addChange(beginWorkspace, 'add-beta')
    const beginHost = fakeHost(beginWorkspace)
    enableHost(beginHost)
    const beginService = executionOf(beginHost)
    const beginIntake = await beginService.recordOwnerEvent({
      eventId: 'begin-1',
      sourceKind: 'direct_owner_event',
      rootSessionId: 'session-1',
      originTurn: 1,
      workspaceId: beginWorkspace,
      repositoryId: beginWorkspace,
      scope: { kind: 'changes', changes: ['add-alpha', 'add-beta'] },
    })
    expect(beginIntake.status).toBe('authorized')
    if (beginIntake.status !== 'authorized') return
    const beginRuntime = fakeRuntime()
    beginHost.runtimeRef.current = beginRuntime.runtime
    const begun = await beginService.begin(
      { sessionId: 'session-1', workspace: beginWorkspace, repositoryId: beginWorkspace },
      {
        scope: { kind: 'changes', changes: ['add-alpha', 'add-beta'] },
        completion: 'implement',
        parallel: false,
      },
    )
    expect(begun.ok).toBe(true)
    if (begun.ok) expect(begun.parallel).toBe(false)
    const status = await beginService.status(
      { sessionId: 'session-1', workspace: beginWorkspace, repositoryId: beginWorkspace },
      { executionId: String(beginIntake.executionId) },
    )
    expect(status.ok).toBe(true)
    if (status.ok) expect(status.parallel).toBe(false)
    const relaxed = await beginService.begin(
      { sessionId: 'session-1', workspace: beginWorkspace, repositoryId: beginWorkspace },
      {
        scope: { kind: 'changes', changes: ['add-alpha', 'add-beta'] },
        completion: 'implement',
        parallel: true,
      },
    )
    expect(relaxed.ok).toBe(false)
    await mutateSignedState(beginWorkspace, (state) => {
      const executions = state.executions as Record<
        string,
        { lanes: Array<Record<string, unknown>> }
      >
      for (const summary of Object.values(executions)) {
        for (const lane of summary.lanes) lane.worktree = beginWorkspace
      }
    })
    await beginService.reconcileNow(beginWorkspace)
    expect(beginRuntime.starts).toHaveLength(0)
  })

  it('stops managed execution on direct abort and cancels active workers and queued messages on stop', async () => {
    const workspace = await tempWorkspace()
    await addChange(workspace, 'add-alpha')
    const host = fakeHost(workspace)
    enableHost(host)
    const service = executionOf(host)
    const intake = await service.recordOwnerEvent({
      eventId: 'stop-1',
      sourceKind: 'direct_owner_event',
      rootSessionId: 'session-1',
      originTurn: 1,
      workspaceId: workspace,
      repositoryId: workspace,
      scope: { kind: 'changes', changes: ['add-alpha'] },
    })
    expect(intake.status).toBe('authorized')
    if (intake.status !== 'authorized') return
    const executionId = String(intake.executionId)
    await mutateSignedState(workspace, (state) => {
      const executions = state.executions as Record<
        string,
        { lanes: Array<Record<string, unknown>> }
      >
      for (const summary of Object.values(executions)) {
        for (const lane of summary.lanes) lane.worktree = workspace
      }
    })
    const abortedRuntime = fakeRuntime()
    host.runtimeRef.current = abortedRuntime.runtime
    const controller = new AbortController()
    controller.abort()
    await host.emit('agent/turn-stopping', {
      agent: host.agent,
      turn: 1,
      signal: controller.signal,
    })
    let stoppedStatus = await service.status(
      { sessionId: 'session-1', workspace, repositoryId: workspace },
      { executionId },
    )
    for (let attempt = 0; attempt < 100; attempt += 1) {
      if (stoppedStatus.ok && (stoppedStatus as { state?: string }).state === 'stopped') break
      await new Promise((resolve) => setTimeout(resolve, 10))
      stoppedStatus = await service.status(
        { sessionId: 'session-1', workspace, repositoryId: workspace },
        { executionId },
      )
    }
    expect(stoppedStatus.ok).toBe(true)
    if (stoppedStatus.ok) expect(stoppedStatus.state).toBe('stopped')
    await service.reconcileNow(workspace)
    expect(abortedRuntime.starts).toHaveLength(0)

    const cancelWorkspace = await tempWorkspace()
    await addChange(cancelWorkspace, 'add-beta')
    const cancelHost = fakeHost(cancelWorkspace)
    enableHost(cancelHost)
    const cancelService = executionOf(cancelHost)
    const cancelIntake = await cancelService.recordOwnerEvent({
      eventId: 'stop-2',
      sourceKind: 'direct_owner_event',
      rootSessionId: 'session-1',
      originTurn: 1,
      workspaceId: cancelWorkspace,
      repositoryId: cancelWorkspace,
      scope: { kind: 'changes', changes: ['add-beta'] },
    })
    expect(cancelIntake.status).toBe('authorized')
    if (cancelIntake.status !== 'authorized') return
    const cancelExecutionId = String(cancelIntake.executionId)
    await mutateSignedState(cancelWorkspace, (state) => {
      const executions = state.executions as Record<
        string,
        { state: string; lanes: Array<Record<string, unknown>>; cancellationGeneration: number }
      >
      const assignments: Record<string, unknown> = {}
      for (const [id, summary] of Object.entries(executions)) {
        summary.state = 'running'
        for (const lane of summary.lanes) {
          lane.state = 'running'
          lane.worktree = cancelWorkspace
          for (const childId of ['child-a', 'child-b']) {
            const attemptId = `assignment-${childId}`
            assignments[attemptId] = {
              assignmentId: attemptId,
              executionId: id,
              laneId: lane.id,
              kind: 'activation',
              attemptState: 'confirmed',
              parentSessionId: 'session-1',
              childId,
              runId: `run-${childId}`,
              root: cancelWorkspace,
              fingerprint: lane.fingerprint,
              tag: `lane-tag: ${String(lane.id)}`,
              generation: 1,
              startedAt: 1,
              confirmedAt: 2,
            }
            lane.state = 'running'
          }
          break
        }
      }
      state.assignments = assignments
      state.leadObligations = {
        'obligation-1': {
          obligationId: 'obligation-1',
          executionId: cancelExecutionId,
          rootSessionId: 'session-1',
          workspace: cancelWorkspace,
          kind: 'worker_completion',
          state: 'delivered',
          attempts: 0,
          maxAttempts: 3,
          generation: 0,
          createdAt: 1,
          updatedAt: 1,
          deliveredAt: 1,
          messageId: 'msg-a',
        },
      }
      state.queuedLeadMessages = { [cancelExecutionId]: ['msg-a'] }
    })
    const cancelRuntime = fakeRuntime()
    cancelHost.runtimeRef.current = cancelRuntime.runtime
    const stopped = await cancelService.stop(
      { sessionId: 'session-1', workspace: cancelWorkspace, repositoryId: cancelWorkspace },
      { executionId: cancelExecutionId },
    )
    expect(stopped.ok).toBe(true)
    if (stopped.ok) expect(stopped.cancellationRequested).toBe(true)
    expect(cancelRuntime.interrupts.map((entry) => entry.target).sort()).toEqual([
      'child-a',
      'child-b',
    ])
    expect(cancelHost.removedInbox).toContain('msg-a')
    await cancelService.reconcileNow(cancelWorkspace)
    expect(cancelRuntime.starts).toHaveLength(0)
  })

  it('reports missing runtime capability on begin and status without preparing worktrees', async () => {
    const workspace = await tempWorkspace()
    await addChange(workspace, 'add-alpha')
    const host = fakeHost(workspace)
    enableHost(host)
    const service = executionOf(host)
    const intake = await service.recordOwnerEvent({
      eventId: 'cap-1',
      sourceKind: 'direct_owner_event',
      rootSessionId: 'session-1',
      originTurn: 1,
      workspaceId: workspace,
      repositoryId: workspace,
      scope: { kind: 'changes', changes: ['add-alpha'] },
    })
    expect(intake.status).toBe('authorized')
    if (intake.status !== 'authorized') return
    const begun = await service.begin(
      { sessionId: 'session-1', workspace, repositoryId: workspace },
      { scope: { kind: 'changes', changes: ['add-alpha'] }, completion: 'implement' },
    )
    expect(begun.ok).toBe(false)
    if (!begun.ok) {
      expect((begun.error as { code: string }).code).toBe('CAPABILITY_UNAVAILABLE')
    }
    const status = await service.status(
      { sessionId: 'session-1', workspace, repositoryId: workspace },
      { executionId: String(intake.executionId) },
    )
    expect(status.ok).toBe(true)
    if (status.ok) {
      const blockers = status.blockers as Array<{ cause: string }>
      expect(blockers.some((blocker) => blocker.cause.includes('runtime'))).toBe(true)
      expect((status.idleReasons as string[]).some((reason) => reason.includes('runtime'))).toBe(
        true,
      )
    }
    const envelope = await signedState(workspace)
    const executions = envelope.state.executions as Record<
      string,
      { lanes: Array<{ worktree?: string }> }
    >
    expect(
      Object.values(executions).every((summary) =>
        summary.lanes.every((lane) => lane.worktree === undefined),
      ),
    ).toBe(true)
  })

  it('does not let a status read after restart register the workspace or start work', async () => {
    const workspace = await tempWorkspace()
    await addChange(workspace, 'add-alpha')
    const firstHost = fakeHost(workspace)
    enableHost(firstHost)
    const intake = await executionOf(firstHost).recordOwnerEvent({
      eventId: 'restart-status-1',
      sourceKind: 'direct_owner_event',
      rootSessionId: 'session-1',
      originTurn: 1,
      workspaceId: workspace,
      repositoryId: workspace,
      scope: { kind: 'changes', changes: ['add-alpha'] },
    })
    expect(intake.status).toBe('authorized')
    if (intake.status !== 'authorized') return
    await mutateSignedState(workspace, (state) => {
      const executions = state.executions as Record<
        string,
        { lanes: Array<Record<string, unknown>> }
      >
      for (const summary of Object.values(executions)) {
        for (const lane of summary.lanes) lane.worktree = workspace
      }
    })
    const secondHost = fakeHost(workspace)
    const restartedRuntime = fakeRuntime()
    secondHost.runtimeRef.current = restartedRuntime.runtime
    enableHost(secondHost)
    const status = await executionOf(secondHost).status(
      { sessionId: 'session-1', workspace, repositoryId: workspace },
      { executionId: String(intake.executionId) },
    )
    expect(status.ok).toBe(true)
    await new Promise((resolve) => setTimeout(resolve, 5_400))
    expect(restartedRuntime.starts).toHaveLength(0)
  }, 12_000)

  it('drives every milestone through the durable assessment schedule with a controlled clock', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] })
    const host = fakeHost(await tempWorkspace())
    try {
      const workspace = (host.agent.session as { header: { cwd: string } }).header.cwd
      await addChange(workspace, 'add-alpha')
      enableHost(host, {
        continuousExecution: { enabled: true, maxWriteLanes: 8, assessmentIntervalSeconds: 1 },
      })
      const service = executionOf(host)
      const intake = await service.recordOwnerEvent({
        eventId: 'clock-1',
        sourceKind: 'direct_owner_event',
        rootSessionId: 'session-1',
        originTurn: 1,
        workspaceId: workspace,
        repositoryId: workspace,
        scope: { kind: 'changes', changes: ['add-alpha'] },
      })
      expect(intake.status).toBe('authorized')
      if (intake.status !== 'authorized') return
      const executionId = String(intake.executionId)
      const beforeTimer = await signedState(workspace)
      const assessmentsBefore = (
        (beforeTimer.state.assessments as Record<string, unknown[]>)[executionId] ?? []
      ).length
      await vi.advanceTimersByTimeAsync(5_500)
      await service.reconcileNow(workspace)
      const before = await signedState(workspace)
      const stateBefore = before.state as {
        triggers: Record<string, Array<{ kind: string }>>
        assessments: Record<string, Array<{ uncovered: string[]; triggerIds: string[] }>>
        assessmentSchedules: Record<
          string,
          { triggers: Array<{ kind: string }>; coveredTriggerIds: string[]; expiryCount: number }
        >
      }
      expect(stateBefore.triggers[executionId]?.some((t) => t.kind === 'progress_expiry')).toBe(
        false,
      )
      expect(
        stateBefore.assessmentSchedules[executionId]?.triggers.some(
          (trigger) => trigger.kind === 'progress_expiry',
        ),
      ).toBe(false)
      expect(stateBefore.assessmentSchedules[executionId]?.expiryCount).toBe(0)
      expect(stateBefore.assessments[executionId]?.length).toBe(assessmentsBefore)
      expect(stateBefore.assessmentSchedules[executionId]?.coveredTriggerIds).toEqual([])
      await service.recordSessionMilestone(
        workspace,
        'session-1',
        'turn_close',
        undefined,
        'turn:1',
      )
      await service.recordWorkspaceMilestone(workspace, 'review_result', undefined, 'review:1')
      await service.recordWorkspaceMilestone(workspace, 'dependency_change', undefined, 'dep:1')
      await service.recordWorkspaceMilestone(
        workspace,
        'integration_transition',
        undefined,
        'integration:1',
      )
      await service.recordWorkspaceMilestone(workspace, 'goal_change', undefined, 'goal:1')
      await service.recordWorkspaceMilestone(workspace, 'recovery', undefined, 'recovery:1')
      const after = await signedState(workspace)
      const stateAfter = after.state as {
        triggers: Record<string, Array<{ kind: string; triggerId: string }>>
        assessments: Record<string, Array<{ uncovered: string[]; triggerIds: string[] }>>
        assessmentSchedules: Record<string, { coveredTriggerIds: string[] }>
      }
      const kinds = new Set(stateAfter.triggers[executionId]?.map((trigger) => trigger.kind))
      expect(kinds.has('progress_expiry')).toBe(false)
      for (const kind of [
        'turn_close',
        'review_result',
        'dependency_change',
        'integration_transition',
        'goal_change',
        'recovery',
      ]) {
        expect(kinds.has(kind), kind).toBe(true)
      }
      expect(stateAfter.assessmentSchedules[executionId]?.coveredTriggerIds).toEqual([])
      const assessedTriggerIds = new Set(
        stateAfter.assessments[executionId]?.flatMap((entry) => entry.triggerIds) ?? [],
      )
      const milestoneTriggers = (stateAfter.triggers[executionId] ?? []).filter((trigger) =>
        [
          'turn_close',
          'review_result',
          'dependency_change',
          'integration_transition',
          'goal_change',
          'recovery',
        ].includes(trigger.kind),
      )
      for (const trigger of milestoneTriggers) {
        expect(assessedTriggerIds.has(trigger.triggerId), trigger.kind).toBe(true)
      }
      expect(
        stateAfter.assessments[executionId]?.every((entry) => entry.uncovered.length > 0),
      ).toBe(true)
      await service.observeSessionPrompt({
        workspaceId: workspace,
        sessionId: 'ordinary-boundary',
        ownerRequest: 'Implement alpha with tests',
      })
      const startAt = Date.now()
      await service.recordSessionActivity({
        workspaceId: workspace,
        sessionId: 'ordinary-boundary',
      })
      vi.setSystemTime(startAt + 29 * 60_000)
      await service.recordSessionActivity({
        workspaceId: workspace,
        sessionId: 'ordinary-boundary',
      })
      let reviewState = await service.snapshotState(workspace)
      expect(reviewState.sessionReviews?.sessions['ordinary-boundary']?.due).toBe(false)
      vi.setSystemTime(startAt + 30 * 60_000)
      await service.recordSessionActivity({
        workspaceId: workspace,
        sessionId: 'ordinary-boundary',
      })
      reviewState = await service.snapshotState(workspace)
      expect(reviewState.sessionReviews?.sessions['ordinary-boundary']?.due).toBe(true)
      expect(reviewState.sessionReviews?.sessions['ordinary-boundary']?.activeMs).toBe(30 * 60_000)
      await service.reconcileNow(workspace)
      vi.setSystemTime(startAt + 60 * 60_000)
      await service.recordSessionActivity({
        workspaceId: workspace,
        sessionId: 'ordinary-boundary',
      })
      reviewState = await service.snapshotState(workspace)
      expect(reviewState.sessionReviews?.sessions['ordinary-boundary']?.due).toBe(true)
      expect(reviewState.sessionReviews?.sessions['ordinary-boundary']?.activeMs).toBe(60 * 60_000)
    } finally {
      host.dispose()
      vi.useRealTimers()
    }
  })

  it('routes worker completion to one lead return through idle, busy, stop and restart checks', async () => {
    const idleWorkspace = await tempWorkspace()
    const idle = await seedLeadReturnHost(idleWorkspace)
    expect(idle).toBeDefined()
    if (idle !== undefined) {
      await idle.host.emitAgent('subagent/end', {
        id: 'child-a',
        runId: 'run-a',
        parentSessionId: 'session-1',
        provider: 'spawn',
        stopReason: 'completed',
      })
      await waitFor(() => idle.host.steered.length > 0)
      expect(idle.host.steered).toHaveLength(1)
      expect((idle.host.steered[0] as { source?: { kind?: string } }).source?.kind).toBe(
        'workflows-lead-return',
      )
      await idle.service.deliverLeadReturns(idleWorkspace)
      expect(idle.host.steered).toHaveLength(1)
    }

    const busyWorkspace = await tempWorkspace()
    const busy = await seedLeadReturnHost(busyWorkspace)
    expect(busy).toBeDefined()
    if (busy !== undefined) {
      busy.host.setAgentStatus('running')
      await busy.host.emitAgent('subagent/end', {
        id: 'child-a',
        runId: 'run-a',
        parentSessionId: 'session-1',
        provider: 'spawn',
        stopReason: 'completed',
      })
      await new Promise((resolve) => setTimeout(resolve, 250))
      await busy.service.deliverLeadReturns(busyWorkspace)
      expect(busy.host.steered).toHaveLength(0)
      busy.host.setAgentStatus('idle')
      await busy.service.deliverLeadReturns(busyWorkspace)
      expect(busy.host.steered).toHaveLength(1)
      await busy.service.deliverLeadReturns(busyWorkspace)
      expect(busy.host.steered).toHaveLength(1)
    }

    const restartWorkspace = await tempWorkspace()
    const beforeRestart = await seedLeadReturnHost(restartWorkspace)
    expect(beforeRestart).toBeDefined()
    if (beforeRestart !== undefined) {
      beforeRestart.host.setAgentStatus('running')
      await beforeRestart.host.emitAgent('subagent/end', {
        id: 'child-a',
        runId: 'run-a',
        parentSessionId: 'session-1',
        provider: 'spawn',
        stopReason: 'completed',
      })
      await new Promise((resolve) => setTimeout(resolve, 250))
      expect(beforeRestart.host.steered).toHaveLength(0)
      const afterRestartHost = fakeHost(restartWorkspace)
      enableHost(afterRestartHost)
      await executionOf(afterRestartHost).deliverLeadReturns(restartWorkspace)
      expect(afterRestartHost.steered).toHaveLength(1)
      await executionOf(afterRestartHost).deliverLeadReturns(restartWorkspace)
      expect(afterRestartHost.steered).toHaveLength(1)
    }

    const stoppedWorkspace = await tempWorkspace()
    const stopped = await seedLeadReturnHost(stoppedWorkspace)
    expect(stopped).toBeDefined()
    if (stopped !== undefined) {
      const stopResult = await stopped.service.stop(
        { sessionId: 'session-1', workspace: stoppedWorkspace, repositoryId: stoppedWorkspace },
        { executionId: stopped.executionId },
      )
      expect(stopResult.ok).toBe(true)
      await stopped.service.deliverLeadReturns(stoppedWorkspace)
      expect(stopped.host.steered).toHaveLength(0)
    }
  })

  it('routes live worker completion through the Goal Controller instead of a competing lead steer', async () => {
    const workspace = await tempWorkspace()
    const seeded = await seedLeadReturnHost(workspace)
    expect(seeded).toBeDefined()
    if (seeded === undefined) return
    const notifications: Array<{ sessionId: string; event: Record<string, unknown> }> = []
    seeded.host.provided.set('goalController', {
      status: () => ({ state: 'RUNNING' }),
      notify: async (sessionId: string, event: Record<string, unknown>) => {
        notifications.push({ sessionId, event })
      },
    })
    await seeded.host.emitAgent('subagent/end', {
      id: 'child-a',
      runId: 'run-a',
      parentSessionId: 'session-1',
      provider: 'spawn',
      stopReason: 'completed',
    })
    await seeded.service.deliverLeadReturns(workspace)
    expect(seeded.host.steered).toHaveLength(0)
    expect(notifications).toHaveLength(1)
    expect(notifications[0]?.sessionId).toBe('session-1')
    expect(notifications[0]?.event.kind).toBe('worker-event')
    expect(String(notifications[0]?.event.detail)).toContain('completed worker')
  })

  it('suppresses live worker lead returns while the controlled goal is paused or complete', async () => {
    for (const state of ['PAUSED', 'COMPLETED']) {
      const workspace = await tempWorkspace()
      const seeded = await seedLeadReturnHost(workspace)
      expect(seeded).toBeDefined()
      if (seeded === undefined) continue
      let notified = 0
      seeded.host.provided.set('goalController', {
        status: () => ({ state }),
        notify: async () => {
          notified += 1
        },
      })
      await seeded.host.emitAgent('subagent/end', {
        id: 'child-a',
        runId: 'run-a',
        parentSessionId: 'session-1',
        provider: 'spawn',
        stopReason: 'completed',
      })
      await seeded.service.deliverLeadReturns(workspace)
      expect(seeded.host.steered).toHaveLength(0)
      expect(notified).toBe(0)
    }
  })

  it('transitions a confirmed worker to exited from the real cwd-less subagent/end event', async () => {
    const workspace = await tempWorkspace()
    await addChange(workspace, 'add-alpha')
    const host = fakeHost(workspace)
    enableHost(host)
    const service = executionOf(host)
    const intake = await service.recordOwnerEvent({
      eventId: 'lead-cwdless-end',
      sourceKind: 'direct_owner_event',
      rootSessionId: 'session-1',
      originTurn: 1,
      workspaceId: workspace,
      repositoryId: workspace,
      scope: { kind: 'changes', changes: ['add-alpha'] },
    })
    expect(intake.status).toBe('authorized')
    if (intake.status !== 'authorized') return
    const executionId = String(intake.executionId)
    await mutateSignedState(workspace, (state) => {
      const executions = state.executions as Record<
        string,
        { state: string; lanes: Array<Record<string, unknown>> }
      >
      const summary = executions[executionId]
      if (summary === undefined) return
      summary.state = 'running'
      const lane = summary.lanes[0]
      if (lane !== undefined) {
        lane.state = 'running'
        lane.worktree = workspace
      }
      state.assignments = {
        'assignment-end': {
          assignmentId: 'assignment-end',
          executionId,
          laneId: lane?.id,
          kind: 'activation',
          attemptState: 'confirmed',
          parentSessionId: 'session-1',
          childId: 'child-end',
          runId: 'run-end',
          root: workspace,
          fingerprint: lane?.fingerprint,
          tag: `lane-tag: ${String(lane?.id)}`,
          generation: (summary as { generation?: number }).generation ?? 1,
          startedAt: 1,
          confirmedAt: 2,
        },
      }
    })
    await host.emit('agent/created', { agent: host.agent })
    await host.emitAgent('subagent/end', {
      id: 'child-end',
      runId: 'run-end',
      provider: 'spawn',
      stopReason: 'completed',
    })
    await waitFor(() => host.steered.length > 0, 5_000)
    const stored = await signedState(workspace)
    const assignments = stored.state.assignments as Record<string, { attemptState: string }>
    expect(assignments['assignment-end']?.attemptState).toBe('exited')
    expect(host.steered).toHaveLength(1)
    expect((host.steered[0] as { source?: { kind?: string } }).source?.kind).toBe(
      'workflows-lead-return',
    )
  })

  it('routes worker completion to the active Change Lead and never falls back to the root for a parked assignment', async () => {
    const workspace = await tempWorkspace()
    await addChange(workspace, 'add-alpha')
    const host = fakeHost(workspace)
    enableHost(host)
    const service = executionOf(host)
    const intake = await service.recordOwnerEvent({
      eventId: 'lead-route-event',
      sourceKind: 'direct_owner_event',
      rootSessionId: 'session-1',
      originTurn: 1,
      workspaceId: workspace,
      repositoryId: workspace,
      scope: { kind: 'changes', changes: ['add-alpha'] },
    })
    expect(intake.status).toBe('authorized')
    if (intake.status !== 'authorized') return
    const executionId = String(intake.executionId)
    const leadSteered: unknown[] = []
    host.agents.push({
      id: 'lead-alpha',
      status: 'idle',
      steer: (message: unknown) => {
        leadSteered.push(message)
      },
      cancel: () => {},
      inbox: { remove: () => true },
    })
    await mutateSignedState(workspace, (state) => {
      const executions = state.executions as Record<
        string,
        { state: string; lanes: Array<Record<string, unknown>> }
      >
      const summary = executions[executionId]
      if (summary === undefined) return
      summary.state = 'running'
      const lane = summary.lanes[0]
      if (lane !== undefined) {
        lane.state = 'running'
        lane.worktree = workspace
      }
      state.assignments = {
        'assignment-lead-route': {
          assignmentId: 'assignment-lead-route',
          executionId,
          laneId: lane?.id,
          kind: 'activation',
          attemptState: 'exited',
          parentSessionId: 'session-1',
          childId: 'child-lead-route',
          runId: 'run-lead-route',
          root: workspace,
          fingerprint: lane?.fingerprint,
          tag: `lane-tag: ${String(lane?.id)}`,
          generation: (summary as { generation?: number }).generation ?? 1,
          startedAt: 1,
          confirmedAt: 2,
          endedAt: 3,
        },
      }
      state.changeLeads = {
        'add-alpha': {
          assignmentId: 'change-lead:add-alpha',
          change: 'add-alpha',
          repositoryId: workspace,
          rootExecutionId: executionId,
          rootSessionId: 'session-1',
          canonicalWorkspace: workspace,
          branch: 'change/add-alpha',
          generation: 1,
          state: 'parked',
          phase: 'implementing',
          writing: false,
          createdAt: 1,
          updatedAt: 1,
          completedOperations: [],
          obligations: [],
          delivery: { milestone: 'implementing', outstanding: [] },
        },
      }
    })
    const runtime = fakeRuntime()
    host.runtimeRef.current = runtime.runtime
    await service.deliverLeadReturns(workspace)
    expect(host.steered).toHaveLength(0)
    expect(leadSteered).toHaveLength(0)
    await mutateSignedState(workspace, (state) => {
      const leads = state.changeLeads as Record<string, Record<string, unknown>>
      leads['add-alpha'] = {
        ...leads['add-alpha'],
        generation: 2,
        leadSessionId: 'lead-alpha',
        state: 'active',
      }
    })
    await service.deliverLeadReturns(workspace)
    expect(host.steered).toHaveLength(0)
    expect(leadSteered).toHaveLength(1)
    expect((leadSteered[0] as { source?: { kind?: string } }).source?.kind).toBe(
      'workflows-lead-return',
    )
  })

  it('refuses dependent archive gates until parent completion dependencies are satisfied', async () => {
    const workspace = await tempWorkspace()
    await addChange(workspace, 'add-alpha')
    await addChange(workspace, 'add-beta')
    const betaDirectory = join(workspace, 'openspec', 'changes', 'add-beta')
    await mkdir(betaDirectory, { recursive: true })
    await writeFile(
      join(betaDirectory, 'dependencies.json'),
      JSON.stringify([
        {
          id: 'add-beta->add-alpha:completion',
          predecessor: 'add-alpha',
          kind: 'completion',
          prerequisite: 'archive and accepted main spec',
          requiredRevision: 'archive-alpha',
        },
      ]),
      'utf8',
    )
    const host = fakeHost(workspace)
    enableHost(host)
    const service = executionOf(host)
    const intake = await service.recordOwnerEvent({
      eventId: 'archive-dependency',
      sourceKind: 'direct_owner_event',
      rootSessionId: 'session-1',
      originTurn: 1,
      workspaceId: workspace,
      repositoryId: workspace,
      scope: { kind: 'changes', changes: ['add-alpha', 'add-beta'] },
    })
    expect(intake.status).toBe('authorized')
    const signed = await signedState(workspace)
    const dependencies = signed.state.changeDependencies as Record<string, unknown>
    expect(dependencies['add-beta->add-alpha:completion']).toBeDefined()
    const gate = host.provided.get('workflowsArchiveGate') as {
      authorizeAndCheck(
        workspace: string,
        change: string,
      ): Promise<{ readonly ok: boolean; readonly reason?: string }>
    }
    const click = await gate.authorizeAndCheck(workspace, 'add-beta')
    expect(click.ok).toBe(false)
    expect(click.reason).toContain('unmet completion dependency')
    let decision: { readonly kind?: string; readonly reason?: string } | undefined
    for (let attempt = 0; attempt < 200; attempt += 1) {
      decision = (await host.emit(
        'tools/pre-execute',
        {
          agent: host.agent,
          callId: `call-archive-${String(attempt)}`,
          name: 'pwsh',
          arguments: { command: 'openspec archive add-beta' },
        },
        async () => ({ kind: 'continue' }),
      )) as { readonly kind?: string; readonly reason?: string } | undefined
      if (decision?.kind === 'deny' && decision.reason?.includes('unmet completion dependency')) {
        break
      }
      await new Promise((resolve) => setTimeout(resolve, 10))
    }
    expect(decision?.kind).toBe('deny')
    expect(decision?.reason).toContain('unmet completion dependency')
  })
})
