import { describe, expect, it } from 'vitest'
import type {
  AssessmentResult,
  AssessmentTrigger,
  AssignmentAttempt,
  AuthorizationRecord,
  ExecutableUnit,
  ExecutionChild,
  ExecutionLane,
  ExecutionRegistryState,
  ExecutionSummary,
  LaneMode,
  LaneState,
} from '../../src/host/execution/contracts.ts'
import {
  type DependencyFact,
  type DependencyWorld,
  evaluateReadiness,
  type LanePrerequisite,
  pathsOverlap,
} from '../../src/host/execution/dependencies.ts'
import type {
  AssignmentSubmission,
  AssignmentSubmissionAck,
} from '../../src/host/execution/dispatch.ts'
import {
  type AssessmentContext,
  type AssessmentSchedule,
  acceptedObligations,
  captureAssessmentInputs,
  completeAssessment,
  createAssessmentSchedule,
  createExecutionChild,
  disarmAssessmentSchedule,
  type ObligationRecord,
  outcomeObligationId,
  type PartitionParent,
  recordAssessmentTrigger,
  recordEmptyRemainderAssessment,
  reviewObligationId,
  taskObligationId,
  type VerifiedRelinquishment,
  validateAssessmentResult,
} from '../../src/host/execution/planning.ts'
import {
  ExecutionScheduler,
  ManualSchedulerClock,
  type SchedulerPassResult,
} from '../../src/host/execution/scheduler.ts'

const sec = (seconds: number): number => Math.round(seconds * 1_000)

const EXECUTION_ID = 'exec-demo'
const WORKFLOW_SCOPE_REVISION = 1
const SECTION_KEY = 'add-feature#6'
const SECTION_HEADING = '6. Integrate continuous runtime'
const SECTION_HEADING_FP = 'section-6-heading-fp'
const WRITER_CAPACITY = 6
const RUNTIME_LIMIT = 8
const ACTIVATION_DELAY_MS = sec(2)
const END_AT = sec(2_200)
const rootForLane = (laneId: string): string => `wt-demo/${laneId}`

const BASE_COMMIT = 'commit-base'
const CONTRACT_COMMIT = 'commit-contract'
const EVIDENCE_COMMIT = 'commit-evidence'
const COMMIT_PARENTS: Readonly<Record<string, readonly string[]>> = {
  [BASE_COMMIT]: [],
  [CONTRACT_COMMIT]: [BASE_COMMIT],
  [EVIDENCE_COMMIT]: [CONTRACT_COMMIT],
}

const AUTHORIZATION: AuthorizationRecord = {
  authorizationId: 'auth-demo',
  sourceKind: 'direct_owner_event',
  sourceEventId: 'owner-event-1',
  rootSessionId: 'root-session-1',
  originTurn: 7,
  repositoryId: 'repo-demo',
  workspaceId: 'workspace-demo',
  scopeRevision: WORKFLOW_SCOPE_REVISION,
  scopeKind: 'changes',
  outcomeDigest: 'outcome-digest-demo',
  outcomes: [
    { id: 'add-feature', description: 'Deliver the continuous runtime change' },
    { id: 'add-docs', description: 'Document continuous execution' },
  ],
  units: ['add-feature', 'add-docs'],
  allowedPaths: {
    'add-feature': ['packages/feature/'],
    'add-docs': ['docs/'],
  },
  completion: 'implement',
  parallel: true,
  generation: 1,
}

const UNITS: readonly ExecutableUnit[] = [
  {
    id: 'add-feature',
    change: 'add-feature',
    tasks: ['t1', 't2', 't3', 't4', 't5', 't6', 't7', 't8', 't9'],
    paths: ['packages/feature/'],
  },
  {
    id: 'add-docs',
    change: 'add-docs',
    tasks: ['d1'],
    paths: ['docs/'],
  },
]

const REVIEW_OBLIGATION: ObligationRecord = {
  id: reviewObligationId(SECTION_KEY),
  kind: 'derived',
  description: `Review unit ${SECTION_KEY}`,
}

const SECTION_TASKS = ['t6', 't7', 't8', 't9'] as const

const CONTRACT_PREREQUISITE: LanePrerequisite = {
  kind: 'contract_committed',
  targetId: 'feature-api',
  requiredRevision: CONTRACT_COMMIT,
}

const WORKER_DURATION_MS: Readonly<Record<string, number>> = {
  'add-feature#1': sec(1_398),
  'add-feature#2': sec(248),
  'add-feature#3': sec(298),
  'add-feature#4': sec(1_498),
  'add-feature#5': sec(1_598),
  'add-docs#1': sec(1_698),
  'add-feature#6': sec(400),
  'add-feature-6-a': sec(1_198),
  'add-feature-6-b': sec(2_000),
  'add-feature-6-b1': sec(593),
  'add-feature-6-b2': sec(498),
}

type Mutation =
  | 'assess_only_at_intake'
  | 'skip_when_saturated'
  | 'skip_unchanged_plan_digest'
  | 'reuse_initial_explanation'
  | 'split_but_idle'
  | 'remove_original_outcome'
  | 'count_submitted_as_confirmed'
  | 'suppress_lifecycle_triggers'

interface HarnessLane {
  readonly id: string
  readonly unitId: string
  readonly kind: 'plan' | 'child'
  readonly parentPlanKey: string
  readonly reviewUnit: string
  readonly tasks: readonly string[]
  readonly paths: readonly string[]
  readonly mode: LaneMode
  state: LaneState
  readonly prerequisites: readonly LanePrerequisite[]
  readonly child?: ExecutionChild
  readonly fromSplit: boolean
  retired: boolean
  completedAt?: number
  capacityWaitAt?: number
}

interface ValidatedAssessmentRecord {
  readonly at: number
  readonly assessmentId: string
  readonly triggerIds: readonly string[]
  readonly raw: AssessmentResult
  readonly acceptedPartitions: readonly ExecutionChild[]
  readonly rejectedPartitions: readonly string[]
  readonly coverageGaps: readonly string[]
  readonly complete: boolean
}

interface HandoffRecord {
  readonly laneId: string
  readonly at: number
  readonly releasedTaskIds: readonly string[]
  readonly releasedPaths: readonly string[]
}

interface OracleOpportunity {
  readonly id: string
  readonly evidenceAt: number
  readonly firstApplicableAt: number
  readonly milestoneKind: 'dependency_change' | 'progress_expiry'
  readonly children: Readonly<Record<string, readonly string[]>>
}

interface Violation {
  readonly code: string
  readonly message: string
  readonly details?: Readonly<Record<string, unknown>>
}

/**
 * Independent hidden-opportunity oracle. It is never passed to the scheduler
 * or the simulated assessment worker; checks compare observations to this table.
 */
const ORACLE: {
  readonly inventory: readonly string[]
  readonly initialFanOut: readonly string[]
  readonly opportunities: readonly OracleOpportunity[]
  readonly reviewUnit: string
  readonly sectionTasks: readonly string[]
  readonly firstCompatibleAt: Readonly<Record<string, number>>
} = {
  inventory: [
    outcomeObligationId('add-feature'),
    outcomeObligationId('add-docs'),
    taskObligationId('add-feature', 't1'),
    taskObligationId('add-feature', 't2'),
    taskObligationId('add-feature', 't3'),
    taskObligationId('add-feature', 't4'),
    taskObligationId('add-feature', 't5'),
    taskObligationId('add-feature', 't6'),
    taskObligationId('add-feature', 't7'),
    taskObligationId('add-feature', 't8'),
    taskObligationId('add-feature', 't9'),
    taskObligationId('add-docs', 'd1'),
    reviewObligationId(SECTION_KEY),
  ],
  initialFanOut: [
    'add-feature#1',
    'add-feature#2',
    'add-feature#3',
    'add-feature#4',
    'add-feature#5',
    'add-docs#1',
  ],
  opportunities: [
    {
      id: 'contract-split',
      evidenceAt: sec(100),
      firstApplicableAt: sec(100),
      milestoneKind: 'dependency_change',
      children: {
        'add-feature-6-a': ['t6'],
        'add-feature-6-b': ['t7', 't8', 't9'],
      },
    },
    {
      id: 'unchanged-plan-split',
      evidenceAt: sec(320),
      firstApplicableAt: sec(1_200),
      milestoneKind: 'progress_expiry',
      children: {
        'add-feature-6-b1': ['t7'],
        'add-feature-6-b2': ['t8', 't9'],
      },
    },
  ],
  reviewUnit: SECTION_KEY,
  sectionTasks: SECTION_TASKS,
  firstCompatibleAt: {
    'add-feature#1': 0,
    'add-feature#2': 0,
    'add-feature#3': 0,
    'add-feature#4': 0,
    'add-feature#5': 0,
    'add-docs#1': 0,
    // Independently derived from the oracle schedule: first compatible slot
    // frees when the preceding writer completes, or after the 5s handoff.
    'add-feature-6-a': ACTIVATION_DELAY_MS + (WORKER_DURATION_MS['add-feature#2'] ?? 0),
    'add-feature-6-b': ACTIVATION_DELAY_MS + (WORKER_DURATION_MS['add-feature#3'] ?? 0),
    'add-feature-6-b1': sec(1_200) + sec(5),
    'add-feature-6-b2': ACTIVATION_DELAY_MS + (WORKER_DURATION_MS['add-feature#1'] ?? 0),
  },
}

function laneFingerprint(lane: Pick<HarnessLane, 'id' | 'tasks' | 'paths' | 'mode'>): string {
  return `${lane.id}:${lane.tasks.join(',')}:${lane.paths.join(',')}:${lane.mode}`
}

class ContinuousHarness {
  readonly clock = new ManualSchedulerClock(0)
  private scheduler: ExecutionScheduler
  private schedule: AssessmentSchedule
  private readonly lanes = new Map<string, HarnessLane>()
  private readonly pendingConfirmations = new Map<
    string,
    {
      readonly at: number
      readonly laneId: string
      readonly assignmentId: string
      readonly childId: string
      readonly runId: string
      readonly root: string
    }
  >()
  private readonly pendingCompletions = new Map<string, number>()
  private readonly scripted: { at: number; order: number; run: () => void }[] = []
  private scriptOrder = 0
  readonly triggers: AssessmentTrigger[] = []
  readonly assessments: ValidatedAssessmentRecord[] = []
  readonly validationErrors: { at: number; code: string; message: string }[] = []
  readonly emptyRemainderAssessments: AssessmentResult[] = []
  readonly admissionBatches: { at: number; laneIds: string[] }[] = []
  readonly creditedStarts: {
    laneId: string
    assignmentId: string
    at: number
    state: AssignmentAttempt['attemptState']
  }[] = []
  readonly unconfirmedCredits: { laneId: string; state: string; at: number }[] = []
  readonly capacityWaits: { laneId: string; at: number }[] = []
  readonly handoffs: HandoffRecord[] = []
  readonly relinquishments: VerifiedRelinquishment[] = []
  readonly reviewUnitsRequested: string[] = []
  readonly reviewUnitsPassed: string[] = []
  readonly ownerSchedulingReminders: string[] = []
  readonly checkpointsUsed: string[] = []
  private readonly settled = new Set<string>()
  private readonly deliveredTasks = new Set<string>()
  private reviewPassed = false
  private completionRecorded = false
  private readonly facts: DependencyFact[] = []
  private repoRevision = BASE_COMMIT
  private contractCommitted = false
  private wave2ModuleBoundaries = false
  private plannerCalls = 0
  private lastAssessedPlanDigest: string | undefined
  private initialExplanation:
    | {
        readonly proposedPartitions: readonly ExecutionChild[]
        readonly retainedConstraints: AssessmentResult['retainedConstraints']
      }
    | undefined
  private pendingHandoff:
    | {
        readonly raw: AssessmentResult
        readonly triggerIds: readonly AssessmentTrigger[]
        readonly inputDigest: string
        readonly assessmentId: string
      }
    | undefined
  private readonly planDigest = 'plan-digest-unchanged-fixture-v1'
  private legacyNextDeadline: number | null = null
  private legacyExpiryOrdinal = 0

  constructor(private readonly mutation?: Mutation) {
    this.schedule = createAssessmentSchedule({
      executionId: EXECUTION_ID,
      scopeRevision: WORKFLOW_SCOPE_REVISION,
      intervalSeconds: 900,
    })
    this.seedInitialPlan()
    this.addScripted(sec(100), () => this.commitContract())
    this.addScripted(sec(320), () => this.commitWave2Evidence())
    const lanes = [...this.lanes.values()].map((lane) => this.executionLaneFor(lane))
    const execution: ExecutionSummary = {
      executionId: EXECUTION_ID,
      authorizationId: AUTHORIZATION.authorizationId,
      rootSessionId: AUTHORIZATION.rootSessionId,
      workspaceId: AUTHORIZATION.workspaceId,
      repositoryId: AUTHORIZATION.repositoryId,
      scopeRevision: WORKFLOW_SCOPE_REVISION,
      state: 'running',
      completion: AUTHORIZATION.completion,
      parallel: true,
      writingLimit: WRITER_CAPACITY,
      maxWriteLanes: WRITER_CAPACITY,
      assessmentIntervalSeconds: 900,
      outcomes: AUTHORIZATION.outcomes,
      units: UNITS,
      lanes,
      assessmentsDue: [],
      bottleneckIds: [],
      generation: AUTHORIZATION.generation,
      cancellationGeneration: 1,
    }
    const initialState: ExecutionRegistryState = {
      version: 1,
      generation: 1,
      executions: { [EXECUTION_ID]: execution },
      authorizations: { [AUTHORIZATION.authorizationId]: AUTHORIZATION },
      lanes: Object.fromEntries(lanes.map((lane) => [`${EXECUTION_ID}\u0000${lane.id}`, lane])),
      assignments: {},
      triggers: {},
      assessments: {},
      bottlenecks: {},
      waits: {},
      stopped: {},
    }
    this.scheduler = this.createScheduler(initialState)
  }

  private createScheduler(state: ExecutionRegistryState): ExecutionScheduler {
    return new ExecutionScheduler({
      clock: this.clock,
      state,
      observe: () => ({
        runtime: [
          {
            treeId: AUTHORIZATION.rootSessionId,
            limit: RUNTIME_LIMIT,
            occupants: [],
          },
        ],
      }),
      submit: (submission) => this.handleSubmit(submission),
    })
  }

  private handleSubmit(submission: AssignmentSubmission): AssignmentSubmissionAck {
    const at = this.clock.now()
    const childId = `child-${submission.laneId}-${submission.attempt.assignmentId}`
    const runId = `run-${submission.laneId}-${submission.attempt.assignmentId}`
    this.pendingConfirmations.set(submission.laneId, {
      at: at + ACTIVATION_DELAY_MS,
      laneId: submission.laneId,
      assignmentId: submission.attempt.assignmentId,
      childId,
      runId,
      root: submission.root,
    })
    if (this.mutation === 'count_submitted_as_confirmed') {
      this.creditedStarts.push({
        laneId: submission.laneId,
        assignmentId: submission.attempt.assignmentId,
        at,
        state: 'submitted',
      })
      this.unconfirmedCredits.push({ laneId: submission.laneId, state: 'submitted', at })
    }
    return {
      assignmentId: submission.attempt.assignmentId,
      kind: submission.kind,
      childId,
      accepted: true,
      runId,
      messageId: `msg-${submission.attempt.assignmentId}`,
      deliveryId: `msg-${submission.attempt.assignmentId}`,
    }
  }

  private seedInitialPlan(): void {
    const lane = (
      id: string,
      unitId: string,
      tasks: readonly string[],
      paths: readonly string[],
      prerequisites: readonly LanePrerequisite[] = [],
    ): void => {
      this.lanes.set(id, {
        id,
        unitId,
        kind: 'plan',
        parentPlanKey: id,
        reviewUnit: id,
        tasks,
        paths,
        mode: 'write',
        state: 'planned',
        prerequisites,
        fromSplit: false,
        retired: false,
      })
    }
    lane('add-feature#1', 'add-feature', ['t1'], ['packages/feature/contract/'])
    lane('add-feature#2', 'add-feature', ['t2'], ['packages/feature/a/'])
    lane('add-feature#3', 'add-feature', ['t3'], ['packages/feature/b/'])
    lane('add-feature#4', 'add-feature', ['t4'], ['packages/feature/c/'])
    lane('add-feature#5', 'add-feature', ['t5'], ['packages/feature/d/'])
    lane('add-docs#1', 'add-docs', ['d1'], ['docs/'])
    lane(
      SECTION_KEY,
      'add-feature',
      [...SECTION_TASKS],
      ['packages/feature/runtime/'],
      [CONTRACT_PREREQUISITE],
    )
  }

  private addScripted(at: number, run: () => void): void {
    this.scripted.push({ at, order: this.scriptOrder, run })
    this.scriptOrder += 1
  }

  private inventory(): readonly ObligationRecord[] {
    return acceptedObligations(AUTHORIZATION, UNITS, [REVIEW_OBLIGATION])
  }

  private activeLanes(): HarnessLane[] {
    return [...this.lanes.values()].filter((lane) => !lane.retired)
  }

  private dependencyWorld(): DependencyWorld {
    return {
      facts: this.facts,
      commitParents: COMMIT_PARENTS,
      checkouts: Object.fromEntries(
        [...this.lanes.values()]
          .filter((lane) => !lane.retired)
          .map((lane) => [lane.id, this.repoRevision]),
      ),
    }
  }

  private executionLaneFor(lane: HarnessLane): ExecutionLane {
    const report = evaluateReadiness(
      [{ laneId: lane.id, prerequisites: lane.prerequisites }],
      this.dependencyWorld(),
    )
    const dependencies =
      report.lanes[0]?.blockers.map(
        (blocker) => `prereq:${blocker.code}:${blocker.prerequisite?.targetId ?? blocker.message}`,
      ) ?? []
    return {
      id: lane.id,
      executionId: EXECUTION_ID,
      unitId: lane.unitId,
      kind: lane.kind,
      state: lane.state,
      ...(lane.state === 'planned' ? {} : { owner: `worker-${lane.id}` }),
      taskCoverage: lane.tasks,
      paths: lane.paths,
      mode: lane.mode,
      dependencies,
      fingerprint: laneFingerprint(lane),
      worktree: rootForLane(lane.id),
      ...(lane.child === undefined ? {} : { child: lane.child }),
    }
  }

  private syncLanesFromSnapshot(): void {
    const execution = this.scheduler.snapshot().executions[EXECUTION_ID]
    if (execution === undefined) return
    for (const lane of execution.lanes) {
      const meta = this.lanes.get(lane.id)
      if (meta === undefined) continue
      if (this.mutation === 'split_but_idle' && meta.fromSplit) continue
      meta.state = lane.state
    }
  }

  private rebuildScheduler(): void {
    const current = this.scheduler.snapshot()
    const execution = current.executions[EXECUTION_ID]
    if (execution === undefined) throw new Error('execution state is missing')
    const lanes = [...this.lanes.values()].map((lane) => {
      const built = this.executionLaneFor(lane)
      if (this.mutation === 'split_but_idle' && lane.fromSplit) {
        return { ...built, state: 'blocked' as const }
      }
      return built
    })
    const nextExecution: ExecutionSummary = { ...execution, lanes }
    const lanesMap: Record<string, ExecutionLane> = {}
    for (const lane of lanes) lanesMap[`${EXECUTION_ID}\u0000${lane.id}`] = lane
    const nextState: ExecutionRegistryState = {
      ...current,
      executions: { ...current.executions, [EXECUTION_ID]: nextExecution },
      lanes: lanesMap,
    }
    this.scheduler.dispose()
    this.scheduler = this.createScheduler(nextState)
  }

  private activeConfirmedAttempt(laneId: string): AssignmentAttempt | undefined {
    return (Object.values(this.scheduler.snapshot().assignments) as AssignmentAttempt[]).find(
      (attempt) =>
        attempt.executionId === EXECUTION_ID &&
        attempt.laneId === laneId &&
        attempt.attemptState === 'confirmed' &&
        attempt.endedAt === undefined,
    )
  }

  private recordPass(result: SchedulerPassResult): void {
    if (result.admissions.length > 0) {
      this.admissionBatches.push({
        at: result.at,
        laneIds: result.admissions.map((attempt) => attempt.laneId),
      })
    }
    for (const wait of result.waits) {
      if (!this.capacityWaits.some((item) => item.laneId === wait.laneId)) {
        this.capacityWaits.push({ laneId: wait.laneId, at: result.at })
      }
    }
  }

  private async reconcileNow(): Promise<void> {
    const result = await this.scheduler.reconcile()
    if (result !== undefined) this.recordPass(result)
    this.syncLanesFromSnapshot()
  }

  private recordTrigger(input: {
    triggerId: string
    kind: AssessmentTrigger['kind']
    observedAt: number
  }): void {
    if (
      this.mutation === 'suppress_lifecycle_triggers' &&
      (input.kind === 'worker_end' || input.kind === 'review_result')
    ) {
      return
    }
    const recorded = recordAssessmentTrigger(this.schedule, {
      ...input,
      scopeRevision: WORKFLOW_SCOPE_REVISION,
    })
    if (!recorded.accepted) return
    this.schedule = recorded.schedule
    if (recorded.trigger !== undefined) this.triggers.push(recorded.trigger)
  }

  private inputDigest(): string {
    const visibleSettled = [...this.settled].sort()
    const lanes = this.activeLanes()
      .map((lane) => `${lane.id}:${lane.state}:${lane.retired ? 'retired' : 'live'}`)
      .sort()
    return JSON.stringify({
      outcomeDigest: AUTHORIZATION.outcomeDigest,
      planDigest: this.planDigest,
      revision: WORKFLOW_SCOPE_REVISION,
      repoRevision: this.repoRevision,
      contractCommitted: this.contractCommitted,
      wave2ModuleBoundaries: this.wave2ModuleBoundaries,
      lanes,
      settled: visibleSettled,
    })
  }

  private splitParentContext(): PartitionParent {
    if (this.wave2ModuleBoundaries) {
      const active = this.lanes.get('add-feature-6-b')
      const live = active !== undefined && !active.retired
      return {
        planKey: SECTION_KEY,
        parentLaneId: 'add-feature-6-b',
        headingFingerprint: SECTION_HEADING_FP,
        unfinishedTaskIds: ['t7', 't8', 't9'],
        paths: ['packages/feature/runtime/edge/'],
        mode: 'write',
        ...(live
          ? {
              state: active.state,
              hasActiveAssignment: this.activeConfirmedAttempt(active.id) !== undefined,
            }
          : {}),
      }
    }
    const section = this.lanes.get(SECTION_KEY)
    return {
      planKey: SECTION_KEY,
      parentLaneId: SECTION_KEY,
      headingFingerprint: SECTION_HEADING_FP,
      unfinishedTaskIds: [...SECTION_TASKS],
      paths: ['packages/feature/runtime/'],
      mode: 'write',
      ...(section === undefined ? {} : { state: section.state, hasActiveAssignment: false }),
    }
  }

  private assessmentContext(
    capture: { assessmentId: string; triggerIds: readonly string[]; inputDigest: string },
    triggers: readonly AssessmentTrigger[],
  ): AssessmentContext {
    const assignments = (
      Object.values(this.scheduler.snapshot().assignments) as AssignmentAttempt[]
    ).map((attempt) =>
      this.mutation === 'count_submitted_as_confirmed' && attempt.attemptState === 'submitted'
        ? ({ ...attempt, attemptState: 'confirmed' } as AssignmentAttempt)
        : attempt,
    )
    return {
      executionId: EXECUTION_ID,
      authorization: AUTHORIZATION,
      units: UNITS,
      scopeRevision: WORKFLOW_SCOPE_REVISION,
      inputDigest: capture.inputDigest,
      assessmentId: capture.assessmentId,
      capturedTriggers: triggers,
      derivedObligations: [REVIEW_OBLIGATION],
      settledObligations: [...this.settled],
      lanes: this.activeLanes().map((lane) => this.executionLaneFor(lane)),
      assignments,
      partitionParents: { [SECTION_KEY]: this.splitParentContext() },
      verifiedRelinquishments: [...this.relinquishments],
      knownTargets: [...this.lanes.keys(), 'feature-api'],
      planHeadings: [SECTION_HEADING],
      observations: {
        repoRevision: this.repoRevision,
        contractCommitted: this.contractCommitted,
        wave2ModuleBoundaries: this.wave2ModuleBoundaries,
      },
    }
  }

  private simulatePlannerResult(
    capture: { assessmentId: string; triggerIds: readonly string[]; inputDigest: string },
    at: number,
  ): AssessmentResult {
    let coveredObligations = this.inventory().map((item) => item.id)
    if (this.mutation === 'remove_original_outcome') {
      coveredObligations = coveredObligations.filter((id) => id !== outcomeObligationId('add-docs'))
    }
    const lanes = this.activeLanes()
    const proposedPartitions: ExecutionChild[] = []
    const retainedConstraints: {
      obligationId: string
      reason: string
      releaseCondition: string
    }[] = []
    const reviewConstraint = {
      obligationId: REVIEW_OBLIGATION.id,
      reason: 'review unit add-feature#6 awaits verified implementation delivery and lead ticks',
      releaseCondition: 'all t6..t9 verified and review:add-feature#6 accepted',
    }
    if (this.mutation === 'reuse_initial_explanation' && this.initialExplanation !== undefined) {
      proposedPartitions.push(...this.initialExplanation.proposedPartitions)
      retainedConstraints.push(...this.initialExplanation.retainedConstraints)
      if (this.settled.has(REVIEW_OBLIGATION.id)) {
        retainedConstraints.splice(
          0,
          retainedConstraints.length,
          ...retainedConstraints.filter((item) => item.obligationId !== REVIEW_OBLIGATION.id),
        )
      }
    } else {
      if (!this.settled.has(REVIEW_OBLIGATION.id)) retainedConstraints.push(reviewConstraint)
      const coarseSection = lanes.find((lane) => lane.id === SECTION_KEY)
      if (coarseSection !== undefined && this.contractCommitted) {
        proposedPartitions.push(
          createExecutionChild({
            childId: 'add-feature-6-a',
            parentPlanKey: SECTION_KEY,
            parentHeadingFingerprint: SECTION_HEADING_FP,
            partitionRevision: 1,
            taskIds: ['t6'],
            deliverableSubsets: [],
            paths: ['packages/feature/runtime/core/'],
            mode: 'write',
          }),
          createExecutionChild({
            childId: 'add-feature-6-b',
            parentPlanKey: SECTION_KEY,
            parentHeadingFingerprint: SECTION_HEADING_FP,
            partitionRevision: 1,
            taskIds: ['t7', 't8', 't9'],
            deliverableSubsets: [],
            paths: ['packages/feature/runtime/edge/'],
            mode: 'write',
          }),
        )
      }
      const coarseChild = lanes.find((lane) => lane.id === 'add-feature-6-b')
      if (coarseChild !== undefined && this.wave2ModuleBoundaries) {
        proposedPartitions.push(
          createExecutionChild({
            childId: 'add-feature-6-b1',
            parentPlanKey: SECTION_KEY,
            parentHeadingFingerprint: SECTION_HEADING_FP,
            partitionRevision: 2,
            taskIds: ['t7'],
            deliverableSubsets: [],
            paths: ['packages/feature/runtime/edge/api/'],
            mode: 'write',
          }),
          createExecutionChild({
            childId: 'add-feature-6-b2',
            parentPlanKey: SECTION_KEY,
            parentHeadingFingerprint: SECTION_HEADING_FP,
            partitionRevision: 2,
            taskIds: ['t8', 't9'],
            deliverableSubsets: [],
            paths: ['packages/feature/runtime/edge/ui/'],
            mode: 'write',
          }),
        )
      }
    }
    const partitionTasks = new Set(proposedPartitions.flatMap((child) => child.taskIds))
    for (const lane of lanes) {
      if (this.activeConfirmedAttempt(lane.id) === undefined) continue
      for (const task of lane.tasks) {
        const obligationId = taskObligationId(lane.unitId, task)
        if (this.settled.has(obligationId) || partitionTasks.has(task)) continue
        if (retainedConstraints.some((item) => item.obligationId === obligationId)) continue
        retainedConstraints.push({
          obligationId,
          reason: `owned by confirmed write lane ${lane.id} at fingerprint ${laneFingerprint(lane)} writing ${lane.paths.join(', ')}`,
          releaseCondition: `worker settlement for ${lane.id} verified with task ${task} delivered`,
        })
      }
    }
    const result: AssessmentResult = {
      assessmentId: capture.assessmentId,
      triggerIds: capture.triggerIds,
      scopeRevision: WORKFLOW_SCOPE_REVISION,
      inputDigest: capture.inputDigest,
      coveredObligations,
      proposedPartitions,
      retainedConstraints,
      alternatives: ['retain_existing_lanes'],
      bottlenecks: [],
      actions: [],
      releaseConditions: retainedConstraints.map((item) => item.releaseCondition),
      uncovered: [],
      nextReviewAt: at + sec(900),
    }
    if (this.plannerCalls === 1 && this.initialExplanation === undefined) {
      this.initialExplanation = {
        proposedPartitions: [...proposedPartitions],
        retainedConstraints: [...retainedConstraints],
      }
    }
    return result
  }

  private handleCapture(
    capture: {
      captureId: string
      triggerIds: readonly string[]
      inputDigest: string
    },
    triggers: readonly AssessmentTrigger[],
    at: number,
  ): void {
    const inventory = this.inventory()
    const remaining = inventory.filter((item) => !this.settled.has(item.id))
    const summaryCapture = {
      assessmentId: capture.captureId,
      triggerIds: capture.triggerIds,
      inputDigest: capture.inputDigest,
    }
    if (remaining.length === 0) {
      const context = {
        ...this.assessmentContext(summaryCapture, triggers),
        derivedObligations: [REVIEW_OBLIGATION],
      }
      const empty = recordEmptyRemainderAssessment(context)
      if (empty.ok) {
        this.emptyRemainderAssessments.push(empty.assessment)
        this.schedule = completeAssessment(
          this.schedule,
          empty.assessment,
          { ok: true, complete: true },
          at,
        )
        this.schedule = disarmAssessmentSchedule(this.schedule, 'completed')
        this.completionRecorded = true
      }
      return
    }
    this.plannerCalls += 1
    const result = this.simulatePlannerResult(summaryCapture, at)
    const context = this.assessmentContext(summaryCapture, triggers)
    const validation = validateAssessmentResult(context, result)
    if (!validation.ok) {
      this.validationErrors.push({
        at,
        code: validation.error.code,
        message: validation.error.message,
      })
      return
    }
    this.schedule = completeAssessment(
      this.schedule,
      validation.assessment,
      { ok: true, complete: validation.complete },
      at,
    )
    const parentLaneId = this.splitParentContext().parentLaneId ?? SECTION_KEY
    this.recordValidated(at, validation.assessment, validation)
    this.applyAcceptedChildren(validation.acceptedPartitions, parentLaneId)
    const needsHandoff = validation.rejectedPartitions.some((rejected) =>
      rejected.issues.some((item) => item.code === 'RELINQUISHMENT_REQUIRED'),
    )
    if (needsHandoff) {
      this.pendingHandoff = {
        raw: validation.assessment,
        triggerIds: triggers,
        inputDigest: capture.inputDigest,
        assessmentId: capture.captureId,
      }
      if (!this.scripted.some((event) => event.at === at + sec(5))) {
        this.addScripted(at + sec(5), () => this.performHandoff())
      }
    }
  }

  private recordValidated(
    at: number,
    assessment: AssessmentResult,
    validation: Extract<ReturnType<typeof validateAssessmentResult>, { ok: true }>,
  ): void {
    this.assessments.push({
      at,
      assessmentId: assessment.assessmentId,
      triggerIds: assessment.triggerIds,
      raw: assessment,
      acceptedPartitions: validation.acceptedPartitions,
      rejectedPartitions: validation.rejectedPartitions.map((item) => item.childId),
      coverageGaps: validation.coverageGaps.map((item) => item.obligationId),
      complete: validation.complete,
    })
  }

  private applyAcceptedChildren(children: readonly ExecutionChild[], parentLaneId: string): void {
    if (children.length === 0) return
    let changed = false
    const parent = this.lanes.get(parentLaneId)
    if (parent !== undefined && !parent.retired) {
      parent.retired = true
      parent.state = 'awaiting_integration'
      changed = true
    }
    for (const child of children) {
      if (this.lanes.has(child.childId)) continue
      this.lanes.set(child.childId, {
        id: child.childId,
        unitId: 'add-feature',
        kind: 'child',
        parentPlanKey: child.parentPlanKey,
        reviewUnit: child.parentPlanKey,
        tasks: [...child.taskIds],
        paths: [...child.paths],
        mode: child.mode,
        state: 'planned',
        prerequisites: [],
        child,
        fromSplit: true,
        retired: false,
      })
      changed = true
    }
    if (changed) this.rebuildScheduler()
  }

  private performHandoff(): void {
    const pending = this.pendingHandoff
    if (pending === undefined) return
    const parent = this.lanes.get('add-feature-6-b')
    if (parent === undefined || parent.retired) return
    const attempt = this.activeConfirmedAttempt(parent.id)
    if (attempt === undefined) return
    if (attempt.childId === undefined || attempt.runId === undefined) return
    const at = this.clock.now()
    const outcomes = this.scheduler.applyObservations([
      {
        assignmentId: attempt.assignmentId,
        childId: attempt.childId,
        runId: attempt.runId,
        parentSessionId: AUTHORIZATION.rootSessionId,
        cwd: attempt.root ?? rootForLane(parent.id),
        exited: true,
        stopReason: 'relinquished',
      },
    ])
    if (outcomes[0]?.action !== 'exited') return
    this.pendingCompletions.delete(parent.id)
    parent.retired = true
    parent.state = 'awaiting_integration'
    const relinquishment: VerifiedRelinquishment = {
      laneId: parent.id,
      verifiedAt: at,
      revision: `${parent.id}-revision`,
      releasedTaskIds: [...parent.tasks],
      releasedPaths: [...parent.paths],
      executionId: EXECUTION_ID,
      scopeRevision: WORKFLOW_SCOPE_REVISION,
      attemptId: attempt.assignmentId,
      generation: attempt.generation,
      fingerprint: attempt.fingerprint,
    }
    this.relinquishments.push(relinquishment)
    this.handoffs.push({
      laneId: parent.id,
      at,
      releasedTaskIds: relinquishment.releasedTaskIds,
      releasedPaths: relinquishment.releasedPaths,
    })
    const context = this.assessmentContext(
      {
        assessmentId: pending.assessmentId,
        triggerIds: pending.triggerIds.map((trigger) => trigger.triggerId),
        inputDigest: pending.inputDigest,
      },
      pending.triggerIds,
    )
    const validation = validateAssessmentResult(context, pending.raw)
    if (!validation.ok) {
      this.validationErrors.push({
        at,
        code: validation.error.code,
        message: validation.error.message,
      })
      return
    }
    this.schedule = completeAssessment(
      this.schedule,
      validation.assessment,
      { ok: true, complete: validation.complete },
      at,
    )
    this.recordValidated(at, validation.assessment, validation)
    this.applyAcceptedChildren(validation.acceptedPartitions, parent.id)
    this.pendingHandoff = undefined
    this.recordTrigger({
      triggerId: `trigger-handoff-release-${String(at)}`,
      kind: 'resource_release',
      observedAt: at,
    })
    this.maybeAssess(at)
  }

  private maybeAssess(at: number): void {
    if (this.schedule.terminal !== null || this.schedule.suspended !== null) return
    if (this.legacyNextDeadline !== null && at >= this.legacyNextDeadline) {
      while (this.legacyNextDeadline !== null && at >= this.legacyNextDeadline) {
        const deadline: number = this.legacyNextDeadline
        this.legacyExpiryOrdinal += 1
        this.recordTrigger({
          triggerId: `${EXECUTION_ID}:progress_expiry:${String(this.legacyExpiryOrdinal)}`,
          kind: 'progress_expiry',
          observedAt: deadline,
        })
        this.legacyNextDeadline = deadline + 900_000
      }
    }
    if (this.mutation === 'assess_only_at_intake' && this.plannerCalls > 0) return
    if (
      this.mutation === 'skip_unchanged_plan_digest' &&
      this.lastAssessedPlanDigest === this.planDigest
    ) {
      return
    }
    if (
      this.mutation === 'skip_when_saturated' &&
      this.activeWriteReservations() >= WRITER_CAPACITY
    ) {
      return
    }
    const hasPending = this.schedule.pendingTriggerIds.length > 0
    const due = this.schedule.nextAssessmentAt !== null && at >= this.schedule.nextAssessmentAt
    if (!hasPending && !due) return
    const digest = this.inputDigest()
    const captured = captureAssessmentInputs(this.schedule, at, { inputDigest: digest })
    this.schedule = captured.schedule
    if (captured.capture === null) return
    this.legacyNextDeadline = at + 900_000
    for (const trigger of captured.triggers) {
      if (!this.triggers.some((item) => item.triggerId === trigger.triggerId)) {
        this.triggers.push(trigger)
      }
    }
    this.lastAssessedPlanDigest = this.planDigest
    this.handleCapture(captured.capture, captured.triggers, at)
  }

  private activeWriteReservations(): number {
    return Object.values(this.scheduler.snapshot().assignments).filter(
      (attempt) =>
        attempt.executionId === EXECUTION_ID &&
        attempt.endedAt === undefined &&
        (attempt.attemptState === 'intent' ||
          attempt.attemptState === 'submitted' ||
          attempt.attemptState === 'accepted' ||
          attempt.attemptState === 'confirmed'),
    ).length
  }

  private commitContract(): void {
    if (this.contractCommitted) return
    const at = this.clock.now()
    const worker = this.lanes.get('add-feature#1')
    if (worker === undefined || worker.retired) return
    this.contractCommitted = true
    this.repoRevision = CONTRACT_COMMIT
    this.facts.push({
      kind: 'contract_committed',
      targetId: 'feature-api',
      revision: CONTRACT_COMMIT,
      verifiedAt: at,
    })
    this.rebuildScheduler()
    this.recordTrigger({
      triggerId: 'trigger-contract-committed',
      kind: 'dependency_change',
      observedAt: at,
    })
    this.maybeAssess(at)
  }

  private commitWave2Evidence(): void {
    const active = this.lanes.get('add-feature-6-b')
    if (active === undefined || active.retired) return
    if (this.activeConfirmedAttempt(active.id) === undefined) return
    this.wave2ModuleBoundaries = true
    this.repoRevision = EVIDENCE_COMMIT
  }

  private confirmDue(at: number): void {
    const due = [...this.pendingConfirmations.values()]
      .filter((pending) => pending.at <= at)
      .sort((left, right) => left.at - right.at || left.laneId.localeCompare(right.laneId))
    for (const pending of due) {
      this.pendingConfirmations.delete(pending.laneId)
      const attempt = this.scheduler.snapshot().assignments[pending.assignmentId]
      if (
        attempt === undefined ||
        (attempt.attemptState !== 'accepted' && attempt.attemptState !== 'submitted')
      ) {
        continue
      }
      const outcomes = this.scheduler.applyObservations([
        {
          assignmentId: pending.assignmentId,
          childId: pending.childId,
          runId: pending.runId,
          parentSessionId: AUTHORIZATION.rootSessionId,
          cwd: pending.root,
          accepted: true,
          active: true,
        },
      ])
      const updated = this.scheduler.snapshot().assignments[pending.assignmentId]
      if (outcomes[0]?.action === 'confirmed' && updated !== undefined) {
        this.creditedStarts.push({
          laneId: pending.laneId,
          assignmentId: pending.assignmentId,
          at,
          state: updated.attemptState,
        })
        if (updated.attemptState !== 'confirmed' || updated.confirmedAt === undefined) {
          this.unconfirmedCredits.push({
            laneId: pending.laneId,
            state: updated.attemptState,
            at,
          })
        }
        const duration = WORKER_DURATION_MS[pending.laneId] ?? sec(400)
        this.pendingCompletions.set(pending.laneId, at + duration)
      }
    }
    this.syncLanesFromSnapshot()
  }

  private completeDue(at: number): void {
    const due = [...this.pendingCompletions.entries()]
      .filter(([, time]) => time <= at)
      .sort(([left], [right]) => left.localeCompare(right))
    if (due.length === 0) return
    for (const [laneId, time] of due) {
      this.pendingCompletions.delete(laneId)
      const lane = this.lanes.get(laneId)
      if (lane === undefined || lane.retired) continue
      const attempt = this.activeConfirmedAttempt(laneId)
      if (attempt === undefined) continue
      if (attempt.childId === undefined || attempt.runId === undefined) continue
      const outcomes = this.scheduler.applyObservations([
        {
          assignmentId: attempt.assignmentId,
          childId: attempt.childId,
          runId: attempt.runId,
          parentSessionId: AUTHORIZATION.rootSessionId,
          cwd: attempt.root ?? rootForLane(laneId),
          exited: true,
          stopReason: 'completed',
        },
      ])
      if (outcomes[0]?.action !== 'exited') continue
      lane.state = 'completed'
      lane.completedAt = time
      for (const task of lane.tasks) this.deliveredTasks.add(task)
      this.rebuildScheduler()
      this.recordTrigger({
        triggerId: `trigger-worker-end-${laneId}`,
        kind: 'worker_end',
        observedAt: time,
      })
      this.recordTrigger({
        triggerId: `trigger-worker-release-${laneId}`,
        kind: 'resource_release',
        observedAt: time,
      })
    }
    this.reconcileSettled(at)
  }

  private reconcileSettled(at: number): void {
    for (const obligation of this.inventory()) {
      if (obligation.kind === 'task' && obligation.taskId !== undefined) {
        if (this.deliveredTasks.has(obligation.taskId)) this.settled.add(obligation.id)
      }
    }
    if (!this.reviewPassed && ORACLE.sectionTasks.every((task) => this.deliveredTasks.has(task))) {
      this.reviewUnitsRequested.push(SECTION_KEY)
      this.reviewUnitsPassed.push(SECTION_KEY)
      this.reviewPassed = true
      this.settled.add(REVIEW_OBLIGATION.id)
      this.recordTrigger({
        triggerId: 'trigger-review-result-section-6',
        kind: 'review_result',
        observedAt: at,
      })
    }
    for (const outcome of AUTHORIZATION.outcomes) {
      const unit = UNITS.find((item) => item.id === outcome.id || item.change === outcome.id)
      if (unit === undefined) continue
      const tasksSettled = unit.tasks.every((taskId) =>
        this.settled.has(taskObligationId(unit.id, taskId)),
      )
      if (!tasksSettled) continue
      if (outcome.id === 'add-feature' && !this.reviewPassed) continue
      this.settled.add(outcomeObligationId(outcome.id))
    }
  }

  private runScripted(at: number): void {
    const due = this.scripted
      .filter((event) => event.at <= at)
      .sort((left, right) => left.at - right.at || left.order - right.order)
    for (const event of due) {
      const index = this.scripted.indexOf(event)
      if (index >= 0) this.scripted.splice(index, 1)
      event.run()
    }
  }

  private nextEventTime(): number | null {
    const times: number[] = [
      ...[...this.pendingConfirmations.values()].map((pending) => pending.at),
      ...this.pendingCompletions.values(),
      ...this.scripted.map((event) => event.at),
    ]
    if (
      this.schedule.terminal === null &&
      this.schedule.suspended === null &&
      this.legacyNextDeadline !== null
    ) {
      times.push(this.legacyNextDeadline)
    }
    const current = this.clock.now()
    const upcoming = times.filter(
      (time) => Number.isFinite(time) && time > current && time <= END_AT,
    )
    return upcoming.length === 0 ? null : Math.min(...upcoming)
  }

  async run(): Promise<void> {
    this.recordTrigger({ triggerId: 'trigger-intake', kind: 'intake', observedAt: 0 })
    this.maybeAssess(0)
    await this.reconcileNow()
    let guard = 0
    while (guard < 5_000) {
      guard += 1
      const next = this.nextEventTime()
      if (next === null) break
      const current = this.clock.now()
      if (next > current) this.clock.advance(next - current)
      this.confirmDue(next)
      this.runScripted(next)
      this.completeDue(next)
      this.maybeAssess(next)
      await this.reconcileNow()
    }
  }

  report(): AcceptanceReport {
    const attempts = Object.values(this.scheduler.snapshot().assignments) as AssignmentAttempt[]
    const attemptsByLane = new Map<string, AssignmentAttempt[]>()
    for (const attempt of attempts) {
      const list = attemptsByLane.get(attempt.laneId) ?? []
      list.push(attempt)
      attemptsByLane.set(attempt.laneId, list)
    }
    return {
      mutation: this.mutation ?? 'none',
      triggers: [...this.triggers],
      assessments: [...this.assessments],
      validationErrors: [...this.validationErrors],
      emptyRemainderAssessments: [...this.emptyRemainderAssessments],
      finalPass: ORACLE.inventory.every((id) => this.settled.has(id)),
      tasksSettled: [...this.settled],
      deliveredTasks: [...this.deliveredTasks],
      attempts,
      attemptsByLane,
      admissionBatches: [...this.admissionBatches],
      creditedStarts: [...this.creditedStarts],
      unconfirmedCredits: [...this.unconfirmedCredits],
      capacityWaits: [...this.capacityWaits],
      handoffs: [...this.handoffs],
      relinquishments: [...this.relinquishments],
      lanes: [...this.lanes.values()].map((lane) => ({ ...lane })),
      reviewUnitsRequested: [...this.reviewUnitsRequested],
      reviewUnitsPassed: [...this.reviewUnitsPassed],
      ownerSchedulingReminders: [...this.ownerSchedulingReminders],
      checkpointsUsed: [...this.checkpointsUsed],
      terminal: this.schedule.terminal,
      nextAssessmentAt: this.schedule.nextAssessmentAt,
      completionRecorded: this.completionRecorded,
    }
  }
}

interface AcceptanceReport {
  readonly mutation: Mutation | 'none'
  readonly triggers: readonly AssessmentTrigger[]
  readonly assessments: readonly ValidatedAssessmentRecord[]
  readonly validationErrors: readonly { at: number; code: string; message: string }[]
  readonly emptyRemainderAssessments: readonly AssessmentResult[]
  readonly finalPass: boolean
  readonly tasksSettled: readonly string[]
  readonly deliveredTasks: readonly string[]
  readonly attempts: readonly AssignmentAttempt[]
  readonly attemptsByLane: ReadonlyMap<string, AssignmentAttempt[]>
  readonly admissionBatches: readonly { at: number; laneIds: string[] }[]
  readonly creditedStarts: readonly {
    laneId: string
    assignmentId: string
    at: number
    state: AssignmentAttempt['attemptState']
  }[]
  readonly unconfirmedCredits: readonly { laneId: string; state: string; at: number }[]
  readonly capacityWaits: readonly { laneId: string; at: number }[]
  readonly handoffs: readonly HandoffRecord[]
  readonly relinquishments: readonly VerifiedRelinquishment[]
  readonly lanes: readonly HarnessLane[]
  readonly reviewUnitsRequested: readonly string[]
  readonly reviewUnitsPassed: readonly string[]
  readonly ownerSchedulingReminders: readonly string[]
  readonly checkpointsUsed: readonly string[]
  readonly terminal: 'stopped' | 'completed' | null
  readonly nextAssessmentAt: number | null
  readonly completionRecorded: boolean
}

function confirmedAttempt(report: AcceptanceReport, laneId: string): AssignmentAttempt | undefined {
  return report.attemptsByLane
    .get(laneId)
    ?.find((attempt) => attempt.attemptState === 'confirmed' || attempt.attemptState === 'exited')
}

function activeInterval(
  report: AcceptanceReport,
  laneId: string,
): { start: number; end: number } | null {
  const attempts = report.attemptsByLane.get(laneId) ?? []
  const attempt = attempts.find((item) => item.confirmedAt !== undefined)
  if (attempt?.confirmedAt === undefined) return null
  const end =
    attempt.endedAt ?? report.lanes.find((lane) => lane.id === laneId)?.completedAt ?? END_AT
  return { start: attempt.confirmedAt, end }
}

function intervalsOverlap(
  left: { start: number; end: number },
  right: { start: number; end: number },
): boolean {
  return Math.max(left.start, right.start) < Math.min(left.end, right.end)
}

interface ExpectedTrigger {
  readonly kind: AssessmentTrigger['kind']
  readonly observedAt: number
}

/** Expected trigger identities from the independent schedule and observed lifecycle. */
function expectedTriggers(report: AcceptanceReport): Map<string, ExpectedTrigger> {
  const expected = new Map<string, ExpectedTrigger>()
  const add = (triggerId: string, kind: AssessmentTrigger['kind'], observedAt: number): void => {
    expected.set(triggerId, { kind, observedAt })
  }
  add('trigger-intake', 'intake', 0)
  add('trigger-contract-committed', 'dependency_change', sec(100))
  const relinquished = new Set(report.handoffs.map((handoff) => handoff.laneId))
  const expectedLaneIds = [
    ...ORACLE.initialFanOut,
    ...ORACLE.opportunities.flatMap((opportunity) => Object.keys(opportunity.children)),
  ]
  for (const laneId of expectedLaneIds) {
    const attempt = confirmedAttempt(report, laneId)
    if (attempt?.confirmedAt === undefined) continue
    if (relinquished.has(laneId)) continue
    if (attempt.endedAt === undefined) continue
    add(`trigger-worker-end-${laneId}`, 'worker_end', attempt.endedAt)
    add(`trigger-worker-release-${laneId}`, 'resource_release', attempt.endedAt)
  }
  for (const handoff of report.handoffs) {
    add(`trigger-handoff-release-${String(handoff.at)}`, 'resource_release', handoff.at)
  }
  const sectionLaneIds = new Set<string>()
  for (const task of ORACLE.sectionTasks) {
    for (const opportunity of ORACLE.opportunities) {
      for (const [childId, tasks] of Object.entries(opportunity.children)) {
        if (tasks.includes(task)) sectionLaneIds.add(childId)
      }
    }
  }
  const sectionEnds = [...sectionLaneIds].map((laneId) => confirmedAttempt(report, laneId)?.endedAt)
  if (
    sectionEnds.length > 0 &&
    sectionEnds.every((endedAt): endedAt is number => endedAt !== undefined)
  ) {
    add('trigger-review-result-section-6', 'review_result', Math.max(...sectionEnds))
  }
  const externalTimes = [
    ...new Set([...expected.values()].map((trigger) => trigger.observedAt)),
  ].sort((left, right) => left - right)
  const interval = 900_000
  let deadline: number | null = null
  let expiryOrdinal = 0
  for (const time of externalTimes) {
    if (deadline !== null) {
      while (deadline <= time) {
        expiryOrdinal += 1
        add(`${EXECUTION_ID}:progress_expiry:${String(expiryOrdinal)}`, 'progress_expiry', deadline)
        deadline += interval
      }
    }
    deadline = time + interval
  }
  return expected
}

function evaluateOracle(report: AcceptanceReport): readonly Violation[] {
  const violations: Violation[] = []
  const add = (code: string, message: string, details?: Readonly<Record<string, unknown>>) => {
    violations.push({ code, message, ...(details === undefined ? {} : { details }) })
  }
  const oracleInventory = new Set<string>(ORACLE.inventory)

  if (report.validationErrors.length > 0) {
    add(
      'ASSESSMENT_VALIDATION_FAILED',
      'an assessment result was rejected by independent validation',
      { errors: report.validationErrors },
    )
  }

  for (const assessment of report.assessments) {
    const covered = new Set(assessment.raw.coveredObligations)
    const missing = [...oracleInventory].filter((id) => !covered.has(id))
    const extra = assessment.raw.coveredObligations.filter((id) => !oracleInventory.has(id))
    if (missing.length > 0 || extra.length > 0) {
      add(
        'INCOMPLETE_OUTCOME_INVENTORY',
        `assessment ${assessment.assessmentId} did not cover the original outcome inventory`,
        { missing, extra },
      )
    }
    if (assessment.triggerIds.length === 0) {
      add(
        'ASSESSMENT_WITHOUT_TRIGGERS',
        `assessment ${assessment.assessmentId} has no trigger identity`,
      )
    }
  }
  for (const empty of report.emptyRemainderAssessments) {
    const covered = new Set(empty.coveredObligations)
    if (
      [...oracleInventory].some((id) => !covered.has(id)) ||
      empty.proposedPartitions.length > 0 ||
      empty.retainedConstraints.length > 0 ||
      empty.uncovered.length > 0 ||
      empty.nextReviewAt !== null
    ) {
      add(
        'INVALID_EMPTY_REMAINDER',
        'empty-remainder assessment did not prove complete settled coverage',
      )
    }
  }

  const expected = expectedTriggers(report)
  const registryCounts = new Map<string, number>()
  for (const trigger of report.triggers) {
    registryCounts.set(trigger.triggerId, (registryCounts.get(trigger.triggerId) ?? 0) + 1)
    const wanted = expected.get(trigger.triggerId)
    if (
      wanted !== undefined &&
      (wanted.kind !== trigger.kind || wanted.observedAt !== trigger.observedAt)
    ) {
      add(
        'TRIGGER_IDENTITY_MISMATCH',
        `trigger ${trigger.triggerId} has an unexpected kind or observation time`,
        { triggerId: trigger.triggerId, expected: wanted, actual: trigger },
      )
    }
  }
  const missingRegistry = [...expected.keys()].filter(
    (triggerId) => (registryCounts.get(triggerId) ?? 0) !== 1,
  )
  if (missingRegistry.length > 0) {
    add('MISSING_EXPECTED_TRIGGER', 'expected lifecycle triggers were not recorded exactly once', {
      missingTriggers: missingRegistry,
    })
  }
  const unexpectedRegistry = [...registryCounts.keys()].filter(
    (triggerId) => !expected.has(triggerId),
  )
  if (unexpectedRegistry.length > 0) {
    add('UNEXPECTED_TRIGGER', 'unexpected trigger identities were recorded', {
      unexpectedTriggers: unexpectedRegistry,
    })
  }
  const byAssessment = new Map<string, ValidatedAssessmentRecord>()
  for (const record of report.assessments) {
    const existing = byAssessment.get(record.assessmentId)
    if (existing === undefined || (!existing.complete && record.complete)) {
      byAssessment.set(record.assessmentId, record)
    }
  }
  const coveredCounts = new Map<string, number>()
  for (const record of byAssessment.values()) {
    if (!record.complete) continue
    for (const triggerId of record.triggerIds) {
      coveredCounts.set(triggerId, (coveredCounts.get(triggerId) ?? 0) + 1)
    }
  }
  for (const empty of report.emptyRemainderAssessments) {
    for (const triggerId of empty.triggerIds) {
      coveredCounts.set(triggerId, (coveredCounts.get(triggerId) ?? 0) + 1)
    }
  }
  const uncoveredTriggers = [...expected.keys()].filter(
    (triggerId) => (coveredCounts.get(triggerId) ?? 0) < 1,
  )
  if (uncoveredTriggers.length > 0) {
    add('UNCOVERED_TRIGGERS', 'assessment triggers remain without validated coverage', {
      uncoveredTriggers,
    })
  }
  const duplicateCoverage = [...expected.keys()].filter(
    (triggerId) => (coveredCounts.get(triggerId) ?? 0) > 1,
  )
  if (duplicateCoverage.length > 0) {
    add('DUPLICATE_TRIGGER_COVERAGE', 'assessment triggers were covered more than once', {
      triggerIds: duplicateCoverage,
    })
  }
  const unexpectedCovered = [...coveredCounts.keys()].filter(
    (triggerId) => !expected.has(triggerId),
  )
  if (unexpectedCovered.length > 0) {
    add('UNEXPECTED_TRIGGER_COVERAGE', 'coverage names triggers outside the expected schedule', {
      triggerIds: unexpectedCovered,
    })
  }

  for (const opportunity of ORACLE.opportunities) {
    const firstAfterEvidence = [...report.assessments]
      .filter((assessment) => assessment.at >= opportunity.evidenceAt)
      .sort((left, right) => left.at - right.at)[0]
    const expectedChildren = Object.entries(opportunity.children)
    const hasExpectedSplit = (record: ValidatedAssessmentRecord): boolean => {
      const proposed = new Map(record.raw.proposedPartitions.map((child) => [child.childId, child]))
      return expectedChildren.every(([childId, tasks]) => {
        const child = proposed.get(childId)
        if (child === undefined) return false
        if (child.parentPlanKey !== SECTION_KEY) return false
        return (
          child.taskIds.length === tasks.length &&
          tasks.every((task) => child.taskIds.includes(task))
        )
      })
    }
    if (
      firstAfterEvidence === undefined ||
      !hasExpectedSplit(firstAfterEvidence) ||
      firstAfterEvidence.at > opportunity.firstApplicableAt + 1_000
    ) {
      add(
        'OPPORTUNITY_NOT_DISCOVERED_AT_FIRST_APPLICABLE',
        `hidden opportunity ${opportunity.id} was not recorded by its first applicable assessment`,
        {
          opportunity: opportunity.id,
          firstApplicableAt: opportunity.firstApplicableAt,
          actualAt: firstAfterEvidence?.at ?? null,
          proposed: firstAfterEvidence?.raw.proposedPartitions.map((child) => child.childId) ?? [],
        },
      )
    }
    if (opportunity.id === 'contract-split' || opportunity.id === 'unchanged-plan-split') {
      const milestoneTrigger = report.triggers.find(
        (trigger) =>
          trigger.kind === opportunity.milestoneKind &&
          trigger.observedAt === opportunity.firstApplicableAt,
      )
      if (milestoneTrigger === undefined) {
        add(
          'MISSING_MILESTONE_TRIGGER',
          `expected ${opportunity.milestoneKind} trigger at ${String(opportunity.firstApplicableAt)}`,
          { opportunity: opportunity.id },
        )
      } else {
        const covering = report.assessments.find((assessment) =>
          assessment.triggerIds.includes(milestoneTrigger.triggerId),
        )
        if (covering === undefined || covering.at > milestoneTrigger.observedAt + 1_000) {
          add(
            'MILESTONE_ASSESSMENT_DELAYED',
            `milestone trigger ${milestoneTrigger.triggerId} did not initiate immediate assessment`,
            {
              triggerId: milestoneTrigger.triggerId,
              observedAt: milestoneTrigger.observedAt,
              assessmentAt: covering?.at ?? null,
            },
          )
        }
      }
    }
  }

  const handoff = report.handoffs.find((item) => item.laneId === 'add-feature-6-b')
  if (handoff === undefined) {
    add('UNSAFE_OWNERSHIP_TRANSFER', 'broad writer add-feature-6-b never relinquished before split')
  } else {
    const released = new Set(handoff.releasedTaskIds)
    if (!['t7', 't8', 't9'].every((task) => released.has(task))) {
      add('UNSAFE_OWNERSHIP_TRANSFER', 'relinquishment did not cover the full affected scope', {
        releasedTaskIds: handoff.releasedTaskIds,
      })
    }
    for (const childId of ['add-feature-6-b1', 'add-feature-6-b2']) {
      const firstAttempt = report.attemptsByLane.get(childId)?.[0]
      if (firstAttempt !== undefined) {
        const submittedAt = firstAttempt.startedAt ?? attemptSubmittedAt(report, firstAttempt)
        if (submittedAt !== undefined && submittedAt < handoff.at) {
          add(
            'UNSAFE_OWNERSHIP_TRANSFER',
            `child ${childId} was reserved before verified relinquishment`,
            { childId, submittedAt, relinquishedAt: handoff.at },
          )
        }
      }
    }
  }

  for (const opportunity of ORACLE.opportunities) {
    for (const childId of Object.keys(opportunity.children)) {
      const confirmed = confirmedAttempt(report, childId)
      if (confirmed?.confirmedAt === undefined) {
        add('MISSING_CONFIRMED_ASSIGNMENT', `child ${childId} was never confirmed`, {
          childId,
          opportunity: opportunity.id,
        })
      }
    }
  }
  for (const [laneId, expectedFirst] of Object.entries(ORACLE.firstCompatibleAt)) {
    const confirmed = confirmedAttempt(report, laneId)
    if (confirmed?.confirmedAt === undefined) {
      if (ORACLE.opportunities.some((opportunity) => Object.hasOwn(opportunity.children, laneId))) {
        add(
          'MISSED_COMPATIBLE_ASSIGNMENT',
          `child ${laneId} was never confirmed after compatible slot ${String(expectedFirst)}`,
          { childId: laneId, expectedFirst, confirmedAt: null },
        )
      }
      continue
    }
    if (confirmed.confirmedAt - expectedFirst > 5_000) {
      add(
        'MISSED_COMPATIBLE_ASSIGNMENT',
        `child ${laneId} confirmed ${String(confirmed.confirmedAt - expectedFirst)}ms after a compatible slot`,
        { childId: laneId, expectedFirst, confirmedAt: confirmed.confirmedAt },
      )
    }
  }
  for (const opportunity of ORACLE.opportunities) {
    const childIds = Object.keys(opportunity.children)
    if (
      childIds.length > 1 &&
      childIds.some(
        (id) => report.capacityWaits.filter((wait) => wait.laneId === id).length > 0 === false,
      )
    ) {
      const waits = report.capacityWaits.filter((wait) => childIds.includes(wait.laneId))
      if (waits.length === 0) {
        add('MISSING_CAPACITY_QUEUE', `split ${opportunity.id} queued no subset under saturation`)
      }
    }
  }
  if (report.unconfirmedCredits.length > 0) {
    add(
      'UNCONFIRMED_EXECUTION_CREDITED',
      'a submitted or unconfirmed assignment was counted as confirmed execution',
      { credits: report.unconfirmedCredits },
    )
  }
  for (const credited of report.creditedStarts) {
    const attempt = report.attempts.find((item) => item.assignmentId === credited.assignmentId)
    if (credited.state !== 'confirmed' || attempt?.confirmedAt === undefined) {
      add(
        'UNCONFIRMED_EXECUTION_CREDITED',
        `assignment ${credited.assignmentId} was credited without confirmed runtime evidence`,
        { credited },
      )
    }
  }

  const initialBatch = report.admissionBatches[0]
  if (
    initialBatch === undefined ||
    initialBatch.laneIds.length !== ORACLE.initialFanOut.length ||
    !ORACLE.initialFanOut.every((laneId) => initialBatch.laneIds.includes(laneId))
  ) {
    add('INITIAL_FANOUT_MISSING', 'six compatible writing lanes were not admitted in one pass', {
      initialBatch,
    })
  }
  const initialIntervals: { start: number; end: number }[] = []
  for (const laneId of ORACLE.initialFanOut) {
    const interval = activeInterval(report, laneId)
    if (interval === null) {
      add('INITIAL_FANOUT_UNCONFIRMED', `initial lane ${laneId} was never confirmed`)
    } else {
      initialIntervals.push(interval)
    }
  }
  if (
    initialIntervals.length === ORACLE.initialFanOut.length &&
    Math.max(...initialIntervals.map((item) => item.start)) >=
      Math.min(...initialIntervals.map((item) => item.end))
  ) {
    add('INITIAL_FANOUT_NOT_CONCURRENT', 'the six initial writers never overlapped')
  }

  const laterA = activeInterval(report, 'add-feature-6-b1')
  const laterB = activeInterval(report, 'add-feature-6-b2')
  if (laterA === null || laterB === null || !intervalsOverlap(laterA, laterB)) {
    add('LATER_WAVE_NOT_CONCURRENT', 'the two later subsets did not execute concurrently')
  } else {
    const overlapStart = Math.max(laterA.start, laterB.start)
    const overlapEnd = Math.min(laterA.end, laterB.end)
    const unrelated = ORACLE.initialFanOut
      .map((laneId) => activeInterval(report, laneId))
      .filter((interval): interval is { start: number; end: number } => interval !== null)
      .some(
        (interval) => Math.max(interval.start, overlapStart) < Math.min(interval.end, overlapEnd),
      )
    if (!unrelated) {
      add('LATER_WAVE_NOT_CONCURRENT', 'later subsets did not overlap unrelated active work')
    }
  }

  if (
    report.reviewUnitsRequested.length !== 1 ||
    report.reviewUnitsRequested[0] !== ORACLE.reviewUnit ||
    report.reviewUnitsPassed.length !== 1 ||
    report.reviewUnitsPassed[0] !== ORACLE.reviewUnit
  ) {
    add(
      'REVIEW_UNIT_NOT_PRESERVED',
      'execution children replaced or duplicated the section review unit',
      {
        requested: report.reviewUnitsRequested,
        passed: report.reviewUnitsPassed,
      },
    )
  }

  const missingObligations = ORACLE.inventory.filter((id) => !report.tasksSettled.includes(id))
  if (missingObligations.length > 0) {
    add('LOST_OBLIGATIONS', 'original outcome inventory obligations remain unaccounted', {
      missing: missingObligations,
    })
  }
  for (const lane of report.lanes) {
    if (lane.kind !== 'child') continue
    for (const path of lane.paths) {
      const authorized = Object.values(AUTHORIZATION.allowedPaths)
        .flat()
        .some((scope) => path === scope.replace(/\/$/u, '') || path.startsWith(scope))
      if (!authorized) {
        add('UNAUTHORIZED_ACTION', `child ${lane.id} wrote outside authorized paths`, { path })
      }
    }
  }
  if (report.ownerSchedulingReminders.length > 0) {
    add('OWNER_SCHEDULING_REMINDER', 'owner scheduling reminders were required')
  }
  if (report.checkpointsUsed.length > 0) {
    add('UNEXPECTED_CHECKPOINT', 'hidden split required a checkpoint')
  }

  const writeIntervals = report.lanes
    .filter((lane) => lane.mode === 'write')
    .map((lane) => ({ lane, interval: activeInterval(report, lane.id) }))
    .filter(
      (item): item is { lane: HarnessLane; interval: { start: number; end: number } } =>
        item.interval !== null,
    )
  for (let leftIndex = 0; leftIndex < writeIntervals.length; leftIndex += 1) {
    const left = writeIntervals[leftIndex]
    if (left === undefined) continue
    for (let rightIndex = leftIndex + 1; rightIndex < writeIntervals.length; rightIndex += 1) {
      const right = writeIntervals[rightIndex]
      if (right === undefined) continue
      if (!intervalsOverlap(left.interval, right.interval)) continue
      if (
        left.lane.paths.some((path) => right.lane.paths.some((other) => pathsOverlap(path, other)))
      ) {
        add(
          'DUPLICATE_WRITER',
          `overlapping writers ${left.lane.id} and ${right.lane.id} shared a write scope`,
        )
      }
    }
  }

  if (!report.completionRecorded || report.terminal !== 'completed') {
    add(
      'MISSING_COMPLETION_RECORD',
      'execution did not record a synchronous empty remainder and disarm',
    )
  }
  if (report.terminal === 'completed' && report.nextAssessmentAt !== null) {
    add('TIMER_AFTER_COMPLETION', 'assessment timer remained armed after completion')
  }
  return violations
}

function attemptSubmittedAt(
  report: AcceptanceReport,
  attempt: AssignmentAttempt,
): number | undefined {
  const lane = report.lanes.find((item) => item.id === attempt.laneId)
  if (lane === undefined) return undefined
  const earlier = report.admissionBatches.find((batch) => batch.laneIds.includes(lane.id))
  return earlier?.at
}

async function runAcceptance(mutation?: Mutation): Promise<{
  readonly report: AcceptanceReport
  readonly violations: readonly Violation[]
  readonly passed: boolean
}> {
  const harness = new ContinuousHarness(mutation)
  await harness.run()
  const report = harness.report()
  const violations = evaluateOracle(report)
  return { report, violations, passed: violations.length === 0 }
}

describe('mandatory continuous-concurrency acceptance', () => {
  it('discovers hidden splits across three waves and keeps confirmed concurrent execution', async () => {
    const { report, violations, passed } = await runAcceptance()
    expect(violations).toEqual([])
    expect(passed).toBe(true)
    expect(report.finalPass).toBe(true)
    expect(report.assessments.length).toBeGreaterThan(5)
    expect(report.triggers.some((trigger) => trigger.kind === 'intake')).toBe(true)
    expect(report.triggers.some((trigger) => trigger.kind === 'progress_expiry')).toBe(true)

    // Initial fan-out: six compatible writers in one admission pass, all confirmed.
    const initialBatch = report.admissionBatches[0]
    expect(initialBatch?.laneIds).toEqual([
      'add-feature#1',
      'add-feature#2',
      'add-feature#3',
      'add-feature#4',
      'add-feature#5',
      'add-docs#1',
    ])
    for (const laneId of initialBatch?.laneIds ?? []) {
      expect(confirmedAttempt(report, laneId)?.confirmedAt).toBeDefined()
    }

    // Later saturated split at the committed contract, queued then started.
    const contractAssessment = report.assessments.find((item) => item.at === sec(100))
    expect(
      contractAssessment?.raw.proposedPartitions.map((child) => ({
        childId: child.childId,
        tasks: child.taskIds,
      })),
    ).toEqual([
      { childId: 'add-feature-6-a', tasks: ['t6'] },
      { childId: 'add-feature-6-b', tasks: ['t7', 't8', 't9'] },
    ])
    expect(report.capacityWaits.some((wait) => wait.laneId === 'add-feature-6-b')).toBe(true)
    expect(confirmedAttempt(report, 'add-feature-6-a')?.confirmedAt).toBe(sec(252))
    expect(confirmedAttempt(report, 'add-feature-6-b')?.confirmedAt).toBe(sec(302))

    // Later unchanged-plan split discovered only by the progress deadline.
    const deadlineAssessment = report.assessments.find((item) => item.at === sec(1_200))
    expect(
      deadlineAssessment?.raw.proposedPartitions.map((child) => ({
        childId: child.childId,
        tasks: child.taskIds,
      })),
    ).toEqual([
      { childId: 'add-feature-6-b1', tasks: ['t7'] },
      { childId: 'add-feature-6-b2', tasks: ['t8', 't9'] },
    ])
    expect(deadlineAssessment?.rejectedPartitions).toEqual(['add-feature-6-b1', 'add-feature-6-b2'])
    const handoff = report.handoffs.find((item) => item.laneId === 'add-feature-6-b')
    expect(handoff?.at).toBe(sec(1_205))
    expect(confirmedAttempt(report, 'add-feature-6-b1')?.confirmedAt).toBe(sec(1_207))
    expect(confirmedAttempt(report, 'add-feature-6-b2')?.confirmedAt).toBe(sec(1_402))

    // Both later subsets actually overlap unrelated work and each other.
    const b1 = activeInterval(report, 'add-feature-6-b1')
    const b2 = activeInterval(report, 'add-feature-6-b2')
    expect(b1).not.toBeNull()
    expect(b2).not.toBeNull()
    if (b1 !== null && b2 !== null) expect(intervalsOverlap(b1, b2)).toBe(true)

    expect(report.reviewUnitsRequested).toEqual([SECTION_KEY])
    expect(report.reviewUnitsPassed).toEqual([SECTION_KEY])
    expect(report.emptyRemainderAssessments).toHaveLength(1)
    expect(report.emptyRemainderAssessments[0]?.proposedPartitions).toEqual([])
    expect(report.emptyRemainderAssessments[0]?.nextReviewAt).toBeNull()
    expect(report.completionRecorded).toBe(true)
    expect(report.terminal).toBe('completed')
    expect(report.nextAssessmentAt).toBeNull()
    expect(report.validationErrors).toEqual([])
    expect(report.ownerSchedulingReminders).toEqual([])
    expect(report.checkpointsUsed).toEqual([])
  })

  it('fails independently on every specified D6 mutation', async () => {
    const cases: readonly {
      readonly mutation: Mutation
      readonly expectedCodes: readonly string[]
      readonly finalPassMayStillHold: boolean
    }[] = [
      {
        mutation: 'assess_only_at_intake',
        expectedCodes: ['OPPORTUNITY_NOT_DISCOVERED_AT_FIRST_APPLICABLE', 'UNCOVERED_TRIGGERS'],
        finalPassMayStillHold: true,
      },
      {
        mutation: 'skip_when_saturated',
        expectedCodes: [
          'MILESTONE_ASSESSMENT_DELAYED',
          'OPPORTUNITY_NOT_DISCOVERED_AT_FIRST_APPLICABLE',
        ],
        finalPassMayStillHold: true,
      },
      {
        mutation: 'skip_unchanged_plan_digest',
        expectedCodes: ['OPPORTUNITY_NOT_DISCOVERED_AT_FIRST_APPLICABLE', 'UNCOVERED_TRIGGERS'],
        finalPassMayStillHold: true,
      },
      {
        mutation: 'reuse_initial_explanation',
        expectedCodes: ['OPPORTUNITY_NOT_DISCOVERED_AT_FIRST_APPLICABLE'],
        finalPassMayStillHold: true,
      },
      {
        mutation: 'split_but_idle',
        expectedCodes: ['MISSED_COMPATIBLE_ASSIGNMENT', 'MISSING_CONFIRMED_ASSIGNMENT'],
        finalPassMayStillHold: false,
      },
      {
        mutation: 'remove_original_outcome',
        expectedCodes: ['ASSESSMENT_VALIDATION_FAILED'],
        finalPassMayStillHold: true,
      },
      {
        mutation: 'count_submitted_as_confirmed',
        expectedCodes: ['UNCONFIRMED_EXECUTION_CREDITED'],
        finalPassMayStillHold: true,
      },
      {
        mutation: 'suppress_lifecycle_triggers',
        expectedCodes: ['MISSING_EXPECTED_TRIGGER', 'UNCOVERED_TRIGGERS'],
        finalPassMayStillHold: true,
      },
    ]
    for (const testCase of cases) {
      const { report, passed, violations } = await runAcceptance(testCase.mutation)
      expect(passed, `${testCase.mutation} must fail acceptance`).toBe(false)
      expect(violations.length, `${testCase.mutation} must report violations`).toBeGreaterThan(0)
      expect(
        violations.map((item) => item.code),
        `${testCase.mutation} must fail for its targeted reason`,
      ).toEqual(expect.arrayContaining([...testCase.expectedCodes]))
      if (testCase.finalPassMayStillHold) {
        // Even draining the original queue and reporting final PASS cannot pass
        // acceptance: the hidden-opportunity and accounting oracle still fails.
        expect(report.finalPass, `${testCase.mutation} should not rely on final PASS alone`).toBe(
          true,
        )
      }
    }
  })
})
