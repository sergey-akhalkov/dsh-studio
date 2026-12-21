import type { Agent } from '@deepseek-ai/dsh-agent'
import type { SubagentRuntime } from '@deepseek-ai/dsh-subagent'
import { describe, expect, it } from 'vitest'
import type {
  AuthorizationRecord,
  CapacityWait,
  ExecutionLane,
  ExecutionRegistryState,
  ExecutionSummary,
} from '../../src/host/execution/contracts.ts'
import {
  type AssignmentBinding,
  type AssignmentSubmission,
  type AssignmentSubmissionAck,
  AssignmentValidationError,
  activeAttemptForLane,
  applyRuntimeObservation,
  assignmentTagFor,
  bindingMatchesLane,
  checkpointIdFor,
  createStandaloneBinding,
  resolveGoalContinuityStartTarget,
  resolveManagedStart,
  resolveWorkflowsStartTarget,
} from '../../src/host/execution/dispatch.ts'
import {
  capacityWaitKey,
  computeSchedulingCapacity,
  createSystemSchedulerClock,
  ExecutionScheduler,
  executionLaneKey,
  ManualSchedulerClock,
  RECONCILIATION_INTERVAL_MS,
  type ReusableWorker,
  type RuntimeOccupant,
  runtimeSlotsForRole,
  type SchedulerEnvironment,
  verifyCapacityWait,
} from '../../src/host/execution/scheduler.ts'
import {
  capturedAssignmentStart,
  observeSubagentRuntime,
  residentSubagent,
  subagentRuntimeObservable,
  submitAssignment,
} from '../../src/host/subagent-adapter.ts'

const ROOT = 'root-1'
const REPO = 'repo-1'
const WS = 'ws-1'
const BASE = 1_000

function sanitize(id: string): string {
  return id.replace(/[^a-z0-9-]/gu, '-')
}

function lane(
  id: string,
  executionId: string,
  overrides: Partial<ExecutionLane> = {},
): ExecutionLane {
  const mode = overrides.mode ?? 'write'
  const worktree = overrides.worktree ?? (mode === 'write' ? `/work/wt-${sanitize(id)}` : undefined)
  const paths = overrides.paths ?? [`src/${sanitize(id)}/file.ts`]
  return {
    id,
    executionId,
    unitId: 'unit-1',
    kind: id.includes('#') ? 'plan' : 'adhoc',
    state: 'ready',
    owner: `owner-${id}`,
    taskCoverage: [],
    paths,
    mode,
    dependencies: [],
    fingerprint: `fp-${id}`,
    ...(worktree === undefined ? {} : { worktree }),
    ...overrides,
  }
}

function authorizationFor(
  execution: Pick<
    ExecutionSummary,
    | 'authorizationId'
    | 'executionId'
    | 'scopeRevision'
    | 'rootSessionId'
    | 'workspaceId'
    | 'repositoryId'
    | 'generation'
  >,
  overrides: Partial<AuthorizationRecord> = {},
): AuthorizationRecord {
  return {
    authorizationId: execution.authorizationId,
    sourceKind: 'direct_owner_event',
    sourceEventId: `event-${execution.executionId}`,
    rootSessionId: execution.rootSessionId,
    originTurn: 1,
    repositoryId: execution.repositoryId,
    workspaceId: execution.workspaceId,
    scopeRevision: execution.scopeRevision,
    scopeKind: 'changes',
    outcomeDigest: 'outcome-digest',
    outcomes: [],
    units: [],
    allowedPaths: {},
    completion: 'implement',
    parallel: true,
    generation: execution.generation,
    ...overrides,
  }
}

function execution(
  executionId: string,
  lanes: readonly ExecutionLane[],
  overrides: Partial<ExecutionSummary> = {},
): ExecutionSummary {
  return {
    executionId,
    authorizationId: `auth-${executionId}`,
    rootSessionId: ROOT,
    workspaceId: WS,
    repositoryId: REPO,
    scopeRevision: 1,
    state: 'running',
    completion: 'implement',
    parallel: true,
    writingLimit: 8,
    maxWriteLanes: 8,
    assessmentIntervalSeconds: 900,
    outcomes: [],
    units: [],
    lanes,
    assessmentsDue: [],
    bottleneckIds: [],
    generation: 1,
    cancellationGeneration: 0,
    ...overrides,
  }
}

function stateWith(
  executions: readonly ExecutionSummary[],
  options: {
    readonly auth?: Readonly<Record<string, Partial<AuthorizationRecord>>>
    readonly stopped?: ExecutionRegistryState['stopped']
  } = {},
): ExecutionRegistryState {
  const state: {
    version: 1
    generation: number
    executions: Record<string, ExecutionSummary>
    authorizations: Record<string, AuthorizationRecord>
    lanes: Record<string, ExecutionLane>
    assignments: Record<string, never>
    triggers: Record<string, never>
    assessments: Record<string, never>
    bottlenecks: Record<string, never>
    waits: Record<string, CapacityWait>
    stopped: ExecutionRegistryState['stopped']
  } = {
    version: 1,
    generation: 1,
    executions: {},
    authorizations: {},
    lanes: {},
    assignments: {},
    triggers: {},
    assessments: {},
    bottlenecks: {},
    waits: {},
    stopped: options.stopped ?? {},
  }
  for (const summary of executions) {
    state.executions[summary.executionId] = summary
    state.authorizations[summary.authorizationId] = authorizationFor(
      summary,
      options.auth?.[summary.executionId],
    )
    for (const entry of summary.lanes) {
      state.lanes[executionLaneKey(summary.executionId, entry.id)] = entry
    }
  }
  return state as unknown as ExecutionRegistryState
}

function tree(
  occupants: readonly RuntimeOccupant[] = [],
  limit = 8,
  treeId = ROOT,
): SchedulerEnvironment['runtime'] {
  return [{ treeId, limit, occupants }]
}

interface HarnessOptions {
  readonly clock?: ManualSchedulerClock
  readonly env?: SchedulerEnvironment
  readonly bindings?: readonly AssignmentBinding[]
  readonly submit?: (
    submission: AssignmentSubmission,
  ) => AssignmentSubmissionAck | Promise<AssignmentSubmissionAck>
}

function harness(state: ExecutionRegistryState, options: HarnessOptions = {}) {
  const clock = options.clock ?? new ManualSchedulerClock(BASE)
  const submitted: AssignmentSubmission[] = []
  let environment: SchedulerEnvironment = options.env ?? { runtime: tree() }
  let submissionImpl:
    | ((
        submission: AssignmentSubmission,
      ) => AssignmentSubmissionAck | Promise<AssignmentSubmissionAck>)
    | undefined = options.submit
  let beforeObserve: (() => Promise<void> | void) | undefined
  let observeCalls = 0
  const scheduler = new ExecutionScheduler({
    clock,
    state,
    ...(options.bindings === undefined ? {} : { bindings: options.bindings }),
    observe: async () => {
      observeCalls += 1
      if (beforeObserve !== undefined) await beforeObserve()
      return environment
    },
    submit: (submission) => {
      submitted.push(submission)
      const result =
        submissionImpl === undefined ? defaultAck(submission) : submissionImpl(submission)
      return result
    },
  })
  return {
    scheduler,
    clock,
    submitted,
    setEnv(next: SchedulerEnvironment): void {
      environment = next
    },
    setSubmit(
      next: (
        submission: AssignmentSubmission,
      ) => AssignmentSubmissionAck | Promise<AssignmentSubmissionAck>,
    ): void {
      submissionImpl = next
    },
    setBeforeObserve(next: (() => Promise<void> | void) | undefined): void {
      beforeObserve = next
    },
    observeCalls: (): number => observeCalls,
  }
}

function defaultAck(submission: AssignmentSubmission): AssignmentSubmissionAck {
  const childId = submission.childId ?? `child-${submission.attempt.assignmentId}`
  return {
    assignmentId: submission.attempt.assignmentId,
    kind: submission.kind,
    childId,
    accepted: true,
    messageId: `msg-${submission.attempt.assignmentId}`,
    deliveryId: `msg-${submission.attempt.assignmentId}`,
    ...(submission.runId === undefined ? {} : { runId: submission.runId }),
  }
}

async function settle(): Promise<void> {
  for (let index = 0; index < 5; index += 1) await Promise.resolve()
}

async function until(predicate: () => boolean): Promise<void> {
  for (let index = 0; index < 100; index += 1) {
    if (predicate()) return
    await Promise.resolve()
  }
  throw new Error('condition was not reached')
}

function deferred<T>() {
  let resolve: (value: T) => void = () => undefined
  let reject: (error: unknown) => void = () => undefined
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

function admissionOf(submission: AssignmentSubmission): string {
  return `${submission.executionId}/${submission.laneId}`
}

describe('scheduler immediate admission and reconciliation', () => {
  it('starts six compatible lanes in one pass before awaiting any acknowledgment', async () => {
    const lanes = ['demo#1', 'demo#2', 'demo#3', 'demo#4', 'demo#5', 'demo#6'].map((id) =>
      lane(id, 'ex-1', { paths: [`packages/plugin-${sanitize(id)}/src.ts`] }),
    )
    const state = stateWith([execution('ex-1', lanes, { maxWriteLanes: 12 })])
    const pending: Array<{
      readonly submission: AssignmentSubmission
      readonly resolve: (ack: AssignmentSubmissionAck) => void
    }> = []
    const h = harness(state, {
      env: { runtime: tree([], 8) },
      submit: (submission) =>
        new Promise<AssignmentSubmissionAck>((resolve) => {
          pending.push({ submission, resolve })
        }),
    })
    const pass = await h.scheduler.reconcile()
    expect(h.submitted).toHaveLength(6)
    expect(pass?.admissions).toHaveLength(6)
    expect(pending).toHaveLength(6)
    expect(new Set(h.submitted.map((submission) => submission.attempt.assignmentId)).size).toBe(6)
    expect(h.submitted.map((submission) => submission.laneId).sort()).toEqual(
      lanes.map((entry) => entry.id).sort(),
    )
    for (const submission of h.submitted) {
      expect(submission.kind).toBe('activation')
      expect(submission.tag).toBe(`lane-tag: ${submission.laneId}`)
      expect(submission.binding.tag).toBe(submission.tag)
      expect(submission.metadata.tag).toBe(submission.tag)
      expect(submission.metadata.assignmentId).toBe(submission.attempt.assignmentId)
      expect(submission.metadata.root).toBe(submission.root)
      expect(submission.binding.root).toBe(submission.root)
      expect(
        h.scheduler.snapshot().assignments[submission.attempt.assignmentId]?.attemptState,
      ).toBe('submitted')
      const current = h.scheduler
        .snapshot()
        .executions['ex-1']?.lanes.find((entry) => entry.id === submission.laneId)
      expect(current?.state).toBe('reserved')
      const binding = h.scheduler.bindingForAssignment(submission.attempt.assignmentId)
      expect(binding?.attemptState).toBe('submitted')
    }
    expect(h.scheduler.snapshot().waits).toEqual({})
    // No wave barrier: every submission was initiated while all acknowledgments were still pending.
    expect(pass?.admissions.every((attempt) => attempt.attemptState === 'intent')).toBe(true)
    // A repeated pass cannot create duplicate attempts while the first ones remain active.
    await h.scheduler.reconcile()
    expect(h.submitted).toHaveLength(6)
    for (const item of pending) item.resolve(defaultAck(item.submission))
    await settle()
    for (const submission of h.submitted) {
      expect(
        h.scheduler.snapshot().assignments[submission.attempt.assignmentId]?.attemptState,
      ).toBe('accepted')
    }
  })

  it('shares capacity fairly between active executions and enforces stricter job limits', async () => {
    const first = execution('ex-a', [lane('a1', 'ex-a'), lane('a2', 'ex-a')], {
      maxWriteLanes: 4,
    })
    const second = execution('ex-b', [lane('b1', 'ex-b'), lane('b2', 'ex-b')], {
      maxWriteLanes: 4,
    })
    const fair = harness(stateWith([first, second]), {
      env: { runtime: tree([], 12), repositoryWritingLimit: 2 },
    })
    await fair.scheduler.reconcile()
    expect(fair.submitted.map(admissionOf)).toEqual(['ex-a/a1', 'ex-b/b1'])
    expect(Object.keys(fair.scheduler.snapshot().waits)).toHaveLength(2)

    const cappedState = stateWith([
      execution('ex-1', [
        lane('c1', 'ex-1'),
        lane('c2', 'ex-1'),
        lane('c3', 'ex-1'),
        lane('c4', 'ex-1'),
      ]),
    ])
    const cappedEnv: SchedulerEnvironment = {
      runtime: tree([], 12),
      jobLimits: { byExecution: { 'ex-1': 2 } },
    }
    const capped = harness(cappedState, { env: cappedEnv })
    await capped.scheduler.reconcile()
    expect(capped.submitted).toHaveLength(2)
    const waits = Object.values(capped.scheduler.snapshot().waits)
    expect(waits).toHaveLength(2)
    for (const wait of waits) {
      expect(wait.requiredResource).toBe('resource')
      expect(wait.effectiveLimit).toBe(2)
      expect(verifyCapacityWait(wait, capped.scheduler.snapshot(), cappedEnv)).toEqual({ ok: true })
      expect(
        verifyCapacityWait({ ...wait, effectiveLimit: 3 }, capped.scheduler.snapshot(), cappedEnv)
          .ok,
      ).toBe(false)
      expect(
        verifyCapacityWait(
          { ...wait, occupyingReservationIds: ['forged-reservation'] },
          capped.scheduler.snapshot(),
          cappedEnv,
        ).ok,
      ).toBe(false)
    }
  })

  it('keeps a shared resource serial even without a configured job limit', async () => {
    const state = stateWith([
      execution('ex-1', [
        lane('r1', 'ex-1', { paths: ['resource:shared', 'src/r1/a.ts'] }),
        lane('r2', 'ex-1', { paths: ['resource:shared', 'src/r2/a.ts'] }),
      ]),
    ])
    const env: SchedulerEnvironment = { runtime: tree([], 12) }
    const h = harness(state, { env })
    await h.scheduler.reconcile()
    expect(h.submitted.map((entry) => entry.laneId)).toEqual(['r1'])
    const wait = Object.values(h.scheduler.snapshot().waits)[0]
    expect(wait).toMatchObject({
      laneId: 'r2',
      requiredResource: 'resource',
      effectiveLimit: 1,
      occupyingReservationIds: [h.submitted[0]?.attempt.assignmentId],
    })
    expect(verifyCapacityWait(wait as CapacityWait, h.scheduler.snapshot(), env)).toEqual({
      ok: true,
    })
  })

  it('reconciles every five seconds on a controlled clock and disarms after disposal', async () => {
    const clock = new ManualSchedulerClock(0)
    const h = harness(stateWith([execution('ex-1', [lane('a', 'ex-1')])]), {
      clock,
      env: { runtime: tree([], 12) },
    })
    expect(createSystemSchedulerClock().now()).toBeGreaterThan(0)
    h.scheduler.start()
    await h.scheduler.flush()
    expect(h.submitted).toHaveLength(1)
    expect(h.observeCalls()).toBe(1)
    clock.advance(RECONCILIATION_INTERVAL_MS - 1)
    await h.scheduler.flush()
    expect(h.observeCalls()).toBe(1)
    clock.advance(1)
    await h.scheduler.flush()
    expect(h.observeCalls()).toBe(2)
    clock.advance(RECONCILIATION_INTERVAL_MS)
    await h.scheduler.flush()
    expect(h.observeCalls()).toBe(3)
    h.scheduler.dispose()
    clock.advance(RECONCILIATION_INTERVAL_MS * 5)
    await h.scheduler.flush()
    expect(h.observeCalls()).toBe(3)
    expect(h.submitted).toHaveLength(1)
  })

  it('ignores duplicate event ids, coalesces concurrent events and recovers a lost exit event', async () => {
    const lanes = Array.from({ length: 7 }, (_, index) => lane(`l${index + 1}`, 'ex-1'))
    const clock = new ManualSchedulerClock(BASE)
    const h = harness(stateWith([execution('ex-1', lanes)]), {
      clock,
      env: { runtime: tree([], 8) },
    })
    await h.scheduler.notify({ id: 'intake', kind: 'scope_change' })
    expect(h.submitted).toHaveLength(6)
    const waiting = h.scheduler.snapshot().waits[capacityWaitKey('ex-1', 'l7')]
    expect(waiting).toMatchObject({
      laneId: 'l7',
      requiredResource: 'runtime_child',
      effectiveLimit: 8,
      ownerSessionId: ROOT,
      scopeRevision: 1,
      fingerprint: 'fp-l7',
    })
    expect(
      verifyCapacityWait(waiting as CapacityWait, h.scheduler.snapshot(), { runtime: tree([], 8) }),
    ).toEqual({
      ok: true,
    })
    const before = h.observeCalls()
    await h.scheduler.notify({ id: 'intake', kind: 'scope_change' })
    expect(h.observeCalls()).toBe(before)
    // A concurrent second event arriving while the first pass awaits observation is not lost.
    const gate = deferred<void>()
    h.setBeforeObserve(async () => {
      h.setBeforeObserve(undefined)
      await gate.promise
    })
    const first = h.scheduler.notify({ id: 'concurrent-1', kind: 'worker_event' })
    const second = h.scheduler.notify({ id: 'concurrent-2', kind: 'resource_change' })
    gate.resolve()
    await Promise.all([first, second])
    await h.scheduler.flush()
    expect(h.observeCalls()).toBe(before + 2)
    // Recover a missed exit through the runtime observation rather than a model call.
    const firstSubmission = h.submitted[0] as AssignmentSubmission
    const childId = `child-${firstSubmission.attempt.assignmentId}`
    const workerLane = h.scheduler
      .snapshot()
      .executions['ex-1']?.lanes.find((entry) => entry.id === firstSubmission.laneId)
    const confirmed = await h.scheduler.observe([
      {
        childId,
        runId: 'run-1',
        parentSessionId: ROOT,
        cwd: workerLane?.worktree,
        accepted: true,
      },
    ])
    expect(confirmed?.observations[0]?.action).toBe('confirmed')
    expect(
      h.scheduler.snapshot().assignments[firstSubmission.attempt.assignmentId]?.attemptState,
    ).toBe('confirmed')
    const exited = await h.scheduler.observe([
      {
        childId,
        runId: 'run-1',
        parentSessionId: ROOT,
        cwd: workerLane?.worktree,
        exited: true,
      },
    ])
    expect(exited?.observations[0]?.action).toBe('exited')
    expect(h.submitted).toHaveLength(7)
    expect(h.submitted[6]?.laneId).toBe('l7')
    expect(exited?.invalidatedWaits.some((entry) => entry.laneId === 'l7')).toBe(true)
    expect(h.scheduler.snapshot().waits).toEqual({})
    expect(
      verifyCapacityWait(waiting as CapacityWait, h.scheduler.snapshot(), { runtime: tree([], 8) })
        .ok,
    ).toBe(false)
    // An exited attempt is stale assignment evidence.
    expect(
      h.scheduler.resolveStartTarget(
        { description: `lane-tag: ${firstSubmission.tag}` },
        { rootSessionId: ROOT, turn: 1 },
      ),
    ).toBeUndefined()
  })
})

describe('repository and runtime capacity accounting', () => {
  it('admits six writers at the stock eight-child limit and reserves assessment and review headroom', async () => {
    const lanes = Array.from({ length: 8 }, (_, index) => lane(`w${index + 1}`, 'ex-1'))
    const env: SchedulerEnvironment = { runtime: tree([], 8) }
    const h = harness(stateWith([execution('ex-1', lanes)]), { env })
    await h.scheduler.reconcile()
    expect(h.submitted).toHaveLength(6)
    const state = h.scheduler.snapshot()
    const capacity = computeSchedulingCapacity(state, env)
    expect(capacity.trees[ROOT]).toMatchObject({
      limit: 8,
      occupied: 6,
      assessmentReserved: 1,
      reviewReserved: 1,
      newSlots: 0,
    })
    const fullTree = capacity.trees[ROOT] as NonNullable<(typeof capacity.trees)[string]>
    expect(runtimeSlotsForRole(fullTree, 'assessment')).toBe(1)
    expect(runtimeSlotsForRole(fullTree, 'planning')).toBe(1)
    expect(runtimeSlotsForRole(fullTree, 'other')).toBe(0)
    expect(runtimeSlotsForRole(fullTree, 'writing')).toBe(0)
    const waits = Object.values(state.waits)
    expect(waits).toHaveLength(2)
    for (const wait of waits) {
      expect(wait).toMatchObject({
        requiredResource: 'runtime_child',
        effectiveLimit: 8,
        mode: 'write',
      })
      expect(verifyCapacityWait(wait, state, env)).toEqual({ ok: true })
    }
    expect(state.waits[capacityWaitKey('ex-1', 'w7')]?.occupyingReservationIds).toEqual(
      [
        ...h.submitted.map((entry) => entry.attempt.assignmentId),
        'reserve:assessment:root-1',
        'reserve:review:root-1',
      ].sort(),
    )
  })

  it('counts foreign children and review bursts, credits role occupants and releases cleanup-held slots', async () => {
    const reviewOccupants = (count: number, prefix: string): RuntimeOccupant[] =>
      Array.from({ length: count }, (_, index) => ({
        occupantId: `${prefix}-${index + 1}`,
        treeId: ROOT,
        role: 'review' as const,
        kind: 'local' as const,
        phase: 'resident' as const,
      }))
    const lanes = Array.from({ length: 5 }, (_, index) => lane(`b${index + 1}`, 'ex-1'))
    const foreignOccupant: RuntimeOccupant = {
      occupantId: 'foreign-1',
      treeId: ROOT,
      role: 'other',
      kind: 'local',
      phase: 'resident',
    }
    const burstEnv: SchedulerEnvironment = {
      runtime: tree([...reviewOccupants(4, 'review'), foreignOccupant], 8),
    }
    const burst = harness(stateWith([execution('ex-1', lanes)]), { env: burstEnv })
    await burst.scheduler.reconcile()
    // Limit 8, five occupants (four credit the review reservation), one assessment reserved.
    expect(burst.submitted).toHaveLength(2)
    const burstCapacity = computeSchedulingCapacity(burst.scheduler.snapshot(), burstEnv)
    expect(burstCapacity.trees[ROOT]).toMatchObject({
      occupied: 7,
      assessmentReserved: 1,
      reviewReserved: 0,
      newSlots: 0,
    })
    // A review-only burst still leaves room for a writer and keeps the assessment slot.
    const reviewOnly: SchedulerEnvironment = { runtime: tree(reviewOccupants(6, 'burst'), 8) }
    const pressure = harness(
      stateWith([execution('ex-2', [lane('p1', 'ex-2'), lane('p2', 'ex-2')])]),
      {
        env: reviewOnly,
      },
    )
    await pressure.scheduler.reconcile()
    expect(pressure.submitted).toHaveLength(1)
    expect(Object.values(pressure.scheduler.snapshot().waits)[0]?.requiredResource).toBe(
      'runtime_child',
    )
    // A cleanup-held child still consumes its slot until cleanup finishes.
    const cleanup: RuntimeOccupant = {
      occupantId: 'cleanup-1',
      treeId: ROOT,
      role: 'other',
      kind: 'local',
      phase: 'cleanup',
    }
    const cleanupState = stateWith([
      execution('ex-3', [
        lane('q1', 'ex-3'),
        lane('q2', 'ex-3'),
        lane('q3', 'ex-3'),
        lane('q4', 'ex-3'),
        lane('q5', 'ex-3'),
        lane('q6', 'ex-3'),
        lane('q7', 'ex-3'),
      ]),
    ])
    const heldEnv: SchedulerEnvironment = { runtime: tree([cleanup], 8) }
    const held = harness(cleanupState, { env: heldEnv })
    await held.scheduler.reconcile()
    expect(held.submitted).toHaveLength(5)
    expect(Object.values(held.scheduler.snapshot().waits)).toHaveLength(2)
    held.setEnv({ runtime: tree([], 8) })
    await held.scheduler.notify({ id: 'cleanup-done', kind: 'resource_change' })
    expect(held.submitted).toHaveLength(6)
    expect(Object.values(held.scheduler.snapshot().waits)).toHaveLength(1)
  })

  it('fills the repository ceiling across two trees and refills exactly one waiting lane on release', async () => {
    const first = execution(
      'ex-a',
      Array.from({ length: 5 }, (_, index) => lane(`a${index + 1}`, 'ex-a')),
      { rootSessionId: 'root-a' },
    )
    const second = execution(
      'ex-b',
      Array.from({ length: 5 }, (_, index) => lane(`b${index + 1}`, 'ex-b')),
      { rootSessionId: 'root-b' },
    )
    const state = stateWith([first, second])
    const env: SchedulerEnvironment = {
      runtime: [
        { treeId: 'root-a', limit: 12, occupants: [] },
        { treeId: 'root-b', limit: 12, occupants: [] },
      ],
    }
    const h = harness(state, { env })
    await h.scheduler.reconcile()
    expect(h.submitted).toHaveLength(8)
    expect(h.submitted.filter((entry) => entry.executionId === 'ex-a')).toHaveLength(4)
    expect(h.submitted.filter((entry) => entry.executionId === 'ex-b')).toHaveLength(4)
    expect(Object.values(h.scheduler.snapshot().waits)).toHaveLength(2)
    for (const wait of Object.values(h.scheduler.snapshot().waits)) {
      expect(wait).toMatchObject({ requiredResource: 'writing', effectiveLimit: 8 })
      expect(verifyCapacityWait(wait, h.scheduler.snapshot(), env)).toEqual({ ok: true })
    }
    const exiting = h.submitted[0] as AssignmentSubmission
    const exitingLane = h.scheduler
      .snapshot()
      .executions[exiting.executionId]?.lanes.find((entry) => entry.id === exiting.laneId)
    const childId = `child-${exiting.attempt.assignmentId}`
    await until(
      () =>
        h.scheduler.snapshot().assignments[exiting.attempt.assignmentId]?.attemptState ===
        'accepted',
    )
    await h.scheduler.observe([
      {
        childId,
        runId: 'run-a1',
        parentSessionId: 'root-a',
        cwd: exitingLane?.worktree,
        accepted: true,
      },
    ])
    await h.scheduler.flush()
    const releasePass = await h.scheduler.observe([
      {
        childId,
        runId: 'run-a1',
        parentSessionId: 'root-a',
        cwd: exitingLane?.worktree,
        exited: true,
      },
    ])
    expect(h.submitted).toHaveLength(9)
    expect(releasePass?.admissions).toHaveLength(1)
    expect(releasePass?.invalidatedWaits).toHaveLength(2)
    expect(Object.values(h.scheduler.snapshot().waits)).toHaveLength(1)
  })

  it('never displaces live children when the runtime limit shrinks and invalidates stale waits immediately', async () => {
    const lanes = Array.from({ length: 7 }, (_, index) => lane(`s${index + 1}`, 'ex-1'))
    const state = stateWith([execution('ex-1', lanes)])
    const env: SchedulerEnvironment = { runtime: tree([], 8) }
    const h = harness(state, { env })
    await h.scheduler.reconcile()
    expect(h.submitted).toHaveLength(6)
    const originalWait = Object.values(h.scheduler.snapshot().waits)[0] as CapacityWait
    const shrunk: SchedulerEnvironment = { runtime: tree([], 4) }
    h.setEnv(shrunk)
    const pass = await h.scheduler.reconcile()
    expect(pass?.invalidatedWaits).toHaveLength(1)
    expect(pass?.invalidatedWaits[0]?.effectiveLimit).toBe(8)
    const updatedWait = Object.values(h.scheduler.snapshot().waits)[0] as CapacityWait
    expect(updatedWait.effectiveLimit).toBe(4)
    expect(updatedWait.firstWaitingAt).toBe(originalWait.firstWaitingAt)
    expect(verifyCapacityWait(updatedWait, h.scheduler.snapshot(), shrunk)).toEqual({ ok: true })
    expect(verifyCapacityWait(updatedWait, h.scheduler.snapshot(), env)).toEqual({
      ok: false,
      reason: 'occupants_or_limit_changed',
    })
    const live = Object.values(h.scheduler.snapshot().assignments).filter(
      (attempt) => attempt.attemptState === 'accepted',
    )
    expect(live).toHaveLength(6)
    expect(h.submitted).toHaveLength(6)
  })

  it('reuses a compatible resident worker without a new runtime slot and cold-resumes another', async () => {
    const residentWorker: ReusableWorker = {
      childId: 'child-existing',
      runId: 'run-existing',
      treeId: ROOT,
      parentSessionId: ROOT,
      cwd: '/work/wt-warm',
      continuable: true,
      resident: true,
      available: true,
      executionId: 'ex-1',
    }
    const warmLane = lane('warm', 'ex-1')
    const state = stateWith([execution('ex-1', [warmLane])])
    const env: SchedulerEnvironment = {
      runtime: tree(
        [
          {
            occupantId: 'foreign-1',
            treeId: ROOT,
            role: 'other',
            kind: 'local',
            phase: 'resident',
          },
          {
            occupantId: 'review-1',
            treeId: ROOT,
            role: 'review',
            kind: 'local',
            phase: 'resident',
          },
          {
            occupantId: 'assessment-1',
            treeId: ROOT,
            role: 'assessment',
            kind: 'local',
            phase: 'resident',
          },
          {
            occupantId: 'child-existing-occupant',
            treeId: ROOT,
            role: 'other',
            kind: 'local',
            phase: 'resident',
            childId: 'child-existing',
            runId: 'run-existing',
          },
          {
            occupantId: 'foreign-2',
            treeId: ROOT,
            role: 'other',
            kind: 'external',
            phase: 'resident',
          },
          {
            occupantId: 'stopping-1',
            treeId: ROOT,
            role: 'other',
            kind: 'local',
            phase: 'stopping',
          },
          {
            occupantId: 'materializing-1',
            treeId: ROOT,
            role: 'other',
            kind: 'unknown',
            phase: 'materializing',
          },
          {
            occupantId: 'foreign-3',
            treeId: ROOT,
            role: 'other',
            kind: 'external',
            phase: 'resident',
          },
        ],
        8,
      ),
      workers: [residentWorker],
    }
    const h = harness(state, { env })
    await h.scheduler.reconcile()
    expect(h.submitted).toHaveLength(1)
    const submission = h.submitted[0] as AssignmentSubmission
    expect(submission.kind).toBe('continuation')
    expect(submission.childId).toBe('child-existing')
    expect(submission.runId).toBe('run-existing')
    expect(submission.metadata.existingChildId).toBe('child-existing')
    expect(submission.attempt.childId).toBe('child-existing')
    expect(submission.attempt.runId).toBe('run-existing')
    const capacity = computeSchedulingCapacity(h.scheduler.snapshot(), env)
    // Eight occupants including the reused child's existing slot; the continuation adds no slot.
    expect(capacity.trees[ROOT]?.occupied).toBe(8)

    const coldState = stateWith([execution('ex-cold', [lane('cold', 'ex-cold')])])
    const coldEnv: SchedulerEnvironment = {
      runtime: tree([], 8),
      workers: [
        { ...residentWorker, resident: false, executionId: 'ex-cold', cwd: '/work/wt-cold' },
      ],
    }
    const cold = harness(coldState, { env: coldEnv })
    await cold.scheduler.reconcile()
    const coldSubmission = cold.submitted[0] as AssignmentSubmission
    expect(coldSubmission.kind).toBe('cold_resume')
    expect(coldSubmission.childId).toBe('child-existing')
    expect(coldSubmission.runId).toBeUndefined()
    expect(coldSubmission.metadata.existingRunId).toBe('run-existing')
  })

  it('records a transient activation failure, backs off for the reconciliation interval and then retries', async () => {
    const state = stateWith([execution('ex-1', [lane('t1', 'ex-1')])])
    const clock = new ManualSchedulerClock(BASE)
    const h = harness(state, { clock, env: { runtime: tree([], 12) } })
    let calls = 0
    h.setSubmit((submission) => {
      calls += 1
      if (calls === 1) {
        throw Object.assign(new Error('activation limit reached'), {
          code: 'ACTIVATION_LIMIT_REACHED',
          retryable: true,
        })
      }
      return defaultAck(submission)
    })
    const first = await h.scheduler.reconcile()
    expect(h.submitted).toHaveLength(1)
    expect(first?.failures[0]).toMatchObject({
      assignmentId: h.submitted[0]?.attempt.assignmentId,
      code: 'ACTIVATION_LIMIT_REACHED',
      retryable: true,
      uncertain: false,
    })
    expect(
      h.scheduler.snapshot().assignments[h.submitted[0]?.attempt.assignmentId ?? '']?.attemptState,
    ).toBe('failed')
    expect(
      h.scheduler.snapshot().executions['ex-1']?.lanes.find((entry) => entry.id === 't1')?.state,
    ).toBe('ready')
    await h.scheduler.notify({ id: 'immediate', kind: 'resource_change' })
    expect(h.submitted).toHaveLength(1)
    clock.advance(RECONCILIATION_INTERVAL_MS)
    await h.scheduler.reconcile()
    expect(h.submitted).toHaveLength(2)
    expect(h.submitted[1]?.attempt.assignmentId).not.toBe(h.submitted[0]?.attempt.assignmentId)
    expect(
      h.scheduler.snapshot().assignments[h.submitted[1]?.attempt.assignmentId ?? '']?.attemptState,
    ).toBe('accepted')
  })

  it('withholds admissions after stop and reports a stale wait as invalid', async () => {
    const lanes = [lane('u1', 'ex-1'), lane('u2', 'ex-1')]
    const state = stateWith([execution('ex-1', lanes)])
    const env: SchedulerEnvironment = { runtime: tree([], 8), repositoryWritingLimit: 1 }
    const h = harness(state, { env })
    await h.scheduler.reconcile()
    expect(h.submitted).toHaveLength(1)
    const wait = Object.values(h.scheduler.snapshot().waits)[0] as CapacityWait
    expect(verifyCapacityWait(wait, h.scheduler.snapshot(), env)).toEqual({ ok: true })
    // A fingerprint change invalidates the wait bound to the old lane snapshot.
    const changed = stateWith(
      [execution('ex-1', [lane('u1', 'ex-1'), lane('u2', 'ex-1', { fingerprint: 'fp-u2-new' })])],
      { stopped: { 'ex-1': { generation: 1, at: 1 } } },
    )
    expect(verifyCapacityWait(wait, changed, env).ok).toBe(false)
    const stopped = harness(changed, { env })
    await stopped.scheduler.reconcile()
    expect(stopped.submitted).toHaveLength(0)
    expect(stopped.scheduler.snapshot().waits).toEqual({})
    const unreadable = new ExecutionScheduler({
      state: stateWith([execution('ex-1', [lane('u1', 'ex-1')])]),
      observe: () => {
        throw new Error('runtime occupancy is unreadable')
      },
      submit: (submission) => defaultAck(submission),
    })
    const rejected = await unreadable.reconcile()
    expect(rejected?.admissions).toHaveLength(0)
    expect(rejected?.failures[0]).toMatchObject({
      code: 'OBSERVATION_UNAVAILABLE',
      retryable: true,
    })
  })
})

describe('assignment bindings and runtime identity evidence', () => {
  function rootAgent(): Agent {
    const agent = { id: ROOT, session: { id: ROOT } }
    return agent as unknown as Agent
  }

  function fakeRuntime(
    options: {
      readonly rootOf?: (agent: Agent) => Agent
      readonly childId?: string
      readonly messageId?: string
    } = {},
  ) {
    const calls = {
      start: [] as Record<string, unknown>[],
      send: [] as Array<{ sender: unknown; target: string; content: unknown; signal: unknown }>,
      dispose: 0,
    }
    const fake = {
      getProvider: (name: string) =>
        name === 'spawn' ? { name: 'spawn', capabilities: { agentOptions: true } } : undefined,
      rootOf: options.rootOf ?? ((agent: Agent) => agent),
      startActivation: async (spec: Record<string, unknown>) => {
        calls.start.push(spec)
        const childId = options.childId ?? 'child-new'
        return {
          childId,
          name: childId,
          messageId: options.messageId ?? 'message-new',
          result: Promise.resolve({ stopReason: 'completed', output: [] }),
          dispose: async () => {
            calls.dispose += 1
          },
        }
      },
      sendMessage: async (
        sender: unknown,
        target: string,
        content: unknown,
        sendOptions: { signal: unknown },
      ) => {
        calls.send.push({ sender, target, content, signal: sendOptions.signal })
        return options.messageId ?? 'message-continued'
      },
    }
    const runtime = fake as unknown as SubagentRuntime
    return { runtime, calls }
  }

  async function confirmedWorkspace(
    laneId: string,
    options: {
      readonly originTurn?: number
      readonly child?: ExecutionLane['child']
      readonly kind?: ExecutionLane['kind']
    } = {},
  ): Promise<{
    readonly state: ExecutionRegistryState
    readonly bindings: readonly AssignmentBinding[]
    readonly binding: AssignmentBinding
    readonly attemptId: string
    readonly summary: ExecutionSummary
  }> {
    const originTurn = options.originTurn ?? 1
    const entry = lane(laneId, 'ex-1', {
      ...(options.child === undefined ? {} : { child: options.child }),
      ...(options.kind === undefined ? {} : { kind: options.kind }),
      ...(options.child === undefined ? {} : { paths: options.child.paths }),
    })
    const state = stateWith([execution('ex-1', [entry], { maxWriteLanes: 12 })], {
      auth: { 'ex-1': { originTurn } },
    })
    const run = harness(state, { env: { runtime: tree([], 12) } })
    await run.scheduler.reconcile()
    const submission = run.submitted[0] as AssignmentSubmission
    await until(
      () =>
        run.scheduler.snapshot().assignments[submission.attempt.assignmentId]?.attemptState ===
        'accepted',
    )
    await run.scheduler.observe([
      {
        childId: `child-${submission.attempt.assignmentId}`,
        runId: 'run-1',
        parentSessionId: ROOT,
        cwd: entry.worktree,
        accepted: true,
      },
    ])
    const bindings = run.scheduler.bindingsSnapshot()
    const binding = bindings[0] as AssignmentBinding
    return {
      state: run.scheduler.snapshot(),
      bindings,
      binding,
      attemptId: submission.attempt.assignmentId,
      summary: run.scheduler.snapshot().executions['ex-1'] as ExecutionSummary,
    }
  }

  it('builds exact single tags for plan, ad-hoc and execution-child bindings and refuses bad bindings', () => {
    expect(assignmentTagFor({ laneId: 'demo#2', checkpointId: 'checkpoint-1-aaaaaaaa' })).toEqual({
      tag: 'lane-tag: demo#2',
      tagKind: 'plan',
    })
    expect(assignmentTagFor({ laneId: 'lane-a', checkpointId: 'checkpoint-1-aaaaaaaa' })).toEqual({
      tag: 'checkpoint-lane: checkpoint-1-aaaaaaaa/lane-a',
      tagKind: 'checkpoint',
    })
    const child = {
      childId: 'demo-1-a',
      parentPlanKey: 'demo#1',
      parentHeadingFingerprint: 'head-1',
      partitionRevision: 1,
      taskIds: ['1.1'],
      deliverableSubsets: ['a'],
      paths: ['src/a.ts'],
      mode: 'write' as const,
      fingerprint: 'child-fp-a',
    }
    expect(
      assignmentTagFor({
        laneId: 'demo-1-a',
        parentPlanKey: 'demo#1',
        checkpointId: 'checkpoint-1-aaaaaaaa',
      }),
    ).toEqual({ tag: 'lane-tag: demo#1', tagKind: 'plan' })
    const binding = createStandaloneBinding({
      executionId: 'ex-1',
      assignmentId: 'assignment-1',
      scopeRevision: 1,
      rootSessionId: ROOT,
      originTurn: 3,
      laneId: 'demo-1-a',
      child,
      owner: 'owner-a',
      scope: ['src/a.ts'],
      mode: 'write',
      fingerprint: 'fp-a',
      root: '/work/wt-a',
      generation: 1,
    })
    expect(binding.checkpointId).toBe(checkpointIdFor(ROOT, 3))
    expect(binding.tag).toBe('lane-tag: demo#1')
    expect(binding.parentPlanKey).toBe('demo#1')
    expect(() =>
      createStandaloneBinding({
        executionId: 'ex-1',
        assignmentId: 'assignment-2',
        scopeRevision: 1,
        rootSessionId: ROOT,
        originTurn: 3,
        laneId: 'demo-1-a',
        child,
        owner: 'owner-a',
        scope: ['src/other.ts'],
        mode: 'write',
        fingerprint: 'fp-a',
        root: '/work/wt-a',
        generation: 1,
      }),
    ).toThrow(AssignmentValidationError)
    expect(() =>
      createStandaloneBinding({
        executionId: 'ex-1',
        assignmentId: 'assignment-3',
        scopeRevision: 1,
        rootSessionId: ROOT,
        originTurn: 3,
        laneId: 'Bad Lane',
        owner: 'owner-a',
        scope: ['src/a.ts'],
        mode: 'write',
        fingerprint: 'fp-a',
        root: '/work/wt-a',
        generation: 1,
      }),
    ).toThrow(AssignmentValidationError)
  })

  it('records intent, metadata and binding before submission and confirms only matching runtime evidence', async () => {
    const state = stateWith([execution('ex-1', [lane('v1', 'ex-1')])])
    const fake = fakeRuntime({ childId: 'child-visible' })
    const parent = rootAgent()
    let lastSubmission: AssignmentSubmission | undefined
    let capturedDuringStart: ReturnType<typeof capturedAssignmentStart>
    ;(
      fake.runtime as unknown as {
        startActivation: (spec: Record<string, unknown>) => Promise<unknown>
      }
    ).startActivation = async (spec: Record<string, unknown>) => {
      fake.calls.start.push(spec)
      capturedDuringStart = capturedAssignmentStart(
        fake.runtime,
        lastSubmission?.attempt.assignmentId ?? '',
      )
      return {
        childId: 'child-visible',
        name: 'child-visible',
        messageId: 'message-visible',
        result: Promise.resolve({ stopReason: 'completed', output: [] }),
        dispose: async () => {
          fake.calls.dispose += 1
        },
      }
    }
    const h = harness(state, {
      env: { runtime: tree([], 12) },
      submit: (submission) => {
        lastSubmission = submission
        return submitAssignment({
          runtime: fake.runtime,
          parent,
          root: parent,
          submission,
          provider: 'spawn',
        })
      },
    })
    await h.scheduler.reconcile()
    const submission = h.submitted[0] as AssignmentSubmission
    expect(submission.attempt.attemptState).toBe('intent')
    expect(submission.metadata.tag).toBe(submission.tag)
    expect(submission.binding.attemptState).toBe('intent')
    await until(
      () =>
        h.scheduler.snapshot().assignments[submission.attempt.assignmentId]?.attemptState ===
        'accepted',
    )
    expect(capturedDuringStart).toMatchObject({
      assignmentId: submission.attempt.assignmentId,
      tag: submission.tag,
      root: submission.root,
      fingerprint: submission.fingerprint,
      parentAgentId: ROOT,
      kind: 'activation',
      status: 'submitting',
    })
    expect(fake.calls.start).toHaveLength(1)
    expect(fake.calls.send).toHaveLength(0)
    const spec = fake.calls.start[0] as Record<string, unknown>
    expect(spec.label).toBe(submission.tag)
    expect(spec.cwd).toBe(submission.root)
    expect(spec.parent).toBe(parent)
    expect(spec.delivery).toBe('parent')
    expect((spec.prompt as Array<{ text: string }>)[0]?.text).toContain(submission.tag)
    const captured = capturedAssignmentStart(fake.runtime, submission.attempt.assignmentId)
    expect(captured).toMatchObject({
      status: 'accepted',
      childId: 'child-visible',
      messageId: 'message-visible',
      deliveryId: 'message-visible',
    })
    const workerLane = h.scheduler
      .snapshot()
      .executions['ex-1']?.lanes.find((entry) => entry.id === 'v1')
    // Acknowledgment alone is not a live assignment.
    expect(h.scheduler.snapshot().assignments[submission.attempt.assignmentId]?.attemptState).toBe(
      'accepted',
    )
    const baseObservation = {
      childId: 'child-visible',
      runId: 'run-visible',
      parentSessionId: ROOT,
      cwd: workerLane?.worktree,
      accepted: true,
    }
    expect(
      h.scheduler.applyObservations([{ ...baseObservation, parentSessionId: 'other-parent' }])[0],
    ).toMatchObject({ action: 'rejected', reason: 'wrong_parent' })
    expect(
      h.scheduler.applyObservations([{ ...baseObservation, cwd: '/work/wt-other' }])[0],
    ).toMatchObject({ action: 'rejected', reason: 'wrong_root' })
    expect(
      h.scheduler.applyObservations([{ ...baseObservation, accepted: false }])[0],
    ).toMatchObject({ action: 'rejected', reason: 'not_accepted' })
    expect(h.scheduler.applyObservations([baseObservation])[0]).toMatchObject({
      action: 'confirmed',
    })
    expect(h.scheduler.applyObservations([baseObservation])[0]).toMatchObject({
      action: 'ignored',
      reason: 'duplicate_confirmation',
    })
    const attempt = h.scheduler.snapshot().assignments[submission.attempt.assignmentId]
    expect(attempt).toMatchObject({
      attemptState: 'confirmed',
      childId: 'child-visible',
      runId: 'run-visible',
    })
    const binding = h.scheduler.bindingForAssignment(submission.attempt.assignmentId)
    expect(binding).toMatchObject({
      attemptState: 'confirmed',
      runtimeChildId: 'child-visible',
      runId: 'run-visible',
    })
    expect(
      h.scheduler.snapshot().executions['ex-1']?.lanes.find((entry) => entry.id === 'v1')?.state,
    ).toBe('running')
  })

  it('reports wrong root or parent and stale attempts without confirming or transferring ownership', async () => {
    const workspace = await confirmedWorkspace('demo#1')
    const args = { description: 'lane-tag: demo#1. Execute the lane.' }
    const matchingOrdinary = {
      owner: workspace.binding.owner,
      fingerprint: workspace.binding.fingerprint,
      mode: workspace.binding.mode,
      scope: workspace.binding.scope,
      root: workspace.binding.root,
    }
    const workflows = resolveWorkflowsStartTarget({
      args,
      rootSessionId: ROOT,
      turn: 1,
      state: workspace.state,
      bindings: workspace.bindings,
      ordinaryLane: matchingOrdinary,
    })
    const goal = resolveGoalContinuityStartTarget({
      args,
      rootSessionId: ROOT,
      turn: 1,
      state: workspace.state,
      bindings: workspace.bindings,
      ordinaryLane: matchingOrdinary,
    })
    expect(workflows?.managed.assignmentId).toBe(workspace.attemptId)
    expect(workflows?.planTag).toBe('demo#1')
    expect(goal?.managed.assignmentId).toBe(workspace.attemptId)
    expect(goal?.tag.kind).toBe('plan')
    const contradictory = resolveWorkflowsStartTarget({
      args,
      rootSessionId: ROOT,
      turn: 1,
      state: workspace.state,
      bindings: workspace.bindings,
      ordinaryLane: { ...matchingOrdinary, fingerprint: 'other-heading' },
    })
    expect(contradictory).toBeUndefined()
    expect(
      resolveGoalContinuityStartTarget({
        args,
        rootSessionId: ROOT,
        turn: 1,
        state: workspace.state,
        bindings: workspace.bindings,
        ordinaryLane: { ...matchingOrdinary, mode: 'read' },
      }),
    ).toBeUndefined()
    expect(
      resolveWorkflowsStartTarget({
        args,
        rootSessionId: 'other-root',
        turn: 1,
        state: workspace.state,
        bindings: workspace.bindings,
      }),
    ).toBeUndefined()
    expect(
      resolveWorkflowsStartTarget({
        args,
        rootSessionId: ROOT,
        turn: 2,
        state: workspace.state,
        bindings: workspace.bindings,
      }),
    ).toBeUndefined()
    expect(
      resolveWorkflowsStartTarget({
        args: { description: 'lane-tag: demo#2. Forged.' },
        rootSessionId: ROOT,
        turn: 1,
        state: workspace.state,
        bindings: workspace.bindings,
      }),
    ).toBeUndefined()
    expect(
      h_observation(workspace.state, {
        childId: `child-${workspace.attemptId}`,
        runId: 'run-1',
        parentSessionId: ROOT,
        cwd: workspace.binding.root,
        accepted: true,
      }),
    ).toMatchObject({ action: 'ignored', reason: 'duplicate_confirmation' })
    // An exited attempt's binding is stale for both resolvers.
    const exitedState: ExecutionRegistryState = {
      ...workspace.state,
      assignments: {
        ...workspace.state.assignments,
        [workspace.attemptId]: {
          ...(workspace.state.assignments[workspace.attemptId] as NonNullable<
            ExecutionRegistryState['assignments'][string]
          >),
          attemptState: 'exited',
          endedAt: BASE + 10,
        },
      },
    }
    expect(
      resolveWorkflowsStartTarget({
        args,
        rootSessionId: ROOT,
        turn: 1,
        state: exitedState,
        bindings: workspace.bindings,
      }),
    ).toBeUndefined()
    expect(
      resolveGoalContinuityStartTarget({
        args,
        rootSessionId: ROOT,
        turn: 1,
        state: exitedState,
        bindings: workspace.bindings,
      }),
    ).toBeUndefined()
    expect(activeAttemptForLane(exitedState, 'ex-1', 'demo#1')).toBeUndefined()
  })

  it('resolves pre-checkpoint, overflow and late standalone bindings through both start resolvers', async () => {
    // Pre-checkpoint ad-hoc lane: there is no checkpoint record at all.
    const before = await confirmedWorkspace('lane-a', { originTurn: 3 })
    const tagText = before.binding.tag
    expect(tagText).toBe(`checkpoint-lane: ${checkpointIdFor(ROOT, 3)}/lane-a`)
    const preArgs = { description: `${tagText}. Start before the first checkpoint.` }
    const preWorkflows = resolveWorkflowsStartTarget({
      args: preArgs,
      rootSessionId: ROOT,
      turn: 3,
      state: before.state,
      bindings: before.bindings,
    })
    const preGoal = resolveGoalContinuityStartTarget({
      args: preArgs,
      rootSessionId: ROOT,
      turn: 3,
      state: before.state,
      bindings: before.bindings,
    })
    expect(preWorkflows?.managed).toMatchObject({
      assignmentId: before.attemptId,
      laneId: 'lane-a',
      mode: 'write',
    })
    expect(preWorkflows?.managed.child).toBeUndefined()
    expect(preWorkflows?.change).toBe('')
    expect(preGoal?.managed.assignmentId).toBe(before.attemptId)
    expect(preGoal?.tag).toMatchObject({ kind: 'checkpoint', laneId: 'lane-a' })
    expect(
      resolveWorkflowsStartTarget({
        args: preArgs,
        rootSessionId: ROOT,
        turn: 3,
        state: before.state,
        bindings: [],
      }),
    ).toBeUndefined()

    // Overflow: the ninth lane is absent from the eight-entry inline checkpoint record.
    const overflowLanes = Array.from({ length: 9 }, (_, index) => lane(`o${index + 1}`, 'ex-o'))
    const overflowRun = harness(stateWith([execution('ex-o', overflowLanes)]), {
      env: { runtime: tree([], 12) },
    })
    await overflowRun.scheduler.reconcile()
    expect(overflowRun.submitted).toHaveLength(8)
    const firstOverflow = overflowRun.submitted[0] as AssignmentSubmission
    const firstLane = overflowRun.scheduler
      .snapshot()
      .executions['ex-o']?.lanes.find((entry) => entry.id === firstOverflow.laneId)
    await overflowRun.scheduler.observe([
      {
        childId: `child-${firstOverflow.attempt.assignmentId}`,
        runId: 'run-o1',
        parentSessionId: ROOT,
        cwd: firstLane?.worktree,
        accepted: true,
      },
    ])
    await overflowRun.scheduler.observe([
      {
        childId: `child-${firstOverflow.attempt.assignmentId}`,
        runId: 'run-o1',
        parentSessionId: ROOT,
        cwd: firstLane?.worktree,
        exited: true,
      },
    ])
    expect(overflowRun.submitted).toHaveLength(9)
    const overflowSubmission = overflowRun.submitted[8] as AssignmentSubmission
    const overflowState = overflowRun.scheduler.snapshot()
    const overflowBindings = overflowRun.scheduler.bindingsSnapshot()
    const inlineIds = new Set(['o1', 'o2', 'o3', 'o4', 'o5', 'o6', 'o7', 'o8'])
    expect(inlineIds.has(overflowSubmission.laneId)).toBe(false)
    const overflowArgs = { description: `${overflowSubmission.tag}. Overflow lane.` }
    expect(
      resolveWorkflowsStartTarget({
        args: overflowArgs,
        rootSessionId: ROOT,
        turn: 1,
        state: overflowState,
        bindings: overflowBindings,
      })?.managed.assignmentId,
    ).toBe(overflowSubmission.attempt.assignmentId)
    expect(
      resolveGoalContinuityStartTarget({
        args: overflowArgs,
        rootSessionId: ROOT,
        turn: 1,
        state: overflowState,
        bindings: overflowBindings,
      })?.managed.assignmentId,
    ).toBe(overflowSubmission.attempt.assignmentId)

    // Late lane discovered after the previous close has its own binding and checkpoint id.
    const late = await confirmedWorkspace('late-1', { originTurn: 5 })
    const lateArgs = { description: `${late.binding.tag}. Late lane.` }
    expect(
      resolveWorkflowsStartTarget({
        args: lateArgs,
        rootSessionId: ROOT,
        turn: 5,
        state: late.state,
        bindings: late.bindings,
      })?.managed.assignmentId,
    ).toBe(late.attemptId)
    expect(
      resolveGoalContinuityStartTarget({
        args: lateArgs,
        rootSessionId: ROOT,
        turn: 5,
        state: late.state,
        bindings: late.bindings,
      })?.managed.assignmentId,
    ).toBe(late.attemptId)
    expect(
      resolveWorkflowsStartTarget({
        args: lateArgs,
        rootSessionId: ROOT,
        turn: 3,
        state: late.state,
        bindings: late.bindings,
      }),
    ).toBeUndefined()
    expect(before.binding.tag).not.toBe(late.binding.tag)
  })

  it('keeps execution children independently bound under their shared parent plan tag', async () => {
    const child = (suffix: string): NonNullable<ExecutionLane['child']> => ({
      childId: `demo-2-${suffix}`,
      parentPlanKey: 'demo#2',
      parentHeadingFingerprint: 'heading-2',
      partitionRevision: 1,
      taskIds: [`2.${suffix === 'a' ? '1' : '2'}`],
      deliverableSubsets: [suffix],
      paths: [`src/${suffix}/file.ts`],
      mode: 'write',
      fingerprint: `child-fp-${suffix}`,
    })
    const childA = lane('demo-2-a', 'ex-1', {
      kind: 'child',
      child: child('a'),
      paths: ['src/a/file.ts'],
    })
    const childB = lane('demo-2-b', 'ex-1', {
      kind: 'child',
      child: child('b'),
      paths: ['src/b/file.ts'],
    })
    const run = harness(stateWith([execution('ex-1', [childA, childB], { maxWriteLanes: 12 })]), {
      env: { runtime: tree([], 12) },
    })
    await run.scheduler.reconcile()
    expect(run.submitted).toHaveLength(2)
    const submissionA = run.submitted.find(
      (entry) => entry.laneId === 'demo-2-a',
    ) as AssignmentSubmission
    const submissionB = run.submitted.find(
      (entry) => entry.laneId === 'demo-2-b',
    ) as AssignmentSubmission
    expect(submissionA.tag).toBe('lane-tag: demo#2')
    expect(submissionB.tag).toBe('lane-tag: demo#2')
    expect(submissionA.binding.parentPlanKey).toBe('demo#2')
    expect(submissionA.binding.child?.fingerprint).toBe('child-fp-a')
    expect(submissionB.binding.child?.fingerprint).toBe('child-fp-b')
    for (const [submission, entry] of [
      [submissionA, childA],
      [submissionB, childB],
    ] as const) {
      await until(
        () =>
          run.scheduler.snapshot().assignments[submission.attempt.assignmentId]?.attemptState ===
          'accepted',
      )
      await run.scheduler.observe([
        {
          childId: `child-${submission.attempt.assignmentId}`,
          runId: `run-${submission.laneId}`,
          parentSessionId: ROOT,
          cwd: entry.worktree,
          accepted: true,
        },
      ])
    }
    const state = run.scheduler.snapshot()
    const bindings = run.scheduler.bindingsSnapshot()
    const args = { description: 'lane-tag: demo#2. Take one child partition.' }
    // Without the captured assignment identity, two children share the parent tag and neither is guessed.
    expect(
      resolveManagedStart({ args, rootSessionId: ROOT, turn: 1, state, bindings }),
    ).toBeUndefined()
    expect(
      resolveWorkflowsStartTarget({ args, rootSessionId: ROOT, turn: 1, state, bindings }),
    ).toBeUndefined()
    expect(
      resolveGoalContinuityStartTarget({ args, rootSessionId: ROOT, turn: 1, state, bindings }),
    ).toBeUndefined()
    const resolvedA = resolveWorkflowsStartTarget({
      args,
      rootSessionId: ROOT,
      turn: 1,
      state,
      bindings,
      assignmentId: submissionA.attempt.assignmentId,
    })
    const resolvedB = resolveGoalContinuityStartTarget({
      args,
      rootSessionId: ROOT,
      turn: 1,
      state,
      bindings,
      assignmentId: submissionB.attempt.assignmentId,
    })
    expect(resolvedA?.managed.assignmentId).toBe(submissionA.attempt.assignmentId)
    expect(resolvedA?.managed.child?.childId).toBe('demo-2-a')
    expect(resolvedA?.laneKey).toBe('demo-2-a')
    expect(resolvedB?.managed.assignmentId).toBe(submissionB.attempt.assignmentId)
    expect(resolvedB?.managed.child?.childId).toBe('demo-2-b')
    expect(resolvedB?.laneKey).toBe('demo-2-b')
    expect(bindingMatchesLane(bindings[0] as AssignmentBinding, childA)).toBe(true)
    expect(
      bindingMatchesLane(bindings[0] as AssignmentBinding, {
        ...childB,
        child: { ...(childB.child as NonNullable<ExecutionLane['child']>), fingerprint: 'changed' },
      }),
    ).toBe(false)
  })

  it('invalidates old assignment evidence when reservation ownership transfers to the lead', async () => {
    const workspace = await confirmedWorkspace('demo#3')
    const oldBinding = workspace.binding
    const laneBefore = workspace.summary.lanes[0] as ExecutionLane
    const transferredLane: ExecutionLane = {
      ...laneBefore,
      owner: 'lead',
      worktree: '/work/wt-lead',
      fingerprint: 'fp-lead',
    }
    const newBinding = createStandaloneBinding({
      executionId: 'ex-1',
      assignmentId: 'assignment-transfer-1',
      scopeRevision: workspace.summary.scopeRevision,
      rootSessionId: ROOT,
      originTurn: 1,
      laneId: transferredLane.id,
      owner: 'lead',
      scope: transferredLane.paths,
      mode: transferredLane.mode,
      fingerprint: transferredLane.fingerprint,
      root: '/work/wt-lead',
      generation: workspace.summary.generation,
      attemptState: 'confirmed',
      runtimeChildId: 'child-lead',
      runId: 'run-lead',
    })
    const newAttempt = {
      assignmentId: 'assignment-transfer-1',
      executionId: 'ex-1',
      laneId: transferredLane.id,
      kind: 'activation' as const,
      attemptState: 'confirmed' as const,
      parentSessionId: ROOT,
      childId: 'child-lead',
      runId: 'run-lead',
      root: '/work/wt-lead',
      fingerprint: transferredLane.fingerprint,
      tag: newBinding.tag,
      generation: workspace.summary.generation,
    }
    const transferredState: ExecutionRegistryState = {
      ...workspace.state,
      executions: {
        ...workspace.state.executions,
        'ex-1': {
          ...(workspace.state.executions['ex-1'] as ExecutionSummary),
          lanes: [transferredLane],
        },
      },
      assignments: {
        ...workspace.state.assignments,
        [newAttempt.assignmentId]: newAttempt,
      },
    }
    const args = { description: 'lane-tag: demo#3. Lead handoff.' }
    expect(
      resolveWorkflowsStartTarget({
        args,
        rootSessionId: ROOT,
        turn: 1,
        state: transferredState,
        bindings: [oldBinding],
      }),
    ).toBeUndefined()
    expect(
      resolveGoalContinuityStartTarget({
        args,
        rootSessionId: ROOT,
        turn: 1,
        state: transferredState,
        bindings: [oldBinding],
      }),
    ).toBeUndefined()
    const resolved = resolveWorkflowsStartTarget({
      args,
      rootSessionId: ROOT,
      turn: 1,
      state: transferredState,
      bindings: [oldBinding, newBinding],
    })
    expect(resolved?.managed).toMatchObject({
      assignmentId: 'assignment-transfer-1',
      owner: 'lead',
      root: '/work/wt-lead',
      runtimeChildId: 'child-lead',
      runId: 'run-lead',
    })
    expect(
      resolveGoalContinuityStartTarget({
        args,
        rootSessionId: ROOT,
        turn: 1,
        state: transferredState,
        bindings: [oldBinding, newBinding],
      })?.managed.assignmentId,
    ).toBe('assignment-transfer-1')
  })

  it('keeps a lost acknowledgment uncertain without duplicate admission and confirms it from runtime evidence', async () => {
    const state = stateWith([execution('ex-1', [lane('lost', 'ex-1')])])
    const h = harness(state, { env: { runtime: tree([], 12) } })
    h.setSubmit(() =>
      Promise.reject(
        Object.assign(new Error('submission acknowledgment lost'), {
          code: 'ACK_LOST',
          uncertain: true,
        }),
      ),
    )
    const first = await h.scheduler.reconcile()
    await settle()
    const submission = h.submitted[0] as AssignmentSubmission
    expect(first?.failures[0]).toMatchObject({
      assignmentId: submission.attempt.assignmentId,
      code: 'ACK_LOST',
      uncertain: true,
    })
    expect(h.scheduler.snapshot().assignments[submission.attempt.assignmentId]).toMatchObject({
      attemptState: 'submitted',
    })
    expect(
      h.scheduler.snapshot().executions['ex-1']?.lanes.find((entry) => entry.id === 'lost')?.state,
    ).toBe('reserved')
    expect(h.scheduler.bindingForAssignment(submission.attempt.assignmentId)?.attemptState).toBe(
      'submitted',
    )
    await h.scheduler.notify({ id: 'after-lost-ack', kind: 'worker_event' })
    expect(h.submitted).toHaveLength(1)
    expect(h.scheduler.snapshot().waits).toEqual({})
    const workerLane = h.scheduler
      .snapshot()
      .executions['ex-1']?.lanes.find((entry) => entry.id === 'lost')
    const recovered = await h.scheduler.observe([
      {
        assignmentId: submission.attempt.assignmentId,
        childId: 'child-lost',
        runId: 'run-lost',
        parentSessionId: ROOT,
        cwd: workerLane?.worktree,
        accepted: true,
      },
    ])
    expect(recovered?.observations[0]?.action).toBe('confirmed')
    expect(h.scheduler.snapshot().assignments[submission.attempt.assignmentId]).toMatchObject({
      attemptState: 'confirmed',
      childId: 'child-lost',
      runId: 'run-lost',
    })
    expect(h.submitted).toHaveLength(1)
  })

  it('submits resident continuation through sendMessage without a synthetic activation event', async () => {
    const entry = lane('warm', 'ex-1')
    const state = stateWith([execution('ex-1', [entry])])
    const fake = fakeRuntime()
    const parent = rootAgent()
    const worker: ReusableWorker = {
      childId: 'child-warm',
      runId: 'run-warm',
      treeId: ROOT,
      parentSessionId: ROOT,
      cwd: entry.worktree as string,
      continuable: true,
      resident: true,
      available: true,
      executionId: 'ex-1',
    }
    const h = harness(state, {
      env: { runtime: tree([], 12), workers: [worker] },
      submit: (submission) =>
        submitAssignment({
          runtime: fake.runtime,
          parent,
          root: parent,
          submission,
          provider: 'spawn',
          resident: submission.kind === 'continuation',
        }),
    })
    await h.scheduler.reconcile()
    const submission = h.submitted[0] as AssignmentSubmission
    expect(submission.kind).toBe('continuation')
    await until(
      () =>
        h.scheduler.snapshot().assignments[submission.attempt.assignmentId]?.attemptState ===
        'accepted',
    )
    expect(fake.calls.start).toHaveLength(0)
    expect(fake.calls.send).toHaveLength(1)
    expect(fake.calls.send[0]?.target).toBe('child-warm')
    expect(fake.calls.send[0]?.sender).toBe(parent)
    const captured = capturedAssignmentStart(fake.runtime, submission.attempt.assignmentId)
    expect(captured).toMatchObject({
      kind: 'continuation',
      status: 'accepted',
      childId: 'child-warm',
      runId: 'run-warm',
      messageId: 'message-continued',
      deliveryId: 'message-continued',
    })
    // Message acceptance alone is not confirmed work.
    expect(h.scheduler.snapshot().assignments[submission.attempt.assignmentId]?.attemptState).toBe(
      'accepted',
    )
    const claimed = await h.scheduler.observe([
      {
        childId: 'child-warm',
        runId: 'run-warm',
        parentSessionId: ROOT,
        cwd: entry.worktree,
        accepted: true,
        assignmentId: submission.attempt.assignmentId,
        deliveryId: 'message-continued',
        messageId: 'message-continued',
      },
    ])
    expect(claimed?.observations[0]?.action).toBe('confirmed')
    expect(fake.calls.start).toHaveLength(0)
    expect(h.scheduler.snapshot().assignments[submission.attempt.assignmentId]?.attemptState).toBe(
      'confirmed',
    )
    await expect(
      submitAssignment({
        runtime: fake.runtime,
        parent,
        root: parent,
        submission,
        provider: 'spawn',
        resident: false,
      }),
    ).rejects.toMatchObject({ code: 'NOT_RESIDENT' })
    expect(fake.calls.send).toHaveLength(1)
  })

  it('verifies cold resume on its restored run identity and refuses residency misclassification', async () => {
    const entry = lane('cold', 'ex-1')
    const state = stateWith([execution('ex-1', [entry])])
    const fake = fakeRuntime()
    const parent = rootAgent()
    const worker: ReusableWorker = {
      childId: 'child-cold',
      runId: 'run-old',
      treeId: ROOT,
      parentSessionId: ROOT,
      cwd: entry.worktree as string,
      continuable: true,
      resident: false,
      available: true,
      executionId: 'ex-1',
    }
    const h = harness(state, {
      env: { runtime: tree([], 12), workers: [worker] },
      submit: (submission) =>
        submitAssignment({
          runtime: fake.runtime,
          parent,
          root: parent,
          submission,
          provider: 'spawn',
          resident: false,
        }),
    })
    await h.scheduler.reconcile()
    const submission = h.submitted[0] as AssignmentSubmission
    expect(submission.kind).toBe('cold_resume')
    await until(
      () =>
        h.scheduler.snapshot().assignments[submission.attempt.assignmentId]?.attemptState ===
        'accepted',
    )
    expect(fake.calls.start).toHaveLength(0)
    expect(fake.calls.send).toHaveLength(1)
    expect(fake.calls.send[0]?.target).toBe('child-cold')
    await expect(
      submitAssignment({
        runtime: fake.runtime,
        parent,
        root: parent,
        submission,
        provider: 'spawn',
        resident: true,
      }),
    ).rejects.toMatchObject({ code: 'ALREADY_RESIDENT' })
    const restored = await h.scheduler.observe([
      {
        childId: 'child-cold',
        runId: 'run-restored',
        parentSessionId: ROOT,
        cwd: entry.worktree,
        accepted: true,
        assignmentId: submission.attempt.assignmentId,
      },
    ])
    expect(restored?.observations[0]?.action).toBe('confirmed')
    expect(h.scheduler.snapshot().assignments[submission.attempt.assignmentId]).toMatchObject({
      attemptState: 'confirmed',
      childId: 'child-cold',
      runId: 'run-restored',
    })
  })

  it('observes local, external, materializing, pending, stopping and cleanup-held occupancy', async () => {
    const root = { id: ROOT }
    const closing = Promise.resolve()
    const runtime = {
      manager: {
        resident: new Map<string, Record<string, unknown>>([
          [
            'child-live',
            { childId: 'child-live', runId: 'run-1', root, accepted: true, kind: 'local' },
          ],
          [
            'child-pending',
            { childId: 'child-pending', runId: 'run-2', root, accepted: false, kind: 'local' },
          ],
          [
            'child-stop',
            {
              childId: 'child-stop',
              runId: 'run-3',
              root,
              accepted: false,
              closing,
              kind: 'local',
            },
          ],
          [
            'child-clean',
            {
              childId: 'child-clean',
              runId: 'run-4',
              root,
              accepted: true,
              closing,
              kind: 'local',
            },
          ],
          [
            'child-ext',
            { childId: 'child-ext', runId: 'run-5', root, accepted: true, kind: 'external' },
          ],
          [
            'child-other',
            {
              childId: 'child-other',
              runId: 'run-6',
              root: { id: 'root-2' },
              accepted: true,
              kind: 'local',
            },
          ],
        ]),
        materializations: new Set([{ root }]),
      },
    } as unknown as SubagentRuntime
    const occupants = observeSubagentRuntime(runtime, ROOT)
    expect(occupants).toHaveLength(6)
    const byChild = new Map(occupants.map((entry) => [entry.childId, entry]))
    expect(byChild.get('child-live')).toMatchObject({
      phase: 'resident',
      kind: 'local',
      treeId: ROOT,
    })
    expect(byChild.get('child-pending')).toMatchObject({ phase: 'pending', kind: 'local' })
    expect(byChild.get('child-stop')).toMatchObject({ phase: 'stopping', kind: 'local' })
    expect(byChild.get('child-clean')).toMatchObject({ phase: 'cleanup', kind: 'local' })
    expect(byChild.get('child-ext')).toMatchObject({ phase: 'resident', kind: 'external' })
    expect(occupants.find((entry) => entry.phase === 'materializing')).toMatchObject({
      treeId: ROOT,
      kind: 'unknown',
    })
    expect(occupants.some((entry) => entry.childId === 'child-other')).toBe(false)
    expect(
      observeSubagentRuntime(runtime, ROOT, (member) =>
        member.childId === 'child-live' ? 'review' : 'other',
      ).find((entry) => entry.childId === 'child-live')?.role,
    ).toBe('review')
    expect(residentSubagent(runtime, ROOT, 'child-live')).toBe(true)
    expect(residentSubagent(runtime, ROOT, 'child-pending')).toBe(false)
    expect(residentSubagent(runtime, ROOT, 'child-stop')).toBe(false)
    expect(residentSubagent(runtime, ROOT, 'child-clean')).toBe(false)
    expect(residentSubagent(runtime, ROOT, 'child-ext')).toBe(false)
    expect(residentSubagent(runtime, ROOT, 'child-other')).toBe(false)
    expect(subagentRuntimeObservable(runtime)).toBe(true)
    expect(subagentRuntimeObservable({} as SubagentRuntime)).toBe(false)
    expect(subagentRuntimeObservable({ manager: {} } as unknown as SubagentRuntime)).toBe(false)
    expect(
      subagentRuntimeObservable({
        manager: { resident: new Map() },
      } as unknown as SubagentRuntime),
    ).toBe(false)
    expect(observeSubagentRuntime({ manager: {} } as unknown as SubagentRuntime, ROOT)).toEqual([])
  })

  it('rejects a wrong parent before any runtime call and records adapter failures', async () => {
    const workspace = await confirmedWorkspace('parent-check')
    const submission: AssignmentSubmission = {
      attempt: {
        assignmentId: 'assignment-parent',
        executionId: 'ex-1',
        laneId: 'parent-check',
        kind: 'activation',
        attemptState: 'intent',
        parentSessionId: ROOT,
        root: '/work/wt-parent-check',
        fingerprint: workspace.binding.fingerprint,
        tag: workspace.binding.tag,
        generation: 1,
      },
      metadata: {
        assignmentId: 'assignment-parent',
        executionId: 'ex-1',
        laneId: 'parent-check',
        tag: workspace.binding.tag,
        fingerprint: workspace.binding.fingerprint,
        parentSessionId: ROOT,
        root: '/work/wt-parent-check',
        generation: 1,
        owner: workspace.binding.owner,
        mode: 'write',
        scope: workspace.binding.scope,
        checkpointId: workspace.binding.checkpointId,
        originTurn: workspace.binding.originTurn,
      },
      binding: workspace.binding,
      executionId: 'ex-1',
      laneId: 'parent-check',
      ownerSessionId: ROOT,
      checkpointId: workspace.binding.checkpointId,
      originTurn: workspace.binding.originTurn,
      kind: 'activation',
      tag: workspace.binding.tag,
      prompt: 'work',
      root: '/work/wt-parent-check',
      mode: 'write',
      scope: workspace.binding.scope,
      fingerprint: workspace.binding.fingerprint,
      provider: 'spawn',
    }
    const fake = fakeRuntime()
    const otherParent = { id: 'other', session: { id: 'other' } } as unknown as Agent
    await expect(
      submitAssignment({ runtime: fake.runtime, parent: otherParent, submission }),
    ).rejects.toMatchObject({ code: 'WRONG_PARENT' })
    expect(fake.calls.start).toHaveLength(0)
    const wrongTreeParent = rootAgent()
    await expect(
      submitAssignment({
        runtime: { ...fake.runtime, rootOf: () => otherParent } as unknown as SubagentRuntime,
        parent: wrongTreeParent,
        root: wrongTreeParent,
        submission,
      }),
    ).rejects.toMatchObject({ code: 'WRONG_PARENT' })
    const validParent = rootAgent()
    const runtimeWithMissingProvider = {
      ...fake.calls,
      getProvider: () => undefined,
      startActivation: fake.runtime.startActivation,
      rootOf: (agent: Agent) => agent,
    } as unknown as SubagentRuntime
    await expect(
      submitAssignment({ runtime: runtimeWithMissingProvider, parent: validParent, submission }),
    ).rejects.toMatchObject({ code: 'PROVIDER_UNAVAILABLE' })
    const failingRuntime = {
      getProvider: () => ({ name: 'spawn', capabilities: {} }),
      startActivation: async () => {
        throw new Error('runtime refused')
      },
    } as unknown as SubagentRuntime
    await expect(
      submitAssignment({ runtime: failingRuntime, parent: validParent, submission }),
    ).rejects.toThrow('runtime refused')
    expect(capturedAssignmentStart(failingRuntime, 'assignment-parent')).toMatchObject({
      status: 'failed',
      error: 'runtime refused',
    })
  })

  it('matches the pure observation contract for acceptance, parent, root, run and fingerprints', () => {
    const attempt = {
      assignmentId: 'assignment-pure',
      executionId: 'ex-1',
      laneId: 'lane-p',
      kind: 'continuation' as const,
      attemptState: 'accepted' as const,
      parentSessionId: ROOT,
      childId: 'child-p',
      runId: 'run-p',
      root: '/work/wt-p',
      fingerprint: 'fp-p',
      tag: 'checkpoint-lane: checkpoint-1-aaaaaaaa/lane-p',
      generation: 1,
      startedAt: BASE,
      messageId: 'msg-p',
      deliveryId: 'msg-p',
    }
    const attempts = { [attempt.assignmentId]: attempt }
    const observation = {
      childId: 'child-p',
      runId: 'run-p',
      parentSessionId: ROOT,
      cwd: '/work/wt-p',
      accepted: true,
      assignmentId: 'assignment-pure',
      deliveryId: 'msg-p',
      messageId: 'msg-p',
    }
    expect(
      applyRuntimeObservation(
        attempts,
        {
          childId: 'child-p',
          runId: 'run-p',
          parentSessionId: ROOT,
          cwd: '/work/wt-p',
          accepted: true,
        },
        { now: BASE },
      ).outcome,
    ).toMatchObject({ action: 'rejected', reason: 'missing_assignment_receipt' })
    expect(
      applyRuntimeObservation(
        attempts,
        {
          childId: 'child-p',
          runId: 'run-p',
          parentSessionId: ROOT,
          cwd: '/work/wt-p',
          accepted: true,
          assignmentId: 'assignment-pure',
        },
        { now: BASE },
      ).outcome,
    ).toMatchObject({ action: 'rejected', reason: 'missing_delivery_receipt' })
    expect(
      applyRuntimeObservation(attempts, { ...observation, runId: 'run-other' }, { now: BASE })
        .outcome,
    ).toMatchObject({ action: 'rejected', reason: 'wrong_run' })
    expect(
      applyRuntimeObservation(attempts, { ...observation, childId: 'child-other' }, { now: BASE })
        .outcome,
    ).toMatchObject({ action: 'rejected', reason: 'wrong_child' })
    expect(
      applyRuntimeObservation(attempts, observation, { now: BASE, laneFingerprint: 'fp-new' })
        .outcome,
    ).toMatchObject({ action: 'rejected', reason: 'stale_fingerprint' })
    expect(
      applyRuntimeObservation(attempts, observation, { now: BASE, root: '/work/wt-new' }).outcome,
    ).toMatchObject({ action: 'rejected', reason: 'stale_root' })
    expect(
      applyRuntimeObservation(attempts, observation, { now: BASE, rootSessionId: 'other-root' })
        .outcome,
    ).toMatchObject({ action: 'rejected', reason: 'wrong_parent' })
    const confirmed = applyRuntimeObservation(attempts, observation, { now: BASE })
    expect(confirmed.outcome).toMatchObject({
      action: 'confirmed',
      assignmentId: attempt.assignmentId,
    })
    expect(confirmed.updated).toMatchObject({
      attemptState: 'confirmed',
      confirmedAt: BASE,
      childId: 'child-p',
      runId: 'run-p',
    })
    const confirmedRecord = confirmed.updated
    if (confirmedRecord === undefined) throw new Error('expected a confirmed attempt')
    const exited = applyRuntimeObservation(
      { [attempt.assignmentId]: confirmedRecord },
      { ...observation, exited: true, stopReason: 'completed' },
      { now: BASE + 50 },
    )
    expect(exited.outcome).toMatchObject({ action: 'exited' })
    expect(exited.updated).toMatchObject({
      attemptState: 'exited',
      endedAt: BASE + 50,
      failure: 'completed',
    })
    expect(
      applyRuntimeObservation(
        { [attempt.assignmentId]: confirmedRecord },
        { childId: 'child-p', runId: 'run-p', exited: true, stopReason: 'completed' },
        { now: BASE + 55 },
      ).outcome,
    ).toMatchObject({ action: 'exited' })
    const coldAttempt = {
      ...attempt,
      assignmentId: 'assignment-cold',
      kind: 'cold_resume' as const,
      runId: undefined,
      attemptState: 'accepted' as const,
      metadata: {
        assignmentId: 'assignment-cold',
        executionId: 'ex-1',
        laneId: 'lane-p',
        tag: attempt.tag,
        fingerprint: 'fp-p',
        parentSessionId: ROOT,
        root: '/work/wt-p',
        generation: 1,
        owner: ROOT,
        mode: 'write' as const,
        scope: [],
        checkpointId: 'checkpoint-1-aaaaaaaa',
        originTurn: 1,
        existingChildId: 'child-p',
        existingRunId: 'run-old',
      },
    }
    expect(
      applyRuntimeObservation(
        { [coldAttempt.assignmentId]: coldAttempt },
        {
          childId: 'child-p',
          runId: 'run-old',
          parentSessionId: ROOT,
          cwd: '/work/wt-p',
          accepted: true,
          assignmentId: 'assignment-cold',
          messageId: 'msg-cold',
          deliveryId: 'msg-cold',
        },
        { now: BASE },
      ).outcome,
    ).toMatchObject({ action: 'rejected', reason: 'stale_run' })
    expect(
      applyRuntimeObservation(
        { [coldAttempt.assignmentId]: coldAttempt },
        {
          childId: 'child-p',
          runId: 'run-restored',
          parentSessionId: ROOT,
          cwd: '/work/wt-p',
          accepted: true,
          assignmentId: 'assignment-cold',
        },
        { now: BASE },
      ).outcome,
    ).toMatchObject({ action: 'confirmed' })
    const exitedRecord = exited.updated
    if (exitedRecord === undefined) throw new Error('expected an exited attempt')
    expect(
      applyRuntimeObservation(
        { [attempt.assignmentId]: exitedRecord },
        { ...observation, exited: true },
        { now: BASE + 60 },
      ).outcome,
    ).toMatchObject({ action: 'ignored', reason: 'attempt_terminal' })
    expect(
      applyRuntimeObservation(
        attempts,
        { ...observation, exited: true, runId: 'run-stale' },
        { now: BASE + 70 },
      ).outcome,
    ).toMatchObject({ action: 'rejected', reason: 'stale_run' })
    expect(
      applyRuntimeObservation(
        attempts,
        {
          ...observation,
          assignmentId: undefined,
          deliveryId: undefined,
          messageId: undefined,
          childId: 'foreign-child',
          runId: 'foreign-run',
        },
        { now: BASE },
      ).outcome,
    ).toMatchObject({ action: 'ignored', reason: 'unmatched_observation' })
  })
})

function h_observation(
  state: ExecutionRegistryState,
  observation: Parameters<typeof applyRuntimeObservation>[1],
) {
  return applyRuntimeObservation(state.assignments, observation, { now: BASE + 100 }).outcome
}
