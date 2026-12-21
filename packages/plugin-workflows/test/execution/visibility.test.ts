import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  createWorkflowRoutes,
  HEALTH_ROUTE,
  RUNS_ROUTE,
  type WorkflowApiServices,
} from '../../src/host/api.ts'
import {
  type AssessmentResult,
  type AssessmentTrigger,
  type AssignmentAttempt,
  type AuthorizationRecord,
  type BottleneckRecord,
  type CapacityWait,
  EMPTY_EXECUTION_REGISTRY,
  type ExecutionChild,
  type ExecutionLane,
  type ExecutionRegistryState,
  type ExecutionSummary,
} from '../../src/host/execution/contracts.ts'
import { ExecutionMetrics } from '../../src/host/execution/metrics.ts'
import {
  EXECUTION_PROJECTION_LIMITS,
  type ExecutionObservations,
  type ExecutionProjection,
  projectExecutionStatus,
  unavailableExecutionProjection,
} from '../../src/host/execution/projection.ts'
import { computeSchedulingCapacity } from '../../src/host/execution/scheduler.ts'
import {
  advanceSessionReviewClocks,
  applyValidatedSessionReview,
  captureSessionReview,
  closeSessionReview,
  emptySessionReviewState,
  observeSessionReview,
  recordSessionReviewActivity,
  validateSessionReviewResult,
} from '../../src/host/execution/session-review.ts'
import { sessionRuns } from '../../src/host/projection.ts'
import { call, elements, text as elementText, loadClientModules } from '../client-harness.ts'

const NOW = 1_800_000_000_000
const OWN = 'ws-own'
const FOREIGN = 'ws-foreign'
const TEMP_DIRECTORIES: string[] = []

afterEach(async () => {
  await Promise.all(
    TEMP_DIRECTORIES.splice(0).map(async (directory) => {
      await rm(directory, { recursive: true, force: true })
    }),
  )
})

function child(childId: string, parentPlanKey: string, taskIds: readonly string[]): ExecutionChild {
  return {
    childId,
    parentPlanKey,
    parentHeadingFingerprint: 'heading-fp',
    partitionRevision: 2,
    taskIds,
    deliverableSubsets: [`subset-${childId}`],
    paths: [`packages/demo/${childId}.ts`],
    mode: 'write',
    fingerprint: `fp-${childId}`,
  }
}

function lane(
  overrides: Partial<ExecutionLane> & Pick<ExecutionLane, 'id' | 'unitId' | 'state'>,
): ExecutionLane {
  return {
    executionId: 'exec-own',
    kind: 'child',
    taskCoverage: [],
    paths: [],
    mode: 'write',
    dependencies: [],
    fingerprint: `fingerprint-${overrides.id}`,
    ...overrides,
  }
}

function attempt(
  overrides: Partial<AssignmentAttempt> &
    Pick<AssignmentAttempt, 'assignmentId' | 'laneId' | 'kind'>,
): AssignmentAttempt {
  return {
    executionId: 'exec-own',
    attemptState: 'confirmed',
    parentSessionId: 'session-own',
    fingerprint: `fp-${overrides.laneId}`,
    tag: `lane-tag: add-demo#1`,
    generation: 3,
    startedAt: NOW - 20_000,
    confirmedAt: NOW - 19_000,
    ...overrides,
  }
}

function summary(
  overrides: Partial<ExecutionSummary> & Pick<ExecutionSummary, 'executionId' | 'workspaceId'>,
): ExecutionSummary {
  return {
    authorizationId: `auth-${overrides.executionId}`,
    rootSessionId: 'session-own',
    repositoryId: 'repo-1',
    scopeRevision: 2,
    state: 'running',
    completion: 'implement',
    parallel: true,
    writingLimit: 8,
    maxWriteLanes: 8,
    assessmentIntervalSeconds: 900,
    outcomes: [{ id: 'ob-1', description: 'Deliver the feature' }],
    units: [
      {
        id: 'unit-1',
        change: 'add-demo',
        tasks: ['t1', 't2', 't3'],
        paths: ['packages/demo/'],
      },
    ],
    lanes: [],
    assessmentsDue: [],
    bottleneckIds: ['b-1'],
    generation: 3,
    cancellationGeneration: 0,
    ...overrides,
  }
}

function authorization(executionId: string, workspaceId: string): AuthorizationRecord {
  return {
    authorizationId: `auth-${executionId}`,
    sourceKind: 'direct_owner_event',
    sourceEventId: 'owner-event-1',
    rootSessionId: 'session-own',
    originTurn: 1,
    repositoryId: 'repo-1',
    workspaceId,
    scopeRevision: 2,
    scopeKind: 'changes',
    outcomeDigest: 'outcome-digest',
    outcomes: [{ id: 'ob-1', description: 'Deliver the feature' }],
    units: ['unit-1'],
    allowedPaths: { 'unit-1': ['packages/demo/'] },
    completion: 'implement',
    parallel: true,
    generation: 3,
  }
}

function ticket(
  triggerId: string,
  kind: AssessmentTrigger['kind'],
  observedAt: number,
): AssessmentTrigger {
  return { triggerId, executionId: 'exec-own', kind, observedAt, scopeRevision: 2 }
}

function ownFixture(
  options: {
    readonly state?: ExecutionSummary['state']
    readonly nextAssessmentAt?: number | null
    readonly assessment?: Partial<AssessmentResult> | undefined
    readonly triggers?: readonly AssessmentTrigger[]
    readonly lanes?: readonly ExecutionLane[]
  } = {},
): {
  readonly registry: ExecutionRegistryState
  readonly observations: ExecutionObservations
} {
  const childA = child('child-a', 'add-demo#1', ['t1'])
  const childB = child('child-b', 'add-demo#1', ['t2'])
  const childC = child('child-c', 'add-demo#1', ['t3'])
  const lanes: readonly ExecutionLane[] = options.lanes ?? [
    lane({
      id: 'lane-active',
      unitId: 'unit-1',
      state: 'running',
      owner: 'worker-token=owner-secret',
      taskCoverage: ['t1'],
      paths: ['packages/demo/a.ts', 'packages/demo/api_key=path-secret'],
      mode: 'write',
      worktree: '/private/owner\\wt-exec-own-lane-active',
      branch: 'lane/token=branch-secret',
      baseRevision: 'base-rev-1',
      child: childA,
    }),
    lane({
      id: 'lane-resident',
      unitId: 'unit-1',
      state: 'running',
      owner: 'worker-reader',
      taskCoverage: ['t2'],
      paths: ['docs/readme.md'],
      mode: 'read',
    }),
    lane({
      id: 'lane-queued',
      unitId: 'unit-1',
      state: 'capacity_wait',
      owner: 'worker-queued',
      taskCoverage: ['t3'],
      paths: ['packages/demo/b.ts'],
      mode: 'write',
      child: childB,
    }),
    lane({
      id: 'lane-cold',
      unitId: 'unit-1',
      kind: 'adhoc',
      state: 'ready',
      owner: 'worker-cold',
      mode: 'write',
      dependencies: ['lane-active'],
    }),
  ]
  const activeAttempt = attempt({
    assignmentId: 'att-active',
    laneId: 'lane-active',
    kind: 'activation',
    root: '/private/owner\\wt-exec-own-lane-active',
  })
  const residentAttempt = attempt({
    assignmentId: 'att-resident',
    laneId: 'lane-resident',
    kind: 'continuation',
    attemptState: 'confirmed',
    root: '/private/owner\\wt-exec-own-lane-active',
  })
  const coldAttempt = attempt({
    assignmentId: 'att-cold',
    laneId: 'lane-cold',
    kind: 'cold_resume',
    attemptState: 'intent',
    confirmedAt: undefined,
    startedAt: NOW - 1000,
    childId: 'child-cold',
  })
  const assessments =
    options.assessment === undefined
      ? []
      : [
          {
            assessmentId: 'assess-1',
            triggerIds: ['tr-intake'],
            scopeRevision: 2,
            inputDigest: 'digest-1',
            coveredObligations: [
              'outcome:ob-1',
              'task:unit-1:t1',
              'task:unit-1:t2',
              'task:unit-1:t3',
            ],
            proposedPartitions: [childA, childB, childC],
            retainedConstraints: [
              {
                obligationId: 'lane-cold',
                reason: 'needs committed contract',
                releaseCondition: 'contract commit visible',
              },
            ],
            alternatives: ['split early'],
            bottlenecks: [],
            actions: ['queue subset-b'],
            releaseConditions: ['owner approves split'],
            uncovered: [],
            nextReviewAt: NOW + 898_000,
            ...options.assessment,
          },
        ]
  const triggers = options.triggers ?? [ticket('tr-intake', 'intake', NOW - 5_000)]
  const ownSummary = summary({
    executionId: 'exec-own',
    workspaceId: OWN,
    lanes: [...lanes],
    ...(options.state === undefined ? {} : { state: options.state }),
    assessmentsDue: [...triggers],
    lastAssessmentAt: options.assessment === undefined ? undefined : NOW - 2_000,
    ...(options.nextAssessmentAt === undefined
      ? { nextAssessmentAt: NOW + 898_000 }
      : { nextAssessmentAt: options.nextAssessmentAt }),
  })
  const foreignLane = lane({
    id: 'lane-foreign',
    executionId: 'exec-foreign',
    unitId: 'foreign-unit',
    state: 'running',
    owner: 'foreign-owner-private',
    mode: 'write',
    taskCoverage: ['f1'],
    paths: ['foreign/private.ts'],
    worktree: '/private/foreign\\wt-foreign-private',
    branch: 'lane/foreign-private',
  })
  const foreignSummary = summary({
    executionId: 'exec-foreign',
    workspaceId: FOREIGN,
    rootSessionId: 'foreign-session',
    outcomes: [{ id: 'foreign-outcome', description: 'foreign secret outcome' }],
    units: [{ id: 'foreign-unit', tasks: ['f1'], paths: ['foreign/private.ts'] }],
    lanes: [foreignLane],
    bottleneckIds: [],
  })
  const bottleneck: BottleneckRecord = {
    id: 'b-1',
    cause: 'shared contract Bearer bottleneck-secret',
    executionId: 'exec-own',
    affectedLanes: ['lane-cold', 'lane-queued'],
    firstObservedAt: NOW - 120_000,
    lastProgressAt: NOW - 60_000,
    owner: 'lead-owner',
    attemptedRemedies: ['extract contract'],
    expectedReleaseCondition: 'contract commit visible',
    nextReviewAt: NOW - 1_000,
  }
  const observed: BottleneckRecord = {
    id: 'b-2',
    cause: 'capacity contention',
    executionId: 'exec-own',
    affectedLanes: ['lane-queued'],
    firstObservedAt: NOW - 30_000,
    owner: 'lead-owner',
    attemptedRemedies: ['queue dispatch'],
    expectedReleaseCondition: 'slot released',
    observedOutcome: 'slot released',
    nextReviewAt: NOW + 60_000,
  }
  const wait: CapacityWait = {
    laneId: 'lane-queued',
    executionId: 'exec-own',
    scopeRevision: 2,
    ownerSessionId: 'session-own',
    workspaceId: OWN,
    fingerprint: 'fp-lane-queued',
    mode: 'write',
    requiredResource: 'writing',
    effectiveLimit: 8,
    occupyingReservationIds: ['att-active', 'foreign-reservation-private'],
    firstWaitingAt: NOW - 5_000,
    releaseCondition: 'writing slot released',
  }
  const foreignWait: CapacityWait = {
    laneId: 'lane-foreign',
    executionId: 'exec-foreign',
    scopeRevision: 2,
    ownerSessionId: 'foreign-session',
    workspaceId: FOREIGN,
    fingerprint: 'fp-foreign',
    mode: 'write',
    requiredResource: 'writing',
    effectiveLimit: 8,
    occupyingReservationIds: ['foreign-reservation-private'],
    firstWaitingAt: NOW - 10_000,
    releaseCondition: 'foreign release condition private',
  }
  const registry: ExecutionRegistryState = {
    ...EMPTY_EXECUTION_REGISTRY,
    generation: 9,
    executions: { 'exec-own': ownSummary, 'exec-foreign': foreignSummary },
    authorizations: {
      'auth-exec-own': authorization('exec-own', OWN),
      'auth-exec-foreign': authorization('exec-foreign', FOREIGN),
    },
    lanes: {
      ...Object.fromEntries(lanes.map((entry) => [entry.id, entry])),
      'lane-foreign': foreignLane,
    },
    assignments: {
      'att-active': activeAttempt,
      'att-resident': residentAttempt,
      'att-cold': coldAttempt,
      'att-foreign': attempt({
        assignmentId: 'att-foreign',
        executionId: 'exec-foreign',
        laneId: 'lane-foreign',
        kind: 'activation',
        root: '/private/foreign\\wt-foreign-private',
        tag: 'lane-tag: foreign#1',
      }),
    },
    triggers: {
      'exec-own': [...triggers],
      'exec-foreign': [
        {
          triggerId: 'tr-foreign',
          executionId: 'exec-foreign',
          kind: 'intake',
          observedAt: NOW - 500,
          scopeRevision: 2,
        },
      ],
    },
    assessments: { 'exec-own': assessments, 'exec-foreign': [] },
    bottlenecks: { 'exec-own': [bottleneck, observed], 'exec-foreign': [] },
    waits: { 'wait-own': wait, 'wait-foreign': foreignWait },
    stopped: {},
  }
  const observations: ExecutionObservations = {
    capacity: {
      repository: { writingLimit: 8 },
      runtime: {
        limit: 8,
        occupied: 5,
        pending: 1,
        foreignOccupied: 2,
        assessmentOccupants: 0,
        reviewOccupants: 1,
      },
    },
    assessmentRoute: {
      provider: 'spawn',
      model: 'deepseek-flash',
      reasoningEffort: 'max',
      available: true,
    },
    usage: {
      timer: { runs: 4, inputTokens: 100, outputTokens: 25 },
      events: { runs: 7, inputTokens: 23, outputTokens: 11 },
    },
    leadObligations: [
      {
        id: 'oblig-1',
        executionId: 'exec-own',
        action: 'review handoff',
        state: 'blocked',
        reason: 'parent offline',
        recheckAt: NOW + 30_000,
        recheckCondition: 'parent restored',
        continuation: { available: false, reason: 'offline parent' },
      },
      {
        id: 'oblig-foreign',
        executionId: 'exec-foreign',
        action: 'foreign private action',
        state: 'pending',
      },
      {
        id: 'oblig-workspace',
        action: 'workspace handoff',
        state: 'pending',
      },
    ],
    decisions: [
      {
        id: 'dec-1',
        executionId: 'exec-own',
        question: 'Approve the split?',
        reason: 'owner decision required',
        requestedAt: NOW - 5_000,
        releaseCondition: 'owner answers',
      },
      {
        id: 'dec-foreign',
        executionId: 'exec-foreign',
        question: 'foreign private question',
      },
      {
        id: 'dec-workspace',
        question: 'Workspace-level decision?',
      },
    ],
    reviews: [
      {
        unitId: 'unit-1',
        executionId: 'exec-own',
        eligibleAt: NOW - 30_000,
        admittedAt: NOW - 29_000,
        providerAttemptAt: NOW - 28_000,
        failure: 'ACTIVATION_LIMIT_REACHED',
        retries: 1,
      },
      {
        unitId: 'unit-foreign',
        executionId: 'exec-foreign',
        eligibleAt: NOW - 4_000,
        admittedAt: NOW - 3_990,
        activationAt: NOW - 2_000,
      },
      {
        unitId: 'unit-workspace',
        eligibleAt: NOW - 1_000,
        admittedAt: NOW - 900,
      },
    ],
    integration: [
      {
        id: 'int-1',
        executionId: 'exec-own',
        unitId: 'unit-1',
        target: 'main',
        state: 'waiting',
        reason: 'review pending',
        receivedAt: NOW - 4_000,
      },
      {
        id: 'int-workspace',
        target: 'release',
        state: 'waiting',
        receivedAt: NOW - 2_000,
      },
    ],
  }
  return { registry, observations }
}

function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === 'object') {
    for (const entry of Object.values(value as Record<string, unknown>)) deepFreeze(entry)
    Object.freeze(value)
  }
  return value
}

describe('execution projection visibility', () => {
  it('projects scope coverage, owners, assignments, capacity, queue, deadlines, remedies, reviews and obligations', () => {
    const { registry, observations } = ownFixture({
      assessment: {} as Partial<AssessmentResult>,
    })
    // The fixture's default assessment fields fill in the blank override.
    const projection = projectExecutionStatus(
      { registry, observations },
      { workspaceId: OWN, now: NOW },
    )
    expect(projection.availability).toBe('available')
    expect(projection.executions.total).toBe(1)
    const view = projection.executions.items[0]
    expect(view).toMatchObject({
      executionId: 'exec-own',
      state: 'running',
      completion: 'implement',
      parallel: true,
      scopeRevision: 2,
      maxWriteLanes: 8,
    })
    // Complete scope coverage and the validated assessment.
    expect(view?.coverage.status).toBe('complete')
    expect(view?.coverage.counts).toMatchObject({
      outcomes: 1,
      units: 1,
      tasks: 3,
      coveredTasks: 3,
      uncoveredTasks: 0,
      coveredObligations: 4,
      uncoveredObligations: 0,
    })
    expect(view?.coverage.lastValidatedAssessmentId).toBe('assess-1')
    expect(view?.coverage.lastValidatedAt).toBe(NOW - 2_000)
    // Interval, validated assessment, route and separate timer/event usage.
    expect(view?.assessments.status).toBe('validated')
    expect(view?.assessments.timer).toMatchObject({
      state: 'armed',
      intervalSeconds: 900,
      nextAssessmentAt: NOW + 898_000,
      overdue: false,
    })
    expect(view?.assessments.route).toMatchObject({
      provider: 'spawn',
      model: 'deepseek-flash',
      reasoningEffort: 'max',
      status: 'available',
    })
    expect(view?.assessments.usage).toEqual({
      timer: { runs: 4, inputTokens: 100, outputTokens: 25, unknownUsage: false },
      events: { runs: 7, inputTokens: 23, outputTokens: 11, unknownUsage: false },
      unknownUsage: false,
    })
    expect(view?.assessments.triggers.items[0]).toMatchObject({
      triggerId: 'tr-intake',
      status: 'validated',
      coveredByAssessmentId: 'assess-1',
    })
    // Owners, bounded worktree identity, branch and actual assignment methods.
    const lanes = new Map(view?.lanes.items.map((entry) => [entry.id, entry]))
    expect(lanes.get('lane-active')).toMatchObject({
      owner: '[REDACTED PAYLOAD]',
      worktree: 'wt-exec-own-lane-active',
      branch: '[REDACTED PAYLOAD]',
      assignment: {
        method: 'fresh_activation',
        state: 'confirmed',
        confirmed: true,
        tag: 'lane-tag: add-demo#1',
        root: 'wt-exec-own-lane-active',
      },
    })
    expect(JSON.stringify(view)).not.toContain('/private/')
    expect(lanes.get('lane-resident')?.assignment).toMatchObject({
      method: 'resident_continuation',
      confirmed: true,
    })
    expect(lanes.get('lane-cold')?.assignment).toMatchObject({
      method: 'cold_resume',
      state: 'intent',
      confirmed: false,
    })
    expect(lanes.get('lane-queued')?.assignment).toEqual({ method: 'unassigned', confirmed: false })
    // Proposed splits: accepted active child, queued child and not-yet-accepted child.
    const partitions = new Map(
      view?.assessments.lastAssessment?.proposedPartitions.items.map((entry) => [
        entry.childId,
        entry,
      ]),
    )
    expect(partitions.get('child-a')).toMatchObject({
      parentPlanKey: 'add-demo#1',
      status: 'active',
    })
    expect(partitions.get('child-b')).toMatchObject({
      parentPlanKey: 'add-demo#1',
      status: 'queued',
    })
    expect(partitions.get('child-c')?.status).toBe('proposed')
    // Limiting dependency with retained constraint reason and release condition.
    expect(view?.limitingDependencies.items).toContainEqual(
      expect.objectContaining({
        laneId: 'lane-cold',
        dependency: 'lane-active',
        state: 'pending',
        reason: 'needs committed contract',
        releaseCondition: 'contract commit visible',
      }),
    )
    // Queue, own/foreign reservation split, and wait age.
    expect(view?.queue.items[0]).toMatchObject({
      laneId: 'lane-queued',
      requiredResource: 'writing',
      effectiveLimit: 8,
      queuePosition: 1,
      waitedMs: 5_000,
      releaseCondition: 'writing slot released',
      occupyingReservationCount: 2,
      foreignReservationCount: 1,
      occupyingReservationIds: ['att-active'],
    })
    // Repository and runtime capacity plus reserved assessment/review slots.
    expect(projection.capacity.repository).toEqual({
      limit: 8,
      maxWriteLanes: 8,
      ownOccupied: 2,
      foreignOccupied: 1,
      totalOccupied: 3,
      headroom: 5,
      unknown: false,
    })
    expect(projection.capacity.runtime).toEqual({
      limit: 8,
      occupied: 5,
      pending: 1,
      foreignOccupied: 2,
      assessmentOccupants: 0,
      reviewOccupants: 1,
      reservedAssessment: 1,
      reservedReview: 0,
      headroom: 1,
      unknown: false,
    })
    // Remedy outcomes: pending with overdue review and observed with outcome recorded.
    const bottlenecks = new Map(view?.bottlenecks.items.map((entry) => [entry.id, entry]))
    expect(bottlenecks.get('b-1')).toMatchObject({
      cause: '[REDACTED PAYLOAD]',
      owner: 'lead-owner',
      ageMs: 120_000,
      remedies: {
        attempted: ['extract contract'],
        expectedReleaseCondition: 'contract commit visible',
        status: 'pending',
      },
      reviewOverdue: true,
    })
    expect(bottlenecks.get('b-2')?.remedies).toMatchObject({
      observedOutcome: 'slot released',
      status: 'observed',
    })
    // Review admission is distinct from runtime activation and from waiting.
    expect(view?.reviews.items[0]).toMatchObject({
      unitId: 'unit-1',
      stage: 'provider_attempt',
      admission: { status: 'admitted', at: NOW - 29_000, latencyMs: 1_000 },
      runtimeActivation: {
        status: 'rejected',
        reason: 'ACTIVATION_LIMIT_REACHED',
      },
      waitingForRuntime: true,
      providerAttempted: true,
      retries: 1,
    })
    // Lead obligations, continuation availability, decisions and integration.
    expect(view?.leadObligations.items[0]).toMatchObject({
      id: 'oblig-1',
      action: 'review handoff',
      state: 'blocked',
      reason: 'parent offline',
      recheckAt: NOW + 30_000,
      recheckCondition: 'parent restored',
      continuationAvailable: false,
      continuationReason: 'offline parent',
    })
    expect(view?.decisions.items[0]).toMatchObject({
      id: 'dec-1',
      question: 'Approve the split?',
      reason: 'owner decision required',
      ageMs: 5_000,
      releaseCondition: 'owner answers',
    })
    expect(view?.integration.items[0]).toMatchObject({
      id: 'int-1',
      target: 'main',
      state: 'waiting',
      reason: 'review pending',
    })
    // Another execution's and the workspace's unattributed observations are not mixed in.
    expect(view?.leadObligations.items.map((entry) => entry.id)).toEqual(['oblig-1'])
    expect(view?.decisions.items.map((entry) => entry.id)).toEqual(['dec-1'])
    expect(view?.reviews.items.map((entry) => entry.unitId)).toEqual(['unit-1'])
    expect(view?.integration.items.map((entry) => entry.id)).toEqual(['int-1'])
    expect(projection.workspace.leadObligations.items).toMatchObject([
      { id: 'oblig-workspace', action: 'workspace handoff' },
    ])
    expect(projection.workspace.decisions.items).toMatchObject([
      { id: 'dec-workspace', question: 'Workspace-level decision?' },
    ])
    expect(projection.workspace.reviews.items).toMatchObject([{ unitId: 'unit-workspace' }])
    expect(projection.workspace.integration.items).toMatchObject([
      { id: 'int-workspace', target: 'release' },
    ])
  })

  it('redacts private fields and discloses only aggregate foreign pressure', () => {
    const { registry, observations } = ownFixture({
      assessment: {} as Partial<AssessmentResult>,
    })
    const projection = projectExecutionStatus(
      { registry, observations },
      { workspaceId: OWN, now: NOW },
    )
    const serialized = JSON.stringify(projection)
    for (const forbidden of [
      'owner-secret',
      'path-secret',
      'branch-secret',
      'bottleneck-secret',
      'foreign-secret',
      'foreign-outcome',
      'foreign-unit',
      'foreign-owner-private',
      'foreign-private',
      'foreign-session',
      'foreign-reservation-private',
      'foreign private action',
      'foreign private question',
    ]) {
      expect(serialized, forbidden).not.toContain(forbidden)
    }
    expect(projection.foreignPressure).toEqual({
      executionCount: 1,
      writingOccupied: 1,
      runtimeOccupied: 2,
      queued: 0,
      blocked: 0,
    })
    expect(projection.executions.items.map((entry) => entry.executionId)).toEqual(['exec-own'])
  })

  it('reports pending and overdue trigger freshness, unknown coverage and missing observations', () => {
    const { registry, observations } = ownFixture({
      assessment: undefined,
      triggers: [
        ticket('tr-fresh', 'turn_close', NOW - 10_000),
        ticket('tr-old', 'progress_expiry', NOW - 70_000),
      ],
      nextAssessmentAt: NOW - 1_000,
    })
    const projection = projectExecutionStatus(
      {
        registry,
        observations: {
          ...observations,
          usage: undefined,
          assessmentRoute: undefined,
          capacity: undefined,
        },
      },
      { workspaceId: OWN, now: NOW },
    )
    const view = projection.executions.items[0]
    expect(view?.coverage.status).toBe('unknown')
    expect(view?.coverage.missing).toContain('validated assessment')
    expect(view?.assessments.status).toBe('overdue')
    expect(view?.assessments.timer).toMatchObject({
      state: 'armed',
      intervalSeconds: 900,
      nextAssessmentAt: NOW - 1_000,
      overdue: true,
    })
    const triggers = new Map(
      view?.assessments.triggers.items.map((entry) => [entry.triggerId, entry]),
    )
    expect(triggers.get('tr-fresh')).toMatchObject({
      status: 'pending',
      overdue: false,
      ageMs: 10_000,
    })
    expect(triggers.get('tr-old')).toMatchObject({
      status: 'overdue',
      overdue: true,
      ageMs: 70_000,
    })
    expect(view?.assessments.oldestUncoveredAt).toBe(NOW - 70_000)
    expect(view?.assessments.oldestUncoveredAgeMs).toBe(70_000)
    expect(view?.assessments.overdueByMs).toBe(10_000)
    // Missing observations stay unknown, never fabricated zeros.
    expect(view?.assessments.route).toEqual({
      provider: null,
      model: null,
      reasoningEffort: null,
      status: 'unknown',
    })
    expect(view?.assessments.usage).toEqual({
      timer: { runs: null, inputTokens: null, outputTokens: null, unknownUsage: true },
      events: { runs: null, inputTokens: null, outputTokens: null, unknownUsage: true },
      unknownUsage: true,
    })
    expect(projection.capacity.runtime).toEqual({
      limit: null,
      occupied: null,
      pending: null,
      foreignOccupied: null,
      assessmentOccupants: null,
      reviewOccupants: null,
      reservedAssessment: null,
      reservedReview: null,
      headroom: null,
      unknown: true,
    })
    expect(projection.capacity.repository.limit).toBe(8)
    expect(projection.capacity.repository.headroom).toBe(5)
  })

  it('shows a suspended timer with reason and release condition while waiting for the owner', () => {
    const { registry, observations } = ownFixture({
      assessment: {
        suspension: 'owner_decision',
        nextReviewAt: null,
        releaseConditions: ['owner decision recorded'],
      } as Partial<AssessmentResult>,
      nextAssessmentAt: null,
    })
    const projection = projectExecutionStatus(
      { registry, observations: { ...observations, usage: undefined } },
      { workspaceId: OWN, now: NOW },
    )
    const view = projection.executions.items[0]
    expect(view?.assessments.timer).toEqual({
      state: 'suspended',
      intervalSeconds: 900,
      nextAssessmentAt: null,
      deadlineKnown: true,
      overdue: false,
      reason: 'owner_decision',
      releaseCondition: 'owner decision recorded',
    })
    expect(view?.assessments.usage.unknownUsage).toBe(true)
    expect(view?.assessments.usage.timer.runs).toBeNull()
  })

  it('disarms terminal timers and reports an unavailable assessment route', () => {
    const { registry, observations } = ownFixture({
      state: 'completed',
      assessment: {} as Partial<AssessmentResult>,
      nextAssessmentAt: NOW + 898_000,
    })
    const projection = projectExecutionStatus(
      {
        registry,
        observations: {
          ...observations,
          assessmentRoute: {
            provider: 'spawn',
            model: 'deepseek-flash',
            reasoningEffort: 'max',
            available: false,
            reason: 'provider token=route-secret unavailable',
            recovery: 'retry later',
          },
        },
      },
      { workspaceId: OWN, now: NOW },
    )
    const view = projection.executions.items[0]
    expect(view?.assessments.timer).toMatchObject({
      state: 'disarmed',
      nextAssessmentAt: null,
      overdue: false,
    })
    expect(view?.assessments.route).toMatchObject({
      status: 'unavailable',
      reason: '[REDACTED PAYLOAD]',
      recovery: 'retry later',
    })
    expect(view?.assessments.status).toBe('unavailable')
  })

  it('traverses every record and reports bounded output with complete totals', () => {
    const lanes: ExecutionLane[] = []
    for (let index = 0; index < EXECUTION_PROJECTION_LIMITS.lanes + 15; index += 1) {
      const id = `lane-${String(index).padStart(4, '0')}`
      lanes.push(
        lane({
          id,
          unitId: 'unit-1',
          state: 'completed',
          taskCoverage:
            index === EXECUTION_PROJECTION_LIMITS.lanes + 15 - 1 ? ['t1', 't2', 't3'] : [],
        }),
      )
    }
    const { registry, observations } = ownFixture({
      lanes,
      assessment: {} as Partial<AssessmentResult>,
    })
    const projection = projectExecutionStatus(
      { registry, observations },
      { workspaceId: OWN, now: NOW },
    )
    const view = projection.executions.items[0]
    expect(view?.lanes.total).toBe(EXECUTION_PROJECTION_LIMITS.lanes + 15)
    expect(view?.lanes.items).toHaveLength(EXECUTION_PROJECTION_LIMITS.lanes)
    expect(view?.lanes.truncated).toBe(true)
    // The final lane lies beyond the output bound yet contributes to coverage.
    expect(view?.lanes.items.some((entry) => entry.id === 'lane-0214')).toBe(false)
    expect(view?.coverage.status).toBe('complete')
    expect(view?.coverage.counts.coveredTasks).toBe(3)
    const coveredUnit = view?.coverage.units.items[0]
    expect(coveredUnit?.laneIds).toMatchObject({
      total: EXECUTION_PROJECTION_LIMITS.lanes + 15,
      truncated: true,
    })
    expect(coveredUnit?.laneIds.items).toHaveLength(EXECUTION_PROJECTION_LIMITS.stringList)
    expect(coveredUnit?.laneIds.items).not.toContain('lane-0214')
    expect(coveredUnit?.coveredTasks).toEqual({
      items: ['t1', 't2', 't3'],
      total: 3,
      truncated: false,
    })
    expect(coveredUnit?.uncoveredTasks).toEqual({ items: [], total: 0, truncated: false })
    // Executions are bounded as well, with the complete total preserved.
    const many: ExecutionRegistryState = {
      ...EMPTY_EXECUTION_REGISTRY,
      executions: Object.fromEntries(
        Array.from({ length: EXECUTION_PROJECTION_LIMITS.executions + 5 }, (_, index) => [
          `exec-${String(index).padStart(2, '0')}`,
          summary({
            executionId: `exec-${String(index).padStart(2, '0')}`,
            workspaceId: OWN,
          }),
        ]),
      ),
    }
    const bounded = projectExecutionStatus(many, { workspaceId: OWN, now: NOW })
    expect(bounded.executions.items).toHaveLength(EXECUTION_PROJECTION_LIMITS.executions)
    expect(bounded.executions.total).toBe(EXECUTION_PROJECTION_LIMITS.executions + 5)
    expect(bounded.executions.truncated).toBe(true)
    // Long and credential-shaped strings are bounded and redacted.
    expect((view?.lanes.items[0]?.owner ?? '').length).toBeLessThanOrEqual(
      EXECUTION_PROJECTION_LIMITS.text,
    )
  })

  it('treats an uncovered trigger as overdue at the 60 second boundary', () => {
    const cases = [
      [59_999, 'pending', undefined],
      [60_000, 'overdue', 0],
      [60_001, 'overdue', 1],
    ] as const
    for (const [age, status, overdueBy] of cases) {
      const { registry, observations } = ownFixture({
        assessment: undefined,
        triggers: [ticket('tr-boundary', 'intake', NOW - age)],
        nextAssessmentAt: NOW + 898_000,
      })
      const projection = projectExecutionStatus(
        { registry, observations },
        { workspaceId: OWN, now: NOW },
      )
      const view = projection.executions.items[0]
      expect(view?.assessments.triggers.items[0]).toMatchObject({
        triggerId: 'tr-boundary',
        status,
        overdue: status === 'overdue',
      })
      expect(view?.assessments.status).toBe(status)
      if (overdueBy === undefined) expect(view?.assessments.overdueByMs).toBeUndefined()
      else expect(view?.assessments.overdueByMs).toBe(overdueBy)
    }
  })

  it('counts canonical obligation ids and per-unit task coverage for executions sharing local task ids', () => {
    const alphaLane = lane({
      id: 'alpha#1',
      executionId: 'exec-alpha',
      unitId: 'alpha',
      state: 'running',
      taskCoverage: ['t1'],
      mode: 'write',
    })
    const alpha = summary({
      executionId: 'exec-alpha',
      workspaceId: OWN,
      outcomes: [{ id: 'alpha', description: 'Alpha outcome' }],
      units: [{ id: 'alpha', change: 'add-alpha', tasks: ['t1'], paths: ['packages/alpha/'] }],
      lanes: [alphaLane],
      bottleneckIds: [],
    })
    const beta = summary({
      executionId: 'exec-beta',
      workspaceId: OWN,
      rootSessionId: 'session-beta',
      outcomes: [{ id: 'beta', description: 'Beta outcome' }],
      units: [{ id: 'beta', change: 'add-beta', tasks: ['t1'], paths: ['packages/beta/'] }],
      lanes: [],
      bottleneckIds: [],
    })
    const assessment = (id: string, obligations: readonly string[]): AssessmentResult => ({
      assessmentId: `assess-${id}`,
      triggerIds: [`tr-${id}`],
      scopeRevision: 2,
      inputDigest: 'digest',
      coveredObligations: obligations,
      proposedPartitions: [],
      retainedConstraints: [],
      alternatives: [],
      bottlenecks: [],
      actions: [],
      releaseConditions: [],
      uncovered: [],
      nextReviewAt: NOW + 898_000,
    })
    const registry: ExecutionRegistryState = {
      ...EMPTY_EXECUTION_REGISTRY,
      executions: { 'exec-alpha': alpha, 'exec-beta': beta },
      lanes: { 'alpha#1': alphaLane },
      assessments: {
        'exec-alpha': [assessment('alpha', ['outcome:alpha', 'task:alpha:t1'])],
        'exec-beta': [assessment('beta', ['outcome:beta', 'task:beta:t1'])],
      },
    }
    const projection = projectExecutionStatus(registry, { workspaceId: OWN, now: NOW })
    const alphaView = projection.executions.items.find(
      (entry) => entry.executionId === 'exec-alpha',
    )
    const betaView = projection.executions.items.find((entry) => entry.executionId === 'exec-beta')
    expect(alphaView?.coverage.status).toBe('complete')
    expect(alphaView?.coverage.counts).toMatchObject({
      outcomes: 1,
      units: 1,
      tasks: 1,
      coveredTasks: 1,
      uncoveredTasks: 0,
      coveredObligations: 2,
      uncoveredObligations: 0,
    })
    expect(alphaView?.coverage.outcomes.items[0]?.assessed).toBe(true)
    expect(alphaView?.coverage.units.items[0]).toMatchObject({
      state: 'covered',
      assessed: true,
    })
    // Beta has no lane for its local t1, even though alpha covers a task named t1.
    expect(betaView?.coverage.status).toBe('partial')
    expect(betaView?.coverage.counts).toMatchObject({
      tasks: 1,
      coveredTasks: 0,
      uncoveredTasks: 1,
      coveredObligations: 2,
      uncoveredObligations: 0,
    })
    expect(betaView?.coverage.outcomes.items[0]?.assessed).toBe(true)
    expect(betaView?.coverage.units.items[0]).toMatchObject({
      state: 'uncovered',
      assessed: true,
      uncoveredTasks: { items: ['t1'], total: 1, truncated: false },
    })
  })

  it('bounds nested lists while preserving complete coverage counts', () => {
    const tasks = Array.from(
      { length: 150 },
      (_, index) => `task-${String(index).padStart(3, '0')}`,
    )
    const registry: ExecutionRegistryState = {
      ...EMPTY_EXECUTION_REGISTRY,
      executions: {
        'exec-many': summary({
          executionId: 'exec-many',
          workspaceId: OWN,
          outcomes: [{ id: 'ob-1', description: 'Deliver the feature' }],
          units: [{ id: 'unit-many', tasks, paths: [] }],
          lanes: [],
          bottleneckIds: [],
        }),
      },
    }
    const view = projectExecutionStatus(registry, { workspaceId: OWN, now: NOW }).executions
      .items[0]
    expect(view?.coverage.units.items[0]?.uncoveredTasks).toMatchObject({
      total: 150,
      truncated: true,
    })
    expect(view?.coverage.units.items[0]?.uncoveredTasks.items).toHaveLength(
      EXECUTION_PROJECTION_LIMITS.stringList,
    )
    expect(view?.coverage.counts).toMatchObject({
      tasks: 150,
      coveredTasks: 0,
      uncoveredTasks: 150,
    })
  })

  it('filters observations to their execution and keeps unattributed records workspace-scoped', () => {
    const { registry, observations } = ownFixture({
      assessment: {} as Partial<AssessmentResult>,
    })
    const beta = summary({
      executionId: 'exec-beta',
      workspaceId: OWN,
      rootSessionId: 'session-beta',
      outcomes: [{ id: 'ob-beta', description: 'Beta' }],
      units: [{ id: 'unit-beta', tasks: [], paths: [] }],
      bottleneckIds: [],
    })
    const extended: ExecutionObservations = {
      ...observations,
      leadObligations: [
        ...(observations.leadObligations ?? []),
        { id: 'oblig-beta', executionId: 'exec-beta', action: 'beta handoff' },
      ],
      decisions: [
        ...(observations.decisions ?? []),
        { id: 'dec-beta', executionId: 'exec-beta', question: 'Beta question?' },
      ],
      reviews: [
        ...(observations.reviews ?? []),
        { unitId: 'unit-beta', executionId: 'exec-beta', eligibleAt: NOW - 500 },
      ],
      integration: [
        ...(observations.integration ?? []),
        { id: 'int-beta', executionId: 'exec-beta', unitId: 'unit-beta', state: 'waiting' },
      ],
    }
    const projection = projectExecutionStatus(
      {
        registry: { ...registry, executions: { ...registry.executions, 'exec-beta': beta } },
        observations: extended,
      },
      { workspaceId: OWN, now: NOW },
    )
    const alphaView = projection.executions.items.find((entry) => entry.executionId === 'exec-own')
    const betaView = projection.executions.items.find((entry) => entry.executionId === 'exec-beta')
    expect(alphaView?.leadObligations.items.map((entry) => entry.id)).toEqual(['oblig-1'])
    expect(betaView?.leadObligations.items.map((entry) => entry.id)).toEqual(['oblig-beta'])
    expect(alphaView?.decisions.items.map((entry) => entry.id)).toEqual(['dec-1'])
    expect(betaView?.decisions.items.map((entry) => entry.id)).toEqual(['dec-beta'])
    expect(alphaView?.reviews.items.map((entry) => entry.unitId)).toEqual(['unit-1'])
    expect(betaView?.reviews.items.map((entry) => entry.unitId)).toEqual(['unit-beta'])
    expect(alphaView?.integration.items.map((entry) => entry.id)).toEqual(['int-1'])
    expect(betaView?.integration.items.map((entry) => entry.id)).toEqual(['int-beta'])
    expect(projection.workspace.leadObligations.items.map((entry) => entry.id)).toEqual([
      'oblig-workspace',
    ])
    expect(projection.workspace.decisions.items.map((entry) => entry.id)).toEqual(['dec-workspace'])
    expect(projection.workspace.reviews.items.map((entry) => entry.unitId)).toEqual([
      'unit-workspace',
    ])
    expect(projection.workspace.integration.items.map((entry) => entry.id)).toEqual([
      'int-workspace',
    ])
  })

  it('uses the scheduler effective minimum repository limit and active occupancy', () => {
    const { registry, observations } = ownFixture({
      assessment: {} as Partial<AssessmentResult>,
    })
    const small = summary({
      executionId: 'exec-small',
      workspaceId: OWN,
      writingLimit: 3,
      maxWriteLanes: 3,
      outcomes: [{ id: 'ob-small', description: 'Small' }],
      units: [{ id: 'unit-small', tasks: [], paths: [] }],
      lanes: [],
      bottleneckIds: [],
    })
    const extended: ExecutionRegistryState = {
      ...registry,
      executions: { ...registry.executions, 'exec-small': small },
    }
    const projection = projectExecutionStatus(
      {
        registry: extended,
        observations: {
          ...observations,
          capacity: { repository: { writingLimit: 8 } },
        },
      },
      { workspaceId: OWN, now: NOW },
    )
    const scheduler = computeSchedulingCapacity(extended, { repositoryWritingLimit: 8 })
    const effective = scheduler.repositories['repo-1']
    expect(effective?.limit).toBe(3)
    expect(projection.capacity.repository).toMatchObject({
      limit: effective?.limit,
      maxWriteLanes: 3,
      ownOccupied: 2,
      foreignOccupied: 1,
      totalOccupied: 3,
      headroom: effective?.available,
      unknown: false,
    })
    expect(projection.capacity.repository.headroom).toBe(0)
  })

  it('reports an unreadable registry as unavailable instead of empty work', () => {
    const { registry, observations } = ownFixture({})
    const projection = projectExecutionStatus(
      {
        registry,
        observations,
        availability: 'unavailable',
        reason: 'registry failed verification token=registry-secret',
      },
      { workspaceId: OWN, now: NOW },
    )
    expect(projection.availability).toBe('unavailable')
    expect(projection.executions).toEqual({ items: [], total: 0, truncated: false })
    expect(projection.workspace.leadObligations.items).toEqual([])
    expect(projection.capacity.repository.unknown).toBe(true)
    expect(JSON.stringify(projection)).not.toContain('registry-secret')
  })

  it('keeps timer and event usage separate and charges a mixed capture once to events', () => {
    const metrics = new ExecutionMetrics()
    metrics.recordAssessment({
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
    })
    metrics.recordAssessment({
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
    })
    const buckets = metrics.snapshot().assessments.buckets
    const { registry, observations } = ownFixture({})
    const projection = projectExecutionStatus(
      {
        registry,
        observations: {
          ...observations,
          usage: {
            timer: {
              runs: buckets.timer.assessments,
              inputTokens: buckets.timer.inputTokens,
              outputTokens: buckets.timer.outputTokens,
              unknown: buckets.timer.unknownUsageAssessments > 0,
            },
            events: {
              runs: buckets.events.assessments,
              inputTokens: buckets.events.inputTokens,
              outputTokens: buckets.events.outputTokens,
              unknown: buckets.events.unknownUsageAssessments > 0,
            },
          },
        },
      },
      { workspaceId: OWN, now: NOW },
    )
    expect(projection.executions.items[0]?.assessments.usage).toEqual({
      timer: { runs: 1, inputTokens: 150, outputTokens: 30, unknownUsage: false },
      events: { runs: 1, inputTokens: 10, outputTokens: 5, unknownUsage: false },
      unknownUsage: false,
    })
  })

  it('reads status and timeline without mutating the registry or its files', async () => {
    const { registry, observations } = ownFixture({
      assessment: {} as Partial<AssessmentResult>,
    })
    const snapshot = JSON.stringify(registry)
    deepFreeze(registry)
    deepFreeze(observations)
    const projection = projectExecutionStatus(
      { registry, observations },
      { workspaceId: OWN, now: NOW },
    )
    expect(JSON.stringify(registry)).toBe(snapshot)
    expect(projectExecutionStatus(undefined, { workspaceId: OWN, now: NOW })).toMatchObject({
      availability: 'unavailable',
      executions: { items: [], total: 0, truncated: false },
    })
    expect(unavailableExecutionProjection(NOW).capacity.runtime.unknown).toBe(true)

    const workspace = await mkdtemp(join(tmpdir(), 'workflows-visibility-'))
    TEMP_DIRECTORIES.push(workspace)
    const session = 'session-own'
    const dir = join(
      workspace,
      '.dsh',
      'work-checkpoints',
      createHash('sha256').update(session).digest('hex').slice(0, 16),
    )
    await mkdir(dir, { recursive: true })
    const checkpointFile = join(dir, '1.json')
    await writeFile(
      checkpointFile,
      JSON.stringify({
        outcome: 'continue',
        turn: 1,
        lanes: [],
        bottleneck: { id: 'b-1', owner: 'lead', action: 'lead_action', targets: ['x'] },
        next: 'continue',
      }),
    )
    const before = await readFile(checkpointFile)
    let providerCalls = 0
    const services: WorkflowApiServices = {
      agents: { get: (id) => (id === session ? { session: { id } } : undefined) },
      workingDirectory: { get: () => workspace },
      journal: {
        read: async () => ({ records: [], next: undefined }),
      } as never,
      healthFor: () =>
        ({
          snapshot: () => ({ listenerCount: 1, journalWritable: true, triggerCount: 0 }),
          stateFor: () => 'healthy',
        }) as never,
      triggers: [],
      executionStatusFor: () => {
        providerCalls += 1
        return projection
      },
    }
    const routes = createWorkflowRoutes(services)
    const healthRoute = routes.find((entry) => entry.path === HEALTH_ROUTE)
    const runsRoute = routes.find((entry) => entry.path === RUNS_ROUTE)
    expect(healthRoute).toBeDefined()
    expect(runsRoute).toBeDefined()
    const healthResponse = await healthRoute?.fetch(
      new Request(`http://localhost${HEALTH_ROUTE}?session=${session}`),
    )
    expect(healthResponse?.status).toBe(200)
    const healthBody = (await healthResponse?.json()) as { execution?: ExecutionProjection }
    expect(healthBody.execution?.availability).toBe('available')
    expect(healthBody.execution?.executions.items[0]?.executionId).toBe('exec-own')
    expect(providerCalls).toBe(1)
    expect(JSON.stringify(registry)).toBe(snapshot)
    // The timeline includes bounded continuous execution rows for the requesting session.
    expect(await sessionRuns(workspace, session)).toHaveLength(1)
    const history = await sessionRuns(workspace, session, undefined, projection)
    expect(history.map((entry) => entry.id)).toContain('execution:exec-own')
    const executionRow = history.find((entry) => entry.id === 'execution:exec-own')
    expect(executionRow).toMatchObject({
      source: 'execution',
      session,
      attribution: 'local',
      status: 'running',
      title: 'Continuous execution exec-own',
    })
    expect(executionRow?.steps.some((step) => step.id === 'lane:lane-active')).toBe(true)
    expect(JSON.stringify(executionRow)).not.toContain('/private/')
    expect(JSON.stringify(executionRow)).not.toContain('owner-secret')
    const ownView = projection.executions.items[0]
    if (ownView === undefined) throw new Error('the fixture execution must project')
    const multiSession: ExecutionProjection = {
      ...projection,
      executions: {
        ...projection.executions,
        items: [
          ...projection.executions.items,
          { ...ownView, executionId: 'exec-other', rootSessionId: 'other-session' },
        ],
        total: projection.executions.total + 1,
      },
    }
    const otherSession = await sessionRuns(workspace, 'other-session', undefined, multiSession)
    expect(
      otherSession.filter((entry) => entry.source === 'execution').map((entry) => entry.id),
    ).toEqual(['execution:exec-other'])
    const ownSession = await sessionRuns(workspace, session, undefined, multiSession)
    expect(ownSession.some((entry) => entry.id === 'execution:exec-other')).toBe(false)
    expect(ownSession.some((entry) => entry.id === 'execution:exec-own')).toBe(true)
    const runsResponse = await runsRoute?.fetch(
      new Request(`http://localhost${RUNS_ROUTE}?session=${session}`),
    )
    expect(runsResponse?.status).toBe(200)
    const runsBody = (await runsResponse?.json()) as { runs?: unknown }
    expect(Array.isArray(runsBody.runs)).toBe(true)
    expect(await readFile(checkpointFile)).toEqual(before)
    expect(JSON.stringify(registry)).toBe(snapshot)
    expect(providerCalls).toBeGreaterThanOrEqual(1)
    // A failing provider is a generic unknown, with no raw error leak.
    const failing = createWorkflowRoutes({
      ...services,
      executionStatusFor: () => {
        throw new Error('secret token=provider-secret')
      },
    })
    const failure = await failing
      .find((entry) => entry.path === HEALTH_ROUTE)
      ?.fetch(new Request(`http://localhost${HEALTH_ROUTE}?session=${session}`))
    expect(failure?.status).toBe(200)
    const body = JSON.stringify(await failure?.json())
    expect(body).toContain('"availability":"unavailable"')
    expect(body).not.toContain('provider-secret')
  })
})

describe('execution client surface', () => {
  const locale = loadClientModules(['locale.ts']).EN as Record<string, string>
  const ui = loadClientModules(['execution.tsx'])
  const translate = (key: string): string => locale[key] ?? key

  it('renders the complete bounded execution view with accessible headings and tables', () => {
    const { registry, observations } = ownFixture({
      assessment: {} as Partial<AssessmentResult>,
    })
    const projection = projectExecutionStatus(
      { registry, observations },
      { workspaceId: OWN, now: NOW },
    )
    const tree = call(ui, 'ExecutionPanel', {
      execution: projection,
      t: translate,
      now: NOW,
    })
    const rendered = elements(tree)
    const content = elementText(tree)
    expect(content).toContain('Continuous execution')
    expect(content).toContain('exec-own')
    expect(content).toContain('Lanes and worktree owners')
    expect(content).toContain('wt-exec-own-lane-active')
    expect(content).toContain('[REDACTED PAYLOAD]')
    expect(content).toContain('fresh activation')
    expect(content).toContain('resident continuation')
    expect(content).toContain('cold resume')
    expect(content).toContain('Capacity queue')
    expect(content).toContain('lane-queued')
    expect(content).toContain('needs committed contract')
    expect(content).toContain('contract commit visible')
    expect(content).toContain('deepseek-flash')
    expect(content).toContain('Assessment timer')
    expect(content).toContain('Timer captures: 4')
    expect(content).toContain('Event captures: 7')
    expect(content).toContain('Input tokens: 100')
    expect(content).toContain('Output tokens: 25')
    expect(content).toContain('Input tokens: 23')
    expect(content).toContain('Output tokens: 11')
    expect(content).toContain('extract contract')
    expect(content).toContain('slot released')
    expect(content).toContain('Proposed splits')
    expect(content).toContain('Parent plan')
    expect(content).toContain('review handoff')
    expect(content).toContain('Approve the split?')
    expect(content).toContain('Engine admission')
    expect(content).toContain('Runtime activation')
    expect(content).toContain('ACTIVATION_LIMIT_REACHED')
    expect(content).toContain('Workspace-level observations')
    expect(content).toContain('workspace handoff')
    expect(content).toContain('Workspace-level decision?')
    expect(content).toContain('unit-workspace')
    expect(content).toContain('int-workspace')
    expect(content).not.toContain('foreign private action')
    expect(content).toContain('Other workspaces (aggregate pressure)')
    expect(content).not.toContain('foreign-owner-private')
    expect(content).not.toContain('/private/')

    // Accessible structure: labelled region, heading hierarchy, scoped tables.
    const sections = rendered.filter((element) => element.type === 'section')
    expect(sections.length).toBeGreaterThan(0)
    const section = sections[0]
    const labelId = section?.props['aria-labelledby']
    expect(typeof labelId).toBe('string')
    const heading = rendered.find(
      (element) => element.type === 'h3' && element.props.id === labelId,
    )
    expect(heading).toBeDefined()
    const tables = rendered.filter((element) => element.type === 'table')
    expect(tables.length).toBeGreaterThan(0)
    for (const table of tables) {
      expect(typeof table.props['aria-label']).toBe('string')
      expect(String(table.props['aria-label']).length).toBeGreaterThan(0)
    }
    const headers = rendered.filter((element) => element.type === 'th')
    expect(headers.length).toBeGreaterThan(0)
    expect(headers.every((element) => element.props.scope === 'col')).toBe(true)
    const buttons = rendered.filter((element) => element.type === 'button')
    expect(buttons).toHaveLength(0)
  })

  it('shows unavailable coverage and suspended waiting without waking anything', () => {
    const unavailable = call(ui, 'ExecutionPanel', {
      execution: unavailableExecutionProjection(NOW),
      t: translate,
    })
    const unavailableText = elementText(unavailable)
    expect(unavailableText).toContain('Execution observations are unavailable')
    expect(unavailableText).toContain('Scope coverage and capacity are unknown.')
    expect(elements(unavailable).some((element) => element.props.role === 'status')).toBe(true)

    const { registry, observations } = ownFixture({
      assessment: {
        suspension: 'owner_decision',
        nextReviewAt: null,
        releaseConditions: ['owner decision recorded'],
      } as Partial<AssessmentResult>,
      nextAssessmentAt: null,
    })
    const projection = projectExecutionStatus(
      { registry, observations: { ...observations, usage: undefined } },
      { workspaceId: OWN, now: NOW },
    )
    const tree = call(ui, 'ExecutionPanel', { execution: projection, t: translate, now: NOW })
    const content = elementText(tree)
    expect(content).toContain('suspended')
    expect(content).toContain('waiting for an owner decision')
    expect(content).toContain('owner decision recorded')
    expect(content).toContain('unknown usage')
    expect(elements(tree).filter((element) => element.type === 'button')).toHaveLength(0)
  })

  it('renders a continuous execution history row as its own run source', () => {
    const detail = loadClientModules(['run-detail.tsx'])
    const tree = call(detail, 'RunDetailPage', {
      run: {
        id: 'execution:exec-own',
        source: 'execution',
        session: 'session-own',
        attribution: 'local',
        title: 'Continuous execution exec-own',
        startedAt: NOW - 60_000,
        status: 'running',
        lifecycle: 'running',
        steps: [
          {
            id: 'lane:lane-active',
            title: 'lane-active (worker)',
            state: 'running',
            evidence: 'wt-exec-own-lane-active',
          },
        ],
      },
      t: translate,
      session: 'session-own',
      onBack: () => {},
    })
    const content = elementText(tree)
    expect(content).toContain('Continuous execution exec-own')
    expect(content).toContain('continuous execution')
    expect(content).toContain('lane-active (worker)')
    expect(content).toContain('wt-exec-own-lane-active')
    expect(content).toContain('running')
  })
})

function reviewFixture(): ExecutionRegistryState {
  const state: NonNullable<ExecutionRegistryState['sessionReviews']> = {
    sessions: {
      'session-a': {
        sessionId: 'session-a',
        rootSessionId: 'session-a',
        workspaceId: OWN,
        repositoryId: 'repo-1',
        role: 'root',
        status: 'active',
        activeMs: 1_800_000,
        nextDueActiveMs: 3_600_000,
        lastAccountedAt: NOW - 1_000,
        ownerRequest: 'owner request /private/owner/prompt-secret.ts',
        childDelegation: 'allowed',
        delegationSource: 'direct_owner_event',
        obligations: [
          {
            id: 'ob-a-1',
            description: 'Ship feature',
            status: 'open',
            source: 'owner_request',
            observedAt: NOW - 100_000,
            updatedAt: NOW - 1_000,
            owner: 'lead-owner',
            nextAction: 'write code',
            evidence: ['packages/demo/a.ts'],
          },
          {
            id: 'ob-a-2',
            description: 'Run tests /private/owner/tests-secret',
            status: 'completed',
            source: 'plan',
            observedAt: NOW - 90_000,
            updatedAt: NOW - 80_000,
            completedAt: NOW - 80_000,
            evidence: [],
          },
        ],
        redFlagIds: ['flag-a'],
        bottleneckIds: ['bn-a'],
        due: false,
        firstSeenAt: NOW - 500_000,
        updatedAt: NOW - 1_000,
        lastReviewAt: NOW - 60_000,
      },
      'session-b': {
        sessionId: 'session-b',
        rootSessionId: 'session-b',
        workspaceId: OWN,
        repositoryId: 'repo-1',
        role: 'root',
        status: 'paused',
        activeMs: 600_000,
        nextDueActiveMs: 1_800_000,
        lastAccountedAt: NOW - 2_000,
        childDelegation: 'forbidden',
        delegationSource: 'session_policy',
        obligations: [
          {
            id: 'ob-b-1',
            description: 'Neighbor obligation B',
            status: 'open',
            source: 'observed',
            observedAt: NOW - 50_000,
            updatedAt: NOW - 2_000,
          },
        ],
        redFlagIds: ['flag-b'],
        bottleneckIds: ['bn-b'],
        due: true,
        dueSince: NOW - 5_000,
        pauseReason: 'owner_decision',
        firstSeenAt: NOW - 400_000,
        updatedAt: NOW - 2_000,
      },
      'session-foreign': {
        sessionId: 'session-foreign',
        rootSessionId: 'session-foreign',
        workspaceId: FOREIGN,
        repositoryId: 'repo-foreign',
        role: 'root',
        status: 'active',
        activeMs: 42,
        nextDueActiveMs: 1_800_000,
        lastAccountedAt: NOW,
        childDelegation: 'forbidden',
        delegationSource: 'session_policy',
        obligations: [],
        redFlagIds: ['flag-foreign'],
        bottleneckIds: [],
        due: false,
        firstSeenAt: NOW - 1_000,
        updatedAt: NOW,
      },
    },
    reviews: {
      'rev-a': {
        reviewId: 'rev-a',
        rootSessionId: 'session-a',
        workspaceId: OWN,
        treeSessionIds: ['session-a'],
        triggerSessionIds: ['session-a'],
        cause: 'timer',
        status: 'validated',
        capturedAt: NOW - 60_000,
        inputDigest: 'digest-a',
        routeKind: 'flash_subagent',
        provider: 'spawn',
        model: 'deepseek-flash',
        attempts: 2,
        retries: 1,
        validatedAt: NOW - 50_000,
        nextReviewAt: NOW + 1_800_000,
        coveredSessionIds: ['session-a'],
        coveredObligations: ['outcome:ob-a-1', 'task:session-a:t1'],
        uncoveredObligations: ['task:session-a:t2'],
        missingObligations: [],
        redFlagIds: ['flag-a'],
        findingIds: ['finding-a'],
        actionIds: ['action-a'],
        remedyOutcomes: [
          {
            bottleneckId: 'bn-a',
            actionId: 'action-a',
            outcome: 'persisted',
            observedAt: NOW - 40_000,
            evidence: 'still blocked /private/owner/evidence-outcome.ts',
          },
        ],
        usage: {
          timer: { runs: 2, inputTokens: 1_000, outputTokens: 200, unknown: false },
          events: { runs: 1, inputTokens: null, outputTokens: null, unknown: true },
          retries: 1,
        },
        summary: 'Validated review summary /private/owner/review-secret.ts',
        error: 'provider token=error-secret',
        capabilityGap: 'gap',
      },
      'rev-b': {
        reviewId: 'rev-b',
        rootSessionId: 'session-b',
        workspaceId: OWN,
        treeSessionIds: ['session-b'],
        triggerSessionIds: ['session-b'],
        cause: 'event',
        status: 'overdue',
        capturedAt: NOW - 20_000,
        inputDigest: 'digest-b',
        attempts: 1,
        retries: 0,
        nextReviewAt: NOW + 900_000,
        coveredSessionIds: ['session-b'],
        coveredObligations: ['outcome:ob-b-1'],
        uncoveredObligations: [],
        missingObligations: [],
        redFlagIds: ['flag-b'],
        findingIds: ['finding-b'],
        actionIds: ['action-b'],
        remedyOutcomes: [],
        usage: {
          timer: { runs: 0, inputTokens: 0, outputTokens: 0, unknown: false },
          events: { runs: 1, inputTokens: 50, outputTokens: 10, unknown: false },
          retries: 0,
        },
        summary: 'Neighbor review B',
      },
      'rev-foreign': {
        reviewId: 'rev-foreign',
        rootSessionId: 'session-foreign',
        workspaceId: FOREIGN,
        treeSessionIds: ['session-foreign'],
        triggerSessionIds: ['session-foreign'],
        cause: 'timer',
        status: 'validated',
        capturedAt: NOW - 10_000,
        inputDigest: 'digest-foreign',
        attempts: 1,
        retries: 0,
        coveredSessionIds: ['session-foreign'],
        coveredObligations: [],
        uncoveredObligations: [],
        missingObligations: [],
        redFlagIds: ['flag-foreign'],
        findingIds: [],
        actionIds: [],
        remedyOutcomes: [],
        usage: {
          timer: { runs: 0, inputTokens: 0, outputTokens: 0, unknown: false },
          events: { runs: 0, inputTokens: 0, outputTokens: 0, unknown: false },
          retries: 0,
        },
        summary: 'foreign-secret review',
      },
    },
    history: {},
    redFlags: {
      'flag-a': {
        id: 'flag-a',
        kind: 'repeated_review_without_fix',
        severity: 'high',
        subject: '/private/owner/subject-secret',
        summary: 'Review repeated without change Bearer summary-secret',
        evidence: [
          'packages/demo/a.ts',
          '/private/owner/evidence-secret.ts',
          String.fromCharCode(67) + ':\\Users\\alice\\private\\win-secret.ts',
        ],
        firstSeenAt: NOW - 120_000,
        lastSeenAt: NOW - 1_000,
        suggestedOwner: 'lead-owner',
        suggestedAction: 'fix the repeated review',
        fingerprint: 'fp-flag-a',
        active: true,
        rootSessionId: 'session-a',
      },
      'flag-b': {
        id: 'flag-b',
        kind: 'stalled_agent',
        severity: 'critical',
        subject: 'Neighbor flag B',
        summary: 'Neighbor flag B summary',
        evidence: [],
        firstSeenAt: NOW - 30_000,
        lastSeenAt: NOW - 2_000,
        fingerprint: 'fp-flag-b',
        active: true,
        rootSessionId: 'session-b',
      },
      'flag-foreign': {
        id: 'flag-foreign',
        kind: 'long_wait',
        severity: 'high',
        subject: 'foreign-secret flag',
        summary: 'foreign-secret summary',
        evidence: [],
        firstSeenAt: NOW - 30_000,
        lastSeenAt: NOW - 2_000,
        fingerprint: 'fp-flag-foreign',
        active: true,
        rootSessionId: 'session-foreign',
      },
    },
    findings: {
      'finding-a': {
        id: 'finding-a',
        severity: 'high',
        title: 'Finding title',
        description: 'Finding description',
        evidence: ['/private/owner/finding-evidence.ts'],
        obligationId: 'ob-a-1',
        bottleneckId: 'bn-a',
        owner: 'lead-owner',
        suggestedAction: 'Steer the agent',
      },
      'finding-b': {
        id: 'finding-b',
        severity: 'medium',
        title: 'Neighbor finding B',
        description: 'Neighbor finding B description',
        evidence: [],
      },
    },
    actions: {
      'action-a': {
        id: 'action-a',
        kind: 'agent_steer',
        delivery: 'agent_steer',
        description: 'Steer the active agent',
        reason: 'review found an actionable issue',
        owner: 'lead-owner',
        status: 'executed',
        obligationId: 'ob-a-1',
        bottleneckId: 'bn-a',
        laneId: 'lane-a',
        expectedEffect: 'agent continues the task',
        verificationCriterion: 'next review shows progress',
        createdAt: NOW - 55_000,
        executedAt: NOW - 54_000,
      },
      'action-b': {
        id: 'action-b',
        kind: 'no_action',
        delivery: 'no_action',
        description: 'Neighbor action B',
        owner: 'lead-owner',
        status: 'no_action',
        createdAt: NOW - 10_000,
      },
    },
    bottlenecks: {},
    ownerDecisions: {},
  }
  return { ...EMPTY_EXECUTION_REGISTRY, sessionReviews: state }
}

describe('session execution review visibility', () => {
  it('projects bounded review state with coverage, red flags, findings, actions, outcomes and usage', () => {
    const registry = deepFreeze(reviewFixture())
    const snapshot = JSON.stringify(registry)
    const projection = projectExecutionStatus(registry, { workspaceId: OWN, now: NOW })
    expect(JSON.stringify(registry)).toBe(snapshot)
    expect(projection.availability).toBe('available')
    const views = projection.sessionReviews
    expect(views).toBeDefined()
    if (views === undefined) throw new Error('session reviews must project')
    expect(views.sessions.items.map((entry) => entry.sessionId)).toEqual(['session-a', 'session-b'])
    expect(views.reviews.items.map((entry) => entry.reviewId)).toEqual(['rev-a', 'rev-b'])
    const session = views.sessions.items[0]
    expect(session).toMatchObject({
      sessionId: 'session-a',
      role: 'root',
      status: 'active',
      reviewState: 'validated',
      activeMs: 1_800_000,
      nextDueActiveMs: 3_600_000,
      remainingActiveMs: 1_800_000,
      nextDueAt: NOW + 1_800_000,
      due: false,
    })
    expect(session?.obligations.items.map((entry) => entry.id)).toEqual(['ob-a-1', 'ob-a-2'])
    expect(session?.coveredObligations).toEqual(['outcome:ob-a-1', 'task:session-a:t1'])
    expect(session?.uncoveredObligations).toEqual(['task:session-a:t2'])
    expect(session?.redFlags.items[0]).toMatchObject({
      id: 'flag-a',
      severity: 'high',
      kind: 'repeated_review_without_fix',
      subject: 'subject-secret',
      active: true,
    })
    expect(session?.findings.items[0]).toMatchObject({
      id: 'finding-a',
      severity: 'high',
      title: 'Finding title',
    })
    expect(session?.actions.items[0]).toMatchObject({
      id: 'action-a',
      kind: 'agent_steer',
      delivery: 'agent_steer',
      status: 'executed',
      description: 'Steer the active agent',
    })
    expect(session?.remedyOutcomes.items[0]).toMatchObject({
      bottleneckId: 'bn-a',
      outcome: 'persisted',
      evidence: 'still blocked evidence-outcome.ts',
    })
    expect(session?.usage).toEqual({
      timer: { runs: 2, inputTokens: 1_000, outputTokens: 200, unknownUsage: false },
      events: { runs: 1, inputTokens: null, outputTokens: null, unknownUsage: true },
      retries: 1,
      unknownUsage: true,
    })
    const review = views.reviews.items[0]
    expect(review).toMatchObject({
      reviewId: 'rev-a',
      rootSessionId: 'session-a',
      cause: 'timer',
      status: 'validated',
      capturedAt: NOW - 60_000,
      validatedAt: NOW - 50_000,
      nextReviewAt: NOW + 1_800_000,
      provider: 'spawn',
      model: 'deepseek-flash',
      attempts: 2,
      retries: 1,
      coveredObligationCount: 2,
      uncoveredObligationCount: 1,
    })
    expect(review?.usage.timer).toEqual({
      runs: 2,
      inputTokens: 1_000,
      outputTokens: 200,
      unknownUsage: false,
    })
    // Session B stays independent and reports its own due/paused state.
    const neighbor = views.sessions.items[1]
    expect(neighbor).toMatchObject({
      sessionId: 'session-b',
      status: 'paused',
      reviewState: 'overdue',
      activeMs: 600_000,
      due: true,
      dueSince: NOW - 5_000,
      nextDueAt: NOW - 5_000,
      pauseReason: 'owner_decision',
    })
    expect(neighbor?.redFlags.items[0]).toMatchObject({ id: 'flag-b', severity: 'critical' })
    expect(views.totals).toMatchObject({
      sessions: 2,
      reviews: 2,
      obligations: 3,
      coveredObligations: 3,
      uncoveredObligations: 1,
      redFlags: 2,
      activeRedFlags: 2,
      findings: 2,
      actions: 2,
      remedyOutcomes: 1,
    })
    const serialized = JSON.stringify(projection)
    for (const forbidden of [
      'token=',
      'Bearer',
      'summary-secret',
      'flag-token',
      'error-secret',
      '/private/',
      'Users\\alice',
      'owner/',
      'foreign-secret',
      'session-foreign',
      'rev-foreign',
    ]) {
      expect(serialized, forbidden).not.toContain(forbidden)
    }
    expect(serialized).toContain('evidence-secret.ts')
    expect(serialized).toContain('win-secret.ts')
    expect(serialized).toContain('finding-evidence.ts')
    expect(projection.executions.items).toEqual([])
  })

  it('bounds every review list and preserves complete totals', () => {
    const flagIds = Array.from(
      { length: EXECUTION_PROJECTION_LIMITS.sessionRedFlags + 20 },
      (_, index) => `flag-${String(index).padStart(3, '0')}`,
    )
    const findingIds = Array.from(
      { length: EXECUTION_PROJECTION_LIMITS.sessionFindings + 20 },
      (_, index) => `finding-${String(index).padStart(3, '0')}`,
    )
    const actionIds = Array.from(
      { length: EXECUTION_PROJECTION_LIMITS.sessionActions + 20 },
      (_, index) => `action-${String(index).padStart(3, '0')}`,
    )
    const outcomeCount = EXECUTION_PROJECTION_LIMITS.sessionRemedyOutcomes + 20
    const obligationCount = EXECUTION_PROJECTION_LIMITS.obligations + 20
    const reviewCount = EXECUTION_PROJECTION_LIMITS.reviews + 20
    const redFlags = Object.fromEntries(
      flagIds.map((id, index) => [
        id,
        {
          id,
          kind: 'stalled_agent' as const,
          severity: 'low' as const,
          subject: `Flag ${id}`,
          summary: 'bounded',
          evidence: [],
          firstSeenAt: NOW - 1_000,
          lastSeenAt: NOW - 1_000,
          fingerprint: `fp-${id}`,
          active: index % 2 === 0,
          rootSessionId: 'session-many',
        },
      ]),
    )
    const findings = Object.fromEntries(
      findingIds.map((id) => [
        id,
        {
          id,
          severity: 'medium' as const,
          title: `Finding ${id}`,
          description: 'bounded',
          evidence: [],
        },
      ]),
    )
    const actions = Object.fromEntries(
      actionIds.map((id) => [
        id,
        {
          id,
          kind: 'no_action' as const,
          delivery: 'no_action' as const,
          description: `Action ${id}`,
          owner: 'lead',
          status: 'no_action' as const,
          createdAt: NOW - 1_000,
        },
      ]),
    )
    const outcomes = Array.from({ length: outcomeCount }, (_, index) => ({
      bottleneckId: `bn-${String(index)}`,
      outcome: 'persisted' as const,
      observedAt: NOW - index,
      evidence: 'still open',
    }))
    const obligations = Array.from({ length: obligationCount }, (_, index) => ({
      id: `ob-${String(index).padStart(3, '0')}`,
      description: `Obligation ${String(index)}`,
      status: 'open' as const,
      source: 'observed' as const,
      observedAt: NOW - 1_000,
      updatedAt: NOW - 1_000,
    }))
    const reviews = Object.fromEntries(
      Array.from({ length: reviewCount }, (_, index) => {
        const id = `rev-${String(index).padStart(3, '0')}`
        return [
          id,
          {
            reviewId: id,
            rootSessionId: 'session-many',
            workspaceId: OWN,
            treeSessionIds: ['session-many'],
            triggerSessionIds: ['session-many'],
            cause: 'timer' as const,
            status: 'validated' as const,
            capturedAt: NOW - reviewCount + index,
            inputDigest: `digest-${String(index)}`,
            attempts: 1,
            retries: 0,
            coveredSessionIds: ['session-many'],
            coveredObligations: ['outcome:ob-1'],
            uncoveredObligations: [],
            missingObligations: [],
            redFlagIds: flagIds,
            findingIds,
            actionIds,
            remedyOutcomes: outcomes,
            usage: {
              timer: { runs: 1, inputTokens: 10, outputTokens: 5, unknown: false },
              events: { runs: 0, inputTokens: 0, outputTokens: 0, unknown: false },
              retries: 0,
            },
          },
        ]
      }),
    )
    const registry: ExecutionRegistryState = {
      ...EMPTY_EXECUTION_REGISTRY,
      sessionReviews: {
        sessions: {
          'session-many': {
            sessionId: 'session-many',
            rootSessionId: 'session-many',
            workspaceId: OWN,
            repositoryId: 'repo-1',
            role: 'root',
            status: 'active',
            activeMs: 100,
            nextDueActiveMs: 1_800_000,
            lastAccountedAt: NOW - 1_000,
            childDelegation: 'allowed',
            delegationSource: 'direct_owner_event',
            obligations,
            redFlagIds: flagIds,
            bottleneckIds: [],
            due: false,
            firstSeenAt: NOW - 5_000,
            updatedAt: NOW - 1_000,
          },
        },
        reviews,
        history: {},
        redFlags,
        findings,
        actions,
        bottlenecks: {},
        ownerDecisions: {},
      },
    }
    const view = projectExecutionStatus(registry, { workspaceId: OWN, now: NOW }).sessionReviews
    if (view === undefined) throw new Error('session reviews must project')
    const session = view.sessions.items[0]
    expect(session?.obligations).toMatchObject({
      total: obligationCount,
      truncated: true,
    })
    expect(session?.obligations.items).toHaveLength(EXECUTION_PROJECTION_LIMITS.obligations)
    expect(session?.redFlags).toMatchObject({
      total: flagIds.length,
      truncated: true,
    })
    expect(session?.redFlags.items).toHaveLength(EXECUTION_PROJECTION_LIMITS.sessionRedFlags)
    expect(session?.findings).toMatchObject({
      total: findingIds.length,
      truncated: true,
    })
    expect(session?.findings.items).toHaveLength(EXECUTION_PROJECTION_LIMITS.sessionFindings)
    expect(session?.actions).toMatchObject({
      total: actionIds.length,
      truncated: true,
    })
    expect(session?.actions.items).toHaveLength(EXECUTION_PROJECTION_LIMITS.sessionActions)
    expect(session?.remedyOutcomes).toMatchObject({
      total: outcomeCount,
      truncated: true,
    })
    expect(session?.remedyOutcomes.items).toHaveLength(
      EXECUTION_PROJECTION_LIMITS.sessionRemedyOutcomes,
    )
    expect(view.reviews).toMatchObject({ total: reviewCount, truncated: true })
    expect(view.reviews.items).toHaveLength(EXECUTION_PROJECTION_LIMITS.reviews)
    const firstReview = view.reviews.items[0]
    expect(firstReview?.redFlags).toMatchObject({ total: flagIds.length, truncated: true })
    expect(firstReview?.findings).toMatchObject({ total: findingIds.length, truncated: true })
    expect(firstReview?.actions).toMatchObject({ total: actionIds.length, truncated: true })
    expect(firstReview?.remedyOutcomes).toMatchObject({ total: outcomeCount, truncated: true })
    expect(view.totals).toMatchObject({
      sessions: 1,
      reviews: reviewCount,
      obligations: obligationCount,
      redFlags: flagIds.length,
      activeRedFlags: flagIds.length / 2,
      findings: findingIds.length,
      actions: actionIds.length,
      remedyOutcomes: outcomeCount * reviewCount,
    })

    const manySessions: ExecutionRegistryState = {
      ...EMPTY_EXECUTION_REGISTRY,
      sessionReviews: {
        sessions: Object.fromEntries(
          Array.from({ length: EXECUTION_PROJECTION_LIMITS.sessionReviews + 8 }, (_, index) => {
            const id = `session-${String(index).padStart(3, '0')}`
            return [
              id,
              {
                sessionId: id,
                rootSessionId: id,
                workspaceId: OWN,
                repositoryId: 'repo-1',
                role: 'root' as const,
                status: 'active' as const,
                activeMs: 0,
                nextDueActiveMs: 1_800_000,
                lastAccountedAt: NOW,
                childDelegation: 'allowed' as const,
                delegationSource: 'direct_owner_event' as const,
                obligations: [],
                redFlagIds: [],
                bottleneckIds: [],
                due: false,
                firstSeenAt: NOW,
                updatedAt: NOW,
              },
            ]
          }),
        ),
        reviews: {},
        history: {},
        redFlags: {},
        findings: {},
        actions: {},
        bottlenecks: {},
        ownerDecisions: {},
      },
    }
    const manyView = projectExecutionStatus(manySessions, {
      workspaceId: OWN,
      now: NOW,
    }).sessionReviews
    expect(manyView?.sessions).toMatchObject({
      total: EXECUTION_PROJECTION_LIMITS.sessionReviews + 8,
      truncated: true,
    })
    expect(manyView?.sessions.items).toHaveLength(EXECUTION_PROJECTION_LIMITS.sessionReviews)
  })

  it('filters session reviews by session scope in the projection', () => {
    const registry = deepFreeze(reviewFixture())
    const projectFor = (sessionId: string) =>
      projectExecutionStatus(registry, { workspaceId: OWN, now: NOW, sessionId }).sessionReviews
    const alpha = projectFor('session-a')
    const beta = projectFor('session-b')
    expect(alpha?.sessions.items.map((entry) => entry.sessionId)).toEqual(['session-a'])
    expect(alpha?.reviews.items.map((entry) => entry.reviewId)).toEqual(['rev-a'])
    expect(alpha?.totals).toMatchObject({
      sessions: 1,
      reviews: 1,
      redFlags: 1,
      findings: 1,
      actions: 1,
    })
    expect(beta?.sessions.items.map((entry) => entry.sessionId)).toEqual(['session-b'])
    expect(beta?.reviews.items.map((entry) => entry.reviewId)).toEqual(['rev-b'])
    expect(beta?.totals).toMatchObject({
      sessions: 1,
      reviews: 1,
      redFlags: 1,
      findings: 1,
      actions: 1,
    })
    expect(JSON.stringify(beta)).not.toContain('session-a')
    expect(JSON.stringify(alpha)).not.toContain('session-b')
  })

  it('adds ordinary-session review rows to sessionRuns isolated from neighbors without mutation', async () => {
    const registry = deepFreeze(reviewFixture())
    const snapshot = JSON.stringify(registry)
    const projection = deepFreeze(projectExecutionStatus(registry, { workspaceId: OWN, now: NOW }))
    const projectionSnapshot = JSON.stringify(projection)
    const workspace = await mkdtemp(join(tmpdir(), 'workflows-review-runs-'))
    TEMP_DIRECTORIES.push(workspace)
    const alpha = await sessionRuns(workspace, 'session-a', undefined, projection)
    const alphaRows = alpha.filter((entry) => entry.source === 'execution')
    expect(alphaRows.map((entry) => entry.id)).toEqual(['execution:session-review:rev-a'])
    const row = alphaRows[0]
    expect(row).toMatchObject({
      id: 'execution:session-review:rev-a',
      source: 'execution',
      session: 'session-a',
      attribution: 'local',
      title: 'Session execution review rev-a',
      startedAt: NOW - 60_000,
      status: 'done',
      lifecycle: 'completed',
      endedAt: NOW - 50_000,
    })
    const stepIds = row?.steps.map((step) => step.id) ?? []
    expect(stepIds).toContain('session-review:state')
    expect(stepIds).toContain('session-review:active')
    expect(stepIds).toContain('session-review:coverage')
    expect(stepIds).toContain('session-review:red-flag:flag-a')
    expect(stepIds).toContain('session-review:finding:finding-a')
    expect(stepIds).toContain('session-review:action:action-a')
    expect(stepIds).toContain('session-review:usage')
    const activeStep = row?.steps.find((step) => step.id === 'session-review:active')
    expect(activeStep?.evidence).toContain('30m 0s active')
    expect(activeStep?.evidence).toContain(new Date(NOW + 1_800_000).toISOString())
    const serializedRow = JSON.stringify(row)
    expect(serializedRow).not.toContain('/private/')
    expect(serializedRow).not.toContain('summary-secret')
    expect(serializedRow).not.toContain('Neighbor')
    expect(serializedRow).toContain('Covered obligations')
    expect(serializedRow).toContain('persisted')
    expect(serializedRow).toContain('retries 1')
    const beta = await sessionRuns(workspace, 'session-b', undefined, projection)
    const betaRows = beta.filter((entry) => entry.source === 'execution')
    expect(betaRows.map((entry) => entry.id)).toEqual(['execution:session-review:rev-b'])
    expect(betaRows[0]?.status).toBe('running')
    expect(betaRows[0]?.lifecycle).toBe('blocked')
    expect(await sessionRuns(workspace, 'session-foreign', undefined, projection)).toEqual([])
    expect(JSON.stringify(registry)).toBe(snapshot)
    expect(JSON.stringify(projection)).toBe(projectionSnapshot)
  })

  it('scopes health and runs API responses to the requesting session in one workspace', async () => {
    const registry = deepFreeze(reviewFixture())
    const snapshot = JSON.stringify(registry)
    const workspace = await mkdtemp(join(tmpdir(), 'workflows-review-api-'))
    TEMP_DIRECTORIES.push(workspace)
    const fullProjection = deepFreeze(
      projectExecutionStatus(registry, { workspaceId: OWN, now: NOW }),
    )
    const calls: Array<{ readonly workspace: string; readonly sessionId: string | undefined }> = []
    const services: WorkflowApiServices = {
      agents: {
        get: (id) => (id === 'session-a' || id === 'session-b' ? { session: { id } } : undefined),
      },
      workingDirectory: { get: () => workspace },
      journal: {
        read: async () => ({ records: [], next: undefined }),
      } as never,
      healthFor: () =>
        ({
          snapshot: () => ({ listenerCount: 1, journalWritable: true, triggerCount: 0 }),
          stateFor: () => 'healthy',
        }) as never,
      triggers: [],
      executionStatusFor: (requestedWorkspace, sessionId) => {
        calls.push({ workspace: requestedWorkspace, sessionId })
        return fullProjection
      },
    }
    const routes = createWorkflowRoutes(services)
    const healthRoute = routes.find((entry) => entry.path === HEALTH_ROUTE)
    const runsRoute = routes.find((entry) => entry.path === RUNS_ROUTE)
    const healthFor = async (session: string) => {
      const response = await healthRoute?.fetch(
        new Request(`http://localhost${HEALTH_ROUTE}?session=${session}`),
      )
      expect(response?.status).toBe(200)
      return (await response?.json()) as { execution?: ExecutionProjection }
    }
    const projectionSnapshot = JSON.stringify(fullProjection)
    const alphaBody = await healthFor('session-a')
    const alphaReviews = alphaBody.execution?.sessionReviews
    expect(alphaReviews?.sessions.items.map((entry) => entry.sessionId)).toEqual(['session-a'])
    expect(alphaReviews?.reviews.items.map((entry) => entry.reviewId)).toEqual(['rev-a'])
    const alphaJson = JSON.stringify(alphaBody)
    expect(alphaJson).not.toContain('session-b')
    expect(alphaJson).not.toContain('rev-b')
    expect(alphaJson).not.toContain('Neighbor')
    expect(alphaJson).not.toContain('/private/')
    const betaBody = await healthFor('session-b')
    const betaReviews = betaBody.execution?.sessionReviews
    expect(betaReviews?.sessions.items.map((entry) => entry.sessionId)).toEqual(['session-b'])
    expect(betaReviews?.reviews.items.map((entry) => entry.reviewId)).toEqual(['rev-b'])
    const betaJson = JSON.stringify(betaBody)
    expect(betaJson).not.toContain('session-a')
    expect(betaJson).not.toContain('rev-a')
    expect(calls.map((call) => call.sessionId)).toEqual(['session-a', 'session-b'])
    expect(calls.every((call) => call.workspace === workspace)).toBe(true)
    const runsFor = async (session: string) => {
      const response = await runsRoute?.fetch(
        new Request(`http://localhost${RUNS_ROUTE}?session=${session}`),
      )
      expect(response?.status).toBe(200)
      return (await response?.json()) as {
        runs?: Array<{ readonly id: string; readonly source: string }>
      }
    }
    const alphaRuns = await runsFor('session-a')
    expect(
      alphaRuns.runs?.filter((entry) => entry.source === 'execution').map((entry) => entry.id),
    ).toEqual(['execution:session-review:rev-a'])
    const betaRuns = await runsFor('session-b')
    expect(
      betaRuns.runs?.filter((entry) => entry.source === 'execution').map((entry) => entry.id),
    ).toEqual(['execution:session-review:rev-b'])
    expect(JSON.stringify(registry)).toBe(snapshot)
    expect(JSON.stringify(fullProjection)).toBe(projectionSnapshot)
  })

  it('renders review state, active time, next due time and red flags accessibly without actions', () => {
    const locale = loadClientModules(['locale.ts']).EN as Record<string, string>
    const ui = loadClientModules(['execution.tsx'])
    const translate = (key: string): string => locale[key] ?? key
    const projection = deepFreeze(
      projectExecutionStatus(deepFreeze(reviewFixture()), {
        workspaceId: OWN,
        now: NOW,
        sessionId: 'session-a',
      }),
    )
    const before = JSON.stringify(projection)
    const tree = call(ui, 'ExecutionPanel', {
      execution: projection,
      t: translate,
      now: NOW,
    })
    expect(JSON.stringify(projection)).toBe(before)
    const rendered = elements(tree)
    const content = elementText(tree)
    expect(content).toContain('Session execution reviews')
    expect(content).toContain('session-a')
    expect(content).toContain('validated')
    expect(content).toContain('30m 0s')
    expect(content).toContain(new Date(NOW + 1_800_000).toLocaleTimeString())
    expect(content).toContain('Red flags')
    expect(content).toContain('high')
    expect(content).toContain('subject-secret')
    expect(content).toContain('repeated_review_without_fix')
    expect(content).toContain('outcome:ob-a-1')
    expect(content).toContain('task:session-a:t2')
    expect(content).toContain('Finding title')
    expect(content).toContain('Steer the active agent')
    expect(content).toContain('persisted')
    expect(content).toContain('1000')
    expect(content).toContain('unknown usage')
    expect(content).not.toContain('summary-secret')
    expect(content).not.toContain('error-secret')
    expect(content).not.toContain('/private/')
    expect(content).not.toContain('Neighbor flag B')
    expect(content).not.toContain('Neighbor review B')
    const reviewSection = rendered.find(
      (element) =>
        element.type === 'section' && element.props['data-section'] === 'session-reviews',
    )
    expect(reviewSection).toBeDefined()
    const labelId = reviewSection?.props['aria-labelledby']
    expect(typeof labelId).toBe('string')
    const heading = rendered.find(
      (element) => element.type === 'h4' && element.props.id === labelId,
    )
    expect(heading).toBeDefined()
    const tables = rendered.filter((element) => element.type === 'table')
    expect(tables.length).toBeGreaterThan(0)
    for (const table of tables) {
      expect(typeof table.props['aria-label']).toBe('string')
      expect(String(table.props['aria-label']).length).toBeGreaterThan(0)
    }
    const headers = rendered.filter((element) => element.type === 'th')
    expect(headers.length).toBeGreaterThan(0)
    expect(headers.every((element) => element.props.scope === 'col')).toBe(true)
    expect(rendered.filter((element) => element.type === 'button')).toHaveLength(0)
  })

  it('binds validated finding and action ids to each review so neighbors cannot leak through health and runs', async () => {
    const interval = 1_800_000
    const base = NOW - 3_600_000
    let state = emptySessionReviewState()
    for (const [sessionId, label] of [
      ['session-a', 'A'],
      ['session-b', 'B'],
    ] as const) {
      state = observeSessionReview(
        state,
        {
          workspaceId: OWN,
          sessionId,
          ownerRequest: `Request ${label}`,
          obligations: [{ id: `ob-${label}`, description: `Work ${label}` }],
        },
        base,
        interval,
      ).state
    }
    const at = base + interval
    state = advanceSessionReviewClocks(state, at, interval)
    const applyFor = (sessionId: 'session-a' | 'session-b', label: 'A' | 'B') => {
      const captured = captureSessionReview(state, sessionId, at)
      if (!captured.ok) throw new Error(captured.reason)
      const validated = validateSessionReviewResult(
        captured.capture,
        {
          reviewId: captured.capture.reviewId,
          inputDigest: captured.capture.inputDigest,
          summary: `Review ${label}`,
          coveredSessionIds: captured.capture.treeSessionIds,
          obligations: captured.capture.obligations.map((obligation) => ({
            id: obligation.id,
            status: 'covered',
            evidence: ['verified evidence'],
          })),
          findings: [
            {
              id: 'f1',
              severity: 'high',
              title: `Finding ${label}`,
              description: `Finding ${label} detail`,
              evidence: [],
            },
          ],
          actions: [
            {
              id: 'a1',
              kind: 'agent_steer',
              description: `Steer ${label}`,
              owner: 'lead',
            },
          ],
          bottlenecks: [],
        },
        at,
      )
      if (!validated.ok) throw new Error(validated.reason)
      const record = {
        reviewId: captured.capture.reviewId,
        rootSessionId: sessionId,
        workspaceId: OWN,
        treeSessionIds: captured.capture.treeSessionIds,
        triggerSessionIds: captured.capture.triggerSessionIds,
        cause: 'timer' as const,
        status: 'validated' as const,
        capturedAt: captured.capture.capturedAt,
        inputDigest: captured.capture.inputDigest,
        attempts: 1,
        retries: 0,
        validatedAt: at,
        nextReviewAt: at + interval,
        coveredSessionIds: validated.value.result.coveredSessionIds,
        coveredObligations: validated.value.coveredObligations,
        uncoveredObligations: validated.value.uncoveredObligations,
        missingObligations: validated.value.missingObligations,
        redFlagIds: captured.capture.redFlags.map((flag) => flag.id),
        findingIds: validated.value.findings.map((finding) => finding.id),
        actionIds: validated.value.actions.map((action) => action.id),
        remedyOutcomes: [],
        usage: {
          timer: { runs: 1, inputTokens: 10, outputTokens: 5, unknown: false },
          events: { runs: 0, inputTokens: 0, outputTokens: 0, unknown: false },
          retries: 0,
        },
        inputPreview: captured.capture.storedPreview,
      }
      state = applyValidatedSessionReview(state, captured.capture, validated.value, record, at)
      return { record, validated }
    }
    const alpha = applyFor('session-a', 'A')
    const beta = applyFor('session-b', 'B')
    expect(alpha.validated.value.findings[0]?.id).not.toBe(beta.validated.value.findings[0]?.id)
    expect(alpha.validated.value.actions[0]?.id).not.toBe(beta.validated.value.actions[0]?.id)
    expect(Object.keys(state.findings)).toHaveLength(2)
    expect(Object.keys(state.actions)).toHaveLength(2)
    expect(alpha.record.findingIds).not.toEqual(beta.record.findingIds)
    expect(alpha.record.actionIds).not.toEqual(beta.record.actionIds)
    const registry: ExecutionRegistryState = { ...EMPTY_EXECUTION_REGISTRY, sessionReviews: state }
    const projection = projectExecutionStatus(registry, { workspaceId: OWN, now: at })
    const workspace = await mkdtemp(join(tmpdir(), 'workflows-review-isolation-'))
    TEMP_DIRECTORIES.push(workspace)
    const services: WorkflowApiServices = {
      agents: {
        get: (id) => (id === 'session-a' || id === 'session-b' ? { session: { id } } : undefined),
      },
      workingDirectory: { get: () => workspace },
      journal: { read: async () => ({ records: [], next: undefined }) } as never,
      healthFor: () =>
        ({
          snapshot: () => ({ listenerCount: 1, journalWritable: true, triggerCount: 0 }),
          stateFor: () => 'healthy',
        }) as never,
      triggers: [],
      executionStatusFor: () => projection,
    }
    const routes = createWorkflowRoutes(services)
    const healthRoute = routes.find((entry) => entry.path === HEALTH_ROUTE)
    const runsRoute = routes.find((entry) => entry.path === RUNS_ROUTE)
    const healthFor = async (session: string) => {
      const response = await healthRoute?.fetch(
        new Request(`http://localhost${HEALTH_ROUTE}?session=${session}`),
      )
      expect(response?.status).toBe(200)
      return JSON.stringify(await response?.json())
    }
    const runsFor = async (session: string) => {
      const response = await runsRoute?.fetch(
        new Request(`http://localhost${RUNS_ROUTE}?session=${session}`),
      )
      expect(response?.status).toBe(200)
      return JSON.stringify(await response?.json())
    }
    for (const [session, own, neighbor] of [
      ['session-a', 'A', 'B'],
      ['session-b', 'B', 'A'],
    ] as const) {
      const health = await healthFor(session)
      expect(health).toContain(`Finding ${own}`)
      expect(health).toContain(`Steer ${own}`)
      expect(health).not.toContain(`Finding ${neighbor}`)
      expect(health).not.toContain(`Steer ${neighbor}`)
      const runs = await runsFor(session)
      expect(runs).toContain(`Finding ${own}`)
      expect(runs).toContain(`Steer ${own}`)
      expect(runs).not.toContain(`Finding ${neighbor}`)
      expect(runs).not.toContain(`Steer ${neighbor}`)
    }
  })

  it('redacts composite environment secrets and quoted Windows paths with spaces from observations and projections', async () => {
    const interval = 1_800_000
    const secretValue = 'FAKE_EXAMPLE_42'
    const privatePath = `${String.fromCharCode(67)}:\\Users\\Alice Smith\\Private\\client-a\\notes.txt`
    const state = observeSessionReview(
      emptySessionReviewState(),
      {
        workspaceId: OWN,
        sessionId: 'session-secret',
        ownerRequest: `Use GITHUB_TOKEN=${secretValue} on "${privatePath}"`,
        obligations: [
          {
            id: 'ob-secret',
            description: `Run GITHUB_TOKEN=${secretValue} before syncing`,
          },
          {
            id: 'ob-path',
            description: `Open "${privatePath}"`,
          },
        ],
      },
      NOW,
      interval,
    ).state
    const registry: ExecutionRegistryState = { ...EMPTY_EXECUTION_REGISTRY, sessionReviews: state }
    const projection = projectExecutionStatus(registry, { workspaceId: OWN, now: NOW })
    const workspace = await mkdtemp(join(tmpdir(), 'workflows-review-redact-'))
    TEMP_DIRECTORIES.push(workspace)
    const services: WorkflowApiServices = {
      agents: { get: (id) => ({ session: { id } }) },
      workingDirectory: { get: () => workspace },
      journal: { read: async () => ({ records: [], next: undefined }) } as never,
      healthFor: () =>
        ({
          snapshot: () => ({ listenerCount: 1, journalWritable: true, triggerCount: 0 }),
          stateFor: () => 'healthy',
        }) as never,
      triggers: [],
      executionStatusFor: () => projection,
    }
    const routes = createWorkflowRoutes(services)
    const healthRoute = routes.find((entry) => entry.path === HEALTH_ROUTE)
    const response = await healthRoute?.fetch(
      new Request(`http://localhost${HEALTH_ROUTE}?session=session-secret`),
    )
    expect(response?.status).toBe(200)
    const body = (await response?.json()) as { execution?: ExecutionProjection }
    const obligations = body.execution?.sessionReviews?.sessions.items[0]?.obligations.items ?? []
    const secretDescription =
      obligations.find((obligation) => obligation.id === 'ob-secret')?.description ?? ''
    const pathDescription =
      obligations.find((obligation) => obligation.id === 'ob-path')?.description ?? ''
    expect(secretDescription).not.toContain(secretValue)
    expect(secretDescription).toMatch(/\[REDACTED/u)
    expect(pathDescription).not.toContain('Alice Smith')
    expect(pathDescription).not.toContain('Private\\client-a')
    expect(pathDescription).toMatch(/\[private-path\]|notes\.txt/u)
    const serialized = JSON.stringify(body)
    expect(serialized).not.toContain(secretValue)
    expect(serialized).not.toContain('Alice Smith')
  })

  it('recomputes next review after pause and resume and hides explicit null after stop and completion in projections and history', async () => {
    const interval = 1_800_000
    const start = 1_000_000
    let state = observeSessionReview(
      emptySessionReviewState(),
      { workspaceId: OWN, sessionId: 'root-timer' },
      start,
      interval,
    ).state
    const dueAt = start + interval
    state = advanceSessionReviewClocks(state, dueAt, interval)
    const captured = captureSessionReview(state, 'root-timer', dueAt)
    if (!captured.ok) throw new Error(captured.reason)
    const validated = validateSessionReviewResult(
      captured.capture,
      {
        reviewId: captured.capture.reviewId,
        inputDigest: captured.capture.inputDigest,
        summary: 'Reviewed timer',
        coveredSessionIds: ['root-timer'],
        obligations: [],
        findings: [],
        actions: [],
        bottlenecks: [],
      },
      dueAt,
    )
    if (!validated.ok) throw new Error(validated.reason)
    const record = {
      reviewId: captured.capture.reviewId,
      rootSessionId: 'root-timer',
      workspaceId: OWN,
      treeSessionIds: ['root-timer'],
      triggerSessionIds: ['root-timer'],
      cause: 'timer' as const,
      status: 'validated' as const,
      capturedAt: dueAt,
      inputDigest: captured.capture.inputDigest,
      attempts: 1,
      retries: 0,
      validatedAt: dueAt,
      nextReviewAt: dueAt + interval,
      coveredSessionIds: ['root-timer'],
      coveredObligations: [],
      uncoveredObligations: [],
      missingObligations: [],
      redFlagIds: [],
      findingIds: [],
      actionIds: [],
      remedyOutcomes: [],
      usage: {
        timer: { runs: 1, inputTokens: 10, outputTokens: 5, unknown: false },
        events: { runs: 0, inputTokens: 0, outputTokens: 0, unknown: false },
        retries: 0,
      },
    }
    state = applyValidatedSessionReview(state, captured.capture, validated.value, record, dueAt)
    const paused = recordSessionReviewActivity(
      state,
      { workspaceId: OWN, sessionId: 'root-timer', waitingForOwner: true },
      dueAt,
      interval,
    ).state
    const resumeAt = dueAt + 3_600_000
    const resumed = recordSessionReviewActivity(
      paused,
      { workspaceId: OWN, sessionId: 'root-timer', waitingForOwner: false },
      resumeAt,
      interval,
    ).state
    const projection = projectExecutionStatus(
      { ...EMPTY_EXECUTION_REGISTRY, sessionReviews: resumed },
      { workspaceId: OWN, now: resumeAt },
    )
    const view = projection.sessionReviews?.sessions.items.find(
      (session) => session.sessionId === 'root-timer',
    )
    const expectedDue = resumeAt + interval
    expect(view).toMatchObject({
      status: 'active',
      due: false,
      activeMs: interval,
      remainingActiveMs: interval,
      nextReviewAt: expectedDue,
      nextDueAt: expectedDue,
    })
    const workspace = await mkdtemp(join(tmpdir(), 'workflows-review-timer-'))
    TEMP_DIRECTORIES.push(workspace)
    const rows = await sessionRuns(workspace, 'root-timer', undefined, projection)
    const activeStep = rows
      .find((row) => row.source === 'execution')
      ?.steps.find((step) => step.id === 'session-review:active')
    expect(activeStep?.evidence).toContain(new Date(expectedDue).toISOString())
    expect(activeStep?.evidence).not.toContain(new Date(dueAt + interval).toISOString())
    for (const status of ['stopped', 'completed'] as const) {
      const closed = closeSessionReview(resumed, 'root-timer', status, resumeAt + 1_000)
      const closedProjection = projectExecutionStatus(
        { ...EMPTY_EXECUTION_REGISTRY, sessionReviews: closed },
        { workspaceId: OWN, now: resumeAt + 2_000 },
      )
      const closedView = closedProjection.sessionReviews?.sessions.items.find(
        (session) => session.sessionId === 'root-timer',
      )
      expect(closedView).toMatchObject({ status, nextReviewAt: null, nextDueAt: null })
      const closedRows = await sessionRuns(workspace, 'root-timer', undefined, closedProjection)
      const closedStep = closedRows
        .find((row) => row.source === 'execution')
        ?.steps.find((step) => step.id === 'session-review:active')
      expect(closedStep?.evidence).toContain('next due unknown')
      expect(closedStep?.evidence).not.toContain(new Date(expectedDue).toISOString())
    }

    let dueState = observeSessionReview(
      emptySessionReviewState(),
      { workspaceId: OWN, sessionId: 'root-due' },
      start,
      interval,
    ).state
    dueState = advanceSessionReviewClocks(dueState, dueAt, interval)
    const duePaused = recordSessionReviewActivity(
      dueState,
      { workspaceId: OWN, sessionId: 'root-due', waitingForOwner: true },
      dueAt,
      interval,
    ).state
    const dueResumed = recordSessionReviewActivity(
      duePaused,
      { workspaceId: OWN, sessionId: 'root-due', waitingForOwner: false },
      resumeAt,
      interval,
    ).state
    const dueView = projectExecutionStatus(
      { ...EMPTY_EXECUTION_REGISTRY, sessionReviews: dueResumed },
      { workspaceId: OWN, now: resumeAt },
    ).sessionReviews?.sessions.items.find((session) => session.sessionId === 'root-due')
    expect(dueView?.due).toBe(true)
    expect(dueView?.nextDueAt).toBe(dueAt)
  })
})
