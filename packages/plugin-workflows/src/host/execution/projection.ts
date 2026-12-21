import { redactPayload, redactPrivatePaths, redactText } from '../redact.js'
import type {
  AssessmentResult,
  AssessmentTrigger,
  AssignmentAttempt,
  BottleneckRecord,
  CapacityWait,
  ChangeLeadAssignment,
  CoverageReference,
  DeliveryMilestone,
  ExecutionLane,
  ExecutionRegistryState,
  ExecutionState,
  ExecutionSummary,
  LaneMode,
  LaneState,
  SessionReviewAction,
  SessionReviewActionKind,
  SessionReviewDelegationPolicy,
  SessionReviewDelegationSource,
  SessionReviewDelivery,
  SessionReviewFinding,
  SessionReviewObligation,
  SessionReviewObservedSession,
  SessionReviewOutcomeState,
  SessionReviewRecord,
  SessionReviewRedFlag,
  SessionReviewRedFlagKind,
  SessionReviewRegistryState,
  SessionReviewRemedyOutcome,
  SessionReviewRole,
  SessionReviewSessionStatus,
  SessionReviewSeverity,
  SessionReviewStatus,
  SessionReviewTriggerCause,
  SessionReviewUsage,
  SessionReviewUsageBucket,
} from './contracts.js'
import { changeDependencyBlockers } from './dependencies.js'
import { computeSchedulingCapacity, type SchedulerEnvironment } from './scheduler.js'

/**
 * Read-only projection of the continuous execution registry. The projection
 * is a pure function: it never writes registry state, starts a worker, or
 * schedules an assessment. Foreign workspaces contribute aggregate pressure
 * only and every rendered string is redacted and bounded.
 */

export const EXECUTION_PROJECTION_LIMITS = {
  executions: 20,
  outcomes: 50,
  units: 100,
  lanes: 200,
  triggers: 100,
  assessments: 20,
  partitions: 100,
  constraints: 50,
  bottlenecks: 100,
  waits: 100,
  obligations: 100,
  decisions: 50,
  reviews: 100,
  integration: 50,
  sessionReviews: 50,
  sessionRedFlags: 100,
  sessionFindings: 100,
  sessionActions: 100,
  sessionRemedyOutcomes: 100,
  stringList: 100,
  text: 240,
  identity: 120,
} as const

const TRIGGER_COVERAGE_WINDOW_MS = 60_000
const TERMINAL_DISARMED_STATES = new Set<ExecutionState>([
  'stopping',
  'stopped',
  'completed',
  'failed',
])
const WRITING_OCCUPYING_STATES = new Set<LaneState>([
  'reserved',
  'preparing',
  'starting',
  'running',
  'recovering',
])
const ASSESSMENT_TIMER_REASONS = new Set(['owner_decision', 'external_wait'] as const)

export interface ProjectedList<T> {
  readonly items: readonly T[]
  readonly total: number
  readonly truncated: boolean
}

export interface ExecutionOutcomeView {
  readonly id: string
  readonly description: string
}

export interface ExecutionUnitView {
  readonly id: string
  readonly change?: string
  readonly tasks: readonly string[]
  readonly paths: readonly string[]
}

export interface OutcomeCoverageView {
  readonly id: string
  readonly description: string
  readonly laneIds: ProjectedList<string>
  readonly assessed: boolean
}

export interface UnitCoverageView {
  readonly id: string
  readonly change?: string
  readonly tasks: readonly string[]
  readonly paths: readonly string[]
  readonly laneIds: ProjectedList<string>
  readonly coveredTasks: ProjectedList<string>
  readonly uncoveredTasks: ProjectedList<string>
  readonly state: 'covered' | 'partial' | 'uncovered'
  readonly assessed: boolean
}

export interface ScopeCoverageView {
  readonly status: 'complete' | 'partial' | 'unknown'
  readonly outcomes: ProjectedList<OutcomeCoverageView>
  readonly units: ProjectedList<UnitCoverageView>
  readonly counts: {
    readonly outcomes: number
    readonly units: number
    readonly tasks: number
    readonly coveredTasks: number
    readonly uncoveredTasks: number
    readonly coveredObligations: number
    readonly uncoveredObligations: number
  }
  readonly coveredObligations: readonly string[]
  readonly uncoveredObligations: readonly string[]
  readonly lastValidatedAssessmentId?: string
  readonly lastValidatedAt?: number
  readonly missing: readonly string[]
}

export interface LaneAssignmentView {
  readonly method: 'fresh_activation' | 'resident_continuation' | 'cold_resume' | 'unassigned'
  readonly kind?: AssignmentAttempt['kind']
  readonly state?: AssignmentAttempt['attemptState']
  readonly confirmed: boolean
  readonly tag?: string
  readonly root?: string
  readonly childId?: string
  readonly runId?: string
  readonly failure?: string
}

export interface LaneChildView {
  readonly childId: string
  readonly parentPlanKey: string
  readonly partitionRevision: number
  readonly taskIds: readonly string[]
  readonly deliverableSubsets: readonly string[]
  readonly paths: readonly string[]
  readonly mode: LaneMode
  readonly fingerprint?: string
}

export interface LaneView {
  readonly id: string
  readonly unitId: string
  readonly kind: ExecutionLane['kind']
  readonly state: LaneState
  readonly mode: LaneMode
  readonly owner?: string
  readonly taskCoverage: readonly string[]
  readonly paths: readonly string[]
  readonly dependencies: readonly string[]
  readonly worktree?: string
  readonly branch?: string
  readonly baseRevision?: string
  readonly child?: LaneChildView
  readonly assignment: LaneAssignmentView
}

export interface CapacityWaitView {
  readonly laneId: string
  readonly requiredResource: CapacityWait['requiredResource']
  readonly effectiveLimit: number
  readonly firstWaitingAt: number
  readonly waitedMs: number | null
  readonly releaseCondition?: string
  readonly queuePosition: number
  readonly occupyingReservationCount: number
  readonly foreignReservationCount: number
  readonly occupyingReservationIds: readonly string[]
}

export interface LimitingDependencyView {
  readonly laneId: string
  readonly dependency: string
  readonly state: 'pending' | 'unknown' | 'satisfied'
  readonly dependencyLaneState?: LaneState
  readonly reason?: string
  readonly releaseCondition?: string
}

export interface ConstraintView {
  readonly obligationId: string
  readonly reason: string
  readonly releaseCondition: string
}

export interface PartitionView {
  readonly childId: string
  readonly parentPlanKey: string
  readonly partitionRevision: number
  readonly taskIds: readonly string[]
  readonly deliverableSubsets: readonly string[]
  readonly paths: readonly string[]
  readonly mode: LaneMode
  readonly status: 'proposed' | 'accepted' | 'queued' | 'active' | 'completed' | 'rejected'
  readonly laneId?: string
  readonly laneState?: LaneState
}

export interface RemedyView {
  readonly attempted: readonly string[]
  readonly expectedReleaseCondition: string
  readonly observedOutcome?: string
  readonly status: 'pending' | 'observed'
}

export interface BottleneckView {
  readonly id: string
  readonly cause: string
  readonly affectedLanes: readonly string[]
  readonly firstObservedAt: number | null
  readonly lastProgressAt?: number
  readonly ageMs: number | null
  readonly owner: string
  readonly remedies: RemedyView
  readonly nextReviewAt: number | null
  readonly reviewOverdue: boolean
}

export interface AssessmentView {
  readonly assessmentId: string
  readonly triggerIds: readonly string[]
  readonly scopeRevision: number
  readonly inputDigest?: string
  readonly coveredObligations: readonly string[]
  readonly coveredObligationCount: number
  readonly uncoveredObligations: readonly string[]
  readonly uncoveredObligationCount: number
  readonly proposedPartitions: ProjectedList<PartitionView>
  readonly retainedConstraints: ProjectedList<ConstraintView>
  readonly alternatives: readonly string[]
  readonly actions: readonly string[]
  readonly releaseConditions: readonly string[]
  readonly nextReviewAt: number | null
  readonly suspension?: 'owner_decision' | 'external_wait'
}

export interface AssessmentRouteView {
  readonly provider: string | null
  readonly model: string | null
  readonly reasoningEffort: string | null
  readonly status: 'available' | 'unavailable' | 'unknown'
  readonly reason?: string
  readonly recovery?: string
}

export interface UsageCauseView {
  readonly runs: number | null
  readonly inputTokens: number | null
  readonly outputTokens: number | null
  readonly unknownUsage: boolean
}

export interface AssessmentUsageView {
  readonly timer: UsageCauseView
  readonly events: UsageCauseView
  readonly unknownUsage: boolean
}

export interface AssessmentTimerView {
  readonly state: 'armed' | 'suspended' | 'disarmed'
  readonly intervalSeconds: number | null
  readonly nextAssessmentAt: number | null
  readonly deadlineKnown: boolean
  readonly overdue: boolean
  readonly reason?: 'owner_decision' | 'external_wait'
  readonly releaseCondition?: string
}

export interface TriggerFreshnessView {
  readonly triggerId: string
  readonly kind: AssessmentTrigger['kind']
  readonly observedAt: number | null
  readonly scopeRevision: number
  readonly ageMs: number | null
  readonly dueAt: number | null
  readonly status: 'pending' | 'validated' | 'overdue'
  readonly coveredByAssessmentId?: string
  readonly overdue: boolean
}

export interface ExecutionAssessmentsView {
  readonly status: 'pending' | 'validated' | 'overdue' | 'unavailable'
  readonly timer: AssessmentTimerView
  readonly route: AssessmentRouteView
  readonly usage: AssessmentUsageView
  readonly triggers: ProjectedList<TriggerFreshnessView>
  readonly history: ProjectedList<AssessmentView>
  readonly lastAssessment?: AssessmentView
  readonly lastValidatedAssessmentId?: string
  readonly lastValidatedAt?: number
  readonly oldestUncoveredAt?: number
  readonly oldestUncoveredAgeMs?: number
  readonly overdueByMs?: number
  readonly gaps: {
    readonly covered: number
    readonly uncovered: number
    readonly uncoveredObligations: readonly string[]
    readonly missing: readonly string[]
  }
}

export interface LeadObligationView {
  readonly id: string
  readonly executionId?: string
  readonly kind?: string
  readonly action: string
  readonly state: 'pending' | 'delivered' | 'completed' | 'blocked' | 'unknown'
  readonly reason?: string
  readonly dueAt?: number
  readonly overdue: boolean
  readonly recheckAt?: number
  readonly recheckCondition?: string
  readonly continuationAvailable: boolean | null
  readonly continuationReason?: string
}

export interface PendingDecisionView {
  readonly id: string
  readonly executionId?: string
  readonly question: string
  readonly reason?: string
  readonly requestedAt?: number
  readonly ageMs: number | null
  readonly releaseCondition?: string
  readonly overdue: boolean
}

export interface ReviewStageView {
  readonly unitId: string
  readonly executionId?: string
  readonly reviewId?: string
  readonly stage: 'eligible' | 'admitted' | 'provider_attempt' | 'activated' | 'settled' | 'unknown'
  readonly admission: {
    readonly status: 'waiting' | 'admitted' | 'unknown'
    readonly at?: number
    readonly latencyMs?: number
  }
  readonly runtimeActivation: {
    readonly status: 'not_started' | 'attempted' | 'waiting' | 'activated' | 'rejected' | 'unknown'
    readonly at?: number
    readonly latencyMs?: number
    readonly reason?: string
  }
  readonly waitingForRuntime: boolean
  readonly providerAttempted: boolean
  readonly retries: number | null
  readonly verdict?: string
}

export interface IntegrationActivityView {
  readonly id: string
  readonly executionId?: string
  readonly unitId?: string
  readonly target?: string
  readonly state: 'waiting' | 'in_progress' | 'completed' | 'blocked' | 'unknown'
  readonly receivedAt?: number
  readonly startedAt?: number
  readonly completedAt?: number
  readonly reason?: string
}

export interface SessionReviewObligationView {
  readonly id: string
  readonly sessionId?: string
  readonly description: string
  readonly status: 'open' | 'completed'
  readonly source: 'owner_request' | 'plan' | 'review' | 'observed'
  readonly observedAt: number
  readonly updatedAt: number
  readonly completedAt?: number
  readonly owner?: string
  readonly nextAction?: string
  readonly requiresOwnerDecision?: boolean
  readonly evidence: readonly string[]
}

export interface SessionReviewRedFlagView {
  readonly id: string
  readonly kind: SessionReviewRedFlagKind | 'unknown'
  readonly severity: SessionReviewSeverity
  readonly subject: string
  readonly summary: string
  readonly evidence: readonly string[]
  readonly firstSeenAt: number
  readonly lastSeenAt: number
  readonly suggestedOwner?: string
  readonly suggestedAction?: string
  readonly fingerprint?: string
  readonly active: boolean
}

export interface SessionReviewFindingView {
  readonly id: string
  readonly severity: SessionReviewSeverity
  readonly title: string
  readonly description: string
  readonly evidence: readonly string[]
  readonly obligationId?: string
  readonly bottleneckId?: string
  readonly owner?: string
  readonly suggestedAction?: string
}

export interface SessionReviewActionView {
  readonly id: string
  readonly kind: SessionReviewActionKind | 'unknown'
  readonly delivery: SessionReviewDelivery | 'unknown'
  readonly description: string
  readonly reason?: string
  readonly owner: string
  readonly status: SessionReviewAction['status']
  readonly obligationId?: string
  readonly bottleneckId?: string
  readonly laneId?: string
  readonly expectedEffect?: string
  readonly verificationCriterion?: string
  readonly blockedReason?: string
  readonly createdAt: number
  readonly executedAt?: number
}

export interface SessionReviewRemedyOutcomeView {
  readonly bottleneckId: string
  readonly actionId?: string
  readonly outcome: SessionReviewOutcomeState | 'unknown'
  readonly observedAt: number
  readonly evidence: string
}

export interface SessionReviewUsageView {
  readonly timer: UsageCauseView
  readonly events: UsageCauseView
  readonly retries: number | null
  readonly unknownUsage: boolean
}

export interface SessionReviewView {
  readonly reviewId: string
  readonly rootSessionId: string
  readonly cause: SessionReviewTriggerCause
  readonly status: SessionReviewStatus
  readonly capturedAt: number
  readonly validatedAt?: number
  readonly nextReviewAt: number | null
  readonly overdueSince?: number
  readonly overdueCause?: string
  readonly routeKind?: 'flash_subagent' | 'lead_read_only'
  readonly provider?: string
  readonly model?: string
  readonly attempts: number
  readonly retries: number
  readonly coveredSessionIds: readonly string[]
  readonly coveredObligations: readonly string[]
  readonly uncoveredObligations: readonly string[]
  readonly coveredObligationCount: number
  readonly uncoveredObligationCount: number
  readonly missingObligations: ProjectedList<SessionReviewObligationView>
  readonly redFlags: ProjectedList<SessionReviewRedFlagView>
  readonly findings: ProjectedList<SessionReviewFindingView>
  readonly actions: ProjectedList<SessionReviewActionView>
  readonly remedyOutcomes: ProjectedList<SessionReviewRemedyOutcomeView>
  readonly usage: SessionReviewUsageView
  readonly summary?: string
  readonly error?: string
  readonly capabilityGap?: string
}

export interface SessionReviewSessionView {
  readonly sessionId: string
  readonly rootSessionId: string
  readonly parentSessionId?: string
  readonly role: SessionReviewRole
  readonly status: SessionReviewSessionStatus
  readonly reviewState: SessionReviewStatus
  readonly activeMs: number
  readonly nextDueActiveMs: number
  readonly remainingActiveMs: number
  readonly nextDueAt: number | null
  readonly nextReviewAt: number | null
  readonly lastAccountedAt: number
  readonly due: boolean
  readonly dueSince?: number
  readonly pauseReason?: SessionReviewObservedSession['pauseReason']
  readonly childDelegation: SessionReviewDelegationPolicy
  readonly delegationSource: SessionReviewDelegationSource
  readonly firstSeenAt: number
  readonly updatedAt: number
  readonly stoppedAt?: number
  readonly completedAt?: number
  readonly lastProgressAt?: number
  readonly lastMilestoneAt?: number
  readonly lastReviewAt?: number
  readonly lastActivityKind?: string
  readonly obligations: ProjectedList<SessionReviewObligationView>
  readonly coveredObligations: readonly string[]
  readonly uncoveredObligations: readonly string[]
  readonly redFlags: ProjectedList<SessionReviewRedFlagView>
  readonly findings: ProjectedList<SessionReviewFindingView>
  readonly actions: ProjectedList<SessionReviewActionView>
  readonly remedyOutcomes: ProjectedList<SessionReviewRemedyOutcomeView>
  readonly usage: SessionReviewUsageView
  readonly latestReview?: SessionReviewView
}

export interface SessionReviewsTotals {
  readonly sessions: number
  readonly reviews: number
  readonly obligations: number
  readonly coveredObligations: number
  readonly uncoveredObligations: number
  readonly redFlags: number
  readonly activeRedFlags: number
  readonly findings: number
  readonly actions: number
  readonly remedyOutcomes: number
}

export interface SessionReviewsView {
  readonly generatedAt: number
  readonly sessions: ProjectedList<SessionReviewSessionView>
  readonly reviews: ProjectedList<SessionReviewView>
  readonly totals: SessionReviewsTotals
}

export interface ExecutionView {
  readonly executionId: string
  readonly rootSessionId: string
  readonly startedAt?: number
  readonly endedAt?: number
  readonly state: ExecutionState
  readonly completion: ExecutionSummary['completion']
  readonly parallel: boolean
  readonly scopeRevision: number
  readonly generation: number
  readonly cancellationGeneration: number
  readonly writingLimit: number
  readonly maxWriteLanes: number
  readonly outcomes: ProjectedList<ExecutionOutcomeView>
  readonly units: ProjectedList<ExecutionUnitView>
  readonly coverage: ScopeCoverageView
  readonly lanes: ProjectedList<LaneView>
  readonly queue: ProjectedList<CapacityWaitView>
  readonly limitingDependencies: ProjectedList<LimitingDependencyView>
  readonly bottlenecks: ProjectedList<BottleneckView>
  readonly assessments: ExecutionAssessmentsView
  readonly leadObligations: ProjectedList<LeadObligationView>
  readonly decisions: ProjectedList<PendingDecisionView>
  readonly reviews: ProjectedList<ReviewStageView>
  readonly integration: ProjectedList<IntegrationActivityView>
}

export interface RepositoryCapacityView {
  readonly limit: number | null
  readonly maxWriteLanes: number | null
  readonly ownOccupied: number
  readonly foreignOccupied: number | null
  readonly totalOccupied: number | null
  readonly headroom: number | null
  readonly unknown: boolean
}

export interface RuntimeCapacityView {
  readonly limit: number | null
  readonly occupied: number | null
  readonly pending: number | null
  readonly foreignOccupied: number | null
  readonly assessmentOccupants: number | null
  readonly reviewOccupants: number | null
  readonly reservedAssessment: number | null
  readonly reservedReview: number | null
  readonly headroom: number | null
  readonly unknown: boolean
}

export interface ExecutionCapacityView {
  readonly repository: RepositoryCapacityView
  readonly runtime: RuntimeCapacityView
  readonly coverageReference?: CoverageReference
}

export interface ForeignPressureView {
  readonly executionCount: number | null
  readonly writingOccupied: number | null
  readonly runtimeOccupied: number | null
  readonly queued: number | null
  readonly blocked: number | null
}

export interface ExecutionProjection {
  readonly availability: 'available' | 'unavailable'
  readonly reason?: string
  readonly generatedAt: number
  readonly executions: ProjectedList<ExecutionView>
  readonly workspace: WorkspaceObservationsView
  readonly capacity: ExecutionCapacityView
  readonly foreignPressure: ForeignPressureView
  readonly changePortfolio?: ChangePortfolioView
  readonly sessionReviews?: SessionReviewsView
}

export interface ChangePortfolioEntryView {
  readonly change: string
  readonly phase: ChangeLeadAssignment['phase']
  readonly state: 'active' | 'waiting' | 'blocked' | 'delivered'
  readonly accountableLead?: string
  readonly assignmentId: string
  readonly generation: number
  readonly milestone: DeliveryMilestone
  readonly preparedForVerification: boolean
  readonly readyForMerge: boolean
  readonly merged: boolean
  readonly reviewState?: string
  readonly unmetDependency?: string
  readonly nextAction?: string
  readonly outstandingObligations: readonly string[]
  readonly outstandingCount: number
}

export interface ChangePortfolioView {
  readonly generatedAt: number
  readonly totalChanges: number
  readonly progress: {
    readonly delivered: number
    readonly merged: number
    readonly readyForMerge: number
    readonly preparedForVerification: number
    readonly active: number
    readonly waiting: number
    readonly blocked: number
    readonly outstandingObligations: number
  }
  readonly complete: boolean
  readonly changes: ProjectedList<ChangePortfolioEntryView>
  readonly offset: number
  readonly limit: number
  readonly nextOffset?: number
}

export interface ChangePortfolioOptions {
  readonly now: number
  readonly workspaceId?: string
  /** Authorized root execution ids for the requesting worktree; isolates neighboring worktrees. */
  readonly authorizedExecutionIds?: ReadonlySet<string>
  /** Changes authorized for the requesting execution; missing assignments stay unresolved. */
  readonly authorizedChanges?: readonly string[]
  readonly limit?: number
  readonly offset?: number
  readonly change?: string
  readonly dependencyBlockers?: Readonly<Record<string, string>>
}

function portfolioBoundaryOf(
  state: ExecutionRegistryState,
  assignment: ChangeLeadAssignment,
): 'implement' | 'archive' | 'integrate' {
  const summary = state.executions[assignment.rootExecutionId]
  const authorization =
    summary === undefined ? undefined : state.authorizations[summary.authorizationId]
  return authorization?.completion ?? summary?.completion ?? 'integrate'
}

function portfolioBoundarySatisfied(
  assignment: ChangeLeadAssignment,
  boundary: 'implement' | 'archive' | 'integrate',
): boolean {
  const delivery = assignment.delivery
  if (assignment.obligations.length > 0 || delivery.outstanding.length > 0) return false
  if (boundary === 'integrate') {
    return (
      assignment.state === 'delivered' &&
      delivery.milestone === 'merged' &&
      delivery.mergedRevision !== undefined
    )
  }
  if (boundary === 'archive') {
    return (
      assignment.state !== 'stopped' &&
      assignment.state !== 'suspended' &&
      assignment.state !== 'replaced' &&
      delivery.archivedRevision !== undefined &&
      (delivery.milestone === 'ready_for_merge' ||
        delivery.milestone === 'merged' ||
        assignment.state === 'delivered')
    )
  }
  return (
    assignment.state !== 'stopped' &&
    assignment.state !== 'suspended' &&
    assignment.state !== 'replaced' &&
    delivery.implementationRevision !== undefined &&
    (delivery.verificationRevision !== undefined || delivery.verificationInputDigest !== undefined)
  )
}

const CHANGE_PORTFOLIO_DEFAULT_LIMIT = 10
const CHANGE_PORTFOLIO_MAX_LIMIT = 50

/** Bounded portfolio projection over persisted logical Change Lead assignments. */
export function projectChangePortfolio(
  state: ExecutionRegistryState,
  options: ChangePortfolioOptions,
): ChangePortfolioView {
  const workspaceExecutionIds =
    options.workspaceId === undefined
      ? undefined
      : new Set(
          Object.values(state.executions)
            .filter((execution) => execution.workspaceId === options.workspaceId)
            .map((execution) => execution.executionId),
        )
  const allAssignments = Object.values(state.changeLeads ?? {}).filter((assignment) => {
    if (options.authorizedExecutionIds !== undefined) {
      return options.authorizedExecutionIds.has(assignment.rootExecutionId)
    }
    if (workspaceExecutionIds === undefined) return true
    if (workspaceExecutionIds.size > 0) return workspaceExecutionIds.has(assignment.rootExecutionId)
    return assignment.rootSessionId === options.workspaceId
  })
  const authorizedChanges = [...new Set(options.authorizedChanges ?? [])].sort(compareText)
  const assignedChanges = new Set(allAssignments.map((assignment) => assignment.change))
  const missingChanges = authorizedChanges.filter((change) => !assignedChanges.has(change))
  const dependencyBlockers = options.dependencyBlockers ?? changeDependencyBlockers(state)
  const filtered =
    options.change === undefined
      ? allAssignments
      : allAssignments.filter((assignment) => assignment.change === options.change)
  const sorted = [...filtered].sort((left, right) => compareText(left.change, right.change))
  const filteredMissing =
    options.change === undefined
      ? missingChanges
      : missingChanges.filter((change) => change === options.change)
  const limit =
    options.limit !== undefined && Number.isSafeInteger(options.limit) && options.limit > 0
      ? Math.min(options.limit, CHANGE_PORTFOLIO_MAX_LIMIT)
      : CHANGE_PORTFOLIO_DEFAULT_LIMIT
  const offset =
    options.offset !== undefined && Number.isSafeInteger(options.offset) && options.offset >= 0
      ? options.offset
      : 0
  const rows: Array<
    | { readonly kind: 'assignment'; readonly assignment: ChangeLeadAssignment }
    | { readonly kind: 'missing'; readonly change: string }
  > = [
    ...sorted.map((assignment) => ({ kind: 'assignment' as const, assignment })),
    ...filteredMissing.map((change) => ({ kind: 'missing' as const, change })),
  ].sort((left, right) =>
    compareText(
      left.kind === 'assignment' ? left.assignment.change : left.change,
      right.kind === 'assignment' ? right.assignment.change : right.change,
    ),
  )
  const entries = rows.slice(offset, offset + limit).map((row): ChangePortfolioEntryView => {
    if (row.kind === 'missing') {
      return {
        change: safeIdentity(row.change) ?? '',
        phase: 'planned',
        state: 'blocked',
        assignmentId: `unassigned:${row.change}`,
        generation: 0,
        milestone: 'implementing',
        preparedForVerification: false,
        readyForMerge: false,
        merged: false,
        nextAction: 'assign an accountable Change Lead',
        outstandingObligations: ['assignment:missing'],
        outstandingCount: 1,
      }
    }
    const assignment = row.assignment
    const outstanding = [
      ...new Set([...assignment.obligations, ...assignment.delivery.outstanding]),
    ].sort(compareText)
    const dependency = dependencyBlockers[assignment.change]
    const boundary = portfolioBoundaryOf(state, assignment)
    const boundaryDone = portfolioBoundarySatisfied(assignment, boundary)
    const derivedState: ChangePortfolioEntryView['state'] =
      boundaryDone || assignment.state === 'delivered' || assignment.delivery.milestone === 'merged'
        ? 'delivered'
        : assignment.state === 'parked'
          ? 'waiting'
          : assignment.state === 'suspended' ||
              assignment.state === 'stopped' ||
              assignment.state === 'replaced'
            ? 'blocked'
            : 'active'
    const reviewState = outstanding.some((entry) => entry.startsWith('review:'))
      ? 'pending'
      : assignment.phase === 'reviewing'
        ? 'reviewing'
        : undefined
    const nextAction =
      derivedState === 'delivered'
        ? undefined
        : dependency !== undefined
          ? `unmet dependency: ${dependency}`
          : outstanding[0] !== undefined
            ? `resolve obligation: ${outstanding[0]}`
            : assignment.state === 'parked'
              ? 'resume the Change Lead session'
              : assignment.state === 'suspended' || assignment.state === 'stopped'
                ? 'renewed owner authorization required to resume'
                : assignment.delivery.milestone === 'prepared_for_verification'
                  ? 'shared full verification batch pending'
                  : assignment.delivery.milestone === 'ready_for_merge'
                    ? 'root integration verification'
                    : undefined
    return {
      change: safeIdentity(assignment.change) ?? '',
      phase: assignment.phase,
      state: derivedState,
      ...(assignment.leadSessionId === undefined
        ? {}
        : { accountableLead: safeIdentity(assignment.leadSessionId) }),
      assignmentId: safeIdentity(assignment.assignmentId) ?? '',
      generation: assignment.generation,
      milestone: assignment.delivery.milestone,
      preparedForVerification:
        assignment.delivery.milestone === 'prepared_for_verification' ||
        assignment.delivery.milestone === 'ready_for_merge' ||
        assignment.delivery.milestone === 'merged',
      readyForMerge:
        assignment.delivery.milestone === 'ready_for_merge' ||
        assignment.delivery.milestone === 'merged',
      merged: assignment.delivery.milestone === 'merged',
      ...(reviewState === undefined ? {} : { reviewState }),
      ...(dependency === undefined ? {} : { unmetDependency: safeText(dependency) }),
      ...(nextAction === undefined ? {} : { nextAction: safeText(nextAction) }),
      outstandingObligations: safeList(outstanding, 10),
      outstandingCount: outstanding.length,
    }
  })
  const allEntries = sorted.map((assignment) => {
    const outstanding = new Set([...assignment.obligations, ...assignment.delivery.outstanding])
    return {
      assignment,
      outstanding: outstanding.size,
    }
  })
  const nextOffset = offset + entries.length < rows.length ? offset + entries.length : undefined
  const totalChanges = allAssignments.length + missingChanges.length
  const delivered = allAssignments.filter((assignment) =>
    portfolioBoundarySatisfied(assignment, portfolioBoundaryOf(state, assignment)),
  ).length
  return {
    generatedAt: options.now,
    totalChanges,
    progress: {
      delivered,
      merged: allEntries.filter((entry) => entry.assignment.delivery.milestone === 'merged').length,
      readyForMerge: allEntries.filter(
        (entry) => entry.assignment.delivery.milestone === 'ready_for_merge',
      ).length,
      preparedForVerification: allEntries.filter(
        (entry) => entry.assignment.delivery.milestone === 'prepared_for_verification',
      ).length,
      active: allEntries.filter(
        (entry) =>
          entry.assignment.state === 'active' &&
          entry.assignment.delivery.milestone !== 'merged' &&
          entry.assignment.delivery.milestone !== 'ready_for_merge',
      ).length,
      waiting: allEntries.filter((entry) => entry.assignment.state === 'parked').length,
      blocked:
        allEntries.filter(
          (entry) =>
            entry.assignment.state === 'suspended' ||
            entry.assignment.state === 'stopped' ||
            entry.assignment.state === 'replaced',
        ).length + missingChanges.length,
      outstandingObligations:
        allEntries.reduce((sum, entry) => sum + entry.outstanding, 0) + missingChanges.length,
    },
    complete:
      totalChanges > 0 &&
      missingChanges.length === 0 &&
      allAssignments.every((assignment) =>
        portfolioBoundarySatisfied(assignment, portfolioBoundaryOf(state, assignment)),
      ),
    changes: {
      items: entries,
      total: rows.length,
      truncated: rows.length > offset + entries.length || offset > 0,
    },
    offset,
    limit,
    ...(nextOffset === undefined ? {} : { nextOffset }),
  }
}

/** Observations with no confirmed execution attribution, kept workspace-scoped. */
export interface WorkspaceObservationsView {
  readonly leadObligations: ProjectedList<LeadObligationView>
  readonly decisions: ProjectedList<PendingDecisionView>
  readonly reviews: ProjectedList<ReviewStageView>
  readonly integration: ProjectedList<IntegrationActivityView>
}

export interface AssessmentRouteObservation {
  readonly provider?: string
  readonly model?: string
  readonly reasoningEffort?: string
  readonly available?: boolean
  readonly reason?: string
  readonly recovery?: string
}

export interface UsageCauseObservation {
  readonly runs?: number
  readonly inputTokens?: number
  readonly outputTokens?: number
  readonly unknown?: boolean
}

export interface ExecutionUsageObservation {
  readonly timer?: UsageCauseObservation
  readonly events?: UsageCauseObservation
  readonly unknown?: boolean
}

export interface ExecutionCapacityObservation {
  readonly repository?: {
    readonly writingLimit?: number
    readonly foreignWritingOccupied?: number
  }
  readonly runtime?: {
    readonly limit?: number
    readonly occupied?: number
    readonly pending?: number
    readonly foreignOccupied?: number
    readonly assessmentOccupants?: number
    readonly reviewOccupants?: number
  }
}

export interface LeadObligationObservation {
  readonly id: string
  readonly executionId?: string
  readonly kind?: string
  readonly action: string
  readonly state?: 'pending' | 'delivered' | 'completed' | 'blocked' | 'unknown'
  readonly reason?: string
  readonly dueAt?: number
  readonly recheckAt?: number
  readonly recheckCondition?: string
  readonly continuation?: {
    readonly available?: boolean
    readonly reason?: string
  }
}

export interface PendingDecisionObservation {
  readonly id: string
  readonly executionId?: string
  readonly question: string
  readonly reason?: string
  readonly requestedAt?: number
  readonly releaseCondition?: string
  readonly requiredBy?: number
}

export interface ReviewStageObservation {
  readonly unitId: string
  readonly executionId?: string
  readonly reviewId?: string
  readonly eligibleAt?: number
  readonly admittedAt?: number
  readonly providerAttemptAt?: number
  readonly activationAt?: number
  readonly settledAt?: number
  readonly verdict?: 'PASS' | 'FINDINGS' | 'ERROR' | 'pending' | 'unknown'
  readonly retries?: number
  readonly failure?: string
}

export interface IntegrationActivityObservation {
  readonly id: string
  readonly executionId?: string
  readonly unitId?: string
  readonly target?: string
  readonly state?: IntegrationActivityView['state']
  readonly receivedAt?: number
  readonly startedAt?: number
  readonly completedAt?: number
  readonly reason?: string
}

export interface ExecutionObservations {
  readonly capacity?: ExecutionCapacityObservation
  readonly assessmentRoute?: AssessmentRouteObservation
  readonly usage?: ExecutionUsageObservation
  /** Per-execution usage attribution; unattributed global metrics are never shown to a run. */
  readonly usageByExecution?: Readonly<Record<string, ExecutionUsageObservation>>
  readonly leadObligations?: readonly LeadObligationObservation[]
  readonly decisions?: readonly PendingDecisionObservation[]
  readonly reviews?: readonly ReviewStageObservation[]
  readonly integration?: readonly IntegrationActivityObservation[]
}

export interface ExecutionProjectionSource {
  readonly registry: ExecutionRegistryState
  readonly observations?: ExecutionObservations
  /** Set when the persisted registry could not be read, parsed or verified. */
  readonly availability?: 'available' | 'unavailable'
  readonly reason?: string
}

export interface ExecutionProjectionScope {
  readonly workspaceId: string
  readonly now: number
  /** Optional session scope for Session Execution Review visibility. */
  readonly sessionId?: string
}

function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0
}

function safeText(
  value: unknown,
  max: number = EXECUTION_PROJECTION_LIMITS.text,
): string | undefined {
  if (typeof value !== 'string' || value === '') return undefined
  const clean = redactText(redactPayload(value))
  if (clean.length === 0) return undefined
  return clean.length <= max ? clean : `${clean.slice(0, Math.max(0, max - 1))}…`
}

function safeIdentity(
  value: unknown,
  max: number = EXECUTION_PROJECTION_LIMITS.identity,
): string | undefined {
  return safeText(value, max)
}

/** A worktree is shown by its bounded basename, never its absolute parent path. */
function worktreeIdentity(value: unknown): string | undefined {
  if (typeof value !== 'string' || value.trim() === '') return undefined
  const normalized = value.replaceAll('\\', '/').replace(/\/+$/u, '')
  const base = normalized.split('/').at(-1) ?? normalized
  return safeIdentity(base)
}

function safeList(
  values: readonly unknown[] | undefined,
  max: number = EXECUTION_PROJECTION_LIMITS.stringList,
  maxText: number = EXECUTION_PROJECTION_LIMITS.text,
): string[] {
  if (!Array.isArray(values)) return []
  const result: string[] = []
  for (const value of values) {
    if (typeof value !== 'string') continue
    const clean = safeText(value, maxText)
    if (clean === undefined) continue
    result.push(clean)
    if (result.length >= max) break
  }
  return result
}

function projectedList<T>(items: readonly T[], limit: number): ProjectedList<T> {
  return {
    items: items.slice(0, limit),
    total: items.length,
    truncated: items.length > limit,
  }
}

// Canonical obligation identities match planning.ts acceptedObligations.
function outcomeObligationId(outcomeId: string): string {
  return `outcome:${outcomeId}`
}

function taskObligationId(unitId: string, taskId: string): string {
  return `task:${unitId}:${taskId}`
}

function finiteNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

function nonNegativeCount(value: unknown): number | null {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null
}

function ageMs(now: number, at: number | undefined): number | null {
  if (at === undefined) return null
  return Math.max(0, now - at)
}

function laneOccupiesWriting(lane: ExecutionLane): boolean {
  return lane.mode === 'write' && WRITING_OCCUPYING_STATES.has(lane.state)
}

function memoryTriggerMap(items: readonly AssessmentTrigger[]): Map<string, AssessmentTrigger> {
  const map = new Map<string, AssessmentTrigger>()
  for (const item of items) map.set(item.triggerId, item)
  return map
}

function lanesForExecution(
  summary: ExecutionSummary,
  registryLanes: ReadonlyMap<string, readonly ExecutionLane[]>,
): ExecutionLane[] {
  const merged = new Map<string, ExecutionLane>()
  for (const lane of summary.lanes) merged.set(lane.id, lane)
  for (const lane of registryLanes.get(summary.executionId) ?? []) merged.set(lane.id, lane)
  return [...merged.values()]
}

function assignmentMethodOf(kind: AssignmentAttempt['kind']): LaneAssignmentView['method'] {
  if (kind === 'activation') return 'fresh_activation'
  if (kind === 'continuation') return 'resident_continuation'
  return 'cold_resume'
}

function latestAttempt(attempts: readonly AssignmentAttempt[]): AssignmentAttempt | undefined {
  let chosen: AssignmentAttempt | undefined
  let chosenAt = -Infinity
  for (const attempt of attempts) {
    const times = [attempt.confirmedAt, attempt.endedAt, attempt.startedAt].filter(
      (value): value is number => typeof value === 'number' && Number.isFinite(value),
    )
    const at = times.length === 0 ? 0 : Math.max(...times)
    if (
      chosen === undefined ||
      at > chosenAt ||
      (at === chosenAt && compareText(attempt.assignmentId, chosen.assignmentId) > 0)
    ) {
      chosen = attempt
      chosenAt = at
    }
  }
  return chosen
}

function activeState(state: ExecutionState): boolean {
  return !TERMINAL_DISARMED_STATES.has(state)
}

function projectRoute(route: AssessmentRouteObservation | undefined): AssessmentRouteView {
  if (route === undefined) {
    return {
      provider: null,
      model: null,
      reasoningEffort: null,
      status: 'unknown',
    }
  }
  const status: AssessmentRouteView['status'] =
    route.available === false ? 'unavailable' : route.available === true ? 'available' : 'unknown'
  return {
    provider: safeText(route.provider) ?? null,
    model: safeText(route.model) ?? null,
    reasoningEffort: safeText(route.reasoningEffort) ?? null,
    status,
    ...(route.reason === undefined ? {} : { reason: safeText(route.reason) }),
    ...(route.recovery === undefined ? {} : { recovery: safeText(route.recovery) }),
  }
}

function projectUsageCause(cause: UsageCauseObservation | undefined): UsageCauseView {
  const runs = nonNegativeCount(cause?.runs)
  const inputTokens = nonNegativeCount(cause?.inputTokens)
  const outputTokens = nonNegativeCount(cause?.outputTokens)
  return {
    runs,
    inputTokens,
    outputTokens,
    unknownUsage:
      cause?.unknown === true || runs === null || inputTokens === null || outputTokens === null,
  }
}

function projectUsage(usage: ExecutionUsageObservation | undefined): AssessmentUsageView {
  const timer = projectUsageCause(usage?.timer)
  const events = projectUsageCause(usage?.events)
  return {
    timer,
    events,
    unknownUsage: usage?.unknown === true || timer.unknownUsage || events.unknownUsage,
  }
}

function projectAssessment(
  assessment: AssessmentResult,
  lanes: readonly ExecutionLane[],
): AssessmentView {
  const proposedPartitions = [...assessment.proposedPartitions]
    .sort((left, right) => compareText(left.childId, right.childId))
    .map((child): PartitionView => {
      const lane = lanes.find(
        (candidate) => candidate.id === child.childId || candidate.child?.childId === child.childId,
      )
      let status: PartitionView['status'] = 'proposed'
      if (lane !== undefined) {
        if (lane.state === 'capacity_wait') status = 'queued'
        else if (
          lane.state === 'running' ||
          lane.state === 'starting' ||
          lane.state === 'reserved' ||
          lane.state === 'preparing' ||
          lane.state === 'recovering'
        )
          status = 'active'
        else if (lane.state === 'completed') status = 'completed'
        else if (lane.state === 'failed' || lane.state === 'cancelled') status = 'rejected'
        else status = 'accepted'
      }
      return {
        childId: safeIdentity(child.childId) ?? 'unknown',
        parentPlanKey: safeIdentity(child.parentPlanKey) ?? 'unknown',
        partitionRevision: child.partitionRevision,
        taskIds: safeList(child.taskIds, 40, EXECUTION_PROJECTION_LIMITS.identity),
        deliverableSubsets: safeList(
          child.deliverableSubsets,
          40,
          EXECUTION_PROJECTION_LIMITS.identity,
        ),
        paths: safeList(child.paths, 40),
        mode: child.mode,
        status,
        ...(lane === undefined
          ? {}
          : {
              laneId: safeIdentity(lane.id) ?? 'unknown',
              laneState: lane.state,
            }),
      }
    })
  const retainedConstraints = [...assessment.retainedConstraints]
    .sort(
      (left, right) =>
        compareText(left.obligationId, right.obligationId) ||
        compareText(left.reason, right.reason),
    )
    .map(
      (constraint): ConstraintView => ({
        obligationId: safeIdentity(constraint.obligationId) ?? 'unknown',
        reason: safeText(constraint.reason) ?? 'unknown',
        releaseCondition: safeText(constraint.releaseCondition) ?? 'unknown',
      }),
    )
  return {
    assessmentId: safeIdentity(assessment.assessmentId) ?? 'unknown',
    triggerIds: safeList(assessment.triggerIds, 100, EXECUTION_PROJECTION_LIMITS.identity),
    scopeRevision: assessment.scopeRevision,
    ...(assessment.inputDigest === undefined
      ? {}
      : { inputDigest: safeIdentity(assessment.inputDigest) }),
    coveredObligations: safeList(assessment.coveredObligations),
    coveredObligationCount: assessment.coveredObligations.length,
    uncoveredObligations: safeList(assessment.uncovered),
    uncoveredObligationCount: assessment.uncovered.length,
    proposedPartitions: projectedList(proposedPartitions, EXECUTION_PROJECTION_LIMITS.partitions),
    retainedConstraints: projectedList(
      retainedConstraints,
      EXECUTION_PROJECTION_LIMITS.constraints,
    ),
    alternatives: safeList(assessment.alternatives, 50),
    actions: safeList(assessment.actions, 50),
    releaseConditions: safeList(assessment.releaseConditions, 50),
    nextReviewAt: finiteNumber(assessment.nextReviewAt) ?? null,
    ...(assessment.suspension === undefined ? {} : { suspension: assessment.suspension }),
  }
}

function projectBottleneck(record: BottleneckRecord, now: number): BottleneckView {
  const firstObservedAt = finiteNumber(record.firstObservedAt) ?? null
  const nextReviewAt = finiteNumber(record.nextReviewAt) ?? null
  const observedOutcome = safeText(record.observedOutcome)
  return {
    id: safeIdentity(record.id) ?? 'unknown',
    cause: safeText(record.cause) ?? 'unknown',
    affectedLanes: safeList(record.affectedLanes, 40, EXECUTION_PROJECTION_LIMITS.identity),
    firstObservedAt,
    ...(record.lastProgressAt === undefined
      ? {}
      : { lastProgressAt: finiteNumber(record.lastProgressAt) }),
    ageMs: ageMs(now, firstObservedAt ?? undefined),
    owner: safeText(record.owner) ?? 'unknown',
    remedies: {
      attempted: safeList(record.attemptedRemedies, 20),
      expectedReleaseCondition: safeText(record.expectedReleaseCondition) ?? 'unknown',
      ...(observedOutcome === undefined ? {} : { observedOutcome }),
      status: observedOutcome === undefined ? 'pending' : 'observed',
    },
    nextReviewAt,
    reviewOverdue: nextReviewAt !== null && now > nextReviewAt,
  }
}

function projectReviews(
  observations: readonly ReviewStageObservation[] | undefined,
  executionId: string | undefined,
): ReviewStageView[] {
  if (!Array.isArray(observations)) return []
  const views: Array<{ readonly view: ReviewStageView; readonly eligibleAt: number }> = []
  for (const review of observations) {
    if (review.executionId !== executionId) continue
    const eligibleAt = finiteNumber(review.eligibleAt)
    const admittedAt = finiteNumber(review.admittedAt)
    const providerAttemptAt = finiteNumber(review.providerAttemptAt)
    const activationAt = finiteNumber(review.activationAt)
    const settledAt = finiteNumber(review.settledAt)
    const admitted = admittedAt !== undefined
    const activated = activationAt !== undefined
    const failure = safeText(review.failure)
    const verdict =
      review.verdict === 'PASS' ||
      review.verdict === 'FINDINGS' ||
      review.verdict === 'ERROR' ||
      review.verdict === 'pending' ||
      review.verdict === 'unknown'
        ? review.verdict
        : undefined
    const stage: ReviewStageView['stage'] =
      settledAt !== undefined
        ? 'settled'
        : activated
          ? 'activated'
          : providerAttemptAt !== undefined || failure !== undefined
            ? 'provider_attempt'
            : admitted
              ? 'admitted'
              : eligibleAt !== undefined
                ? 'eligible'
                : 'unknown'
    const runtimeStatus: ReviewStageView['runtimeActivation']['status'] = activated
      ? 'activated'
      : failure !== undefined && (admitted || providerAttemptAt !== undefined)
        ? 'rejected'
        : admitted
          ? 'waiting'
          : providerAttemptAt !== undefined
            ? 'attempted'
            : eligibleAt !== undefined
              ? 'not_started'
              : 'unknown'
    views.push({
      eligibleAt: eligibleAt ?? 0,
      view: {
        unitId: safeIdentity(review.unitId) ?? 'unknown',
        ...(review.executionId === undefined
          ? {}
          : { executionId: safeIdentity(review.executionId) ?? 'unknown' }),
        ...(review.reviewId === undefined
          ? {}
          : { reviewId: safeIdentity(review.reviewId) ?? 'unknown' }),
        stage,
        admission: {
          status: admitted ? 'admitted' : eligibleAt !== undefined ? 'waiting' : 'unknown',
          ...(admittedAt === undefined ? {} : { at: admittedAt }),
          ...(eligibleAt !== undefined && admittedAt !== undefined
            ? { latencyMs: Math.max(0, admittedAt - eligibleAt) }
            : {}),
        },
        runtimeActivation: {
          status: runtimeStatus,
          ...(activationAt === undefined ? {} : { at: activationAt }),
          ...(eligibleAt !== undefined && activationAt !== undefined
            ? { latencyMs: Math.max(0, activationAt - eligibleAt) }
            : {}),
          ...(failure === undefined ? {} : { reason: failure }),
        },
        waitingForRuntime: admitted && !activated && settledAt === undefined,
        providerAttempted: providerAttemptAt !== undefined,
        retries: nonNegativeCount(review.retries),
        ...(verdict === undefined ? {} : { verdict }),
      },
    })
  }
  return views
    .sort(
      (left, right) =>
        left.eligibleAt - right.eligibleAt ||
        compareText(left.view.unitId, right.view.unitId) ||
        compareText(left.view.reviewId ?? '', right.view.reviewId ?? ''),
    )
    .map((entry) => entry.view)
}

function projectLeadObligations(
  observations: readonly LeadObligationObservation[] | undefined,
  executionId: string | undefined,
  now: number,
): LeadObligationView[] {
  if (!Array.isArray(observations)) return []
  const views: LeadObligationView[] = []
  for (const obligation of observations) {
    if (obligation.executionId !== executionId) continue
    const action = safeText(obligation.action)
    if (action === undefined) continue
    const state =
      obligation.state === 'pending' ||
      obligation.state === 'delivered' ||
      obligation.state === 'completed' ||
      obligation.state === 'blocked' ||
      obligation.state === 'unknown'
        ? obligation.state
        : 'pending'
    const dueAt = finiteNumber(obligation.dueAt)
    const recheckAt = finiteNumber(obligation.recheckAt)
    views.push({
      id: safeIdentity(obligation.id) ?? 'unknown',
      ...(obligation.executionId === undefined
        ? {}
        : { executionId: safeIdentity(obligation.executionId) ?? 'unknown' }),
      ...(obligation.kind === undefined ? {} : { kind: safeText(obligation.kind) }),
      action,
      state,
      ...(obligation.reason === undefined ? {} : { reason: safeText(obligation.reason) }),
      ...(dueAt === undefined ? {} : { dueAt }),
      overdue: dueAt !== undefined && state !== 'completed' && now > dueAt,
      ...(recheckAt === undefined ? {} : { recheckAt }),
      ...(obligation.recheckCondition === undefined
        ? {}
        : { recheckCondition: safeText(obligation.recheckCondition) }),
      continuationAvailable:
        typeof obligation.continuation?.available === 'boolean'
          ? obligation.continuation.available
          : null,
      ...(obligation.continuation?.reason === undefined
        ? {}
        : { continuationReason: safeText(obligation.continuation.reason) }),
    })
  }
  return views.sort(
    (left, right) =>
      Number(left.state === 'completed') - Number(right.state === 'completed') ||
      compareText(left.id, right.id),
  )
}

function projectDecisions(
  observations: readonly PendingDecisionObservation[] | undefined,
  executionId: string | undefined,
  now: number,
): PendingDecisionView[] {
  if (!Array.isArray(observations)) return []
  const views: PendingDecisionView[] = []
  for (const decision of observations) {
    if (decision.executionId !== executionId) continue
    const question = safeText(decision.question)
    if (question === undefined) continue
    const requestedAt = finiteNumber(decision.requestedAt)
    const requiredBy = finiteNumber(decision.requiredBy)
    views.push({
      id: safeIdentity(decision.id) ?? 'unknown',
      ...(decision.executionId === undefined
        ? {}
        : { executionId: safeIdentity(decision.executionId) ?? 'unknown' }),
      question,
      ...(decision.reason === undefined ? {} : { reason: safeText(decision.reason) }),
      ...(requestedAt === undefined ? {} : { requestedAt }),
      ageMs: ageMs(now, requestedAt),
      ...(decision.releaseCondition === undefined
        ? {}
        : { releaseCondition: safeText(decision.releaseCondition) }),
      overdue: requiredBy !== undefined && now > requiredBy,
    })
  }
  return views.sort(
    (left, right) =>
      (left.requestedAt ?? 0) - (right.requestedAt ?? 0) || compareText(left.id, right.id),
  )
}

function projectIntegration(
  observations: readonly IntegrationActivityObservation[] | undefined,
  executionId: string | undefined,
): IntegrationActivityView[] {
  if (!Array.isArray(observations)) return []
  const views: IntegrationActivityView[] = []
  for (const activity of observations) {
    if (activity.executionId !== executionId) continue
    const state =
      activity.state === 'waiting' ||
      activity.state === 'in_progress' ||
      activity.state === 'completed' ||
      activity.state === 'blocked'
        ? activity.state
        : 'unknown'
    views.push({
      id: safeIdentity(activity.id) ?? 'unknown',
      ...(activity.executionId === undefined
        ? {}
        : { executionId: safeIdentity(activity.executionId) ?? 'unknown' }),
      ...(activity.unitId === undefined
        ? {}
        : { unitId: safeIdentity(activity.unitId) ?? 'unknown' }),
      ...(activity.target === undefined ? {} : { target: safeIdentity(activity.target) }),
      state,
      ...(finiteNumber(activity.receivedAt) === undefined
        ? {}
        : { receivedAt: finiteNumber(activity.receivedAt) }),
      ...(finiteNumber(activity.startedAt) === undefined
        ? {}
        : { startedAt: finiteNumber(activity.startedAt) }),
      ...(finiteNumber(activity.completedAt) === undefined
        ? {}
        : { completedAt: finiteNumber(activity.completedAt) }),
      ...(activity.reason === undefined ? {} : { reason: safeText(activity.reason) }),
    })
  }
  return views.sort(
    (left, right) =>
      (left.receivedAt ?? left.startedAt ?? 0) - (right.receivedAt ?? right.startedAt ?? 0) ||
      compareText(left.id, right.id),
  )
}

const SESSION_REVIEW_STATUSES: readonly SessionReviewStatus[] = [
  'pending',
  'validated',
  'invalid',
  'overdue',
  'stopped',
]
const SESSION_REVIEW_SEVERITIES: readonly SessionReviewSeverity[] = [
  'low',
  'medium',
  'high',
  'critical',
]
const SESSION_REVIEW_SESSION_STATUSES: readonly SessionReviewSessionStatus[] = [
  'active',
  'paused',
  'stopped',
  'completed',
]
const SESSION_REVIEW_ROLES: readonly SessionReviewRole[] = [
  'root',
  'subagent',
  'worker',
  'assessor',
  'reviewer',
]
const SESSION_REVIEW_RED_FLAG_KINDS: readonly SessionReviewRedFlagKind[] = [
  'repeated_review_without_fix',
  'repeated_round_without_change',
  'identical_failed_command',
  'stalled_agent',
  'idle_agent',
  'unused_capacity',
  'long_wait',
  'blocked_gate_without_action',
  'cyclic_workflow',
  'recurrence_after_fix',
  'effort_without_progress',
  'stale_obligation',
  'unresolved_owner_decision',
]
const SESSION_REVIEW_ACTION_KINDS: readonly SessionReviewActionKind[] = [
  'dispatch_lane',
  'unblock_dependency',
  'queue_worker',
  'agent_steer',
  'owner_clarification',
  'flag_process_failure',
  'no_action',
]
const SESSION_REVIEW_DELIVERIES: readonly SessionReviewDelivery[] = [
  'direct_mechanical',
  'agent_steer',
  'owner_clarification',
  'no_action',
]
const SESSION_REVIEW_OUTCOMES: readonly SessionReviewOutcomeState[] = [
  'released',
  'persisted',
  'changed',
]
const SESSION_REVIEW_OBLIGATION_SOURCES = new Set(['owner_request', 'plan', 'review', 'observed'])
const SESSION_REVIEW_ACTION_STATUSES = new Set([
  'pending',
  'executed',
  'refused',
  'blocked',
  'no_action',
])
function reviewText(
  value: unknown,
  max: number = EXECUTION_PROJECTION_LIMITS.text,
): string | undefined {
  if (typeof value !== 'string' || value === '') return undefined
  return safeText(redactPrivatePaths(value, 'basename'), max)
}

function reviewIdentity(value: unknown): string | undefined {
  return reviewText(value, EXECUTION_PROJECTION_LIMITS.identity)
}

function reviewList(
  values: readonly unknown[] | undefined,
  max: number = EXECUTION_PROJECTION_LIMITS.stringList,
  maxText: number = EXECUTION_PROJECTION_LIMITS.text,
): string[] {
  if (!Array.isArray(values)) return []
  const result: string[] = []
  for (const value of values) {
    if (typeof value !== 'string') continue
    const clean = reviewText(value, maxText)
    if (clean === undefined) continue
    result.push(clean)
    if (result.length >= max) break
  }
  return result
}

function emptyProjected<T>(): ProjectedList<T> {
  return { items: [], total: 0, truncated: false }
}

function sessionReviewSeverity(value: unknown): SessionReviewSeverity {
  return SESSION_REVIEW_SEVERITIES.includes(value as SessionReviewSeverity)
    ? (value as SessionReviewSeverity)
    : 'medium'
}

function sessionReviewStatus(value: unknown): SessionReviewStatus {
  return SESSION_REVIEW_STATUSES.includes(value as SessionReviewStatus)
    ? (value as SessionReviewStatus)
    : 'invalid'
}

function severityRank(value: SessionReviewSeverity): number {
  return value === 'critical' ? 4 : value === 'high' ? 3 : value === 'medium' ? 2 : 1
}

function projectSessionReviewObligation(
  obligation: SessionReviewObligation,
): SessionReviewObligationView {
  const observedAt = finiteNumber(obligation.observedAt) ?? 0
  const updatedAt = finiteNumber(obligation.updatedAt) ?? observedAt
  const source = SESSION_REVIEW_OBLIGATION_SOURCES.has(obligation.source)
    ? obligation.source
    : 'observed'
  const owner = reviewText(obligation.owner)
  const nextAction = reviewText(obligation.nextAction)
  const completedAt = finiteNumber(obligation.completedAt)
  return {
    id: reviewIdentity(obligation.id) ?? 'unknown',
    ...(obligation.sessionId === undefined
      ? {}
      : { sessionId: reviewIdentity(obligation.sessionId) ?? 'unknown' }),
    description: reviewText(obligation.description) ?? 'unknown',
    status: obligation.status === 'completed' ? 'completed' : 'open',
    source,
    observedAt,
    updatedAt,
    ...(completedAt === undefined ? {} : { completedAt }),
    ...(owner === undefined ? {} : { owner }),
    ...(nextAction === undefined ? {} : { nextAction }),
    ...(obligation.requiresOwnerDecision === undefined
      ? {}
      : { requiresOwnerDecision: obligation.requiresOwnerDecision }),
    evidence: reviewList(obligation.evidence),
  }
}

function sortSessionReviewRedFlags(
  flags: readonly SessionReviewRedFlagView[],
): SessionReviewRedFlagView[] {
  return [...flags].sort(
    (left, right) =>
      Number(right.active) - Number(left.active) ||
      severityRank(right.severity) - severityRank(left.severity) ||
      right.lastSeenAt - left.lastSeenAt ||
      compareText(left.id, right.id),
  )
}

function projectSessionReviewRedFlag(flag: SessionReviewRedFlag): SessionReviewRedFlagView {
  const firstSeenAt = finiteNumber(flag.firstSeenAt) ?? 0
  const lastSeenAt = finiteNumber(flag.lastSeenAt) ?? firstSeenAt
  const suggestedOwner = reviewText(flag.suggestedOwner)
  const suggestedAction = reviewText(flag.suggestedAction)
  const fingerprint = reviewIdentity(flag.fingerprint)
  return {
    id: reviewIdentity(flag.id) ?? 'unknown',
    kind: SESSION_REVIEW_RED_FLAG_KINDS.includes(flag.kind) ? flag.kind : 'unknown',
    severity: sessionReviewSeverity(flag.severity),
    subject: reviewText(flag.subject) ?? 'unknown',
    summary: reviewText(flag.summary) ?? 'unknown',
    evidence: reviewList(flag.evidence),
    firstSeenAt,
    lastSeenAt,
    ...(suggestedOwner === undefined ? {} : { suggestedOwner }),
    ...(suggestedAction === undefined ? {} : { suggestedAction }),
    ...(fingerprint === undefined ? {} : { fingerprint }),
    active: flag.active === true,
  }
}

function projectSessionReviewFinding(finding: SessionReviewFinding): SessionReviewFindingView {
  const obligationId = reviewIdentity(finding.obligationId)
  const bottleneckId = reviewIdentity(finding.bottleneckId)
  const owner = reviewText(finding.owner)
  const suggestedAction = reviewText(finding.suggestedAction)
  return {
    id: reviewIdentity(finding.id) ?? 'unknown',
    severity: sessionReviewSeverity(finding.severity),
    title: reviewText(finding.title) ?? 'unknown',
    description: reviewText(finding.description) ?? 'unknown',
    evidence: reviewList(finding.evidence),
    ...(obligationId === undefined ? {} : { obligationId }),
    ...(bottleneckId === undefined ? {} : { bottleneckId }),
    ...(owner === undefined ? {} : { owner }),
    ...(suggestedAction === undefined ? {} : { suggestedAction }),
  }
}

function projectSessionReviewAction(action: SessionReviewAction): SessionReviewActionView {
  const reason = reviewText(action.reason)
  const obligationId = reviewIdentity(action.obligationId)
  const bottleneckId = reviewIdentity(action.bottleneckId)
  const laneId = reviewIdentity(action.laneId)
  const expectedEffect = reviewText(action.expectedEffect)
  const verificationCriterion = reviewText(action.verificationCriterion)
  const blockedReason = reviewText(action.blockedReason)
  const executedAt = finiteNumber(action.executedAt)
  return {
    id: reviewIdentity(action.id) ?? 'unknown',
    kind: SESSION_REVIEW_ACTION_KINDS.includes(action.kind) ? action.kind : 'unknown',
    delivery: SESSION_REVIEW_DELIVERIES.includes(action.delivery) ? action.delivery : 'unknown',
    description: reviewText(action.description) ?? 'unknown',
    ...(reason === undefined ? {} : { reason }),
    owner: reviewText(action.owner) ?? 'unknown',
    status: SESSION_REVIEW_ACTION_STATUSES.has(action.status) ? action.status : 'pending',
    ...(obligationId === undefined ? {} : { obligationId }),
    ...(bottleneckId === undefined ? {} : { bottleneckId }),
    ...(laneId === undefined ? {} : { laneId }),
    ...(expectedEffect === undefined ? {} : { expectedEffect }),
    ...(verificationCriterion === undefined ? {} : { verificationCriterion }),
    ...(blockedReason === undefined ? {} : { blockedReason }),
    createdAt: finiteNumber(action.createdAt) ?? 0,
    ...(executedAt === undefined ? {} : { executedAt }),
  }
}

function projectSessionReviewRemedyOutcome(
  outcome: SessionReviewRemedyOutcome,
): SessionReviewRemedyOutcomeView {
  const actionId = reviewIdentity(outcome.actionId)
  return {
    bottleneckId: reviewIdentity(outcome.bottleneckId) ?? 'unknown',
    ...(actionId === undefined ? {} : { actionId }),
    outcome: SESSION_REVIEW_OUTCOMES.includes(outcome.outcome) ? outcome.outcome : 'unknown',
    observedAt: finiteNumber(outcome.observedAt) ?? 0,
    evidence: reviewText(outcome.evidence) ?? 'unknown',
  }
}

function projectSessionReviewUsageBucket(
  bucket: SessionReviewUsageBucket | undefined,
): UsageCauseView {
  const runs = nonNegativeCount(bucket?.runs)
  const inputTokens =
    bucket?.inputTokens === null || bucket?.inputTokens === undefined
      ? null
      : nonNegativeCount(bucket.inputTokens)
  const outputTokens =
    bucket?.outputTokens === null || bucket?.outputTokens === undefined
      ? null
      : nonNegativeCount(bucket.outputTokens)
  return {
    runs,
    inputTokens,
    outputTokens,
    unknownUsage:
      bucket?.unknown === true || runs === null || inputTokens === null || outputTokens === null,
  }
}

function projectSessionReviewUsage(usage: SessionReviewUsage | undefined): SessionReviewUsageView {
  const timer = projectSessionReviewUsageBucket(usage?.timer)
  const events = projectSessionReviewUsageBucket(usage?.events)
  const retries = nonNegativeCount(usage?.retries)
  return {
    timer,
    events,
    retries,
    unknownUsage: timer.unknownUsage || events.unknownUsage || retries === null,
  }
}

function resolveSessionReviewRedFlags(
  ids: readonly string[] | undefined,
  state: SessionReviewRegistryState,
): SessionReviewRedFlagView[] {
  if (!Array.isArray(ids)) return []
  const seen = new Set<string>()
  const flags: SessionReviewRedFlagView[] = []
  for (const id of ids) {
    if (seen.has(id)) continue
    seen.add(id)
    const raw = state.redFlags?.[id]
    if (raw === undefined) continue
    flags.push(projectSessionReviewRedFlag(raw))
  }
  return sortSessionReviewRedFlags(flags)
}

function resolveSessionReviewFindings(
  ids: readonly string[] | undefined,
  state: SessionReviewRegistryState,
): SessionReviewFindingView[] {
  if (!Array.isArray(ids)) return []
  const seen = new Set<string>()
  const findings: SessionReviewFindingView[] = []
  for (const id of ids) {
    if (seen.has(id)) continue
    seen.add(id)
    const raw = state.findings?.[id]
    if (raw === undefined) continue
    findings.push(projectSessionReviewFinding(raw))
  }
  return findings.sort(
    (left, right) =>
      severityRank(right.severity) - severityRank(left.severity) || compareText(left.id, right.id),
  )
}

function resolveSessionReviewActions(
  ids: readonly string[] | undefined,
  state: SessionReviewRegistryState,
): SessionReviewActionView[] {
  if (!Array.isArray(ids)) return []
  const seen = new Set<string>()
  const actions: SessionReviewActionView[] = []
  for (const id of ids) {
    if (seen.has(id)) continue
    seen.add(id)
    const raw = state.actions?.[id]
    if (raw === undefined) continue
    actions.push(projectSessionReviewAction(raw))
  }
  return actions.sort(
    (left, right) => left.createdAt - right.createdAt || compareText(left.id, right.id),
  )
}

function projectSessionReviewRecord(
  record: SessionReviewRecord,
  state: SessionReviewRegistryState,
): SessionReviewView {
  const coveredObligations = Array.isArray(record.coveredObligations)
    ? record.coveredObligations
    : []
  const uncoveredObligations = Array.isArray(record.uncoveredObligations)
    ? record.uncoveredObligations
    : []
  const missingObligations = Array.isArray(record.missingObligations)
    ? record.missingObligations.map(projectSessionReviewObligation)
    : []
  const remedyOutcomes = Array.isArray(record.remedyOutcomes)
    ? record.remedyOutcomes.map(projectSessionReviewRemedyOutcome)
    : []
  const validatedAt = finiteNumber(record.validatedAt)
  const overdueSince = finiteNumber(record.overdueSince)
  const overdueCause = reviewText(record.overdueCause)
  const provider = reviewText(record.provider)
  const model = reviewText(record.model)
  const summary = reviewText(record.summary)
  const error = reviewText(record.error)
  const capabilityGap = reviewText(record.capabilityGap)
  return {
    reviewId: reviewIdentity(record.reviewId) ?? 'unknown',
    rootSessionId: reviewIdentity(record.rootSessionId) ?? 'unknown',
    cause:
      record.cause === 'timer' || record.cause === 'event' || record.cause === 'coalesced'
        ? record.cause
        : 'event',
    status: sessionReviewStatus(record.status),
    capturedAt: finiteNumber(record.capturedAt) ?? 0,
    ...(validatedAt === undefined ? {} : { validatedAt }),
    nextReviewAt: finiteNumber(record.nextReviewAt) ?? null,
    ...(overdueSince === undefined ? {} : { overdueSince }),
    ...(overdueCause === undefined ? {} : { overdueCause }),
    ...(record.routeKind === 'flash_subagent' || record.routeKind === 'lead_read_only'
      ? { routeKind: record.routeKind }
      : {}),
    ...(provider === undefined ? {} : { provider }),
    ...(model === undefined ? {} : { model }),
    attempts: nonNegativeCount(record.attempts) ?? 0,
    retries: nonNegativeCount(record.retries) ?? 0,
    coveredSessionIds: reviewList(
      record.coveredSessionIds,
      100,
      EXECUTION_PROJECTION_LIMITS.identity,
    ),
    coveredObligations: reviewList(coveredObligations),
    uncoveredObligations: reviewList(uncoveredObligations),
    coveredObligationCount: coveredObligations.length,
    uncoveredObligationCount: uncoveredObligations.length,
    missingObligations: projectedList(missingObligations, EXECUTION_PROJECTION_LIMITS.obligations),
    redFlags: projectedList(
      resolveSessionReviewRedFlags(record.redFlagIds, state),
      EXECUTION_PROJECTION_LIMITS.sessionRedFlags,
    ),
    findings: projectedList(
      resolveSessionReviewFindings(record.findingIds, state),
      EXECUTION_PROJECTION_LIMITS.sessionFindings,
    ),
    actions: projectedList(
      resolveSessionReviewActions(record.actionIds, state),
      EXECUTION_PROJECTION_LIMITS.sessionActions,
    ),
    remedyOutcomes: projectedList(
      remedyOutcomes,
      EXECUTION_PROJECTION_LIMITS.sessionRemedyOutcomes,
    ),
    usage: projectSessionReviewUsage(record.usage),
    ...(summary === undefined ? {} : { summary }),
    ...(error === undefined ? {} : { error }),
    ...(capabilityGap === undefined ? {} : { capabilityGap }),
  }
}

function sessionReviewMatchesScope(
  session: SessionReviewObservedSession,
  sessionId: string | undefined,
): boolean {
  if (sessionId === undefined) return true
  return session.sessionId === sessionId || session.rootSessionId === sessionId
}

function reviewRecordMatchesScope(
  review: SessionReviewRecord,
  sessionId: string | undefined,
): boolean {
  if (sessionId === undefined) return true
  return (
    review.rootSessionId === sessionId ||
    (Array.isArray(review.treeSessionIds) && review.treeSessionIds.includes(sessionId)) ||
    (Array.isArray(review.triggerSessionIds) && review.triggerSessionIds.includes(sessionId)) ||
    (Array.isArray(review.coveredSessionIds) && review.coveredSessionIds.includes(sessionId))
  )
}

function projectSessionReviewSession(
  session: SessionReviewObservedSession,
  state: SessionReviewRegistryState,
  rootReviews: readonly SessionReviewRecord[],
  rootReviewViews: ReadonlyMap<string, SessionReviewView>,
  now: number,
): SessionReviewSessionView {
  const sortedReviews = [...rootReviews].sort(
    (left, right) =>
      (finiteNumber(left.capturedAt) ?? 0) - (finiteNumber(right.capturedAt) ?? 0) ||
      compareText(left.reviewId, right.reviewId),
  )
  const latestRaw = sortedReviews.at(-1)
  const latestReview = latestRaw === undefined ? undefined : rootReviewViews.get(latestRaw.reviewId)
  const activeValue = finiteNumber(session.activeMs)
  const activeMs = activeValue !== undefined && activeValue >= 0 ? activeValue : 0
  const nextDueActiveValue = finiteNumber(session.nextDueActiveMs)
  const nextDueActiveMs =
    nextDueActiveValue !== undefined && nextDueActiveValue >= 0 ? nextDueActiveValue : 0
  const remainingActiveMs = Math.max(0, nextDueActiveMs - activeMs)
  const status = SESSION_REVIEW_SESSION_STATUSES.includes(session.status)
    ? session.status
    : 'paused'
  const due = session.due === true
  const recordedNextReviewAt = finiteNumber(session.nextReviewAt)
  const explicitNextReviewAt = Object.hasOwn(session, 'nextReviewAt')
    ? session.nextReviewAt
    : undefined
  const terminal = status === 'stopped' || status === 'completed'
  const explicitNull = explicitNextReviewAt === null
  const nextReviewAt =
    terminal || explicitNull
      ? null
      : status === 'active' && !due
        ? now + remainingActiveMs
        : (recordedNextReviewAt ?? latestReview?.nextReviewAt ?? null)
  const dueSince = finiteNumber(session.dueSince)
  const nextDueAt =
    terminal || explicitNull
      ? null
      : due
        ? (dueSince ?? recordedNextReviewAt ?? latestReview?.nextReviewAt ?? now)
        : (nextReviewAt ?? (status === 'active' ? now + remainingActiveMs : null))
  const obligations = Array.isArray(session.obligations)
    ? session.obligations
        .map(projectSessionReviewObligation)
        .sort(
          (left, right) =>
            Number(left.status === 'completed') - Number(right.status === 'completed') ||
            compareText(left.id, right.id),
        )
    : []
  const flagIds = [
    ...(Array.isArray(session.redFlagIds) ? session.redFlagIds : []),
    ...(session.sessionId === session.rootSessionId && Array.isArray(latestRaw?.redFlagIds)
      ? (latestRaw?.redFlagIds ?? [])
      : []),
  ]
  const redFlags = sortSessionReviewRedFlags(resolveSessionReviewRedFlags(flagIds, state))
  const firstSeenAt = finiteNumber(session.firstSeenAt) ?? 0
  const updatedAt = finiteNumber(session.updatedAt) ?? firstSeenAt
  const lastAccountedAt = finiteNumber(session.lastAccountedAt) ?? 0
  const parentSessionId = reviewIdentity(session.parentSessionId)
  const pauseReason =
    session.pauseReason === 'owner_decision' ||
    session.pauseReason === 'external_wait' ||
    session.pauseReason === 'completion' ||
    session.pauseReason === 'stop' ||
    session.pauseReason === 'disabled'
      ? session.pauseReason
      : undefined
  const stoppedAt = finiteNumber(session.stoppedAt)
  const completedAt = finiteNumber(session.completedAt)
  const lastProgressAt = finiteNumber(session.lastProgressAt)
  const lastMilestoneAt = finiteNumber(session.lastMilestoneAt)
  const lastReviewAt = finiteNumber(session.lastReviewAt)
  const lastActivityKind = reviewText(session.lastActivityKind)
  const role = SESSION_REVIEW_ROLES.includes(session.role) ? session.role : 'root'
  const reviewState: SessionReviewStatus =
    latestReview?.status ?? (status === 'stopped' ? 'stopped' : due ? 'overdue' : 'pending')
  const findings = latestReview?.findings ?? emptyProjected<SessionReviewFindingView>()
  const actions = latestReview?.actions ?? emptyProjected<SessionReviewActionView>()
  const remedyOutcomes =
    latestReview?.remedyOutcomes ?? emptyProjected<SessionReviewRemedyOutcomeView>()
  const usage = latestReview?.usage ?? projectSessionReviewUsage(undefined)
  return {
    sessionId: reviewIdentity(session.sessionId) ?? 'unknown',
    rootSessionId: reviewIdentity(session.rootSessionId) ?? 'unknown',
    ...(parentSessionId === undefined ? {} : { parentSessionId }),
    role,
    status,
    reviewState,
    activeMs,
    nextDueActiveMs,
    remainingActiveMs,
    nextDueAt,
    nextReviewAt,
    lastAccountedAt,
    due,
    ...(dueSince === undefined ? {} : { dueSince }),
    ...(pauseReason === undefined ? {} : { pauseReason }),
    childDelegation: session.childDelegation === 'allowed' ? 'allowed' : 'forbidden',
    delegationSource:
      session.delegationSource === 'direct_owner_event' ||
      session.delegationSource === 'structured_owner_action' ||
      session.delegationSource === 'authenticated_clarification' ||
      session.delegationSource === 'session_policy' ||
      session.delegationSource === 'inherited'
        ? session.delegationSource
        : 'inherited',
    firstSeenAt,
    updatedAt,
    ...(stoppedAt === undefined ? {} : { stoppedAt }),
    ...(completedAt === undefined ? {} : { completedAt }),
    ...(lastProgressAt === undefined ? {} : { lastProgressAt }),
    ...(lastMilestoneAt === undefined ? {} : { lastMilestoneAt }),
    ...(lastReviewAt === undefined ? {} : { lastReviewAt }),
    ...(lastActivityKind === undefined ? {} : { lastActivityKind }),
    obligations: projectedList(obligations, EXECUTION_PROJECTION_LIMITS.obligations),
    coveredObligations: latestReview?.coveredObligations ?? [],
    uncoveredObligations: latestReview?.uncoveredObligations ?? [],
    redFlags: projectedList(redFlags, EXECUTION_PROJECTION_LIMITS.sessionRedFlags),
    findings,
    actions,
    remedyOutcomes,
    usage,
    ...(latestReview === undefined ? {} : { latestReview }),
  }
}

export function emptySessionReviewsView(generatedAt = 0): SessionReviewsView {
  return {
    generatedAt,
    sessions: emptyProjected(),
    reviews: emptyProjected(),
    totals: {
      sessions: 0,
      reviews: 0,
      obligations: 0,
      coveredObligations: 0,
      uncoveredObligations: 0,
      redFlags: 0,
      activeRedFlags: 0,
      findings: 0,
      actions: 0,
      remedyOutcomes: 0,
    },
  }
}

/** Read-only Session Execution Review projection, isolated by workspace and session. */
export function projectSessionReviews(
  state: SessionReviewRegistryState | undefined,
  workspaceId: string,
  now: number,
  sessionId?: string,
): SessionReviewsView {
  if (state === undefined || state === null) return emptySessionReviewsView(now)
  const rawSessions = Object.values(state.sessions ?? {}).filter(
    (session): session is SessionReviewObservedSession =>
      session !== null &&
      typeof session === 'object' &&
      session.workspaceId === workspaceId &&
      sessionReviewMatchesScope(session, sessionId),
  )
  const rawReviews = Object.values(state.reviews ?? {}).filter(
    (review): review is SessionReviewRecord =>
      review !== null &&
      typeof review === 'object' &&
      review.workspaceId === workspaceId &&
      reviewRecordMatchesScope(review, sessionId),
  )
  const reviewViews = new Map<string, SessionReviewView>()
  for (const review of rawReviews) {
    reviewViews.set(review.reviewId, projectSessionReviewRecord(review, state))
  }
  const reviewsByRoot = new Map<string, SessionReviewRecord[]>()
  for (const review of rawReviews) {
    const list = reviewsByRoot.get(review.rootSessionId) ?? []
    list.push(review)
    reviewsByRoot.set(review.rootSessionId, list)
  }
  const sessionViews = [...rawSessions]
    .sort((left, right) => compareText(left.sessionId, right.sessionId))
    .map((session) =>
      projectSessionReviewSession(
        session,
        state,
        reviewsByRoot.get(session.rootSessionId) ?? [],
        reviewViews,
        now,
      ),
    )
  const reviewItems = [...reviewViews.values()].sort(
    (left, right) =>
      left.capturedAt - right.capturedAt || compareText(left.reviewId, right.reviewId),
  )
  const flagIds = new Set<string>()
  const activeFlagIds = new Set<string>()
  const noteFlag = (id: string): void => {
    const flag = state.redFlags?.[id]
    if (flag === undefined) return
    flagIds.add(id)
    if (flag.active === true) activeFlagIds.add(id)
  }
  for (const session of rawSessions) {
    for (const id of Array.isArray(session.redFlagIds) ? session.redFlagIds : []) noteFlag(id)
  }
  for (const review of rawReviews) {
    for (const id of Array.isArray(review.redFlagIds) ? review.redFlagIds : []) noteFlag(id)
  }
  const findingIds = new Set<string>()
  const actionIds = new Set<string>()
  let remedyOutcomeCount = 0
  for (const review of rawReviews) {
    for (const id of Array.isArray(review.findingIds) ? review.findingIds : []) {
      if (state.findings?.[id] !== undefined) findingIds.add(id)
    }
    for (const id of Array.isArray(review.actionIds) ? review.actionIds : []) {
      if (state.actions?.[id] !== undefined) actionIds.add(id)
    }
    if (Array.isArray(review.remedyOutcomes)) remedyOutcomeCount += review.remedyOutcomes.length
  }
  return {
    generatedAt: now,
    sessions: projectedList(sessionViews, EXECUTION_PROJECTION_LIMITS.sessionReviews),
    reviews: projectedList(reviewItems, EXECUTION_PROJECTION_LIMITS.reviews),
    totals: {
      sessions: rawSessions.length,
      reviews: rawReviews.length,
      obligations: rawSessions.reduce(
        (sum, session) =>
          sum + (Array.isArray(session.obligations) ? session.obligations.length : 0),
        0,
      ),
      coveredObligations: rawReviews.reduce(
        (sum, review) =>
          sum + (Array.isArray(review.coveredObligations) ? review.coveredObligations.length : 0),
        0,
      ),
      uncoveredObligations: rawReviews.reduce(
        (sum, review) =>
          sum +
          (Array.isArray(review.uncoveredObligations) ? review.uncoveredObligations.length : 0),
        0,
      ),
      redFlags: flagIds.size,
      activeRedFlags: activeFlagIds.size,
      findings: findingIds.size,
      actions: actionIds.size,
      remedyOutcomes: remedyOutcomeCount,
    },
  }
}

/**
 * Defensive session scope for a projection returned by an older provider.
 * Returns a new projection; the provider's value is never mutated.
 */
export function scopeExecutionProjectionToSession(
  projection: ExecutionProjection,
  sessionId: string,
): ExecutionProjection {
  const reviews = projection.sessionReviews
  if (reviews === undefined) return projection
  const sessions = reviews.sessions.items.filter(
    (session) => session.sessionId === sessionId || session.rootSessionId === sessionId,
  )
  const roots = new Set<string>([sessionId, ...sessions.map((session) => session.rootSessionId)])
  const reviewItems = reviews.reviews.items.filter((review) => roots.has(review.rootSessionId))
  const sessionsChanged = sessions.length !== reviews.sessions.items.length
  const reviewsChanged = reviewItems.length !== reviews.reviews.items.length
  if (!sessionsChanged && !reviewsChanged) return projection
  const flagIds = new Set<string>()
  const activeFlagIds = new Set<string>()
  for (const session of sessions) {
    for (const flag of session.redFlags.items) {
      flagIds.add(flag.id)
      if (flag.active) activeFlagIds.add(flag.id)
    }
  }
  const findingIds = new Set<string>()
  const actionIds = new Set<string>()
  let remedyOutcomes = 0
  for (const review of reviewItems) {
    for (const id of review.redFlags.items.map((flag) => flag.id)) flagIds.add(id)
    for (const id of review.findings.items.map((finding) => finding.id)) findingIds.add(id)
    for (const id of review.actions.items.map((action) => action.id)) actionIds.add(id)
    remedyOutcomes += review.remedyOutcomes.total
  }
  for (const review of reviewItems) {
    for (const flag of review.redFlags.items) if (flag.active) activeFlagIds.add(flag.id)
  }
  return {
    ...projection,
    sessionReviews: {
      ...reviews,
      sessions: {
        items: sessions,
        total: sessionsChanged ? sessions.length : reviews.sessions.total,
        truncated: sessionsChanged ? false : reviews.sessions.truncated,
      },
      reviews: {
        items: reviewItems,
        total: reviewsChanged ? reviewItems.length : reviews.reviews.total,
        truncated: reviewsChanged ? false : reviews.reviews.truncated,
      },
      totals: {
        sessions: sessions.length,
        reviews: reviewItems.length,
        obligations: sessions.reduce((sum, session) => sum + session.obligations.total, 0),
        coveredObligations: reviewItems.reduce(
          (sum, review) => sum + review.coveredObligationCount,
          0,
        ),
        uncoveredObligations: reviewItems.reduce(
          (sum, review) => sum + review.uncoveredObligationCount,
          0,
        ),
        redFlags: flagIds.size,
        activeRedFlags: activeFlagIds.size,
        findings: findingIds.size,
        actions: actionIds.size,
        remedyOutcomes,
      },
    },
  }
}

interface WorkspaceLaneIndex {
  readonly byExecution: ReadonlyMap<string, readonly ExecutionLane[]>
}

function indexRegistryLanes(registry: ExecutionRegistryState): WorkspaceLaneIndex {
  const byExecution = new Map<string, ExecutionLane[]>()
  for (const lane of Object.values(registry.lanes)) {
    const list = byExecution.get(lane.executionId) ?? []
    list.push(lane)
    byExecution.set(lane.executionId, list)
  }
  return { byExecution }
}

function projectExecution(
  summary: ExecutionSummary,
  registry: ExecutionRegistryState,
  observations: ExecutionObservations | undefined,
  laneIndex: WorkspaceLaneIndex,
  ownIds: ReadonlySet<string>,
  now: number,
): ExecutionView {
  const executionId = summary.executionId
  const lanes = lanesForExecution(summary, laneIndex.byExecution)
  const laneById = new Map(lanes.map((lane) => [lane.id, lane] as const))
  const rawAssignments = Object.values(registry.assignments).filter(
    (attempt) => attempt.executionId === executionId,
  )
  const assignmentsByLane = new Map<string, AssignmentAttempt[]>()
  for (const attempt of rawAssignments) {
    const list = assignmentsByLane.get(attempt.laneId) ?? []
    list.push(attempt)
    assignmentsByLane.set(attempt.laneId, list)
  }
  const rawTriggers = memoryTriggerMap([
    ...summary.assessmentsDue,
    ...(registry.triggers[executionId] ?? []),
  ])
  const triggerTimes = [...rawTriggers.values()]
    .map((trigger) => finiteNumber(trigger.observedAt))
    .filter((value): value is number => value !== undefined)
  const startedAt = triggerTimes.length === 0 ? undefined : Math.min(...triggerTimes)
  const stoppedAt = finiteNumber(registry.stopped[executionId]?.at)
  const endedAt = TERMINAL_DISARMED_STATES.has(summary.state) ? stoppedAt : undefined
  const assessments = [...(registry.assessments[executionId] ?? [])]
  const latestAssessment =
    assessments.length === 0 ? undefined : assessments[assessments.length - 1]
  const latestValidated = [...assessments]
    .reverse()
    .find((assessment) => assessment.scopeRevision === summary.scopeRevision)
  const triggerViews: TriggerFreshnessView[] = []
  const uncoveredTriggers: TriggerFreshnessView[] = []
  for (const trigger of rawTriggers.values()) {
    const observedAt = finiteNumber(trigger.observedAt)
    const covering = [...assessments]
      .reverse()
      .find(
        (assessment) =>
          assessment.scopeRevision === trigger.scopeRevision &&
          assessment.triggerIds.includes(trigger.triggerId),
      )
    const overdue =
      covering === undefined &&
      observedAt !== undefined &&
      now - observedAt >= TRIGGER_COVERAGE_WINDOW_MS
    const view: TriggerFreshnessView = {
      triggerId: safeIdentity(trigger.triggerId) ?? 'unknown',
      kind: trigger.kind,
      observedAt: observedAt ?? null,
      scopeRevision: trigger.scopeRevision,
      ageMs: ageMs(now, observedAt),
      dueAt: observedAt === undefined ? null : observedAt + TRIGGER_COVERAGE_WINDOW_MS,
      status: covering !== undefined ? 'validated' : overdue ? 'overdue' : 'pending',
      ...(covering === undefined
        ? {}
        : { coveredByAssessmentId: safeIdentity(covering.assessmentId) ?? 'unknown' }),
      overdue,
    }
    triggerViews.push(view)
    if (covering === undefined) uncoveredTriggers.push(view)
  }
  triggerViews.sort(
    (left, right) =>
      (left.observedAt ?? Infinity) - (right.observedAt ?? Infinity) ||
      compareText(left.triggerId, right.triggerId),
  )
  uncoveredTriggers.sort(
    (left, right) =>
      (left.observedAt ?? Infinity) - (right.observedAt ?? Infinity) ||
      compareText(left.triggerId, right.triggerId),
  )
  const oldestUncoveredTrigger = uncoveredTriggers[0]
  const oldestUncoveredObservedAt =
    oldestUncoveredTrigger === undefined
      ? undefined
      : finiteNumber(oldestUncoveredTrigger.observedAt)
  const oldestUncoveredAt =
    oldestUncoveredTrigger === undefined ? undefined : oldestUncoveredObservedAt
  const oldestUncoveredAgeMs = ageMs(now, oldestUncoveredAt)
  const overdueByMs =
    oldestUncoveredAgeMs !== null && oldestUncoveredAgeMs >= TRIGGER_COVERAGE_WINDOW_MS
      ? oldestUncoveredAgeMs - TRIGGER_COVERAGE_WINDOW_MS
      : undefined

  const route = projectRoute(observations?.assessmentRoute)
  const usage = projectUsage(
    observations?.usageByExecution?.[summary.executionId] ?? observations?.usage,
  )
  const intervalSeconds =
    finiteNumber(summary.assessmentIntervalSeconds) !== undefined &&
    (finiteNumber(summary.assessmentIntervalSeconds) ?? 0) > 0
      ? (finiteNumber(summary.assessmentIntervalSeconds) as number)
      : null
  const active = activeState(summary.state)
  const currentSuspension =
    active && latestAssessment?.scopeRevision === summary.scopeRevision
      ? latestAssessment.suspension
      : undefined
  const releaseCondition =
    latestAssessment === undefined
      ? undefined
      : (safeText(latestAssessment.releaseConditions[0]) ??
        safeText(latestAssessment.retainedConstraints[0]?.releaseCondition))
  let timer: AssessmentTimerView
  if (!active) {
    timer = {
      state: 'disarmed',
      intervalSeconds,
      nextAssessmentAt: null,
      deadlineKnown: true,
      overdue: false,
    }
  } else if (currentSuspension !== undefined && ASSESSMENT_TIMER_REASONS.has(currentSuspension)) {
    timer = {
      state: 'suspended',
      intervalSeconds,
      nextAssessmentAt: null,
      deadlineKnown: true,
      overdue: false,
      reason: currentSuspension,
      ...(releaseCondition === undefined ? {} : { releaseCondition }),
    }
  } else {
    const nextRaw =
      summary.nextAssessmentAt !== undefined
        ? summary.nextAssessmentAt
        : latestAssessment?.nextReviewAt
    const nextAssessmentAt = finiteNumber(nextRaw)
    const overdueNext = nextAssessmentAt !== undefined && now > nextAssessmentAt
    timer = {
      state: 'armed',
      intervalSeconds,
      nextAssessmentAt: nextAssessmentAt ?? null,
      deadlineKnown: nextAssessmentAt !== undefined,
      overdue: overdueNext,
    }
  }
  const assessmentOverdue =
    triggerViews.some((trigger) => trigger.overdue) || (timer.state === 'armed' && timer.overdue)
  let assessmentStatus: ExecutionAssessmentsView['status']
  if (route.status === 'unavailable') assessmentStatus = 'unavailable'
  else if (assessmentOverdue) assessmentStatus = 'overdue'
  else if (uncoveredTriggers.length > 0) assessmentStatus = 'pending'
  else if (latestValidated !== undefined) assessmentStatus = 'validated'
  else if (assessments.length > 0) assessmentStatus = 'pending'
  else assessmentStatus = 'unavailable'
  const assessmentViews = assessments.map((assessment) => projectAssessment(assessment, lanes))
  const latestAssessmentView = assessmentViews.at(-1)
  const lastValidatedIndex =
    latestValidated === undefined ? -1 : assessments.indexOf(latestValidated)
  const lastValidatedView =
    lastValidatedIndex >= 0 ? assessmentViews[lastValidatedIndex] : undefined
  const lastValidatedAt =
    latestValidated === undefined ? undefined : finiteNumber(summary.lastAssessmentAt)

  const latestConstraints = latestAssessmentView?.retainedConstraints.items ?? []
  const dependencyReason = (laneId: string, dependency: string): ConstraintView | undefined =>
    latestConstraints.find(
      (constraint) => constraint.obligationId === laneId || constraint.obligationId === dependency,
    )
  const limitingDependencies: LimitingDependencyView[] = []
  for (const lane of [...lanes].sort((left, right) => compareText(left.id, right.id))) {
    for (const dependency of lane.dependencies) {
      const dependencyLane = laneById.get(dependency)
      const state: LimitingDependencyView['state'] =
        dependencyLane?.state === 'completed'
          ? 'satisfied'
          : dependencyLane === undefined
            ? 'unknown'
            : 'pending'
      if (state === 'satisfied') continue
      const constraint = dependencyReason(lane.id, dependency)
      limitingDependencies.push({
        laneId: safeIdentity(lane.id) ?? 'unknown',
        dependency: safeIdentity(dependency) ?? 'unknown',
        state,
        ...(dependencyLane === undefined ? {} : { dependencyLaneState: dependencyLane.state }),
        ...(constraint === undefined
          ? {}
          : { reason: constraint.reason, releaseCondition: constraint.releaseCondition }),
      })
    }
  }
  const laneViews: LaneView[] = [...lanes]
    .sort((left, right) => compareText(left.id, right.id))
    .map((lane): LaneView => {
      const attempt = latestAttempt(assignmentsByLane.get(lane.id) ?? [])
      const assignment: LaneAssignmentView =
        attempt === undefined
          ? { method: 'unassigned', confirmed: false }
          : {
              method: assignmentMethodOf(attempt.kind),
              kind: attempt.kind,
              state: attempt.attemptState,
              confirmed: attempt.attemptState === 'confirmed',
              ...(attempt.tag === undefined ? {} : { tag: safeIdentity(attempt.tag) }),
              ...(attempt.root === undefined ? {} : { root: worktreeIdentity(attempt.root) }),
              ...(attempt.childId === undefined ? {} : { childId: safeIdentity(attempt.childId) }),
              ...(attempt.runId === undefined ? {} : { runId: safeIdentity(attempt.runId) }),
              ...(attempt.failure === undefined ? {} : { failure: safeText(attempt.failure) }),
            }
      return {
        id: safeIdentity(lane.id) ?? 'unknown',
        unitId: safeIdentity(lane.unitId) ?? 'unknown',
        kind: lane.kind,
        state: lane.state,
        mode: lane.mode,
        ...(lane.owner === undefined ? {} : { owner: safeText(lane.owner) }),
        taskCoverage: safeList(lane.taskCoverage, 40, EXECUTION_PROJECTION_LIMITS.identity),
        paths: safeList(lane.paths, 40),
        dependencies: safeList(lane.dependencies, 40, EXECUTION_PROJECTION_LIMITS.identity),
        ...(lane.worktree === undefined ? {} : { worktree: worktreeIdentity(lane.worktree) }),
        ...(lane.branch === undefined ? {} : { branch: safeIdentity(lane.branch) }),
        ...(lane.baseRevision === undefined
          ? {}
          : { baseRevision: safeIdentity(lane.baseRevision) }),
        ...(lane.child === undefined
          ? {}
          : {
              child: {
                childId: safeIdentity(lane.child.childId) ?? 'unknown',
                parentPlanKey: safeIdentity(lane.child.parentPlanKey) ?? 'unknown',
                partitionRevision: lane.child.partitionRevision,
                taskIds: safeList(lane.child.taskIds, 40, EXECUTION_PROJECTION_LIMITS.identity),
                deliverableSubsets: safeList(
                  lane.child.deliverableSubsets,
                  40,
                  EXECUTION_PROJECTION_LIMITS.identity,
                ),
                paths: safeList(lane.child.paths, 40),
                mode: lane.child.mode,
                ...(lane.child.fingerprint === undefined
                  ? {}
                  : { fingerprint: safeIdentity(lane.child.fingerprint) }),
              },
            }),
        assignment,
      }
    })

  const unitLaneIds = new Map<string, string[]>()
  const coveredTasksByUnit = new Map<string, Set<string>>()
  for (const lane of [...lanes].sort((left, right) => compareText(left.id, right.id))) {
    const list = unitLaneIds.get(lane.unitId) ?? []
    list.push(safeIdentity(lane.id) ?? 'unknown')
    unitLaneIds.set(lane.unitId, list)
    const covered = coveredTasksByUnit.get(lane.unitId) ?? new Set<string>()
    for (const task of lane.taskCoverage) covered.add(task)
    coveredTasksByUnit.set(lane.unitId, covered)
  }
  const latestCovered = new Set(latestValidated?.coveredObligations ?? [])
  const outcomeViews: OutcomeCoverageView[] = summary.outcomes.map((outcome) => ({
    id: safeIdentity(outcome.id) ?? 'unknown',
    description: safeText(outcome.description) ?? 'unknown',
    laneIds: projectedList(
      unitLaneIds.get(outcome.id) ?? [],
      EXECUTION_PROJECTION_LIMITS.stringList,
    ),
    assessed: latestCovered.has(outcomeObligationId(outcome.id)),
  }))
  const unitViews: UnitCoverageView[] = summary.units
    .map((unit): UnitCoverageView => {
      const coveredTaskIds = coveredTasksByUnit.get(unit.id) ?? new Set<string>()
      const unitTaskIds = unit.tasks.filter((task) => coveredTaskIds.has(task))
      const uncovered = unit.tasks.filter((task) => !coveredTaskIds.has(task))
      const laneIds = unitLaneIds.get(unit.id) ?? []
      const state: UnitCoverageView['state'] =
        unitTaskIds.length === 0 && uncovered.length === 0
          ? laneIds.length > 0
            ? 'covered'
            : 'uncovered'
          : uncovered.length === 0
            ? 'covered'
            : unitTaskIds.length === 0
              ? 'uncovered'
              : 'partial'
      return {
        id: safeIdentity(unit.id) ?? 'unknown',
        ...(safeText(unit.change) === undefined ? {} : { change: safeText(unit.change) }),
        tasks: safeList(unit.tasks, 60, EXECUTION_PROJECTION_LIMITS.identity),
        paths: safeList(unit.paths, 40),
        laneIds: projectedList(laneIds, EXECUTION_PROJECTION_LIMITS.stringList),
        coveredTasks: projectedList(
          unitTaskIds.map((task) => safeIdentity(task) ?? 'unknown'),
          EXECUTION_PROJECTION_LIMITS.stringList,
        ),
        uncoveredTasks: projectedList(
          uncovered.map((task) => safeIdentity(task) ?? 'unknown'),
          EXECUTION_PROJECTION_LIMITS.stringList,
        ),
        state,
        assessed:
          latestValidated !== undefined &&
          unit.tasks.every((task) => latestCovered.has(taskObligationId(unit.id, task))),
      }
    })
    .sort((left, right) => compareText(left.id, right.id))
  const uncoveredObligations = safeList(latestValidated?.uncovered)
  const coveredObligations = safeList(latestValidated?.coveredObligations)
  const scopeStatus: ScopeCoverageView['status'] =
    latestValidated === undefined
      ? 'unknown'
      : latestValidated.uncovered.length > 0 ||
          unitViews.some((unit) => unit.state !== 'covered') ||
          outcomeViews.some((outcome) => !outcome.assessed)
        ? 'partial'
        : 'complete'
  const coverage: ScopeCoverageView = {
    status: scopeStatus,
    outcomes: projectedList(
      outcomeViews.sort((left, right) => compareText(left.id, right.id)),
      EXECUTION_PROJECTION_LIMITS.outcomes,
    ),
    units: projectedList(unitViews, EXECUTION_PROJECTION_LIMITS.units),
    counts: {
      outcomes: summary.outcomes.length,
      units: summary.units.length,
      tasks: summary.units.reduce((sum, unit) => sum + unit.tasks.length, 0),
      coveredTasks: summary.units.reduce(
        (sum, unit) =>
          sum +
          unit.tasks.filter((task) => coveredTasksByUnit.get(unit.id)?.has(task) ?? false).length,
        0,
      ),
      uncoveredTasks: summary.units.reduce(
        (sum, unit) =>
          sum +
          unit.tasks.filter((task) => !(coveredTasksByUnit.get(unit.id)?.has(task) ?? false))
            .length,
        0,
      ),
      coveredObligations: latestValidated?.coveredObligations.length ?? 0,
      uncoveredObligations: latestValidated?.uncovered.length ?? 0,
    },
    coveredObligations,
    uncoveredObligations,
    ...(latestValidated === undefined
      ? {}
      : { lastValidatedAssessmentId: safeIdentity(latestValidated.assessmentId) ?? 'unknown' }),
    ...(lastValidatedAt === undefined ? {} : { lastValidatedAt }),
    missing: latestValidated === undefined ? ['validated assessment'] : [],
  }

  const rawWaits = Object.values(registry.waits)
    .filter((wait) => wait.executionId === executionId)
    .sort(
      (left, right) =>
        left.firstWaitingAt - right.firstWaitingAt || compareText(left.laneId, right.laneId),
    )
  const queue: CapacityWaitView[] = rawWaits.map((wait, index) => {
    const ownOccupying: string[] = []
    let foreignCount = 0
    for (const id of wait.occupyingReservationIds) {
      if (ownIds.has(id)) ownOccupying.push(safeIdentity(id) ?? 'unknown')
      else foreignCount += 1
    }
    return {
      laneId: safeIdentity(wait.laneId) ?? 'unknown',
      requiredResource: wait.requiredResource,
      effectiveLimit: wait.effectiveLimit,
      firstWaitingAt: wait.firstWaitingAt,
      waitedMs: ageMs(now, finiteNumber(wait.firstWaitingAt)),
      ...(safeText(wait.releaseCondition) === undefined
        ? {}
        : { releaseCondition: safeText(wait.releaseCondition) }),
      queuePosition: index + 1,
      occupyingReservationCount: wait.occupyingReservationIds.length,
      foreignReservationCount: foreignCount,
      occupyingReservationIds: ownOccupying.slice(0, EXECUTION_PROJECTION_LIMITS.stringList),
    }
  })

  const bottleneckMap = new Map<string, BottleneckRecord>()
  for (const record of registry.bottlenecks[executionId] ?? []) bottleneckMap.set(record.id, record)
  if (latestAssessment !== undefined) {
    for (const record of latestAssessment.bottlenecks) {
      if (!bottleneckMap.has(record.id)) bottleneckMap.set(record.id, record)
    }
  }
  const bottlenecks = [...bottleneckMap.values()]
    .sort(
      (left, right) =>
        left.firstObservedAt - right.firstObservedAt || compareText(left.id, right.id),
    )
    .map((record) => projectBottleneck(record, now))

  const leadObligations = projectLeadObligations(observations?.leadObligations, executionId, now)
  const decisions = projectDecisions(observations?.decisions, executionId, now)
  const reviews = projectReviews(observations?.reviews, executionId)
  const integration = projectIntegration(observations?.integration, executionId)

  return {
    executionId: safeIdentity(executionId) ?? 'unknown',
    rootSessionId: safeIdentity(summary.rootSessionId) ?? 'unknown',
    ...(startedAt === undefined ? {} : { startedAt }),
    ...(endedAt === undefined ? {} : { endedAt }),
    state: summary.state,
    completion: summary.completion,
    parallel: summary.parallel,
    scopeRevision: summary.scopeRevision,
    generation: summary.generation,
    cancellationGeneration: summary.cancellationGeneration,
    writingLimit: summary.writingLimit,
    maxWriteLanes: summary.maxWriteLanes,
    outcomes: projectedList(
      summary.outcomes
        .map((outcome) => ({
          id: safeIdentity(outcome.id) ?? 'unknown',
          description: safeText(outcome.description) ?? 'unknown',
        }))
        .sort((left, right) => compareText(left.id, right.id)),
      EXECUTION_PROJECTION_LIMITS.outcomes,
    ),
    units: projectedList(
      summary.units
        .map(
          (unit): ExecutionUnitView => ({
            id: safeIdentity(unit.id) ?? 'unknown',
            ...(unit.change === undefined ? {} : { change: safeText(unit.change) }),
            tasks: safeList(unit.tasks, 60, EXECUTION_PROJECTION_LIMITS.identity),
            paths: safeList(unit.paths, 40),
          }),
        )
        .sort((left, right) => compareText(left.id, right.id)),
      EXECUTION_PROJECTION_LIMITS.units,
    ),
    coverage,
    lanes: projectedList(laneViews, EXECUTION_PROJECTION_LIMITS.lanes),
    queue: projectedList(queue, EXECUTION_PROJECTION_LIMITS.waits),
    limitingDependencies: projectedList(limitingDependencies, EXECUTION_PROJECTION_LIMITS.waits),
    bottlenecks: projectedList(bottlenecks, EXECUTION_PROJECTION_LIMITS.bottlenecks),
    assessments: {
      status: assessmentStatus,
      timer,
      route,
      usage,
      triggers: projectedList(
        triggerViews.map((trigger) => ({
          ...trigger,
          triggerId: trigger.triggerId,
        })),
        EXECUTION_PROJECTION_LIMITS.triggers,
      ),
      history: projectedList(assessmentViews, EXECUTION_PROJECTION_LIMITS.assessments),
      ...(latestAssessmentView === undefined ? {} : { lastAssessment: latestAssessmentView }),
      ...(lastValidatedView === undefined
        ? {}
        : {
            lastValidatedAssessmentId: lastValidatedView.assessmentId,
            ...(lastValidatedAt === undefined ? {} : { lastValidatedAt }),
          }),
      ...(oldestUncoveredAt === undefined ? {} : { oldestUncoveredAt }),
      ...(oldestUncoveredAgeMs === null ? {} : { oldestUncoveredAgeMs }),
      ...(overdueByMs === undefined ? {} : { overdueByMs }),
      gaps: {
        covered: latestValidated?.coveredObligations.length ?? 0,
        uncovered: latestValidated?.uncovered.length ?? 0,
        uncoveredObligations,
        missing:
          latestValidated === undefined
            ? assessments.length === 0
              ? ['assessment observations']
              : ['validated assessment for the current scope revision']
            : [],
      },
    },
    leadObligations: projectedList(leadObligations, EXECUTION_PROJECTION_LIMITS.obligations),
    decisions: projectedList(decisions, EXECUTION_PROJECTION_LIMITS.decisions),
    reviews: projectedList(reviews, EXECUTION_PROJECTION_LIMITS.reviews),
    integration: projectedList(integration, EXECUTION_PROJECTION_LIMITS.integration),
  }
}

function emptyForeignPressure(): ForeignPressureView {
  return {
    executionCount: null,
    writingOccupied: null,
    runtimeOccupied: null,
    queued: null,
    blocked: null,
  }
}

function emptyWorkspaceObservations(): WorkspaceObservationsView {
  const empty = <T>(): ProjectedList<T> => ({ items: [], total: 0, truncated: false })
  return {
    leadObligations: empty(),
    decisions: empty(),
    reviews: empty(),
    integration: empty(),
  }
}

export function unavailableExecutionProjection(
  generatedAt = Date.now(),
  reason = 'execution observations are unavailable',
): ExecutionProjection {
  const at = finiteNumber(generatedAt) ?? 0
  return {
    availability: 'unavailable',
    reason: safeText(reason) ?? 'execution observations are unavailable',
    generatedAt: at,
    executions: { items: [], total: 0, truncated: false },
    workspace: emptyWorkspaceObservations(),
    capacity: {
      repository: {
        limit: null,
        maxWriteLanes: null,
        ownOccupied: 0,
        foreignOccupied: null,
        totalOccupied: null,
        headroom: null,
        unknown: true,
      },
      runtime: {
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
      },
    },
    foreignPressure: emptyForeignPressure(),
    sessionReviews: emptySessionReviewsView(at),
  }
}

/**
 * Project one workspace's execution state. Own executions include every
 * authorized record, lane, queue entry, assessment and bottleneck; foreign
 * workspaces contribute only aggregate pressure counts.
 */
export function projectExecutionStatus(
  source: ExecutionProjectionSource | ExecutionRegistryState | undefined,
  scope: ExecutionProjectionScope,
): ExecutionProjection {
  if (source === undefined) return unavailableExecutionProjection(scope.now)
  const now = finiteNumber(scope.now) ?? 0
  if ('registry' in source && source.availability === 'unavailable') {
    return unavailableExecutionProjection(
      now,
      source.reason ?? 'the execution registry is unreadable or unverified',
    )
  }
  const registry = 'registry' in source ? source.registry : source
  const observations = 'registry' in source ? source.observations : undefined
  const workspaceId = scope.workspaceId
  const allSummaries = Object.values(registry.executions)
  const ownSummaries = allSummaries
    .filter((summary) => summary.workspaceId === workspaceId)
    .sort((left, right) => compareText(left.executionId, right.executionId))
  const foreignSummaries = allSummaries
    .filter((summary) => summary.workspaceId !== workspaceId)
    .sort((left, right) => compareText(left.executionId, right.executionId))
  const laneIndex = indexRegistryLanes(registry)
  const ownExecutionIds = new Set(ownSummaries.map((summary) => summary.executionId))
  const ownIds = new Set<string>()
  for (const summary of ownSummaries) {
    ownIds.add(summary.executionId)
    ownIds.add(summary.authorizationId)
    for (const outcome of summary.outcomes) ownIds.add(outcome.id)
    for (const unit of summary.units) {
      ownIds.add(unit.id)
      for (const task of unit.tasks) ownIds.add(task)
    }
    for (const lane of lanesForExecution(summary, laneIndex.byExecution)) {
      ownIds.add(lane.id)
      ownIds.add(lane.unitId)
      for (const task of lane.taskCoverage) ownIds.add(task)
    }
  }
  for (const attempt of Object.values(registry.assignments)) {
    if (ownExecutionIds.has(attempt.executionId)) {
      ownIds.add(attempt.assignmentId)
      ownIds.add(attempt.laneId)
    }
  }
  let ownWritingOccupied = 0
  const ownLanes = new Set<string>()
  for (const summary of ownSummaries) {
    for (const lane of lanesForExecution(summary, laneIndex.byExecution)) {
      if (ownLanes.has(`${summary.executionId}:${lane.id}`)) continue
      ownLanes.add(`${summary.executionId}:${lane.id}`)
      if (laneOccupiesWriting(lane)) ownWritingOccupied += 1
    }
  }
  let foreignWritingDerived = 0
  let foreignQueued = 0
  let foreignBlocked = 0
  const foreignLaneKeys = new Set<string>()
  for (const summary of foreignSummaries) {
    for (const lane of lanesForExecution(summary, laneIndex.byExecution)) {
      const key = `${summary.executionId}:${lane.id}`
      if (foreignLaneKeys.has(key)) continue
      foreignLaneKeys.add(key)
      if (laneOccupiesWriting(lane)) foreignWritingDerived += 1
      if (lane.state === 'capacity_wait') foreignQueued += 1
      if (lane.state === 'blocked') foreignBlocked += 1
    }
  }
  const repositoryObservation = observations?.capacity?.repository
  const observedForeignWriting = nonNegativeCount(repositoryObservation?.foreignWritingOccupied)
  const foreignWritingOccupied =
    observedForeignWriting === null ? foreignWritingDerived : observedForeignWriting
  const observedLimit = nonNegativeCount(repositoryObservation?.writingLimit)
  const summaryCeilings = ownSummaries
    .map((summary) => finiteNumber(summary.maxWriteLanes))
    .filter((value): value is number => value !== undefined && value > 0)
  const maxWriteLanes = summaryCeilings.length > 0 ? Math.min(...summaryCeilings) : null
  // Match the scheduler's effective repository limit and active occupancy using
  // the same merged lane view the projection displays.
  const capacityRegistry: ExecutionRegistryState = {
    ...registry,
    executions: Object.fromEntries(
      Object.entries(registry.executions).map(([id, entry]) => [
        id,
        { ...entry, lanes: lanesForExecution(entry, laneIndex.byExecution) },
      ]),
    ),
  }
  const schedulerEnvironment: SchedulerEnvironment =
    observedLimit === null ? {} : { repositoryWritingLimit: observedLimit }
  const schedulingCapacity = computeSchedulingCapacity(capacityRegistry, schedulerEnvironment)
  const ownAttemptIds = new Set(
    Object.values(registry.assignments)
      .filter((attempt) => ownExecutionIds.has(attempt.executionId))
      .map((attempt) => attempt.assignmentId),
  )
  let selectedRepository: (typeof schedulingCapacity.repositories)[string] | undefined
  for (const repositoryId of [...new Set(ownSummaries.map((entry) => entry.repositoryId))].sort(
    compareText,
  )) {
    const candidate = schedulingCapacity.repositories[repositoryId]
    if (candidate === undefined) continue
    if (
      selectedRepository === undefined ||
      candidate.available < selectedRepository.available ||
      (candidate.available === selectedRepository.available &&
        candidate.limit < selectedRepository.limit) ||
      (candidate.available === selectedRepository.available &&
        candidate.limit === selectedRepository.limit &&
        compareText(candidate.repositoryId, selectedRepository.repositoryId) < 0)
    )
      selectedRepository = candidate
  }
  let repositoryLimit: number | null
  let ownCapacityOccupied = ownWritingOccupied
  let repositoryForeignOccupied = foreignWritingOccupied
  let totalWritingOccupied = ownWritingOccupied + foreignWritingOccupied
  if (selectedRepository !== undefined) {
    repositoryLimit = selectedRepository.limit
    ownCapacityOccupied = selectedRepository.occupyingIds.filter((id) =>
      ownAttemptIds.has(id),
    ).length
    repositoryForeignOccupied =
      observedForeignWriting ?? Math.max(0, selectedRepository.occupied - ownCapacityOccupied)
    totalWritingOccupied = ownCapacityOccupied + repositoryForeignOccupied
  } else {
    repositoryLimit = observedLimit
  }
  const runtimeObservation = observations?.capacity?.runtime
  const runtimeLimit = nonNegativeCount(runtimeObservation?.limit)
  const runtimeOccupied = nonNegativeCount(runtimeObservation?.occupied)
  const runtimePending = nonNegativeCount(runtimeObservation?.pending)
  const runtimeForeign = nonNegativeCount(runtimeObservation?.foreignOccupied)
  const assessmentOccupants = nonNegativeCount(runtimeObservation?.assessmentOccupants)
  const reviewOccupants = nonNegativeCount(runtimeObservation?.reviewOccupants)
  const reservedAssessment = assessmentOccupants === null ? null : assessmentOccupants > 0 ? 0 : 1
  const reservedReview = reviewOccupants === null ? null : reviewOccupants > 0 ? 0 : 1
  const runtimeOccupiedTotal =
    runtimeOccupied === null ? null : runtimeOccupied + (runtimePending ?? 0)
  const runtimeHeadroom =
    runtimeLimit !== null &&
    runtimeOccupiedTotal !== null &&
    reservedAssessment !== null &&
    reservedReview !== null
      ? Math.max(0, runtimeLimit - runtimeOccupiedTotal - reservedAssessment - reservedReview)
      : null
  const foreignExecutions = foreignSummaries.length
  const executionViews = ownSummaries.map((summary) =>
    projectExecution(summary, registry, observations, laneIndex, ownIds, now),
  )
  const workspace: WorkspaceObservationsView = {
    leadObligations: projectedList(
      projectLeadObligations(observations?.leadObligations, undefined, now),
      EXECUTION_PROJECTION_LIMITS.obligations,
    ),
    decisions: projectedList(
      projectDecisions(observations?.decisions, undefined, now),
      EXECUTION_PROJECTION_LIMITS.decisions,
    ),
    reviews: projectedList(
      projectReviews(observations?.reviews, undefined),
      EXECUTION_PROJECTION_LIMITS.reviews,
    ),
    integration: projectedList(
      projectIntegration(observations?.integration, undefined),
      EXECUTION_PROJECTION_LIMITS.integration,
    ),
  }
  return {
    availability: 'available',
    generatedAt: now,
    executions: projectedList(executionViews, EXECUTION_PROJECTION_LIMITS.executions),
    workspace,
    sessionReviews: projectSessionReviews(
      registry.sessionReviews,
      workspaceId,
      now,
      scope.sessionId,
    ),
    capacity: {
      repository: {
        limit: repositoryLimit,
        maxWriteLanes,
        ownOccupied: ownCapacityOccupied,
        foreignOccupied: repositoryForeignOccupied,
        totalOccupied: totalWritingOccupied,
        headroom:
          repositoryLimit === null ? null : Math.max(0, repositoryLimit - totalWritingOccupied),
        unknown: repositoryLimit === null,
      },
      runtime: {
        limit: runtimeLimit,
        occupied: runtimeOccupied,
        pending: runtimePending,
        foreignOccupied: runtimeForeign,
        assessmentOccupants,
        reviewOccupants,
        reservedAssessment,
        reservedReview,
        headroom: runtimeHeadroom,
        unknown: runtimeLimit === null || runtimeOccupied === null,
      },
    },
    foreignPressure: {
      executionCount: foreignExecutions,
      writingOccupied: foreignWritingOccupied,
      runtimeOccupied: runtimeForeign,
      queued: foreignQueued,
      blocked: foreignBlocked,
    },
    ...(registry.changeLeads === undefined &&
    !ownSummaries.some((summary) => summary.units.some((unit) => unit.change !== undefined))
      ? {}
      : {
          changePortfolio: projectChangePortfolio(registry, {
            now,
            workspaceId,
            authorizedExecutionIds: ownExecutionIds,
            authorizedChanges: [
              ...new Set(
                ownSummaries.flatMap((summary) =>
                  summary.units
                    .map((unit) => unit.change)
                    .filter((change): change is string => change !== undefined),
                ),
              ),
            ],
          }),
        }),
  }
}
