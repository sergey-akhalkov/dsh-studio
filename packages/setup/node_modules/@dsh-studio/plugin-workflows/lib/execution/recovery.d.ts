import type { AssessmentResult, AssessmentTrigger, AssignmentAttempt, ChangeLeadAssignment, CompletionBoundary, ExecutionRegistryState, ExecutionState, LaneState } from './contracts.js';
/**
 * Conservative crash reconciliation. Callers provide verified Host, runtime,
 * Git/worktree, review, integration and parent observations; this module never
 * assumes that an absent observation or elapsed time released a writer. It
 * returns the reconciled registry plus explicit successor, lead and bounded
 * integration actions for the scheduler to admit under its normal reservations.
 */
export declare const DEFAULT_MAX_RECOVERY_ATTEMPTS = 3;
export declare const DEFAULT_MAX_LEAD_ATTEMPTS = 3;
export declare const DEFAULT_MAX_INTEGRATION_ATTEMPTS = 3;
export declare const RECOVERY_OVERDUE_MS = 60000;
export interface RecoveryOptions {
    readonly maxRecoveryAttempts?: number;
    readonly maxLeadAttempts?: number;
    readonly maxIntegrationAttempts?: number;
    readonly overdueMs?: number;
}
export type RuntimeChildStatus = 'running' | 'exited' | 'failed' | 'unknown';
export interface RuntimeChildObservation {
    readonly childId?: string;
    readonly parentSessionId: string;
    readonly runId?: string;
    readonly status: RuntimeChildStatus;
    readonly root?: string;
    readonly assignmentId?: string;
    readonly tag?: string;
    readonly fingerprint?: string;
    readonly accepted?: boolean;
    readonly acceptedAt?: number;
    readonly startedAt?: number;
    readonly endedAt?: number;
    readonly failure?: string;
    readonly contextExhausted?: boolean;
    readonly coldResumeSupported?: boolean;
    readonly resident?: boolean;
}
export type WorktreeStatus = 'verified' | 'foreign' | 'missing' | 'unreadable';
export interface WorktreeObservation {
    readonly root: string;
    readonly status: WorktreeStatus;
    readonly branch?: string;
    readonly head?: string;
    readonly baseRevision?: string;
    readonly dirtyPaths?: readonly string[];
    readonly ownerLaneId?: string;
    readonly ownerExecutionId?: string;
    readonly error?: string;
}
export type ReviewVerdict = 'PASS' | 'FINDINGS' | 'ERROR' | 'pending' | 'unreadable';
export interface ReviewEvidence {
    readonly unitId: string;
    readonly laneId?: string;
    readonly taskIds: readonly string[];
    readonly verdict: ReviewVerdict;
    readonly verified: boolean;
    readonly reviewedRevision?: string;
    readonly currentRevision?: string;
    readonly runId?: string;
    readonly settled?: boolean;
    readonly digest?: string;
}
export interface WorkerReportObservation {
    readonly assignmentId: string;
    readonly verified: boolean;
    readonly head?: string;
    readonly completedTaskIds?: readonly string[];
    readonly remainingTaskIds?: readonly string[];
    readonly changedPaths?: readonly string[];
    readonly verification?: readonly {
        readonly command: string;
        readonly passed: boolean;
    }[];
    readonly outstandingReviewIds?: readonly string[];
    readonly nextAction?: string;
    readonly contextExhausted?: boolean;
    readonly failure?: string;
}
export interface AuthorizationObservation {
    readonly valid: boolean;
    readonly authorizationId?: string;
    readonly rootSessionId?: string;
    readonly repositoryId?: string;
    readonly workspaceId?: string;
    readonly scopeRevision?: number;
    readonly generation?: number;
    readonly completion?: CompletionBoundary;
    readonly parallel?: boolean;
    readonly reason?: string;
}
export type ParentState = 'resident' | 'idle' | 'offline' | 'unknown';
export type ParentRestoration = 'not_needed' | 'available' | 'restored' | 'unsupported' | 'failed' | 'unknown';
export interface ParentObservation {
    readonly rootSessionId: string;
    readonly state: ParentState;
    readonly identityVerified: boolean;
    readonly restoration?: ParentRestoration;
    readonly continuationAllowed?: boolean;
    readonly continuationReason?: string;
    readonly activeTurn?: boolean;
}
export type LeadObligationState = 'pending' | 'delivering' | 'accepted' | 'completed' | 'failed' | 'blocked';
export type LeadObligationKind = 'semantic_decision' | 'partition_acceptance' | 'handoff_verification' | 'task_tick' | 'document_reconciliation' | 'correction_decision' | 'integration_decision' | 'recovery' | 'other';
export interface LeadObligation {
    readonly obligationId: string;
    readonly executionId?: string;
    readonly kind: LeadObligationKind;
    readonly state: LeadObligationState;
    readonly laneId?: string;
    readonly inputDigest?: string;
    readonly attempts?: number;
    readonly maxAttempts?: number;
    readonly releaseCondition?: string;
    readonly reason?: string;
}
export type IntegrationStatus = 'pending' | 'running' | 'completed' | 'failed' | 'unknown';
export interface IntegrationEvidence {
    readonly integrationId: string;
    readonly executionId?: string;
    readonly target: string;
    readonly laneIds?: readonly string[];
    readonly inputDigests: readonly string[];
    readonly resultRevision?: string;
    readonly status: IntegrationStatus;
    readonly verified: boolean;
    readonly attempts?: number;
    readonly maxAttempts?: number;
    readonly reason?: string;
}
export interface RecoveryAssessmentInput {
    readonly currentInputDigest?: string;
    readonly recoveryTrigger?: AssessmentTrigger;
    readonly overdueMs?: number;
}
export interface RecoveryInput {
    readonly registry: ExecutionRegistryState;
    readonly executionId: string;
    readonly now: number;
    readonly authorization: AuthorizationObservation;
    readonly runtime: readonly RuntimeChildObservation[];
    readonly worktrees: Readonly<Record<string, WorktreeObservation>>;
    readonly reviews?: readonly ReviewEvidence[];
    readonly reports?: Readonly<Record<string, WorkerReportObservation>>;
    readonly parent?: ParentObservation;
    readonly leadObligations?: readonly LeadObligation[];
    readonly integrations?: readonly IntegrationEvidence[];
    readonly assessment?: RecoveryAssessmentInput;
    readonly options?: RecoveryOptions;
}
export interface AssessmentObligationInput {
    readonly executionId: string;
    readonly scopeRevision: number;
    readonly triggers: readonly AssessmentTrigger[];
    readonly assessments: readonly AssessmentResult[];
    readonly active: boolean;
    readonly now: number;
    readonly nextAssessmentAt?: number | null;
    readonly currentInputDigest?: string;
    readonly recoveryTrigger?: AssessmentTrigger;
    readonly overdueMs?: number;
}
export interface AssessmentRecovery {
    readonly pendingTriggerIds: readonly string[];
    readonly oldestObservedAt?: number;
    readonly overdue: boolean;
    readonly overdueSince?: number;
    readonly nextAssessmentAt?: number | null;
    readonly preservedTriggerIds: readonly string[];
    readonly recoveryTriggerAdded: boolean;
}
export interface AssessmentObligationResult {
    readonly pending: readonly AssessmentTrigger[];
    readonly summary: AssessmentRecovery;
    readonly recoveryTriggerRejected?: 'execution_mismatch' | 'scope_revision_stale';
}
/**
 * Reconcile assessment coverage against the captured triggers. A trigger stays
 * uncovered across retries and restarts until an assessment for the current
 * scope revision (and current input digest when supplied) names it. Deadlines
 * are never postponed; terminal or unauthorized executions disarm the timer.
 */
export declare function reconcileAssessmentObligations(input: AssessmentObligationInput): AssessmentObligationResult;
export type AssignmentRecoveryStatus = 'live' | 'uncertain' | 'exited' | 'failed' | 'conflict' | 'ended';
export interface AssignmentRecovery {
    readonly assignmentId: string;
    readonly laneId: string;
    readonly previousState: AssignmentAttempt['attemptState'];
    readonly state: AssignmentAttempt['attemptState'];
    readonly status: AssignmentRecoveryStatus;
    readonly released: boolean;
    readonly childId?: string;
    readonly runId?: string;
    readonly observation?: RuntimeChildObservation;
    readonly reason?: string;
}
export type OutstandingReviewStatus = ReviewVerdict | 'missing' | 'stale';
export interface OutstandingReview {
    readonly unitId?: string;
    readonly status: OutstandingReviewStatus;
    readonly runId?: string;
    readonly taskIds: readonly string[];
    readonly digest?: string;
}
export type HandoffNextAction = 'resume_worker' | 'replace_worker' | 'await_lead' | 'review' | 'correction' | 'integration' | 'none' | 'blocked';
export interface RecoveryHandoff {
    readonly executionId: string;
    readonly laneId: string;
    readonly unitId: string;
    readonly fromAssignmentId: string;
    readonly childId?: string;
    readonly runId?: string;
    readonly worktree?: string;
    readonly branch?: string;
    readonly baseRevision?: string;
    readonly revision?: string;
    readonly dirtyPaths: readonly string[];
    readonly changedPaths: readonly string[];
    readonly completedTasks: readonly string[];
    readonly remainingTasks: readonly string[];
    readonly evidence: readonly string[];
    readonly outstandingReviews: readonly OutstandingReview[];
    readonly nextAction: HandoffNextAction;
    readonly reportMissing: boolean;
    readonly contextExhausted: boolean;
}
export interface LaneRecovery {
    readonly laneId: string;
    readonly previousState: LaneState;
    readonly state: LaneState;
    readonly assignmentId?: string;
    readonly worktree?: string;
    readonly head?: string;
    readonly dirtyPaths: readonly string[];
    readonly completedTasks: readonly string[];
    readonly remainingTasks: readonly string[];
    readonly outstandingReviews: readonly OutstandingReview[];
    readonly nextAction: HandoffNextAction;
}
export type RecoveryBlockerCode = 'execution_not_found' | 'authorization_invalid' | 'assignment_uncertain' | 'duplicate_writer' | 'worktree_unverified' | 'worktree_owned_by_other' | 'fingerprint_stale' | 'generation_stale' | 'recovery_budget_exhausted' | 'delegation_restricted' | 'parent_identity_unverified' | 'parent_unavailable' | 'parent_restoration_failed' | 'continuation_withheld' | 'lead_delivery_uncertain' | 'lead_retry_budget_exhausted' | 'integration_unverified' | 'integration_retry_budget_exhausted' | 'assessment_trigger_rejected';
export interface RecoveryBlocker {
    readonly code: RecoveryBlockerCode;
    readonly scope: 'execution' | 'lane' | 'assignment' | 'obligation' | 'integration';
    readonly message: string;
    readonly laneId?: string;
    readonly assignmentId?: string;
    readonly obligationId?: string;
    readonly integrationId?: string;
    readonly releaseCondition?: string;
    readonly requiresOwner?: boolean;
}
export type RecoveryAction = {
    readonly kind: 'resume_worker';
    readonly executionId: string;
    readonly laneId: string;
    readonly fromAssignmentId: string;
    readonly mode: 'cold_resume';
    readonly generation: number;
    readonly handoff: RecoveryHandoff;
} | {
    readonly kind: 'replace_worker';
    readonly executionId: string;
    readonly laneId: string;
    readonly fromAssignmentId: string;
    readonly mode: 'activation';
    readonly generation: number;
    readonly handoff: RecoveryHandoff;
} | {
    readonly kind: 'lead';
    readonly executionId: string;
    readonly obligationId: string;
    readonly mode: 'deliver' | 'restore';
    readonly rootSessionId: string;
    readonly generation: number;
} | {
    readonly kind: 'integration';
    readonly executionId: string;
    readonly integrationId: string;
    readonly mode: 'retry';
    readonly target: string;
    readonly inputDigests: readonly string[];
    readonly generation: number;
};
export interface LeadObligationRecovery {
    readonly obligationId: string;
    readonly state: LeadObligationState;
    readonly driven: boolean;
    readonly action?: 'deliver' | 'restore';
    readonly reason?: string;
}
export interface IntegrationRecovery {
    readonly integrationId: string;
    readonly status: IntegrationStatus;
    readonly verified: boolean;
    readonly credited: boolean;
    readonly actionSelected: boolean;
    readonly reason?: string;
}
export interface ParentRecovery {
    readonly rootSessionId: string;
    readonly observedRootSessionId?: string;
    readonly identityVerified: boolean;
    readonly state?: ParentState;
    readonly deliverable: boolean;
    readonly reason?: string;
}
export interface RecoveryReport {
    readonly executionId: string;
    readonly executionState: ExecutionState;
    readonly authorizationValid: boolean;
    readonly authorizationReason?: string;
    readonly assignments: readonly AssignmentRecovery[];
    readonly lanes: readonly LaneRecovery[];
    readonly handoffs: readonly RecoveryHandoff[];
    readonly actions: readonly RecoveryAction[];
    readonly blockers: readonly RecoveryBlocker[];
    readonly preservedWorktrees: readonly string[];
    readonly preservedEvidence: readonly string[];
    readonly assessment: AssessmentRecovery;
    readonly obligations: readonly LeadObligationRecovery[];
    readonly integrations: readonly IntegrationRecovery[];
    readonly invalidatedWaits: readonly string[];
    readonly parent?: ParentRecovery;
}
export interface RecoveryResult {
    readonly registry: ExecutionRegistryState;
    readonly report: RecoveryReport;
}
/**
 * Reconcile one execution after a crash or restart and return the next durable
 * registry plus recovery actions. The input state is never mutated.
 */
export declare function recoverExecution(input: RecoveryInput): RecoveryResult;
export type ChangeLeadRecoveryAction = {
    readonly kind: 'replace_lead';
    readonly change: string;
    readonly previousGeneration: number;
    readonly generation: number;
    readonly leadSessionId: string;
} | {
    readonly kind: 'resume_lead';
    readonly change: string;
    readonly generation: number;
    readonly mode: 'cold_resume' | 'restore';
    readonly coldResumeSupported: boolean;
} | {
    readonly kind: 'authorize_resume';
    readonly change: string;
    readonly authorizationId: string;
    readonly executionId: string;
} | {
    readonly kind: 'none';
    readonly reason: string;
};
export interface ChangeLeadRecoveryInput {
    readonly assignment: ChangeLeadAssignment;
    /** Generation the caller believes is current; mismatch is stale authority. */
    readonly expectedGeneration?: number;
    readonly now: number;
    readonly runtime: readonly RuntimeChildObservation[];
    readonly worktrees: Readonly<Record<string, WorktreeObservation>>;
    readonly reviews?: readonly ReviewEvidence[];
    readonly integrations?: readonly IntegrationEvidence[];
    readonly completedOperations?: readonly string[];
    readonly outstandingObligations?: readonly string[];
    readonly authorization?: AuthorizationObservation;
    readonly replacementLeadSessionId?: string;
    readonly confirmedPriorInactive?: boolean;
}
export interface ChangeLeadRecoveryReport {
    readonly assignmentId: string;
    readonly change: string;
    readonly generation: number;
    readonly status: 'live' | 'paused' | 'resumable' | 'replaced' | 'blocked' | 'delivered';
    readonly worktreeVerified: boolean;
    readonly head?: string;
    readonly completedOperations: readonly string[];
    readonly outstandingObligations: readonly string[];
    readonly outstandingReviews: readonly OutstandingReview[];
    readonly recognizedReviews: readonly string[];
    readonly recognizedIntegrations: readonly string[];
    readonly blockers: readonly RecoveryBlocker[];
    readonly actions: readonly ChangeLeadRecoveryAction[];
}
export interface ChangeLeadRecoveryResult {
    readonly assignment: ChangeLeadAssignment;
    readonly report: ChangeLeadRecoveryReport;
}
/**
 * Reconcile one persisted logical Change Lead assignment with runtime
 * ownership, Git/worktree observation, completed operations, reviews and
 * integration evidence before resuming or replacing its physical session.
 */
export declare function recoverChangeLead(input: ChangeLeadRecoveryInput): ChangeLeadRecoveryResult;
