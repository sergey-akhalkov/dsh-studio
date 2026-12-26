/** Node-local authority for questions and approvals relayed through the Hub. */
import { randomBytes } from 'node:crypto';
import { NO_PROVIDER, } from '../surfaces.js';
import { interactionKey, } from './protocol.js';
function defaultRandomHex(length) {
    return randomBytes(Math.ceil(length / 2))
        .toString('hex')
        .slice(0, length);
}
function serializeQuestion(question) {
    return {
        id: question.id,
        question: question.question,
        ...(question.detail === undefined ? {} : { detail: question.detail }),
        ...(question.header === undefined ? {} : { header: question.header }),
        options: (question.options ?? []).map((option) => ({
            label: option.label,
            ...(option.description === undefined ? {} : { description: option.description }),
        })),
        multiSelect: question.multiSelect === true,
        approvalIntent: question.intent?.kind === 'approval',
    };
}
function questionAnswerText(answer) {
    return answer.answers
        .map((item) => item.custom ?? (item.selected.join(', ') || '(no selection)'))
        .join('; ');
}
/** Owns the local waiter; the Hub only proposes a decision and never executes on the node. */
export class ConnectorInteractions {
    options;
    pending = new Map();
    closing = new Map();
    now;
    randomHex;
    stopped = false;
    constructor(options) {
        this.options = options;
        this.now = options.now ?? Date.now;
        this.randomHex = options.randomHex ?? defaultRandomHex;
    }
    /** Relay one user question while racing Telegram against the local GUI answerer. */
    async onQuestion(request, downstream) {
        let local;
        try {
            local = downstream();
        }
        catch (error) {
            local = Promise.reject(error);
        }
        void local.catch(() => undefined);
        const signal = request.signal;
        if (signal?.aborted)
            return Promise.reject(signal.reason);
        if (request.agent === undefined || this.stopped)
            return local;
        const pending = this.offer(request.agent.session.id, { kind: 'question', questions: request.questions.map(serializeQuestion) }, this.options.questionTtlMs, signal);
        return await this.raceQuestion(pending, local);
    }
    /** Relay one approval; an answer first in the GUI or Telegram wins. */
    async onApproval(request, downstream) {
        let local;
        try {
            local = downstream();
        }
        catch (error) {
            local = Promise.reject(error);
        }
        void local.catch(() => undefined);
        const signal = request.signal;
        if (signal?.aborted)
            return Promise.reject(signal.reason);
        if (this.stopped)
            return local;
        const pending = this.offer(request.agent.session.id, {
            kind: 'approval',
            toolName: request.toolName,
            ...(request.reason === undefined && request.displayReason?.en === undefined
                ? {}
                : { reason: request.reason ?? request.displayReason?.en }),
        }, this.options.approvalWaitMs, signal);
        return await this.raceApproval(pending, local);
    }
    offer(sessionId, payload, ttlMs, signal) {
        const callRef = this.randomHex(16);
        const copyId = this.randomHex(6);
        const createdAt = this.now();
        const report = {
            nodeId: this.options.nodeId,
            sessionId,
            callRef,
            copyId,
            payload,
            createdAt,
            expiresAt: createdAt + ttlMs,
        };
        let resolveDecision;
        let rejectDecision;
        const decision = new Promise((resolve, reject) => {
            resolveDecision = resolve;
            rejectDecision = reject;
        });
        void decision.catch(() => undefined);
        const key = interactionKey(this.options.nodeId, callRef);
        const pending = {
            key,
            report,
            kind: payload.kind,
            reported: false,
            decision,
            resolve: resolveDecision,
            reject: rejectDecision,
            settled: false,
            timer: setTimeout(() => {
                this.timeout(pending, payload.kind === 'question'
                    ? 'Question expired without an answer.'
                    : 'Approval expired without an answer.');
            }, ttlMs),
            ...(signal === undefined
                ? {}
                : {
                    signal,
                    onAbort: () => {
                        this.cancel(pending, signal.reason);
                    },
                }),
        };
        pending.timer.unref?.();
        this.pending.set(key, pending);
        if (signal !== undefined && pending.onAbort !== undefined) {
            signal.addEventListener('abort', pending.onAbort, { once: true });
        }
        return pending;
    }
    retire(pending) {
        if (pending.settled)
            return;
        pending.settled = true;
        clearTimeout(pending.timer);
        if (pending.signal !== undefined && pending.onAbort !== undefined) {
            pending.signal.removeEventListener('abort', pending.onAbort);
        }
        this.pending.delete(pending.key);
    }
    close(pending, state, outcomeText) {
        const closing = { report: pending.report, state, outcomeText };
        pending.close = closing;
        if (pending.reported)
            this.closing.set(pending.key, closing);
    }
    timeout(pending, text) {
        if (pending.settled)
            return;
        this.close(pending, 'expired', text);
        pending.reject(pending.kind === 'question'
            ? new Error('telegram question expired')
            : new Error('telegram approval expired'));
    }
    cancel(pending, reason) {
        if (pending.settled)
            return;
        this.close(pending, 'closed', 'Closed without an answer.');
        pending.reject(reason);
    }
    async raceQuestion(pending, local) {
        let localSettled = false;
        let localError;
        const remoteSettled = false;
        const localOutcome = local.then((value) => {
            localSettled = true;
            return { kind: 'local', value };
        }, (error) => {
            localSettled = true;
            localError = error;
            return { kind: 'local-error', error };
        });
        try {
            for (;;) {
                const racers = [];
                if (!localSettled)
                    racers.push(localOutcome);
                if (!remoteSettled) {
                    racers.push(pending.decision.then((value) => ({ kind: 'remote', value }), (error) => ({ kind: 'remote-error', error })));
                }
                if (racers.length === 0)
                    throw localError ?? NO_PROVIDER;
                const first = await Promise.race(racers);
                if (first.kind === 'local') {
                    this.retire(pending);
                    this.close(pending, 'closed', 'Answered in the GUI.');
                    return first.value;
                }
                if (first.kind === 'local-error') {
                    localError = first.error;
                    continue;
                }
                if (first.kind === 'remote-error') {
                    throw first.error;
                }
                if (first.value.kind === 'question') {
                    this.retire(pending);
                    return first.value.answer;
                }
            }
        }
        catch (error) {
            if (error instanceof Error && /^telegram question (expired|closed)$/.test(error.message)) {
                throw NO_PROVIDER;
            }
            if (!pending.settled) {
                this.retire(pending);
                const remote = await pending.decision.catch(() => undefined);
                if (remote?.kind === 'question')
                    return remote.answer;
            }
            throw error;
        }
    }
    async raceApproval(pending, local) {
        let localSettled = false;
        const localOutcome = local.then((value) => {
            localSettled = true;
            return { kind: 'local', value };
        }, () => {
            localSettled = true;
            return { kind: 'local-error' };
        });
        const remoteSettled = false;
        try {
            for (;;) {
                const racers = [];
                if (!localSettled)
                    racers.push(localOutcome);
                if (!remoteSettled) {
                    racers.push(pending.decision.then((value) => ({ kind: 'remote', value }), (error) => ({ kind: 'remote-error', error })));
                }
                if (racers.length === 0)
                    return 'unavailable';
                const first = await Promise.race(racers);
                if (first.kind === 'local') {
                    if (first.value === 'unavailable')
                        continue;
                    this.retire(pending);
                    this.close(pending, 'closed', first.value === 'allowed-once' ? 'Allowed once in the GUI.' : 'Rejected in the GUI.');
                    return first.value;
                }
                if (first.kind === 'local-error')
                    continue;
                if (first.kind === 'remote-error') {
                    throw first.error;
                }
                if (first.value.kind === 'approval') {
                    this.retire(pending);
                    return first.value.outcome;
                }
            }
        }
        catch (error) {
            if (pending.kind === 'approval' &&
                error instanceof Error &&
                /expired|closed|stopped/.test(error.message)) {
                return 'unavailable';
            }
            throw error;
        }
    }
    /** Drive report, decision polling and card-closing RPCs. Called by the Connector loop. */
    async sync() {
        for (const [key, item] of [...this.closing]) {
            try {
                await this.options.hub.call('hub.interactionClose', {
                    nodeId: item.report.nodeId,
                    callRef: item.report.callRef,
                    state: item.state,
                    outcomeText: item.outcomeText,
                });
                this.closing.delete(key);
            }
            catch (error) {
                const code = typeof error === 'object' && error !== null && 'code' in error
                    ? error.code
                    : undefined;
                if (code === 'not-found' || code === 'forbidden')
                    this.closing.delete(key);
                // Other errors mean a leader change or offline Hub; retry on the next tick.
            }
        }
        for (const pending of [...this.pending.values()]) {
            if (pending.settled)
                continue;
            try {
                const view = pending.reported
                    ? await this.options.hub.call('hub.interactionPoll', {
                        nodeId: pending.report.nodeId,
                        callRef: pending.report.callRef,
                    })
                    : await this.options.hub.call('hub.interactionReport', {
                        report: pending.report,
                        ...(() => {
                            const title = this.options.titleFor?.(pending.report.sessionId);
                            return title === undefined ? {} : { title };
                        })(),
                    });
                if (view.state === 'answered' && view.decision !== undefined) {
                    const matches = view.decision.kind === pending.kind;
                    if (matches) {
                        pending.resolve(view.decision);
                        continue;
                    }
                }
                if (view.state === 'open') {
                    if (pending.settled) {
                        if (pending.close !== undefined)
                            this.closing.set(pending.key, pending.close);
                    }
                    else {
                        pending.reported = true;
                    }
                    continue;
                }
                if (view.state === 'expired' || view.state === 'closed') {
                    this.retire(pending);
                    pending.reject(new Error(pending.kind === 'question' ? 'telegram question closed' : 'telegram approval closed'));
                }
            }
            catch {
                // RPC/leader errors keep the offer local; the next tick retries safely.
            }
        }
    }
    /** Stop all local waiters. Pending cards are closed best-effort by the runtime loop. */
    stop() {
        this.stopped = true;
        for (const pending of [...this.pending.values()]) {
            this.close(pending, 'closed', 'Plug-in unloaded before an answer.');
            clearTimeout(pending.timer);
            if (pending.signal !== undefined && pending.onAbort !== undefined) {
                pending.signal.removeEventListener('abort', pending.onAbort);
            }
            pending.settled = true;
            this.pending.delete(pending.key);
            pending.reject(pending.kind === 'question' ? NO_PROVIDER : new Error('approval bridge stopped'));
        }
    }
}
/** Outcome text stored with a Hub decision. */
export function interactionOutcomeText(decision) {
    return decision.kind === 'approval'
        ? decision.outcome === 'allowed-once'
            ? 'Allowed once'
            : 'Rejected'
        : `Answered: ${questionAnswerText(decision.answer)}`;
}
