import type { AssessmentTrigger, AssignmentAttempt, CapacityWait, ChangeLeadAssignment, CoverageReference, DeliveryMilestone, ExecutionLane, ExecutionRegistryState, ExecutionState, ExecutionSummary, LaneMode, LaneState, SessionReviewAction, SessionReviewActionKind, SessionReviewDelegationPolicy, SessionReviewDelegationSource, SessionReviewDelivery, SessionReviewObservedSession, SessionReviewOutcomeState, SessionReviewRedFlagKind, SessionReviewRegistryState, SessionReviewRole, SessionReviewSessionStatus, SessionReviewSeverity, SessionReviewStatus, SessionReviewTriggerCause } from './contracts.js';
/**
 * Read-only projection of the continuous execution registry. The projection
 * is a pure function: it never writes registry state, starts a worker, or
 * schedules an assessment. Foreign workspaces contribute aggregate pressure
 * only and every rendered string is redacted and bounded.
 */
export declare const EXECUTION_PROJECTION_LIMITS: {
    readonly executions: 20;
    readonly outcomes: 50;
    readonly units: 100;
    readonly lanes: 200;
    readonly triggers: 100;
    readonly assessments: 20;
    readonly partitions: 100;
    readonly constraints: 50;
    readonly bottlenecks: 100;
    readonly waits: 100;
    readonly obligations: 100;
    readonly decisions: 50;
    readonly reviews: 100;
    readonly integration: 50;
    readonly sessionReviews: 50;
    readonly sessionRedFlags: 100;
    readonly sessionFindings: 100;
    readonly sessionActions: 100;
    readonly sessionRemedyOutcomes: 100;
    readonly stringList: 100;
    readonly text: 240;
    readonly identity: 120;
};
export interface ProjectedList<T> {
    readonly items: readonly T[];
    readonly total: number;
    readonly truncated: boolean;
}
export interface ExecutionOutcomeView {
    readonly id: string;
    readonly description: string;
}
export interface ExecutionUnitView {
    readonly id: string;
    readonly change?: string;
    readonly tasks: readonly string[];
    readonly paths: readonly string[];
}
export interface OutcomeCoverageView {
    readonly id: string;
    readonly description: string;
    readonly laneIds: ProjectedList<string>;
    readonly assessed: boolean;
}
export interface UnitCoverageView {
    readonly id: string;
    readonly change?: string;
    readonly tasks: readonly string[];
    readonly paths: readonly string[];
    readonly laneIds: ProjectedList<string>;
    readonly coveredTasks: ProjectedList<string>;
    readonly uncoveredTasks: ProjectedList<string>;
    readonly state: 'covered' | 'partial' | 'uncovered';
    readonly assessed: boolean;
}
export interface ScopeCoverageView {
    readonly status: 'complete' | 'partial' | 'unknown';
    readonly outcomes: ProjectedList<OutcomeCoverageView>;
    readonly units: ProjectedList<UnitCoverageView>;
    readonly counts: {
        readonly outcomes: number;
        readonly units: number;
        readonly tasks: number;
        readonly coveredTasks: number;
        readonly uncoveredTasks: number;
        readonly coveredObligations: number;
        readonly uncoveredObligations: number;
    };
    readonly coveredObligations: readonly string[];
    readonly uncoveredObligations: readonly string[];
    readonly lastValidatedAssessmentId?: string;
    readonly lastValidatedAt?: number;
    readonly missing: readonly string[];
}
export interface LaneAssignmentView {
    readonly method: 'fresh_activation' | 'resident_continuation' | 'cold_resume' | 'unassigned';
    readonly kind?: AssignmentAttempt['kind'];
    readonly state?: AssignmentAttempt['attemptState'];
    readonly confirmed: boolean;
    readonly tag?: string;
    readonly root?: string;
    readonly childId?: string;
    readonly runId?: string;
    readonly failure?: string;
}
export interface LaneChildView {
    readonly childId: string;
    readonly parentPlanKey: string;
    readonly partitionRevision: number;
    readonly taskIds: readonly string[];
    readonly deliverableSubsets: readonly string[];
    readonly paths: readonly string[];
    readonly mode: LaneMode;
    readonly fingerprint?: string;
}
export interface LaneView {
    readonly id: string;
    readonly unitId: string;
    readonly kind: ExecutionLane['kind'];
    readonly state: LaneState;
    readonly mode: LaneMode;
    readonly owner?: string;
    readonly taskCoverage: readonly string[];
    readonly paths: readonly string[];
    readonly dependencies: readonly string[];
    readonly worktree?: string;
    readonly branch?: string;
    readonly baseRevision?: string;
    readonly child?: LaneChildView;
    readonly assignment: LaneAssignmentView;
}
export interface CapacityWaitView {
    readonly laneId: string;
    readonly requiredResource: CapacityWait['requiredResource'];
    readonly effectiveLimit: number;
    readonly firstWaitingAt: number;
    readonly waitedMs: number | null;
    readonly releaseCondition?: string;
    readonly queuePosition: number;
    readonly occupyingReservationCount: number;
    readonly foreignReservationCount: number;
    readonly occupyingReservationIds: readonly string[];
}
export interface LimitingDependencyView {
    readonly laneId: string;
    readonly dependency: string;
    readonly state: 'pending' | 'unknown' | 'satisfied';
    readonly dependencyLaneState?: LaneState;
    readonly reason?: string;
    readonly releaseCondition?: string;
}
export interface ConstraintView {
    readonly obligationId: string;
    readonly reason: string;
    readonly releaseCondition: string;
}
export interface PartitionView {
    readonly childId: string;
    readonly parentPlanKey: string;
    readonly partitionRevision: number;
    readonly taskIds: readonly string[];
    readonly deliverableSubsets: readonly string[];
    readonly paths: readonly string[];
    readonly mode: LaneMode;
    readonly status: 'proposed' | 'accepted' | 'queued' | 'active' | 'completed' | 'rejected';
    readonly laneId?: string;
    readonly laneState?: LaneState;
}
export interface RemedyView {
    readonly attempted: readonly string[];
    readonly expectedReleaseCondition: string;
    readonly observedOutcome?: string;
    readonly status: 'pending' | 'observed';
}
export interface BottleneckView {
    readonly id: string;
    readonly cause: string;
    readonly affectedLanes: readonly string[];
    readonly firstObservedAt: number | null;
    readonly lastProgressAt?: number;
    readonly ageMs: number | null;
    readonly owner: string;
    readonly remedies: RemedyView;
    readonly nextReviewAt: number | null;
    readonly reviewOverdue: boolean;
}
export interface AssessmentView {
    readonly assessmentId: string;
    readonly triggerIds: readonly string[];
    readonly scopeRevision: number;
    readonly inputDigest?: string;
    readonly coveredObligations: readonly string[];
    readonly coveredObligationCount: number;
    readonly uncoveredObligations: readonly string[];
    readonly uncoveredObligationCount: number;
    readonly proposedPartitions: ProjectedList<PartitionView>;
    readonly retainedConstraints: ProjectedList<ConstraintView>;
    readonly alternatives: readonly string[];
    readonly actions: readonly string[];
    readonly releaseConditions: readonly string[];
    readonly nextReviewAt: number | null;
    readonly suspension?: 'owner_decision' | 'external_wait';
}
export interface AssessmentRouteView {
    readonly provider: string | null;
    readonly model: string | null;
    readonly reasoningEffort: string | null;
    readonly status: 'available' | 'unavailable' | 'unknown';
    readonly reason?: string;
    readonly recovery?: string;
}
export interface UsageCauseView {
    readonly runs: number | null;
    readonly inputTokens: number | null;
    readonly outputTokens: number | null;
    readonly unknownUsage: boolean;
}
export interface AssessmentUsageView {
    readonly timer: UsageCauseView;
    readonly events: UsageCauseView;
    readonly unknownUsage: boolean;
}
export interface AssessmentTimerView {
    readonly state: 'armed' | 'suspended' | 'disarmed';
    readonly intervalSeconds: number | null;
    readonly nextAssessmentAt: number | null;
    readonly deadlineKnown: boolean;
    readonly overdue: boolean;
    readonly reason?: 'owner_decision' | 'external_wait';
    readonly releaseCondition?: string;
}
export interface TriggerFreshnessView {
    readonly triggerId: string;
    readonly kind: AssessmentTrigger['kind'];
    readonly observedAt: number | null;
    readonly scopeRevision: number;
    readonly ageMs: number | null;
    readonly dueAt: number | null;
    readonly status: 'pending' | 'validated' | 'overdue';
    readonly coveredByAssessmentId?: string;
    readonly overdue: boolean;
}
export interface ExecutionAssessmentsView {
    readonly status: 'pending' | 'validated' | 'overdue' | 'unavailable';
    readonly timer: AssessmentTimerView;
    readonly route: AssessmentRouteView;
    readonly usage: AssessmentUsageView;
    readonly triggers: ProjectedList<TriggerFreshnessView>;
    readonly history: ProjectedList<AssessmentView>;
    readonly lastAssessment?: AssessmentView;
    readonly lastValidatedAssessmentId?: string;
    readonly lastValidatedAt?: number;
    readonly oldestUncoveredAt?: number;
    readonly oldestUncoveredAgeMs?: number;
    readonly overdueByMs?: number;
    readonly gaps: {
        readonly covered: number;
        readonly uncovered: number;
        readonly uncoveredObligations: readonly string[];
        readonly missing: readonly string[];
    };
}
export interface LeadObligationView {
    readonly id: string;
    readonly executionId?: string;
    readonly kind?: string;
    readonly action: string;
    readonly state: 'pending' | 'delivered' | 'completed' | 'blocked' | 'unknown';
    readonly reason?: string;
    readonly dueAt?: number;
    readonly overdue: boolean;
    readonly recheckAt?: number;
    readonly recheckCondition?: string;
    readonly continuationAvailable: boolean | null;
    readonly continuationReason?: string;
}
export interface PendingDecisionView {
    readonly id: string;
    readonly executionId?: string;
    readonly question: string;
    readonly reason?: string;
    readonly requestedAt?: number;
    readonly ageMs: number | null;
    readonly releaseCondition?: string;
    readonly overdue: boolean;
}
export interface ReviewStageView {
    readonly unitId: string;
    readonly executionId?: string;
    readonly reviewId?: string;
    readonly stage: 'eligible' | 'admitted' | 'provider_attempt' | 'activated' | 'settled' | 'unknown';
    readonly admission: {
        readonly status: 'waiting' | 'admitted' | 'unknown';
        readonly at?: number;
        readonly latencyMs?: number;
    };
    readonly runtimeActivation: {
        readonly status: 'not_started' | 'attempted' | 'waiting' | 'activated' | 'rejected' | 'unknown';
        readonly at?: number;
        readonly latencyMs?: number;
        readonly reason?: string;
    };
    readonly waitingForRuntime: boolean;
    readonly providerAttempted: boolean;
    readonly retries: number | null;
    readonly verdict?: string;
}
export interface IntegrationActivityView {
    readonly id: string;
    readonly executionId?: string;
    readonly unitId?: string;
    readonly target?: string;
    readonly state: 'waiting' | 'in_progress' | 'completed' | 'blocked' | 'unknown';
    readonly receivedAt?: number;
    readonly startedAt?: number;
    readonly completedAt?: number;
    readonly reason?: string;
}
export interface SessionReviewObligationView {
    readonly id: string;
    readonly sessionId?: string;
    readonly description: string;
    readonly status: 'open' | 'completed';
    readonly source: 'owner_request' | 'plan' | 'review' | 'observed';
    readonly observedAt: number;
    readonly updatedAt: number;
    readonly completedAt?: number;
    readonly owner?: string;
    readonly nextAction?: string;
    readonly requiresOwnerDecision?: boolean;
    readonly evidence: readonly string[];
}
export interface SessionReviewRedFlagView {
    readonly id: string;
    readonly kind: SessionReviewRedFlagKind | 'unknown';
    readonly severity: SessionReviewSeverity;
    readonly subject: string;
    readonly summary: string;
    readonly evidence: readonly string[];
    readonly firstSeenAt: number;
    readonly lastSeenAt: number;
    readonly suggestedOwner?: string;
    readonly suggestedAction?: string;
    readonly fingerprint?: string;
    readonly active: boolean;
}
export interface SessionReviewFindingView {
    readonly id: string;
    readonly severity: SessionReviewSeverity;
    readonly title: string;
    readonly description: string;
    readonly evidence: readonly string[];
    readonly obligationId?: string;
    readonly bottleneckId?: string;
    readonly owner?: string;
    readonly suggestedAction?: string;
}
export interface SessionReviewActionView {
    readonly id: string;
    readonly kind: SessionReviewActionKind | 'unknown';
    readonly delivery: SessionReviewDelivery | 'unknown';
    readonly description: string;
    readonly reason?: string;
    readonly owner: string;
    readonly status: SessionReviewAction['status'];
    readonly obligationId?: string;
    readonly bottleneckId?: string;
    readonly laneId?: string;
    readonly expectedEffect?: string;
    readonly verificationCriterion?: string;
    readonly blockedReason?: string;
    readonly createdAt: number;
    readonly executedAt?: number;
}
export interface SessionReviewRemedyOutcomeView {
    readonly bottleneckId: string;
    readonly actionId?: string;
    readonly outcome: SessionReviewOutcomeState | 'unknown';
    readonly observedAt: number;
    readonly evidence: string;
}
export interface SessionReviewUsageView {
    readonly timer: UsageCauseView;
    readonly events: UsageCauseView;
    readonly retries: number | null;
    readonly unknownUsage: boolean;
}
export interface SessionReviewView {
    readonly reviewId: string;
    readonly rootSessionId: string;
    readonly cause: SessionReviewTriggerCause;
    readonly status: SessionReviewStatus;
    readonly capturedAt: number;
    readonly validatedAt?: number;
    readonly nextReviewAt: number | null;
    readonly overdueSince?: number;
    readonly overdueCause?: string;
    readonly routeKind?: 'flash_subagent' | 'lead_read_only';
    readonly provider?: string;
    readonly model?: string;
    readonly attempts: number;
    readonly retries: number;
    readonly coveredSessionIds: readonly string[];
    readonly coveredObligations: readonly string[];
    readonly uncoveredObligations: readonly string[];
    readonly coveredObligationCount: number;
    readonly uncoveredObligationCount: number;
    readonly missingObligations: ProjectedList<SessionReviewObligationView>;
    readonly redFlags: ProjectedList<SessionReviewRedFlagView>;
    readonly findings: ProjectedList<SessionReviewFindingView>;
    readonly actions: ProjectedList<SessionReviewActionView>;
    readonly remedyOutcomes: ProjectedList<SessionReviewRemedyOutcomeView>;
    readonly usage: SessionReviewUsageView;
    readonly summary?: string;
    readonly error?: string;
    readonly capabilityGap?: string;
}
export interface SessionReviewSessionView {
    readonly sessionId: string;
    readonly rootSessionId: string;
    readonly parentSessionId?: string;
    readonly role: SessionReviewRole;
    readonly status: SessionReviewSessionStatus;
    readonly reviewState: SessionReviewStatus;
    readonly activeMs: number;
    readonly nextDueActiveMs: number;
    readonly remainingActiveMs: number;
    readonly nextDueAt: number | null;
    readonly nextReviewAt: number | null;
    readonly lastAccountedAt: number;
    readonly due: boolean;
    readonly dueSince?: number;
    readonly pauseReason?: SessionReviewObservedSession['pauseReason'];
    readonly childDelegation: SessionReviewDelegationPolicy;
    readonly delegationSource: SessionReviewDelegationSource;
    readonly firstSeenAt: number;
    readonly updatedAt: number;
    readonly stoppedAt?: number;
    readonly completedAt?: number;
    readonly lastProgressAt?: number;
    readonly lastMilestoneAt?: number;
    readonly lastReviewAt?: number;
    readonly lastActivityKind?: string;
    readonly obligations: ProjectedList<SessionReviewObligationView>;
    readonly coveredObligations: readonly string[];
    readonly uncoveredObligations: readonly string[];
    readonly redFlags: ProjectedList<SessionReviewRedFlagView>;
    readonly findings: ProjectedList<SessionReviewFindingView>;
    readonly actions: ProjectedList<SessionReviewActionView>;
    readonly remedyOutcomes: ProjectedList<SessionReviewRemedyOutcomeView>;
    readonly usage: SessionReviewUsageView;
    readonly latestReview?: SessionReviewView;
}
export interface SessionReviewsTotals {
    readonly sessions: number;
    readonly reviews: number;
    readonly obligations: number;
    readonly coveredObligations: number;
    readonly uncoveredObligations: number;
    readonly redFlags: number;
    readonly activeRedFlags: number;
    readonly findings: number;
    readonly actions: number;
    readonly remedyOutcomes: number;
}
export interface SessionReviewsView {
    readonly generatedAt: number;
    readonly sessions: ProjectedList<SessionReviewSessionView>;
    readonly reviews: ProjectedList<SessionReviewView>;
    readonly totals: SessionReviewsTotals;
}
export interface ExecutionView {
    readonly executionId: string;
    readonly rootSessionId: string;
    readonly startedAt?: number;
    readonly endedAt?: number;
    readonly state: ExecutionState;
    readonly completion: ExecutionSummary['completion'];
    readonly parallel: boolean;
    readonly scopeRevision: number;
    readonly generation: number;
    readonly cancellationGeneration: number;
    readonly writingLimit: number;
    readonly maxWriteLanes: number;
    readonly outcomes: ProjectedList<ExecutionOutcomeView>;
    readonly units: ProjectedList<ExecutionUnitView>;
    readonly coverage: ScopeCoverageView;
    readonly lanes: ProjectedList<LaneView>;
    readonly queue: ProjectedList<CapacityWaitView>;
    readonly limitingDependencies: ProjectedList<LimitingDependencyView>;
    readonly bottlenecks: ProjectedList<BottleneckView>;
    readonly assessments: ExecutionAssessmentsView;
    readonly leadObligations: ProjectedList<LeadObligationView>;
    readonly decisions: ProjectedList<PendingDecisionView>;
    readonly reviews: ProjectedList<ReviewStageView>;
    readonly integration: ProjectedList<IntegrationActivityView>;
}
export interface RepositoryCapacityView {
    readonly limit: number | null;
    readonly maxWriteLanes: number | null;
    readonly ownOccupied: number;
    readonly foreignOccupied: number | null;
    readonly totalOccupied: number | null;
    readonly headroom: number | null;
    readonly unknown: boolean;
}
export interface RuntimeCapacityView {
    readonly limit: number | null;
    readonly occupied: number | null;
    readonly pending: number | null;
    readonly foreignOccupied: number | null;
    readonly assessmentOccupants: number | null;
    readonly reviewOccupants: number | null;
    readonly reservedAssessment: number | null;
    readonly reservedReview: number | null;
    readonly headroom: number | null;
    readonly unknown: boolean;
}
export interface ExecutionCapacityView {
    readonly repository: RepositoryCapacityView;
    readonly runtime: RuntimeCapacityView;
    readonly coverageReference?: CoverageReference;
}
export interface ForeignPressureView {
    readonly executionCount: number | null;
    readonly writingOccupied: number | null;
    readonly runtimeOccupied: number | null;
    readonly queued: number | null;
    readonly blocked: number | null;
}
export interface ExecutionProjection {
    readonly availability: 'available' | 'unavailable';
    readonly reason?: string;
    readonly generatedAt: number;
    readonly executions: ProjectedList<ExecutionView>;
    readonly workspace: WorkspaceObservationsView;
    readonly capacity: ExecutionCapacityView;
    readonly foreignPressure: ForeignPressureView;
    readonly changePortfolio?: ChangePortfolioView;
    readonly sessionReviews?: SessionReviewsView;
}
export interface ChangePortfolioEntryView {
    readonly change: string;
    readonly phase: ChangeLeadAssignment['phase'];
    readonly state: 'active' | 'waiting' | 'blocked' | 'delivered';
    readonly accountableLead?: string;
    readonly assignmentId: string;
    readonly generation: number;
    readonly milestone: DeliveryMilestone;
    readonly preparedForVerification: boolean;
    readonly readyForMerge: boolean;
    readonly merged: boolean;
    readonly reviewState?: string;
    readonly unmetDependency?: string;
    readonly nextAction?: string;
    readonly outstandingObligations: readonly string[];
    readonly outstandingCount: number;
}
export interface ChangePortfolioView {
    readonly generatedAt: number;
    readonly totalChanges: number;
    readonly progress: {
        readonly delivered: number;
        readonly merged: number;
        readonly readyForMerge: number;
        readonly preparedForVerification: number;
        readonly active: number;
        readonly waiting: number;
        readonly blocked: number;
        readonly outstandingObligations: number;
    };
    readonly complete: boolean;
    readonly changes: ProjectedList<ChangePortfolioEntryView>;
    readonly offset: number;
    readonly limit: number;
    readonly nextOffset?: number;
}
export interface ChangePortfolioOptions {
    readonly now: number;
    readonly workspaceId?: string;
    /** Authorized root execution ids for the requesting worktree; isolates neighboring worktrees. */
    readonly authorizedExecutionIds?: ReadonlySet<string>;
    /** Changes authorized for the requesting execution; missing assignments stay unresolved. */
    readonly authorizedChanges?: readonly string[];
    readonly limit?: number;
    readonly offset?: number;
    readonly change?: string;
    readonly dependencyBlockers?: Readonly<Record<string, string>>;
}
/** Bounded portfolio projection over persisted logical Change Lead assignments. */
export declare function projectChangePortfolio(state: ExecutionRegistryState, options: ChangePortfolioOptions): ChangePortfolioView;
/** Observations with no confirmed execution attribution, kept workspace-scoped. */
export interface WorkspaceObservationsView {
    readonly leadObligations: ProjectedList<LeadObligationView>;
    readonly decisions: ProjectedList<PendingDecisionView>;
    readonly reviews: ProjectedList<ReviewStageView>;
    readonly integration: ProjectedList<IntegrationActivityView>;
}
export interface AssessmentRouteObservation {
    readonly provider?: string;
    readonly model?: string;
    readonly reasoningEffort?: string;
    readonly available?: boolean;
    readonly reason?: string;
    readonly recovery?: string;
}
export interface UsageCauseObservation {
    readonly runs?: number;
    readonly inputTokens?: number;
    readonly outputTokens?: number;
    readonly unknown?: boolean;
}
export interface ExecutionUsageObservation {
    readonly timer?: UsageCauseObservation;
    readonly events?: UsageCauseObservation;
    readonly unknown?: boolean;
}
export interface ExecutionCapacityObservation {
    readonly repository?: {
        readonly writingLimit?: number;
        readonly foreignWritingOccupied?: number;
    };
    readonly runtime?: {
        readonly limit?: number;
        readonly occupied?: number;
        readonly pending?: number;
        readonly foreignOccupied?: number;
        readonly assessmentOccupants?: number;
        readonly reviewOccupants?: number;
    };
}
export interface LeadObligationObservation {
    readonly id: string;
    readonly executionId?: string;
    readonly kind?: string;
    readonly action: string;
    readonly state?: 'pending' | 'delivered' | 'completed' | 'blocked' | 'unknown';
    readonly reason?: string;
    readonly dueAt?: number;
    readonly recheckAt?: number;
    readonly recheckCondition?: string;
    readonly continuation?: {
        readonly available?: boolean;
        readonly reason?: string;
    };
}
export interface PendingDecisionObservation {
    readonly id: string;
    readonly executionId?: string;
    readonly question: string;
    readonly reason?: string;
    readonly requestedAt?: number;
    readonly releaseCondition?: string;
    readonly requiredBy?: number;
}
export interface ReviewStageObservation {
    readonly unitId: string;
    readonly executionId?: string;
    readonly reviewId?: string;
    readonly eligibleAt?: number;
    readonly admittedAt?: number;
    readonly providerAttemptAt?: number;
    readonly activationAt?: number;
    readonly settledAt?: number;
    readonly verdict?: 'PASS' | 'FINDINGS' | 'ERROR' | 'pending' | 'unknown';
    readonly retries?: number;
    readonly failure?: string;
}
export interface IntegrationActivityObservation {
    readonly id: string;
    readonly executionId?: string;
    readonly unitId?: string;
    readonly target?: string;
    readonly state?: IntegrationActivityView['state'];
    readonly receivedAt?: number;
    readonly startedAt?: number;
    readonly completedAt?: number;
    readonly reason?: string;
}
export interface ExecutionObservations {
    readonly capacity?: ExecutionCapacityObservation;
    readonly assessmentRoute?: AssessmentRouteObservation;
    readonly usage?: ExecutionUsageObservation;
    /** Per-execution usage attribution; unattributed global metrics are never shown to a run. */
    readonly usageByExecution?: Readonly<Record<string, ExecutionUsageObservation>>;
    readonly leadObligations?: readonly LeadObligationObservation[];
    readonly decisions?: readonly PendingDecisionObservation[];
    readonly reviews?: readonly ReviewStageObservation[];
    readonly integration?: readonly IntegrationActivityObservation[];
}
export interface ExecutionProjectionSource {
    readonly registry: ExecutionRegistryState;
    readonly observations?: ExecutionObservations;
    /** Set when the persisted registry could not be read, parsed or verified. */
    readonly availability?: 'available' | 'unavailable';
    readonly reason?: string;
}
export interface ExecutionProjectionScope {
    readonly workspaceId: string;
    readonly now: number;
    /** Optional session scope for Session Execution Review visibility. */
    readonly sessionId?: string;
}
export declare function emptySessionReviewsView(generatedAt?: number): SessionReviewsView;
/** Read-only Session Execution Review projection, isolated by workspace and session. */
export declare function projectSessionReviews(state: SessionReviewRegistryState | undefined, workspaceId: string, now: number, sessionId?: string): SessionReviewsView;
/**
 * Defensive session scope for a projection returned by an older provider.
 * Returns a new projection; the provider's value is never mutated.
 */
export declare function scopeExecutionProjectionToSession(projection: ExecutionProjection, sessionId: string): ExecutionProjection;
export declare function unavailableExecutionProjection(generatedAt?: number, reason?: string): ExecutionProjection;
/**
 * Project one workspace's execution state. Own executions include every
 * authorized record, lane, queue entry, assessment and bottleneck; foreign
 * workspaces contribute only aggregate pressure counts.
 */
export declare function projectExecutionStatus(source: ExecutionProjectionSource | ExecutionRegistryState | undefined, scope: ExecutionProjectionScope): ExecutionProjection;
