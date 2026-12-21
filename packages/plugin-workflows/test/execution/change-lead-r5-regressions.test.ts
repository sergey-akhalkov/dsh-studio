import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { afterEach, describe, expect, it } from 'vitest'
import type {
  ChangeLeadAssignment,
  ExecutionRegistryState,
} from '../../src/host/execution/contracts.ts'
import { computeIntegrationBatchDigest } from '../../src/host/execution/integration.ts'
import {
  type ContinuousExecutionManager,
  createContinuousExecutionManager,
} from '../../src/host/execution/manager.ts'
import { executionCoordinationPaths } from '../../src/host/execution/registry.ts'
import type { ScopeResolver } from '../../src/host/execution/scope.ts'
import { HostAuth } from '../../src/host/host-auth.ts'

const cleanups: Array<() => Promise<void> | void> = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
})

const runGit = promisify(execFile)
const AUTH = HostAuth.fromKey('a'.repeat(64))
const STATE_DOMAIN = 'workflows/execution-state/v1'
const CONFIG = { enabled: true, maxWriteLanes: 8, assessmentIntervalSeconds: 900 } as const

interface MutableLane {
  id: string
  unitId: string
  state: string
  taskCoverage: string[]
  fingerprint: string
  [key: string]: unknown
}
interface MutableExecution {
  executionId: string
  state: string
  generation: number
  cancellationGeneration: number
  assessmentsDue: unknown[]
  nextAssessmentAt?: number | null
  outcomes: Array<{ id: string; description: string }>
  units: Array<{ id: string; change?: string; tasks: string[]; paths: string[] }>
  lanes: MutableLane[]
  changeLeadMode?: string
  [key: string]: unknown
}
interface MutableState {
  executions: Record<string, MutableExecution>
  authorizations: Record<string, Record<string, unknown>>
  assignments: Record<string, Record<string, unknown>>
  changeLeads?: Record<string, Record<string, unknown>>
  changeDependencies?: Record<string, Record<string, unknown>>
  leadObligations?: Record<string, Record<string, unknown>>
  integrationBatches?: Record<string, Record<string, unknown>>
  [key: string]: unknown
}
interface Envelope {
  version: 1
  state: ExecutionRegistryState
  signature: string
}

async function tempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix))
  cleanups.push(async () => {
    await import('node:fs/promises').then((fs) =>
      fs.rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }),
    )
  })
  return dir
}

async function gitRepo(): Promise<{ readonly repo: string; readonly base: string }> {
  const container = await tempDir('dsh-r5-changelead-')
  const repo = join(container, 'repo')
  await mkdir(repo, { recursive: true })
  await runGit('git', ['init', '-b', 'main'], { cwd: repo })
  await runGit('git', ['config', 'user.email', 'test@example.test'], { cwd: repo })
  await runGit('git', ['config', 'user.name', 'Test'], { cwd: repo })
  await writeFile(join(repo, 'README.md'), 'base\n', 'utf8')
  await runGit('git', ['add', 'README.md'], { cwd: repo })
  await runGit('git', ['commit', '-m', 'base'], { cwd: repo })
  const base = (await runGit('git', ['rev-parse', 'HEAD'], { cwd: repo })).stdout.trim()
  return { repo, base }
}

const resolver: ScopeResolver = {
  activeChanges: () => ['alpha', 'beta', 'gamma'],
  readChange: (_workspace, change) => ({
    tasks: [{ id: `${change}-1`, text: `${change} task` }],
    paths: [`src/${change}/**`],
  }),
}

function managerFor(workspace: string, options: Record<string, unknown> = {}) {
  void workspace
  const { disableReconcile, ...managerOptions } = options
  const manager = createContinuousExecutionManager({
    config: CONFIG,
    resolver,
    auth: async () => AUTH,
    ...managerOptions,
  })
  if (disableReconcile === true) {
    ;(manager as unknown as { requestReconcile: () => Promise<void> }).requestReconcile =
      async () => undefined
  }
  cleanups.push(() => manager.dispose())
  return manager
}

async function authorize(
  manager: ContinuousExecutionManager,
  workspace: string,
  sessionId: string,
  changes: readonly string[],
  completion: 'implement' | 'archive' | 'integrate' = 'integrate',
  goalEpoch = 'goal:one',
  eventId?: string,
  extra: Record<string, unknown> = {},
) {
  return manager.recordOwnerEvent({
    eventId: eventId ?? `event-${sessionId}-${changes.join('-')}-${goalEpoch}`,
    sourceKind: 'direct_owner_event',
    rootSessionId: sessionId,
    goalEpoch,
    originTurn: 1,
    workspaceId: workspace,
    repositoryId: workspace,
    scope: { kind: 'changes', changes: [...changes] },
    completion,
    ...extra,
  } as never)
}

function createRuntime(
  options: { readonly maxDepth?: () => number; readonly interruptKeepsResident?: boolean } = {},
) {
  const maxDepth = options.maxDepth ?? (() => 2)
  let sequence = 0
  let available = true
  const resident = new Map<string, unknown>()
  const materializations = new Set<unknown>()
  const interrupts: string[] = []
  const disposed: string[] = []
  const steered: Array<{
    to: string
    message: { id?: string; content?: Array<{ text?: string }> }
  }> = []
  const removed: Array<{ to: string; id: string }> = []
  const agents = new Map<string, Record<string, unknown>>()
  const registerAgent = (id: string, status = 'idle') => {
    const handle: Record<string, unknown> = {
      id,
      status,
      steer: (message: { id?: string; content?: Array<{ text?: string }> }) => {
        steered.push({ to: id, message })
      },
      inbox: {
        remove: (messageId: string) => {
          removed.push({ to: id, id: messageId })
          return true
        },
      },
    }
    agents.set(id, handle)
    return handle
  }
  const rootAgent = registerAgent('root-1')
  const runtime = {
    manager: { resident, materializations },
    config: {
      maxDepth: { get: () => maxDepth() },
      maxActiveSubagents: { get: () => 16 },
    },
    getProvider: (name: string) =>
      name === 'spawn' ? { name: 'spawn', continuable: true, coldResume: true } : undefined,
    interrupt: (sessionId: string) => {
      interrupts.push(sessionId)
      if (options.interruptKeepsResident !== true) resident.delete(sessionId)
      return true
    },
    async startActivation() {
      sequence += 1
      const childId = `child-${String(sequence)}`
      resident.set(childId, { accepted: true, root: { id: 'root-1' } })
      registerAgent(childId)
      return {
        childId,
        messageId: `msg-${String(sequence)}`,
        result: Promise.resolve({ stopReason: 'completed' }),
        dispose: async () => {
          resident.delete(childId)
          disposed.push(childId)
        },
      }
    },
  }
  return {
    runtime,
    adapter: {
      runtime: () => (available ? runtime : undefined),
      agent: (sessionId: string) =>
        sessionId === 'root-1' ? rootAgent : (agents.get(sessionId) as never),
    },
    resident,
    interrupts,
    disposed,
    steered,
    removed,
    agents,
    registerAgent,
    setAgentStatus(id: string, status: string) {
      const agent = agents.get(id)
      if (agent === undefined) throw new Error(`missing test agent ${id}`)
      agent.status = status
    },
    setAvailable(value: boolean) {
      available = value
    },
    get starts() {
      return sequence
    },
  }
}

async function stateFile(repo: string): Promise<string> {
  return join((await executionCoordinationPaths(repo)).directory, 'workflows-state.json')
}

async function readEnvelope(repo: string): Promise<Envelope> {
  return JSON.parse(await readFile(await stateFile(repo), 'utf8')) as Envelope
}

async function writeEnvelope(repo: string, state: ExecutionRegistryState): Promise<void> {
  await writeFile(
    await stateFile(repo),
    `${JSON.stringify({ version: 1, state, signature: AUTH.sign(STATE_DOMAIN, state) })}\n`,
    'utf8',
  )
}

async function mutateState(
  repo: string,
  mutate: (state: MutableState) => void,
): Promise<MutableState> {
  const envelope = await readEnvelope(repo)
  const state = JSON.parse(JSON.stringify(envelope.state)) as MutableState
  mutate(state)
  await writeEnvelope(repo, state as unknown as ExecutionRegistryState)
  return state
}

function obligationRows(manager: ContinuousExecutionManager, repo: string) {
  return manager
    .snapshotState(repo)
    .then(
      (state) =>
        (state as unknown as { leadObligations?: Record<string, Record<string, unknown>> })
          .leadObligations ?? {},
    )
}

function addConfirmedLaneAssignments(state: MutableState, executionId: string): void {
  const execution = state.executions[executionId]
  if (execution === undefined) throw new Error(`missing execution ${executionId}`)
  execution.state = 'running'
  execution.assessmentsDue = []
  execution.nextAssessmentAt = null
  for (const [index, lane] of execution.lanes.entries()) {
    lane.state = 'completed'
    state.assignments[`confirmed-${String(index)}-${lane.id}`] = {
      assignmentId: `confirmed-${String(index)}-${lane.id}`,
      executionId,
      laneId: lane.id,
      kind: 'activation',
      attemptState: 'confirmed',
      parentSessionId: 'root-1',
      childId: `worker-${String(index)}`,
      fingerprint: lane.fingerprint,
      tag: `lane-tag: ${lane.id}`,
      generation: execution.generation,
      startedAt: 1,
      confirmedAt: 2,
    }
  }
}

function passedBatch(input: {
  readonly batchId: string
  readonly change: string
  readonly lead: ChangeLeadAssignment
  readonly head: string
  readonly base: string
  readonly obligations: readonly string[]
  readonly verificationInputs: Readonly<Record<string, string>>
}) {
  const candidate = {
    change: input.change,
    workspace: input.lead.canonicalWorkspace,
    branch: input.lead.branch,
    head: input.head,
    obligations: input.obligations,
    verificationInputs: input.verificationInputs,
  }
  const targetBaseHead = input.base
  const frozenRevision = `frozen-${input.batchId}`
  return {
    batchId: input.batchId,
    targetBaseRef: 'main',
    targetBaseHead,
    candidates: [candidate],
    frozenRevision,
    status: 'passed' as const,
    gateRequests: 1,
    createdAt: 1,
    updatedAt: 1,
    verification: {
      exitCode: 0,
      verifiedRevision: frozenRevision,
      verifiedBaseHead: targetBaseHead,
      verifiedHeads: { [input.change]: input.head },
      coveredInputDigest: computeIntegrationBatchDigest({
        baseHead: targetBaseHead,
        candidates: [candidate],
      }),
      checkedAt: 1,
    },
  }
}

const beginRequest = (repo: string) => ({
  sessionId: 'root-1',
  workspace: repo,
  repositoryId: repo,
})
const beginInput = (changes: readonly string[]) => ({
  scope: { kind: 'changes' as const, changes: [...changes] },
  completion: 'integrate' as const,
})
const completionRequest = (repo: string) => ({
  workspace: repo,
  sessionId: 'root-1',
  turn: 1,
  checkpointId: 'checkpoint-1-abcdefgh',
  callId: 'call-1',
  outcome: 'done' as const,
  arguments: { outcome: 'done', next: 'finish' },
  legacyAutomation: false,
})

describe('Change Lead r5 P0 regressions', () => {
  it('interrupts the physical lead session and retracts its delivered message on stop', async () => {
    const { repo } = await gitRepo()
    const rt = createRuntime()
    const manager = managerFor(repo, { runtime: rt.adapter, disableReconcile: true })
    const intake = await authorize(manager, repo, 'root-1', ['alpha'])
    expect(intake.status).toBe('authorized')
    if (intake.status !== 'authorized') return
    const assigned = await manager.assignChangeLead(repo, {
      rootSessionId: 'root-1',
      rootExecutionId: intake.executionId,
      change: 'alpha',
      leadSessionId: 'lead-2',
    })
    expect(assigned.ok).toBe(true)
    rt.registerAgent('lead-2')
    await mutateState(repo, (state) => {
      const execution = state.executions[intake.executionId]
      if (execution === undefined) throw new Error('missing execution')
      execution.state = 'running'
      const lane = execution.lanes.find((entry) => entry.unitId === 'alpha') ?? execution.lanes[0]
      if (lane === undefined) throw new Error('missing lane')
      state.assignments['assignment-a'] = {
        assignmentId: 'assignment-a',
        executionId: intake.executionId,
        laneId: lane.id,
        kind: 'activation',
        attemptState: 'exited',
        parentSessionId: 'root-1',
        childId: 'worker-a',
        runId: 'run-a',
        fingerprint: lane.fingerprint,
        tag: `lane-tag: ${lane.id}`,
        generation: execution.generation,
        startedAt: 1,
        confirmedAt: 2,
        endedAt: 3,
        root: repo,
      }
    })
    await manager.deliverLeadReturns(repo)
    expect(rt.steered).toHaveLength(1)
    const delivered = rt.steered[0]
    expect(delivered?.to).toBe('lead-2')
    expect(delivered?.message.id).toBeDefined()
    const stopped = await manager.stop(
      { sessionId: 'root-1', workspace: repo, repositoryId: repo },
      { executionId: intake.executionId },
    )
    expect(stopped.ok).toBe(true)
    expect(rt.removed).toContainEqual({ to: 'lead-2', id: delivered?.message.id })
    expect(rt.interrupts).toContain('lead-2')
    expect(rt.interrupts).not.toContain('root-1')
    const assignment = await manager.getChangeLead(repo, 'alpha')
    expect(assignment?.state).toBe('suspended')
    expect(assignment?.leadSessionId).toBeUndefined()
  })

  it('restores undelivered worker completion to the new lead after stop and reauthorization', async () => {
    const { repo } = await gitRepo()
    const rt = createRuntime()
    const manager = managerFor(repo, { runtime: rt.adapter, disableReconcile: true })
    const intake = await authorize(manager, repo, 'root-1', ['alpha'], 'integrate', 'goal:one')
    expect(intake.status).toBe('authorized')
    if (intake.status !== 'authorized') return
    const begun = await manager.begin(beginRequest(repo), beginInput(['alpha']))
    expect(begun.ok, JSON.stringify(begun)).toBe(true)
    const initialLead = await manager.getChangeLead(repo, 'alpha')
    expect(initialLead?.leadSessionId).toMatch(/^child-/)
    if (initialLead?.leadSessionId === undefined) return
    rt.setAgentStatus(initialLead.leadSessionId, 'running')
    await mutateState(repo, (state) => {
      const execution = state.executions[intake.executionId]
      if (execution === undefined) throw new Error('missing execution')
      execution.state = 'running'
      const lane = execution.lanes.find((entry) => entry.unitId === 'alpha') ?? execution.lanes[0]
      if (lane === undefined) throw new Error('missing lane')
      state.assignments['assignment-w1'] = {
        assignmentId: 'assignment-w1',
        executionId: intake.executionId,
        laneId: lane.id,
        kind: 'activation',
        attemptState: 'exited',
        parentSessionId: initialLead.leadSessionId,
        childId: 'worker-w1',
        runId: 'run-w1',
        fingerprint: lane.fingerprint,
        tag: `lane-tag: ${lane.id}`,
        generation: execution.generation,
        startedAt: 1,
        confirmedAt: 2,
        endedAt: 3,
        root: repo,
      }
      const lead = state.changeLeads?.alpha
      if (lead === undefined) throw new Error('missing lead')
      lead.completedOperations = ['review:preserved']
    })
    await manager.deliverLeadReturns(repo)
    const pending = await obligationRows(manager, repo)
    const entries = Object.entries(pending)
    expect(entries).toHaveLength(1)
    const [obligationId, obligationBefore] = entries[0] ?? []
    if (obligationId === undefined || obligationBefore === undefined) return
    expect(obligationBefore).toMatchObject({
      state: 'pending',
      executionId: intake.executionId,
      assignmentId: 'assignment-w1',
      change: 'alpha',
    })
    const stopped = await manager.stop(
      { sessionId: 'root-1', workspace: repo, repositoryId: repo },
      { executionId: intake.executionId },
    )
    expect(stopped.ok).toBe(true)
    expect((await obligationRows(manager, repo))[obligationId]?.state).toBe('blocked')
    const reauth = await authorize(manager, repo, 'root-1', ['alpha'], 'integrate', 'goal:two')
    expect(reauth.status).toBe('authorized')
    if (reauth.status !== 'authorized') return
    expect(reauth.executionId).not.toBe(intake.executionId)
    const resumed = await manager.begin(beginRequest(repo), beginInput(['alpha']))
    expect(resumed.ok, JSON.stringify(resumed)).toBe(true)
    const snapshot = await manager.snapshotState(repo)
    const leadAfter = snapshot.changeLeads?.alpha
    expect(leadAfter).toMatchObject({
      state: 'active',
      rootExecutionId: reauth.executionId,
      leadSessionId: 'child-2',
    })
    expect(leadAfter?.completedOperations).toContain('review:preserved')
    const obligationAfter = (await obligationRows(manager, repo))[obligationId]
    expect(obligationAfter).toMatchObject({
      obligationId: (obligationBefore as { obligationId?: string }).obligationId,
      executionId: reauth.executionId,
      state: 'pending',
      assignmentId: 'assignment-w1',
      change: 'alpha',
    })
    await manager.deliverLeadReturns(repo)
    const delivered = rt.steered.find(
      (entry) =>
        entry.to === 'child-2' &&
        entry.message.content?.some((block) => block.text?.includes('completed worker')) === true,
    )
    expect(delivered).toBeDefined()
    const obligationFinal = (await obligationRows(manager, repo))[obligationId]
    expect(obligationFinal).toMatchObject({
      state: 'delivered',
      executionId: reauth.executionId,
      rootSessionId: 'child-2',
    })
    expect(obligationFinal?.messageId).toBe(delivered?.message.id)
  })

  it('never launches a Change Lead when the owner forbids child delegation', async () => {
    const { repo } = await gitRepo()
    const rt = createRuntime()
    const manager = managerFor(repo, { runtime: rt.adapter, disableReconcile: true })
    const intake = await authorize(
      manager,
      repo,
      'root-1',
      ['alpha'],
      'integrate',
      'goal:forbidden',
      undefined,
      { childDelegation: 'forbidden' },
    )
    expect(intake.status).toBe('authorized')
    if (intake.status !== 'authorized') return
    const begun = await manager.begin(beginRequest(repo), beginInput(['alpha']))
    expect(rt.starts).toBe(0)
    expect(await manager.listChangeLeads(repo)).toEqual([])
    expect(begun.ok, JSON.stringify(begun)).toBe(true)
    if (begun.ok) {
      expect(begun.changeLeadCapability).toMatchObject({ managed: false, fallback: 'manual' })
    }
  })

  it('refuses binding one physical lead session to a second change', async () => {
    const { repo } = await gitRepo()
    const manager = managerFor(repo)
    const intake = await authorize(manager, repo, 'root-1', ['alpha', 'beta', 'gamma'])
    expect(intake.status).toBe('authorized')
    if (intake.status !== 'authorized') return
    const alpha = await manager.assignChangeLead(repo, {
      rootSessionId: 'root-1',
      rootExecutionId: intake.executionId,
      change: 'alpha',
      leadSessionId: 'lead-2',
    })
    expect(alpha.ok).toBe(true)
    const beta = await manager.assignChangeLead(repo, {
      rootSessionId: 'root-1',
      rootExecutionId: intake.executionId,
      change: 'beta',
    })
    expect(beta.ok).toBe(true)
    const bindBeta = await manager.assignChangeLead(repo, {
      rootSessionId: 'root-1',
      rootExecutionId: intake.executionId,
      change: 'beta',
      leadSessionId: 'lead-2',
    })
    expect(bindBeta).toMatchObject({ ok: false, code: 'ASSIGNMENT_CONFLICT' })
    const createGamma = await manager.assignChangeLead(repo, {
      rootSessionId: 'root-1',
      rootExecutionId: intake.executionId,
      change: 'gamma',
      leadSessionId: 'lead-2',
    })
    expect(createGamma).toMatchObject({ ok: false, code: 'ASSIGNMENT_CONFLICT' })
    const leads = await manager.listChangeLeads(repo)
    expect(leads.find((entry) => entry.change === 'alpha')?.leadSessionId).toBe('lead-2')
    expect(leads.find((entry) => entry.change === 'beta')?.leadSessionId).toBeUndefined()
    expect(leads.some((entry) => entry.change === 'gamma')).toBe(false)
  })

  it('does not activate a Change Lead after a stop completes between assignment read and launch', async () => {
    const { repo } = await gitRepo()
    const rt = createRuntime()
    const manager = managerFor(repo, { runtime: rt.adapter, disableReconcile: true })
    const intake = await authorize(manager, repo, 'root-1', ['alpha'], 'integrate', 'goal:one')
    expect(intake.status).toBe('authorized')
    if (intake.status !== 'authorized') return
    let releaseGate: () => void = () => {}
    const gate = new Promise<void>((resolvePromise) => {
      releaseGate = resolvePromise
    })
    let reachedGate: () => void = () => {}
    const reached = new Promise<void>((resolvePromise) => {
      reachedGate = resolvePromise
    })
    const originalGet = manager.getChangeLead.bind(manager)
    let paused = false
    manager.getChangeLead = async (workspace, change) => {
      const result = await originalGet(workspace, change)
      if (!paused) {
        paused = true
        reachedGate()
        await gate
      }
      return result
    }
    const beginPromise = manager.begin(beginRequest(repo), beginInput(['alpha']))
    await reached
    const pendingLead = await originalGet(repo, 'alpha')
    expect(pendingLead?.state).toBe('active')
    expect(pendingLead?.leadSessionId).toBeUndefined()
    const stopped = await manager.stop(
      { sessionId: 'root-1', workspace: repo, repositoryId: repo },
      { executionId: intake.executionId },
    )
    expect(stopped.ok).toBe(true)
    releaseGate()
    const begun = await beginPromise
    expect(begun.ok).toBe(false)
    expect(rt.starts).toBe(0)
    expect(rt.resident.size).toBe(0)
    expect((await manager.getChangeLead(repo, 'alpha'))?.state).toBe('suspended')
    manager.getChangeLead = originalGet
  })
  it('blocks resume while the prior lead is live and bumps generation after confirmed release', async () => {
    const { repo } = await gitRepo()
    const rt = createRuntime({ interruptKeepsResident: true })
    const manager = managerFor(repo, { runtime: rt.adapter, disableReconcile: true })
    const intake = await authorize(manager, repo, 'root-1', ['alpha'], 'integrate', 'goal:one')
    expect(intake.status).toBe('authorized')
    if (intake.status !== 'authorized') return
    const begun = await manager.begin(beginRequest(repo), beginInput(['alpha']))
    expect(begun.ok, JSON.stringify(begun)).toBe(true)
    const firstLead = await manager.getChangeLead(repo, 'alpha')
    expect(firstLead?.generation).toBe(1)
    if (firstLead?.leadSessionId === undefined) return
    rt.resident.delete(firstLead.leadSessionId)
    const replaced = await manager.replaceChangeLead(repo, {
      change: 'alpha',
      expectedGeneration: 1,
      leadSessionId: 'lead-2',
      confirmedInactiveSessions: [firstLead.leadSessionId],
      now: 2_000,
    })
    expect(replaced.ok, JSON.stringify(replaced)).toBe(true)
    if (!replaced.ok) return
    expect(replaced.assignment.generation).toBe(2)
    rt.resident.set('lead-2', { accepted: true, root: { id: 'root-1' } })
    const stopped = await manager.stop(
      { sessionId: 'root-1', workspace: repo, repositoryId: repo },
      { executionId: intake.executionId },
    )
    expect(stopped.ok).toBe(true)
    expect(rt.interrupts).toContain('lead-2')
    const reauth = await authorize(manager, repo, 'root-1', ['alpha'], 'integrate', 'goal:two')
    expect(reauth.status).toBe('authorized')
    if (reauth.status !== 'authorized') return
    const startsBefore = rt.starts
    const blocked = await manager.begin(beginRequest(repo), beginInput(['alpha']))
    expect(blocked.ok).toBe(false)
    expect(rt.starts).toBe(startsBefore)
    expect((await manager.getChangeLead(repo, 'alpha'))?.state).toBe('suspended')
    rt.resident.delete('lead-2')
    const resumed = await manager.begin(beginRequest(repo), beginInput(['alpha']))
    expect(resumed.ok, JSON.stringify(resumed)).toBe(true)
    const finalLead = await manager.getChangeLead(repo, 'alpha')
    expect(finalLead).toMatchObject({
      state: 'active',
      rootExecutionId: reauth.executionId,
      generation: 3,
    })
    expect(finalLead?.leadSessionId).toMatch(/^child-/)
    expect(rt.starts).toBe(startsBefore + 1)
  })

  it('freezes embedded portfolio mode at admission across runtime capability changes', async () => {
    const { repo } = await gitRepo()
    const depth = { value: 2 }
    const rt = createRuntime({ maxDepth: () => depth.value })
    const manager = managerFor(repo, { runtime: rt.adapter, disableReconcile: true })
    const intake = await authorize(manager, repo, 'root-1', ['alpha'], 'implement', 'goal:frozen')
    expect(intake.status).toBe('authorized')
    if (intake.status !== 'authorized') return
    const begun = await manager.begin(beginRequest(repo), {
      scope: { kind: 'changes', changes: ['alpha'] },
      completion: 'implement',
    })
    expect(begun.ok, JSON.stringify(begun)).toBe(true)
    expect(begun.ok && begun.changeLeadCapability?.managed).toBe(true)
    const expanded = await authorize(
      manager,
      repo,
      'root-1',
      ['beta'],
      'implement',
      'goal:frozen',
      'expand-beta',
    )
    expect(expanded.status).toBe('authorized')
    const alphaLead = await manager.getChangeLead(repo, 'alpha')
    if (alphaLead?.leadSessionId === undefined) return
    const delivered = await manager.updateChangeLeadDelivery(alphaLead.canonicalWorkspace, {
      change: 'alpha',
      generation: alphaLead.generation,
      leadSessionId: alphaLead.leadSessionId,
      implementationRevision: 'a'.repeat(40),
      verificationRevision: 'b'.repeat(40),
      obligations: [],
      outstanding: [],
    })
    expect(delivered.ok, JSON.stringify(delivered)).toBe(true)
    await mutateState(repo, (state) => {
      const execution = state.executions[intake.executionId]
      if (execution === undefined) throw new Error('missing execution')
      expect(execution.changeLeadMode).toBe('managed')
      expect(execution.units.map((unit) => unit.change)).toEqual(['alpha', 'beta'])
      addConfirmedLaneAssignments(state, intake.executionId)
    })
    const managedRefusal = await manager.completionRefusal(completionRequest(repo))
    expect(managedRefusal).toContain('beta')
    depth.value = 1
    const shallowRefusal = await manager.completionRefusal(completionRequest(repo))
    expect(shallowRefusal).toContain('beta')
    depth.value = 2
    rt.setAvailable(false)
    const lostRuntimeRefusal = await manager.completionRefusal(completionRequest(repo))
    expect(lostRuntimeRefusal).toContain('beta')

    const manual = await gitRepo()
    const manualDepth = { value: 1 }
    const manualRt = createRuntime({ maxDepth: () => manualDepth.value })
    const manualManager = managerFor(manual.repo, {
      runtime: manualRt.adapter,
      disableReconcile: true,
    })
    const manualIntake = await authorize(
      manualManager,
      manual.repo,
      'root-1',
      ['alpha', 'beta'],
      'implement',
      'goal:manual',
    )
    expect(manualIntake.status).toBe('authorized')
    if (manualIntake.status !== 'authorized') return
    const manualBegin = await manualManager.begin(beginRequest(manual.repo), {
      scope: { kind: 'changes', changes: ['alpha', 'beta'] },
      completion: 'implement',
    })
    expect(manualBegin.ok, JSON.stringify(manualBegin)).toBe(true)
    expect(manualBegin.ok && manualBegin.changeLeadCapability?.managed).toBe(false)
    await mutateState(manual.repo, (state) => {
      addConfirmedLaneAssignments(state, manualIntake.executionId)
    })
    manualDepth.value = 2
    const manualStatus = await manualManager.status(
      { sessionId: 'root-1', workspace: manual.repo, repositoryId: manual.repo },
      { executionId: manualIntake.executionId },
    )
    expect(manualStatus.ok).toBe(true)
    if (manualStatus.ok) expect(manualStatus.changeLeadCapability?.managed).toBe(true)
    const manualAgain = await manualManager.begin(beginRequest(manual.repo), {
      scope: { kind: 'changes', changes: ['alpha', 'beta'] },
      completion: 'implement',
    })
    expect(manualAgain.ok, JSON.stringify(manualAgain)).toBe(true)
    if (manualAgain.ok) expect(manualAgain.changeLeadCapability?.managed).toBe(false)
    expect(await manualManager.listChangeLeads(manual.repo)).toEqual([])
    expect(manualRt.starts).toBe(0)
    expect(await manualManager.completionRefusal(completionRequest(manual.repo))).toBeUndefined()
  })

  it('reconciles a changed required dependency declaration against the confirmed applied revision', async () => {
    const { repo, base } = await gitRepo()
    const facts: Record<string, readonly Record<string, unknown>[]> = {
      beta: [
        {
          id: 'contract-dep',
          change: 'beta',
          predecessor: 'alpha',
          kind: 'contract',
          prerequisite: 'contract input',
          requiredRevision: 'c1',
        },
      ],
      gamma: [],
    }
    const dependencyResolver: ScopeResolver = {
      activeChanges: () => ['alpha', 'beta', 'gamma'],
      readChange: (_workspace, change) => ({
        tasks: [{ id: `${change}-1`, text: `${change} task` }],
        paths: [`src/${change}/**`],
        ...(facts[change] === undefined ? {} : { dependencies: facts[change] as never }),
      }),
    }
    const manager = managerFor(repo, { resolver: dependencyResolver })
    const intake = await authorize(
      manager,
      repo,
      'root-deps',
      ['alpha', 'beta'],
      'integrate',
      'goal:deps',
      'deps-c1',
    )
    expect(intake.status).toBe('authorized')
    if (intake.status !== 'authorized') return
    const alpha = await manager.assignChangeLead(repo, {
      rootSessionId: 'root-deps',
      rootExecutionId: intake.executionId,
      change: 'alpha',
      leadSessionId: 'lead-alpha',
      baseRevision: base,
    })
    const beta = await manager.assignChangeLead(repo, {
      rootSessionId: 'root-deps',
      rootExecutionId: intake.executionId,
      change: 'beta',
      leadSessionId: 'lead-beta',
      baseRevision: base,
    })
    expect(alpha.ok).toBe(true)
    expect(beta.ok).toBe(true)
    if (!alpha.ok || !beta.ok) return
    let state = await manager.snapshotState(repo)
    expect(state.changeDependencies?.['contract-dep']).toMatchObject({
      change: 'beta',
      requiredRevision: 'c1',
    })
    expect(state.changeDependencies?.['contract-dep']?.appliedRevision).toBeUndefined()
    const alphaMoved = await manager.updateChangeLeadDelivery(alpha.assignment.canonicalWorkspace, {
      change: 'alpha',
      generation: 1,
      leadSessionId: 'lead-alpha',
      contractRevision: 'c2',
    })
    expect(alphaMoved.ok, JSON.stringify(alphaMoved)).toBe(true)
    const betaAfterMove = await manager.getChangeLead(repo, 'beta')
    expect(betaAfterMove?.obligations).toEqual(
      expect.arrayContaining(['reconcile:alpha@c2', 'reverify:alpha@c2']),
    )
    const betaLead = await manager.getChangeLead(repo, 'beta')
    if (betaLead === undefined) return
    const c2Batch = passedBatch({
      batchId: 'batch-contract-c2',
      change: 'beta',
      lead: betaLead,
      head: 'beta-impl',
      base,
      obligations: ['reconcile:alpha@c2', 'reverify:alpha@c2'],
      verificationInputs: { 'alpha:contract': 'c2' },
    })
    await mutateState(repo, (mutable) => {
      mutable.integrationBatches = {
        ...(mutable.integrationBatches ?? {}),
        [c2Batch.batchId]: c2Batch as unknown as Record<string, unknown>,
      }
    })
    const confirmed = await manager.updateChangeLeadDelivery(betaLead.canonicalWorkspace, {
      change: 'beta',
      generation: betaLead.generation,
      leadSessionId: 'lead-beta',
      milestone: 'prepared_for_verification',
      implementationRevision: 'beta-impl',
      verificationBatchId: 'batch-contract-c2',
      obligations: [],
      outstanding: [],
      completedOperations: ['reconcile:alpha@c2', 'reverify:alpha@c2'],
    })
    expect(confirmed.ok, JSON.stringify(confirmed)).toBe(true)
    state = await manager.snapshotState(repo)
    expect(state.changeDependencies?.['contract-dep']).toMatchObject({
      change: 'beta',
      requiredRevision: 'c2',
      appliedRevision: 'c2',
    })
    const expanded = await authorize(
      manager,
      repo,
      'root-deps',
      ['alpha', 'beta', 'gamma'],
      'integrate',
      'goal:deps',
      'deps-expand',
    )
    expect(expanded.status).toBe('authorized')
    if (expanded.status !== 'authorized') return
    expect(expanded.scopeRevision).toBe(2)
    state = await manager.snapshotState(repo)
    expect(state.changeDependencies?.['contract-dep']).toMatchObject({
      change: 'beta',
      requiredRevision: 'c2',
      appliedRevision: 'c2',
    })
    facts.beta = [
      {
        id: 'contract-dep',
        change: 'beta',
        predecessor: 'alpha',
        kind: 'contract',
        prerequisite: 'contract input',
        requiredRevision: 'c3',
      },
    ]
    const revised = await authorize(
      manager,
      repo,
      'root-deps',
      ['alpha', 'beta', 'gamma'],
      'integrate',
      'goal:deps',
      'deps-c3',
    )
    expect(revised.status).toBe('authorized')
    if (revised.status !== 'authorized') return
    expect(revised.scopeRevision).toBe(3)
    state = await manager.snapshotState(repo)
    expect(state.changeDependencies?.['contract-dep']).toMatchObject({
      change: 'beta',
      requiredRevision: 'c3',
      appliedRevision: 'c2',
    })
  })

  it('updates confirmed dependency revisions under the actual consumer key when ids collide', async () => {
    const { repo, base } = await gitRepo()
    const facts: Record<string, readonly Record<string, unknown>[]> = {
      beta: [
        {
          id: 'shared',
          change: 'beta',
          predecessor: 'alpha',
          kind: 'implementation',
          prerequisite: 'implementation input',
          requiredRevision: 'impl-v1',
        },
      ],
      gamma: [
        {
          id: 'shared',
          change: 'gamma',
          predecessor: 'alpha',
          kind: 'implementation',
          prerequisite: 'implementation input',
          requiredRevision: 'impl-v1',
        },
      ],
    }
    const dependencyResolver: ScopeResolver = {
      activeChanges: () => ['alpha', 'beta', 'gamma'],
      readChange: (_workspace, change) => ({
        tasks: [{ id: `${change}-1`, text: `${change} task` }],
        paths: [`src/${change}/**`],
        ...(facts[change] === undefined ? {} : { dependencies: facts[change] as never }),
      }),
    }
    const manager = managerFor(repo, { resolver: dependencyResolver })
    const intake = await authorize(
      manager,
      repo,
      'root-shared',
      ['alpha', 'beta', 'gamma'],
      'integrate',
      'goal:shared',
      'shared-init',
    )
    expect(intake.status).toBe('authorized')
    if (intake.status !== 'authorized') return
    for (const [change, leadSessionId] of [
      ['alpha', 'lead-alpha'],
      ['beta', 'lead-beta'],
      ['gamma', 'lead-gamma'],
    ] as const) {
      const assigned = await manager.assignChangeLead(repo, {
        rootSessionId: 'root-shared',
        rootExecutionId: intake.executionId,
        change,
        leadSessionId,
        baseRevision: base,
      })
      expect(assigned.ok, JSON.stringify(assigned)).toBe(true)
    }
    let state = await manager.snapshotState(repo)
    expect(Object.keys(state.changeDependencies ?? {}).sort()).toEqual(['gamma:shared', 'shared'])
    expect(state.changeDependencies?.shared).toMatchObject({
      id: 'shared',
      change: 'beta',
      predecessor: 'alpha',
      kind: 'implementation',
      requiredRevision: 'impl-v1',
    })
    expect(state.changeDependencies?.['gamma:shared']).toMatchObject({
      id: 'shared',
      change: 'gamma',
      predecessor: 'alpha',
      kind: 'implementation',
      requiredRevision: 'impl-v1',
    })
    const alphaLead = await manager.getChangeLead(repo, 'alpha')
    if (alphaLead === undefined) return
    const alphaMoved = await manager.updateChangeLeadDelivery(alphaLead.canonicalWorkspace, {
      change: 'alpha',
      generation: alphaLead.generation,
      leadSessionId: alphaLead.leadSessionId,
      implementationRevision: 'impl-v2',
    })
    expect(alphaMoved.ok, JSON.stringify(alphaMoved)).toBe(true)
    const gammaLead = await manager.getChangeLead(repo, 'gamma')
    expect(gammaLead?.obligations).toEqual(
      expect.arrayContaining(['reconcile:alpha@impl-v2', 'reverify:alpha@impl-v2']),
    )
    if (gammaLead === undefined) return
    const gammaBatch = passedBatch({
      batchId: 'batch-gamma-confirm',
      change: 'gamma',
      lead: gammaLead,
      head: 'gamma-head',
      base,
      obligations: ['reconcile:alpha@impl-v2', 'reverify:alpha@impl-v2'],
      verificationInputs: { 'alpha:implementation': 'impl-v2' },
    })
    await mutateState(repo, (mutable) => {
      mutable.integrationBatches = {
        ...(mutable.integrationBatches ?? {}),
        [gammaBatch.batchId]: gammaBatch as unknown as Record<string, unknown>,
      }
    })
    const confirmed = await manager.updateChangeLeadDelivery(gammaLead.canonicalWorkspace, {
      change: 'gamma',
      generation: gammaLead.generation,
      leadSessionId: 'lead-gamma',
      milestone: 'prepared_for_verification',
      implementationRevision: 'gamma-head',
      verificationBatchId: 'batch-gamma-confirm',
      obligations: [],
      outstanding: [],
      completedOperations: ['reconcile:alpha@impl-v2', 'reverify:alpha@impl-v2'],
    })
    expect(confirmed.ok, JSON.stringify(confirmed)).toBe(true)
    state = await manager.snapshotState(repo)
    expect(state.changeDependencies?.shared).toMatchObject({
      id: 'shared',
      change: 'beta',
      predecessor: 'alpha',
      kind: 'implementation',
      requiredRevision: 'impl-v1',
    })
    expect(state.changeDependencies?.shared?.appliedRevision).toBeUndefined()
    expect(state.changeDependencies?.['gamma:shared']).toMatchObject({
      id: 'shared',
      change: 'gamma',
      predecessor: 'alpha',
      kind: 'implementation',
      requiredRevision: 'impl-v2',
      appliedRevision: 'impl-v2',
    })
  })

  it('cancels a Change Lead activation that resolves after the execution was stopped', async () => {
    const { repo } = await gitRepo()
    const rt = createRuntime()
    const manager = managerFor(repo, { runtime: rt.adapter, disableReconcile: true })
    const intake = await authorize(manager, repo, 'root-1', ['alpha'], 'integrate', 'goal:one')
    expect(intake.status).toBe('authorized')
    if (intake.status !== 'authorized') return
    const originalStart = rt.runtime.startActivation.bind(rt.runtime)
    let stoppedDuringActivation = false
    rt.runtime.startActivation = async () => {
      const activation = await originalStart()
      if (!stoppedDuringActivation) {
        stoppedDuringActivation = true
        const stopped = await manager.stop(
          { sessionId: 'root-1', workspace: repo, repositoryId: repo },
          { executionId: intake.executionId },
        )
        expect(stopped.ok).toBe(true)
      }
      return activation
    }
    const begun = await manager.begin(beginRequest(repo), beginInput(['alpha']))
    expect(begun.ok).toBe(false)
    expect(stoppedDuringActivation).toBe(true)
    expect(rt.resident.size).toBe(0)
    expect(rt.disposed).toContain('child-1')
    expect(rt.interrupts).toContain('child-1')
    expect((await manager.getChangeLead(repo, 'alpha'))?.state).toBe('suspended')
  })
})
