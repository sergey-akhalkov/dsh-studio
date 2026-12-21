import { describe, expect, it, vi } from 'vitest'
import type {
  AssessmentResult,
  AssessmentTrigger,
  AssignmentAttempt,
  AuthorizationRecord,
  BottleneckRecord,
  CapacityWait,
  ExecutionLane,
  ExecutionRegistryState,
  ExecutionSummary,
} from '../../src/host/execution/contracts.ts'
import { activeAttemptForLane } from '../../src/host/execution/dispatch.ts'
import {
  type AuthorizationObservation,
  DEFAULT_MAX_RECOVERY_ATTEMPTS,
  type IntegrationEvidence,
  type LeadObligation,
  type ParentObservation,
  type RecoveryInput,
  type ReviewEvidence,
  type RuntimeChildObservation,
  reconcileAssessmentObligations,
  recoverChangeLead,
  recoverExecution,
  type WorkerReportObservation,
  type WorktreeObservation,
} from '../../src/host/execution/recovery.ts'
import {
  createInMemoryExecutionService,
  type ScopeResolver,
} from '../../src/host/execution/scope.ts'
import {
  advanceSessionReviewClocks,
  claimDueSessions,
  closeSessionReview,
  emptySessionReviewState,
  observeSessionReview,
  rebaseSessionReviewClocks,
  recordSessionReviewActivity,
} from '../../src/host/execution/session-review.ts'
import {
  admitOperation,
  applyDurableStop,
  durableStop,
  isExecutionStopped,
  type OwnedOperation,
  type QueuedExecutionMessage,
  recheckAdmission,
  revokeQueuedMessagesFor,
  type StopExecutionDeps,
  stoppedGeneration,
} from '../../src/host/execution/stop.ts'
import { changeLeadAssignmentFixture } from './fixtures.ts'

describe('session execution review recovery and stop precedence', () => {
  it('restores persisted active time without offline duplication and stops without losing records', () => {
    const interval = 30 * 60_000
    let state = emptySessionReviewState()
    state = observeSessionReview(
      state,
      {
        workspaceId: 'ws',
        sessionId: 'root-r',
        ownerRequest: 'Resume after restart',
        obligations: [{ id: 'ob-r', description: 'Work' }],
      },
      1_000,
      interval,
    ).state
    state = recordSessionReviewActivity(
      state,
      { workspaceId: 'ws', sessionId: 'root-r' },
      1_000 + 20 * 60_000,
      interval,
    ).state
    const persisted = JSON.parse(JSON.stringify(state)) as typeof state
    const rebased = rebaseSessionReviewClocks(persisted, 1_000 + 65 * 60_000)
    expect(rebased.sessions['root-r']?.activeMs).toBe(20 * 60_000)
    const resumed = advanceSessionReviewClocks(rebased, 1_000 + 75 * 60_000, interval)
    expect(resumed.sessions['root-r']?.activeMs).toBe(30 * 60_000)
    expect(resumed.sessions['root-r']?.due).toBe(true)
    const claimed = claimDueSessions(resumed, 'root-r', 1_000 + 75 * 60_000)
    const stopped = closeSessionReview(claimed, 'root-r', 'stopped', 1_000 + 76 * 60_000, 'stop')
    expect(stopped.sessions['root-r']?.status).toBe('stopped')
    expect(stopped.sessions['root-r']?.due).toBe(false)
    expect(stopped.sessions['root-r']?.obligations).toHaveLength(1)
    const after = recordSessionReviewActivity(
      stopped,
      { workspaceId: 'ws', sessionId: 'root-r' },
      1_000 + 200 * 60_000,
      interval,
    )
    expect(after.dueRoots).toEqual([])
    expect(after.state.sessions['root-r']?.activeMs).toBe(30 * 60_000)
    const late = advanceSessionReviewClocks(stopped, 1_000 + 300 * 60_000, interval)
    expect(late.sessions['root-r']?.due).toBe(false)
    expect(late.sessions['root-r']?.nextReviewAt).toBeNull()
  })
})

const EXECUTION_ID = 'exec-auth'
const AUTH_ID = 'auth-1'
const ROOT_SESSION = 'session-root'
const GENERATION = 3
const LANE_ID = 'auth#1'
const ATTEMPT_ID = 'assign-1'
const WORKTREE = '/worktrees/wt-auth-1'
const BRANCH = 'lane/auth/1'
const FINGERPRINT = 'fp-lane-1'
const TAG = 'lane-tag: auth#1'

function authRecord(overrides: Partial<AuthorizationRecord> = {}): AuthorizationRecord {
  return {
    authorizationId: AUTH_ID,
    sourceKind: 'direct_owner_event',
    sourceEventId: 'event-1',
    rootSessionId: ROOT_SESSION,
    originTurn: 1,
    repositoryId: 'repo-1',
    workspaceId: 'workspace-1',
    scopeRevision: 1,
    scopeKind: 'changes',
    outcomeDigest: 'outcome-digest',
    outcomes: [{ id: 'outcome-auth', description: 'Implement auth' }],
    units: ['auth'],
    allowedPaths: { auth: ['packages/plugin-auth/'] },
    completion: 'implement',
    parallel: true,
    generation: GENERATION,
    ...overrides,
  }
}

function laneFixture(overrides: Partial<ExecutionLane> = {}): ExecutionLane {
  return {
    id: LANE_ID,
    executionId: EXECUTION_ID,
    unitId: 'auth',
    kind: 'plan',
    state: 'running',
    owner: 'lead',
    taskCoverage: ['t1', 't2'],
    paths: ['packages/plugin-auth/'],
    mode: 'write',
    dependencies: [],
    fingerprint: FINGERPRINT,
    worktree: WORKTREE,
    branch: BRANCH,
    baseRevision: 'base-1',
    ...overrides,
  }
}

function attemptFixture(overrides: Partial<AssignmentAttempt> = {}): AssignmentAttempt {
  return {
    assignmentId: ATTEMPT_ID,
    executionId: EXECUTION_ID,
    laneId: LANE_ID,
    kind: 'activation',
    attemptState: 'confirmed',
    parentSessionId: ROOT_SESSION,
    childId: 'child-1',
    runId: 'run-1',
    root: WORKTREE,
    fingerprint: FINGERPRINT,
    tag: TAG,
    generation: GENERATION,
    startedAt: 100,
    confirmedAt: 120,
    ...overrides,
  }
}

function summaryFixture(
  lanes: readonly ExecutionLane[],
  overrides: Partial<ExecutionSummary> = {},
): ExecutionSummary {
  return {
    executionId: EXECUTION_ID,
    authorizationId: AUTH_ID,
    rootSessionId: ROOT_SESSION,
    workspaceId: 'workspace-1',
    repositoryId: 'repo-1',
    scopeRevision: 1,
    state: 'running',
    completion: 'implement',
    parallel: true,
    writingLimit: 8,
    maxWriteLanes: 8,
    assessmentIntervalSeconds: 900,
    outcomes: [{ id: 'outcome-auth', description: 'Implement auth' }],
    units: [
      {
        id: 'auth',
        change: 'auth',
        tasks: ['t1', 't2'],
        paths: ['packages/plugin-auth/'],
      },
    ],
    lanes,
    assessmentsDue: [],
    bottleneckIds: [],
    generation: GENERATION,
    cancellationGeneration: 0,
    ...overrides,
  }
}

interface FixtureOptions {
  readonly lanes?: readonly ExecutionLane[]
  readonly assignments?: readonly AssignmentAttempt[]
  readonly auth?: AuthorizationRecord
  readonly summary?: Partial<ExecutionSummary>
  readonly triggers?: Readonly<Record<string, readonly AssessmentTrigger[]>>
  readonly assessments?: Readonly<Record<string, readonly AssessmentResult[]>>
  readonly bottlenecks?: Readonly<Record<string, readonly BottleneckRecord[]>>
  readonly waits?: Readonly<Record<string, CapacityWait>>
  readonly stopped?: Readonly<Record<string, { readonly generation: number; readonly at: number }>>
  readonly generation?: number
}

function makeState(options: FixtureOptions = {}): ExecutionRegistryState {
  const lanes = options.lanes ?? [laneFixture()]
  const assignments = options.assignments ?? []
  const auth = options.auth ?? authRecord()
  const summary = summaryFixture(lanes, {
    authorizationId: auth.authorizationId,
    completion: auth.completion,
    parallel: auth.parallel,
    ...options.summary,
  })
  return {
    version: 1,
    generation: options.generation ?? 7,
    executions: { [EXECUTION_ID]: summary },
    authorizations: { [auth.authorizationId]: auth },
    lanes: Object.fromEntries(lanes.map((lane) => [lane.id, lane])),
    assignments: Object.fromEntries(
      assignments.map((assignment) => [assignment.assignmentId, assignment]),
    ),
    triggers: options.triggers ?? {},
    assessments: options.assessments ?? {},
    bottlenecks: options.bottlenecks ?? {},
    waits: options.waits ?? {},
    stopped: options.stopped ?? {},
  }
}

function validAuthorization(
  overrides: Partial<AuthorizationObservation> = {},
): AuthorizationObservation {
  return {
    valid: true,
    authorizationId: AUTH_ID,
    rootSessionId: ROOT_SESSION,
    repositoryId: 'repo-1',
    workspaceId: 'workspace-1',
    scopeRevision: 1,
    generation: GENERATION,
    completion: 'implement',
    parallel: true,
    ...overrides,
  }
}

function runningObservation(
  overrides: Partial<RuntimeChildObservation> = {},
): RuntimeChildObservation {
  return {
    childId: 'child-1',
    parentSessionId: ROOT_SESSION,
    runId: 'run-1',
    status: 'running',
    root: WORKTREE,
    assignmentId: ATTEMPT_ID,
    tag: TAG,
    fingerprint: FINGERPRINT,
    accepted: true,
    acceptedAt: 120,
    startedAt: 100,
    ...overrides,
  }
}

function exitedObservation(
  overrides: Partial<RuntimeChildObservation> = {},
): RuntimeChildObservation {
  return runningObservation({ status: 'exited', endedAt: 200, ...overrides })
}

function verifiedWorktree(overrides: Partial<WorktreeObservation> = {}): WorktreeObservation {
  return {
    root: WORKTREE,
    status: 'verified',
    branch: BRANCH,
    head: 'head-2',
    baseRevision: 'base-1',
    dirtyPaths: [],
    ...overrides,
  }
}

function passReview(overrides: Partial<ReviewEvidence> = {}): ReviewEvidence {
  return {
    unitId: 'task-review:auth#1',
    laneId: LANE_ID,
    taskIds: ['t1', 't2'],
    verdict: 'PASS',
    verified: true,
    reviewedRevision: 'head-2',
    currentRevision: 'head-2',
    settled: true,
    runId: 'review-run-1',
    ...overrides,
  }
}

function recoverInput(
  state: ExecutionRegistryState,
  overrides: Partial<RecoveryInput> = {},
): RecoveryInput {
  return {
    registry: state,
    executionId: EXECUTION_ID,
    now: 1_000,
    authorization: validAuthorization(),
    runtime: [],
    worktrees: { [WORKTREE]: verifiedWorktree() },
    ...overrides,
  }
}

function blockersOf(report: { readonly blockers: readonly { readonly code: string }[] }): string[] {
  return report.blockers.map((blocker) => blocker.code)
}

describe('conservative assignment recovery', () => {
  it('confirms an accepted child from matching runtime identity without a second worker', () => {
    const lane = laneFixture({ state: 'starting' })
    const attempt = attemptFixture({
      attemptState: 'accepted',
      childId: undefined,
      runId: undefined,
      startedAt: undefined,
      confirmedAt: undefined,
    })
    const state = makeState({ lanes: [lane], assignments: [attempt] })
    const result = recoverExecution(recoverInput(state, { runtime: [runningObservation()] }))
    const confirmed = result.registry.assignments[ATTEMPT_ID]
    expect(confirmed).toMatchObject({
      attemptState: 'confirmed',
      childId: 'child-1',
      runId: 'run-1',
      root: WORKTREE,
      confirmedAt: 120,
    })
    expect(result.report.assignments[0]).toMatchObject({
      status: 'live',
      released: false,
    })
    expect(result.report.actions).toEqual([])
    expect(result.registry.lanes[LANE_ID]?.state).toBe('running')
    expect(result.report.executionState).toBe('running')
    expect(result.registry.generation).toBe(state.generation + 1)
  })

  it('keeps uncertain attempts reserved across crashes before and after acceptance', () => {
    const cases: Array<{
      readonly state: Partial<AssignmentAttempt>
      readonly runtime: readonly RuntimeChildObservation[]
      readonly label: string
    }> = [
      {
        state: { attemptState: 'intent', childId: undefined, runId: undefined },
        runtime: [],
        label: 'intent without observation',
      },
      {
        state: { attemptState: 'submitted', childId: undefined, runId: undefined },
        runtime: [],
        label: 'submitted without observation',
      },
      {
        state: { attemptState: 'accepted', childId: undefined, runId: undefined },
        runtime: [],
        label: 'accepted without observation',
      },
      {
        state: {},
        runtime: [runningObservation({ parentSessionId: 'other-parent' })],
        label: 'wrong parent observation',
      },
      {
        state: {},
        runtime: [runningObservation({ root: '/worktrees/wt-other' })],
        label: 'wrong root observation',
      },
      {
        state: {},
        runtime: [runningObservation({ fingerprint: 'fp-other' })],
        label: 'wrong fingerprint observation',
      },
      {
        state: {},
        runtime: [runningObservation({ status: 'unknown' })],
        label: 'unknown liveness',
      },
      {
        state: { childId: 'child-1', runId: 'run-1' },
        runtime: [runningObservation({ accepted: false })],
        label: 'unaccepted running observation',
      },
    ]
    for (const testCase of cases) {
      const lane = laneFixture({ state: 'starting' })
      const attempt = attemptFixture(testCase.state)
      const state = makeState({ lanes: [lane], assignments: [attempt] })
      const result = recoverExecution(recoverInput(state, { runtime: testCase.runtime }))
      const report = result.report.assignments[0]
      expect(report?.status, testCase.label).toBe('uncertain')
      expect(report?.released, testCase.label).toBe(false)
      expect(result.report.actions, testCase.label).toEqual([])
      expect(result.report.handoffs, testCase.label).toEqual([])
      expect(result.registry.lanes[LANE_ID]?.state, testCase.label).toBe('recovering')
      expect(blockersOf(result.report), testCase.label).toContain('assignment_uncertain')
      expect(result.registry.assignments[ATTEMPT_ID]?.attemptState, testCase.label).toBe(
        testCase.state.attemptState ?? attempt.attemptState,
      )
    }
  })

  it('refuses reassignment when a persisted exited child is still observed active', () => {
    const lane = laneFixture()
    const attempt = attemptFixture({
      attemptState: 'exited',
      endedAt: 150,
      failure: 'context exhausted',
    })
    const state = makeState({ lanes: [lane], assignments: [attempt] })
    const result = recoverExecution(
      recoverInput(state, {
        runtime: [runningObservation({ status: 'exited' }), runningObservation()],
      }),
    )
    expect(result.report.assignments[0]).toMatchObject({ status: 'conflict', released: false })
    expect(result.report.lanes[0]?.state).toBe('recovering')
    expect(result.report.actions).toEqual([])
    expect(blockersOf(result.report)).toContain('duplicate_writer')
  })

  it('reconstructs a verified handoff for a missing report and preserves dirty work', () => {
    const lane = laneFixture()
    const attempt = attemptFixture()
    const state = makeState({ lanes: [lane], assignments: [attempt] })
    const result = recoverExecution(
      recoverInput(state, {
        runtime: [exitedObservation({ failure: undefined })],
        worktrees: {
          [WORKTREE]: verifiedWorktree({ dirtyPaths: ['src/z.ts', 'src/a.ts', 'src/a.ts'] }),
        },
        reviews: [],
      }),
    )
    expect(result.registry.assignments[ATTEMPT_ID]).toMatchObject({
      attemptState: 'exited',
      endedAt: 200,
    })
    expect(result.report.assignments[0]).toMatchObject({ status: 'exited', released: true })
    expect(result.report.lanes[0]).toMatchObject({
      previousState: 'running',
      state: 'recovering',
      completedTasks: [],
      remainingTasks: ['t1', 't2'],
      nextAction: 'replace_worker',
    })
    const handoff = result.report.handoffs[0]
    expect(handoff).toMatchObject({
      worktree: WORKTREE,
      branch: BRANCH,
      baseRevision: 'base-1',
      revision: 'head-2',
      dirtyPaths: ['src/a.ts', 'src/z.ts'],
      completedTasks: [],
      remainingTasks: ['t1', 't2'],
      reportMissing: true,
      contextExhausted: false,
      nextAction: 'replace_worker',
    })
    expect(handoff?.outstandingReviews).toContainEqual({ status: 'missing', taskIds: ['t1', 't2'] })
    expect(result.report.actions).toHaveLength(1)
    expect(result.report.actions[0]).toMatchObject({
      kind: 'replace_worker',
      mode: 'activation',
      generation: GENERATION,
      handoff,
    })
    expect(result.report.preservedWorktrees).toContain(WORKTREE)

    const unverifiedReport = recoverExecution(
      recoverInput(state, {
        runtime: [exitedObservation()],
        reports: {
          [ATTEMPT_ID]: {
            assignmentId: ATTEMPT_ID,
            verified: false,
            head: 'head-2',
            completedTaskIds: ['t1', 't2'],
          },
        },
        reviews: [],
      }),
    )
    expect(unverifiedReport.report.handoffs[0]).toMatchObject({
      completedTasks: [],
      remainingTasks: ['t1', 't2'],
      reportMissing: true,
    })
  })

  it('does not duplicate a successor when crash recovery already persisted its intent', () => {
    const original = attemptFixture({
      attemptState: 'exited',
      endedAt: 200,
      failure: 'context exhausted',
    })
    const successorIntent = attemptFixture({
      assignmentId: 'assign-2',
      attemptState: 'intent',
      childId: undefined,
      runId: undefined,
      startedAt: 1_000,
      confirmedAt: undefined,
    })
    const state = makeState({
      lanes: [laneFixture({ state: 'recovering' })],
      assignments: [original, successorIntent],
    })
    const result = recoverExecution(recoverInput(state, { runtime: [], reviews: [] }))
    expect(
      result.report.assignments.find((entry) => entry.assignmentId === 'assign-2'),
    ).toMatchObject({ status: 'uncertain', released: false })
    expect(result.report.actions).toEqual([])
    expect(result.report.handoffs).toEqual([])
    expect(result.registry.lanes[LANE_ID]?.state).toBe('recovering')
    expect(blockersOf(result.report)).toContain('assignment_uncertain')
  })

  it('resumes a cold-capable child after context exhaustion and replaces an incompatible child', () => {
    const lane = laneFixture()
    const attempt = attemptFixture({ childId: 'child-ctx', runId: 'run-ctx' })
    const state = makeState({ lanes: [lane], assignments: [attempt] })
    const report: WorkerReportObservation = {
      assignmentId: ATTEMPT_ID,
      verified: true,
      head: 'head-2',
      completedTaskIds: ['t1'],
      remainingTaskIds: ['t2'],
      changedPaths: ['src/feature.ts'],
      contextExhausted: true,
    }
    const resumed = recoverExecution(
      recoverInput(state, {
        runtime: [
          exitedObservation({
            childId: 'child-ctx',
            runId: 'run-ctx',
            coldResumeSupported: true,
            contextExhausted: true,
          }),
        ],
        reports: { [ATTEMPT_ID]: report },
      }),
    )
    expect(resumed.report.actions[0]).toMatchObject({
      kind: 'resume_worker',
      mode: 'cold_resume',
    })
    expect(resumed.report.handoffs[0]).toMatchObject({
      childId: 'child-ctx',
      runId: 'run-ctx',
      completedTasks: ['t1'],
      remainingTasks: ['t2'],
      changedPaths: ['src/feature.ts'],
      reportMissing: false,
      contextExhausted: true,
      nextAction: 'resume_worker',
    })
    expect(resumed.report.handoffs[0]?.evidence).toContain(`report:${ATTEMPT_ID}`)

    const replaced = recoverExecution(
      recoverInput(state, {
        runtime: [
          exitedObservation({
            childId: 'child-ctx',
            runId: 'run-ctx',
            coldResumeSupported: false,
            contextExhausted: true,
          }),
        ],
        reports: { [ATTEMPT_ID]: report },
      }),
    )
    expect(replaced.report.actions[0]).toMatchObject({
      kind: 'replace_worker',
      mode: 'activation',
    })
    expect(replaced.report.handoffs[0]?.contextExhausted).toBe(true)
  })

  it('rejects unverified or stale worktrees and foreign ownership without deleting evidence', () => {
    const cases: Array<{
      readonly worktree: WorktreeObservation
      readonly code: string
    }> = [
      {
        worktree: verifiedWorktree({ status: 'missing', dirtyPaths: ['src/dirty.ts'] }),
        code: 'worktree_unverified',
      },
      {
        worktree: verifiedWorktree({ status: 'unreadable', error: 'git failed' }),
        code: 'worktree_unverified',
      },
      {
        worktree: verifiedWorktree({ branch: 'lane/other' }),
        code: 'worktree_unverified',
      },
      {
        worktree: verifiedWorktree({ head: '' }),
        code: 'worktree_unverified',
      },
      {
        worktree: verifiedWorktree({ status: 'foreign' }),
        code: 'worktree_owned_by_other',
      },
      {
        worktree: verifiedWorktree({ ownerLaneId: 'auth#2' }),
        code: 'worktree_owned_by_other',
      },
      {
        worktree: verifiedWorktree({ ownerExecutionId: 'exec-other' }),
        code: 'worktree_owned_by_other',
      },
    ]
    for (const testCase of cases) {
      const state = makeState({
        lanes: [laneFixture()],
        assignments: [attemptFixture()],
      })
      const result = recoverExecution(
        recoverInput(state, {
          runtime: [exitedObservation()],
          worktrees: { [WORKTREE]: testCase.worktree },
        }),
      )
      expect(result.report.actions, testCase.code).toEqual([])
      expect(result.report.handoffs, testCase.code).toEqual([])
      expect(result.registry.lanes[LANE_ID]?.state, testCase.code).toBe('blocked')
      expect(result.report.lanes[0], testCase.code).toMatchObject({
        state: 'blocked',
        completedTasks: [],
        remainingTasks: ['t1', 't2'],
        nextAction: 'blocked',
      })
      expect(blockersOf(result.report), testCase.code).toContain(testCase.code)
      expect(result.report.preservedWorktrees, testCase.code).toContain(WORKTREE)
      expect(result.registry.lanes[LANE_ID]?.worktree, testCase.code).toBe(WORKTREE)
    }
  })

  it('reconciles current PASS, stale PASS, FINDINGS and pending review evidence', () => {
    const lane = laneFixture()
    const attempt = attemptFixture()
    const state = makeState({ lanes: [lane], assignments: [attempt] })
    const completeReport: WorkerReportObservation = {
      assignmentId: ATTEMPT_ID,
      verified: true,
      head: 'head-2',
      completedTaskIds: ['t1', 't2'],
    }

    const passed = recoverExecution(
      recoverInput(state, {
        runtime: [exitedObservation()],
        reports: { [ATTEMPT_ID]: completeReport },
        reviews: [passReview()],
      }),
    )
    expect(passed.registry.lanes[LANE_ID]?.state).toBe('completed')
    expect(passed.report.lanes[0]).toMatchObject({
      state: 'completed',
      completedTasks: ['t1', 't2'],
      remainingTasks: [],
      outstandingReviews: [],
      nextAction: 'none',
    })
    expect(passed.report.actions).toEqual([])

    const stale = recoverExecution(
      recoverInput(state, {
        runtime: [exitedObservation()],
        reports: { [ATTEMPT_ID]: completeReport },
        reviews: [
          passReview({
            reviewedRevision: 'head-1',
            currentRevision: 'head-1',
            unitId: 'old-review',
          }),
        ],
      }),
    )
    expect(stale.registry.lanes[LANE_ID]?.state).toBe('awaiting_review')
    expect(stale.report.actions).toEqual([])
    expect(stale.report.lanes[0]?.outstandingReviews).toContainEqual(
      expect.objectContaining({ unitId: 'old-review', status: 'stale' }),
    )

    const findings = recoverExecution(
      recoverInput(state, {
        runtime: [exitedObservation()],
        reports: { [ATTEMPT_ID]: completeReport },
        reviews: [passReview({ verdict: 'FINDINGS', unitId: 'findings-review' })],
      }),
    )
    expect(findings.registry.lanes[LANE_ID]?.state).toBe('needs_correction')
    expect(findings.report.lanes[0]?.nextAction).toBe('correction')
    expect(findings.report.actions).toEqual([])
    expect(findings.report.lanes[0]?.outstandingReviews).toContainEqual(
      expect.objectContaining({ unitId: 'findings-review', status: 'FINDINGS' }),
    )

    const pending = recoverExecution(
      recoverInput(state, {
        runtime: [exitedObservation()],
        reports: { [ATTEMPT_ID]: completeReport },
        reviews: [
          passReview({
            verdict: 'pending',
            settled: false,
            runId: 'review-run-live',
            unitId: 'pending-review',
          }),
        ],
      }),
    )
    expect(pending.registry.lanes[LANE_ID]?.state).toBe('awaiting_review')
    expect(pending.report.actions).toEqual([])
    expect(pending.report.lanes[0]?.outstandingReviews).toContainEqual(
      expect.objectContaining({
        unitId: 'pending-review',
        status: 'pending',
        runId: 'review-run-live',
      }),
    )

    const unverified = recoverExecution(
      recoverInput(state, {
        runtime: [exitedObservation()],
        reports: { [ATTEMPT_ID]: completeReport },
        reviews: [passReview({ verified: false, unitId: 'unverified-review' })],
      }),
    )
    expect(unverified.registry.lanes[LANE_ID]?.state).toBe('awaiting_review')
    expect(unverified.report.lanes[0]?.completedTasks).toEqual(['t1', 't2'])
    expect(unverified.report.lanes[0]?.outstandingReviews).toContainEqual(
      expect.objectContaining({ unitId: 'unverified-review', status: 'unreadable' }),
    )
  })

  it('preserves an in-flight integration and never repeats a verified completed integration', () => {
    const lane = laneFixture()
    const attempt = attemptFixture()
    const auth = authRecord({ completion: 'archive' })
    const state = makeState({
      lanes: [lane],
      assignments: [attempt],
      auth,
      summary: { completion: 'archive' },
    })
    const baseReview = passReview()
    const completeReport: WorkerReportObservation = {
      assignmentId: ATTEMPT_ID,
      verified: true,
      head: 'head-2',
      completedTaskIds: ['t1', 't2'],
    }
    const runningIntegration: IntegrationEvidence = {
      integrationId: 'integrate-1',
      target: 'main',
      laneIds: [LANE_ID],
      inputDigests: ['head-2'],
      status: 'running',
      verified: true,
      attempts: 1,
    }
    const inFlight = recoverExecution(
      recoverInput(state, {
        authorization: validAuthorization({ completion: 'archive' }),
        runtime: [exitedObservation()],
        reports: { [ATTEMPT_ID]: completeReport },
        reviews: [baseReview],
        integrations: [runningIntegration],
      }),
    )
    expect(inFlight.registry.lanes[LANE_ID]?.state).toBe('awaiting_integration')
    expect(inFlight.report.actions).toEqual([])
    expect(inFlight.report.integrations[0]).toMatchObject({
      integrationId: 'integrate-1',
      status: 'running',
      credited: false,
      actionSelected: false,
    })

    const completed: IntegrationEvidence = {
      ...runningIntegration,
      status: 'completed',
      resultRevision: 'integrated-rev',
    }
    const doneInput = recoverInput(state, {
      authorization: validAuthorization({ completion: 'archive' }),
      runtime: [exitedObservation()],
      reports: { [ATTEMPT_ID]: completeReport },
      reviews: [baseReview],
      integrations: [completed, { ...completed }],
    })
    const completedResult = recoverExecution(doneInput)
    expect(completedResult.registry.lanes[LANE_ID]?.state).toBe('completed')
    expect(completedResult.report.integrations).toHaveLength(1)
    expect(completedResult.report.integrations[0]).toMatchObject({
      integrationId: 'integrate-1',
      status: 'completed',
      credited: true,
      actionSelected: false,
    })
    expect(completedResult.report.actions).toEqual([])
    const repeated = recoverExecution({ ...doneInput, registry: completedResult.registry })
    expect(repeated.registry).toBe(completedResult.registry)
    expect(repeated.report.actions).toEqual([])

    const failed: IntegrationEvidence = {
      ...runningIntegration,
      status: 'failed',
      attempts: 1,
      maxAttempts: 3,
    }
    const retry = recoverExecution(
      recoverInput(state, {
        authorization: validAuthorization({ completion: 'archive' }),
        runtime: [exitedObservation()],
        reports: { [ATTEMPT_ID]: completeReport },
        reviews: [baseReview],
        integrations: [failed],
      }),
    )
    expect(retry.report.actions).toContainEqual({
      kind: 'integration',
      executionId: EXECUTION_ID,
      integrationId: 'integrate-1',
      mode: 'retry',
      target: 'main',
      inputDigests: ['head-2'],
      generation: GENERATION,
    })
    const exhausted = recoverExecution(
      recoverInput(state, {
        authorization: validAuthorization({ completion: 'archive' }),
        runtime: [exitedObservation()],
        reports: { [ATTEMPT_ID]: completeReport },
        reviews: [baseReview],
        integrations: [{ ...failed, attempts: 3 }],
      }),
    )
    expect(exhausted.report.actions).toEqual([])
    expect(blockersOf(exhausted.report)).toContain('integration_retry_budget_exhausted')

    const unverified = recoverExecution(
      recoverInput(state, {
        authorization: validAuthorization({ completion: 'archive' }),
        runtime: [exitedObservation()],
        reports: { [ATTEMPT_ID]: completeReport },
        reviews: [baseReview],
        integrations: [{ ...completed, verified: false }],
      }),
    )
    expect(unverified.registry.lanes[LANE_ID]?.state).toBe('awaiting_integration')
    expect(unverified.report.integrations[0]?.credited).toBe(false)
    expect(blockersOf(unverified.report)).toContain('integration_unverified')
  })

  it('blocks recovery on invalid authorization, stale generations and stale fingerprints', () => {
    const lane = laneFixture()
    const attempt = attemptFixture()
    const state = makeState({
      lanes: [lane],
      assignments: [attempt],
      summary: { nextAssessmentAt: 50_000 },
    })
    const invalid = recoverExecution(
      recoverInput(state, {
        authorization: validAuthorization({ valid: false, reason: 'owner withdrew' }),
        runtime: [exitedObservation()],
        assessment: {
          recoveryTrigger: {
            triggerId: 'recovery-1',
            executionId: EXECUTION_ID,
            kind: 'recovery',
            observedAt: 1_000,
            scopeRevision: 1,
          },
        },
      }),
    )
    expect(invalid.report.executionState).toBe('blocked')
    expect(invalid.report.actions).toEqual([])
    expect(invalid.report.authorizationValid).toBe(false)
    expect(invalid.registry.executions[EXECUTION_ID]).toMatchObject({
      state: 'blocked',
      nextAssessmentAt: null,
    })
    expect(invalid.registry.triggers[EXECUTION_ID]).toBeUndefined()
    expect(invalid.report.assessment.nextAssessmentAt).toBeNull()
    expect(blockersOf(invalid.report)).toContain('authorization_invalid')

    const mismatched = recoverExecution(
      recoverInput(state, { authorization: validAuthorization({ rootSessionId: 'foreign' }) }),
    )
    expect(mismatched.report.authorizationValid).toBe(false)
    expect(mismatched.report.actions).toEqual([])

    const staleGeneration = recoverExecution(
      recoverInput(
        makeState({
          lanes: [lane],
          assignments: [attemptFixture({ generation: GENERATION - 1 })],
        }),
        { runtime: [exitedObservation()] },
      ),
    )
    expect(staleGeneration.report.actions).toEqual([])
    expect(staleGeneration.registry.lanes[LANE_ID]?.state).toBe('recovering')
    expect(staleGeneration.report.assignments[0]).toMatchObject({
      status: 'uncertain',
      released: false,
    })
    expect(blockersOf(staleGeneration.report)).toContain('generation_stale')

    const staleFingerprint = recoverExecution(
      recoverInput(
        makeState({
          lanes: [lane],
          assignments: [attemptFixture({ fingerprint: 'fp-old' })],
        }),
        { runtime: [exitedObservation({ fingerprint: 'fp-old' })] },
      ),
    )
    expect(staleFingerprint.report.actions).toEqual([])
    expect(staleFingerprint.registry.lanes[LANE_ID]?.state).toBe('recovering')
    expect(staleFingerprint.report.assignments[0]).toMatchObject({
      status: 'uncertain',
      released: false,
    })
    expect(blockersOf(staleFingerprint.report)).toContain('fingerprint_stale')

    const sequential = recoverExecution(
      recoverInput(
        makeState({
          lanes: [lane],
          assignments: [attempt],
          auth: authRecord({ parallel: false }),
        }),
        {
          authorization: validAuthorization({ parallel: false }),
          runtime: [exitedObservation()],
        },
      ),
    )
    expect(sequential.report.actions).toEqual([])
    expect(sequential.registry.lanes[LANE_ID]?.state).toBe('blocked')
    expect(blockersOf(sequential.report)).toContain('delegation_restricted')
  })

  it('refuses duplicate writers for one lane or a shared worktree', () => {
    const first = attemptFixture()
    const second = attemptFixture({
      assignmentId: 'assign-2',
      childId: 'child-2',
      runId: 'run-2',
      startedAt: 150,
      confirmedAt: 160,
    })
    const sameLaneState = makeState({
      lanes: [laneFixture()],
      assignments: [first, second],
    })
    const sameLane = recoverExecution(
      recoverInput(sameLaneState, {
        runtime: [
          runningObservation(),
          runningObservation({ assignmentId: 'assign-2', childId: 'child-2', runId: 'run-2' }),
        ],
      }),
    )
    expect(sameLane.report.actions).toEqual([])
    expect(sameLane.registry.lanes[LANE_ID]?.state).toBe('recovering')
    expect(blockersOf(sameLane.report)).toContain('duplicate_writer')

    const liveLane = laneFixture({ id: 'auth#1', worktree: WORKTREE })
    const endedLane = laneFixture({
      id: 'auth#2',
      taskCoverage: ['t3'],
      worktree: WORKTREE,
      branch: BRANCH,
    })
    const sharedState = makeState({
      lanes: [liveLane, endedLane],
      assignments: [
        attemptFixture({ assignmentId: 'live-assign', laneId: 'auth#1' }),
        attemptFixture({
          assignmentId: 'ended-assign',
          laneId: 'auth#2',
          childId: 'child-old',
          runId: 'run-old',
          attemptState: 'exited',
          endedAt: 150,
        }),
      ],
    })
    const shared = recoverExecution(
      recoverInput(sharedState, {
        runtime: [runningObservation({ assignmentId: 'live-assign' })],
      }),
    )
    expect(shared.report.actions).toEqual([])
    expect(shared.report.lanes.find((lane) => lane.laneId === 'auth#2')?.state).toBe('blocked')
    expect(blockersOf(shared.report)).toContain('duplicate_writer')

    const twoEnded = makeState({
      lanes: [
        laneFixture({ id: 'auth#1', taskCoverage: ['t1'], worktree: WORKTREE }),
        laneFixture({ id: 'auth#2', taskCoverage: ['t2'], worktree: WORKTREE, branch: BRANCH }),
      ],
      assignments: [
        attemptFixture({
          assignmentId: 'ended-1',
          laneId: 'auth#1',
          childId: 'child-a',
          runId: 'run-a',
          attemptState: 'exited',
          endedAt: 150,
        }),
        attemptFixture({
          assignmentId: 'ended-2',
          laneId: 'auth#2',
          childId: 'child-b',
          runId: 'run-b',
          attemptState: 'exited',
          endedAt: 150,
        }),
      ],
    })
    const queued = recoverExecution(recoverInput(twoEnded))
    expect(queued.report.actions).toHaveLength(1)
    expect(queued.report.actions[0]).toMatchObject({ kind: 'replace_worker', laneId: 'auth#1' })
    expect(queued.report.lanes.find((lane) => lane.laneId === 'auth#2')?.state).toBe('blocked')
    expect(blockersOf(queued.report)).toContain('duplicate_writer')
  })

  it('bounds recovery retries and still recovers independent lanes', () => {
    const attempts: AssignmentAttempt[] = Array.from(
      { length: DEFAULT_MAX_RECOVERY_ATTEMPTS + 1 },
      (_, index) =>
        attemptFixture({
          assignmentId: `assign-${index + 1}`,
          childId: `child-${index + 1}`,
          runId: `run-${index + 1}`,
          attemptState: 'exited',
          endedAt: 200 + index,
          failure: 'context exhausted',
          startedAt: 100 + index,
          confirmedAt: 120 + index,
        }),
    )
    const exhaustedLane = laneFixture({ id: 'auth#1' })
    const independentLane = laneFixture({
      id: 'auth#2',
      taskCoverage: ['t3'],
      worktree: '/worktrees/wt-auth-2',
      branch: 'lane/auth/2',
    })
    const state = makeState({
      lanes: [exhaustedLane, independentLane],
      assignments: [
        ...attempts,
        attemptFixture({
          assignmentId: 'independent',
          laneId: 'auth#2',
          childId: 'child-independent',
          runId: 'run-independent',
          attemptState: 'exited',
          endedAt: 300,
          root: '/worktrees/wt-auth-2',
        }),
      ],
    })
    const result = recoverExecution(
      recoverInput(state, {
        worktrees: {
          [WORKTREE]: verifiedWorktree(),
          '/worktrees/wt-auth-2': verifiedWorktree({
            root: '/worktrees/wt-auth-2',
            branch: 'lane/auth/2',
            head: 'head-3',
          }),
        },
      }),
    )
    expect(result.report.actions).toHaveLength(1)
    expect(result.report.actions[0]).toMatchObject({
      kind: 'replace_worker',
      laneId: 'auth#2',
    })
    expect(result.report.lanes.find((lane) => lane.laneId === 'auth#1')).toMatchObject({
      state: 'blocked',
      nextAction: 'blocked',
    })
    expect(result.report.lanes.find((lane) => lane.laneId === 'auth#1')?.worktree).toBe(WORKTREE)
    expect(blockersOf(result.report)).toContain('recovery_budget_exhausted')
  })

  it('reconciles assessment obligations without resetting triggers and preserves deadlines', async () => {
    const oldTrigger: AssessmentTrigger = {
      triggerId: 'intake-1',
      executionId: EXECUTION_ID,
      kind: 'intake',
      observedAt: 100,
      scopeRevision: 1,
    }
    const recoveryTrigger: AssessmentTrigger = {
      triggerId: 'recovery-1',
      executionId: EXECUTION_ID,
      kind: 'recovery',
      observedAt: 1_000,
      scopeRevision: 1,
    }
    const lane = laneFixture()
    const state = makeState({
      lanes: [lane],
      assignments: [attemptFixture()],
      summary: { nextAssessmentAt: 900_000 },
      triggers: { [EXECUTION_ID]: [oldTrigger] },
    })
    const input = recoverInput(state, {
      now: 100_000,
      runtime: [runningObservation()],
      assessment: { recoveryTrigger },
    })
    const first = recoverExecution(input)
    expect(first.report.assessment.pendingTriggerIds).toEqual(['intake-1', 'recovery-1'])
    expect(first.report.assessment).toMatchObject({
      oldestObservedAt: 100,
      overdue: true,
      overdueSince: 60_100,
      nextAssessmentAt: 900_000,
      recoveryTriggerAdded: true,
    })
    expect(first.registry.triggers[EXECUTION_ID]).toEqual([oldTrigger, recoveryTrigger])
    expect(first.registry.executions[EXECUTION_ID]?.assessmentsDue).toEqual([
      oldTrigger,
      recoveryTrigger,
    ])
    const milestoneService = createInMemoryExecutionService({
      config: { enabled: true, maxWriteLanes: 8, assessmentIntervalSeconds: 900 },
      resolver: {} as ScopeResolver,
      state: first.registry,
      hooks: { now: () => 2_000 },
    })
    const milestone = await milestoneService.recordMilestone(EXECUTION_ID, 'turn_close', 2_000)
    expect(milestone.ok).toBe(true)
    const persisted = JSON.parse(
      JSON.stringify(milestoneService.snapshotState()),
    ) as ExecutionRegistryState
    expect(persisted.triggers[EXECUTION_ID]?.map((trigger) => trigger.kind)).toEqual([
      'intake',
      'recovery',
      'turn_close',
    ])
    expect(persisted.executions[EXECUTION_ID]?.assessmentsDue).toEqual(
      persisted.triggers[EXECUTION_ID],
    )
    const reread = recoverExecution({ ...input, registry: persisted })
    expect(reread.report.assessment.recoveryTriggerAdded).toBe(false)
    expect(reread.registry.triggers[EXECUTION_ID]?.map((trigger) => trigger.kind)).toEqual([
      'intake',
      'recovery',
      'turn_close',
    ])
    expect(reread.registry.executions[EXECUTION_ID]?.assessmentsDue).toEqual(
      persisted.triggers[EXECUTION_ID],
    )
    const second = recoverExecution({ ...input, registry: first.registry })
    expect(second.registry).toBe(first.registry)
    expect(second.report.assessment.recoveryTriggerAdded).toBe(false)
    expect(second.report.assessment.oldestObservedAt).toBe(100)

    const coveredAssessment: AssessmentResult = {
      assessmentId: 'assessment-1',
      triggerIds: ['intake-1'],
      scopeRevision: 1,
      inputDigest: 'input-digest-1',
      coveredObligations: ['outcome-auth'],
      proposedPartitions: [],
      retainedConstraints: [],
      alternatives: [],
      bottlenecks: [],
      actions: [],
      releaseConditions: [],
      uncovered: [],
      nextReviewAt: null,
    }
    const covered = reconcileAssessmentObligations({
      executionId: EXECUTION_ID,
      scopeRevision: 1,
      triggers: [oldTrigger],
      assessments: [coveredAssessment],
      active: true,
      now: 50_000,
      nextAssessmentAt: 900_000,
      currentInputDigest: 'input-digest-1',
    })
    expect(covered.pending).toEqual([])
    expect(covered.summary.overdue).toBe(false)
    expect(covered.summary.nextAssessmentAt).toBe(900_000)

    const staleDigest = reconcileAssessmentObligations({
      executionId: EXECUTION_ID,
      scopeRevision: 1,
      triggers: [oldTrigger],
      assessments: [coveredAssessment],
      active: true,
      now: 70_000,
      nextAssessmentAt: 900_000,
      currentInputDigest: 'input-digest-2',
    })
    expect(staleDigest.summary.pendingTriggerIds).toEqual(['intake-1'])
    expect(staleDigest.summary.overdue).toBe(true)

    const staleScope = reconcileAssessmentObligations({
      executionId: EXECUTION_ID,
      scopeRevision: 2,
      triggers: [oldTrigger],
      assessments: [coveredAssessment],
      active: true,
      now: 70_000,
      nextAssessmentAt: 900_000,
    })
    expect(staleScope.summary.pendingTriggerIds).toEqual([])

    const stopped = reconcileAssessmentObligations({
      executionId: EXECUTION_ID,
      scopeRevision: 1,
      triggers: [oldTrigger],
      assessments: [],
      active: false,
      now: 70_000,
      nextAssessmentAt: 900_000,
    })
    expect(stopped.summary.nextAssessmentAt).toBeNull()
    expect(stopped.summary.overdue).toBe(false)
  })

  it('clears a stale assessment deadline after terminal completion without reopening work', () => {
    const state = makeState({
      lanes: [laneFixture({ state: 'completed' })],
      assignments: [attemptFixture({ attemptState: 'exited', endedAt: 200 })],
      summary: { state: 'completed', nextAssessmentAt: 1_000, assessmentsDue: [] },
    })
    const result = recoverExecution(
      recoverInput(state, {
        runtime: [exitedObservation()],
        assessment: {
          recoveryTrigger: {
            triggerId: 'recovery-terminal',
            executionId: EXECUTION_ID,
            kind: 'recovery',
            observedAt: 1_000,
            scopeRevision: 1,
          },
        },
      }),
    )
    expect(result.registry.executions[EXECUTION_ID]).toMatchObject({
      state: 'completed',
      nextAssessmentAt: null,
    })
    expect(result.registry.triggers[EXECUTION_ID]).toBeUndefined()
    expect(result.report.actions).toEqual([])
    expect(result.report.handoffs).toEqual([])
    expect(result.report.assessment.nextAssessmentAt).toBeNull()
    expect(result.report.executionState).toBe('completed')
  })

  it('invalidates stale capacity waits and preserves verified waits', () => {
    const waitingLane = laneFixture({ state: 'capacity_wait' })
    const idleLane = laneFixture({
      id: 'auth#2',
      state: 'ready',
      worktree: '/worktrees/wt-auth-2',
      branch: 'lane/auth/2',
    })
    const validFingerprint = FINGERPRINT
    const staleFingerprintValue = 'fp-stale'
    const validWait: CapacityWait = {
      laneId: waitingLane.id,
      executionId: EXECUTION_ID,
      scopeRevision: 1,
      ownerSessionId: ROOT_SESSION,
      workspaceId: 'workspace-1',
      fingerprint: validFingerprint,
      mode: 'write',
      requiredResource: 'writing',
      effectiveLimit: 8,
      occupyingReservationIds: ['reservation-1'],
      firstWaitingAt: 100,
      releaseCondition: 'writing capacity becomes available',
    }
    const staleWait: CapacityWait = {
      ...validWait,
      laneId: idleLane.id,
      fingerprint: staleFingerprintValue,
    }
    const state = makeState({
      lanes: [waitingLane, idleLane],
      waits: { valid: validWait, stale: staleWait },
    })
    const result = recoverExecution(recoverInput(state))
    expect(result.registry.waits).toEqual({ valid: validWait })
    expect(result.report.invalidatedWaits).toEqual(['stale'])
    expect(result.registry.lanes[waitingLane.id]?.state).toBe('capacity_wait')
  })

  it('drives lead obligations only through a verified eligible parent and never duplicates a turn', () => {
    const state = makeState({
      lanes: [laneFixture()],
      assignments: [attemptFixture({ attemptState: 'exited', endedAt: 200 })],
    })
    const obligation: LeadObligation = {
      obligationId: 'lead-tick-1',
      executionId: EXECUTION_ID,
      kind: 'task_tick',
      state: 'pending',
      laneId: LANE_ID,
    }
    const absent = recoverExecution(
      recoverInput(state, {
        runtime: [exitedObservation()],
        reviews: [passReview()],
        leadObligations: [obligation],
      }),
    )
    expect(absent.report.actions.filter((action) => action.kind === 'lead')).toEqual([])
    expect(absent.report.obligations[0]).toMatchObject({
      obligationId: 'lead-tick-1',
      driven: false,
    })
    expect(blockersOf(absent.report)).toContain('parent_unavailable')
    expect(absent.report.parent).toMatchObject({ identityVerified: false, deliverable: false })

    const wrongParent: ParentObservation = {
      rootSessionId: 'other-root',
      state: 'idle',
      identityVerified: true,
    }
    const mismatched = recoverExecution(
      recoverInput(state, {
        runtime: [exitedObservation()],
        parent: wrongParent,
        leadObligations: [obligation],
      }),
    )
    expect(mismatched.report.actions.filter((action) => action.kind === 'lead')).toEqual([])
    expect(blockersOf(mismatched.report)).toContain('parent_identity_unverified')

    const offline: ParentObservation = {
      rootSessionId: ROOT_SESSION,
      state: 'offline',
      identityVerified: true,
      restoration: 'available',
    }
    const secondObligation: LeadObligation = {
      ...obligation,
      obligationId: 'lead-tick-2',
      kind: 'handoff_verification',
    }
    const restoring = recoverExecution(
      recoverInput(state, {
        runtime: [exitedObservation()],
        parent: offline,
        leadObligations: [obligation, secondObligation],
      }),
    )
    const restoreActions = restoring.report.actions.filter((action) => action.kind === 'lead')
    expect(restoreActions).toEqual([
      {
        kind: 'lead',
        executionId: EXECUTION_ID,
        obligationId: 'lead-tick-1',
        mode: 'restore',
        rootSessionId: ROOT_SESSION,
        generation: GENERATION,
      },
    ])
    expect(
      restoring.report.obligations.find((entry) => entry.obligationId === 'lead-tick-2'),
    ).toMatchObject({
      driven: false,
    })

    const idleParent: ParentObservation = {
      rootSessionId: ROOT_SESSION,
      state: 'idle',
      identityVerified: true,
      continuationAllowed: true,
    }
    const delivered = recoverExecution(
      recoverInput(state, {
        runtime: [exitedObservation()],
        parent: idleParent,
        leadObligations: [obligation],
      }),
    )
    expect(delivered.report.actions.filter((action) => action.kind === 'lead')).toEqual([
      {
        kind: 'lead',
        executionId: EXECUTION_ID,
        obligationId: 'lead-tick-1',
        mode: 'deliver',
        rootSessionId: ROOT_SESSION,
        generation: GENERATION,
      },
    ])

    for (const settledState of ['delivering', 'accepted', 'completed', 'blocked'] as const) {
      const settled = recoverExecution(
        recoverInput(state, {
          runtime: [exitedObservation()],
          parent: idleParent,
          leadObligations: [{ ...obligation, state: settledState }],
        }),
      )
      expect(settled.report.actions.filter((action) => action.kind === 'lead')).toEqual([])
      if (settledState === 'delivering') {
        expect(blockersOf(settled.report)).toContain('lead_delivery_uncertain')
      } else if (settledState === 'accepted' || settledState === 'completed') {
        expect(blockersOf(settled.report)).not.toContain('lead_delivery_uncertain')
      }
    }

    const busy = recoverExecution(
      recoverInput(state, {
        runtime: [exitedObservation()],
        parent: { ...idleParent, activeTurn: true },
        leadObligations: [obligation],
      }),
    )
    expect(busy.report.actions.filter((action) => action.kind === 'lead')).toEqual([])
    expect(busy.report.obligations[0]?.reason).toContain('active turn')

    const withheld = recoverExecution(
      recoverInput(state, {
        runtime: [exitedObservation()],
        parent: {
          ...idleParent,
          continuationAllowed: false,
          continuationReason: 'goal round budget exhausted',
        },
        leadObligations: [obligation],
      }),
    )
    expect(withheld.report.actions.filter((action) => action.kind === 'lead')).toEqual([])
    expect(blockersOf(withheld.report)).toContain('continuation_withheld')

    const exhausted = recoverExecution(
      recoverInput(state, {
        runtime: [exitedObservation()],
        parent: idleParent,
        leadObligations: [{ ...obligation, attempts: 3, maxAttempts: 3 }],
      }),
    )
    expect(exhausted.report.actions.filter((action) => action.kind === 'lead')).toEqual([])
    expect(exhausted.report.obligations[0]).toMatchObject({ state: 'blocked', driven: false })
    expect(blockersOf(exhausted.report)).toContain('lead_retry_budget_exhausted')

    const restored = recoverExecution(
      recoverInput(state, {
        runtime: [exitedObservation()],
        parent: {
          rootSessionId: ROOT_SESSION,
          state: 'offline',
          identityVerified: true,
          restoration: 'restored',
        },
        leadObligations: [{ ...obligation, state: 'failed', attempts: 1, maxAttempts: 3 }],
      }),
    )
    expect(restored.report.actions.filter((action) => action.kind === 'lead')).toEqual([
      expect.objectContaining({ obligationId: 'lead-tick-1', mode: 'deliver' }),
    ])

    const restorationFailed = recoverExecution(
      recoverInput(state, {
        runtime: [exitedObservation()],
        parent: {
          rootSessionId: ROOT_SESSION,
          state: 'offline',
          identityVerified: true,
          restoration: 'failed',
        },
        leadObligations: [obligation],
      }),
    )
    expect(restorationFailed.report.actions.filter((action) => action.kind === 'lead')).toEqual([])
    expect(blockersOf(restorationFailed.report)).toContain('parent_restoration_failed')
  })

  it('keeps a newer attempt reserved when a previous attempt exits late', () => {
    const original = attemptFixture({
      assignmentId: 'assign-1',
      attemptState: 'exited',
      endedAt: 200,
      failure: 'context exhausted',
    })
    const successors: AssignmentAttempt[] = [
      attemptFixture({
        assignmentId: 'assign-2',
        attemptState: 'submitted',
        childId: undefined,
        runId: undefined,
        startedAt: 1_000,
        confirmedAt: undefined,
        endedAt: undefined,
        failure: undefined,
      }),
      attemptFixture({
        assignmentId: 'assign-2',
        kind: 'cold_resume',
        attemptState: 'accepted',
        childId: undefined,
        runId: undefined,
        startedAt: 1_000,
        confirmedAt: undefined,
        endedAt: undefined,
        failure: undefined,
      }),
    ]
    for (const successor of successors) {
      const lane = laneFixture({ state: 'recovering' })
      const state = makeState({
        lanes: [lane],
        assignments: [original, successor],
      })
      const lateExit = exitedObservation({
        assignmentId: undefined,
        childId: original.childId,
        runId: original.runId,
        endedAt: 200,
      })
      const result = recoverExecution(recoverInput(state, { runtime: [lateExit], reviews: [] }))
      expect(result.registry.assignments['assign-2']?.attemptState).toBe(successor.attemptState)
      expect(
        result.report.assignments.find((entry) => entry.assignmentId === 'assign-2'),
      ).toMatchObject({ status: 'uncertain', released: false })
      expect(result.report.actions).toEqual([])
      expect(activeAttemptForLane(result.registry, EXECUTION_ID, LANE_ID)?.assignmentId).toBe(
        'assign-2',
      )

      const ambiguousExit = exitedObservation({
        assignmentId: undefined,
        childId: undefined,
        runId: undefined,
        endedAt: 1_200,
      })
      const ambiguous = recoverExecution(
        recoverInput(state, { runtime: [ambiguousExit], reviews: [] }),
      )
      expect(ambiguous.registry.assignments['assign-2']?.attemptState).toBe(successor.attemptState)
      expect(ambiguous.report.actions).toEqual([])
      expect(activeAttemptForLane(ambiguous.registry, EXECUTION_ID, LANE_ID)?.assignmentId).toBe(
        'assign-2',
      )
    }
  })

  it('keeps a reused child reserved when an incomplete old exit cannot name the current attempt', () => {
    const successors = ['submitted', 'accepted'] as const
    for (const attemptState of successors) {
      for (const startedAt of [100, undefined]) {
        const original = attemptFixture({
          assignmentId: 'assign-1',
          attemptState: 'exited',
          endedAt: 200,
        })
        const lane = laneFixture({ state: 'recovering' })
        const successor = attemptFixture({
          assignmentId: 'assign-2',
          kind: 'cold_resume',
          attemptState,
          childId: 'child-1',
          runId: undefined,
          startedAt: 1_000,
          confirmedAt: undefined,
          endedAt: undefined,
          failure: undefined,
        })
        const state = makeState({ lanes: [lane], assignments: [original, successor] })
        const staleExit = exitedObservation({
          assignmentId: undefined,
          childId: 'child-1',
          runId: undefined,
          endedAt: undefined,
          ...(startedAt === undefined ? { startedAt: undefined } : { startedAt }),
        })
        const result = recoverExecution(recoverInput(state, { runtime: [staleExit], reviews: [] }))
        expect(result.registry.assignments['assign-2']?.attemptState).toBe(attemptState)
        expect(
          result.report.assignments.find((entry) => entry.assignmentId === 'assign-2'),
        ).toMatchObject({ status: 'uncertain', released: false })
        expect(result.report.actions).toEqual([])
        expect(activeAttemptForLane(result.registry, EXECUTION_ID, LANE_ID)?.assignmentId).toBe(
          'assign-2',
        )
      }
    }
  })

  it('requires acceptance of the new attempt before confirming a continuation', () => {
    const lane = laneFixture({ state: 'running' })
    const attempt = attemptFixture({
      kind: 'continuation',
      attemptState: 'accepted',
      confirmedAt: undefined,
    })
    const state = makeState({ lanes: [lane], assignments: [attempt] })
    for (const runtime of [
      runningObservation({ assignmentId: undefined, accepted: undefined }),
      runningObservation({ assignmentId: undefined, accepted: true }),
    ]) {
      const withheld = recoverExecution(recoverInput(state, { runtime: [runtime] }))
      expect(withheld.registry.assignments[ATTEMPT_ID]?.attemptState).toBe('accepted')
      expect(withheld.report.assignments[0]).toMatchObject({
        status: 'uncertain',
        released: false,
      })
      expect(withheld.registry.lanes[LANE_ID]?.state).toBe('recovering')
      expect(withheld.report.actions).toEqual([])
    }
    const accepted = recoverExecution(
      recoverInput(state, {
        runtime: [runningObservation({ assignmentId: ATTEMPT_ID, accepted: true })],
      }),
    )
    expect(accepted.registry.assignments[ATTEMPT_ID]?.attemptState).toBe('confirmed')
    expect(accepted.report.assignments[0]).toMatchObject({ status: 'live', released: false })
    expect(accepted.registry.lanes[LANE_ID]?.state).toBe('running')
  })

  it('keeps active attempts reserved when generation, fingerprint or root is stale', () => {
    const cases: Array<{
      readonly label: string
      readonly attempt: AssignmentAttempt
      readonly runtime: RuntimeChildObservation[]
      readonly blocker: string
    }> = [
      {
        label: 'generation',
        attempt: attemptFixture({
          attemptState: 'submitted',
          generation: GENERATION - 1,
          confirmedAt: undefined,
        }),
        runtime: [runningObservation()],
        blocker: 'generation_stale',
      },
      {
        label: 'fingerprint',
        attempt: attemptFixture({
          attemptState: 'submitted',
          fingerprint: 'fp-old',
          confirmedAt: undefined,
        }),
        runtime: [runningObservation({ fingerprint: 'fp-old' })],
        blocker: 'fingerprint_stale',
      },
      {
        label: 'root',
        attempt: attemptFixture({
          attemptState: 'submitted',
          root: '/worktrees/wt-other',
          confirmedAt: undefined,
        }),
        runtime: [runningObservation({ root: '/worktrees/wt-other' })],
        blocker: 'worktree_unverified',
      },
    ]
    for (const testCase of cases) {
      const state = makeState({
        lanes: [laneFixture({ state: 'running' })],
        assignments: [testCase.attempt],
      })
      const result = recoverExecution(recoverInput(state, { runtime: testCase.runtime }))
      expect(result.registry.assignments[ATTEMPT_ID]?.attemptState, testCase.label).toBe(
        'submitted',
      )
      expect(result.report.assignments[0], testCase.label).toMatchObject({
        status: 'uncertain',
        released: false,
      })
      expect(result.registry.lanes[LANE_ID]?.state, testCase.label).toBe('recovering')
      expect(result.report.actions, testCase.label).toEqual([])
      expect(blockersOf(result.report), testCase.label).toContain(testCase.blocker)
    }
  })

  it('rejects a worktree observation whose canonical root differs from the reserved root', () => {
    const state = makeState({
      lanes: [laneFixture()],
      assignments: [attemptFixture()],
      summary: { completion: 'archive' },
    })
    const result = recoverExecution(
      recoverInput(state, {
        runtime: [exitedObservation()],
        worktrees: {
          [WORKTREE]: verifiedWorktree({ root: '/worktrees/wt-other' }),
        },
      }),
    )
    expect(result.report.actions).toEqual([])
    expect(result.report.handoffs).toEqual([])
    expect(result.registry.lanes[LANE_ID]?.state).toBe('blocked')
    expect(blockersOf(result.report)).toContain('worktree_unverified')
    expect(result.report.preservedWorktrees).toContain(WORKTREE)
  })

  it('replaces a standalone task worker without a confirmed completion result', () => {
    const lane = laneFixture({ kind: 'adhoc', taskCoverage: [], state: 'running' })
    const attempt = attemptFixture({
      attemptState: 'exited',
      endedAt: 200,
      failure: 'context exhausted',
    })
    const state = makeState({ lanes: [lane], assignments: [attempt] })
    const result = recoverExecution(
      recoverInput(state, {
        runtime: [exitedObservation({ contextExhausted: true })],
        worktrees: {
          [WORKTREE]: verifiedWorktree({ dirtyPaths: ['src/wip.ts'] }),
        },
        reports: {},
        reviews: [],
      }),
    )
    expect(result.report.actions).toContainEqual(
      expect.objectContaining({ kind: 'replace_worker', laneId: LANE_ID }),
    )
    expect(result.registry.lanes[LANE_ID]?.state).toBe('recovering')
    expect(result.report.lanes[0]).toMatchObject({
      state: 'recovering',
      dirtyPaths: ['src/wip.ts'],
      nextAction: 'replace_worker',
    })

    const complete = recoverExecution(
      recoverInput(state, {
        runtime: [exitedObservation({ contextExhausted: undefined })],
        reports: {
          [ATTEMPT_ID]: {
            assignmentId: ATTEMPT_ID,
            verified: true,
            head: 'head-2',
            remainingTaskIds: [],
          },
        },
        reviews: [],
      }),
    )
    expect(complete.report.actions).toEqual([])
    expect(complete.registry.lanes[LANE_ID]?.state).toBe('awaiting_review')
  })

  it('credits completed integration only for current lane inputs and target', () => {
    const lane = laneFixture()
    const attempt = attemptFixture()
    const auth = authRecord({ completion: 'archive' })
    const state = makeState({
      lanes: [lane],
      assignments: [attempt],
      auth,
      summary: { completion: 'archive' },
    })
    const baseReview = passReview()
    const completeReport: WorkerReportObservation = {
      assignmentId: ATTEMPT_ID,
      verified: true,
      head: 'head-2',
      completedTaskIds: ['t1', 't2'],
    }
    const running: IntegrationEvidence = {
      integrationId: 'integrate-1',
      target: 'main',
      laneIds: [LANE_ID],
      inputDigests: ['head-2'],
      status: 'running',
      verified: true,
      attempts: 2,
    }
    const oldCompleted: IntegrationEvidence = {
      integrationId: 'integrate-0',
      target: 'main',
      laneIds: [LANE_ID],
      inputDigests: ['head-1'],
      status: 'completed',
      verified: true,
      attempts: 1,
      resultRevision: 'integrated-old',
    }
    const run = (integrations: readonly IntegrationEvidence[]) =>
      recoverExecution(
        recoverInput(state, {
          authorization: validAuthorization({ completion: 'archive' }),
          runtime: [exitedObservation()],
          reports: { [ATTEMPT_ID]: completeReport },
          reviews: [baseReview],
          integrations,
        }),
      )

    const joint = run([oldCompleted, running])
    expect(joint.registry.lanes[LANE_ID]?.state).toBe('awaiting_integration')
    expect(joint.report.integrations).toHaveLength(2)
    expect(
      joint.report.integrations.find((entry) => entry.integrationId === 'integrate-0'),
    ).toMatchObject({ status: 'completed', credited: false })
    expect(
      joint.report.integrations.find((entry) => entry.integrationId === 'integrate-1'),
    ).toMatchObject({ status: 'running', credited: false, actionSelected: false })

    const wrongTarget = run([
      { ...oldCompleted, target: 'release', inputDigests: ['head-2'] },
      running,
    ])
    expect(wrongTarget.registry.lanes[LANE_ID]?.state).toBe('awaiting_integration')
    expect(wrongTarget.report.integrations[0]?.credited).toBe(false)

    const currentCompleted: IntegrationEvidence = {
      ...running,
      status: 'completed',
      resultRevision: 'integrated-new',
    }
    const done = run([oldCompleted, currentCompleted])
    expect(done.registry.lanes[LANE_ID]?.state).toBe('completed')
    expect(
      done.report.integrations.find((entry) => entry.integrationId === 'integrate-0')?.credited,
    ).toBe(false)
    expect(
      done.report.integrations.find((entry) => entry.integrationId === 'integrate-1')?.credited,
    ).toBe(true)
  })

  it('does not let historical per-lane integrations close an unfinished shared integration', () => {
    const alphaLane = laneFixture({
      id: 'auth#1',
      taskCoverage: ['t1'],
      paths: ['packages/plugin-auth/'],
    })
    const betaLane = laneFixture({
      id: 'auth#2',
      taskCoverage: ['t2'],
      paths: ['packages/plugin-beta/'],
      fingerprint: 'fp-lane-2',
      worktree: '/worktrees/wt-auth-2',
      branch: 'lane/auth/2',
    })
    const alphaAttempt = attemptFixture()
    const betaAttempt = attemptFixture({
      assignmentId: 'assign-2',
      laneId: 'auth#2',
      childId: 'child-2',
      runId: 'run-2',
      root: '/worktrees/wt-auth-2',
      fingerprint: 'fp-lane-2',
      tag: 'lane-tag: auth#2',
    })
    const state = makeState({
      lanes: [alphaLane, betaLane],
      assignments: [alphaAttempt, betaAttempt],
      auth: authRecord({ completion: 'archive' }),
      summary: {
        completion: 'archive',
        units: [
          { id: 'auth', change: 'auth', tasks: ['t1', 't2'], paths: ['packages/plugin-auth/'] },
        ],
      },
    })
    const shared: IntegrationEvidence = {
      integrationId: 'integrate-shared',
      target: 'main',
      laneIds: ['auth#1', 'auth#2'],
      inputDigests: ['head-2', 'head-b'],
      status: 'running',
      verified: true,
      attempts: 1,
    }
    const historical: IntegrationEvidence[] = [
      {
        integrationId: 'integrate-alpha',
        target: 'main',
        laneIds: ['auth#1'],
        inputDigests: ['head-2'],
        status: 'completed',
        verified: true,
        resultRevision: 'integrated-alpha',
      },
      {
        integrationId: 'integrate-beta',
        target: 'main',
        laneIds: ['auth#2'],
        inputDigests: ['head-b'],
        status: 'completed',
        verified: true,
        resultRevision: 'integrated-beta',
      },
    ]
    const run = (integrations: readonly IntegrationEvidence[]) =>
      recoverExecution(
        recoverInput(state, {
          authorization: validAuthorization({ completion: 'archive' }),
          runtime: [
            exitedObservation(),
            exitedObservation({
              assignmentId: 'assign-2',
              childId: 'child-2',
              runId: 'run-2',
              tag: 'lane-tag: auth#2',
              fingerprint: 'fp-lane-2',
              root: '/worktrees/wt-auth-2',
            }),
          ],
          worktrees: {
            [WORKTREE]: verifiedWorktree({ head: 'head-2' }),
            '/worktrees/wt-auth-2': verifiedWorktree({
              root: '/worktrees/wt-auth-2',
              branch: 'lane/auth/2',
              head: 'head-b',
            }),
          },
          reviews: [
            passReview({ laneId: 'auth#1', taskIds: ['t1'], unitId: 'task-review:auth#1' }),
            passReview({
              laneId: 'auth#2',
              taskIds: ['t2'],
              unitId: 'task-review:auth#2',
              reviewedRevision: 'head-b',
              currentRevision: 'head-b',
            }),
          ],
          integrations,
        }),
      )
    const runningOnly = run([shared])
    expect(runningOnly.registry.lanes['auth#1']?.state).toBe('awaiting_integration')
    expect(runningOnly.registry.lanes['auth#2']?.state).toBe('awaiting_integration')
    const withHistory = run([...historical, shared])
    expect(withHistory.registry.lanes['auth#1']?.state).toBe('awaiting_integration')
    expect(withHistory.registry.lanes['auth#2']?.state).toBe('awaiting_integration')
    for (const entry of withHistory.report.integrations.filter((item) =>
      historical.some((history) => history.integrationId === item.integrationId),
    )) {
      expect(entry.credited).toBe(false)
    }
    const partialSettled = run([
      ...historical,
      { ...shared, status: 'failed', attempts: 1, maxAttempts: 3 },
    ])
    expect(partialSettled.registry.lanes['auth#1']?.state).toBe('awaiting_integration')
    expect(partialSettled.registry.lanes['auth#2']?.state).toBe('awaiting_integration')
  })

  it('does not retry a stale integration failure while a later attempt is running', () => {
    const state = makeState({
      lanes: [laneFixture()],
      assignments: [attemptFixture()],
      auth: authRecord({ completion: 'archive' }),
      summary: { completion: 'archive' },
    })
    const completeReport: WorkerReportObservation = {
      assignmentId: ATTEMPT_ID,
      verified: true,
      head: 'head-2',
      completedTaskIds: ['t1', 't2'],
    }
    const failed: IntegrationEvidence = {
      integrationId: 'integrate-1',
      target: 'main',
      laneIds: [LANE_ID],
      inputDigests: ['head-2'],
      status: 'failed',
      verified: true,
      attempts: 1,
      maxAttempts: 3,
    }
    const running: IntegrationEvidence = { ...failed, status: 'running', attempts: 2 }
    const run = (integrations: readonly IntegrationEvidence[]) =>
      recoverExecution(
        recoverInput(state, {
          authorization: validAuthorization({ completion: 'archive' }),
          runtime: [exitedObservation()],
          reports: { [ATTEMPT_ID]: completeReport },
          reviews: [passReview()],
          integrations,
        }),
      )
    for (const integrations of [
      [failed, running],
      [running, failed],
    ]) {
      const result = run(integrations)
      expect(result.report.actions).toEqual([])
      expect(result.report.integrations).toHaveLength(1)
      expect(result.report.integrations[0]).toMatchObject({
        integrationId: 'integrate-1',
        status: 'running',
        credited: false,
        actionSelected: false,
      })
    }
    const sameAttemptRunning: IntegrationEvidence = { ...running, attempts: 1 }
    for (const integrations of [
      [failed, sameAttemptRunning],
      [sameAttemptRunning, failed],
    ]) {
      const result = run(integrations)
      expect(result.report.actions).toEqual([])
      expect(result.report.integrations[0]?.status).toBe('unknown')
      expect(blockersOf(result.report)).toContain('integration_unverified')
    }
  })

  it('withholds pending lead calls in either obligation order when a delivery is unverified', () => {
    const state = makeState({
      lanes: [laneFixture()],
      assignments: [attemptFixture({ attemptState: 'exited', endedAt: 200 })],
    })
    const pending: LeadObligation = {
      obligationId: 'lead-pending',
      executionId: EXECUTION_ID,
      kind: 'task_tick',
      state: 'pending',
      laneId: LANE_ID,
    }
    const delivering: LeadObligation = {
      obligationId: 'lead-delivering',
      executionId: EXECUTION_ID,
      kind: 'task_tick',
      state: 'delivering',
      laneId: LANE_ID,
    }
    const parent: ParentObservation = {
      rootSessionId: ROOT_SESSION,
      state: 'idle',
      identityVerified: true,
      continuationAllowed: true,
    }
    for (const leadObligations of [
      [pending, delivering],
      [delivering, pending],
    ]) {
      const result = recoverExecution(
        recoverInput(state, {
          runtime: [exitedObservation()],
          reviews: [passReview()],
          parent,
          leadObligations,
        }),
      )
      expect(result.report.actions.filter((action) => action.kind === 'lead')).toEqual([])
      expect(blockersOf(result.report)).toContain('lead_delivery_uncertain')
      const pendingRecovery = result.report.obligations.find(
        (entry) => entry.obligationId === 'lead-pending',
      )
      expect(pendingRecovery).toMatchObject({ driven: false })
      expect(pendingRecovery?.reason).toContain('settlement')
    }
  })
})

describe('durable stop and cancellation races', () => {
  function stopFixtureState(): ExecutionRegistryState {
    return makeState({
      lanes: [laneFixture({ state: 'running' })],
      assignments: [attemptFixture()],
      summary: { nextAssessmentAt: 900_000, cancellationGeneration: 0 },
      triggers: {
        [EXECUTION_ID]: [
          {
            triggerId: 'intake-1',
            executionId: EXECUTION_ID,
            kind: 'intake',
            observedAt: 100,
            scopeRevision: 1,
          },
        ],
      },
      assessments: {
        [EXECUTION_ID]: [
          {
            assessmentId: 'assessment-1',
            triggerIds: ['intake-1'],
            scopeRevision: 1,
            inputDigest: 'input-digest-1',
            coveredObligations: ['outcome-auth'],
            proposedPartitions: [],
            retainedConstraints: [],
            alternatives: [],
            bottlenecks: [],
            actions: [],
            releaseConditions: [],
            uncovered: [],
            nextReviewAt: null,
          },
        ],
      },
      bottlenecks: {
        [EXECUTION_ID]: [
          {
            id: 'bottleneck-1',
            cause: 'serialized lanes',
            executionId: EXECUTION_ID,
            affectedLanes: [LANE_ID],
            firstObservedAt: 100,
            owner: 'lead',
            attemptedRemedies: [],
            expectedReleaseCondition: 'split accepted',
            nextReviewAt: 2_000,
          },
        ],
      },
    })
  }

  it('persists stop first, disables admissions, revokes queued work and cancels owned operations', async () => {
    const state = stopFixtureState()
    const initialAdmission = admitOperation(state, EXECUTION_ID, 'dispatch')
    expect(initialAdmission.allowed).toBe(true)
    if (!initialAdmission.allowed) throw new Error('expected admission')
    const queue: QueuedExecutionMessage[] = [
      { messageId: 'exec-msg', executionId: EXECUTION_ID, kind: 'execution' },
      { messageId: 'gate-msg', executionId: EXECUTION_ID, kind: 'gate' },
      { messageId: 'assessment-msg', executionId: EXECUTION_ID, kind: 'assessment' },
      { messageId: 'wake-msg', executionId: EXECUTION_ID, kind: 'wake' },
      { messageId: 'retry-msg', executionId: EXECUTION_ID, kind: 'retry' },
      { messageId: 'handoff-msg', executionId: EXECUTION_ID, kind: 'handoff' },
      { messageId: 'review-msg', executionId: EXECUTION_ID, kind: 'review' },
      { messageId: 'integration-msg', executionId: EXECUTION_ID, kind: 'integration' },
      { messageId: 'foreign-msg', executionId: 'exec-other', kind: 'execution' },
    ]
    const calls: string[] = []
    const cancelled: string[] = []
    let persisted: ExecutionRegistryState | undefined
    const operations: OwnedOperation[] = [
      { operationId: 'assessment-1', executionId: EXECUTION_ID, kind: 'assessment' },
      { operationId: 'handoff-1', executionId: EXECUTION_ID, kind: 'handoff' },
      { operationId: 'integration-1', executionId: EXECUTION_ID, kind: 'integration' },
      { operationId: 'retry-1', executionId: EXECUTION_ID, kind: 'retry' },
      { operationId: 'review-1', executionId: EXECUTION_ID, kind: 'review' },
      { operationId: 'worker-1', executionId: EXECUTION_ID, kind: 'worker' },
      { operationId: 'wake-1', executionId: EXECUTION_ID, kind: 'wake' },
      { operationId: 'foreign-op', executionId: 'exec-other', kind: 'worker' },
    ]
    const deps: StopExecutionDeps = {
      persistStop: (next) => {
        calls.push('persist')
        persisted = next
      },
      revokeQueued: (executionId, generation) => {
        calls.push(`revoke:${generation}`)
        const result = revokeQueuedMessagesFor(queue, executionId)
        queue.splice(0, queue.length, ...result.kept)
        return result.revoked
      },
      ownedOperations: () => {
        calls.push('list')
        return operations
      },
      cancelOperation: (operation, generation) => {
        calls.push(`cancel:${operation.operationId}:${generation}`)
        cancelled.push(operation.operationId)
        return true
      },
    }
    const result = await durableStop(
      state,
      { executionId: EXECUTION_ID, at: 500, reason: 'owner stop' },
      deps,
    )
    if (!result.ok) throw new Error(result.message)
    expect(result).toMatchObject({
      executionState: 'stopped',
      admissionEnabled: false,
      cancellationGeneration: 1,
      cancellationRequested: true,
      repeated: false,
      revokedMessageIds: [
        'exec-msg',
        'gate-msg',
        'assessment-msg',
        'wake-msg',
        'retry-msg',
        'handoff-msg',
        'review-msg',
        'integration-msg',
      ],
      revokedMessagesComplete: true,
      cancellationComplete: true,
      errors: [],
    })
    expect(cancelled).toEqual([
      'assessment-1',
      'handoff-1',
      'integration-1',
      'retry-1',
      'review-1',
      'wake-1',
      'worker-1',
    ])
    expect(calls).toEqual([
      'persist',
      'revoke:1',
      'list',
      'cancel:assessment-1:1',
      'cancel:handoff-1:1',
      'cancel:integration-1:1',
      'cancel:retry-1:1',
      'cancel:review-1:1',
      'cancel:wake-1:1',
      'cancel:worker-1:1',
    ])
    expect(queue.map((message) => message.messageId)).toEqual(['foreign-msg'])
    expect(result.preservedWorktrees).toContain(WORKTREE)
    expect(result.preservedEvidence).toEqual(
      expect.arrayContaining([
        `lane:${LANE_ID}:running`,
        `assignment:${ATTEMPT_ID}:confirmed`,
        'trigger:intake-1',
        'bottleneck:bottleneck-1',
      ]),
    )
    expect(persisted?.executions[EXECUTION_ID]).toMatchObject({
      state: 'stopped',
      cancellationGeneration: 1,
      nextAssessmentAt: null,
    })
    expect(persisted?.stopped[EXECUTION_ID]).toEqual({ generation: 1, at: 500 })
    expect(result.state.lanes[LANE_ID]?.worktree).toBe(WORKTREE)
    expect(result.state.triggers[EXECUTION_ID]).toHaveLength(1)
    expect(result.state.bottlenecks[EXECUTION_ID]).toHaveLength(1)
    expect(state.executions[EXECUTION_ID]?.state).toBe('running')
    expect(state.stopped[EXECUTION_ID]).toBeUndefined()

    expect(isExecutionStopped(result.state, EXECUTION_ID)).toBe(true)
    expect(stoppedGeneration(result.state, EXECUTION_ID)).toBe(1)
    expect(recheckAdmission(result.state, initialAdmission.permit)).toMatchObject({
      allowed: false,
      reason: 'execution_stopped',
      requiresRenewedAuthorization: true,
    })
    for (const kind of [
      'dispatch',
      'assessment',
      'wake',
      'retry',
      'continuation',
      'preparation',
      'handoff',
      'review',
      'integration',
    ] as const) {
      expect(admitOperation(result.state, EXECUTION_ID, kind).allowed, kind).toBe(false)
    }
  })

  it('is idempotent on repeated stop without repeated persistence, revocation or cancellation', async () => {
    const state = stopFixtureState()
    const first = applyDurableStop(state, EXECUTION_ID, 500, 'owner stop')
    if (!first.ok) throw new Error(first.message)
    expect(first.repeated).toBe(false)
    const repeatedTransition = applyDurableStop(first.state, EXECUTION_ID, 600, 'again')
    expect(repeatedTransition).toMatchObject({
      ok: true,
      repeated: true,
      state: first.state,
      record: { executionId: EXECUTION_ID, generation: 1, at: 500 },
    })

    const persistStop = vi.fn()
    const revokeQueued = vi.fn(() => ['should-not-run'])
    const ownedOperations = vi.fn(() => [])
    const cancelOperation = vi.fn()
    const result = await durableStop(
      first.state,
      { executionId: EXECUTION_ID, at: 700, reason: 'again' },
      { persistStop, revokeQueued, ownedOperations, cancelOperation },
    )
    if (!result.ok) throw new Error(result.message)
    expect(result).toMatchObject({
      repeated: true,
      admissionEnabled: false,
      cancellationGeneration: 1,
      cancellationRequested: false,
      revokedMessageIds: [],
      cancellationRequests: [],
      revokedMessagesComplete: false,
      cancellationComplete: false,
    })
    expect(result.errors.length).toBeGreaterThan(0)
    expect(persistStop).not.toHaveBeenCalled()
    expect(revokeQueued).not.toHaveBeenCalled()
    expect(ownedOperations).not.toHaveBeenCalled()
    expect(cancelOperation).not.toHaveBeenCalled()
    expect(result.state).toBe(first.state)
  })

  it('performs no side effects when stop persistence fails', async () => {
    const state = stopFixtureState()
    const revokeQueued = vi.fn(() => [])
    const ownedOperations = vi.fn<() => readonly OwnedOperation[]>(() => [])
    const cancelOperation = vi.fn()
    const result = await durableStop(
      state,
      { executionId: EXECUTION_ID, at: 500 },
      {
        persistStop: () => {
          throw new Error('disk unavailable')
        },
        revokeQueued,
        ownedOperations,
        cancelOperation,
      },
    )
    expect(result).toMatchObject({
      ok: false,
      code: 'STOP_NOT_PERSISTED',
      retryable: true,
    })
    expect(revokeQueued).not.toHaveBeenCalled()
    expect(ownedOperations).not.toHaveBeenCalled()
    expect(cancelOperation).not.toHaveBeenCalled()
    expect(admitOperation(state, EXECUTION_ID, 'dispatch').allowed).toBe(true)
    expect(isExecutionStopped(state, EXECUTION_ID)).toBe(false)
  })

  it('keeps the stop durable and reports failed revocation or cancellation requests', async () => {
    const state = stopFixtureState()
    let persisted: ExecutionRegistryState | undefined
    const result = await durableStop(
      state,
      { executionId: EXECUTION_ID, at: 500 },
      {
        persistStop: (next) => {
          persisted = next
        },
        revokeQueued: () => {
          throw new Error('queue offline')
        },
        ownedOperations: () => [
          { operationId: 'op-ok', executionId: EXECUTION_ID, kind: 'review' },
          { operationId: 'op-declined', executionId: EXECUTION_ID, kind: 'retry' },
          { operationId: 'op-throws', executionId: EXECUTION_ID, kind: 'handoff' },
        ],
        cancelOperation: (operation) => {
          if (operation.operationId === 'op-declined') return false
          if (operation.operationId === 'op-throws') throw new Error('cancel failed')
          return true
        },
      },
    )
    if (!result.ok) throw new Error(result.message)
    expect(result.state.stopped[EXECUTION_ID]).toEqual({ generation: 1, at: 500 })
    expect(persisted?.stopped[EXECUTION_ID]).toEqual({ generation: 1, at: 500 })
    expect(result.revokedMessagesComplete).toBe(false)
    expect(result.cancellationComplete).toBe(false)
    expect(result.cancellationRequested).toBe(false)
    expect(result.cancellationRequests).toEqual([
      {
        operationId: 'op-declined',
        requested: false,
        error: 'the cancellation request was declined',
      },
      { operationId: 'op-ok', requested: true },
      { operationId: 'op-throws', requested: false, error: 'cancel failed' },
    ])
    expect(result.errors).toHaveLength(2)
    expect(admitOperation(result.state, EXECUTION_ID, 'retry').allowed).toBe(false)
    expect(result.preservedWorktrees).toContain(WORKTREE)

    const persistStop = vi.fn()
    const revokeQueued = vi.fn(() => ['should-not-run'])
    const ownedOperations = vi.fn<() => readonly OwnedOperation[]>(() => [])
    const cancelOperation = vi.fn()
    const repeated = await durableStop(
      result.state,
      { executionId: EXECUTION_ID, at: 600 },
      { persistStop, revokeQueued, ownedOperations, cancelOperation },
    )
    if (!repeated.ok) throw new Error(repeated.message)
    expect(repeated).toMatchObject({
      repeated: true,
      cancellationRequested: false,
      revokedMessagesComplete: false,
      cancellationComplete: false,
    })
    expect(repeated.errors.length).toBeGreaterThan(0)
    expect(persistStop).not.toHaveBeenCalled()
    expect(revokeQueued).not.toHaveBeenCalled()
    expect(ownedOperations).not.toHaveBeenCalled()
    expect(cancelOperation).not.toHaveBeenCalled()
  })

  it('keeps pending events and evidence through the service stop path and restart', async () => {
    const base = stopFixtureState()
    const trigger = base.triggers[EXECUTION_ID]?.[0]
    if (trigger === undefined) throw new Error('expected trigger')
    const summary = base.executions[EXECUTION_ID]
    if (summary === undefined) throw new Error('expected summary')
    const state: ExecutionRegistryState = {
      ...base,
      executions: {
        ...base.executions,
        [EXECUTION_ID]: { ...summary, assessmentsDue: [trigger] },
      },
    }
    let saved: ExecutionRegistryState | undefined
    let stops = 0
    const service = createInMemoryExecutionService({
      config: { enabled: true, maxWriteLanes: 8, assessmentIntervalSeconds: 900 },
      resolver: {} as ScopeResolver,
      state,
      hooks: {
        now: () => 500,
        persist: (next) => {
          saved = next
        },
        onStop: () => {
          stops += 1
        },
      },
    })
    const owner = { sessionId: ROOT_SESSION, workspace: 'workspace-1', repositoryId: 'repo-1' }
    const stopped = await service.stop(owner, { executionId: EXECUTION_ID })
    expect(stopped.ok).toBe(true)
    if (!stopped.ok) return
    expect(stopped).toMatchObject({
      state: 'stopped',
      admissionEnabled: false,
      cancellationRequested: true,
    })
    expect(stopped.preservedWorktrees).toContain(WORKTREE)
    expect(stops).toBe(1)
    const persisted = saved as ExecutionRegistryState | undefined
    expect(persisted?.stopped[EXECUTION_ID]).toEqual({ generation: 1, at: 500 })
    expect(persisted?.executions[EXECUTION_ID]).toMatchObject({
      state: 'stopped',
      nextAssessmentAt: null,
    })
    expect(persisted?.triggers[EXECUTION_ID]?.map((entry) => entry.triggerId)).toEqual(['intake-1'])
    expect(persisted?.executions[EXECUTION_ID]?.assessmentsDue).toEqual([trigger])
    const repeated = await service.stop(owner, { executionId: EXECUTION_ID })
    expect(repeated).toEqual(stopped)
    expect(stops).toBe(1)

    const restoredState = JSON.parse(JSON.stringify(persisted)) as ExecutionRegistryState
    const restored = createInMemoryExecutionService({
      config: { enabled: true, maxWriteLanes: 8, assessmentIntervalSeconds: 900 },
      resolver: {} as ScopeResolver,
      state: restoredState,
    })
    const lateMilestone = await restored.recordMilestone(EXECUTION_ID, 'turn_close', 2_000)
    expect(lateMilestone.ok).toBe(false)
    if (!lateMilestone.ok) expect(lateMilestone.error.code).toBe('EXECUTION_STOPPED')
    const lateRecovery = recoverExecution(
      recoverInput(restoredState, {
        runtime: [exitedObservation({ endedAt: 600 })],
        reports: {
          [ATTEMPT_ID]: {
            assignmentId: ATTEMPT_ID,
            verified: true,
            head: 'head-2',
            completedTaskIds: ['t1', 't2'],
          },
        },
        reviews: [passReview()],
        assessment: {
          recoveryTrigger: {
            triggerId: 'recovery-after-stop',
            executionId: EXECUTION_ID,
            kind: 'recovery',
            observedAt: 600,
            scopeRevision: 1,
          },
        },
        integrations: [
          {
            integrationId: 'integrate-after-stop',
            target: 'main',
            inputDigests: ['head-2'],
            status: 'failed',
            verified: true,
            attempts: 0,
          },
        ],
      }),
    )
    expect(lateRecovery.report.executionState).toBe('stopped')
    expect(lateRecovery.report.actions).toEqual([])
    expect(lateRecovery.registry.triggers[EXECUTION_ID]?.map((entry) => entry.triggerId)).toEqual([
      'intake-1',
    ])
    expect(lateRecovery.report.preservedEvidence).toEqual(
      expect.arrayContaining([
        `lane:${LANE_ID}:running`,
        `assignment:${ATTEMPT_ID}:confirmed`,
        'trigger:intake-1',
        'assessment:assessment-1',
        'bottleneck:bottleneck-1',
      ]),
    )
  })

  it.each([
    'dispatch',
    'assessment',
    'wake',
    'retry',
    'continuation',
    'preparation',
    'handoff',
    'review',
    'integration',
  ] as const)(
    'refuses a post-stop %s effect across an asynchronous boundary and restart',
    async (kind) => {
      const state = stopFixtureState()
      const permit = admitOperation(state, EXECUTION_ID, kind)
      expect(permit.allowed).toBe(true)
      if (!permit.allowed) return
      let releaseGate = (): void => {}
      const gate = new Promise<void>((resolve) => {
        releaseGate = resolve
      })
      let starts = 0
      let persisted = state
      const pending = (async () => {
        await gate
        if (recheckAdmission(persisted, permit.permit).allowed) starts += 1
      })()
      const stopResult = await durableStop(
        state,
        { executionId: EXECUTION_ID, at: 500 },
        {
          persistStop: (next) => {
            persisted = next
          },
          revokeQueued: () => [],
          ownedOperations: () => [],
          cancelOperation: () => true,
        },
      )
      if (!stopResult.ok) throw new Error(stopResult.message)
      expect(stopResult.preservedWorktrees).toContain(WORKTREE)
      expect(stopResult.preservedEvidence).toEqual(
        expect.arrayContaining([
          `lane:${LANE_ID}:running`,
          `assignment:${ATTEMPT_ID}:confirmed`,
          'trigger:intake-1',
          'assessment:assessment-1',
          'bottleneck:bottleneck-1',
        ]),
      )
      expect(stopResult.state.lanes[LANE_ID]).toEqual(state.lanes[LANE_ID])
      expect(stopResult.state.assignments[ATTEMPT_ID]).toEqual(state.assignments[ATTEMPT_ID])
      expect(stopResult.state.bottlenecks).toEqual(state.bottlenecks)
      expect(stopResult.state.assessments).toEqual(state.assessments)
      releaseGate()
      await pending
      expect(starts).toBe(0)
      expect(recheckAdmission(persisted, permit.permit).allowed).toBe(false)
      const restarted = JSON.parse(JSON.stringify(stopResult.state)) as ExecutionRegistryState
      expect(recheckAdmission(restarted, permit.permit)).toMatchObject({
        allowed: false,
        reason: 'execution_stopped',
      })
    },
  )

  it('rechecks a pre-stop preparation permit after the stop and denies every operation boundary', async () => {
    const state = stopFixtureState()
    const permitResult = admitOperation(state, EXECUTION_ID, 'preparation')
    if (!permitResult.allowed) throw new Error('expected preparation permit')
    let releasePreparation = (): void => {}
    const preparationGate = new Promise<void>((resolve) => {
      releasePreparation = resolve
    })
    let dispatchedAfterStop = false
    let stoppedState: ExecutionRegistryState = state
    const pendingDispatch = (async () => {
      await preparationGate
      if (recheckAdmission(stoppedState, permitResult.permit).allowed) {
        dispatchedAfterStop = true
      }
    })()
    const stopResult = await durableStop(
      state,
      { executionId: EXECUTION_ID, at: 500 },
      {
        persistStop: (next) => {
          stoppedState = next
        },
        revokeQueued: () => [],
        ownedOperations: () => [
          { operationId: 'prep-1', executionId: EXECUTION_ID, kind: 'preparation' },
        ],
        cancelOperation: () => true,
      },
    )
    if (!stopResult.ok) throw new Error(stopResult.message)
    releasePreparation()
    await pendingDispatch
    expect(dispatchedAfterStop).toBe(false)
    expect(recheckAdmission(stoppedState, permitResult.permit).allowed).toBe(false)
  })

  it('prevents late events, recovery triggers and automatic resume after restart', async () => {
    const state = stopFixtureState()
    const result = await durableStop(
      state,
      { executionId: EXECUTION_ID, at: 500 },
      {
        persistStop: () => {},
        revokeQueued: () => [],
        ownedOperations: () => [],
        cancelOperation: () => true,
      },
    )
    if (!result.ok) throw new Error(result.message)
    const restarted = JSON.parse(JSON.stringify(result.state)) as ExecutionRegistryState
    expect(isExecutionStopped(restarted, EXECUTION_ID)).toBe(true)
    expect(admitOperation(restarted, EXECUTION_ID, 'wake')).toMatchObject({
      allowed: false,
      reason: 'execution_stopped',
      requiresRenewedAuthorization: true,
    })
    expect(
      admitOperation(restarted, EXECUTION_ID, 'assessment', result.cancellationGeneration - 1),
    ).toMatchObject({ allowed: false, reason: 'execution_stopped' })

    const lateEvent = recoverExecution(
      recoverInput(restarted, {
        authorization: validAuthorization({ generation: GENERATION + 1 }),
        runtime: [runningObservation({ status: 'exited', endedAt: 600 })],
        reports: {
          [ATTEMPT_ID]: {
            assignmentId: ATTEMPT_ID,
            verified: true,
            head: 'head-2',
            completedTaskIds: ['t1', 't2'],
          },
        },
        reviews: [passReview()],
        assessment: {
          recoveryTrigger: {
            triggerId: 'recovery-after-stop',
            executionId: EXECUTION_ID,
            kind: 'recovery',
            observedAt: 600,
            scopeRevision: 1,
          },
        },
        leadObligations: [
          {
            obligationId: 'late-tick',
            executionId: EXECUTION_ID,
            kind: 'task_tick',
            state: 'pending',
          },
        ],
        integrations: [
          {
            integrationId: 'integrate-after-stop',
            target: 'main',
            inputDigests: ['head-2'],
            status: 'failed',
            verified: true,
            attempts: 0,
          },
        ],
      }),
    )
    expect(lateEvent.registry).toBe(restarted)
    expect(lateEvent.report.executionState).toBe('stopped')
    expect(lateEvent.report.actions).toEqual([])
    expect(lateEvent.report.handoffs).toEqual([])
    expect(lateEvent.registry.triggers[EXECUTION_ID]?.map((trigger) => trigger.triggerId)).toEqual([
      'intake-1',
    ])
    expect(lateEvent.report.assessment).toMatchObject({
      nextAssessmentAt: null,
      overdue: false,
      recoveryTriggerAdded: false,
    })
    expect(lateEvent.report.obligations[0]).toMatchObject({
      obligationId: 'late-tick',
      state: 'pending',
      driven: false,
      reason: 'execution_stopped',
    })
    expect(lateEvent.report.integrations[0]).toMatchObject({
      integrationId: 'integrate-after-stop',
      credited: false,
      actionSelected: false,
      reason: 'execution_stopped',
    })
    expect(lateEvent.report.preservedWorktrees).toContain(WORKTREE)
    expect(lateEvent.report.preservedEvidence).toContain('trigger:intake-1')
  })
})

describe('Change Lead recovery', () => {
  const LEAD_WORKSPACE = '/worktrees/wt-alpha'
  const verifiedWorktree = (): Record<string, WorktreeObservation> => ({
    [LEAD_WORKSPACE]: {
      root: LEAD_WORKSPACE,
      status: 'verified',
      branch: 'change/alpha',
      head: 'head-verified',
    },
  })

  function assignment(overrides: Partial<Parameters<typeof changeLeadAssignmentFixture>[0]> = {}) {
    return changeLeadAssignmentFixture({
      change: 'alpha',
      canonicalWorkspace: LEAD_WORKSPACE,
      leadSessionId: 'lead-1',
      generation: 2,
      obligations: ['tick:alpha#2', 'review:spec'],
      completedOperations: ['handoff-lane-1'],
      delivery: { milestone: 'implementing', outstanding: ['review:spec'] },
      ...overrides,
    })
  }

  it('reconciles restart evidence, duplicate deliveries and review obligations without losing progress', () => {
    const result = recoverChangeLead({
      assignment: assignment(),
      now: 20_000,
      runtime: [],
      worktrees: verifiedWorktree(),
      completedOperations: ['handoff-lane-1', 'handoff-lane-1'],
      reviews: [
        {
          unitId: 'task-alpha#1',
          taskIds: ['t1'],
          verdict: 'PASS',
          verified: true,
          reviewedRevision: 'r1',
          currentRevision: 'r1',
        },
        {
          unitId: 'spec-alpha',
          taskIds: [],
          verdict: 'PASS',
          verified: true,
          reviewedRevision: 'old-spec',
          currentRevision: 'new-spec',
        },
        {
          unitId: 'task-alpha#2',
          taskIds: ['t2'],
          verdict: 'FINDINGS',
          verified: true,
        },
      ],
      integrations: [
        {
          integrationId: 'integration-complete',
          target: 'main',
          inputDigests: ['head-verified'],
          status: 'completed',
          verified: true,
          resultRevision: 'merged-1',
        },
      ],
      confirmedPriorInactive: true,
    })
    expect(result.report).toMatchObject({
      status: 'resumable',
      worktreeVerified: true,
      head: 'head-verified',
      recognizedReviews: ['task-alpha#1'],
      recognizedIntegrations: ['integration-complete'],
    })
    expect(result.report.completedOperations).toEqual([
      'handoff-lane-1',
      'integration:integration-complete',
      'review:task-alpha#1',
    ])
    expect(result.report.outstandingObligations).toEqual([
      'review:spec',
      'review:spec-alpha',
      'review:task-alpha#2',
      'tick:alpha#2',
    ])
    expect(result.report.outstandingReviews).toEqual([
      expect.objectContaining({ unitId: 'spec-alpha', status: 'stale' }),
      expect.objectContaining({ unitId: 'task-alpha#2', status: 'FINDINGS' }),
    ])
    expect(result.report.actions).toEqual([
      {
        kind: 'resume_lead',
        change: 'alpha',
        generation: 2,
        mode: 'restore',
        coldResumeSupported: false,
      },
    ])
    expect(result.assignment).toMatchObject({
      state: 'parked',
      generation: 2,
      obligations: result.report.outstandingObligations,
      completedOperations: result.report.completedOperations,
      delivery: { milestone: 'implementing', outstanding: result.report.outstandingObligations },
    })
    expect(result.assignment.leadSessionId).toBeUndefined()

    // Duplicate recovered delivery is idempotent: no duplicate obligations or operations.
    const replay = recoverChangeLead({
      assignment: result.assignment,
      now: 21_000,
      runtime: [],
      worktrees: verifiedWorktree(),
      completedOperations: ['handoff-lane-1', 'integration:integration-complete'],
      reviews: [],
      integrations: [],
      confirmedPriorInactive: true,
    })
    expect(replay.assignment.completedOperations).toEqual(result.assignment.completedOperations)
    expect(replay.report.outstandingObligations).toEqual(result.report.outstandingObligations)
  })

  it('replaces a lost or context-exhausted lead only under a new generation after confirmed inactivity', () => {
    const base = assignment()
    const exited: RuntimeChildObservation = {
      parentSessionId: 'root-session',
      childId: 'lead-1',
      assignmentId: base.assignmentId,
      status: 'exited',
      contextExhausted: true,
      coldResumeSupported: true,
    }
    const live = recoverChangeLead({
      assignment: base,
      now: 30_000,
      runtime: [{ ...exited, status: 'running' }],
      worktrees: verifiedWorktree(),
    })
    expect(live.report.status).toBe('live')
    expect(live.report.actions).toEqual([
      { kind: 'none', reason: 'the recorded lead session is still running' },
    ])
    const uncertain = recoverChangeLead({
      assignment: base,
      now: 30_000,
      runtime: [{ ...exited, status: 'unknown' }],
      worktrees: verifiedWorktree(),
    })
    expect(uncertain.report.status).toBe('blocked')
    expect(uncertain.report.blockers.map((entry) => entry.code)).toContain('assignment_uncertain')
    expect(uncertain.report.actions.every((entry) => entry.kind === 'none')).toBe(true)

    const cold = recoverChangeLead({
      assignment: base,
      now: 30_000,
      runtime: [exited],
      worktrees: verifiedWorktree(),
    })
    expect(cold.report.actions).toEqual([
      {
        kind: 'resume_lead',
        change: 'alpha',
        generation: 2,
        mode: 'cold_resume',
        coldResumeSupported: true,
      },
    ])

    const replaced = recoverChangeLead({
      assignment: base,
      now: 31_000,
      runtime: [exited],
      worktrees: verifiedWorktree(),
      replacementLeadSessionId: 'lead-2',
    })
    expect(replaced.report.status).toBe('replaced')
    expect(replaced.report.actions).toEqual([
      {
        kind: 'replace_lead',
        change: 'alpha',
        previousGeneration: 2,
        generation: 3,
        leadSessionId: 'lead-2',
      },
    ])
    expect(replaced.assignment).toMatchObject({
      generation: 3,
      leadSessionId: 'lead-2',
      state: 'active',
      completedOperations: base.completedOperations,
      obligations: ['review:spec', 'tick:alpha#2'],
    })
    // Stale generation and ambiguous integration outcomes never advance or retry.
    const stale = recoverChangeLead({
      assignment: replaced.assignment,
      expectedGeneration: 2,
      now: 32_000,
      runtime: [],
      worktrees: verifiedWorktree(),
    })
    expect(stale.report.status).toBe('blocked')
    expect(stale.report.blockers.map((entry) => entry.code)).toContain('generation_stale')
    expect(stale.assignment).toEqual(replaced.assignment)
    const ambiguous = recoverChangeLead({
      assignment: base,
      now: 33_000,
      runtime: [exited],
      worktrees: verifiedWorktree(),
      integrations: [
        {
          integrationId: 'integration-uncertain',
          target: 'main',
          inputDigests: ['head-verified'],
          status: 'running',
          verified: false,
        },
      ],
    })
    expect(ambiguous.report.status).toBe('blocked')
    expect(ambiguous.report.blockers.map((entry) => entry.code)).toContain('integration_unverified')
    expect(ambiguous.report.actions).toContainEqual({
      kind: 'none',
      reason: 'uncertain integration outcome requires reconciliation before retry',
    })
    expect(ambiguous.report.outstandingObligations).toContain('integration:integration-uncertain')
    expect(ambiguous.report.actions.some((entry) => entry.kind === 'replace_lead')).toBe(false)
  })

  it('requires verified canonical ownership and renewed authorization after an owner stop', () => {
    const foreign = recoverChangeLead({
      assignment: assignment(),
      now: 40_000,
      runtime: [],
      worktrees: {
        [LEAD_WORKSPACE]: {
          root: '/worktrees/wt-other',
          status: 'foreign',
          branch: 'change/alpha',
        },
      },
    })
    expect(foreign.report.status).toBe('blocked')
    expect(foreign.report.blockers.map((entry) => entry.code)).toContain('worktree_unverified')
    expect(foreign.assignment.state).toBe('active')

    const stopped = assignment({
      state: 'suspended',
      stoppedByExecutionId: 'exec-old',
    })
    const withoutAuthorization = recoverChangeLead({
      assignment: stopped,
      now: 41_000,
      runtime: [],
      worktrees: verifiedWorktree(),
    })
    expect(withoutAuthorization.report.status).toBe('blocked')
    expect(withoutAuthorization.report.blockers.map((entry) => entry.code)).toContain(
      'parent_unavailable',
    )
    expect(withoutAuthorization.assignment.state).toBe('suspended')

    const authorized = recoverChangeLead({
      assignment: stopped,
      now: 42_000,
      runtime: [],
      worktrees: verifiedWorktree(),
      authorization: {
        valid: true,
        authorizationId: 'auth-renewed',
        rootSessionId: 'root-session',
        repositoryId: 'repo-test',
        workspaceId: '/repo',
        scopeRevision: 1,
        generation: 1,
        completion: 'archive',
        parallel: true,
      },
    })
    expect(authorized.report.status).toBe('resumable')
    expect(authorized.report.actions).toEqual([
      {
        kind: 'authorize_resume',
        change: 'alpha',
        authorizationId: 'auth-renewed',
        executionId: 'exec-auth-renewed',
      },
    ])
    expect(authorized.assignment).toMatchObject({
      state: 'active',
      rootExecutionId: 'exec-auth-renewed',
      obligations: ['review:spec', 'tick:alpha#2'],
    })
  })
})
