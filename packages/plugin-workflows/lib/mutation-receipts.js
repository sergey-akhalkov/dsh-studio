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
    'interrupted',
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
    interrupted: 7,
};
const TERMINAL_PHASES = new Set([
    'completed',
    'failed',
    'cancelled',
    'interrupted',
]);
/**
 * Bounded in-memory receipt and background-admission queue for `workflows`
 * start/resume/cancel. Enqueue is synchronous; admission runs afterwards on a
 * timer, and an accepted/durable receipt is published only for a live request
 * whose admission succeeded. Cancellation and stop abort the signal passed to
 * admit; a running request is never reported cancelled while its admission could
 * still persist a side effect.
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
            typeof mutation.admit !== 'function' ||
            !validScope(mutation.scope)) {
            return rejected('invalid_mutation', false, 'the workflow mutation request is malformed');
        }
        const operation = mutation.operation;
        const scope = Object.freeze({
            workspace: mutation.scope.workspace,
            session: mutation.scope.session,
        });
        const requestId = mutation.requestId ?? this.idFactory();
        if (!validRequestId(requestId)) {
            return rejected('invalid_mutation', false, 'requestId must be a bounded plain identity');
        }
        const key = entryKey(scope, requestId);
        const existing = this.entries.get(key);
        if (existing !== undefined) {
            if (existing.operation !== operation || existing.fingerprint !== mutation.fingerprint) {
                return rejected('request_conflict', false, `requestId "${requestId}" is already bound to a different workflow mutation`);
            }
            return { ok: true, receipt: existing.receipt, joined: true };
        }
        if (this.queue.length + this.running.size >= this.maxPending) {
            return rejected('queue_full', true, `the workflows mutation queue is full (${String(this.maxPending)}); retry shortly`);
        }
        if (!this.reserveReceiptSlot()) {
            return rejected('queue_full', true, `the workflows mutation queue is full (${String(this.maxReceipts)} receipts); retry shortly`);
        }
        const receipt = submittedFor(requestId, operation);
        const entry = {
            key,
            scope,
            requestId,
            operation,
            fingerprint: mutation.fingerprint,
            admit: (signal) => mutation.admit(signal),
            controller: new AbortController(),
            state: 'queued',
            admitting: false,
            cancelRequested: false,
            terminalRun: false,
            receipt,
        };
        this.entries.set(key, entry);
        this.queue.push(entry);
        this.emit(receipt, scope);
        this.schedule();
        return { ok: true, receipt, joined: false };
    }
    /** Latest receipt for one workspace/session request identity, or undefined when unknown or evicted. */
    receipt(scope, requestId) {
        return this.entries.get(entryKey(scope, requestId))?.receipt;
    }
    /**
     * Retained pending and terminal receipts of one workspace/session scope,
     * oldest first. Eviction drops the oldest terminal receipt first and the
     * receipt bound caps the list; no queue internals leave the queue.
     */
    list(scope) {
        const receipts = [];
        for (const entry of this.entries.values()) {
            if (entry.scope.workspace === scope.workspace && entry.scope.session === scope.session) {
                receipts.push(entry.receipt);
            }
        }
        return receipts;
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
     * Never turns an unsettled, failed, or cancelled request into accepted; a run
     * that is already terminal while its request is still submitted settles the
     * request as cancelled or failed instead.
     */
    progress(scope, requestId, phase, reason) {
        const entry = this.entries.get(entryKey(scope, requestId));
        if (entry === undefined)
            return false;
        const current = entry.receipt;
        if (!RUN_PHASES.includes(phase))
            return false;
        if (current.status === 'submitted') {
            if (phase !== 'cancelled' && phase !== 'failed')
                return false;
            this.settleSubmittedRun(entry, phase, reason);
            return true;
        }
        if (current.status !== 'accepted')
            return false;
        if (TERMINAL_PHASES.has(current.phase))
            return false;
        if (phase === current.phase)
            return true;
        if (PHASE_RANK[phase] < PHASE_RANK[current.phase])
            return false;
        const next = Object.freeze({ ...current, phase });
        entry.receipt = next;
        this.emit(next, entry.scope);
        return true;
    }
    /**
     * Cancel a submitted request before it becomes durable. A queued request is
     * cancelled at once; a running admission receives an aborted signal and its
     * receipt becomes cancelled only once admission settles without a durable
     * side effect. A durable accepted request or terminal failure is unchanged.
     */
    cancelRequest(scope, requestId, reason = 'cancelled by the host') {
        const entry = this.entries.get(entryKey(scope, requestId));
        if (entry === undefined)
            return undefined;
        if (entry.receipt.status === 'cancelled')
            return entry.receipt;
        if (entry.receipt.status !== 'submitted')
            return undefined;
        if (entry.terminalRun)
            return entry.receipt;
        entry.cancelRequested = true;
        if (entry.cancelReason === undefined)
            entry.cancelReason = reasonText(reason, 'cancelled');
        this.abort(entry, entry.cancelReason);
        if (!entry.admitting) {
            if (entry.state === 'queued') {
                const index = this.queue.indexOf(entry);
                if (index >= 0)
                    this.queue.splice(index, 1);
            }
            entry.state = 'settled';
            const cancelled = cancelledFor(entry.requestId, entry.operation, entry.cancelReason);
            entry.receipt = cancelled;
            this.emit(cancelled, entry.scope);
            return cancelled;
        }
        return entry.receipt;
    }
    /** Stop admission (host dispose/restart): queued requests cancel; in-flight ones abort and settle. */
    stop(reason = 'stopped') {
        if (this.stopped)
            return;
        this.stopped = true;
        const pending = this.queue.splice(0);
        for (const entry of pending) {
            if (entry.receipt.status !== 'submitted')
                continue;
            entry.cancelRequested = true;
            if (entry.cancelReason === undefined)
                entry.cancelReason = reasonText(reason, 'stopped');
            this.abort(entry, entry.cancelReason);
            if (!entry.admitting) {
                entry.state = 'settled';
                const cancelled = cancelledFor(entry.requestId, entry.operation, entry.cancelReason);
                entry.receipt = cancelled;
                this.emit(cancelled, entry.scope);
            }
        }
        for (const entry of [...this.running]) {
            if (entry.receipt.status !== 'submitted')
                continue;
            entry.cancelRequested = true;
            if (entry.cancelReason === undefined)
                entry.cancelReason = reasonText(reason, 'stopped');
            this.abort(entry, entry.cancelReason);
            if (entry.admitting)
                continue;
            entry.state = 'settled';
            const cancelled = cancelledFor(entry.requestId, entry.operation, entry.cancelReason);
            entry.receipt = cancelled;
            this.emit(cancelled, entry.scope);
        }
    }
    abort(entry, reason) {
        if (!entry.controller.signal.aborted)
            entry.controller.abort(new Error(reason));
    }
    reserveReceiptSlot() {
        if (this.entries.size < this.maxReceipts)
            return true;
        for (const [id, entry] of this.entries) {
            if (!terminalReceipt(entry.receipt))
                continue;
            this.entries.delete(id);
            return true;
        }
        return false;
    }
    schedule() {
        if (this.stopped)
            return;
        while (this.running.size < this.maxConcurrent && this.queue.length > 0) {
            const entry = this.queue.shift();
            if (entry === undefined)
                return;
            if (entry.state !== 'queued' || entry.receipt.status !== 'submitted')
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
            if (entry.receipt.status !== 'submitted')
                return;
            if (this.stopped || entry.cancelRequested) {
                this.publishCancelled(entry, entry.cancelReason ?? 'cancelled');
                return;
            }
            entry.admitting = true;
            let outcome;
            try {
                outcome = await entry.admit(entry.controller.signal);
            }
            catch (error) {
                outcome = {
                    status: 'failed',
                    reason: reasonText(error instanceof Error ? error.message : String(error), 'admission failed'),
                };
            }
            if (entry.terminalRun || entry.receipt.status !== 'submitted')
                return;
            if (outcome.status === 'accepted') {
                // A durable side effect is never reported cancelled: if admission
                // already committed, its accepted result is the truthful receipt.
                const receipt = this.receiptForOutcome(entry, outcome);
                entry.receipt = receipt;
                this.emit(receipt, entry.scope);
                return;
            }
            if (this.stopped || entry.cancelRequested) {
                const fallback = outcome.status === 'cancelled' ? outcome.reason : undefined;
                this.publishCancelled(entry, entry.cancelReason ?? fallback ?? 'the admission was cancelled');
                return;
            }
            const receipt = this.receiptForOutcome(entry, outcome);
            entry.receipt = receipt;
            this.emit(receipt, entry.scope);
        }
        finally {
            entry.state = 'settled';
            this.running.delete(entry);
            this.schedule();
        }
    }
    publishCancelled(entry, reason) {
        const cancelled = cancelledFor(entry.requestId, entry.operation, reason);
        entry.receipt = cancelled;
        this.emit(cancelled, entry.scope);
    }
    settleSubmittedRun(entry, phase, reason) {
        const fallback = phase === 'cancelled'
            ? 'the linked run was cancelled before admission finished'
            : 'the linked run failed before admission finished';
        const settledReason = reasonText(reason, fallback);
        entry.terminalRun = true;
        entry.cancelRequested = true;
        if (entry.cancelReason === undefined)
            entry.cancelReason = settledReason;
        if (!entry.admitting) {
            if (entry.state === 'queued') {
                const index = this.queue.indexOf(entry);
                if (index >= 0)
                    this.queue.splice(index, 1);
            }
            entry.state = 'settled';
        }
        this.abort(entry, settledReason);
        const receipt = phase === 'cancelled'
            ? cancelledFor(entry.requestId, entry.operation, settledReason)
            : failedFor(entry.requestId, entry.operation, settledReason);
        entry.receipt = receipt;
        this.emit(receipt, entry.scope);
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
    emit(receipt, scope) {
        for (const listener of [...this.listeners]) {
            try {
                listener(receipt, scope);
            }
            catch {
                // Receipt observers never change admission or hide a failure.
            }
        }
    }
}
function entryKey(scope, requestId) {
    return JSON.stringify([scope.workspace, scope.session, requestId]);
}
function validScope(value) {
    if (typeof value !== 'object' || value === null)
        return false;
    const scope = value;
    return (typeof scope.workspace === 'string' &&
        scope.workspace.length > 0 &&
        typeof scope.session === 'string' &&
        scope.session.length > 0);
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
function terminalReceipt(receipt) {
    if (receipt.status === 'cancelled' || receipt.status === 'failed')
        return true;
    return receipt.status === 'accepted' && TERMINAL_PHASES.has(receipt.phase);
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
