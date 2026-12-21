import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { evaluateOwnedLaneGate, goalCompletionRefusal } from '../../src/host/engine-gates.ts'
import {
  assessBottlenecks,
  assessSessionReviewBottlenecks,
  type BottleneckFinding,
  bottleneckIdFor,
  planSessionReviewActions,
  sessionReviewBottleneckSignature,
  sessionReviewCoverageFact,
} from '../../src/host/execution/bottlenecks.ts'
import type {
  AuthorizationRecord,
  CapacityWait,
  ExecutionChild,
  ExecutionLane,
  ExecutionRegistryState,
  ExecutionSummary,
  SessionReviewAction,
  SessionReviewFinding,
} from '../../src/host/execution/contracts.ts'
import { EMPTY_EXECUTION_REGISTRY } from '../../src/host/execution/contracts.ts'
import {
  avoidableSlotSeconds,
  ExecutionMetrics,
  measureDrift,
} from '../../src/host/execution/metrics.ts'
import {
  evaluateReviewLaneAction,
  type SchedulerEnvironment,
} from '../../src/host/execution/scheduler.ts'
import {
  evaluateLaneParity,
  evaluateManagedCompletion,
  type ManagedCompletionInput,
  managedCompletionRefusal,
} from '../../src/host/gates.ts'
import {
  buildCheckpointCoverage,
  type CheckpointCloseRecord,
  type CheckpointObservation,
  checkpointCloseIssue,
  checkpointLaneIssue,
  checkpointRecordDigest,
  issueCapacityDeferral,
  type ManagedCheckpointGateContext,
  type ManagedCheckpointSnapshot,
  type ManagedLiveLane,
  type ManagedQueuedLane,
  type ManagedRemedyLineage,
  type ManagedStandaloneAssignmentBinding,
  resolveManagedStandaloneLane,
  selectInlineLiveLaneIds,
  validateManagedCheckpointCoverage,
  validateManagedRemedyLineage,
  verifyCapacityDeferral,
  verifyCapacityWait,
} from '../../src/host/parity.ts'

const EXECUTION_ID = 'exec-1'
const CHECKPOINT_ID = 'checkpoint-1-abcdefgh'
const SESSION_ID = 'session-1'
const WORKSPACE = '/workspace'

const cleanups: Array<() => Promise<void>> = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup()
})

function hashId(id: string): string {
  return createHash('sha256').update(id).digest('hex').slice(0, 16)
}

function liveLane(
  laneId: string,
  fingerprint: string,
  extra: Partial<ManagedLiveLane> = {},
): ManagedLiveLane {
  return {
    laneId,
    assignmentId: `assign-${laneId}`,
    fingerprint,
    confirmedAt: 600,
    ...(extra.owner === undefined ? {} : { owner: extra.owner }),
    ...extra,
  }
}

function queuedLane(
  laneId: string,
  fingerprint: string,
  overrides: Partial<CapacityWait> & { readonly planKey?: string } = {},
): ManagedQueuedLane {
  const { planKey, ...waitOverrides } = overrides
  return {
    laneId,
    fingerprint,
    mode: 'write',
    ...(planKey === undefined ? {} : { planKey }),
    wait: {
      laneId,
      executionId: EXECUTION_ID,
      scopeRevision: 1,
      ownerSessionId: SESSION_ID,
      workspaceId: 'ws-1',
      fingerprint,
      mode: 'write',
      requiredResource: 'runtime_child',
      effectiveLimit: 8,
      occupyingReservationIds: [
        'assign-lane-1',
        'assign-lane-2',
        'assign-lane-3',
        'assign-lane-4',
        'assign-lane-5',
        'assign-lane-6',
        'reserve-assessment',
        'reserve-review',
      ],
      firstWaitingAt: 500,
      releaseCondition: 'compatible worker slot released',
      ...waitOverrides,
    },
  }
}

function snapshot(overrides: Partial<ManagedCheckpointSnapshot> = {}): ManagedCheckpointSnapshot {
  return {
    executionId: EXECUTION_ID,
    authorizationId: 'auth-1',
    rootSessionId: SESSION_ID,
    workspaceId: 'ws-1',
    repositoryId: 'repo-1',
    scopeRevision: 1,
    generation: 2,
    cancellationGeneration: 0,
    snapshotGeneration: 7,
    writingLimit: 8,
    runtimeLimit: 8,
    live: [],
    queued: [],
    remaining: [],
    inventory: [
      { id: 'out-1', kind: 'outcome', state: 'open', evidence: 'task-1' },
      { id: 'task-1', kind: 'task', state: 'open' },
    ],
    occupiedReservationIds: [
      'assign-lane-1',
      'assign-lane-2',
      'assign-lane-3',
      'assign-lane-4',
      'assign-lane-5',
      'assign-lane-6',
      'reserve-assessment',
      'reserve-review',
    ],
    assessmentCurrent: true,
    assessmentDeadline: 100_000,
    noUsefulAlternative: true,
    unrelatedObligationsHold: true,
    ownerDecisionPending: false,
    actionableStaleBottleneck: false,
    retroOwned: true,
    legacyAutomation: false,
    state: 'current',
    now: 1000,
    ...overrides,
  }
}

function laneRecord(
  laneId: string,
  _fingerprint: string,
  owner = `owner-${laneId}`,
): Record<string, unknown> {
  return {
    id: laneId,
    owner,
    scope: [`src/${laneId}`],
    state: 'running',
    mode: 'write',
  }
}

function signedRecord(record: Record<string, unknown>): CheckpointCloseRecord {
  const withDigest = { ...record }
  const digest = checkpointRecordDigest(withDigest as CheckpointCloseRecord)
  if (digest === undefined) throw new Error('test record cannot be signed')
  return { ...withDigest, digest } as CheckpointCloseRecord
}

function fingerprintMap(entries: ReadonlyArray<readonly [string, string]>) {
  return entries.map(([id, fingerprint]) => ({ idDigest: hashId(id), fingerprint }))
}

function workCheckpointObservation(
  record: CheckpointCloseRecord,
  sequence: number,
  callId: string,
  args: Record<string, unknown>,
): CheckpointObservation {
  return {
    toolName: 'work_checkpoint',
    arguments: args,
    ok: true,
    seq: sequence,
    callId,
    detail: `Decision digest ${String(record.digest)}; call ${callId}. Format 2.`,
  }
}

function startObservation(
  sequence: number,
  checkpointId: string,
  bottleneckId: string,
  laneId = 'lane-7',
): CheckpointObservation {
  return {
    toolName: 'subagent',
    arguments: {
      description: `run checkpoint-lane: ${checkpointId}/${laneId} for bottleneck ${bottleneckId}`,
    },
    ok: true,
    seq: sequence,
  }
}

function managedLane(id: string, state: ExecutionLane['state'] = 'running'): ExecutionLane {
  return {
    id,
    executionId: EXECUTION_ID,
    unitId: 'unit-1',
    kind: 'plan',
    state,
    taskCoverage: [],
    paths: ['src/a.ts'],
    mode: 'write',
    dependencies: [],
    fingerprint: `fp-${id}`,
  }
}

function child(id: string, parentPlanKey: string, fingerprint: string): ExecutionChild {
  return {
    childId: id,
    parentPlanKey,
    parentHeadingFingerprint: 'heading-fp',
    partitionRevision: 1,
    taskIds: [],
    deliverableSubsets: [],
    paths: ['src/a.ts'],
    mode: 'write',
    fingerprint,
  }
}

describe('bottleneck assessment', () => {
  it('runs at every milestone and distinguishes confirmed progress from a stall', () => {
    const cause = 'stalled:lane-1'
    const id = bottleneckIdFor(EXECUTION_ID, cause)
    const prior = {
      id,
      cause,
      executionId: EXECUTION_ID,
      affectedLanes: ['lane-1'],
      firstObservedAt: 100,
      lastProgressAt: 200,
      owner: 'lane-1',
      attemptedRemedies: ['remedy-1'],
      expectedReleaseCondition: 'commit observed',
      nextReviewAt: 500,
    }
    const progressFinding: BottleneckFinding = {
      cause,
      kind: 'stalled_assignment',
      affectedLanes: ['lane-1'],
      owner: 'lane-1',
      expectedReleaseCondition: 'commit observed',
      progress: { at: 250, evidence: 'commit abc123' },
    }
    const first = assessBottlenecks({
      assessmentId: 'a-1',
      executionId: EXECUTION_ID,
      now: 300,
      reviewIntervalMs: 100,
      previous: [prior],
      findings: [progressFinding],
    })
    expect(first.bottlenecks).toHaveLength(1)
    const productive = first.bottlenecks[0]
    if (productive === undefined) throw new Error('expected one productive bottleneck')
    expect(productive?.id).toBe(id)
    expect(productive?.status).toBe('productive')
    expect(productive?.progressConfirmed).toBe(true)
    expect(productive?.stalled).toBe(false)
    expect(productive?.firstObservedAt).toBe(100)
    expect(productive?.lastProgressAt).toBe(250)
    expect(productive?.ageMs).toBe(200)
    expect(productive?.nextReviewAt).toBe(400)

    const second = assessBottlenecks({
      assessmentId: 'a-2',
      executionId: EXECUTION_ID,
      now: 500,
      reviewIntervalMs: 100,
      previous: [productive],
      findings: [
        {
          ...progressFinding,
          progress: undefined,
          stalled: true,
        },
      ],
    })
    const stalled = second.bottlenecks[0]
    if (stalled === undefined) throw new Error('expected one stalled bottleneck')
    expect(stalled?.status).toBe('stalled')
    expect(stalled?.stalled).toBe(true)
    expect(stalled?.progressConfirmed).toBe(false)
    expect(stalled?.firstObservedAt).toBe(100)
    expect(stalled?.lastProgressAt).toBe(250)
    expect(stalled?.ageMs).toBe(400)

    // A repeated old progress observation never resets the age.
    const replay = assessBottlenecks({
      assessmentId: 'a-3',
      executionId: EXECUTION_ID,
      now: 600,
      previous: [stalled],
      findings: [progressFinding],
    })
    expect(replay.bottlenecks[0]?.firstObservedAt).toBe(100)
    expect(replay.bottlenecks[0]?.lastProgressAt).toBe(250)
    expect(replay.bottlenecks[0]?.progressConfirmed).toBe(false)

    // A released cause closes and is reported separately.
    const released = assessBottlenecks({
      assessmentId: 'a-4',
      executionId: EXECUTION_ID,
      now: 700,
      previous: [prior],
      findings: [{ ...progressFinding, releaseObserved: true }],
    })
    expect(released.bottlenecks).toHaveLength(0)
    expect(released.released).toHaveLength(1)
    expect(released.released[0]?.id).toBe(id)

    const resolved = assessBottlenecks({
      assessmentId: 'a-5',
      executionId: EXECUTION_ID,
      now: 800,
      previous: [prior],
      findings: [],
    })
    // A missing cause is not a confirmed release: it stays open with its age.
    expect(resolved.resolved).toHaveLength(0)
    expect(resolved.bottlenecks).toHaveLength(1)
    expect(resolved.bottlenecks[0]).toMatchObject({
      id,
      owner: 'lane-1',
      firstObservedAt: 100,
      ageMs: 700,
      status: 'open',
      expectedReleaseCondition: 'commit observed',
    })
  })

  it('keeps an omitted owner decision or unfinished contract open with its owner and age', () => {
    const pending = assessBottlenecks({
      assessmentId: 'owner-1',
      executionId: EXECUTION_ID,
      now: 100,
      findings: [
        {
          cause: 'owner:billing-boundary',
          kind: 'owner_decision',
          affectedLanes: ['lane-4'],
          owner: 'lead',
          expectedReleaseCondition: 'authenticated owner answer recorded',
          requiresOwnerDecision: true,
        },
      ],
    })
    const omitted = assessBottlenecks({
      assessmentId: 'owner-2',
      executionId: EXECUTION_ID,
      now: 400,
      previous: pending.bottlenecks,
      findings: [],
    })
    expect(omitted.resolved).toHaveLength(0)
    expect(omitted.bottlenecks).toHaveLength(1)
    expect(omitted.bottlenecks[0]).toMatchObject({
      cause: 'owner:billing-boundary',
      owner: 'lead',
      firstObservedAt: 100,
      ageMs: 300,
      status: 'owner_decision',
      ownerDecision: true,
    })

    const contract = assessBottlenecks({
      assessmentId: 'contract-1',
      executionId: EXECUTION_ID,
      now: 200,
      findings: [
        {
          cause: 'dependency:contract-a',
          kind: 'unnecessary_dependency',
          affectedLanes: ['lane-1', 'lane-2'],
          owner: 'lead',
          expectedReleaseCondition: 'consumers see contract commit',
        },
      ],
    })
    const contractOmitted = assessBottlenecks({
      assessmentId: 'contract-2',
      executionId: EXECUTION_ID,
      now: 500,
      previous: contract.bottlenecks,
      findings: [],
    })
    expect(contractOmitted.resolved).toHaveLength(0)
    expect(contractOmitted.bottlenecks[0]).toMatchObject({
      cause: 'dependency:contract-a',
      owner: 'lead',
      firstObservedAt: 200,
      ageMs: 300,
      expectedReleaseCondition: 'consumers see contract commit',
    })
  })

  it('retains cause age and requests another route after an ineffective remedy', () => {
    const cause = 'dependency:contract-a'
    const id = bottleneckIdFor(EXECUTION_ID, cause)
    const prior = {
      id,
      cause,
      executionId: EXECUTION_ID,
      affectedLanes: ['lane-1', 'lane-2'],
      firstObservedAt: 100,
      owner: 'lead',
      attemptedRemedies: ['extract-contract'],
      expectedReleaseCondition: 'consumers see contract commit',
      nextReviewAt: 300,
    }
    const result = assessBottlenecks({
      assessmentId: 'a-1',
      executionId: EXECUTION_ID,
      now: 400,
      reviewIntervalMs: 60,
      previous: [prior],
      remedyOutcomes: [
        {
          bottleneckId: id,
          remedy: 'extract-contract',
          outcome: 'ineffective',
          observedAt: 350,
          evidence: 'consumers still blocked',
        },
      ],
      findings: [
        {
          cause,
          kind: 'unnecessary_dependency',
          affectedLanes: ['lane-1', 'lane-2', 'lane-3'],
          owner: 'lead',
          expectedReleaseCondition: 'consumers see contract commit',
          proposedRemedy: 'commit-interface-first',
        },
      ],
    })
    const bottleneck = result.bottlenecks[0]
    expect(bottleneck?.id).toBe(id)
    expect(bottleneck?.firstObservedAt).toBe(100)
    expect(bottleneck?.ageMs).toBe(300)
    expect(bottleneck?.attemptedRemedies).toEqual(['extract-contract', 'commit-interface-first'])
    expect(bottleneck?.observedOutcome).toContain('extract-contract: ineffective')
    expect(bottleneck?.routeChangeRequired).toBe(true)
    expect(result.routeChanges).toEqual([
      {
        bottleneckId: id,
        cause,
        previousRemedy: 'extract-contract',
        requirement: 'alternative_route_or_constraint',
      },
    ])
    // An effective remedy keeps the cause open until release is observed.
    const effective = assessBottlenecks({
      assessmentId: 'a-2',
      executionId: EXECUTION_ID,
      now: 500,
      previous: [bottleneck as never],
      remedyOutcomes: [
        {
          bottleneckId: id,
          remedy: 'commit-interface-first',
          outcome: 'effective',
          observedAt: 450,
          evidence: 'contract committed',
        },
      ],
      findings: [
        {
          cause,
          kind: 'unnecessary_dependency',
          affectedLanes: ['lane-1'],
          owner: 'lead',
          expectedReleaseCondition: 'consumers see contract commit',
        },
      ],
    })
    expect(effective.bottlenecks).toHaveLength(1)
    expect(effective.bottlenecks[0]?.routeChangeRequired).toBe(false)
    expect(effective.bottlenecks[0]?.ageMs).toBe(400)
  })

  it('keeps owner decisions with their owner until an authenticated release', () => {
    const pending = assessBottlenecks({
      assessmentId: 'a-1',
      executionId: EXECUTION_ID,
      now: 100,
      findings: [
        {
          cause: 'owner:billing-boundary',
          kind: 'owner_decision',
          affectedLanes: ['lane-4'],
          owner: 'lead',
          expectedReleaseCondition: 'authenticated owner answer recorded',
          requiresOwnerDecision: true,
        },
      ],
    })
    expect(pending.bottlenecks[0]?.status).toBe('owner_decision')
    expect(pending.bottlenecks[0]?.ownerDecision).toBe(true)
    expect(pending.bottlenecks[0]?.routeChangeRequired).toBe(false)
    expect(pending.bottlenecks[0]?.owner).toBe('lead')

    const answered = assessBottlenecks({
      assessmentId: 'a-2',
      executionId: EXECUTION_ID,
      now: 300,
      previous: pending.bottlenecks,
      findings: [
        {
          cause: 'owner:billing-boundary',
          kind: 'owner_decision',
          affectedLanes: ['lane-4'],
          owner: 'lead',
          expectedReleaseCondition: 'authenticated owner answer recorded',
          requiresOwnerDecision: true,
          releaseObserved: true,
          progress: { at: 250, evidence: 'authenticated answer seq 9' },
        },
      ],
    })
    expect(answered.bottlenecks).toHaveLength(0)
    expect(answered.released[0]?.observedOutcome).toBe('release condition observed')
  })

  it('deduplicates bounded investigations only inside one assessment', () => {
    const investigations = [
      { key: 'plan:lane-1', kind: 'planning', target: 'lane-1' },
      { key: 'plan:lane-1', kind: 'planning', target: 'lane-1' },
      { key: 'plan:lane-2', kind: 'planning', target: 'lane-2' },
      { key: 'plan:lane-3', kind: 'planning', target: 'lane-3' },
    ]
    const first = assessBottlenecks({
      assessmentId: 'a-1',
      executionId: EXECUTION_ID,
      now: 100,
      findings: [],
      investigations,
      maxInvestigations: 2,
    })
    expect(first.investigations.map((entry) => entry.key)).toEqual(['plan:lane-1', 'plan:lane-2'])
    expect(first.suppressedInvestigations).toBe(2)
    const second = assessBottlenecks({
      assessmentId: 'a-2',
      executionId: EXECUTION_ID,
      now: 200,
      findings: [],
      investigations,
      maxInvestigations: 2,
    })
    expect(second.investigations.map((entry) => entry.key)).toEqual(['plan:lane-1', 'plan:lane-2'])
    expect(second.suppressedInvestigations).toBe(2)
  })
})

const reviewAuthorization: AuthorizationRecord = {
  authorizationId: 'auth-1',
  sourceKind: 'direct_owner_event',
  sourceEventId: 'evt-1',
  rootSessionId: SESSION_ID,
  originTurn: 1,
  repositoryId: 'repo-1',
  workspaceId: 'ws-1',
  scopeRevision: 1,
  scopeKind: 'task',
  outcomeDigest: 'digest-1',
  outcomes: [{ id: 'out-1', description: 'ship feature' }],
  units: ['lane-2', 'lane-3'],
  allowedPaths: { 'lane-2': ['src/a.ts'], 'lane-3': ['src/b.ts'] },
  completion: 'implement',
  parallel: true,
  generation: 1,
}

function reviewFinding(
  id: string,
  overrides: Partial<SessionReviewFinding> = {},
): SessionReviewFinding {
  return {
    id,
    severity: 'medium',
    title: `finding ${id}`,
    description: `description ${id}`,
    evidence: ['evidence'],
    owner: 'lead',
    ...overrides,
  }
}

function reviewLaneSchedulerFixture(
  input: { readonly parallel?: boolean; readonly dependencies?: readonly string[] } = {},
): {
  readonly state: ExecutionRegistryState
  readonly authorization: AuthorizationRecord
  readonly environment: SchedulerEnvironment
} {
  const lane: ExecutionLane = {
    id: 'alpha#1',
    executionId: 'exec-alpha',
    unitId: 'unit-alpha',
    kind: 'plan',
    state: 'ready',
    owner: 'worker-alpha',
    taskCoverage: ['1.1'],
    paths: ['packages/alpha/'],
    mode: 'write',
    dependencies: input.dependencies ?? [],
    fingerprint: 'fp-alpha#1',
    worktree: '/worktrees/wt-alpha',
  }
  const execution: ExecutionSummary = {
    executionId: 'exec-alpha',
    authorizationId: 'auth-alpha',
    rootSessionId: SESSION_ID,
    workspaceId: 'ws-1',
    repositoryId: 'repo-1',
    scopeRevision: 1,
    state: 'running',
    completion: 'implement',
    parallel: input.parallel ?? true,
    writingLimit: 8,
    maxWriteLanes: 8,
    assessmentIntervalSeconds: 900,
    outcomes: [{ id: 'out-1', description: 'ship feature' }],
    units: [
      {
        id: 'unit-alpha',
        change: 'alpha',
        tasks: ['1.1'],
        paths: ['packages/alpha/'],
      },
    ],
    lanes: [lane],
    assessmentsDue: [],
    bottleneckIds: [],
    generation: 1,
    cancellationGeneration: 0,
  }
  const authorization: AuthorizationRecord = {
    ...reviewAuthorization,
    authorizationId: 'auth-alpha',
    parallel: input.parallel ?? true,
    units: ['alpha#1'],
    allowedPaths: { 'alpha#1': ['packages/alpha/'] },
  }
  return {
    state: {
      ...EMPTY_EXECUTION_REGISTRY,
      authorizations: { 'auth-alpha': authorization },
      executions: { 'exec-alpha': execution },
    },
    authorization,
    environment: {
      runtime: [{ treeId: SESSION_ID, limit: 32, occupants: [] }],
      repositoryWritingLimit: 8,
    },
  }
}

describe('session review corrective actions', () => {
  it('executes authorized independent-lane dispatch directly and refuses out-of-authority actions', () => {
    const ready = planSessionReviewActions({
      reviewId: 'review-1',
      createdAt: 1000,
      findings: [
        reviewFinding('dispatch', { obligationId: 'ob-1', bottleneckId: 'bn-ready' }),
        reviewFinding('queue', { obligationId: 'ob-2' }),
      ],
      proposals: [
        {
          kind: 'dispatch_lane',
          description: 'Dispatch ready lane 2',
          owner: 'lead',
          laneId: 'lane-2',
          obligationId: 'ob-1',
          bottleneckId: 'bn-ready',
          expectedEffect: 'lane 2 completes the independent subset',
          verificationCriterion: 'lane 2 commits its path',
        },
        {
          kind: 'queue_worker',
          description: 'Queue ready lane 3',
          laneId: 'lane-3',
          obligationId: 'ob-2',
        },
      ],
      authority: {
        authorization: reviewAuthorization,
        readyLaneIds: ['lane-2', 'lane-3'],
        availableCapacity: 2,
      },
    })
    expect(ready.executable).toHaveLength(2)
    expect(ready.steers).toHaveLength(0)
    expect(ready.ownerClarifications).toHaveLength(0)
    expect(ready.refused).toHaveLength(0)
    const dispatched = ready.executable[0]
    expect(dispatched).toMatchObject({
      kind: 'dispatch_lane',
      delivery: 'direct_mechanical',
      status: 'pending',
      laneId: 'lane-2',
      obligationId: 'ob-1',
      bottleneckId: 'bn-ready',
      owner: 'lead',
      expectedEffect: 'lane 2 completes the independent subset',
      verificationCriterion: 'lane 2 commits its path',
      createdAt: 1000,
    })
    expect(ready.executable[1]).toMatchObject({
      kind: 'queue_worker',
      delivery: 'direct_mechanical',
      status: 'pending',
      laneId: 'lane-3',
      expectedEffect: 'Queue ready lane 3',
    })
    expect(ready.executable[1]?.verificationCriterion).toBeTruthy()
    expect(ready.findings[0]).toMatchObject({
      findingId: 'dispatch',
      owner: 'lead',
      delivery: 'direct_mechanical',
      status: 'pending',
      actionIds: [dispatched?.id],
    })
    expect(ready.findings[0]?.blockedReason).toBeUndefined()

    // Observation-only sessions have no managed write authority.
    const unauthorized = planSessionReviewActions({
      reviewId: 'review-2',
      createdAt: 2000,
      findings: [reviewFinding('unauthorized', { obligationId: 'ob-unauthorized' })],
      proposals: [
        {
          kind: 'dispatch_lane',
          description: 'Dispatch lane without authorization',
          laneId: 'lane-2',
          obligationId: 'ob-unauthorized',
        },
      ],
      authority: { readyLaneIds: ['lane-2'], availableCapacity: 1 },
    })
    expect(unauthorized.executable).toHaveLength(0)
    expect(unauthorized.refused).toHaveLength(1)
    expect(unauthorized.refused[0]).toMatchObject({
      delivery: 'direct_mechanical',
      status: 'refused',
    })
    expect(unauthorized.refused[0]?.blockedReason).toContain(
      'no authenticated execution authorization',
    )
    expect(unauthorized.findings[0]).toMatchObject({
      status: 'refused',
      owner: 'lead',
    })
    expect(unauthorized.findings[0]?.blockedReason).toContain('authorization')

    // An authorized lane outside the ready independent set is refused, not guessed.
    const foreignLane = planSessionReviewActions({
      reviewId: 'review-3',
      createdAt: 3000,
      findings: [reviewFinding('foreign')],
      proposals: [
        {
          kind: 'dispatch_lane',
          description: 'Dispatch lane 9',
          laneId: 'lane-9',
        },
      ],
      authority: {
        authorization: reviewAuthorization,
        readyLaneIds: ['lane-2'],
        availableCapacity: 2,
      },
    })
    expect(foreignLane.executable).toHaveLength(0)
    expect(foreignLane.refused[0]?.status).toBe('refused')
    expect(foreignLane.refused[0]?.blockedReason).toContain(
      'not an authorized ready independent lane',
    )

    // Compatible capacity exhaustion blocks the mechanical action explicitly.
    const full = planSessionReviewActions({
      reviewId: 'review-4',
      createdAt: 4000,
      findings: [reviewFinding('full', { obligationId: 'ob-full' })],
      proposals: [
        {
          kind: 'dispatch_lane',
          description: 'Dispatch lane 2 without a slot',
          laneId: 'lane-2',
          obligationId: 'ob-full',
        },
      ],
      authority: {
        authorization: reviewAuthorization,
        readyLaneIds: ['lane-2'],
        availableCapacity: 0,
      },
    })
    expect(full.executable).toHaveLength(0)
    expect(full.refused[0]).toMatchObject({ status: 'blocked' })
    expect(full.refused[0]?.blockedReason).toContain('no compatible capacity')
    expect(full.findings[0]?.blockedReason).toContain('capacity')
  })

  it('routes owner decisions to clarification, keeps no-action actions inert, and rolls subagent requests to the lead', () => {
    const plan = planSessionReviewActions({
      reviewId: 'review-5',
      createdAt: 5000,
      findings: [
        reviewFinding('owner', { obligationId: 'ob-owner' }),
        reviewFinding('forced-owner', { obligationId: 'ob-forced' }),
        reviewFinding('steer', {
          suggestedAction: 'Split the serial plan into independent sections',
        }),
        reviewFinding('process', { obligationId: 'ob-process' }),
        reviewFinding('nothing'),
      ],
      proposals: [
        {
          kind: 'owner_clarification',
          description: 'Which billing boundary is authoritative?',
          owner: 'lead',
          obligationId: 'ob-owner',
        },
        {
          kind: 'agent_steer',
          description: 'Confirm scope expansion with owner',
          requiresOwnerDecision: true,
          obligationId: 'ob-forced',
        },
        {
          kind: 'flag_process_failure',
          description: 'Repeated failed command needs repair',
          obligationId: 'ob-process',
        },
      ],
    })
    expect(plan.ownerClarifications).toHaveLength(2)
    expect(plan.ownerClarifications[0]).toMatchObject({
      kind: 'owner_clarification',
      delivery: 'owner_clarification',
      status: 'pending',
      owner: 'lead',
    })
    expect(plan.ownerClarifications[1]?.kind).toBe('agent_steer')
    expect(plan.steers).toHaveLength(2)
    expect(plan.steers.map((action) => action.description).sort()).toEqual([
      'Repeated failed command needs repair',
      'Split the serial plan into independent sections',
    ])
    const steer = plan.steers.find((action) => action.description.startsWith('Split the serial'))
    expect(steer).toMatchObject({
      kind: 'agent_steer',
      delivery: 'agent_steer',
      status: 'pending',
      owner: 'lead',
    })
    expect(steer?.verificationCriterion).toBeTruthy()
    expect(plan.executable).toHaveLength(0)

    // No-action findings are recorded for projection but never delivered or executed.
    const noAction = plan.actions.filter((action) => action.delivery === 'no_action')
    expect(noAction).toHaveLength(1)
    expect(noAction[0]).toMatchObject({
      kind: 'no_action',
      delivery: 'no_action',
      status: 'no_action',
      owner: 'lead',
    })
    expect(plan.executable).not.toContain(noAction[0])
    expect(plan.steers).not.toContain(noAction[0])
    expect(plan.ownerClarifications).not.toContain(noAction[0])
    expect(plan.refused).not.toContain(noAction[0])
    expect(plan.findings[4]).toMatchObject({
      findingId: 'nothing',
      owner: 'lead',
      delivery: 'no_action',
      status: 'no_action',
    })
    expect(plan.findings[4]?.actionIds).toEqual([noAction[0]?.id])

    // Every finding ends with an owner, an action, or an explicit blocked reason.
    for (const disposition of plan.findings) {
      expect(disposition.owner.trim()).not.toBe('')
      expect(
        disposition.actionIds.length > 0 || (disposition.blockedReason ?? '').trim() !== '',
      ).toBe(true)
    }

    // A subagent cannot dispatch workers itself; the request rolls up to the lead.
    const rolled = planSessionReviewActions({
      reviewId: 'review-6',
      createdAt: 6000,
      findings: [reviewFinding('subagent-dispatch')],
      proposals: [
        {
          kind: 'dispatch_lane',
          description: 'Add another worker for independent lane 2',
          laneId: 'lane-2',
        },
      ],
      authority: {
        authorization: reviewAuthorization,
        readyLaneIds: ['lane-2'],
        availableCapacity: 2,
        subagent: true,
        leadOwner: 'lead',
      },
    })
    expect(rolled.executable).toHaveLength(0)
    expect(rolled.steers).toHaveLength(1)
    expect(rolled.steers[0]).toMatchObject({
      kind: 'dispatch_lane',
      delivery: 'agent_steer',
      status: 'pending',
      owner: 'lead',
    })
    expect(rolled.steers[0]?.reason).toContain('rolled up to lead')
  })

  it('refuses parallel-prohibited and dependent lane dispatches through scheduler admission', () => {
    const ready = reviewLaneSchedulerFixture()
    expect(
      evaluateReviewLaneAction(ready.state, 'exec-alpha', 'alpha#1', ready.environment),
    ).toMatchObject({ eligible: true, disposition: 'launch' })

    const prohibited = reviewLaneSchedulerFixture({ parallel: false })
    const prohibitedDecision = evaluateReviewLaneAction(
      prohibited.state,
      'exec-alpha',
      'alpha#1',
      prohibited.environment,
    )
    expect(prohibitedDecision.eligible).toBe(false)
    expect(prohibitedDecision.reason).toContain('parallel')
    const prohibitedPlan = planSessionReviewActions({
      reviewId: 'review-parallel',
      createdAt: 1000,
      findings: [reviewFinding('parallel', { obligationId: 'ob-parallel' })],
      proposals: [
        {
          kind: 'dispatch_lane',
          description: 'Dispatch alpha lane',
          laneId: 'alpha#1',
          obligationId: 'ob-parallel',
        },
      ],
      authority: {
        authorization: prohibited.authorization,
        readyLaneIds: [],
        unavailableLaneReasons: { 'alpha#1': prohibitedDecision.reason ?? '' },
        availableCapacity: 2,
      },
    })
    expect(prohibitedPlan.executable).toHaveLength(0)
    expect(prohibitedPlan.refused[0]).toMatchObject({
      status: 'refused',
      laneId: 'alpha#1',
    })
    expect(prohibitedPlan.refused[0]?.blockedReason).toContain('parallel')

    const dependent = reviewLaneSchedulerFixture({ dependencies: ['alpha#0'] })
    const dependentDecision = evaluateReviewLaneAction(
      dependent.state,
      'exec-alpha',
      'alpha#1',
      dependent.environment,
    )
    expect(dependentDecision.eligible).toBe(false)
    expect(dependentDecision.reason).toContain('dependency')
    const dependentPlan = planSessionReviewActions({
      reviewId: 'review-dependent',
      createdAt: 2000,
      findings: [reviewFinding('dependent', { obligationId: 'ob-dependent' })],
      proposals: [
        {
          kind: 'dispatch_lane',
          description: 'Dispatch blocked alpha lane',
          laneId: 'alpha#1',
          obligationId: 'ob-dependent',
        },
      ],
      authority: {
        authorization: dependent.authorization,
        readyLaneIds: [],
        unavailableLaneReasons: { 'alpha#1': dependentDecision.reason ?? '' },
        availableCapacity: 2,
      },
    })
    expect(dependentPlan.executable).toHaveLength(0)
    expect(dependentPlan.refused[0]).toMatchObject({
      status: 'refused',
      laneId: 'alpha#1',
    })
    expect(dependentPlan.refused[0]?.blockedReason).toContain('dependency')
  })

  it('carries verified owner-decision obligations into planning with priority over no-action and steer', () => {
    const plan = planSessionReviewActions({
      reviewId: 'review-owner-obligation',
      createdAt: 3000,
      ownerDecisionObligationIds: ['ob-choice', 'ob-choice-no-action'],
      findings: [
        reviewFinding('choice', { obligationId: 'ob-choice' }),
        reviewFinding('choice-no-action', { obligationId: 'ob-choice-no-action' }),
      ],
      proposals: [
        {
          kind: 'agent_steer',
          description: 'Confirm the boundary with the owner',
          obligationId: 'ob-choice',
        },
        {
          kind: 'no_action',
          description: 'No automatic action for the owner choice',
          obligationId: 'ob-choice-no-action',
        },
      ],
    })
    expect(plan.steers).toHaveLength(0)
    expect(plan.ownerClarifications).toHaveLength(2)
    expect(plan.ownerClarifications[0]).toMatchObject({
      kind: 'agent_steer',
      delivery: 'owner_clarification',
      status: 'pending',
      description: 'Confirm the boundary with the owner',
    })
    expect(plan.ownerClarifications[1]).toMatchObject({
      kind: 'no_action',
      delivery: 'owner_clarification',
      status: 'pending',
      description: 'No automatic action for the owner choice',
    })
  })

  it('scopes action ids to the review and keeps colliding proposal ids as distinct actions', () => {
    const plan = planSessionReviewActions({
      reviewId: 'review-collision',
      createdAt: 4000,
      findings: [
        reviewFinding('finding-a', { obligationId: 'ob-a' }),
        reviewFinding('finding-b', { obligationId: 'ob-b' }),
      ],
      proposals: [
        {
          id: 'same-id',
          kind: 'no_action',
          description: 'No action for A',
          obligationId: 'ob-a',
        },
        {
          id: 'same-id',
          kind: 'owner_clarification',
          description: 'Which option applies to B?',
          obligationId: 'ob-b',
        },
      ],
    })
    expect(plan.actions).toHaveLength(2)
    expect(new Set(plan.actions.map((action) => action.id)).size).toBe(2)
    expect(plan.ownerClarifications).toHaveLength(1)
    expect(plan.ownerClarifications[0]).toMatchObject({
      kind: 'owner_clarification',
      description: 'Which option applies to B?',
    })
    expect(plan.findings.find((finding) => finding.findingId === 'finding-a')).toMatchObject({
      delivery: 'no_action',
      status: 'no_action',
    })
    expect(plan.findings.find((finding) => finding.findingId === 'finding-b')).toMatchObject({
      delivery: 'owner_clarification',
      status: 'pending',
    })
    const otherSession = planSessionReviewActions({
      reviewId: 'review-other-root',
      createdAt: 4000,
      findings: [reviewFinding('finding-other')],
      proposals: [
        {
          id: 'same-id',
          kind: 'owner_clarification',
          description: 'Which option applies to the other root?',
        },
      ],
    })
    expect(otherSession.actions[0]?.id).toBeDefined()
    expect(plan.actions.map((action) => action.id)).not.toContain(otherSession.actions[0]?.id)
  })
})

describe('session review bottlenecks', () => {
  it('retains stable identity and first-seen age and verifies released, persisted, and changed outcomes', () => {
    expect(sessionReviewBottleneckSignature(' blocked_gate ', ' lane-1 ')).toBe(
      'blocked_gate::lane-1',
    )
    expect(sessionReviewBottleneckSignature(' blocked_gate ', '   ')).toBe('blocked_gate')

    const first = assessSessionReviewBottlenecks({
      now: 1000,
      observations: [
        {
          cause: 'blocked_gate',
          subject: 'lane-1',
          owner: 'lead',
          description: 'lane 1 waits on gate',
          remedyActionId: 'act-release',
          expectedEffect: 'gate releases',
          verificationCriterion: 'commit observed',
        },
        {
          cause: 'idle_capacity',
          subject: 'lane-3',
          owner: 'lead',
          remedyActionId: 'act-persist',
        },
        {
          cause: 'repeated_failure',
          subject: 'build',
          owner: 'lead',
          remedyActionId: 'act-change',
        },
      ],
    })
    expect(first.bottlenecks).toHaveLength(3)
    expect(first.outcomes).toHaveLength(0)
    const releasedPrior = first.bottlenecks[0]
    const persistedPrior = first.bottlenecks[1]
    const changedPrior = first.bottlenecks[2]
    expect(releasedPrior).toMatchObject({
      signature: 'blocked_gate::lane-1',
      status: 'open',
      firstSeenAt: 1000,
      lastSeenAt: 1000,
      remedyActionId: 'act-release',
      expectedEffect: 'gate releases',
      verificationCriterion: 'commit observed',
      owner: 'lead',
    })
    expect(new Set(first.bottlenecks.map((bottleneck) => bottleneck.id)).size).toBe(3)

    const second = assessSessionReviewBottlenecks({
      now: 5000,
      previous: first.bottlenecks,
      observations: [
        {
          cause: 'blocked_gate',
          subject: 'lane-1',
          releaseObserved: true,
          evidence: 'gate unblocked by commit abc123',
        },
        {
          cause: 'idle_capacity',
          subject: 'lane-3',
          evidence: 'lane 3 still idle after dispatch',
        },
        {
          id: changedPrior?.id,
          cause: 'flaky_gate',
          subject: 'build',
          changedObserved: true,
          evidence: 'failure moved to a different gate',
        },
      ],
    })
    const released = second.bottlenecks.find((bottleneck) => bottleneck.id === releasedPrior?.id)
    expect(released).toMatchObject({
      status: 'released',
      firstSeenAt: 1000,
      lastSeenAt: 5000,
      remedyActionId: 'act-release',
    })
    expect(released?.lastOutcome).toMatchObject({
      bottleneckId: releasedPrior?.id,
      actionId: 'act-release',
      outcome: 'released',
      observedAt: 5000,
      evidence: 'gate unblocked by commit abc123',
    })
    const persisted = second.bottlenecks.find((bottleneck) => bottleneck.id === persistedPrior?.id)
    expect(persisted).toMatchObject({
      signature: 'idle_capacity::lane-3',
      status: 'open',
      firstSeenAt: 1000,
      lastSeenAt: 5000,
      remedyActionId: 'act-persist',
    })
    expect(persisted?.lastOutcome).toMatchObject({
      actionId: 'act-persist',
      outcome: 'persisted',
      observedAt: 5000,
    })
    const changed = second.bottlenecks.find((bottleneck) => bottleneck.id === changedPrior?.id)
    expect(changed).toMatchObject({
      id: changedPrior?.id,
      signature: 'flaky_gate::build',
      status: 'changed',
      firstSeenAt: 1000,
      lastSeenAt: 5000,
    })
    expect(changed?.lastOutcome).toMatchObject({
      actionId: 'act-change',
      outcome: 'changed',
      observedAt: 5000,
      evidence: 'failure moved to a different gate',
    })
    expect(second.outcomes).toHaveLength(3)
    expect(second.active.map((bottleneck) => bottleneck.id)).not.toContain(releasedPrior?.id)
    expect(second.active.map((bottleneck) => bottleneck.id)).toContain(persistedPrior?.id)

    // Unrelated events and newly observed bottlenecks do not reset identity or age.
    const third = assessSessionReviewBottlenecks({
      now: 9000,
      previous: second.bottlenecks,
      observations: [
        {
          cause: 'idle_capacity',
          subject: 'lane-3',
          evidence: 'still idle',
        },
        { cause: 'new_issue', subject: 'lane-4', owner: 'lead' },
      ],
    })
    const retained = third.bottlenecks.find((bottleneck) => bottleneck.id === persistedPrior?.id)
    expect(retained).toMatchObject({
      id: persistedPrior?.id,
      firstSeenAt: 1000,
      lastSeenAt: 9000,
      status: 'open',
    })
    const untouched = third.bottlenecks.find((bottleneck) => bottleneck.id === changedPrior?.id)
    expect(untouched).toMatchObject({
      id: changedPrior?.id,
      firstSeenAt: 1000,
      lastSeenAt: 5000,
      status: 'changed',
    })
    const fresh = third.bottlenecks.find((bottleneck) => bottleneck.cause === 'new_issue')
    expect(fresh).toMatchObject({ status: 'open', firstSeenAt: 9000, lastSeenAt: 9000 })
    expect(untouched?.lastOutcome?.outcome).toBe('changed')
  })

  it('links a new pending review action as the next remedy without losing prior age', () => {
    const initial = assessSessionReviewBottlenecks({
      now: 1000,
      observations: [
        {
          cause: 'idle_capacity',
          subject: 'lane-3',
          owner: 'lead',
          remedyActionId: 'act-old',
        },
      ],
    })
    const prior = initial.bottlenecks[0]
    if (prior === undefined) throw new Error('expected bottleneck')
    const action = planSessionReviewActions({
      reviewId: 'review-7',
      createdAt: 4000,
      findings: [reviewFinding('idle', { bottleneckId: prior.id })],
      proposals: [
        {
          kind: 'dispatch_lane',
          description: 'Dispatch idle lane 3',
          laneId: 'lane-3',
          bottleneckId: prior.id,
        },
      ],
      authority: {
        authorization: {
          ...reviewAuthorization,
          units: ['lane-3'],
          allowedPaths: { 'lane-3': ['src/b.ts'] },
        },
        readyLaneIds: ['lane-3'],
        availableCapacity: 1,
      },
    })
    const nextAction = action.executable[0]
    if (nextAction === undefined) throw new Error('expected executable action')
    const next = assessSessionReviewBottlenecks({
      now: 5000,
      previous: [prior],
      observations: [{ cause: 'idle_capacity', subject: 'lane-3', evidence: 'still idle' }],
      actions: [nextAction],
    })
    const updated = next.bottlenecks[0]
    expect(updated?.id).toBe(prior.id)
    expect(updated?.firstSeenAt).toBe(1000)
    expect(updated?.remedyActionId).toBe(nextAction.id)
    expect(updated?.expectedEffect).toBe('Dispatch idle lane 3')
    expect(updated?.lastOutcome).toMatchObject({
      actionId: 'act-old',
      outcome: 'persisted',
      observedAt: 5000,
    })
  })

  it('verifies every executed measure for one problem and retains root-bound age across reviews', () => {
    const action = (id: string): SessionReviewAction => ({
      id,
      kind: 'agent_steer',
      delivery: 'agent_steer',
      description: `Repair measured by ${id}`,
      owner: 'lead',
      status: 'executed',
      bottleneckId: 'bn-shared',
      createdAt: 1,
    })
    const first = assessSessionReviewBottlenecks({
      now: 1000,
      rootSessionId: 'root-measure',
      observations: [{ id: 'bn-shared', cause: 'blocked_gate', subject: 'lane-1' }],
      actions: [action('measure-a'), action('measure-b')],
    })
    const initial = first.bottlenecks[0]
    expect(initial).toMatchObject({
      id: 'bn-shared',
      firstSeenAt: 1000,
      rootSessionId: 'root-measure',
    })
    expect(initial?.remedyActionIds).toEqual(['measure-a', 'measure-b'])
    const persisted = assessSessionReviewBottlenecks({
      now: 5000,
      rootSessionId: 'root-measure',
      previous: first.bottlenecks,
      observations: [{ cause: 'blocked_gate', subject: 'lane-1', evidence: 'still blocked' }],
    })
    expect(
      persisted.outcomes.map((outcome) => `${outcome.actionId ?? ''}:${outcome.outcome}`).sort(),
    ).toEqual(['measure-a:persisted', 'measure-b:persisted'])
    const stillOpen = persisted.bottlenecks.find((bottleneck) => bottleneck.id === 'bn-shared')
    expect(stillOpen).toMatchObject({
      firstSeenAt: 1000,
      lastSeenAt: 5000,
      status: 'open',
      rootSessionId: 'root-measure',
    })
    const released = assessSessionReviewBottlenecks({
      now: 9000,
      rootSessionId: 'root-measure',
      previous: persisted.bottlenecks,
      observations: [
        {
          cause: 'blocked_gate',
          subject: 'lane-1',
          releaseObserved: true,
          evidence: 'gate cleared',
        },
      ],
    })
    expect(
      released.outcomes.map((outcome) => `${outcome.actionId ?? ''}:${outcome.outcome}`).sort(),
    ).toEqual(['measure-a:released', 'measure-b:released'])
    expect(released.bottlenecks.find((bottleneck) => bottleneck.id === 'bn-shared')).toMatchObject({
      firstSeenAt: 1000,
      status: 'released',
    })

    const laneFirst = assessSessionReviewBottlenecks({
      now: 1000,
      rootSessionId: 'root-lane',
      observations: [
        { cause: 'idle_capacity', subject: 'lane-3' },
        { cause: 'idle_capacity', subject: 'command' },
      ],
    })
    const laneSecond = assessSessionReviewBottlenecks({
      now: 2000,
      rootSessionId: 'root-lane',
      previous: laneFirst.bottlenecks,
      observations: [
        { cause: 'idle_capacity', subject: 'lane-3' },
        { cause: 'idle_capacity', subject: 'command' },
      ],
    })
    for (const bottleneck of laneSecond.bottlenecks) {
      const prior = laneFirst.bottlenecks.find((entry) => entry.id === bottleneck.id)
      expect(bottleneck.firstSeenAt).toBe(prior?.firstSeenAt)
      expect(bottleneck.firstSeenAt).toBe(1000)
      expect(bottleneck.rootSessionId).toBe('root-lane')
    }
  })
})

describe('session review coverage fact', () => {
  it('records a concise coverage fact when a review has no findings', () => {
    const fact = sessionReviewCoverageFact({
      reviewId: 'review-empty',
      coveredSessionIds: ['s-1', 's-2', 's-1'],
      coveredObligations: ['ob-1', 'ob-2', 'ob-1'],
      uncoveredObligations: [],
      findingIds: [],
      actionIds: [],
    })
    expect(fact).toBe(
      'review-empty covered 2 sessions and 2 obligations; 0 findings; 0 uncovered; no corrective action required',
    )
    expect(fact.length).toBeLessThan(240)

    const uncovered = sessionReviewCoverageFact({
      reviewId: 'review-partial',
      coveredSessionIds: ['s-1'],
      coveredObligations: ['ob-1'],
      uncoveredObligations: ['ob-2', 'ob-3', 'ob-4', 'ob-5'],
      findingIds: [],
    })
    expect(uncovered).toContain('1 session and 1 obligation')
    expect(uncovered).toContain('0 findings')
    expect(uncovered).toContain('4 uncovered (ob-2, ob-3, ob-4, ...)')
    expect(uncovered).toContain('no corrective action required')

    const withFinding = sessionReviewCoverageFact({
      reviewId: 'review-action',
      coveredSessionIds: ['s-1'],
      coveredObligations: ['ob-1'],
      findingIds: ['finding-1'],
      actionIds: ['action-1'],
    })
    expect(withFinding).toContain('1 finding')
    expect(withFinding).toContain('1 action planned')
    expect(withFinding).not.toContain('no corrective action required')
  })

  it('defaults an unowned finding to the lead and keeps an explicit blocked reason', () => {
    const plan = planSessionReviewActions({
      reviewId: 'review-8',
      createdAt: 8000,
      findings: [
        reviewFinding('unowned', { owner: undefined, suggestedAction: 'Review the serial plan' }),
        reviewFinding('blocked', { owner: 'lead', obligationId: 'ob-blocked' }),
      ],
      proposals: [
        {
          kind: 'dispatch_lane',
          description: 'Dispatch lane outside scope',
          laneId: 'lane-9',
          obligationId: 'ob-blocked',
        },
      ],
      authority: {
        authorization: reviewAuthorization,
        readyLaneIds: ['lane-2'],
        availableCapacity: 1,
      },
    })
    const unowned = plan.findings.find((disposition) => disposition.findingId === 'unowned')
    expect(unowned).toMatchObject({ owner: 'lead', delivery: 'agent_steer', status: 'pending' })
    expect(unowned?.actionIds).toHaveLength(1)
    const outside = plan.refused.find((action) =>
      action.blockedReason?.includes('not an authorized ready independent lane'),
    )
    expect(outside).toMatchObject({
      status: 'refused',
      delivery: 'direct_mechanical',
      laneId: 'lane-9',
    })
    const blockedFinding = plan.findings.find((disposition) => disposition.findingId === 'blocked')
    expect(blockedFinding).toMatchObject({ status: 'refused', owner: 'lead' })
    expect(blockedFinding?.blockedReason).toContain('not an authorized ready independent lane')
    expect(plan.executable).toHaveLength(0)
  })
})

describe('execution metrics', () => {
  it('measures avoidable slot-seconds only for usable capacity and ready work', () => {
    expect(avoidableSlotSeconds(10_000, 3, 3)).toBe(30)
    expect(avoidableSlotSeconds(10_000, 3, 0)).toBe(0)
    expect(avoidableSlotSeconds(10_000, 0, 3)).toBe(0)
    const metrics = new ExecutionMetrics()
    expect(
      metrics.recordIdleInterval({
        id: 'idle-1',
        from: 0,
        to: 10_000,
        unusedCompatibleSlots: 3,
        additionalAuthorizedReadyWork: 3,
      }),
    ).toBe(30)
    expect(
      metrics.recordIdleInterval({
        id: 'idle-1',
        from: 0,
        to: 10_000,
        unusedCompatibleSlots: 3,
        additionalAuthorizedReadyWork: 3,
      }),
    ).toBe(0)
    expect(
      metrics.recordIdleInterval({
        id: 'dependency-wait',
        from: 10_000,
        to: 20_000,
        unusedCompatibleSlots: 8,
        additionalAuthorizedReadyWork: 0,
      }),
    ).toBe(0)
    expect(metrics.snapshot().idle.avoidableSlotSeconds).toBe(30)
  })

  it('records every D15 phase duration separately', () => {
    const metrics = new ExecutionMetrics()
    const phases = [
      'decision',
      'preparation',
      'provider_startup',
      'assessment',
      'review_admission',
      'review_startup',
      'lead_return',
      'integration_wait',
      'discovery',
    ] as const
    phases.forEach((phase, index) => {
      expect(
        metrics.recordDuration(phase, { id: `${phase}-1`, from: 100, to: 100 + (index + 1) }),
      ).toBe(true)
    })
    // Duplicate sample id is not charged twice.
    expect(metrics.recordDuration('decision', { id: 'decision-1', from: 100, to: 999 })).toBe(false)
    const snapshotMetrics = metrics.snapshot()
    expect(snapshotMetrics.durations.decision?.count).toBe(1)
    expect(snapshotMetrics.durations.decision?.maxMs).toBe(1)
    expect(snapshotMetrics.durations.review_startup?.maxMs).toBe(6)
    expect(snapshotMetrics.durations.lead_return?.count).toBe(1)
    expect(snapshotMetrics.durations.integration_wait?.count).toBe(1)
    expect(snapshotMetrics.deliveryMs).toBeNull()
    metrics.recordDelivery(1000, 4000)
    metrics.recordOverhead('planning', 12.5)
    expect(metrics.snapshot().deliveryMs).toBe(3000)
    expect(metrics.snapshot().overhead.planning).toBe(12.5)
  })

  it('charges mixed timer/event captures once to events and keeps missing usage unknown', () => {
    const metrics = new ExecutionMetrics()
    const timerOnly = metrics.recordAssessment({
      assessmentId: 'assessment-timer',
      triggers: [{ triggerId: 't-1', kind: 'progress_expiry', observedAt: 100 }],
      validatedAt: 250,
      route: 'spawn:deepseek-flash',
      cause: 'under_decomposition',
      attempts: 2,
      retries: 1,
      usage: [
        { attempt: 1, inputTokens: 100, outputTokens: 20 },
        { attempt: 2, retry: true, inputTokens: 50, outputTokens: 10 },
      ],
      examined: 2,
      outstanding: 4,
      splits: [{ id: 's-1', validated: true, reachedOverlappingExecution: false }],
    })
    expect(timerOnly).toBe(true)
    // Duplicate assessment id is ignored.
    expect(
      metrics.recordAssessment({
        assessmentId: 'assessment-timer',
        triggers: [{ triggerId: 't-1', kind: 'progress_expiry', observedAt: 100 }],
        validatedAt: 250,
        route: 'spawn:deepseek-flash',
        examined: 2,
        outstanding: 4,
      }),
    ).toBe(false)

    const mixed = metrics.recordAssessment({
      assessmentId: 'assessment-mixed',
      triggers: [
        { triggerId: 't-2', kind: 'progress_expiry', observedAt: 300 },
        { triggerId: 'e-1', kind: 'worker_end', observedAt: 320 },
      ],
      validatedAt: 400,
      route: 'spawn:deepseek-flash',
      cause: 'under_decomposition',
      inputTokens: 10,
      outputTokens: 5,
      examined: 4,
      outstanding: 4,
      splits: [{ id: 's-2', validated: true, reachedOverlappingExecution: true }],
    })
    expect(mixed).toBe(true)

    const missing = metrics.recordAssessment({
      assessmentId: 'assessment-missing',
      triggers: [{ triggerId: 'e-2', kind: 'review_result', observedAt: 500 }],
      validatedAt: 550,
      route: 'spawn:deepseek-flash',
      cause: 'delayed_review',
      examined: 1,
      outstanding: 4,
    })
    expect(missing).toBe(true)

    // A repeated trigger id in another assessment is not counted again.
    metrics.recordAssessment({
      assessmentId: 'assessment-retry',
      triggers: [{ triggerId: 'e-2', kind: 'review_result', observedAt: 500 }],
      validatedAt: 700,
      route: 'spawn:deepseek-flash',
      inputTokens: 1,
      outputTokens: 1,
      examined: 1,
      outstanding: 4,
    })

    const result = metrics.snapshot().assessments
    expect(result.triggerCounts).toEqual({ timer: 2, event: 2 })
    expect(result.mixedCaptures).toBe(1)
    expect(result.buckets.timer.assessments).toBe(1)
    expect(result.buckets.timer.attempts).toBe(2)
    expect(result.buckets.timer.retries).toBe(1)
    expect(result.buckets.timer.inputTokens).toBe(150)
    expect(result.buckets.timer.outputTokens).toBe(30)
    expect(result.buckets.events.assessments).toBe(3)
    expect(result.buckets.events.inputTokens).toBe(11)
    expect(result.buckets.events.outputTokens).toBe(6)
    expect(result.unknownUsageAssessments).toBe(1)
    expect(result.inputTokens).toBe(161)
    expect(result.outputTokens).toBe(36)
    expect(result.totalTokens).toBe(197)
    expect(result.coverage).toEqual({ examined: 8, outstanding: 16, ratio: 8 / 16 })
    expect(result.latency.count).toBe(4)
    expect(result.proposedSplits).toBe(2)
    expect(result.usefulSplits).toBe(1)
    // One assessment has missing usage, so the global denominator is incomplete.
    expect(result.yieldPer1000Tokens).toBeNull()
    // The known cause's denominator is complete and remains measurable.
    expect(result.yieldByCause.under_decomposition).toBeCloseTo(1000 / 195)
    expect(result.byCause.delayed_review?.unknownUsageAssessments).toBe(1)
    expect(result.routes['spawn:deepseek-flash']).toBe(4)
  })

  it('deduplicates identified attempts and splits and marks partial usage unknown', () => {
    const metrics = new ExecutionMetrics()
    metrics.recordAssessment({
      assessmentId: 'assessment-duplicate',
      triggers: [{ triggerId: 'dup-1', kind: 'progress_expiry', observedAt: 100 }],
      validatedAt: 200,
      route: 'spawn:deepseek-flash',
      cause: 'under_decomposition',
      usage: [
        { attempt: 1, inputTokens: 100, outputTokens: 0 },
        { attempt: 1, inputTokens: 100, outputTokens: 0 },
      ],
      examined: 1,
      outstanding: 1,
      splits: [
        { id: 'split-dup', validated: true, reachedOverlappingExecution: true },
        { id: 'split-dup', validated: true, reachedOverlappingExecution: true },
      ],
    })
    let snapshot = metrics.snapshot().assessments
    expect(snapshot.attempts).toBe(1)
    expect(snapshot.totalTokens).toBe(100)
    expect(snapshot.proposedSplits).toBe(1)
    expect(snapshot.usefulSplits).toBe(1)
    expect(snapshot.unknownUsageAssessments).toBe(0)
    expect(snapshot.yieldPer1000Tokens).toBeCloseTo(10)

    metrics.recordAssessment({
      assessmentId: 'assessment-partial',
      triggers: [{ triggerId: 'partial-1', kind: 'worker_end', observedAt: 300 }],
      validatedAt: 400,
      route: 'spawn:deepseek-flash',
      cause: 'delayed_review',
      attempts: 2,
      retries: 1,
      usage: [{ attempt: 1, inputTokens: 100, outputTokens: 0 }],
      examined: 1,
      outstanding: 1,
    })
    snapshot = metrics.snapshot().assessments
    expect(snapshot.attempts).toBe(3)
    expect(snapshot.retries).toBe(1)
    expect(snapshot.totalTokens).toBe(200)
    expect(snapshot.unknownUsageAssessments).toBe(1)
    expect(snapshot.byCause.delayed_review?.unknownUsageAssessments).toBe(1)
    expect(snapshot.yieldPer1000Tokens).toBeNull()
  })

  it('measures drift and reports never-drifted runs separately', () => {
    const measured = measureDrift([
      { at: 0, activeWriters: 2, independentRunnable: 2 },
      { at: 10_000, activeWriters: 1, independentRunnable: 2 },
      { at: 25_000, activeWriters: 2, independentRunnable: 2 },
    ])
    expect(measured.overlapped).toBe(true)
    expect(measured.driftDetected).toBe(true)
    expect(measured.driftMs).toBe(10_000)
    expect(measured.restoredOverlapMs).toBe(15_000)
    const noDrift = measureDrift([
      { at: 0, activeWriters: 2, independentRunnable: 2 },
      { at: 10_000, activeWriters: 1, independentRunnable: 0 },
    ])
    expect(noDrift.overlapped).toBe(true)
    expect(noDrift.driftDetected).toBe(false)
    expect(noDrift.driftMs).toBeNull()
    const neverOverlapped = measureDrift([{ at: 0, activeWriters: 1, independentRunnable: 5 }])
    expect(neverOverlapped.overlapped).toBe(false)

    const metrics = new ExecutionMetrics()
    metrics.recordDrift('run-drifted', [
      { at: 0, activeWriters: 2, independentRunnable: 2 },
      { at: 10_000, activeWriters: 1, independentRunnable: 2 },
      { at: 25_000, activeWriters: 2, independentRunnable: 2 },
    ])
    metrics.recordDrift('run-drifted', [])
    metrics.recordDrift('run-clean', [
      { at: 0, activeWriters: 2, independentRunnable: 2 },
      { at: 10_000, activeWriters: 1, independentRunnable: 0 },
    ])
    const drift = metrics.snapshot().drift
    expect(drift.runs).toBe(2)
    expect(drift.driftedRuns).toBe(1)
    expect(drift.runsWithoutDrift).toBe(1)
    expect(drift.totalDriftMs).toBe(10_000)
    expect(drift.totalRestoredOverlapMs).toBe(15_000)
  })
})

describe('managed checkpoint coverage and both gates', () => {
  it('projects eight live lanes and one verified wait deterministically', () => {
    const live = Array.from({ length: 8 }, (_, index) =>
      liveLane(`lane-${String(index + 1)}`, `fp-lane-${String(index + 1)}`),
    )
    const queued = [queuedLane('lane-9', 'fp-lane-9', { firstWaitingAt: 500 })]
    const base = snapshot({ live, queued })
    const projection = buildCheckpointCoverage(base)
    expect(projection.inlineLiveLaneIds).toEqual(live.map((lane) => lane.laneId))
    expect(projection.overflowLiveLaneIds).toEqual([])
    expect(projection.coverage.queuedCount).toBe(1)
    expect(projection.coverage.liveOverflowCount).toBe(0)
    expect(projection.coverage.remainingCount).toBe(0)
    expect(projection.coverage.inventoryDigest).toMatch(/^[a-f0-9]{64}$/)
    // Reordered input produces the same deterministic reference.
    const reordered = buildCheckpointCoverage({ ...base, live: [...live].reverse() })
    expect(reordered).toEqual(projection)

    const lanes = live.map((lane) => laneRecord(lane.laneId, lane.fingerprint))
    const record = signedRecord({
      version: 2,
      checkpoint: CHECKPOINT_ID,
      callId: 'call-cp',
      revision: 1,
      outcome: 'continue',
      decisions: [],
      lanes,
      laneFingerprints: fingerprintMap(live.map((lane) => [lane.laneId, lane.fingerprint])),
      managedCoverage: projection.coverage,
      bottleneck: {
        id: 'bn-1',
        owner: 'lead',
        action: 'lead_action',
        blockingLanes: ['lane-9'],
        targets: ['src/a.ts'],
      },
      next: 'wait for a slot',
    })
    const context: ManagedCheckpointGateContext = { snapshot: base }
    expect(checkpointLaneIssue(record, WORKSPACE, [], record, 400, context)).toBeUndefined()

    // A waiting lane cannot displace a required live entry.
    const displaced = signedRecord({
      ...record,
      lanes: [...lanes.slice(0, 7), laneRecord('lane-9', 'fp-lane-9')],
    })
    expect(checkpointLaneIssue(displaced, WORKSPACE, [], displaced, 400, context)).toContain(
      'lane-8',
    )

    // A ninth inline lane is rejected by the bounded coverage check.
    expect(
      validateManagedCheckpointCoverage({
        snapshot: base,
        coverage: projection.coverage,
        inlineLaneIds: [...lanes.map((lane) => String(lane.id)), 'lane-9'],
      }),
    ).toContain('at most 8')
  })

  it('requires all required live lanes inline for overflow and rejects omissions, relabels and fingerprints', () => {
    const live = Array.from({ length: 10 }, (_, index) =>
      liveLane(`lane-${String(index + 1).padStart(2, '0')}`, `fp-${String(index + 1)}`, {
        ...(index === 4 ? { lead: true, owner: 'lead' } : {}),
      }),
    )
    const base = snapshot({
      live,
      checkpointReferencedLaneIds: ['lane-09'],
    })
    const selected = selectInlineLiveLaneIds(base)
    expect(selected.inline).toEqual([
      'lane-05',
      'lane-09',
      'lane-01',
      'lane-02',
      'lane-03',
      'lane-04',
      'lane-06',
      'lane-07',
    ])
    expect(selected.overflow).toEqual(['lane-08', 'lane-10'])
    const projection = buildCheckpointCoverage(base)
    expect(projection.coverage.liveOverflowCount).toBe(2)
    expect(projection.coverage.liveOverflowDigest).toMatch(/^[a-f0-9]{64}$/)

    const required = selected.inline
    const lanes = required.map((id) =>
      laneRecord(
        id,
        live.find((lane) => lane.laneId === id)?.fingerprint as string,
        id === 'lane-05' ? 'lead' : `owner-${id}`,
      ),
    )
    const record = signedRecord({
      version: 2,
      checkpoint: CHECKPOINT_ID,
      callId: 'call-cp',
      revision: 1,
      outcome: 'continue',
      decisions: [],
      lanes,
      laneFingerprints: fingerprintMap(
        required.map((id) => [id, live.find((lane) => lane.laneId === id)?.fingerprint as string]),
      ),
      managedCoverage: projection.coverage,
      next: 'continue',
    })
    const context = { snapshot: base }
    expect(checkpointLaneIssue(record, WORKSPACE, [], record, 400, context)).toBeUndefined()

    // Replacing a required inline lane with an overflow lane is refused.
    const replaced = signedRecord({
      ...record,
      lanes: [...lanes.slice(0, 7), laneRecord('lane-08', 'fp-8')],
    })
    expect(checkpointLaneIssue(replaced, WORKSPACE, [], replaced, 400, context)).toContain(
      'lane-07',
    )

    // A relabelled live worker cannot hide behind lead ownership.
    const relabeled = signedRecord({
      ...record,
      lanes: lanes.map((lane) => (lane.id === 'lane-09' ? { ...lane, owner: 'lead' } : lane)),
    })
    expect(checkpointLaneIssue(relabeled, WORKSPACE, [], relabeled, 400, context)).toContain(
      'relabels',
    )

    // A mismatched fingerprint is refused.
    const wrongFingerprint = signedRecord({
      ...record,
      laneFingerprints: fingerprintMap(
        required.map((id) => [
          id,
          id === 'lane-01'
            ? 'wrong-fp'
            : (live.find((lane) => lane.laneId === id)?.fingerprint as string),
        ]),
      ),
    })
    expect(
      checkpointLaneIssue(wrongFingerprint, WORKSPACE, [], wrongFingerprint, 400, context),
    ).toContain('fingerprint')
  })

  it('validates the current fingerprint of every overflow live lane beyond eight rows', () => {
    const live = Array.from({ length: 9 }, (_, index) =>
      liveLane(`lane-${String(index + 1)}`, `fp-lane-${String(index + 1)}`),
    )
    const base = snapshot({ live, writingLimit: 12, runtimeLimit: 12 })
    const projection = buildCheckpointCoverage(base)
    expect(projection.inlineLiveLaneIds).toHaveLength(8)
    expect(projection.overflowLiveLaneIds).toEqual(['lane-9'])
    const inline = projection.inlineLiveLaneIds.map((id) => live.find((lane) => lane.laneId === id))
    const lanes = inline.map((lane) => {
      if (lane === undefined) throw new Error('missing inline lane')
      return laneRecord(lane.laneId, lane.fingerprint)
    })
    const record = signedRecord({
      version: 2,
      checkpoint: CHECKPOINT_ID,
      callId: 'call-cp',
      revision: 1,
      outcome: 'continue',
      decisions: [],
      lanes,
      laneFingerprints: fingerprintMap(
        inline.map((lane) => [lane?.laneId as string, lane?.fingerprint as string]),
      ),
      managedCoverage: projection.coverage,
      next: 'continue',
    })
    const fingerprints: Record<string, string> = {}
    for (const lane of live) fingerprints[lane.laneId] = lane.fingerprint
    const context = { snapshot: base, currentFingerprints: fingerprints }
    expect(checkpointLaneIssue(record, WORKSPACE, [], record, 400, context)).toBeUndefined()

    // The ninth (overflow) lane still binds its live assignment fingerprint.
    const staleOverflow = {
      ...context,
      currentFingerprints: { ...fingerprints, 'lane-9': 'stale-fp' },
    }
    expect(checkpointLaneIssue(record, WORKSPACE, [], record, 400, staleOverflow)).toContain(
      'lane-9',
    )
    const closeBottleneck = {
      id: 'bn-overflow',
      owner: 'lead',
      action: 'lead_action',
      blockingLanes: [],
      targets: ['src/a.ts'],
    }
    const closeArgs = {
      outcome: 'continue',
      lanes,
      bottleneck: closeBottleneck,
      next: 'continue',
    }
    const closeRecord = signedRecord({
      ...record,
      callId: 'call-close',
      bottleneck: closeBottleneck,
      next: 'continue',
    })
    expect(
      checkpointCloseIssue({
        record: closeRecord,
        checkpointId: CHECKPOINT_ID,
        observations: [
          workCheckpointObservation(closeRecord, 10, 'call-close', closeArgs),
          {
            toolName: 'edit',
            arguments: { path: 'src/a.ts' },
            ok: true,
            seq: 11,
          },
        ],
        bottleneckAge: 2,
        workspace: WORKSPACE,
        checkpointArguments: closeArgs,
        checkpointSeq: 10,
        managed: context,
      }),
    ).toBeUndefined()
    expect(
      checkpointCloseIssue({
        record: closeRecord,
        checkpointId: CHECKPOINT_ID,
        observations: [
          workCheckpointObservation(closeRecord, 10, 'call-close', closeArgs),
          {
            toolName: 'edit',
            arguments: { path: 'src/a.ts' },
            ok: true,
            seq: 11,
          },
        ],
        bottleneckAge: 2,
        workspace: WORKSPACE,
        checkpointArguments: closeArgs,
        checkpointSeq: 10,
        managed: staleOverflow,
      }),
    ).toContain('lane-9')
  })

  it('rejects stale coverage, membership races and blocked/non-capacity evidence changes', () => {
    const live = [liveLane('lane-1', 'fp-1'), liveLane('lane-2', 'fp-2')]
    const base = snapshot({
      live,
      queued: [queuedLane('lane-3', 'fp-3')],
      remaining: [{ id: 'lane-4', kind: 'lane', state: 'blocked', evidence: 'awaits contract' }],
    })
    const projection = buildCheckpointCoverage(base)
    const record = signedRecord({
      version: 2,
      checkpoint: CHECKPOINT_ID,
      callId: 'call-cp',
      revision: 1,
      outcome: 'continue',
      decisions: [],
      lanes: live.map((lane) => laneRecord(lane.laneId, lane.fingerprint)),
      laneFingerprints: fingerprintMap(live.map((lane) => [lane.laneId, lane.fingerprint])),
      managedCoverage: projection.coverage,
      next: 'continue',
    })
    expect(
      checkpointLaneIssue(record, WORKSPACE, [], record, 400, { snapshot: base }),
    ).toBeUndefined()

    // A stale snapshot generation is refused before any exemption.
    const staleSnapshot = { ...base, snapshotGeneration: 8 }
    expect(
      checkpointLaneIssue(record, WORKSPACE, [], record, 400, { snapshot: staleSnapshot }),
    ).toContain('stale')

    // A close-time generation change is a membership race.
    expect(
      checkpointLaneIssue(record, WORKSPACE, [], record, 400, {
        snapshot: base,
        currentRegistryGeneration: 8,
      }),
    ).toContain('snapshot changed')

    // An unavailable snapshot cannot grant an exemption.
    expect(
      checkpointLaneIssue(record, WORKSPACE, [], record, 400, { state: 'unavailable' }),
    ).toContain('unavailable')

    // Remaining blocked evidence is part of the authenticated coverage digest.
    const changedRemaining = {
      ...base,
      remaining: [...base.remaining, { id: 'lane-5', kind: 'lane', state: 'blocked' }],
    }
    expect(
      checkpointLaneIssue(record, WORKSPACE, [], record, 400, { snapshot: changedRemaining }),
    ).toContain('stale')

    // Newly discovered live membership also invalidates the old reference.
    const newlyDiscovered = {
      ...base,
      live: [...base.live, liveLane('lane-new', 'fp-new')],
      snapshotGeneration: 8,
    }
    expect(
      checkpointLaneIssue(record, WORKSPACE, [], record, 400, { snapshot: newlyDiscovered }),
    ).toContain('stale')
  })

  it('binds the plan gate to managed children, waits and blockers', () => {
    const plan = [
      '# Tasks',
      '',
      '## 1. Parent (owns `src/a/**`)',
      '',
      '- [ ] 1.1 One',
      '- [ ] 1.2 Two',
      '',
      '## 2. Other (no owned path)',
      '',
      '- [ ] 2.1 Three',
      '',
    ].join('\n')
    const children = [child('child-a', 'chg#1', 'fp-a'), child('child-b', 'chg#1', 'fp-b')]
    const live = [liveLane('child-a', 'fp-a', { planKey: 'chg#1', childId: 'child-a' })]
    const queued = [queuedLane('child-b', 'fp-b', { planKey: 'chg#1' })]
    const base = snapshot({ live, queued })
    const lanes = [managedLane('child-a'), managedLane('child-b')]
    const input = {
      plan,
      change: 'chg',
      ticked: [],
      assigned: [],
      implementationChanged: true,
      workspace: WORKSPACE,
      managed: {
        snapshot: base,
        children,
        lanes,
        currentFingerprints: { 'child-a': 'fp-a', 'child-b': 'fp-b' },
      },
    }
    expect(evaluateLaneParity(input).decision).toBe('allow')

    // An unassigned child is reported even when the parent heading is listed assigned/current.
    const missing = evaluateLaneParity({
      ...input,
      assigned: [],
      managed: { ...input.managed, snapshot: snapshot({ live, queued: [] }) },
    })
    expect(missing.decision).toBe('refuse')
    expect(missing.reason).toContain('child-b')

    // A mismatched wait fingerprint is not an exemption.
    const mismatched = evaluateLaneParity({
      ...input,
      managed: {
        ...input.managed,
        snapshot: snapshot({ live, queued: [queuedLane('child-b', 'wrong-fp')] }),
      },
    })
    expect(mismatched.decision).toBe('refuse')

    // Genuine non-capacity blockage retains its prerequisite and suppresses the lane.
    const blocked = evaluateLaneParity({
      ...input,
      managed: {
        ...input.managed,
        snapshot: snapshot({
          live,
          queued: [],
          remaining: [
            { id: 'child-b', kind: 'lane', state: 'blocked', evidence: 'awaits contract' },
          ],
        }),
        lanes: [managedLane('child-a'), managedLane('child-b', 'blocked')],
      },
    })
    expect(blocked.decision).toBe('allow')

    // A stale snapshot grants no managed exemption; ordinary checks apply.
    const stale = evaluateLaneParity({
      ...input,
      managed: {
        ...input.managed,
        snapshot: snapshot({ live, queued: [] }),
        state: 'stale',
      },
    })
    expect(stale.decision).toBe('refuse')
    expect(stale.reason).toContain('Parent')
  })

  it('does not let an executor of another change satisfy the same section number', () => {
    const plan = [
      '# Tasks',
      '',
      '## 1. Alpha (owns `src/a/**`)',
      '',
      '- [ ] 1.1 Alpha task',
      '',
    ].join('\n')
    const managedBase = {
      snapshot: snapshot({ live: [] }),
      children: [],
      lanes: [],
      currentFingerprints: {},
    }
    const refused = evaluateLaneParity({
      plan,
      change: 'alpha',
      workspace: WORKSPACE,
      ticked: [],
      assigned: [],
      implementationChanged: true,
      managed: managedBase,
    })
    expect(refused.decision).toBe('refuse')

    // Beta#1 has a current fingerprint and confirmed runtime evidence, but it
    // belongs to another change and must not cover alpha#1.
    const betaLive = liveLane('beta#1', 'fp-beta', {
      owner: 'beta-owner',
      planKey: 'beta#1',
      startKind: 'activation',
      attemptState: 'confirmed',
      runtimeConfirmed: true,
    })
    const betaSnapshot = snapshot({ live: [betaLive], snapshotGeneration: 8 })
    const betaManaged = {
      snapshot: betaSnapshot,
      children: [child('beta-child', 'beta#1', 'fp-beta-child')],
      lanes: [],
      currentFingerprints: { 'beta#1': 'fp-beta' },
    }
    const allowedByBeta = evaluateLaneParity({
      plan,
      change: 'alpha',
      workspace: WORKSPACE,
      ticked: [],
      assigned: [],
      implementationChanged: true,
      managed: betaManaged,
    })
    expect(allowedByBeta.decision).toBe('refuse')
    expect(allowedByBeta.reason).toContain('Alpha')

    // A beta child whose parent plan key has the same section number also
    // cannot satisfy alpha's section.
    const betaChildManaged = {
      snapshot: snapshot({
        live: [
          liveLane('beta-child', 'fp-beta-child', {
            owner: 'beta-owner',
            planKey: 'beta#1',
            childId: 'beta-child',
            startKind: 'activation',
            attemptState: 'confirmed',
            runtimeConfirmed: true,
          }),
        ],
        snapshotGeneration: 9,
      }),
      children: [child('beta-child', 'beta#1', 'fp-beta-child')],
      lanes: [],
      currentFingerprints: { 'beta-child': 'fp-beta-child' },
    }
    expect(
      evaluateLaneParity({
        plan,
        change: 'alpha',
        workspace: WORKSPACE,
        ticked: [],
        assigned: [],
        implementationChanged: true,
        managed: betaChildManaged,
      }).decision,
    ).toBe('refuse')
  })

  it('resolves authenticated standalone bindings and rejects stale or foreign tags', () => {
    const tag = { kind: 'plan' as const, change: 'chg', n: 1 }
    const binding: ManagedStandaloneAssignmentBinding = {
      executionId: EXECUTION_ID,
      scopeRevision: 1,
      rootSessionId: SESSION_ID,
      originTurn: 3,
      checkpointId: CHECKPOINT_ID,
      laneId: 'child-a',
      owner: 'lane-owner',
      scope: ['src/a'],
      mode: 'write',
      fingerprint: 'fp-a',
      assignmentId: 'assign-a',
      root: '/wt-a',
      generation: 2,
      planKey: 'chg#1',
      childId: 'child-a',
      confirmed: true,
    }
    const context = {
      executionId: EXECUTION_ID,
      scopeRevision: 1,
      generation: 2,
      rootSessionId: SESSION_ID,
      turn: 4,
      checkpointId: CHECKPOINT_ID,
      currentFingerprint: 'fp-a',
      currentMode: 'write' as const,
      currentOwner: 'lane-owner',
      currentScope: ['src/a'],
      expectedPlanKey: 'chg#1',
      expectedLaneId: 'child-a',
    }
    const resolved = resolveManagedStandaloneLane({ binding, tag, context })
    expect(resolved).toMatchObject({
      ok: true,
      laneKey: 'child-a',
      fingerprint: 'fp-a',
      mode: 'write',
      root: '/wt-a',
      assignmentId: 'assign-a',
    })
    expect(
      resolveManagedStandaloneLane({ binding: { ...binding, fingerprint: 'old' }, tag, context }),
    ).toMatchObject({ ok: false })
    expect(
      resolveManagedStandaloneLane({
        binding: { ...binding, rootSessionId: 'other-session' },
        tag,
        context,
      }),
    ).toMatchObject({ ok: false })
    expect(
      resolveManagedStandaloneLane({
        binding: { ...binding, exited: true },
        tag,
        context,
      }),
    ).toMatchObject({ ok: false })
    expect(
      resolveManagedStandaloneLane({
        binding: { ...binding, checkpointId: 'checkpoint-other-12345678' },
        tag,
        context,
      }),
    ).toMatchObject({ ok: false })
    expect(
      resolveManagedStandaloneLane({
        binding: { ...binding, assignmentId: '' },
        tag,
        context,
      }),
    ).toMatchObject({ ok: false })
    expect(
      resolveManagedStandaloneLane({
        binding: { ...binding, confirmed: false },
        tag,
        context,
      }),
    ).toMatchObject({ ok: false })
    expect(
      resolveManagedStandaloneLane({
        binding: { ...binding, root: '/other-root' },
        tag,
        context: { ...context, expectedRoot: '/wt-a' },
      }),
    ).toMatchObject({ ok: false })
    expect(
      resolveManagedStandaloneLane({
        binding: { ...binding, childId: 'other-child' },
        tag,
        context: { ...context, expectedChildId: 'child-a' },
      }),
    ).toMatchObject({ ok: false })
    expect(
      resolveManagedStandaloneLane({ binding, tag, context: { ...context, turn: 2 } }),
    ).toMatchObject({ ok: false })
    expect(
      resolveManagedStandaloneLane({
        binding,
        tag: { kind: 'checkpoint', checkpointId: CHECKPOINT_ID, laneId: 'sibling' },
        context: { ...context, expectedLaneId: undefined, expectedPlanKey: undefined },
      }),
    ).toMatchObject({ ok: false })
    // An ad-hoc tag binds its own lane id.
    const adHoc: ManagedStandaloneAssignmentBinding = {
      ...binding,
      laneId: 'lane-adhoc',
      planKey: undefined,
      childId: undefined,
    }
    expect(
      resolveManagedStandaloneLane({
        binding: adHoc,
        tag: { kind: 'checkpoint', checkpointId: CHECKPOINT_ID, laneId: 'lane-adhoc' },
        context: { ...context, expectedPlanKey: undefined, expectedLaneId: 'lane-adhoc' },
      }),
    ).toMatchObject({ ok: true, laneKey: 'lane-adhoc' })
  })
})

describe('managed capacity deferral and membership refresh', () => {
  function sixLiveAndWait() {
    const live = Array.from({ length: 6 }, (_, index) =>
      liveLane(`lane-${String(index + 1)}`, `fp-lane-${String(index + 1)}`),
    )
    const queued = [queuedLane('lane-7', 'fp-lane-7')]
    const base = snapshot({ live, queued })
    const bottleneck = {
      id: 'bn-slot',
      owner: 'lead',
      action: 'worker_start',
      blockingLanes: ['lane-7'],
      targets: [],
    }
    return { live, queued, base, bottleneck }
  }

  it('allows an honest waiting close without passing the remedy or resetting age, then expires inertly', () => {
    const { live, base, bottleneck } = sixLiveAndWait()
    const issued = issueCapacityDeferral({
      snapshot: base,
      checkpointId: CHECKPOINT_ID,
      callId: 'call-10',
      bottleneckId: 'bn-slot',
      laneId: 'lane-7',
      now: 1000,
    })
    expect(issued.ok).toBe(true)
    if (!issued.ok) return
    const deferral = issued.deferral
    expect(issued.wake).toBe(false)
    expect(deferral.capacityEvidenceExpiresAt - deferral.issuedAt).toBeLessThanOrEqual(60_000)
    expect(verifyCapacityDeferral({ snapshot: base, deferral, now: 1000 })).toMatchObject({
      ok: true,
      active: true,
      wake: false,
    })
    expect(verifyCapacityDeferral({ snapshot: base, deferral, now: 61_001 })).toMatchObject({
      ok: false,
      expired: true,
      wake: false,
      reason: 'the capacity evidence expired',
    })

    const coverage = buildCheckpointCoverage(base)
    const lanes = live.map((lane) => laneRecord(lane.laneId, lane.fingerprint))
    const args = {
      outcome: 'continue',
      lanes,
      bottleneck,
      next: 'wait for a slot',
    }
    const record = signedRecord({
      version: 2,
      checkpoint: CHECKPOINT_ID,
      callId: 'call-10',
      revision: 1,
      outcome: 'continue',
      decisions: [],
      lanes,
      laneFingerprints: fingerprintMap(live.map((lane) => [lane.laneId, lane.fingerprint])),
      managedCoverage: coverage.coverage,
      managedDeferral: deferral,
      bottleneck,
      bottleneckAge: 2,
      next: 'wait for a slot',
    })
    const observations = [workCheckpointObservation(record, 10, 'call-10', args)]
    const context: ManagedCheckpointGateContext = { snapshot: base, now: 1000 }
    const input = {
      record,
      checkpointId: CHECKPOINT_ID,
      observations,
      bottleneckAge: 2,
      workspace: WORKSPACE,
      checkpointArguments: args,
      checkpointSeq: 10,
      managed: context,
    }
    // Deferral withholds the start refusal and the age refusal without executing the remedy.
    expect(checkpointLaneIssue(record, WORKSPACE, [], record, 400, context)).toBeUndefined()
    expect(checkpointCloseIssue(input)).toBeUndefined()
    expect(record.bottleneckAge).toBe(2)
    expect(record.managedDeferral).toBe(deferral)

    // Expiry refuses the close and triggers no model call/wake.
    const expired = verifyCapacityDeferral({ snapshot: base, deferral, now: 61_001 })
    expect(expired.wake).toBe(false)
    expect(
      checkpointCloseIssue({
        ...input,
        managed: { snapshot: base, now: 61_001 },
      }),
    ).toContain('capacity evidence expired')

    // Legacy automation or absent retro ownership makes the deferral ineligible.
    const legacy = { ...base, legacyAutomation: true }
    expect(verifyCapacityDeferral({ snapshot: legacy, deferral, now: 1000 })).toMatchObject({
      ok: false,
    })
    expect(
      issueCapacityDeferral({
        snapshot: legacy,
        checkpointId: CHECKPOINT_ID,
        callId: 'call-10',
        bottleneckId: 'bn-slot',
        laneId: 'lane-7',
        now: 1000,
      }),
    ).toMatchObject({ ok: false })
    // A pending owner decision or actionable stale bottleneck cannot be deferred.
    expect(
      verifyCapacityDeferral({
        snapshot: { ...base, ownerDecisionPending: true },
        deferral,
        now: 1000,
      }),
    ).toMatchObject({ ok: false })
    expect(
      verifyCapacityDeferral({
        snapshot: { ...base, actionableStaleBottleneck: true },
        deferral,
        now: 1000,
      }),
    ).toMatchObject({ ok: false })
    // A forged deferral (changed call or action) is refused.
    expect(
      verifyCapacityDeferral({
        snapshot: base,
        deferral: { ...deferral, callId: 'call-other' },
        record: { checkpoint: CHECKPOINT_ID, callId: 'call-10' },
        bottleneck,
        now: 1000,
      }),
    ).toMatchObject({ ok: false })
  })

  it('invalidates a capacity deferral when current limits or occupancy release capacity', () => {
    const live = Array.from({ length: 6 }, (_, index) =>
      liveLane(`lane-${String(index + 1)}`, `fp-lane-${String(index + 1)}`),
    )
    const occupants = live.map((lane) => lane.assignmentId)
    const saturatedWait = queuedLane('lane-7', 'fp-lane-7', {
      requiredResource: 'writing',
      effectiveLimit: 6,
      occupyingReservationIds: occupants,
    })
    const saturated = snapshot({
      live,
      queued: [saturatedWait],
      writingLimit: 6,
      occupiedReservationIds: occupants,
    })
    const issued = issueCapacityDeferral({
      snapshot: saturated,
      checkpointId: CHECKPOINT_ID,
      callId: 'call-10',
      bottleneckId: 'bn-slot',
      laneId: 'lane-7',
      now: 1000,
    })
    expect(issued.ok).toBe(true)
    if (!issued.ok) return
    expect(verifyCapacityWait(saturatedWait.wait, saturated)).toMatchObject({ ok: true })

    // The repository limit grows from 6 to 8 while only six slots are occupied:
    // two compatible slots are now free and the old wait is invalid.
    const released = snapshot({
      live,
      queued: [saturatedWait],
      writingLimit: 8,
      occupiedReservationIds: occupants,
    })
    expect(verifyCapacityWait(saturatedWait.wait, released)).toMatchObject({
      ok: false,
      released: true,
    })
    expect(
      issueCapacityDeferral({
        snapshot: released,
        checkpointId: CHECKPOINT_ID,
        callId: 'call-11',
        bottleneckId: 'bn-slot',
        laneId: 'lane-7',
        now: 1000,
      }),
    ).toMatchObject({ ok: false })
    expect(
      verifyCapacityDeferral({ snapshot: released, deferral: issued.deferral, now: 1000 }),
    ).toMatchObject({ ok: false })

    // Missing current occupancy is not verifiable evidence of saturation.
    const unverifiable = snapshot({
      live,
      queued: [saturatedWait],
      writingLimit: 6,
      occupiedReservationIds: undefined,
    })
    expect(verifyCapacityWait(saturatedWait.wait, unverifiable)).toMatchObject({ ok: false })
    expect(
      issueCapacityDeferral({
        snapshot: unverifiable,
        checkpointId: CHECKPOINT_ID,
        callId: 'call-11',
        bottleneckId: 'bn-slot',
        laneId: 'lane-7',
        now: 1000,
      }),
    ).toMatchObject({ ok: false })

    // Close with the old signed record and the released snapshot gets no credit.
    const coverage = buildCheckpointCoverage(released)
    const lanes = live.map((lane) => laneRecord(lane.laneId, lane.fingerprint))
    const bottleneck = {
      id: 'bn-slot',
      owner: 'lead',
      action: 'worker_start',
      blockingLanes: ['lane-7'],
      targets: [],
    }
    const args = { outcome: 'continue', lanes, bottleneck, next: 'wait for a slot' }
    const record = signedRecord({
      version: 2,
      checkpoint: CHECKPOINT_ID,
      callId: 'call-10',
      revision: 1,
      outcome: 'continue',
      decisions: [],
      lanes,
      laneFingerprints: fingerprintMap(live.map((lane) => [lane.laneId, lane.fingerprint])),
      managedCoverage: coverage.coverage,
      managedDeferral: issued.deferral,
      bottleneck,
      bottleneckAge: 2,
      next: 'wait for a slot',
    })
    expect(
      checkpointCloseIssue({
        record,
        checkpointId: CHECKPOINT_ID,
        observations: [workCheckpointObservation(record, 10, 'call-10', args)],
        bottleneckAge: 2,
        workspace: WORKSPACE,
        checkpointArguments: args,
        checkpointSeq: 10,
        managed: { snapshot: released, now: 1000 },
      }),
    ).toContain('execute the bottleneck remedy')
  })

  it('accepts a membership refresh after a confirmed start with immutable remedy lineage and rejects forgery', () => {
    const { live, base, bottleneck } = sixLiveAndWait()
    const originalCoverage = buildCheckpointCoverage(base)
    const originalLanes = live.map((lane) => laneRecord(lane.laneId, lane.fingerprint))
    const args = {
      outcome: 'continue',
      lanes: originalLanes,
      bottleneck,
      next: 'continue execution',
    }
    const original = signedRecord({
      version: 2,
      checkpoint: CHECKPOINT_ID,
      callId: 'call-10',
      revision: 1,
      outcome: 'continue',
      decisions: [],
      lanes: originalLanes,
      laneFingerprints: fingerprintMap(live.map((lane) => [lane.laneId, lane.fingerprint])),
      managedCoverage: originalCoverage.coverage,
      bottleneck,
      bottleneckAge: 1,
      next: 'continue execution',
    })
    const originalDigest = String(original.digest)
    const startedSnapshot = snapshot({
      live: [
        ...live,
        liveLane('lane-7', 'fp-lane-7', {
          planKey: undefined,
          owner: 'owner-lane-7',
        }),
      ],
      queued: [],
      snapshotGeneration: 8,
      occupiedReservationIds: undefined,
      confirmedStarts: [
        {
          assignmentId: 'assign-lane-7',
          laneId: 'lane-7',
          fingerprint: 'fp-lane-7',
          kind: 'activation',
          confirmed: true,
          startSequence: 11,
          checkpointId: CHECKPOINT_ID,
          bottleneckId: 'bn-slot',
        },
      ],
    })
    const refreshedCoverage = buildCheckpointCoverage(startedSnapshot)
    const refreshedLanes = startedSnapshot.live.map((lane) =>
      laneRecord(lane.laneId, lane.fingerprint),
    )
    const lineage: ManagedRemedyLineage = {
      version: 1,
      executionId: EXECUTION_ID,
      scopeRevision: 1,
      generation: 2,
      checkpointId: CHECKPOINT_ID,
      bottleneckId: 'bn-slot',
      action: 'worker_start',
      laneId: 'lane-7',
      targetFingerprint: 'fp-lane-7',
      originalCallId: 'call-10',
      originalSequence: 10,
      originalDigest,
      confirmedAttemptId: 'assign-lane-7',
      confirmedStartSequence: 11,
    }
    const refreshArgs = {
      ...args,
      lanes: refreshedLanes,
    }
    const refreshed = signedRecord({
      version: 2,
      checkpoint: CHECKPOINT_ID,
      callId: 'call-12',
      revision: 2,
      outcome: 'continue',
      decisions: [],
      lanes: refreshedLanes,
      laneFingerprints: fingerprintMap(
        startedSnapshot.live.map((lane) => [lane.laneId, lane.fingerprint]),
      ),
      managedCoverage: refreshedCoverage.coverage,
      managedRemedyLineage: lineage,
      bottleneck,
      bottleneckAge: 1,
      next: 'continue execution',
    })
    const observations = [
      workCheckpointObservation(original, 10, 'call-10', args),
      startObservation(11, CHECKPOINT_ID, 'bn-slot'),
      workCheckpointObservation(refreshed, 12, 'call-12', refreshArgs),
    ]
    const context: ManagedCheckpointGateContext = { snapshot: startedSnapshot, now: 1100 }
    expect(checkpointLaneIssue(refreshed, WORKSPACE, [], refreshed, 400, context)).toBeUndefined()
    const refreshInput = {
      record: refreshed,
      checkpointId: CHECKPOINT_ID,
      observations,
      bottleneckAge: 2,
      workspace: WORKSPACE,
      checkpointArguments: refreshArgs,
      checkpointSeq: 12,
      managed: context,
    }
    expect(checkpointCloseIssue(refreshInput)).toBeUndefined()
    // The original declaration stays immutable; the latest record carries the lineage.
    expect(original.digest).toBe(originalDigest)
    expect(original.callId).toBe('call-10')
    expect(
      validateManagedRemedyLineage({
        record: refreshed,
        checkpointId: CHECKPOINT_ID,
        observations,
        snapshot: startedSnapshot,
        bottleneck,
      }),
    ).toMatchObject({ ok: true })

    // A forged lineage digest or sequence gets no credit.
    const forgedDigest = signedRecord({
      ...refreshed,
      callId: 'call-12-forged',
      managedRemedyLineage: { ...lineage, originalDigest: 'f'.repeat(64) },
    })
    const forgedObservations = observations.map((entry) =>
      entry.callId === 'call-12'
        ? {
            ...entry,
            callId: 'call-12-forged',
            detail: `Decision digest ${forgedDigest.digest}; call call-12-forged. Format 2.`,
          }
        : entry,
    )
    expect(
      validateManagedRemedyLineage({
        record: forgedDigest,
        checkpointId: CHECKPOINT_ID,
        observations: forgedObservations,
        snapshot: startedSnapshot,
        bottleneck,
      }),
    ).toMatchObject({ ok: false })
    expect(
      checkpointCloseIssue({
        ...refreshInput,
        record: forgedDigest,
        observations: forgedObservations,
      }),
    ).toContain('execute the bottleneck remedy')

    // Removing the host-confirmed digest of the refreshed call gets no credit
    // even when the stored record digest still matches its contents.
    const missingRefreshDigest = observations.map((entry) => {
      if (entry.callId !== 'call-12') return entry
      const { detail: _detail, ...rest } = entry
      return rest
    })
    expect(
      validateManagedRemedyLineage({
        record: refreshed,
        checkpointId: CHECKPOINT_ID,
        observations: missingRefreshDigest,
        snapshot: startedSnapshot,
        bottleneck,
      }),
    ).toMatchObject({ ok: false })
    expect(
      checkpointCloseIssue({
        ...refreshInput,
        observations: missingRefreshDigest,
      }),
    ).toContain('stale checkpoint decision')

    // Replayed ordering (start before original declaration or after refresh) is rejected.
    expect(
      validateManagedRemedyLineage({
        record: refreshed,
        checkpointId: CHECKPOINT_ID,
        observations,
        snapshot: startedSnapshot,
        bottleneck,
      }).ok,
    ).toBe(true)
    const replayed = signedRecord({
      ...refreshed,
      managedRemedyLineage: { ...lineage, confirmedStartSequence: 9 },
    })
    const replayedObservations = observations.map((entry) =>
      entry.callId === 'call-12'
        ? { ...entry, detail: `Decision digest ${replayed.digest}; call call-12. Format 2.` }
        : entry,
    )
    expect(
      checkpointCloseIssue({
        ...refreshInput,
        record: replayed,
        observations: replayedObservations,
      }),
    ).toContain('execute the bottleneck remedy')

    // Changed action, owner or targets invalidates the lineage.
    const changedAction = signedRecord({
      ...refreshed,
      bottleneck: { ...bottleneck, action: 'lead_action', targets: ['src/lane-7'] },
    })
    const changedArgs = {
      ...refreshArgs,
      bottleneck: changedAction.bottleneck,
    }
    const changedObservations = observations.map((entry) =>
      entry.callId === 'call-12'
        ? {
            ...entry,
            arguments: changedArgs,
            detail: `Decision digest ${changedAction.digest}; call call-12. Format 2.`,
          }
        : entry,
    )
    expect(
      checkpointCloseIssue({
        ...refreshInput,
        record: changedAction,
        checkpointArguments: changedArgs,
        observations: changedObservations,
      }),
    ).toContain('changed bottleneck or action')

    // A forged record digest is rejected before any lineage check.
    const tampered = {
      ...refreshed,
      managedRemedyLineage: { ...lineage, confirmedAttemptId: 'other' },
    }
    expect(
      checkpointCloseIssue({
        ...refreshInput,
        record: tampered,
      }),
    ).toContain('write-time digest')
  })

  it('does not credit a start of another lane for the declared worker_start remedy', () => {
    const { live, base, bottleneck } = sixLiveAndWait()
    const originalCoverage = buildCheckpointCoverage(base)
    const originalLanes = live.map((lane) => laneRecord(lane.laneId, lane.fingerprint))
    const args = {
      outcome: 'continue',
      lanes: originalLanes,
      bottleneck,
      next: 'continue execution',
    }
    const original = signedRecord({
      version: 2,
      checkpoint: CHECKPOINT_ID,
      callId: 'call-10',
      revision: 1,
      outcome: 'continue',
      decisions: [],
      lanes: originalLanes,
      laneFingerprints: fingerprintMap(live.map((lane) => [lane.laneId, lane.fingerprint])),
      managedCoverage: originalCoverage.coverage,
      bottleneck,
      bottleneckAge: 1,
      next: 'continue execution',
    })
    const startedSnapshot = snapshot({
      live: [...live, liveLane('lane-8', 'fp-lane-8')],
      queued: [queuedLane('lane-7', 'fp-lane-7')],
      snapshotGeneration: 8,
      confirmedStarts: [
        {
          assignmentId: 'assign-lane-8',
          laneId: 'lane-8',
          fingerprint: 'fp-lane-8',
          kind: 'activation',
          confirmed: true,
          startSequence: 11,
          checkpointId: CHECKPOINT_ID,
          bottleneckId: 'bn-slot',
        },
      ],
    })
    const refreshedCoverage = buildCheckpointCoverage(startedSnapshot)
    const refreshedLanes = startedSnapshot.live.map((lane) =>
      laneRecord(lane.laneId, lane.fingerprint),
    )
    const refreshArgs = { ...args, lanes: refreshedLanes }
    const observations = [
      workCheckpointObservation(original, 10, 'call-10', args),
      startObservation(11, CHECKPOINT_ID, 'bn-slot', 'lane-8'),
    ]
    const record = signedRecord({
      version: 2,
      checkpoint: CHECKPOINT_ID,
      callId: 'call-12',
      revision: 2,
      outcome: 'continue',
      decisions: [],
      lanes: refreshedLanes,
      laneFingerprints: fingerprintMap(
        startedSnapshot.live.map((lane) => [lane.laneId, lane.fingerprint]),
      ),
      managedCoverage: refreshedCoverage.coverage,
      bottleneck,
      bottleneckAge: 1,
      next: 'continue execution',
    })
    observations.push(workCheckpointObservation(record, 12, 'call-12', refreshArgs))
    const context: ManagedCheckpointGateContext = { snapshot: startedSnapshot, now: 1100 }
    expect(checkpointLaneIssue(record, WORKSPACE, [], record, 400, context)).toBeUndefined()
    expect(
      checkpointCloseIssue({
        record,
        checkpointId: CHECKPOINT_ID,
        observations,
        bottleneckAge: 2,
        workspace: WORKSPACE,
        checkpointArguments: refreshArgs,
        checkpointSeq: 12,
        managed: context,
      }),
    ).toContain('execute the bottleneck remedy')

    // A signed lineage claim pointing at lane-8 also fails the waiting-lane binding.
    const lineage: ManagedRemedyLineage = {
      version: 1,
      executionId: EXECUTION_ID,
      scopeRevision: 1,
      generation: 2,
      checkpointId: CHECKPOINT_ID,
      bottleneckId: 'bn-slot',
      action: 'worker_start',
      laneId: 'lane-8',
      targetFingerprint: 'fp-lane-8',
      originalCallId: 'call-10',
      originalSequence: 10,
      originalDigest: String(original.digest),
      confirmedAttemptId: 'assign-lane-8',
      confirmedStartSequence: 11,
    }
    const claimed = signedRecord({ ...record, managedRemedyLineage: lineage })
    const claimedObservations = observations.map((entry) =>
      entry.callId === 'call-12'
        ? {
            ...entry,
            detail: `Decision digest ${String(claimed.digest)}; call call-12. Format 2.`,
          }
        : entry,
    )
    expect(
      validateManagedRemedyLineage({
        record: claimed,
        checkpointId: CHECKPOINT_ID,
        observations: claimedObservations,
        snapshot: startedSnapshot,
        bottleneck,
      }),
    ).toMatchObject({ ok: false })
    expect(checkpointLaneIssue(claimed, WORKSPACE, [], claimed, 400, context)).toContain(
      'remedy lineage',
    )
    expect(
      checkpointCloseIssue({
        record: claimed,
        checkpointId: CHECKPOINT_ID,
        observations: claimedObservations,
        bottleneckAge: 2,
        workspace: WORKSPACE,
        checkpointArguments: refreshArgs,
        checkpointSeq: 12,
        managed: context,
      }),
    ).toContain('remedy lineage')
  })

  it('does not credit a resident continuation or an earlier start as a worker_start remedy', () => {
    const { live, base, bottleneck } = sixLiveAndWait()
    const snapshotWithContinuation = snapshot({
      live: [...live, liveLane('lane-7', 'fp-lane-7')],
      queued: [],
      snapshotGeneration: 8,
      confirmedStarts: [
        {
          assignmentId: 'assign-lane-7',
          laneId: 'lane-7',
          fingerprint: 'fp-lane-7',
          kind: 'continuation',
          confirmed: true,
          startSequence: 11,
          checkpointId: CHECKPOINT_ID,
          bottleneckId: 'bn-slot',
        },
      ],
    })
    const coverage = buildCheckpointCoverage(snapshotWithContinuation)
    const lanes = snapshotWithContinuation.live.map((lane) =>
      laneRecord(lane.laneId, lane.fingerprint),
    )
    const args = {
      outcome: 'continue',
      lanes,
      bottleneck,
      next: 'continue execution',
    }
    const record = signedRecord({
      version: 2,
      checkpoint: CHECKPOINT_ID,
      callId: 'call-12',
      revision: 1,
      outcome: 'continue',
      decisions: [],
      lanes,
      laneFingerprints: fingerprintMap(
        snapshotWithContinuation.live.map((lane) => [lane.laneId, lane.fingerprint]),
      ),
      managedCoverage: coverage.coverage,
      bottleneck,
      bottleneckAge: 1,
      next: 'continue execution',
    })
    const observations = [
      {
        toolName: 'work_checkpoint',
        arguments: args,
        ok: true,
        seq: 10,
        callId: 'call-10',
        detail: `Decision digest ${'a'.repeat(64)}; call call-10. Format 2.`,
      },
      {
        toolName: 'work_checkpoint',
        arguments: args,
        ok: true,
        seq: 12,
        callId: 'call-12',
        detail: `Decision digest ${record.digest}; call call-12. Format 2.`,
      },
      startObservation(11, CHECKPOINT_ID, 'bn-slot'),
    ]
    expect(
      checkpointCloseIssue({
        record,
        checkpointId: CHECKPOINT_ID,
        observations,
        bottleneckAge: 2,
        workspace: WORKSPACE,
        checkpointArguments: args,
        checkpointSeq: 12,
        managed: { snapshot: snapshotWithContinuation, now: 1200 },
      }),
    ).toContain('execute the bottleneck remedy')

    // An earlier start before the declaration supplies no proof either.
    const earlier = snapshot({
      ...base,
      live: [...live, liveLane('lane-7', 'fp-lane-7')],
      queued: [],
      snapshotGeneration: 8,
      confirmedStarts: [
        {
          assignmentId: 'assign-lane-7',
          laneId: 'lane-7',
          fingerprint: 'fp-lane-7',
          kind: 'activation',
          confirmed: true,
          startSequence: 9,
          checkpointId: CHECKPOINT_ID,
          bottleneckId: 'bn-slot',
        },
      ],
    })
    const earlierCoverage = buildCheckpointCoverage(earlier)
    const earlierRecord = signedRecord({
      ...record,
      managedCoverage: earlierCoverage.coverage,
    })
    const earlierObservations = observations.map((entry) =>
      entry.callId === 'call-12'
        ? { ...entry, detail: `Decision digest ${earlierRecord.digest}; call call-12. Format 2.` }
        : entry,
    )
    expect(
      checkpointCloseIssue({
        record: earlierRecord,
        checkpointId: CHECKPOINT_ID,
        observations: earlierObservations,
        bottleneckAge: 1,
        workspace: WORKSPACE,
        checkpointArguments: args,
        checkpointSeq: 12,
        managed: { snapshot: earlier, now: 1200 },
      }),
    ).toContain('execute the bottleneck remedy')
  })

  it('does not let a managed deferral excuse a pending owner decision or a changed action', () => {
    const { live, base } = sixLiveAndWait()
    const coverage = buildCheckpointCoverage(base)
    const lanes = live.map((lane) => laneRecord(lane.laneId, lane.fingerprint))
    const decisionBottleneck = {
      id: 'bn-owner',
      owner: 'lead',
      action: 'user_decision',
      blockingLanes: ['lane-7'],
      targets: [],
    }
    const args = {
      outcome: 'continue',
      lanes,
      bottleneck: decisionBottleneck,
      next: 'await the owner decision',
    }
    const record = signedRecord({
      version: 2,
      checkpoint: CHECKPOINT_ID,
      callId: 'call-10',
      revision: 1,
      outcome: 'continue',
      decisions: [],
      lanes,
      laneFingerprints: fingerprintMap(live.map((lane) => [lane.laneId, lane.fingerprint])),
      managedCoverage: coverage.coverage,
      bottleneck: decisionBottleneck,
      next: 'await the owner decision',
    })
    const observations = [workCheckpointObservation(record, 10, 'call-10', args)]
    expect(
      checkpointCloseIssue({
        record,
        checkpointId: CHECKPOINT_ID,
        observations,
        bottleneckAge: 1,
        workspace: WORKSPACE,
        checkpointArguments: args,
        checkpointSeq: 10,
        managed: { snapshot: base, now: 1000 },
      }),
    ).toContain('authenticated answer')
  })
})

describe('managed completion guard', () => {
  const completeInput = (): ManagedCompletionInput => ({
    linked: true,
    authorization: { current: true, generation: 2, expectedGeneration: 2, ownerAuthorized: true },
    goal: { linked: true, matches: true, epochCurrent: true },
    execution: { state: 'running', scopeRevision: 1, scopeRevisionCurrent: 1, canceled: false },
    completion: 'implement',
    obligations: [
      {
        id: 'outcome-a',
        kind: 'outcome',
        state: 'verified',
        verified: true,
        evidence: 'tasks 1-3 checked and reviewed',
      },
      { id: 'task-1', kind: 'task', state: 'done', verified: true, evidence: 'review PASS' },
      { id: 'plan-1', kind: 'planning', state: 'completed', evidence: 'coverage complete' },
      { id: 'assess-1', kind: 'assessment', state: 'completed', evidence: 'current assessment' },
      { id: 'assign-1', kind: 'assignment', state: 'completed', evidence: 'worker exited' },
      { id: 'recovery-1', kind: 'recovery', state: 'completed', evidence: 'reconciled' },
      { id: 'handoff-1', kind: 'handoff', state: 'completed', evidence: 'lead ticked' },
      { id: 'review-1', kind: 'review', state: 'verified', verified: true, evidence: 'PASS' },
      {
        id: 'verify-1',
        kind: 'verification',
        state: 'verified',
        verified: true,
        evidence: 'pnpm check passed',
      },
    ],
  })

  it('accepts a complete zero-remainder close with all obligation categories verified', () => {
    expect(evaluateManagedCompletion(completeInput())).toEqual({ ok: true, gaps: [] })
    expect(managedCompletionRefusal(completeInput())).toBeUndefined()
  })

  it('refuses incomplete scope, unchecked tasks, recovery, planning, handoff and integration gaps', () => {
    const partial = {
      ...completeInput(),
      completion: 'integrate' as const,
      obligations: [
        {
          id: 'outcome-a',
          kind: 'outcome' as const,
          state: 'verified',
          verified: true,
          evidence: 'A PASS',
        },
        { id: 'outcome-b', kind: 'outcome' as const, state: 'missing', evidence: 'B unplanned' },
        { id: 'task-2', kind: 'task' as const, state: 'unchecked' },
        { id: 'recovery-2', kind: 'recovery' as const, state: 'recovering' },
        { id: 'plan-2', kind: 'planning' as const, state: 'pending' },
        { id: 'handoff-2', kind: 'handoff' as const, state: 'open' },
        { id: 'review-2', kind: 'review' as const, state: 'stale' },
        {
          id: 'integration-1',
          kind: 'integration' as const,
          state: 'pending',
          required: true,
          evidence: '',
        },
      ],
    }
    const decision = evaluateManagedCompletion(partial)
    expect(decision.ok).toBe(false)
    expect(decision.gaps.join('\n')).toContain('outcome "outcome-b"')
    expect(decision.gaps.join('\n')).toContain('task "task-2"')
    expect(decision.gaps.join('\n')).toContain('recovery "recovery-2"')
    expect(decision.gaps.join('\n')).toContain('planning "plan-2"')
    expect(decision.gaps.join('\n')).toContain('handoff "handoff-2"')
    expect(decision.gaps.join('\n')).toContain('review "review-2"')
    expect(decision.gaps.join('\n')).toContain('integration "integration-1"')

    const unknown = evaluateManagedCompletion({
      ...completeInput(),
      linked: 'unknown',
      unreadable: ['execution-registry'],
    })
    expect(unknown.ok).toBe(false)
    expect(unknown.gaps.join('\n')).toContain('linkage cannot be verified')
    expect(unknown.gaps.join('\n')).toContain('execution-registry')

    const stale = evaluateManagedCompletion({
      ...completeInput(),
      authorization: { current: true, generation: 2, expectedGeneration: 3 },
      execution: { state: 'stopped', scopeRevision: 1, scopeRevisionCurrent: 2, canceled: true },
    })
    expect(stale.ok).toBe(false)
    expect(stale.gaps.join('\n')).toContain('generation')
    expect(stale.gaps.join('\n')).toContain('stopped')
    expect(stale.gaps.join('\n')).toContain('scope revision')

    // Missing execution identity or verification evidence refuses completion.
    const { execution: _execution, ...withoutExecution } = completeInput()
    const noExecution = evaluateManagedCompletion(withoutExecution)
    expect(noExecution.ok).toBe(false)
    expect(noExecution.gaps.join('\n')).toContain('linked execution')
    const noOutcomeEvidence = evaluateManagedCompletion({
      ...completeInput(),
      obligations: completeInput().obligations.map((obligation) =>
        obligation.kind === 'outcome' ? { ...obligation, evidence: '' } : obligation,
      ),
    })
    expect(noOutcomeEvidence.ok).toBe(false)
    expect(noOutcomeEvidence.gaps.join('\n')).toContain('verification evidence')
  })

  it('bounds archive and integration obligations by the declared completion boundary', () => {
    const implement = evaluateManagedCompletion({
      ...completeInput(),
      completion: 'implement',
      obligations: [
        ...completeInput().obligations,
        { id: 'archive-1', kind: 'archive', state: 'pending' },
        { id: 'integration-1', kind: 'integration', state: 'pending' },
      ],
    })
    expect(implement.ok).toBe(true)
    const archive = evaluateManagedCompletion({
      ...completeInput(),
      completion: 'archive',
      obligations: [
        ...completeInput().obligations,
        { id: 'sync-1', kind: 'synchronization', state: 'pending' },
        { id: 'archive-1', kind: 'archive', state: 'pending' },
      ],
    })
    expect(archive.ok).toBe(false)
    expect(archive.gaps.join('\n')).toContain('archive')
    expect(archive.gaps.join('\n')).toContain('synchronization')
    const integrate = evaluateManagedCompletion({
      ...completeInput(),
      completion: 'integrate',
      obligations: [
        ...completeInput().obligations,
        { id: 'integration-1', kind: 'integration', state: 'pending', required: true },
      ],
    })
    expect(integrate.ok).toBe(false)
    expect(integrate.gaps.join('\n')).toContain('integration')
  })

  it('refuses linked goal completion independently of task-review and leaves unrelated goals ordinary', async () => {
    const execComplete = { name: 'update_goal', arguments: { action: 'complete' } }
    const execContinue = { name: 'update_goal', arguments: { action: 'continue' } }
    const definitions: never[] = []

    // No task-review definition installed, but the linked managed outcome is incomplete.
    const managedGate = await goalCompletionRefusal({
      workspace: WORKSPACE,
      definitions,
      exec: execComplete,
      involved: async () => new Set(),
      managedCompletion: async () => ({
        ...completeInput(),
        obligations: [{ id: 'outcome-b', kind: 'outcome', state: 'missing' }],
      }),
    })
    expect(managedGate).toContain('outcome "outcome-b"')

    // Unrelated goals stay ordinary even with the managed guard mounted.
    expect(
      await goalCompletionRefusal({
        workspace: WORKSPACE,
        definitions,
        exec: execComplete,
        involved: async () => new Set(),
        managedCompletion: async () => ({ ...completeInput(), linked: false }),
      }),
    ).toBeUndefined()
    expect(
      await goalCompletionRefusal({
        workspace: WORKSPACE,
        definitions,
        exec: execContinue,
        involved: async () => new Set(),
        managedCompletion: async () => {
          throw new Error('must not be called for non-completion')
        },
      }),
    ).toBeUndefined()

    // A successful complete managed outcome still goes through the ordinary guards.
    expect(
      await goalCompletionRefusal({
        workspace: WORKSPACE,
        definitions,
        exec: execComplete,
        involved: async () => new Set(),
        managedCompletion: async () => completeInput(),
      }),
    ).toBeUndefined()

    // Unreadable guard evidence refuses completion.
    expect(
      await goalCompletionRefusal({
        workspace: WORKSPACE,
        definitions,
        exec: execComplete,
        involved: async () => new Set(),
        managedCompletion: async () => {
          throw new Error('registry unreadable')
        },
      }),
    ).toContain('could not be verified')
  })

  it('keeps the ordinary task-review goal guard in force when the managed guard passes', async () => {
    const scratch = await mkdtemp(join(tmpdir(), 'dsh-managed-goal-'))
    cleanups.push(() => rm(scratch, { recursive: true, force: true }))
    await mkdir(join(scratch, 'openspec', 'changes', 'chg'), { recursive: true })
    await writeFile(
      join(scratch, 'openspec', 'changes', 'chg', 'tasks.md'),
      '# Tasks\n\n## 1. Engine\n\n- [x] 1.1 Done task\n',
      'utf8',
    )
    const execComplete = { name: 'update_goal', arguments: { action: 'complete' } }
    const definitions = [{ id: 'task-review' } as never]
    const refused = await goalCompletionRefusal({
      workspace: scratch,
      definitions,
      exec: execComplete,
      involved: async () => new Set(['chg']),
      managedCompletion: async () => completeInput(),
    })
    expect(refused).toContain('not approval-complete')
    // Without the task-review definition the same complete managed outcome passes.
    expect(
      await goalCompletionRefusal({
        workspace: scratch,
        definitions: [],
        exec: execComplete,
        involved: async () => new Set(['chg']),
        managedCompletion: async () => completeInput(),
      }),
    ).toBeUndefined()
  })
})

describe('managed plan gate integration through evaluateOwnedLaneGate', () => {
  it('uses the shared managed snapshot to satisfy a live plan lane without ordinary assignments', async () => {
    const scratch = await mkdtemp(join(tmpdir(), 'dsh-managed-plan-'))
    cleanups.push(() => rm(scratch, { recursive: true, force: true }))
    const workspace = join(scratch, 'repo')
    await mkdir(join(workspace, 'openspec', 'changes', 'chg'), { recursive: true })
    await writeFile(
      join(workspace, 'openspec', 'changes', 'chg', 'tasks.md'),
      '# Tasks\n\n## 1. Engine (owns `packages/engine/**`)\n\n- [ ] 1.1 Engine task\n',
      'utf8',
    )
    const managed = {
      snapshot: snapshot({
        live: [
          liveLane('chg#1', 'fp-heading', {
            owner: 'lane-owner',
            planKey: 'chg#1',
            startKind: 'activation',
            attemptState: 'confirmed',
            runtimeConfirmed: true,
          }),
        ],
        snapshotGeneration: 7,
      }),
      currentFingerprints: { 'chg#1': 'fp-heading' },
    }
    const allowed = await evaluateOwnedLaneGate({
      workspace,
      change: 'chg',
      calls: [],
      session: SESSION_ID,
      codeChanged: true,
      managed,
    })
    expect(allowed.decision).toBe('allow')

    // Pending (unconfirmed) attempts are not live evidence.
    const pendingOnly = await evaluateOwnedLaneGate({
      workspace,
      change: 'chg',
      calls: [],
      session: SESSION_ID,
      codeChanged: true,
      managed: {
        ...managed,
        snapshot: snapshot({
          live: [],
          snapshotGeneration: 8,
        }),
      },
    })
    expect(pendingOnly.decision).toBe('refuse')
  })
})
