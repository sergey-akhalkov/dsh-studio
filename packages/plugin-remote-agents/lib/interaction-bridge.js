/**
 * Bridges the real DSH approval and user-question waterfalls into pending
 * interactions a remote session view can display and answer.
 *
 * The bridge claims a request only while a plugin view watches that session;
 * otherwise it delegates to the next answerer so native UI keeps working.
 */
import { randomBytes } from 'node:crypto';
export class BridgeError extends Error {
    code;
    name = 'BridgeError';
    constructor(code, message) {
        super(message);
        this.code = code;
    }
}
function isNonEmptyString(value) {
    return typeof value === 'string' && value.trim() !== '';
}
function randomId(prefix) {
    return `${prefix}-${randomBytes(12).toString('hex')}`;
}
function sessionIdOf(event) {
    return isNonEmptyString(event.agent?.id) ? event.agent.id : undefined;
}
/** In-memory pending-interaction store for one Host process. */
export class PendingInteractionBridge {
    records = new Map();
    watches = new Map();
    now;
    disposed = false;
    constructor(options = {}) {
        this.now = options.now ?? Date.now;
    }
    /** Watch a session for this view; the returned disposer removes one watch. */
    watch(sessionId) {
        const count = (this.watches.get(sessionId) ?? 0) + 1;
        this.watches.set(sessionId, count);
        let released = false;
        return () => {
            if (released)
                return;
            released = true;
            const current = this.watches.get(sessionId) ?? 0;
            if (current <= 1)
                this.watches.delete(sessionId);
            else
                this.watches.set(sessionId, current - 1);
        };
    }
    isWatched(sessionId) {
        return (this.watches.get(sessionId) ?? 0) > 0;
    }
    /** Answer the DSH approval waterfall; delegates when this session is not watched. */
    async handleApproval(event, next) {
        const sessionId = sessionIdOf(event);
        if (this.disposed || sessionId === undefined || !this.isWatched(sessionId)) {
            return await next();
        }
        if (event.signal?.aborted === true)
            return 'cancelled';
        const id = randomId('approval');
        const view = {
            id,
            kind: 'approval',
            sessionId,
            requestId: id,
            toolName: isNonEmptyString(event.toolName) ? event.toolName : 'tool',
            ...(isNonEmptyString(event.callId) ? { callId: event.callId } : {}),
            ...(isNonEmptyString(event.reason) ? { reason: event.reason } : {}),
            ...(event.displayReason === undefined ? {} : { displayReason: event.displayReason }),
            createdAt: this.now(),
            status: 'pending',
        };
        return await new Promise((resolve) => {
            const reject = (error) => {
                resolve('unavailable');
                void error;
            };
            this.addRecord(view, (value) => resolve(value), reject, event.signal);
        });
    }
    /** Answer the DSH user-questions waterfall; delegates when this session is not watched. */
    async handleQuestion(event, next) {
        const sessionId = sessionIdOf(event);
        if (this.disposed || sessionId === undefined || !this.isWatched(sessionId)) {
            return await next();
        }
        if (event.signal?.aborted === true) {
            throw event.signal.reason instanceof Error
                ? event.signal.reason
                : new Error('the question was cancelled');
        }
        const questions = Array.isArray(event.questions) ? event.questions : [];
        const id = randomId('question');
        const view = {
            id,
            kind: 'question',
            sessionId,
            requestId: id,
            questions,
            ...(isNonEmptyString(event.wait?.callId) ? { callId: event.wait.callId } : {}),
            ...(event.timeout === undefined ? {} : { timeout: event.timeout }),
            createdAt: this.now(),
            status: 'pending',
        };
        return await new Promise((resolve, reject) => {
            this.addRecord(view, resolve, reject, event.signal);
        });
    }
    /** Pending and recently closed interactions, optionally for one session. */
    list(sessionId) {
        const result = [];
        for (const record of this.records.values()) {
            if (sessionId !== undefined && record.view.sessionId !== sessionId)
                continue;
            result.push(copyInteraction(record.view));
        }
        return result.sort((left, right) => left.createdAt - right.createdAt);
    }
    /** Pending interactions for one session. */
    pending(sessionId) {
        return this.list(sessionId).filter((item) => item.status === 'pending');
    }
    get(interactionId) {
        const record = this.records.get(interactionId);
        return record === undefined ? undefined : copyInteraction(record.view);
    }
    /** Deliver the first valid answer to the original waiting DSH request. */
    decide(interactionId, value, source) {
        const record = this.records.get(interactionId);
        if (record === undefined) {
            throw new BridgeError('interaction-not-found', 'the pending interaction does not exist');
        }
        if (record.view.status !== 'pending') {
            throw new BridgeError('interaction-closed', 'the pending interaction is already closed');
        }
        if (value === undefined || value === null) {
            throw new BridgeError('invalid-decision', 'a decision value is required');
        }
        if (record.view.kind === 'approval') {
            if (value !== 'allowed-once' && value !== 'rejected') {
                throw new BridgeError('invalid-decision', 'approval value must be allowed-once or rejected');
            }
        }
        else if (typeof value !== 'object' ||
            value === null ||
            !('answers' in value) ||
            !Array.isArray(value.answers)) {
            throw new BridgeError('invalid-decision', 'question value must carry an answers array');
        }
        const answered = {
            ...record.view,
            status: 'answered',
            decision: { value: value, source, decidedAt: this.now() },
        };
        record.view = answered;
        this.detachAbort(record);
        if (record.view.kind === 'approval') {
            record.resolve(value === 'allowed-once' ? 'allowed-once' : 'rejected');
        }
        else {
            record.resolve({ answers: [...value.answers] });
        }
        return copyInteraction(answered);
    }
    /** Close a pending interaction without applying its action. */
    close(interactionId, reason) {
        const record = this.records.get(interactionId);
        if (record === undefined) {
            throw new BridgeError('interaction-not-found', 'the pending interaction does not exist');
        }
        if (record.view.status !== 'pending')
            return copyInteraction(record.view);
        const closed = { ...record.view, status: 'closed' };
        record.view = closed;
        this.detachAbort(record);
        if (record.view.kind === 'approval') {
            record.resolve(reason === 'cancelled' ? 'cancelled' : 'unavailable');
        }
        else {
            record.reject(new Error(`the question was ${reason}`));
        }
        return copyInteraction(closed);
    }
    dispose() {
        this.disposed = true;
        for (const id of [...this.records.keys()]) {
            const record = this.records.get(id);
            if (record?.view.status === 'pending')
                this.close(id, 'unavailable');
        }
        this.watches.clear();
    }
    addRecord(view, resolve, reject, signal) {
        const record = {
            view,
            resolve,
            reject,
            ...(signal === undefined ? {} : { signal }),
        };
        if (signal !== undefined) {
            const onAbort = () => {
                const current = this.records.get(view.id);
                if (current?.view.status === 'pending') {
                    this.close(view.id, 'cancelled');
                }
            };
            record.onAbort = onAbort;
            signal.addEventListener('abort', onAbort, { once: true });
        }
        this.records.set(view.id, record);
        if (this.records.size > 256) {
            const oldest = [...this.records.entries()].find(([, item]) => item.view.status !== 'pending');
            if (oldest !== undefined)
                this.records.delete(oldest[0]);
        }
    }
    detachAbort(record) {
        if (record.signal !== undefined && record.onAbort !== undefined) {
            record.signal.removeEventListener('abort', record.onAbort);
        }
    }
}
function copyInteraction(view) {
    return {
        ...view,
        ...(view.kind === 'question' ? { questions: [...view.questions] } : {}),
        ...(view.decision === undefined ? {} : { decision: { ...view.decision } }),
    };
}
