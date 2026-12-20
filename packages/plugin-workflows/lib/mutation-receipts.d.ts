import { type RunPhase } from './runtime/contracts.js';
/** The tool mutations that return a submitted receipt before background admission. */
export type WorkflowsMutationOperation = 'start' | 'resume' | 'cancel';
/** Accepted run phases plus the terminal interrupted state of a tracked run. */
export type WorkflowsMutationPhase = RunPhase | 'interrupted';
/**
 * The dedupe and receipt-lookup partition of one mutation: a requestId is
 * idempotent only inside one workspace and session.
 */
export interface WorkflowsMutationScope {
    readonly workspace: string;
    readonly session: string;
}
interface WorkflowsMutationReceiptFields {
    readonly requestId: string;
    readonly operation: WorkflowsMutationOperation;
    readonly phase: WorkflowsMutationPhase;
    readonly durable: boolean;
    readonly runId?: string;
    readonly stepId?: string;
    readonly reason?: string;
}
export interface WorkflowsMutationSubmittedReceipt extends WorkflowsMutationReceiptFields {
    readonly ok: true;
    readonly status: 'submitted';
    readonly durable: false;
    readonly phase: 'queued';
}
export interface WorkflowsMutationAcceptedReceipt extends WorkflowsMutationReceiptFields {
    readonly ok: true;
    readonly status: 'accepted';
    readonly durable: true;
    readonly phase: WorkflowsMutationPhase;
    readonly runId: string;
}
export interface WorkflowsMutationCancelledReceipt extends WorkflowsMutationReceiptFields {
    readonly ok: true;
    readonly status: 'cancelled';
    readonly durable: false;
    readonly phase: 'cancelled';
    readonly reason?: string;
}
export interface WorkflowsMutationFailedReceipt extends WorkflowsMutationReceiptFields {
    readonly ok: false;
    readonly status: 'failed';
    readonly durable: false;
    readonly phase: 'failed';
    readonly reason: string;
}
export type WorkflowsMutationReceipt = WorkflowsMutationSubmittedReceipt | WorkflowsMutationAcceptedReceipt | WorkflowsMutationCancelledReceipt | WorkflowsMutationFailedReceipt;
export interface WorkflowsMutationAdmissionAccepted {
    readonly status: 'accepted';
    readonly runId: string;
    readonly phase?: RunPhase;
    readonly stepId?: string;
}
export interface WorkflowsMutationAdmissionRefused {
    /** `stale` is a failure: an outdated admission result is never reported accepted. */
    readonly status: 'failed' | 'stale' | 'cancelled';
    readonly reason: string;
}
export type WorkflowsMutationAdmission = WorkflowsMutationAdmissionAccepted | WorkflowsMutationAdmissionRefused;
export interface WorkflowsQueuedMutation {
    /** Retry identity. Omitted allocates a fresh one-time id; a reused id joins its existing request. */
    readonly requestId?: string;
    /** Workspace and session that own requestId and its receipt. */
    readonly scope: WorkflowsMutationScope;
    readonly operation: WorkflowsMutationOperation;
    /** Stable identity of the requested operation; an id reused for another request is refused. */
    readonly fingerprint: string;
    /** Runs off the tool call path; resolves only once admission is durable. */
    admit(signal: AbortSignal): Promise<WorkflowsMutationAdmission>;
}
export type WorkflowsMutationEnqueueRejectionReason = 'queue_full' | 'stopped' | 'request_conflict' | 'invalid_mutation';
export type WorkflowsMutationEnqueueResult = {
    readonly ok: true;
    readonly receipt: WorkflowsMutationReceipt;
    /** True when this call joined an already submitted request instead of queuing new work. */
    readonly joined: boolean;
} | {
    readonly ok: false;
    readonly reason: WorkflowsMutationEnqueueRejectionReason;
    readonly retryable: boolean;
    readonly message: string;
};
export interface WorkflowMutationQueueOptions {
    readonly maxConcurrent?: number;
    /** Maximum submitted-but-not-settled requests; queued and running both count. */
    readonly maxPending?: number;
    readonly maxReceipts?: number;
    readonly idFactory?: () => string;
}
/**
 * Bounded in-memory receipt and background-admission queue for `workflows`
 * start/resume/cancel. Enqueue is synchronous; admission runs afterwards on a
 * timer, and an accepted/durable receipt is published only for a live request
 * whose admission succeeded. Cancellation and stop abort the signal passed to
 * admit; a running request is never reported cancelled while its admission could
 * still persist a side effect.
 */
export declare class WorkflowMutationQueue {
    private readonly maxConcurrent;
    private readonly maxPending;
    private readonly maxReceipts;
    private readonly idFactory;
    private readonly entries;
    private readonly queue;
    private readonly running;
    private readonly listeners;
    private stopped;
    constructor(options?: WorkflowMutationQueueOptions);
    /** Synchronously submit a mutation; admission never starts inside this call. */
    enqueue(mutation: WorkflowsQueuedMutation): WorkflowsMutationEnqueueResult;
    /** Latest receipt for one workspace/session request identity, or undefined when unknown or evicted. */
    receipt(scope: WorkflowsMutationScope, requestId: string): WorkflowsMutationReceipt | undefined;
    /**
     * Retained pending and terminal receipts of one workspace/session scope,
     * oldest first. Eviction drops the oldest terminal receipt first and the
     * receipt bound caps the list; no queue internals leave the queue.
     */
    list(scope: WorkflowsMutationScope): readonly WorkflowsMutationReceipt[];
    /** Subscribe to submitted, accepted, progress, failed, and cancelled receipts. */
    subscribe(listener: (receipt: WorkflowsMutationReceipt, scope: WorkflowsMutationScope) => void): () => void;
    /**
     * Advance an already durable accepted request to a later explicit phase.
     * Never turns an unsettled, failed, or cancelled request into accepted; a run
     * that is already terminal while its request is still submitted settles the
     * request as cancelled or failed instead.
     */
    progress(scope: WorkflowsMutationScope, requestId: string, phase: WorkflowsMutationPhase, reason?: string): boolean;
    /**
     * Cancel a submitted request before it becomes durable. A queued request is
     * cancelled at once; a running admission receives an aborted signal and its
     * receipt becomes cancelled only once admission settles without a durable
     * side effect. A durable accepted request or terminal failure is unchanged.
     */
    cancelRequest(scope: WorkflowsMutationScope, requestId: string, reason?: string): WorkflowsMutationReceipt | undefined;
    /** Stop admission (host dispose/restart): queued requests cancel; in-flight ones abort and settle. */
    stop(reason?: string): void;
    private abort;
    private reserveReceiptSlot;
    private schedule;
    private run;
    private publishCancelled;
    private settleSubmittedRun;
    private receiptForOutcome;
    private emit;
}
export {};
