import { randomUUID } from 'node:crypto';
import { acceptedReceipt, submittedReceipt } from './runtime/contracts.js';
const DEFAULT_MAX_CONCURRENT = 4;
const DEFAULT_MAX_PENDING = 128;
const DEFAULT_MAX_RECEIPTS = 1024;
const MAX_REQUEST_ID_LENGTH = 200;
const REQUEST_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_.:-]*$/u;
const MAX_REASON_LENGTH = 600;
const OPERATIONS = new Set(['start', 'resume', 'cancel']);
const RUN_PHASES = [
    'queued',
    'accepted',
    'admitted',
    'preparing-inputs',
    'snapshot-ready',
    'activating',
    'running',
    'completed',
    'failed',
    'cancelled',
];
const PHASE_RANK = {
    queued: 0,
    accepted: 1,
    admitted: 2,
    'preparing-inputs': 3,
    'snapshot-ready': 4,
    activating: 5,
    running: 6,
    completed: 7,
    failed: 7,
    cancelled: 7,
};
const TERMINAL_PHASES = new Set(['completed', 'failed', 'cancelled']);
/**
 * Bounded in-memory receipt and background-admission queue for `workflows`
 * start/resume/cancel. Enqueue is synchronous; admission runs afterwards on a
 * timer, and an accepted/durable receipt is published only for a live request
 * whose admission succeeded.
 */
export class WorkflowMutationQueue {
    maxConcurrent;
    maxPending;
    maxReceipts;
    idFactory;
    entries = new Map();
    queue = [];
    running = new Set();
    listeners = new Set();
    stopped = false;
    constructor(options = {}) {
        this.maxConcurrent = options.maxConcurrent ?? DEFAULT_MAX_CONCURRENT;
        this.maxPending = options.maxPending ?? DEFAULT_MAX_PENDING;
        const requestedReceipts = options.maxReceipts ?? DEFAULT_MAX_RECEIPTS;
        if (!positiveInteger(this.maxConcurrent)) {
            throw new RangeError('maxConcurrent must be a positive integer');
        }
        if (!positiveInteger(this.maxPending)) {
            throw new RangeError('maxPending must be a positive integer');
        }
        if (!positiveInteger(requestedReceipts)) {
            throw new RangeError('maxReceipts must be a positive integer');
        }
        this.maxReceipts = Math.max(requestedReceipts, this.maxPending);
        this.idFactory = options.idFactory ?? (() => `req_${randomUUID()}`);
    }
    /** Synchronously submit a mutation; admission never starts inside this call. */
    enqueue(mutation) {
        if (this.stopped) {
            return rejected('stopped', true, 'the workflows mutation queue is stopped');
        }
        if (typeof mutation !== 'object' ||
            mutation === null ||
            !OPERATIONS.has(mutation.operation) ||
            typeof mutation.fingerprint !== 'string' ||
            mutation.fingerprint.length === 0 ||
            typeof mutation.admit !== 'function') {
            return rejected('invalid_mutation', false, 'the workflow mutation request is malformed');
        }
        const operation = mutation.operation;
        const requestId = mutation.requestId ?? this.idFactory();
        if (!validRequestId(requestId)) {
            return rejected('invalid_mutation', false, 'requestId must be a bounded plain identity');
        }
        const existing = this.entries.get(requestId);
        if (existing !== undefined) {
            if (existing.operation !== operation || existing.fingerprint !== mutation.fingerprint) {
                return rejected('request_conflict', false, `requestId "${requestId}" is already bound to a different workflow mutation`);
            }
            return { ok: true, receipt: existing.receipt, joined: true };
        }
        if (this.queue.length + this.running.size >= this.maxPending) {
            return rejected('queue_full', true, `the workflows mutation queue is full (${String(this.maxPending)}); retry shortly`);
        }
        this.reserveReceiptSlot();
        const receipt = submittedFor(requestId, operation);
        const entry = {
            requestId,
            operation,
            fingerprint: mutation.fingerprint,
            admit: () => mutation.admit(),
            state: 'queued',
            cancelled: false,
            receipt,
        };
        this.entries.set(requestId, entry);
        this.queue.push(entry);
        this.emit(receipt);
        this.schedule();
        return { ok: true, receipt, joined: false };
    }
    /** Latest receipt for one request identity, or undefined when unknown or evicted. */
    receipt(requestId) {
        return this.entries.get(requestId)?.receipt;
    }
    /** Subscribe to submitted, accepted, progress, failed, and cancelled receipts. */
    subscribe(listener) {
        this.listeners.add(listener);
        return () => {
            this.listeners.delete(listener);
        };
    }
    /**
     * Advance an already durable accepted request to a later explicit phase.
     * Never turns an unsettled, failed, or cancelled request into accepted.
     */
    progress(requestId, phase) {
        const entry = this.entries.get(requestId);
        if (entry === undefined)
            return false;
        const current = entry.receipt;
        if (current.status !== 'accepted')
            return false;
        if (!RUN_PHASES.includes(phase))
            return false;
        if (TERMINAL_PHASES.has(current.phase))
            return false;
        if (phase === current.phase)
            return true;
        if (PHASE_RANK[phase] < PHASE_RANK[current.phase])
            return false;
        const next = Object.freeze({ ...current, phase });
        entry.receipt = next;
        this.emit(next);
        return true;
    }
    /**
     * Cancel a submitted request before it becomes durable. An admission already
     * in flight cannot publish accepted after this call; a durable accepted
     * request or a terminal failure is left unchanged.
     */
    cancelRequest(requestId, reason = 'cancelled by the host') {
        const entry = this.entries.get(requestId);
        if (entry === undefined)
            return undefined;
        if (entry.receipt.status === 'cancelled')
            return entry.receipt;
        if (entry.receipt.status !== 'submitted')
            return undefined;
        const cancelled = cancelledFor(requestId, entry.operation, reason);
        entry.cancelled = true;
        entry.receipt = cancelled;
        if (entry.state === 'queued') {
            const index = this.queue.indexOf(entry);
            if (index >= 0)
                this.queue.splice(index, 1);
            entry.state = 'settled';
        }
        this.emit(cancelled);
        return cancelled;
    }
    /** Stop admission (host dispose/restart): pending requests cancel and late results are ignored. */
    stop(reason = 'stopped') {
        if (this.stopped)
            return;
        this.stopped = true;
        const pending = this.queue.splice(0);
        for (const entry of pending) {
            if (entry.receipt.status !== 'submitted')
                continue;
            const cancelled = cancelledFor(entry.requestId, entry.operation, reason);
            entry.cancelled = true;
            entry.receipt = cancelled;
            entry.state = 'settled';
            this.emit(cancelled);
        }
        for (const entry of [...this.running]) {
            if (entry.receipt.status !== 'submitted')
                continue;
            const cancelled = cancelledFor(entry.requestId, entry.operation, reason);
            entry.cancelled = true;
            entry.receipt = cancelled;
            this.emit(cancelled);
        }
    }
    reserveReceiptSlot() {
        if (this.entries.size < this.maxReceipts)
            return;
        for (const [id, entry] of this.entries) {
            if (entry.state !== 'settled')
                continue;
            this.entries.delete(id);
            return;
        }
    }
    schedule() {
        if (this.stopped)
            return;
        while (this.running.size < this.maxConcurrent && this.queue.length > 0) {
            const entry = this.queue.shift();
            if (entry === undefined)
                return;
            if (entry.state !== 'queued' || entry.cancelled)
                continue;
            entry.state = 'running';
            this.running.add(entry);
            // A timer starts admission after the tool call returns, never in its own-work span.
            setTimeout(() => {
                void this.run(entry);
            }, 0);
        }
    }
    async run(entry) {
        try {
            if (this.stopped || entry.cancelled)
                return;
            let outcome;
            try {
                outcome = await entry.admit();
            }
            catch (error) {
                outcome = {
                    status: 'failed',
                    reason: reasonText(error instanceof Error ? error.message : String(error), 'admission failed'),
                };
            }
            if (this.stopped || entry.cancelled)
                return;
            const receipt = this.receiptForOutcome(entry, outcome);
            entry.receipt = receipt;
            this.emit(receipt);
        }
        finally {
            entry.state = 'settled';
            this.running.delete(entry);
            this.schedule();
        }
    }
    receiptForOutcome(entry, outcome) {
        if (typeof outcome !== 'object' || outcome === null) {
            return failedFor(entry.requestId, entry.operation, 'admission returned no result');
        }
        const value = outcome;
        const status = value.status;
        if (status === 'cancelled') {
            return cancelledFor(entry.requestId, entry.operation, reasonText(value.reason, 'the admission was cancelled'));
        }
        if (status === 'failed' || status === 'stale') {
            return failedFor(entry.requestId, entry.operation, reasonText(value.reason, status === 'stale' ? 'the admission result was stale' : 'the admission failed'));
        }
        if (status !== 'accepted') {
            return failedFor(entry.requestId, entry.operation, 'admission returned an unrecognized result');
        }
        const runId = value.runId;
        if (typeof runId !== 'string' || runId.trim() === '' || runId.length > MAX_REQUEST_ID_LENGTH) {
            return failedFor(entry.requestId, entry.operation, 'admission returned no durable run id');
        }
        const phase = value.phase === undefined ? 'admitted' : value.phase;
        if (typeof phase !== 'string' ||
            !RUN_PHASES.includes(phase) ||
            phase === 'queued') {
            return failedFor(entry.requestId, entry.operation, `admission returned an invalid phase "${String(phase)}"`);
        }
        const stepId = value.stepId;
        if (stepId !== undefined &&
            (typeof stepId !== 'string' || stepId.trim() === '' || stepId.length > MAX_REQUEST_ID_LENGTH)) {
            return failedFor(entry.requestId, entry.operation, 'admission returned an invalid step id');
        }
        return acceptedFor(entry.requestId, entry.operation, runId, phase, stepId);
    }
    emit(receipt) {
        for (const listener of [...this.listeners]) {
            try {
                listener(receipt);
            }
            catch {
                // Receipt observers never change admission or hide a failure.
            }
        }
    }
}
function submittedFor(requestId, operation) {
    const base = submittedReceipt(requestId);
    return Object.freeze({
        ...base,
        ok: true,
        requestId: base.requestId,
        operation,
        status: 'submitted',
        durable: false,
        phase: 'queued',
    });
}
function acceptedFor(requestId, operation, runId, phase, stepId) {
    const base = acceptedReceipt(requestId, runId, phase);
    return Object.freeze({
        ...base,
        ok: true,
        requestId: base.requestId,
        operation,
        status: 'accepted',
        durable: true,
        phase,
        runId,
        ...(stepId === undefined ? {} : { stepId }),
    });
}
function cancelledFor(requestId, operation, reason) {
    return Object.freeze({
        ok: true,
        requestId,
        operation,
        status: 'cancelled',
        durable: false,
        phase: 'cancelled',
        reason: reasonText(reason, 'cancelled'),
    });
}
function failedFor(requestId, operation, reason) {
    return Object.freeze({
        ok: false,
        requestId,
        operation,
        status: 'failed',
        durable: false,
        phase: 'failed',
        reason: reasonText(reason, 'admission failed'),
    });
}
function rejected(reason, retryable, message) {
    return Object.freeze({ ok: false, reason, retryable, message });
}
function reasonText(value, fallback) {
    const text = typeof value === 'string' && value.trim() !== '' ? value : fallback;
    return text.length <= MAX_REASON_LENGTH ? text : `${text.slice(0, MAX_REASON_LENGTH - 1)}…`;
}
function validRequestId(value) {
    return (typeof value === 'string' &&
        value.length > 0 &&
        value.length <= MAX_REQUEST_ID_LENGTH &&
        REQUEST_ID_PATTERN.test(value));
}
function positiveInteger(value) {
    return Number.isInteger(value) && value > 0;
}
