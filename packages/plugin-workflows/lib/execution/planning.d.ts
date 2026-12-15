import { type ReviewerMap } from '../review.js';
import { type AssessmentResult, type AssessmentTrigger, type AssessmentTriggerKind, type AssignmentAttempt, type AuthorizationRecord, type ExecutableUnit, type ExecutionChild, type ExecutionError, type ExecutionFailureCode, type ExecutionLane, type LaneMode } from './contracts.js';
import { type ConflictOrder, type LanePrerequisite, type SharedOutputPolicy } from './dependencies.js';
/** Default assessment route is the configured `reviewers.flash` entry, never a review. */
export declare const ASSESSMENT_ROUTE_TARGET = "flash";
export declare const ASSESSMENT_BOUNDS: {
    readonly maxInputCharacters: 32000;
    readonly maxOutputTokens: 4096;
    readonly maxOutputBytes: 65536;
    readonly timeoutMs: 120000;
    readonly maxAttempts: 2;
    readonly retryDelayMs: 1000;
};
export declare const ASSESSMENT_OVERDUE_AFTER_MS = 60000;
export declare const ASSESSMENT_RECONCILE_AFTER_MS = 5000;
export type AssessmentIssueCode = 'STALE_REVISION' | 'STALE_INPUT' | 'PARTIAL_COVERAGE' | 'UNSUPPORTED_SERIAL_CLAIM' | 'UNCOVERED_WORK' | 'EMPTY_REMAINDER_UNPROVEN' | 'INVALID_ASSESSMENT' | 'INVALID_PARTITION' | 'INVALID_CHILD_ID' | 'INVALID_FINGERPRINT' | 'INVALID_PATH' | 'PATH_NOT_AUTHORIZED' | 'UNKNOWN_TASK' | 'INCOMPLETE_PARTITION' | 'DUPLICATE_CHILD_ID' | 'DUPLICATE_TASK_COVERAGE' | 'UNKNOWN_PREREQUISITE' | 'DEPENDENCY_CYCLE' | 'RELINQUISHMENT_REQUIRED' | 'WRITE_CONFLICT' | 'SHARED_OUTPUT_CONFLICT' | 'CAPABILITY_UNAVAILABLE' | 'OWNER_DECISION_REQUIRED' | 'INPUT_TOO_LARGE' | 'TIMEOUT' | 'OUTPUT_TOO_LARGE' | 'INVALID_RESULT' | 'EXECUTION_STOPPED';
export interface AssessmentError {
    readonly code: AssessmentIssueCode;
    readonly executionCode: ExecutionFailureCode;
    readonly message: string;
    readonly executionId: string | null;
    readonly laneId: string | null;
    readonly retryable: boolean;
    readonly requiresOwner: boolean;
    readonly details: Readonly<Record<string, unknown>>;
}
export declare function assessmentError(code: AssessmentIssueCode, message: string, options?: {
    readonly executionId?: string | null;
    readonly laneId?: string | null;
    readonly retryable?: boolean;
    readonly requiresOwner?: boolean;
    readonly details?: Readonly<Record<string, unknown>>;
}): AssessmentError;
/** Convert a structured assessment issue to the shared execution error shape. */
export declare function toExecutionError(error: AssessmentError, overrides?: {
    readonly executionId?: string | null;
    readonly laneId?: string | null;
}): ExecutionError;
export interface ObligationRecord {
    readonly id: string;
    readonly kind: 'outcome' | 'task' | 'derived';
    readonly outcomeId?: string;
    readonly unitId?: string;
    readonly taskId?: string;
    readonly description?: string;
}
export declare function outcomeObligationId(outcomeId: string): string;
export declare function taskObligationId(unitId: string, taskId: string): string;
export declare function reviewObligationId(planKey: string): string;
/** Complete accepted inventory, independent of any model-declared lanes. */
export declare function acceptedObligations(authorization: Pick<AuthorizationRecord, 'outcomes'>, units: readonly ExecutableUnit[], derived?: readonly ObligationRecord[]): readonly ObligationRecord[];
export declare function executionChildFingerprint(child: Omit<ExecutionChild, 'fingerprint'>): string;
export declare function createExecutionChild(input: Omit<ExecutionChild, 'fingerprint'>): ExecutionChild;
export interface AssessmentRestrictions {
    readonly childDelegation: 'allowed' | 'forbidden';
    /** False when only implementation delegation is forbidden; assessment still uses Flash. */
    readonly implementationDelegationAllowed?: boolean;
    readonly providerAvailable?: (provider: string) => boolean;
}
export interface FlashAssessmentRoute {
    readonly kind: 'flash_subagent';
    readonly targetId: typeof ASSESSMENT_ROUTE_TARGET;
    readonly provider: string;
    readonly model?: string;
    readonly reasoningEffort?: string;
    readonly agentOptions?: Readonly<Record<string, unknown>>;
    readonly readOnly: true;
    readonly reviewAuthority: false;
    readonly bounds: typeof ASSESSMENT_BOUNDS;
}
export interface LeadAssessmentRoute {
    readonly kind: 'lead_read_only';
    readonly targetId: 'lead';
    readonly readOnly: true;
    readonly reviewAuthority: false;
    readonly bounds: typeof ASSESSMENT_BOUNDS;
}
export type AssessmentRoute = FlashAssessmentRoute | LeadAssessmentRoute;
export type AssessmentRouteDecision = {
    readonly ok: true;
    readonly route: AssessmentRoute;
} | {
    readonly ok: false;
    readonly error: AssessmentError;
};
export declare function resolveAssessmentRoute(reviewers: ReviewerMap, restrictions: AssessmentRestrictions, executionId?: string): AssessmentRouteDecision;
export type MandatoryReviewDecision = {
    readonly required: false;
    readonly status: 'not_required';
} | {
    readonly required: true;
    readonly status: 'available';
    readonly route: 'child_reviewer' | 'authenticated_alternative';
} | {
    readonly required: true;
    readonly status: 'blocked';
    readonly code: 'OWNER_DECISION_REQUIRED';
    readonly message: string;
    readonly requiresOwner: true;
    readonly noChildStarted: true;
};
export declare function resolveMandatoryReview(input: {
    readonly required: boolean;
    readonly restrictions: Pick<AssessmentRestrictions, 'childDelegation'>;
    readonly authenticatedResolution?: boolean;
}): MandatoryReviewDecision;
export interface AssessmentRequest {
    readonly executionId: string;
    readonly assessmentId: string;
    readonly inputDigest: string;
    readonly scopeRevision: number;
    readonly triggerIds: readonly string[];
    readonly obligations: readonly string[];
    readonly settledObligations: readonly string[];
    readonly route: AssessmentRoute;
    readonly prompt: string;
    readonly payload: string;
    readonly readOnly: true;
    readonly reviewAuthority: false;
    readonly bounds: typeof ASSESSMENT_BOUNDS;
}
export declare function buildAssessmentRequest(context: AssessmentContext, routeDecision: AssessmentRouteDecision): {
    readonly ok: true;
    readonly request: AssessmentRequest;
} | {
    readonly ok: false;
    readonly error: AssessmentError;
};
export interface AssessmentRunSuccess {
    readonly ok: true;
    readonly result: unknown;
    readonly attempts: number;
    readonly elapsedMs: number;
    readonly route: AssessmentRoute;
}
export interface AssessmentRunFailure {
    readonly ok: false;
    readonly error: AssessmentError;
    readonly attempts: number;
    readonly elapsedMs: number;
    readonly route: AssessmentRoute;
    readonly boundedRecovery: {
        readonly action: string;
        readonly maxAttempts: number;
        readonly retryAfterMs: number;
    };
}
export type AssessmentRunOutcome = AssessmentRunSuccess | AssessmentRunFailure;
/** Exact launch request handed to the real subagent adapter boundary. */
export interface AssessmentRunnerRequest {
    readonly provider: string;
    readonly prompt: string;
    readonly label: string;
    readonly delivery: 'caller';
    readonly readOnly: true;
    readonly reviewAuthority: false;
    readonly bounds: typeof ASSESSMENT_BOUNDS;
    readonly model?: string;
    readonly reasoningEffort?: string;
    readonly agentOptions?: Readonly<Record<string, unknown>>;
}
export interface AssessmentRunnerResult {
    readonly completed: boolean;
    readonly result?: unknown;
    readonly text?: string;
    readonly error?: string;
}
export interface AssessmentRunner {
    run(request: AssessmentRunnerRequest, signal?: AbortSignal): Promise<AssessmentRunnerResult>;
}
/** Build the read-only launch request without dropping effective provider options. */
export declare function buildAssessmentLaunch(request: AssessmentRequest): AssessmentRunnerRequest;
/**
 * Run one bounded planner with timeout, retry and output caps. A slow planner
 * returns a structured failure; it never delays other ready work.
 */
export declare function runBoundedAssessment(options: {
    readonly request: AssessmentRequest;
    readonly run: (request: AssessmentRequest, signal: AbortSignal) => Promise<unknown>;
    readonly signal?: AbortSignal;
    /** Test seam; defaults to the route bound. */
    readonly timeoutMs?: number;
    readonly retryDelayMs?: number;
}): Promise<AssessmentRunOutcome>;
/**
 * Run the bounded assessment through the real subagent adapter boundary,
 * preserving the effective Flash provider/options and the read-only bounds.
 */
export declare function runAssessmentWithRunner(options: {
    readonly request: AssessmentRequest;
    readonly runner: AssessmentRunner;
    readonly signal?: AbortSignal;
    readonly timeoutMs?: number;
    readonly retryDelayMs?: number;
}): Promise<AssessmentRunOutcome>;
export interface PartitionParent {
    readonly planKey: string;
    readonly parentLaneId?: string;
    readonly headingFingerprint: string;
    readonly unfinishedTaskIds: readonly string[];
    readonly requiredDeliverables?: readonly string[];
    readonly paths: readonly string[];
    readonly mode: LaneMode;
    readonly state?: ExecutionLane['state'];
    readonly hasActiveAssignment?: boolean;
}
export interface VerifiedRelinquishment {
    readonly laneId: string;
    readonly verifiedAt: number;
    readonly revision: string;
    readonly releasedTaskIds: readonly string[];
    readonly releasedPaths: readonly string[];
    readonly executionId?: string;
    readonly scopeRevision?: number;
    readonly attemptId?: string;
    readonly generation?: number;
    readonly fingerprint?: string;
}
export interface PartitionIssue {
    readonly code: AssessmentIssueCode;
    readonly childId?: string;
    readonly obligationId?: string;
    readonly message: string;
    readonly details?: Readonly<Record<string, unknown>>;
}
export interface RejectedPartition {
    readonly childId: string;
    readonly issues: readonly PartitionIssue[];
}
export interface ExecutionPartitionInput {
    readonly executionId: string;
    readonly scopeRevision: number;
    readonly parent: PartitionParent;
    readonly proposed: readonly ExecutionChild[];
    readonly dependencies?: Readonly<Record<string, readonly string[]>>;
    readonly sharedOutputs?: Readonly<Record<string, SharedOutputPolicy>>;
    readonly sharedOutputPaths?: readonly string[];
    readonly allowedPaths?: readonly string[];
    readonly existingLanes?: readonly ExecutionLane[];
    readonly assignments?: readonly AssignmentAttempt[];
    readonly verifiedRelinquishments?: readonly VerifiedRelinquishment[];
    readonly knownTargets?: readonly string[];
}
export interface ExecutionPartitionOutcome {
    readonly ok: boolean;
    readonly accepted: readonly ExecutionChild[];
    readonly rejected: readonly RejectedPartition[];
    readonly issues: readonly PartitionIssue[];
    readonly ordering: readonly ConflictOrder[];
    readonly uncoveredTaskIds: readonly string[];
    readonly missingDeliverables: readonly string[];
}
/**
 * Validate a proposed execution-child partition: membership, fingerprints,
 * task/deliverable coverage, write boundaries, shared outputs, prerequisites
 * and safe relinquishment. Invalid children are withheld while valid siblings
 * remain accepted and eligible.
 */
export declare function validateExecutionPartition(input: ExecutionPartitionInput): ExecutionPartitionOutcome;
export interface ProposedPartitionContext {
    readonly executionId: string;
    readonly scopeRevision: number;
    readonly authorization: AuthorizationRecord;
    readonly units: readonly ExecutableUnit[];
    readonly settledObligations?: readonly string[];
    readonly lanes?: readonly ExecutionLane[];
    readonly assignments?: readonly AssignmentAttempt[];
    readonly partitionDependencies?: Readonly<Record<string, readonly string[]>>;
    readonly sharedOutputs?: Readonly<Record<string, SharedOutputPolicy>>;
    readonly sharedOutputPaths?: readonly string[];
    readonly verifiedRelinquishments?: readonly VerifiedRelinquishment[];
    readonly partitionParents?: Readonly<Record<string, PartitionParent>>;
    readonly knownTargets?: readonly string[];
    readonly proposed: readonly ExecutionChild[];
}
export interface ProposedPartitionsOutcome {
    readonly accepted: readonly ExecutionChild[];
    readonly rejected: readonly RejectedPartition[];
    readonly ordering: readonly ConflictOrder[];
    readonly issues: readonly PartitionIssue[];
    readonly missingDeliverables: readonly MissingDeliverable[];
}
export interface MissingDeliverable {
    readonly parentPlanKey: string;
    readonly deliverable: string;
}
/** Validate proposed partitions independently per parent plan lane. */
export declare function validateProposedPartitions(context: ProposedPartitionContext): ProposedPartitionsOutcome;
export interface AssessmentContext {
    readonly executionId: string;
    readonly authorization: AuthorizationRecord;
    readonly units: readonly ExecutableUnit[];
    readonly inputDigest: string;
    readonly assessmentId: string;
    /** Current scope revision; defaults to the authorization revision. */
    readonly scopeRevision?: number;
    readonly capturedTriggers: readonly AssessmentTrigger[];
    readonly derivedObligations?: readonly ObligationRecord[];
    readonly settledObligations?: readonly string[];
    readonly lanes?: readonly ExecutionLane[];
    readonly assignments?: readonly AssignmentAttempt[];
    readonly partitionDependencies?: Readonly<Record<string, readonly string[]>>;
    readonly sharedOutputs?: Readonly<Record<string, SharedOutputPolicy>>;
    readonly sharedOutputPaths?: readonly string[];
    readonly verifiedRelinquishments?: readonly VerifiedRelinquishment[];
    readonly partitionParents?: Readonly<Record<string, PartitionParent>>;
    readonly knownTargets?: readonly string[];
    readonly planHeadings?: readonly string[];
    readonly observations?: unknown;
}
export interface AssessmentCoverageGap {
    readonly obligationId: string;
    readonly reason: string;
    readonly source: 'uncovered' | 'rejected_partition' | 'missing_deliverable';
    readonly deliverable?: string;
    readonly parentPlanKey?: string;
}
export interface AssessmentValidationSuccess {
    readonly ok: true;
    readonly assessment: AssessmentResult;
    readonly acceptedPartitions: readonly ExecutionChild[];
    readonly rejectedPartitions: readonly RejectedPartition[];
    readonly ordering: readonly ConflictOrder[];
    readonly coverageGaps: readonly AssessmentCoverageGap[];
    readonly complete: boolean;
    readonly remainingObligationIds: readonly string[];
    readonly examinedObligationIds: readonly string[];
    readonly coverageRatio: number;
    readonly missingDeliverables: readonly string[];
}
export interface AssessmentValidationFailure {
    readonly ok: false;
    readonly error: AssessmentError;
}
export type AssessmentValidationOutcome = AssessmentValidationSuccess | AssessmentValidationFailure;
/**
 * Independently validate an assessment result against the accepted outcome
 * inventory, frozen trigger capture, revision/input identity and partition
 * rules. Stale, partial or unsupported conclusions never clear review debt.
 */
export declare function validateAssessmentResult(context: AssessmentContext, value: unknown): AssessmentValidationOutcome;
/** Synchronous empty-remainder assessment: no planner is started. */
export declare function recordEmptyRemainderAssessment(context: AssessmentContext): {
    readonly ok: true;
    readonly assessment: AssessmentResult;
} | {
    readonly ok: false;
    readonly error: AssessmentError;
};
export interface AssessmentSuspension {
    readonly reason: 'owner_decision' | 'external_wait';
    readonly releaseCondition: string;
    readonly since: number;
    readonly evidenceRef?: string;
}
export interface AssessmentCapture {
    readonly captureId: string;
    readonly executionId: string;
    readonly scopeRevision: number;
    readonly triggerIds: readonly string[];
    readonly capturedAt: number;
    readonly inputDigest: string;
}
export interface AssessmentSchedule {
    readonly executionId: string;
    readonly scopeRevision: number;
    readonly intervalSeconds: number;
    readonly initiatedCount: number;
    readonly expiryCount: number;
    readonly triggerOrdinal: number;
    readonly lastInitiatedAt: number | null;
    readonly lastValidatedAt: number | null;
    readonly nextAssessmentAt: number | null;
    readonly triggers: readonly AssessmentTrigger[];
    readonly pendingTriggerIds: readonly string[];
    readonly captured: readonly AssessmentCapture[];
    readonly coveredTriggerIds: readonly string[];
    readonly suspended: AssessmentSuspension | null;
    readonly terminal: 'stopped' | 'completed' | null;
}
export declare function createAssessmentSchedule(input: {
    readonly executionId: string;
    readonly scopeRevision: number;
    readonly intervalSeconds?: number;
}): AssessmentSchedule;
export interface RecordTriggerInput {
    readonly triggerId?: string;
    readonly kind: AssessmentTriggerKind;
    readonly observedAt: number;
    readonly scopeRevision?: number;
}
export interface RecordTriggerOutcome {
    readonly schedule: AssessmentSchedule;
    readonly accepted: boolean;
    readonly reason?: 'terminal' | 'duplicate' | 'stale_revision' | 'invalid';
    readonly trigger?: AssessmentTrigger;
    readonly shouldInitiate: boolean;
}
export declare function recordAssessmentTrigger(schedule: AssessmentSchedule, input: RecordTriggerInput): RecordTriggerOutcome;
export interface CaptureAssessmentOutcome {
    readonly schedule: AssessmentSchedule;
    readonly capture: AssessmentCapture | null;
    readonly triggers: readonly AssessmentTrigger[];
}
/**
 * Freeze all triggers recorded before this snapshot, plus a due quiet-interval
 * expiry. A distinct initiation moves the next quiet deadline one interval
 * forward, anchored to the due time for expiries so polling cannot push it back.
 */
export declare function captureAssessmentInputs(schedule: AssessmentSchedule, now: number, input: {
    readonly inputDigest: string;
    readonly assessmentId?: string;
}): CaptureAssessmentOutcome;
/** Clear captured trigger debt only when the assessment validated. */
export declare function completeAssessment(schedule: AssessmentSchedule, assessment: Pick<AssessmentResult, 'triggerIds'>, validation: {
    readonly ok: boolean;
    readonly complete: boolean;
}, now: number): AssessmentSchedule;
export type SuspensionWorkKind = 'owner_decision' | 'external_wait' | 'internal_queue' | 'unexplored_split' | 'active_assignment' | 'close' | 'other';
export interface SuspensionRequest {
    readonly reason: 'owner_decision' | 'external_wait';
    readonly remainingWork: readonly SuspensionWorkKind[];
    readonly releaseCondition: string;
    readonly verified: boolean;
    readonly evidenceRef?: string;
}
export interface SuspendAssessmentOutcome {
    readonly schedule: AssessmentSchedule;
    readonly suspended: boolean;
    readonly reason?: string;
}
/**
 * Suspend the quiet timer only for one Host-verified sole wait. An internal
 * queue, unexplored split or any concurrent work cannot justify suspension.
 */
export declare function suspendAssessment(schedule: AssessmentSchedule, request: SuspensionRequest, now: number): SuspendAssessmentOutcome;
export interface ReleaseSuspensionOutcome {
    readonly schedule: AssessmentSchedule;
    readonly capture: AssessmentCapture | null;
    readonly trigger: AssessmentTrigger | null;
    readonly triggers: readonly AssessmentTrigger[];
}
/** Authorized release immediately reassesses and rearms an active execution. */
export declare function releaseAssessmentSuspension(schedule: AssessmentSchedule, input: {
    readonly now: number;
    readonly inputDigest: string;
    readonly triggerId?: string;
    readonly kind?: AssessmentTriggerKind;
    readonly assessmentId?: string;
}): ReleaseSuspensionOutcome;
export declare function disarmAssessmentSchedule(schedule: AssessmentSchedule, terminal: 'stopped' | 'completed'): AssessmentSchedule;
export interface AssessmentOverdue {
    readonly executionId: string;
    readonly oldestTriggerId: string;
    readonly oldestObservedAt: number;
    readonly overdueSince: number;
    readonly uncoveredTriggerIds: readonly string[];
    readonly outstandingCoverage: readonly string[];
    readonly cause: string;
    readonly boundedRecovery: {
        readonly action: string;
        readonly maxAttempts: number;
        readonly retryAfterMs: number;
    };
}
export type AssessmentCoverageState = 'disarmed' | 'suspended' | 'validated' | 'pending' | 'overdue';
export interface AssessmentStatus {
    readonly state: AssessmentCoverageState;
    readonly executionId: string;
    readonly uncoveredTriggerIds: readonly string[];
    readonly oldestUncoveredAt: number | null;
    readonly nextAssessmentAt: number | null;
    readonly nextReviewAt: number | null;
    readonly overdue: AssessmentOverdue | null;
    readonly suspension: AssessmentSuspension | null;
    readonly initiatedCount: number;
    readonly lastInitiatedAt: number | null;
    readonly lastValidatedAt: number | null;
}
export declare function evaluateAssessmentStatus(schedule: AssessmentSchedule, now: number, options?: {
    readonly cause?: string;
}): AssessmentStatus;
export declare function assessmentSummaryFields(schedule: AssessmentSchedule, now: number, options?: {
    readonly cause?: string;
}): {
    readonly assessmentsDue: readonly AssessmentTrigger[];
    readonly lastAssessmentAt?: number;
    readonly nextAssessmentAt: number | null;
    readonly status: AssessmentStatus;
};
/** Expose the lane prerequisite type for scheduler adapters building lanes. */
export type { LanePrerequisite };
