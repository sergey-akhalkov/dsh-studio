/**
 * Pure projection of a durable workflows mutation receipt: which phase the
 * request is in, whether it is durable and pending, why it is still waiting,
 * and which cancellation path exists. No I/O and no DSH imports, so the Host
 * and the Client read the same receipt shape without trusting its fields.
 */
export declare const WORKFLOWS_MUTATION_PHASES: readonly ["queued", "accepted", "admitted", "preparing-inputs", "snapshot-ready", "activating", "running", "completed", "failed", "cancelled", "interrupted"];
export type WorkflowsMutationPhase = (typeof WORKFLOWS_MUTATION_PHASES)[number];
export type WorkflowsMutationStatus = 'submitted' | 'accepted' | 'cancelled' | 'failed';
export type WorkflowsMutationOperation = 'start' | 'resume' | 'cancel';
/** The subset of a mutation receipt the Client needs, validated at the boundary. */
export interface WorkflowsMutationReceiptView {
    readonly ok: boolean;
    readonly requestId: string;
    readonly operation: WorkflowsMutationOperation;
    readonly status: WorkflowsMutationStatus;
    readonly durable: boolean;
    readonly phase: WorkflowsMutationPhase;
    readonly runId?: string;
    readonly stepId?: string;
    readonly reason?: string;
}
/**
 * Validate one receipt-shaped projection. Inconsistent combinations (a
 * submitted receipt claiming durability, an accepted receipt without a run, a
 * failed receipt with ok true) are refused rather than rendered.
 */
export declare function parseMutationReceipt(value: unknown): WorkflowsMutationReceiptView | undefined;
/** Which cancellation path a receipt exposes; `request` has no run id yet. */
export type MutationCancelAvailability = 'request' | 'run' | 'none';
/** The truthful render facts of one mutation receipt. */
export interface MutationStatusProjection {
    readonly requestId: string;
    readonly operation: WorkflowsMutationOperation;
    readonly status: WorkflowsMutationStatus;
    readonly phase: WorkflowsMutationPhase;
    readonly durable: boolean;
    readonly pending: boolean;
    readonly terminal: boolean;
    /** Locale key for the phase label. */
    readonly phaseKey: string;
    /** Locale key for why a pending request is still waiting. */
    readonly waitingReasonKey?: string;
    readonly cancelAvailability: MutationCancelAvailability;
    readonly cancelAvailable: boolean;
    readonly reason?: string;
    /** Elapsed time since a known start; absent when no truthful start exists. */
    readonly elapsedMs?: number;
}
/**
 * Project one parsed receipt. Elapsed time is computed only when the caller
 * supplies a finite start and clock, and only while the request is pending:
 * a receipt carries no end timestamp, so terminal elapsed time is unknown.
 */
export declare function projectMutationStatus(receipt: WorkflowsMutationReceiptView, clock?: {
    readonly startedAt?: number;
    readonly now?: number;
}): MutationStatusProjection;
