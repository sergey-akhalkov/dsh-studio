import type { ChangeLeadAssignment, ExecutionRegistryState } from './contracts.js';
/**
 * Durable cancellation boundaries. Persisting the stop record is the authority
 * for refusing every later admission, including wake deliveries, retries,
 * handoffs, reviews, integration and recovery after a Host restart. The pure
 * transitions here let the registry own atomic persistence; callers provide
 * the queue and cancellation effects.
 */
export type AdmissionKind = 'dispatch' | 'assessment' | 'wake' | 'retry' | 'continuation' | 'preparation' | 'handoff' | 'review' | 'integration' | 'subordinate';
export interface AdmissionPermit {
    readonly executionId: string;
    readonly kind: AdmissionKind;
    readonly cancellationGeneration: number;
}
export type AdmissionReason = 'execution_not_found' | 'execution_stopped' | 'execution_terminal' | 'cancellation_generation_stale';
export type AdmissionDecision = {
    readonly allowed: true;
    readonly permit: AdmissionPermit;
} | {
    readonly allowed: false;
    readonly executionId: string;
    readonly kind: AdmissionKind;
    readonly reason: AdmissionReason;
    readonly cancellationGeneration?: number;
    readonly requiresRenewedAuthorization?: boolean;
};
export interface DurableStopRecord {
    readonly executionId: string;
    readonly generation: number;
    readonly at: number;
    readonly reason?: string;
}
export type StopTransition = {
    readonly ok: true;
    readonly state: ExecutionRegistryState;
    readonly record: DurableStopRecord;
    readonly repeated: boolean;
    readonly preservedWorktrees: readonly string[];
    readonly preservedEvidence: readonly string[];
    readonly releasedLeadSessionIds: readonly string[];
} | {
    readonly ok: false;
    readonly executionId: string;
    readonly code: 'EXECUTION_NOT_FOUND';
    readonly message: string;
};
/** Every worktree the execution could still need; stop never removes one. */
export declare function preservedWorktreesFor(state: ExecutionRegistryState, executionId: string): readonly string[];
/** Bounded identities of retained evidence and unfinished obligations. */
export declare function preservedEvidenceFor(state: ExecutionRegistryState, executionId: string): readonly string[];
export declare function stoppedGeneration(state: ExecutionRegistryState, executionId: string): number | undefined;
export declare function cancellationGenerationFor(state: ExecutionRegistryState, executionId: string): number;
export declare function isExecutionStopped(state: ExecutionRegistryState, executionId: string): boolean;
/**
 * Pure durable-stop reducer. The first call creates the cancellation generation
 * and disables admissions; every repeated call returns the persisted stop
 * without changing the state or scheduling any cleanup.
 */
export declare function applyDurableStop(state: ExecutionRegistryState, executionId: string, at: number, reason?: string): StopTransition;
/**
 * Check one admission boundary against the persisted state. A stale expected
 * generation is refused as well, so an asynchronous preparation that started
 * before a stop cannot begin its side effect afterwards.
 */
export declare function admitOperation(state: ExecutionRegistryState, executionId: string, kind: AdmissionKind, expectedGeneration?: number): AdmissionDecision;
/** Recheck a previously issued permit after an asynchronous boundary. */
export declare function recheckAdmission(state: ExecutionRegistryState, permit: AdmissionPermit): AdmissionDecision;
export type ChangeLeadAdmissionDecision = {
    readonly allowed: true;
    readonly assignment: ChangeLeadAssignment;
} | {
    readonly allowed: false;
    readonly code: 'ASSIGNMENT_NOT_FOUND' | 'ASSIGNMENT_INACTIVE' | 'STALE_GENERATION' | 'EXECUTION_STOPPED' | 'EXECUTION_TERMINAL';
    readonly reason: string;
    readonly assignment?: ChangeLeadAssignment;
};
/**
 * Authorize a subordinate admission (worker start, handoff, review request or
 * dispatch) under the current logical Change Lead assignment. It fails closed
 * after an owner stop and on any stale generation.
 */
export declare function admitChangeLeadSubordinate(state: ExecutionRegistryState, input: {
    readonly change: string;
    readonly generation: number;
}): ChangeLeadAdmissionDecision;
export type ChangeLeadStopResumeResult = {
    readonly ok: true;
    readonly state: ExecutionRegistryState;
    readonly assignment: ChangeLeadAssignment;
} | {
    readonly ok: false;
    readonly code: 'ASSIGNMENT_NOT_FOUND' | 'NOT_STOPPED' | 'AUTHORIZATION_REQUIRED' | 'AUTHORIZATION_STALE';
    readonly reason: string;
};
/**
 * Resume an owner-stopped Change Lead only under a valid renewed authorization
 * covering its change. Completed operations, delivery progress and outstanding
 * obligations are kept as they were; nothing is replayed by this transition.
 */
export declare function resumeStoppedChangeLead(state: ExecutionRegistryState, input: {
    readonly change: string;
    readonly authorizationId: string;
    readonly now: number;
}): ChangeLeadStopResumeResult;
export type QueuedMessageKind = 'execution' | 'gate' | 'dispatch' | 'assessment' | 'wake' | 'retry' | 'continuation' | 'handoff' | 'review' | 'integration';
export interface QueuedExecutionMessage {
    readonly messageId: string;
    readonly executionId: string;
    readonly kind: QueuedMessageKind;
    readonly cancellationGeneration?: number;
}
/** Queue-side revocation: every queued message of this execution is obsolete. */
export declare function revokeQueuedMessagesFor(messages: readonly QueuedExecutionMessage[], executionId: string): {
    readonly kept: readonly QueuedExecutionMessage[];
    readonly revoked: readonly string[];
};
export type OwnedOperationKind = 'worker' | 'assessment' | 'wake' | 'preparation' | 'retry' | 'handoff' | 'review' | 'integration' | 'dispatch';
export interface OwnedOperation {
    readonly operationId: string;
    readonly executionId: string;
    readonly kind: OwnedOperationKind;
    readonly generation?: number;
    readonly worktree?: string;
}
export interface StopExecutionDeps {
    /** Persist the transition atomically. Rejecting leaves side effects untouched. */
    readonly persistStop: (next: ExecutionRegistryState, record: DurableStopRecord, previous: ExecutionRegistryState) => Promise<void> | void;
    readonly revokeQueued: (executionId: string, generation: number) => Promise<readonly string[]> | readonly string[];
    readonly ownedOperations: (executionId: string) => Promise<readonly OwnedOperation[]> | readonly OwnedOperation[];
    /** Returning false or rejecting makes the failed cancellation observable. */
    readonly cancelOperation: (operation: OwnedOperation, generation: number) => unknown;
}
export interface StopRequest {
    readonly executionId: string;
    readonly at?: number;
    readonly reason?: string;
}
export interface CancellationRequestOutcome {
    readonly operationId: string;
    readonly requested: boolean;
    readonly error?: string;
}
export type DurableStopResult = {
    readonly ok: true;
    readonly executionId: string;
    readonly state: ExecutionRegistryState;
    readonly executionState: 'stopped';
    readonly admissionEnabled: false;
    readonly cancellationGeneration: number;
    readonly cancellationRequested: boolean;
    readonly repeated: boolean;
    readonly preservedWorktrees: readonly string[];
    readonly preservedEvidence: readonly string[];
    readonly revokedMessageIds: readonly string[];
    readonly revokedMessagesComplete: boolean;
    readonly cancellationRequests: readonly CancellationRequestOutcome[];
    readonly cancellationComplete: boolean;
    readonly errors: readonly string[];
} | {
    readonly ok: false;
    readonly executionId: string;
    readonly code: 'EXECUTION_NOT_FOUND' | 'STOP_NOT_PERSISTED';
    readonly message: string;
    readonly retryable: boolean;
};
/**
 * Persist the durable stop first, then revoke queued work and request
 * cancellation of owned operations. Persistence failure performs no side
 * effects. Repeated stops never repeat cancellation or cleanup, even after a
 * partial revocation/cancellation failure; those failures stay visible for the
 * caller to reconcile. Worktrees, dirty files, reviews and pending records are
 * never modified here.
 */
export declare function durableStop(state: ExecutionRegistryState, request: StopRequest, deps: StopExecutionDeps): Promise<DurableStopResult>;
