import { createHash, randomUUID } from 'node:crypto';
import { LocalPlacement } from './cluster.js';
import { DEFAULT_MAX_ACTIVE_ITEMS } from './config.js';
import { finishOutbox, isSupersededOutbox, isUnresolvedOutbox, labelFromOutboxId, outboxTarget, prFromOutboxId, SUPERSEDED_REASON, } from './outbox.js';
import { phasePrompt, summaryBody } from './phases.js';
import { markerFor, ProviderError, } from './provider-contract.js';
import { promptCompletion } from './sessions.js';
import { projectStatus } from './status.js';
import { decideIntent, intentPhases, isCurrentPhaseMergeConfirmed, phasePr, prerequisitesMet, } from './workflow.js';
import { ATTENTION_LABEL, DONE_LABEL, INTENT_LABELS, REVIEW_LABEL, } from './workflow-types.js';
export class OrchestratorError extends Error {
    code;
    constructor(code, message) {
        super(message);
        this.code = code;
        this.name = 'OrchestratorError';
    }
}
export function itemKey(binding, issueNumber) {
    return `${binding.id}:${String(issueNumber)}`;
}
export function sessionIdFor(coordinatorId, workItemId) {
    const digest = createHash('sha256')
        .update(coordinatorId)
        .update('\0')
        .update(workItemId)
        .digest('hex')
        .slice(0, 24);
    return `openspec-issue-${digest}`;
}
function requestIdFor(jobId) {
    return `openspec-${createHash('sha256').update(jobId).digest('hex').slice(0, 24)}`;
}
function statusLabel(phase) {
    return REVIEW_LABEL[phase];
}
const AUTO_RECONCILE_LIMIT = 3;
const HISTORY_UNAVAILABLE_PREFIX = 'session history is unavailable';
const LABEL_UNSUPPORTED_REASON = 'provider does not support exact label mutation';
function digestText(text) {
    return createHash('sha256').update(text).digest('hex');
}
function digestBytes(name, mediaType, bytes) {
    const hash = createHash('sha256');
    hash.update(name).update('\0').update(mediaType).update('\0').update(bytes);
    return hash.digest('hex');
}
function commentDigest(target, body) {
    return digestText(`${target.target}:${String(target.number)}\0${body.trimEnd()}`);
}
function pullDigest(headBranch, baseBranch, title, body) {
    return digestText(`${headBranch}\0${baseBranch}\0${title}\0${body.trimEnd()}`);
}
function contentWithoutMarker(body, marker) {
    const trimmed = body.trimEnd();
    if (!trimmed.endsWith(marker))
        return trimmed;
    return trimmed.slice(0, -marker.length).trimEnd();
}
function commentMatchesDigest(record, target, comment) {
    if (record.payloadDigest === undefined)
        return false;
    return (commentDigest(target, contentWithoutMarker(comment.body, record.marker)) ===
        record.payloadDigest);
}
function pullMatchesDigest(record, headBranch, baseBranch, pull) {
    if (record.payloadDigest === undefined)
        return false;
    return (pullDigest(headBranch, baseBranch, pull.title, contentWithoutMarker(pull.body, record.marker)) === record.payloadDigest);
}
function sanitizeError(error) {
    if (error instanceof ProviderError)
        return `${error.code}: ${error.message}`.slice(0, 200);
    return (error instanceof Error ? error.message : 'provider write failed').slice(0, 200);
}
function isPublicationAttention(reason) {
    if (reason === undefined)
        return false;
    return (reason.startsWith('provider write outcome is unknown') ||
        reason.startsWith('provider write was refused') ||
        reason.startsWith('publication outcome is unknown') ||
        reason.startsWith('publication outcome is unresolved'));
}
function isAnswerAfterQuestion(comment, index, questionIndex, publishedAt) {
    if (questionIndex !== -1)
        return index > questionIndex;
    const created = Date.parse(comment.createdAt);
    const published = Date.parse(publishedAt);
    return Number.isFinite(created) && Number.isFinite(published) && created > published;
}
function commentRef(record) {
    return {
        id: record.remoteId ?? '',
        ...(record.url === undefined ? {} : { url: record.url }),
    };
}
function prValue(item, phase, iteration) {
    const pr = item.prs.find((entry) => entry.phase === phase && entry.iteration === iteration);
    if (pr === undefined)
        return undefined;
    return {
        number: pr.number,
        url: pr.url,
        title: '',
        state: pr.state,
        headBranch: pr.headBranch,
        baseBranch: pr.targetBranch,
        ...(pr.mergeCommit === undefined ? {} : { mergeCommit: pr.mergeCommit }),
        labels: [],
        body: '',
    };
}
function confirmedMergeObservation(binding, pr) {
    return (binding.targetBranch !== '' &&
        pr.state === 'merged' &&
        pr.mergeCommit !== undefined &&
        pr.baseBranch === binding.targetBranch);
}
export class OpenspecIssuesEngine {
    #store;
    #adapters;
    #bindingAdapters;
    #sessions;
    #coordinatorId;
    #now;
    #assertCurrent;
    #maxActiveItems;
    #placement;
    #nodeReservations = new Map();
    #dispatchLock = Promise.resolve();
    #actorCache = new Map();
    #bindings;
    constructor(options) {
        this.#store = options.store;
        this.#adapters = options.adapters ?? new Map();
        this.#bindingAdapters = options.bindingAdapters ?? new Map();
        this.#bindings = new Map(options.bindings.map((binding) => [binding.id, binding]));
        this.#sessions = options.sessions;
        this.#coordinatorId = options.coordinatorId ?? 'openspec-issues';
        this.#now = options.now ?? (() => new Date().toISOString());
        this.#maxActiveItems = options.maxActiveItems ?? DEFAULT_MAX_ACTIVE_ITEMS;
        this.#placement = options.placement ?? new LocalPlacement();
        this.#assertCurrent = options.assertCurrent ?? options.assertOwnerCurrent;
    }
    #checkOwner() {
        this.#assertCurrent?.();
    }
    #adapter(binding) {
        const adapter = this.#bindingAdapters.get(binding.id) ?? this.#adapters.get(binding.provider);
        if (adapter === undefined) {
            throw new OrchestratorError('provider-unavailable', `no adapter for ${binding.provider}`);
        }
        return adapter;
    }
    #noteHistoryAttention(item) {
        const prior = item.state === 'attention' ? (item.phase === undefined ? 'idle' : 'working') : item.state;
        item.attentionReason = `${HISTORY_UNAVAILABLE_PREFIX}; prompt delivery outcome is unknown (state: ${prior})`;
        item.state = 'attention';
    }
    #clearHistoryAttention(item) {
        const reason = item.attentionReason;
        if (reason === undefined || !reason.startsWith(HISTORY_UNAVAILABLE_PREFIX))
            return;
        const match = /\(state: ([a-z-]+)\)$/u.exec(reason);
        const state = match?.[1];
        if (state === 'idle' ||
            state === 'working' ||
            state === 'waiting-owner' ||
            state === 'review' ||
            state === 'done') {
            item.state = state;
        }
        item.attentionReason = undefined;
    }
    #parkUnsupportedLabels(key) {
        const item = this.#item(key);
        if (item === undefined ||
            (item.state === 'attention' && item.attentionReason === LABEL_UNSUPPORTED_REASON)) {
            return;
        }
        this.#commit(key, (current) => {
            current.state = 'attention';
            current.attentionReason = LABEL_UNSUPPORTED_REASON;
        });
    }
    async #dispatchWaiting(binding, priorityKey) {
        const state = this.#store.read();
        const keys = Object.keys(state.items);
        const ordered = priorityKey !== undefined && state.items[priorityKey] !== undefined
            ? [priorityKey, ...keys.filter((key) => key !== priorityKey)]
            : keys;
        for (const key of ordered) {
            const item = state.items[key];
            if (item === undefined)
                continue;
            if (item.bindingId !== binding.id)
                continue;
            if (item.state !== 'working' && item.state !== 'review')
                continue;
            if (item.pending === undefined ||
                item.pendingQuestion !== undefined ||
                item.job !== undefined) {
                continue;
            }
            await this.#store.withItemLock(key, async () => {
                this.#checkOwner();
                const current = this.#item(key);
                if (current === undefined)
                    return;
                if (current.state !== 'working' && current.state !== 'review')
                    return;
                if (current.pending === undefined ||
                    current.pendingQuestion !== undefined ||
                    current.job !== undefined) {
                    return;
                }
                await this.#dispatch(binding, key);
            });
        }
    }
    async #actor(binding, adapter) {
        let cached = this.#actorCache.get(binding.id);
        if (cached === undefined) {
            cached = adapter.getActor();
            this.#actorCache.set(binding.id, cached);
        }
        try {
            const actor = await cached;
            if (!adapter.kind)
                throw new Error('invalid');
            return actor;
        }
        catch {
            this.#actorCache.delete(binding.id);
            throw new OrchestratorError('bot-actor-unavailable', 'provider bot actor could not be verified');
        }
    }
    async #actionableLabels(binding, adapter, observation, actor) {
        if (adapter.capabilities.labelEvents !== true || observation.labelEvents === undefined) {
            return [];
        }
        const intent = new Set(Object.values(INTENT_LABELS));
        const labels = observation.issue.labels;
        const latest = new Map();
        for (const event of observation.labelEvents) {
            if (!intent.has(event.label) || event.actor === actor)
                continue;
            latest.set(event.label, { action: event.action, actor: event.actor });
        }
        const result = [];
        for (const label of labels) {
            const event = latest.get(label);
            if (event === undefined || event.action !== 'added')
                continue;
            if (event.actor.trim() === '' || event.actor === actor)
                continue;
            if (!binding.maintainers.includes(event.actor))
                continue;
            if (!(await adapter.isMaintainer(binding, event.actor)))
                continue;
            result.push(label);
        }
        return result;
    }
    #item(key) {
        return this.#store.read().items[key];
    }
    #commit(key, mutate) {
        this.#checkOwner();
        return this.#store.update((state) => {
            const item = state.items[key];
            if (item === undefined)
                throw new OrchestratorError('item-missing', 'work item is missing');
            mutate(item);
            return structuredClone(item);
        });
    }
    #notePublicationIssue(item, message) {
        if (item.state === 'attention') {
            if (item.attentionReason === undefined)
                item.attentionReason = message;
            return;
        }
        item.attentionReason = `${message} (state: ${item.state})`;
    }
    #clearPublicationAttention(item) {
        const reason = item.attentionReason;
        if (!isPublicationAttention(reason))
            return;
        if (item.outbox.some(isUnresolvedOutbox))
            return;
        const match = /\(state: ([a-z-]+)\)$/u.exec(reason);
        if (match !== null) {
            const state = match[1];
            if (state === 'idle' ||
                state === 'working' ||
                state === 'waiting-owner' ||
                state === 'review' ||
                state === 'done' ||
                state === 'attention') {
                item.state = state;
            }
        }
        item.attentionReason = undefined;
    }
    async #attemptOutbox(key, record, run, adopt, options = {}) {
        options.guard?.();
        this.#checkOwner();
        const initial = this.#item(key);
        if (initial === undefined)
            throw new OrchestratorError('item-missing', 'work item is missing');
        const found = initial.outbox.find((entry) => entry.id === record.id);
        if (found?.state === 'done') {
            const done = options.whenDone?.(structuredClone(found));
            if (done !== undefined) {
                if (options.onDone !== undefined) {
                    options.guard?.();
                    this.#checkOwner();
                    this.#commit(key, (item) => {
                        const current = item.outbox.find((entry) => entry.id === record.id);
                        if (current?.state !== 'done')
                            return;
                        options.onDone?.(item, done.value);
                    });
                }
                return done.value;
            }
        }
        options.guard?.();
        this.#checkOwner();
        let existing;
        this.#commit(key, (item) => {
            const current = item.outbox.find((entry) => entry.id === record.id);
            if (current === undefined) {
                item.outbox.push({ ...record, state: 'pending' });
                existing = undefined;
                return;
            }
            current.marker = record.marker;
            if (record.generation !== undefined)
                current.generation = record.generation;
            if (record.phase !== undefined)
                current.phase = record.phase;
            if (record.target !== undefined)
                current.target = record.target;
            if (record.name !== undefined)
                current.name = record.name;
            if (record.mediaType !== undefined)
                current.mediaType = record.mediaType;
            if (record.payloadDigest !== undefined)
                current.payloadDigest = record.payloadDigest;
            if (current.state === 'done')
                current.state = 'pending';
            existing = structuredClone(current);
        });
        let result;
        try {
            options.guard?.();
            this.#checkOwner();
            result = await run(existing);
        }
        catch (error) {
            if (error instanceof OrchestratorError)
                throw error;
            const unknown = error instanceof ProviderError && !error.definite;
            const state = unknown ? 'unknown' : 'parked';
            const reason = unknown ? 'unknown provider outcome' : sanitizeError(error);
            try {
                this.#checkOwner();
                this.#commit(key, (item) => {
                    const current = item.outbox.find((entry) => entry.id === record.id);
                    if (current === undefined)
                        return;
                    finishOutbox(item, record.id, { state, reason });
                    this.#notePublicationIssue(item, unknown
                        ? 'provider write outcome is unknown; retry reconciles'
                        : 'provider write was refused; retry may reattempt');
                });
            }
            catch {
                // A superseded owner cannot commit; the durable pending intent is reconciled later.
            }
            throw error;
        }
        options.guard?.();
        this.#checkOwner();
        this.#commit(key, (item) => {
            const remote = adopt(item, result);
            finishOutbox(item, record.id, {
                state: 'done',
                reason: undefined,
                ...(remote.remoteId === undefined ? {} : { remoteId: remote.remoteId }),
                ...(remote.url === undefined ? {} : { url: remote.url }),
            });
            this.#clearPublicationAttention(item);
            options.onDone?.(item, result);
        });
        return result;
    }
    async #writeComment(binding, key, input) {
        const adapter = this.#adapter(binding);
        const digest = commentDigest(input.target, input.body);
        const record = {
            id: input.id,
            kind: input.kind,
            state: 'pending',
            marker: input.marker,
            target: `${input.target.target}:${String(input.target.number)}`,
            generation: input.generation,
            ...(input.phase === undefined ? {} : { phase: input.phase }),
            payloadDigest: digest,
        };
        return await this.#attemptOutbox(key, record, async (existing) => {
            return await adapter.upsertComment(binding, {
                target: input.target.target,
                number: input.target.number,
                body: input.body,
                marker: input.marker,
                ...(existing?.remoteId === undefined ? {} : { existingId: existing.remoteId }),
            });
        }, (_item, ref) => ({
            remoteId: ref.id,
            ...(ref.url === undefined ? {} : { url: ref.url }),
        }), {
            ...(input.guard === undefined ? {} : { guard: input.guard }),
            ...(input.onDone === undefined ? {} : { onDone: input.onDone }),
            whenDone: (existing) => existing.payloadDigest === digest ? { value: commentRef(existing) } : undefined,
        });
    }
    async #ensureSummary(binding, key, observation, bodyOverride, guard) {
        const item = this.#item(key);
        if (item === undefined)
            return;
        const recordId = `summary:${item.workItemId}`;
        const existing = item.outbox.find((entry) => entry.id === recordId);
        if (bodyOverride === undefined && existing?.state === 'done')
            return;
        const body = bodyOverride ?? summaryBody(item, observation?.issue.title ?? '');
        await this.#writeComment(binding, key, {
            id: recordId,
            kind: 'comment',
            target: { target: 'issue', number: item.issueNumber },
            body,
            marker: markerFor(`item:${item.workItemId}`),
            generation: item.generation,
            ...(item.phase === undefined ? {} : { phase: item.phase }),
            ...(guard === undefined ? {} : { guard }),
        });
    }
    async #ensureSession(binding, key) {
        const item = this.#item(key);
        this.#checkOwner();
        const nodeId = item.assignedNodeId ?? 'local';
        const workspaceId = item.assignedWorkspaceId ?? item.workspaceId;
        if (item.sessionConfirmed === true) {
            const exists = await this.#sessions.exists(item.sessionId, nodeId);
            this.#checkOwner();
            if (!exists) {
                this.#commit(key, (current) => {
                    current.state = 'attention';
                    current.attentionReason = 'bound lead session is missing; explicit rebind is required';
                });
                await this.#attention(binding, key);
                return this.#item(key);
            }
            return item;
        }
        await this.#ensureSummary(binding, key);
        this.#checkOwner();
        try {
            const ensured = await this.#sessions.ensure({
                workspaceId,
                sessionId: item.sessionId,
                agentPreset: item.agentPreset,
                nodeId,
            });
            this.#checkOwner();
            if (ensured.sessionId !== item.sessionId)
                throw new Error('session id mismatch');
        }
        catch (error) {
            if (error instanceof ProviderError && !error.definite)
                throw error;
            let exists = false;
            try {
                exists = await this.#sessions.exists(item.sessionId, nodeId);
            }
            catch {
                exists = false;
            }
            this.#checkOwner();
            if (!exists) {
                this.#commit(key, (current) => {
                    current.state = 'attention';
                    current.attentionReason = 'lead session could not be created or adopted';
                });
                await this.#attention(binding, key);
                return this.#item(key);
            }
        }
        this.#checkOwner();
        return this.#commit(key, (current) => {
            current.sessionConfirmed = true;
        });
    }
    async #attention(binding, key, guard) {
        const item = this.#item(key);
        if (item === undefined)
            return;
        if (this.#adapter(binding).capabilities.labels !== true)
            return;
        await this.#label(binding, key, { target: 'issue', number: item.issueNumber }, ATTENTION_LABEL, true, guard);
    }
    async #label(binding, key, target, label, present, guard, options = {}) {
        const adapter = this.#adapter(binding);
        if (adapter.capabilities.labels !== true) {
            this.#parkUnsupportedLabels(key);
            throw new OrchestratorError('labels-unsupported', LABEL_UNSUPPORTED_REASON);
        }
        const item = this.#item(key);
        if (item === undefined)
            return;
        const generation = item.generation;
        const targetKey = `${target.target}:${String(target.number)}`;
        let latest;
        for (const entry of item.outbox) {
            if (entry.kind !== 'label' || isSupersededOutbox(entry))
                continue;
            if (entry.target !== targetKey)
                continue;
            if (labelFromOutboxId(entry.id)?.label !== label)
                continue;
            latest = entry;
        }
        if (latest !== undefined) {
            const parsed = labelFromOutboxId(latest.id);
            const sameAction = parsed?.present === present;
            if (sameAction && latest.generation === generation) {
                if (latest.state === 'done') {
                    if (options.force !== true)
                        return;
                }
                else {
                    const record = {
                        id: latest.id,
                        kind: 'label',
                        state: 'pending',
                        marker: markerFor(latest.id),
                        target: targetKey,
                        generation,
                        ...(item.phase === undefined ? {} : { phase: item.phase }),
                    };
                    await this.#attemptOutbox(key, record, async () => {
                        await adapter.setLabel(binding, target, label, present);
                    }, () => ({}), {
                        ...(guard === undefined ? {} : { guard }),
                        whenDone: () => ({ value: undefined }),
                    });
                    return;
                }
            }
        }
        const count = item.outbox.filter((entry) => entry.kind === 'label' &&
            entry.target === targetKey &&
            entry.generation === generation &&
            labelFromOutboxId(entry.id)?.label === label &&
            labelFromOutboxId(entry.id)?.present === present).length;
        const base = `label:${target.target}:${String(target.number)}:${label}:${present ? 'add' : 'remove'}:${String(generation)}`;
        const id = count === 0 ? base : `${base}:${String(count + 1)}`;
        const record = {
            id,
            kind: 'label',
            state: 'pending',
            marker: markerFor(id),
            target: targetKey,
            generation,
            ...(item.phase === undefined ? {} : { phase: item.phase }),
        };
        await this.#attemptOutbox(key, record, async () => {
            await adapter.setLabel(binding, target, label, present);
        }, () => ({}), {
            ...(guard === undefined ? {} : { guard }),
            whenDone: () => ({ value: undefined }),
        });
    }
    #reviewed(item) {
        return item.reviewed === true || (item.phase !== undefined && item.state === 'review');
    }
    async #reconcileIssueLabels(binding, key, observation) {
        const item = this.#item(key);
        if (item === undefined)
            return;
        const observed = new Set(observation.issue.labels);
        if (item.state === 'attention') {
            if (!observed.has(ATTENTION_LABEL)) {
                await this.#label(binding, key, { target: 'issue', number: item.issueNumber }, ATTENTION_LABEL, true, undefined, { force: true });
            }
            return;
        }
        if (item.phase === undefined)
            return;
        const phase = item.phase;
        const reviewed = this.#reviewed(item);
        const completed = item.state === 'done' || isCurrentPhaseMergeConfirmed(item, binding.targetBranch);
        const pendingReview = item.state === 'review' || (item.state === 'waiting-owner' && reviewed);
        const desired = new Map();
        for (const label of Object.values(REVIEW_LABEL))
            desired.set(label, false);
        for (const label of Object.values(DONE_LABEL))
            desired.set(label, false);
        desired.set(ATTENTION_LABEL, false);
        if (!completed && pendingReview) {
            desired.set(REVIEW_LABEL[phase], true);
        }
        else if (completed) {
            desired.set(DONE_LABEL[phase], true);
        }
        for (const [label, want] of desired) {
            if (observed.has(label) === want)
                continue;
            await this.#label(binding, key, { target: 'issue', number: item.issueNumber }, label, want, undefined, { force: true });
        }
        const staleIntent = pendingReview || completed ? INTENT_LABELS[phase] : undefined;
        if (staleIntent !== undefined && observed.has(staleIntent)) {
            await this.#label(binding, key, { target: 'issue', number: item.issueNumber }, staleIntent, false, undefined, { force: true });
        }
    }
    async #reconcilePrLabels(binding, key, item, prNumber, observedLabels, isCurrentPr) {
        if (!isCurrentPr || item.phase === undefined || item.state === 'attention')
            return;
        const phase = item.phase;
        const reviewed = this.#reviewed(item);
        const completed = item.state === 'done' || isCurrentPhaseMergeConfirmed(item, binding.targetBranch);
        const wantReview = !completed && (item.state === 'review' || (item.state === 'waiting-owner' && reviewed));
        const label = REVIEW_LABEL[phase];
        if (observedLabels.includes(label) === wantReview)
            return;
        await this.#label(binding, key, { target: 'pr', number: prNumber }, label, wantReview, undefined, { force: true });
    }
    async #reconcileCurrentPrLabels(binding, key) {
        const item = this.#item(key);
        if (item === undefined || item.phase === undefined)
            return;
        const reviewed = this.#reviewed(item);
        if (item.state !== 'review' && !(item.state === 'waiting-owner' && reviewed))
            return;
        const iteration = item.phase === 'propose' ? Math.max(1, item.planIteration) : 1;
        const pr = phasePr(item, item.phase, iteration);
        if (pr === undefined || pr.number <= 0 || pr.state === 'closed')
            return;
        let labels;
        try {
            const observed = await this.#adapter(binding).observePullRequest(binding, pr.number);
            labels = observed.pullRequest.labels;
        }
        catch {
            return;
        }
        this.#checkOwner();
        const current = this.#item(key);
        if (current === undefined)
            return;
        await this.#reconcilePrLabels(binding, key, current, pr.number, labels, true);
    }
    async #syncStartLabels(binding, key) {
        const item = this.#item(key);
        if (item?.phase === undefined)
            return;
        for (const label of [...Object.values(REVIEW_LABEL), ...Object.values(DONE_LABEL)]) {
            await this.#label(binding, key, { target: 'issue', number: item.issueNumber }, label, false);
        }
    }
    async #completePhase(binding, key, prNumber, phase) {
        const item = this.#item(key);
        if (phase !== 'explore') {
            await this.#label(binding, key, { target: 'issue', number: item.issueNumber }, statusLabel(phase), false);
            if (prNumber > 0) {
                await this.#label(binding, key, { target: 'pr', number: prNumber }, statusLabel(phase), false);
            }
        }
        await this.#label(binding, key, { target: 'issue', number: item.issueNumber }, DONE_LABEL[phase], true);
    }
    async #completeMergedPhase(binding, key, phase, prNumber) {
        await this.#completePhase(binding, key, prNumber, phase);
        const before = this.#item(key);
        const adapter = this.#adapter(binding);
        let pendingNext;
        try {
            const actor = await this.#actor(binding, adapter);
            const observed = await adapter.observeIssue(binding, before.issueNumber);
            const actionable = await this.#actionableLabels(binding, adapter, observed, actor);
            const intents = intentPhases(actionable);
            if (intents.length === 1 && intents[0] !== phase)
                pendingNext = intents[0];
        }
        catch {
            pendingNext = undefined;
        }
        const activeJob = before.job !== undefined &&
            before.job.state !== 'cancelled' &&
            before.job.state !== 'completed';
        let startNext;
        this.#commit(key, (current) => {
            current.state = 'done';
            current.intent = undefined;
            current.reviewed = false;
            current.publicationEvidence = undefined;
            current.generation += 1;
            current.pending = undefined;
            if (!activeJob)
                current.job = undefined;
            current.attentionReason = undefined;
            if (pendingNext !== undefined &&
                pendingNext !== phase &&
                prerequisitesMet(pendingNext, current, binding.targetBranch)) {
                startNext = pendingNext;
                current.phase = pendingNext;
                current.intent = pendingNext;
                current.state = 'working';
                current.reviewed = false;
                current.pending = {
                    key: `intent:${pendingNext}:${String(current.generation)}`,
                    phase: pendingNext,
                    generation: current.generation,
                    reason: 'phase-start',
                };
                if (pendingNext === 'propose' && current.planIteration === 0)
                    current.planIteration = 1;
            }
        });
        if (startNext !== undefined) {
            await this.#syncStartLabels(binding, key);
            await this.#dispatch(binding, key);
        }
    }
    async #deliver(binding, key, jobId) {
        this.#checkOwner();
        const item = this.#item(key);
        if (item === undefined || item.job?.id !== jobId)
            return;
        const job = item.job;
        if (job.prompt === undefined)
            return;
        let result;
        try {
            result = await this.#sessions.prompt(item.sessionId, job.requestId, job.prompt, item.assignedNodeId ?? 'local');
        }
        catch {
            this.#checkOwner();
            result = { outcome: 'unknown' };
        }
        this.#checkOwner();
        if (this.#item(key)?.job?.id !== jobId)
            return;
        if (result.outcome === 'accepted') {
            this.#commit(key, (current) => {
                if (current.job?.id !== jobId)
                    return;
                current.job.state = 'queued';
                current.job.cursor = result.cursor ?? 0;
                current.job.prompt = undefined;
            });
            return;
        }
        if (result.outcome === 'unknown') {
            this.#commit(key, (current) => {
                if (current.job?.id === jobId)
                    current.job.state = 'unknown';
                current.state = 'attention';
                current.attentionReason = 'prompt delivery outcome is unknown; reconcile before retry';
            });
            await this.#attention(binding, key);
            return;
        }
        this.#commit(key, (current) => {
            if (current.job?.id === jobId)
                current.job.state = 'cancelled';
            current.state = 'attention';
            current.attentionReason = 'lead session refused the job prompt';
        });
        await this.#attention(binding, key);
    }
    async #dispatch(binding, key) {
        const previous = this.#dispatchLock;
        let release;
        this.#dispatchLock = new Promise((resolve) => {
            release = resolve;
        });
        await previous;
        try {
            await this.#dispatchLocked(binding, key);
        }
        finally {
            release();
        }
    }
    async #dispatchLocked(binding, key) {
        const initial = this.#item(key);
        if (initial === undefined ||
            initial.state === 'attention' ||
            initial.phase === undefined ||
            initial.pending === undefined ||
            initial.job !== undefined ||
            initial.pendingQuestion !== undefined) {
            return;
        }
        if (this.#adapter(binding).capabilities.labels !== true) {
            this.#parkUnsupportedLabels(key);
            return;
        }
        if (initial.pending.phase !== initial.phase ||
            initial.pending.generation !== initial.generation) {
            const pendingKey = initial.pending.key;
            this.#commit(key, (item) => {
                if (item.pending?.key === pendingKey)
                    item.pending = undefined;
            });
            return;
        }
        const chosen = await this.#placement.choose({
            binding,
            item: initial,
            items: Object.values(this.#store.read().items),
            reservations: new Map(this.#nodeReservations),
            maxLocal: this.#maxActiveItems,
        });
        if (chosen === undefined)
            return;
        this.#checkOwner();
        const located = this.#item(key);
        if (located === undefined ||
            located.pending === undefined ||
            located.phase === undefined ||
            located.job !== undefined ||
            located.pendingQuestion !== undefined ||
            located.state === 'attention') {
            return;
        }
        if (located.pending.phase !== located.phase ||
            located.pending.generation !== located.generation) {
            return;
        }
        this.#nodeReservations.set(chosen.nodeId, (this.#nodeReservations.get(chosen.nodeId) ?? 0) + 1);
        try {
            this.#commit(key, (item) => {
                item.assignedNodeId = chosen.nodeId;
                item.assignedWorkspaceId = chosen.workspaceId;
            });
            const session = await this.#ensureSession(binding, key);
            if (session.state === 'attention' || session.sessionConfirmed !== true)
                return;
            this.#checkOwner();
            const current = this.#item(key);
            if (current === undefined ||
                current.pending === undefined ||
                current.phase === undefined ||
                current.job !== undefined ||
                current.pendingQuestion !== undefined ||
                current.state === 'attention') {
                return;
            }
            const pending = current.pending;
            if (pending.phase !== current.phase || pending.generation !== current.generation) {
                this.#commit(key, (item) => {
                    if (item.pending?.key === pending.key)
                        item.pending = undefined;
                });
                return;
            }
            const jobId = `job:${current.workItemId}:${String(current.generation)}:${pending.key}`;
            const requestId = requestIdFor(jobId);
            const createdAt = this.#now();
            const prompt = phasePrompt({
                binding,
                item: current,
                phase: pending.phase,
                jobId,
                reason: pending.reason,
            });
            const promptDigest = createHash('sha256').update(prompt).digest('hex');
            this.#commit(key, (item) => {
                item.job = {
                    id: jobId,
                    requestId,
                    generation: item.generation,
                    phase: pending.phase,
                    promptDigest,
                    state: 'dispatching',
                    prompt,
                    createdAt,
                };
                // The job is the durable record of the original observation; anything
                // queued later in pending is a new follow-up.
                item.pending = undefined;
            });
            await this.#deliver(binding, key, jobId);
        }
        finally {
            const remaining = (this.#nodeReservations.get(chosen.nodeId) ?? 1) - 1;
            if (remaining <= 0)
                this.#nodeReservations.delete(chosen.nodeId);
            else
                this.#nodeReservations.set(chosen.nodeId, remaining);
        }
    }
    async #recoverWorkItemId(observation, actor) {
        let recovered;
        for (const comment of observation.comments) {
            if (comment.author !== actor || comment.kind !== 'issue-comment')
                continue;
            for (const match of comment.body.matchAll(/<!-- dsh-openspec-issues:(.*?) -->/gu)) {
                const marker = match[1] ?? '';
                if (!marker.startsWith('item:'))
                    continue;
                const value = marker.slice('item:'.length);
                if (value === '' || value.length > 128 || !/^[A-Za-z0-9_-]+$/u.test(value))
                    continue;
                recovered = value;
            }
        }
        return recovered;
    }
    #recoverPendingQuestion(key, comments) {
        const item = this.#item(key);
        if (item === undefined || item.pendingQuestion !== undefined || item.phase === undefined)
            return;
        if (item.state === 'done' || item.state === 'attention' || item.state === 'idle')
            return;
        const record = [...item.outbox]
            .reverse()
            .find((entry) => entry.kind === 'question' &&
            entry.state === 'done' &&
            !(item.answeredQuestionIds ?? []).includes(entry.id) &&
            (entry.phase ?? item.phase) === item.phase &&
            (entry.generation ?? item.generation) === item.generation);
        if (record === undefined)
            return;
        const found = comments?.find((comment) => comment.body.trimEnd().endsWith(record.marker));
        const phase = record.phase ?? item.phase;
        const target = record.target ?? `issue:${String(item.issueNumber)}`;
        const commentId = record.remoteId ?? found?.id;
        const publishedAt = record.publishedAt !== undefined
            ? record.publishedAt
            : found?.createdAt !== undefined && Number.isFinite(Date.parse(found.createdAt))
                ? found.createdAt
                : this.#now();
        this.#commit(key, (current) => {
            if (current.pendingQuestion !== undefined || current.phase === undefined)
                return;
            if (current.phase !== phase)
                return;
            if (current.state === 'done' || current.state === 'attention' || current.state === 'idle')
                return;
            current.pendingQuestion = {
                id: record.id,
                phase,
                generation: record.generation ?? current.generation,
                target,
                ...(commentId === undefined ? {} : { commentId }),
                publishedAt,
                consumedAnswers: [],
            };
            current.state = 'waiting-owner';
        });
    }
    async processIssue(binding, observation) {
        const key = itemKey(binding, observation.issue.number);
        await this.#store.withItemLock(key, async () => {
            this.#checkOwner();
            const adapter = this.#adapter(binding);
            let actor;
            try {
                actor = await this.#actor(binding, adapter);
            }
            catch {
                return;
            }
            this.#checkOwner();
            const actionable = await this.#actionableLabels(binding, adapter, observation, actor);
            const intents = intentPhases(actionable);
            let item = this.#item(key);
            if (item?.outbox.some(isUnresolvedOutbox) === true) {
                await this.#reconcileOutbox(binding, key, observation, { automatic: true });
                this.#checkOwner();
                item = this.#item(key);
            }
            const isMaintainer = async (name) => {
                if (name === actor)
                    return false;
                if (!binding.maintainers.includes(name))
                    return false;
                return await adapter.isMaintainer(binding, name);
            };
            if (item === undefined) {
                if (intents.length === 0)
                    return;
                const recovered = await this.#recoverWorkItemId(observation, actor);
                const workItemId = recovered ?? randomUUID();
                const sessionId = sessionIdFor(this.#coordinatorId, workItemId);
                const created = {
                    workItemId,
                    bindingId: binding.id,
                    issueNumber: observation.issue.number,
                    issueUrl: observation.issue.url,
                    sessionId,
                    sessionConfirmed: false,
                    workspaceId: binding.workspaceId,
                    agentPreset: binding.agentPreset,
                    state: 'idle',
                    generation: 0,
                    planIteration: 0,
                    processedRevisions: Object.fromEntries(observation.comments.map((comment) => [comment.id, comment.revision])),
                    consumedAnswers: [],
                    prs: [],
                    outbox: [],
                };
                this.#checkOwner();
                this.#store.update((state) => {
                    state.items[key] = created;
                });
                await this.#ensureSummary(binding, key, observation);
                item = this.#item(key);
            }
            this.#recoverPendingQuestion(key, observation.comments);
            item = this.#item(key);
            let decision = decideIntent(actionable, item);
            if (decision.kind === 'accept') {
                // A newer human command may have arrived after this snapshot was observed.
                const latest = await adapter.observeIssue(binding, observation.issue.number);
                this.#checkOwner();
                const latestActionable = await this.#actionableLabels(binding, adapter, latest, actor);
                decision = decideIntent(latestActionable, item);
            }
            if (decision.kind === 'conflict') {
                this.#commit(key, (current) => {
                    current.generation += 1;
                    current.state = 'attention';
                    current.attentionReason = 'multiple OpenSpec intent labels are present';
                });
                await this.#attention(binding, key);
                return;
            }
            if (decision.kind === 'accept') {
                const phase = decision.phase;
                if (adapter.capabilities.labels !== true) {
                    this.#parkUnsupportedLabels(key);
                    return;
                }
                const canStart = prerequisitesMet(phase, item, binding.targetBranch);
                if (!canStart) {
                    this.#commit(key, (current) => {
                        current.intent = phase;
                    });
                    return;
                }
                this.#commit(key, (current) => {
                    if (phase === 'propose' && (decision.nextIteration || current.planIteration === 0)) {
                        current.planIteration = Math.max(1, current.planIteration + 1);
                    }
                    current.phase = phase;
                    current.intent = phase;
                    current.state = 'working';
                    current.generation += 1;
                    current.attentionReason = undefined;
                    current.reviewed = false;
                    current.publicationEvidence = undefined;
                    current.pending = {
                        key: `intent:${phase}:${String(current.generation)}`,
                        phase,
                        generation: current.generation,
                        reason: 'intent',
                    };
                });
                await this.#syncStartLabels(binding, key);
                await this.#label(binding, key, { target: 'issue', number: item.issueNumber }, ATTENTION_LABEL, false);
                await this.#dispatch(binding, key);
                return;
            }
            if (decision.kind === 'pending') {
                this.#commit(key, (current) => {
                    current.intent = decision.phase;
                });
            }
            if (this.#item(key)?.state === 'idle') {
                // The initial summary succeeded but a prior attempt stopped before accepting work.
                return;
            }
            await this.#reconcileIssueLabels(binding, key, observation);
            await this.#reconcileCurrentPrLabels(binding, key);
            const current = this.#item(key);
            const fresh = (comment) => current.processedRevisions[comment.id] !== comment.revision;
            if (current.pendingQuestion !== undefined) {
                const question = current.pendingQuestion;
                const questionIndex = observation.comments.findIndex((comment) => comment.id === question.commentId ||
                    comment.body.trimEnd().endsWith(markerFor(question.id)));
                const answers = [];
                for (const [index, comment] of observation.comments.entries()) {
                    if (!fresh(comment))
                        continue;
                    if (!isAnswerAfterQuestion(comment, index, questionIndex, question.publishedAt))
                        continue;
                    if (question.consumedAnswers.includes(comment.revision) ||
                        current.consumedAnswers.includes(comment.revision)) {
                        continue;
                    }
                    if (!(await isMaintainer(comment.author)))
                        continue;
                    answers.push(comment);
                }
                if (answers.length > 0) {
                    const answerKey = answers.map((comment) => `${comment.id}:${comment.revision}`).join(',');
                    const reviewed = this.#reviewed(current);
                    this.#commit(key, (entry) => {
                        for (const comment of answers) {
                            entry.processedRevisions[comment.id] = comment.revision;
                            entry.consumedAnswers.push(comment.revision);
                            entry.pendingQuestion?.consumedAnswers.push(comment.revision);
                        }
                        entry.pendingQuestion = undefined;
                        entry.answeredQuestionIds = [
                            ...(entry.answeredQuestionIds ?? []).filter((id) => id !== question.id),
                            question.id,
                        ];
                        entry.state = reviewed ? 'review' : 'working';
                        entry.pending = {
                            key: `answer:${answerKey}`,
                            phase: entry.phase,
                            generation: entry.generation,
                            reason: 'question-answer',
                        };
                    });
                    await this.#dispatch(binding, key);
                }
                return;
            }
            if (current.state === 'working' || current.state === 'review') {
                const feedback = [];
                for (const comment of observation.comments) {
                    if (!fresh(comment) || !(await isMaintainer(comment.author)))
                        continue;
                    feedback.push(comment);
                }
                if (feedback.length > 0) {
                    this.#queueComments(key, feedback, 'comments:');
                    await this.#dispatch(binding, key);
                }
            }
        });
    }
    #queueComments(key, comments, prefix) {
        let queued = false;
        this.#commit(key, (item) => {
            const fresh = comments.filter((comment) => item.processedRevisions[comment.id] !== comment.revision);
            if (fresh.length === 0 || item.phase === undefined)
                return;
            for (const comment of fresh)
                item.processedRevisions[comment.id] = comment.revision;
            const batch = fresh.map((comment) => `${comment.id}:${comment.revision}`).join(',');
            const batchKey = `${prefix}${batch}`;
            const pending = item.pending;
            if (pending !== undefined &&
                pending.phase === item.phase &&
                pending.generation === item.generation) {
                pending.key = `${pending.key},${batchKey}`;
            }
            else {
                item.pending = {
                    key: batchKey,
                    phase: item.phase,
                    generation: item.generation,
                    reason: 'comments',
                };
            }
            queued = true;
        });
        return queued;
    }
    async processPull(binding, observation) {
        const state = this.#store.read();
        const found = Object.entries(state.items).find(([, item]) => item.bindingId === binding.id &&
            item.prs.some((entry) => entry.number === observation.pullRequest.number));
        if (found === undefined)
            return;
        const [key] = found;
        await this.#store.withItemLock(key, async () => {
            this.#checkOwner();
            const adapter = this.#adapter(binding);
            let actor;
            try {
                actor = await this.#actor(binding, adapter);
            }
            catch {
                return;
            }
            const item = this.#item(key);
            const tracked = item.prs.find((entry) => entry.number === observation.pullRequest.number);
            if (tracked === undefined)
                return;
            const pr = observation.pullRequest;
            const iteration = tracked.phase === 'propose' ? Math.max(1, item.planIteration) : 1;
            const isCurrentPr = tracked.iteration === iteration &&
                phasePr(item, tracked.phase, iteration)?.number === tracked.number;
            this.#commit(key, (current) => {
                const record = current.prs.find((entry) => entry.number === pr.number);
                if (record === undefined)
                    return;
                record.state = pr.state;
                if (pr.baseBranch !== '')
                    record.targetBranch = pr.baseBranch;
                if (pr.mergeCommit !== undefined)
                    record.mergeCommit = pr.mergeCommit;
                record.mergeConfirmed = confirmedMergeObservation(binding, pr);
            });
            const confirmed = confirmedMergeObservation(binding, pr);
            if (confirmed && tracked.phase === item.phase && item.state === 'review' && isCurrentPr) {
                const phase = item.phase;
                await this.#completeMergedPhase(binding, key, phase, pr.number);
                return;
            }
            if (pr.state === 'closed' &&
                tracked.phase === item.phase &&
                item.state !== 'done' &&
                isCurrentPr) {
                this.#commit(key, (current) => {
                    current.state = 'attention';
                    current.attentionReason = 'phase pull request was closed without merge';
                    current.generation += 1;
                });
                await this.#attention(binding, key);
                return;
            }
            await this.#reconcilePrLabels(binding, key, this.#item(key), pr.number, pr.labels, isCurrentPr && tracked.phase === item.phase);
            if ((item.state === 'review' || item.state === 'working') &&
                item.pendingQuestion === undefined) {
                const feedback = [];
                for (const comment of observation.comments) {
                    if (comment.author === actor || !binding.maintainers.includes(comment.author))
                        continue;
                    if (item.processedRevisions[comment.id] === comment.revision)
                        continue;
                    if (!(await adapter.isMaintainer(binding, comment.author)))
                        continue;
                    feedback.push(comment);
                }
                if (feedback.length > 0) {
                    this.#queueComments(key, feedback, 'pr-comments:');
                    await this.#dispatch(binding, key);
                }
            }
        });
    }
    async syncSession(sessionId, events) {
        const state = this.#store.read();
        const found = Object.entries(state.items).find(([, item]) => item.sessionId === sessionId && item.job !== undefined);
        if (found === undefined)
            return;
        const [key] = found;
        let dispatchBinding;
        await this.#store.withItemLock(key, async () => {
            this.#checkOwner();
            const item = this.#item(key);
            const job = item?.job;
            if (item === undefined || job === undefined)
                return;
            if (job.state === 'cancelled' || job.state === 'completed')
                return;
            let eventPage;
            if (events === undefined) {
                try {
                    eventPage = await this.#sessions.events(sessionId, job.cursor ?? 0, item.assignedNodeId ?? 'local');
                }
                catch {
                    this.#checkOwner();
                    const binding = this.#bindings.get(item.bindingId);
                    this.#commit(key, (current) => {
                        if (current.job?.id !== job.id)
                            return;
                        this.#noteHistoryAttention(current);
                    });
                    if (binding !== undefined) {
                        try {
                            await this.#attention(binding, key);
                        }
                        catch {
                            // The attention label is repaired on the next scan if the provider is unavailable.
                        }
                    }
                    return;
                }
            }
            else {
                eventPage = events;
            }
            this.#checkOwner();
            const completion = promptCompletion(eventPage, job.requestId, job.cursor ?? 0);
            if (!completion.completed) {
                const current = this.#item(key);
                const historyParked = current?.state === 'attention' &&
                    current.attentionReason?.startsWith(HISTORY_UNAVAILABLE_PREFIX) === true;
                if ((completion.found && (job.state === 'dispatching' || job.state === 'unknown')) ||
                    historyParked) {
                    this.#commit(key, (current) => {
                        if (current.job?.id !== job.id)
                            return;
                        if (completion.found &&
                            (current.job.state === 'dispatching' || current.job.state === 'unknown')) {
                            current.job.state = 'queued';
                            current.job.cursor = current.job.cursor ?? 0;
                        }
                        if (current.state === 'attention' &&
                            current.attentionReason?.startsWith('prompt delivery outcome') === true) {
                            current.state = 'working';
                            current.attentionReason = undefined;
                        }
                        this.#clearHistoryAttention(current);
                    });
                }
                return;
            }
            this.#commit(key, (current) => {
                if (current.job?.id !== job.id)
                    return;
                current.lastCompletedJob = job.id;
                current.job = undefined;
                if (current.state === 'attention' &&
                    current.attentionReason?.startsWith('prompt delivery outcome') === true) {
                    current.state = 'working';
                    current.attentionReason = undefined;
                }
                this.#clearHistoryAttention(current);
            });
            const completedItem = this.#item(key);
            if (completedItem === undefined)
                return;
            dispatchBinding = this.#bindings.get(completedItem.bindingId);
        });
        if (dispatchBinding !== undefined)
            await this.#dispatchWaiting(dispatchBinding, key);
    }
    async syncActiveSessions() {
        const state = this.#store.read();
        for (const item of Object.values(state.items)) {
            if (item.job !== undefined &&
                (item.job.state === 'queued' ||
                    item.job.state === 'unknown' ||
                    item.job.state === 'dispatching')) {
                await this.syncSession(item.sessionId);
            }
        }
    }
    async dispatchPending(binding) {
        const state = this.#store.read();
        for (const [key, item] of Object.entries(state.items)) {
            if (item.bindingId !== binding.id)
                continue;
            const hasWork = (item.state === 'working' || item.state === 'review') && item.pending !== undefined;
            const hasOutbox = item.outbox.some(isUnresolvedOutbox);
            if (!hasWork && !hasOutbox)
                continue;
            await this.#store.withItemLock(key, async () => {
                this.#checkOwner();
                const current = this.#item(key);
                if (current === undefined)
                    return;
                if (current.outbox.some(isUnresolvedOutbox)) {
                    await this.#reconcileOutbox(binding, key, undefined, { automatic: true });
                }
                const after = this.#item(key);
                if (after !== undefined &&
                    (after.state === 'working' || after.state === 'review') &&
                    after.pending !== undefined) {
                    await this.#dispatch(binding, key);
                }
            });
        }
    }
    // ---------- outbox reconciliation ----------
    #parkOutbox(key, id, reason) {
        this.#commit(key, (current) => {
            const entry = current.outbox.find((candidate) => candidate.id === id);
            if (entry === undefined || entry.state === 'done')
                return;
            entry.state = 'parked';
            entry.reason = reason;
            entry.attempts = (entry.attempts ?? 0) + 1;
            this.#notePublicationIssue(current, 'publication outcome is unresolved; retry reconciles');
        });
    }
    #adoptComment(key, id, found) {
        this.#commit(key, (current) => {
            const entry = current.outbox.find((candidate) => candidate.id === id);
            if (entry === undefined || entry.state === 'done')
                return;
            finishOutbox(current, id, { state: 'done', remoteId: found.id, reason: undefined });
            this.#clearPublicationAttention(current);
        });
    }
    async #reconcileOutbox(binding, key, observation, options = {}) {
        let item = this.#item(key);
        if (item === undefined)
            return 0;
        this.#checkOwner();
        const adapter = this.#adapter(binding);
        let actor;
        try {
            actor = await this.#actor(binding, adapter);
        }
        catch {
            return item.outbox.filter(isUnresolvedOutbox).length;
        }
        let unresolved = 0;
        for (const record of [...item.outbox]) {
            if (record.state === 'done' || isSupersededOutbox(record))
                continue;
            const current = this.#item(key);
            if (current === undefined)
                return unresolved;
            if (record.generation !== undefined &&
                record.generation !== current.generation &&
                !record.id.startsWith('summary:')) {
                this.#commit(key, (entry) => {
                    const target = entry.outbox.find((candidate) => candidate.id === record.id);
                    if (target === undefined || target.state === 'done')
                        return;
                    target.state = 'parked';
                    target.reason = SUPERSEDED_REASON;
                    target.attempts = (target.attempts ?? 0) + 1;
                });
                continue;
            }
            if (options.automatic === true && (record.attempts ?? 0) >= AUTO_RECONCILE_LIMIT) {
                unresolved += 1;
                continue;
            }
            let resolved = false;
            try {
                if (record.kind === 'label') {
                    resolved = await this.#reconcileLabel(binding, key, record);
                }
                else if (record.kind === 'pr') {
                    resolved = await this.#reconcilePullRequest(binding, key, record, adapter);
                }
                else if (record.kind === 'comment') {
                    resolved = await this.#reconcileComment(binding, key, record, observation, actor, adapter);
                }
                else if (record.kind === 'question') {
                    resolved = await this.#reconcileQuestion(binding, key, record, observation, actor, adapter);
                }
                else if (record.kind === 'artifact') {
                    resolved = await this.#reconcileArtifact(binding, key, record, adapter);
                }
                else {
                    resolved = false;
                }
            }
            catch {
                resolved = false;
            }
            if (!resolved) {
                const after = this.#item(key)?.outbox.find((entry) => entry.id === record.id);
                if (after !== undefined && after.state !== 'done' && !isSupersededOutbox(after)) {
                    unresolved += 1;
                }
            }
            item = this.#item(key);
        }
        const cleanup = this.#item(key);
        if (cleanup !== undefined && isPublicationAttention(cleanup.attentionReason)) {
            this.#commit(key, (current) => {
                this.#clearPublicationAttention(current);
            });
        }
        return unresolved;
    }
    async #reconcileArtifact(binding, key, record, adapter) {
        const target = outboxTarget(record);
        if (target === undefined)
            return false;
        const findArtifact = adapter.findArtifact;
        if (!adapter.capabilities.artifacts)
            return false;
        if (findArtifact === undefined) {
            this.#parkOutbox(key, record.id, 'artifact lookup is unavailable; session republish required');
            return false;
        }
        if (record.name === undefined ||
            record.mediaType === undefined ||
            record.marker.trim() === '') {
            this.#parkOutbox(key, record.id, 'marked artifact identity is incomplete; session republish required');
            return false;
        }
        let found;
        try {
            found = await findArtifact.call(adapter, binding, target, record.marker, record.name, record.mediaType);
        }
        catch {
            return false;
        }
        this.#checkOwner();
        if (found === undefined || found.id === '') {
            this.#parkOutbox(key, record.id, 'marked artifact was not found; session republish required');
            return false;
        }
        this.#commit(key, (current) => {
            const entry = current.outbox.find((candidate) => candidate.id === record.id);
            if (entry === undefined || entry.state === 'done')
                return;
            finishOutbox(current, record.id, {
                state: 'done',
                remoteId: found.id,
                ...(found.url === undefined ? {} : { url: found.url }),
                reason: undefined,
            });
            this.#clearPublicationAttention(current);
        });
        return true;
    }
    async #reconcileLabel(binding, key, record) {
        const parsed = labelFromOutboxId(record.id);
        const target = outboxTarget(record);
        if (parsed === undefined || target === undefined)
            return false;
        const adapter = this.#adapter(binding);
        try {
            await this.#attemptOutbox(key, record, async () => {
                await adapter.setLabel(binding, target, parsed.label, parsed.present);
            }, () => ({}), { whenDone: () => ({ value: undefined }) });
            return true;
        }
        catch {
            return false;
        }
    }
    async #reconcilePullRequest(binding, key, record, adapter) {
        const spec = prFromOutboxId(record.id);
        const item = this.#item(key);
        if (spec === undefined || item === undefined)
            return false;
        const headBranch = `openspec/${String(item.issueNumber)}/${spec.phase}-${String(spec.iteration)}`;
        const pr = await adapter.findPullRequest(binding, headBranch, binding.targetBranch, record.marker);
        this.#checkOwner();
        if (pr === undefined) {
            this.#parkOutbox(key, record.id, 'marked pull request was not found; session republish required');
            return false;
        }
        if (pr.headBranch !== headBranch ||
            pr.baseBranch !== binding.targetBranch ||
            !pullMatchesDigest(record, headBranch, binding.targetBranch, pr)) {
            this.#parkOutbox(key, record.id, 'marked pull request content did not match; session republish required');
            return false;
        }
        this.#commit(key, (current) => {
            const found = current.outbox.find((entry) => entry.id === record.id);
            if (found === undefined || found.state === 'done')
                return;
            const existing = current.prs.find((entry) => entry.number === pr.number);
            const phasePrRecord = {
                phase: spec.phase,
                iteration: spec.iteration,
                number: pr.number,
                url: pr.url,
                headBranch: pr.headBranch || headBranch,
                targetBranch: pr.baseBranch || binding.targetBranch,
                state: pr.state,
                ...(pr.mergeCommit === undefined ? {} : { mergeCommit: pr.mergeCommit }),
                mergeConfirmed: confirmedMergeObservation(binding, pr),
            };
            if (existing === undefined)
                current.prs.push(phasePrRecord);
            else
                Object.assign(existing, phasePrRecord);
            finishOutbox(current, record.id, {
                state: 'done',
                remoteId: String(pr.number),
                url: pr.url,
                reason: undefined,
            });
            this.#clearPublicationAttention(current);
        });
        return true;
    }
    async #targetComments(binding, target, observation, adapter) {
        if (target.target === 'issue') {
            if (observation !== undefined && observation.issue.number === target.number) {
                return observation.comments;
            }
            return (await adapter.observeIssue(binding, target.number)).comments;
        }
        return (await adapter.observePullRequest(binding, target.number)).comments;
    }
    async #reconcileComment(binding, key, record, observation, actor, adapter) {
        const item = this.#item(key);
        if (item === undefined)
            return false;
        const target = outboxTarget(record) ?? { target: 'issue', number: item.issueNumber };
        if (record.id.startsWith('summary:')) {
            let title = '';
            let comments;
            if (observation !== undefined && observation.issue.number === item.issueNumber) {
                title = observation.issue.title;
                comments = observation.comments;
            }
            else {
                const observed = await adapter.observeIssue(binding, item.issueNumber);
                title = observed.issue.title;
                comments = observed.comments;
            }
            const body = summaryBody(item, title);
            const issueTarget = { target: 'issue', number: item.issueNumber };
            this.#checkOwner();
            const found = comments.find((comment) => comment.author === actor && comment.body.trimEnd().endsWith(record.marker));
            if (found !== undefined) {
                if (!commentMatchesDigest(record, issueTarget, found)) {
                    this.#parkOutbox(key, record.id, 'marked comment content did not match; session republish required');
                    return false;
                }
                this.#adoptComment(key, record.id, found);
                return true;
            }
            if (record.payloadDigest === undefined ||
                commentDigest(issueTarget, body) !== record.payloadDigest) {
                this.#parkOutbox(key, record.id, 'marked comment was not found; session republish required');
                return false;
            }
            const summaryRecord = {
                ...record,
                target: `issue:${String(item.issueNumber)}`,
                generation: item.generation,
                ...(item.phase === undefined ? {} : { phase: item.phase }),
            };
            try {
                await this.#attemptOutbox(key, summaryRecord, async (existing) => {
                    return await adapter.upsertComment(binding, {
                        target: 'issue',
                        number: item.issueNumber,
                        body,
                        marker: record.marker,
                        ...(existing?.remoteId === undefined ? {} : { existingId: existing.remoteId }),
                    });
                }, (_current, ref) => ({
                    remoteId: ref.id,
                    ...(ref.url === undefined ? {} : { url: ref.url }),
                }), { whenDone: (existing) => ({ value: commentRef(existing) }) });
                return true;
            }
            catch {
                return false;
            }
        }
        const comments = await this.#targetComments(binding, target, observation, adapter);
        const found = comments.find((comment) => comment.author === actor && comment.body.trimEnd().endsWith(record.marker));
        this.#checkOwner();
        if (found === undefined) {
            this.#parkOutbox(key, record.id, 'marked comment was not found; session republish required');
            return false;
        }
        if (!commentMatchesDigest(record, target, found)) {
            this.#parkOutbox(key, record.id, 'marked comment content did not match; session republish required');
            return false;
        }
        this.#adoptComment(key, record.id, found);
        return true;
    }
    async #reconcileQuestion(binding, key, record, observation, actor, adapter) {
        const item = this.#item(key);
        if (item === undefined)
            return false;
        const target = outboxTarget(record) ?? { target: 'issue', number: item.issueNumber };
        const comments = await this.#targetComments(binding, target, observation, adapter);
        const found = comments.find((comment) => comment.author === actor && comment.body.trimEnd().endsWith(record.marker));
        this.#checkOwner();
        if (found === undefined) {
            this.#parkOutbox(key, record.id, 'marked question comment was not found; session republish required');
            return false;
        }
        if (!commentMatchesDigest(record, target, found)) {
            this.#parkOutbox(key, record.id, 'marked question comment content did not match; session republish required');
            return false;
        }
        this.#commit(key, (current) => {
            const entry = current.outbox.find((candidate) => candidate.id === record.id);
            if (entry === undefined || entry.state === 'done')
                return;
            const publishedAt = this.#now();
            finishOutbox(current, record.id, { state: 'done', remoteId: found.id, reason: undefined });
            entry.publishedAt = publishedAt;
            this.#clearPublicationAttention(current);
            if (current.pendingQuestion === undefined && current.phase !== undefined) {
                current.pendingQuestion = {
                    id: record.id,
                    phase: record.phase ?? current.phase,
                    generation: record.generation ?? current.generation,
                    target: record.target ?? `issue:${String(current.issueNumber)}`,
                    commentId: found.id,
                    publishedAt,
                    consumedAnswers: [],
                };
                current.state = 'waiting-owner';
            }
        });
        return true;
    }
    // ---------- publication gateway ----------
    #activeItemForSession(sessionId, jobId) {
        const found = Object.entries(this.#store.read().items).filter(([, item]) => item.sessionId === sessionId);
        const selected = (jobId === undefined ? undefined : found.find(([, item]) => item.job?.id === jobId)) ??
            found[0];
        if (selected === undefined)
            throw new OrchestratorError('not-active-session', 'caller is not the active lead session');
        const [key, item] = selected;
        if (item.job === undefined) {
            throw new OrchestratorError('not-active-session', 'caller is not the active lead session');
        }
        if (item.job.generation !== item.generation) {
            throw new OrchestratorError('stale-generation', 'the job was superseded');
        }
        return [key, item];
    }
    #bindingOf(item) {
        const binding = this.#bindings.get(item.bindingId);
        if (binding === undefined)
            throw new OrchestratorError('binding-unavailable', 'work item binding is unavailable');
        return binding;
    }
    #publishGuard(key, sessionId, jobId, generation, phase) {
        return () => {
            this.#checkOwner();
            const current = this.#item(key);
            if (current === undefined ||
                current.sessionId !== sessionId ||
                current.job === undefined ||
                current.job.id !== jobId ||
                current.job.generation !== current.generation ||
                current.job.phase !== phase ||
                current.generation !== generation ||
                current.phase !== phase) {
                throw new OrchestratorError('stale-generation', 'the job was superseded');
            }
        };
    }
    #targetFor(item, input, field) {
        const targetType = input.targetType ?? 'issue';
        if (targetType !== 'issue' && targetType !== 'pr') {
            throw new OrchestratorError('invalid-request', `${field} target type is invalid`);
        }
        const target = targetType;
        if (target === 'issue') {
            if (input.number !== undefined && Number(input.number) !== item.issueNumber) {
                throw new OrchestratorError('invalid-request', `${field} issue target is invalid`);
            }
            return { target, number: item.issueNumber };
        }
        const number = Number(input.number);
        if (!Number.isInteger(number) ||
            number <= 0 ||
            !item.prs.some((entry) => entry.number === number)) {
            throw new OrchestratorError('invalid-request', `${field} pull request target is invalid`);
        }
        return { target, number };
    }
    async publish(sessionId, args) {
        if (typeof args !== 'object' || args === null || Array.isArray(args)) {
            throw new OrchestratorError('invalid-request', 'publication arguments must be an object');
        }
        const input = args;
        const op = input.op;
        const jobId = input.jobId;
        if (typeof jobId !== 'string' || jobId.trim() === '') {
            throw new OrchestratorError('invalid-request', 'job identity is required');
        }
        const [locatedKey] = this.#activeItemForSession(sessionId, jobId);
        return await this.#store.withItemLock(locatedKey, async () => {
            this.#checkOwner();
            const [key, item] = this.#activeItemForSession(sessionId, jobId);
            if (item.job?.id !== jobId) {
                throw new OrchestratorError('stale-generation', 'the job was superseded');
            }
            const binding = this.#bindingOf(item);
            const adapter = this.#adapter(binding);
            const job = item.job;
            if (job === undefined)
                throw new OrchestratorError('not-active-session', 'caller is not the active lead session');
            const guard = this.#publishGuard(key, sessionId, job.id, item.generation, item.phase);
            guard();
            if (op === 'summary') {
                const body = typeof input.body === 'string' ? input.body : '';
                if (body.trim() === '')
                    throw new OrchestratorError('invalid-request', 'summary body is required');
                await this.#ensureSummary(binding, key, undefined, body, guard);
                guard();
                const digest = commentDigest({ target: 'issue', number: item.issueNumber }, body);
                this.#commit(key, (current) => {
                    if (current.job?.id !== job.id || current.phase === undefined)
                        return;
                    current.publicationEvidence = {
                        jobId: job.id,
                        generation: current.generation,
                        phase: current.phase,
                        summaryDigest: digest,
                    };
                });
                return { ok: true, op };
            }
            if (op === 'answer') {
                const body = typeof input.body === 'string' ? input.body : '';
                const operationId = typeof input.operationId === 'string' ? input.operationId : '';
                if (body.trim() === '' || operationId.trim() === '') {
                    throw new OrchestratorError('invalid-request', 'answer body and operationId are required');
                }
                const target = this.#targetFor(item, input, 'answer');
                const marker = markerFor(`answer:${item.workItemId}:${operationId}`);
                await this.#writeComment(binding, key, {
                    id: `answer:${item.workItemId}:${operationId}`,
                    kind: 'comment',
                    target,
                    body,
                    marker,
                    generation: item.generation,
                    ...(item.phase === undefined ? {} : { phase: item.phase }),
                    guard,
                });
                guard();
                return { ok: true, op };
            }
            if (op === 'ask') {
                const question = typeof input.question === 'string' ? input.question.trim() : '';
                const operationId = typeof input.operationId === 'string' ? input.operationId : '';
                if (question === '' || operationId === '')
                    throw new OrchestratorError('invalid-request', 'question and operationId are required');
                if (item.phase === undefined)
                    throw new OrchestratorError('invalid-phase', 'no active phase');
                const questionId = `question:${item.workItemId}:${operationId}`;
                if (item.pendingQuestion !== undefined) {
                    if (item.pendingQuestion.id === questionId)
                        return { ok: true, op, questionId };
                    throw new OrchestratorError('question-pending', 'an owner question is already open');
                }
                const marker = markerFor(questionId);
                await this.#writeComment(binding, key, {
                    id: questionId,
                    kind: 'question',
                    target: { target: 'issue', number: item.issueNumber },
                    body: question,
                    marker,
                    generation: item.generation,
                    phase: item.phase,
                    guard,
                    onDone: (current, ref) => {
                        if (current.pendingQuestion !== undefined || current.phase === undefined)
                            return;
                        const publishedAt = this.#now();
                        const questionRecord = current.outbox.find((entry) => entry.id === questionId);
                        if (questionRecord !== undefined)
                            questionRecord.publishedAt = publishedAt;
                        current.pendingQuestion = {
                            id: questionId,
                            phase: current.phase,
                            generation: current.generation,
                            target: `issue:${String(current.issueNumber)}`,
                            ...(ref.id === '' ? {} : { commentId: ref.id }),
                            publishedAt,
                            consumedAnswers: [],
                        };
                        current.state = 'waiting-owner';
                    },
                });
                guard();
                return { ok: true, op, questionId };
            }
            if (op === 'artifact') {
                const name = typeof input.name === 'string' ? input.name.trim() : '';
                const mediaType = typeof input.mediaType === 'string' ? input.mediaType.trim() : '';
                const contentBase64 = typeof input.contentBase64 === 'string' ? input.contentBase64 : '';
                if (name === '' || name.includes('/') || name.includes('\\') || name.includes('..')) {
                    throw new OrchestratorError('invalid-request', 'artifact name is invalid');
                }
                if (mediaType === '')
                    throw new OrchestratorError('invalid-request', 'artifact mediaType is required');
                if (contentBase64 === '' ||
                    contentBase64.length % 4 !== 0 ||
                    !/^[A-Za-z0-9+/]*={0,2}$/u.test(contentBase64)) {
                    throw new OrchestratorError('invalid-request', 'artifact contentBase64 is invalid');
                }
                const bytes = Buffer.from(contentBase64, 'base64');
                if (bytes.length === 0)
                    throw new OrchestratorError('invalid-request', 'artifact content is empty');
                const target = this.#targetFor(item, input, 'artifact');
                const digest = digestBytes(name, mediaType, bytes);
                const recordId = `artifact:${item.workItemId}:${target.target}:${String(target.number)}:${digest.slice(0, 24)}`;
                const marker = markerFor(recordId);
                const publishArtifact = adapter.publishArtifact;
                const ref = await this.#attemptOutbox(key, {
                    id: recordId,
                    kind: 'artifact',
                    state: 'pending',
                    marker,
                    target: `${target.target}:${String(target.number)}`,
                    name,
                    mediaType,
                    generation: item.generation,
                    ...(item.phase === undefined ? {} : { phase: item.phase }),
                    payloadDigest: digest,
                }, async () => {
                    if (!adapter.capabilities.artifacts || publishArtifact === undefined) {
                        throw new ProviderError('unsupported', 'artifact publication is unavailable', true);
                    }
                    return await publishArtifact.call(adapter, binding, target, name, mediaType, bytes, marker);
                }, (_current, remote) => ({
                    remoteId: remote.id,
                    ...(remote.url === undefined ? {} : { url: remote.url }),
                }), {
                    guard,
                    whenDone: (existing) => existing.payloadDigest === digest ? { value: commentRef(existing) } : undefined,
                });
                guard();
                return {
                    ok: true,
                    op,
                    id: ref.id,
                    ...(ref.url === undefined ? {} : { url: ref.url }),
                };
            }
            if (op === 'ensurePr') {
                const phase = item.phase;
                if (phase === undefined || phase === 'explore')
                    throw new OrchestratorError('invalid-phase', 'pull request is not applicable');
                const title = typeof input.title === 'string' ? input.title : '';
                const body = typeof input.body === 'string' ? input.body : '';
                if (title.trim() === '' || body.trim() === '')
                    throw new OrchestratorError('invalid-request', 'PR title and body are required');
                const iteration = phase === 'propose' ? Math.max(1, item.planIteration) : 1;
                const marker = markerFor(`pr:${item.workItemId}:${phase}:${String(iteration)}`);
                const recordId = `pr:${phase}:${String(iteration)}`;
                const headBranch = `openspec/${String(item.issueNumber)}/${phase}-${String(iteration)}`;
                const digest = pullDigest(headBranch, binding.targetBranch, title, body);
                const pr = await this.#attemptOutbox(key, {
                    id: recordId,
                    kind: 'pr',
                    state: 'pending',
                    marker,
                    target: `pr:${phase}:${String(iteration)}`,
                    phase,
                    generation: item.generation,
                    payloadDigest: digest,
                }, async (existing) => {
                    const remoteNumber = existing?.remoteId === undefined ? undefined : Number(existing.remoteId);
                    return await adapter.ensurePullRequest(binding, {
                        headBranch,
                        baseBranch: binding.targetBranch,
                        title,
                        body,
                        marker,
                        ...(remoteNumber !== undefined && Number.isInteger(remoteNumber) && remoteNumber > 0
                            ? { number: remoteNumber }
                            : {}),
                    });
                }, (current, result) => {
                    const existing = current.prs.find((entry) => entry.number === result.number);
                    const phasePrRecord = {
                        phase,
                        iteration,
                        number: result.number,
                        url: result.url,
                        headBranch: result.headBranch || headBranch,
                        targetBranch: result.baseBranch || binding.targetBranch,
                        state: result.state,
                        ...(result.mergeCommit === undefined ? {} : { mergeCommit: result.mergeCommit }),
                        mergeConfirmed: confirmedMergeObservation(binding, result),
                    };
                    if (existing === undefined)
                        current.prs.push(phasePrRecord);
                    else
                        Object.assign(existing, phasePrRecord);
                    return { remoteId: String(result.number), url: result.url };
                }, {
                    guard,
                    whenDone: (existing) => {
                        if (existing.payloadDigest !== digest)
                            return undefined;
                        const stored = prValue(this.#item(key), phase, iteration);
                        return stored === undefined ? undefined : { value: stored };
                    },
                });
                guard();
                return { ok: true, op, number: pr.number, url: pr.url, state: pr.state };
            }
            if (op === 'reportPublished') {
                const phase = item.phase;
                if (phase === undefined || item.state === 'attention')
                    throw new OrchestratorError('invalid-phase', 'no active phase');
                if (item.pendingQuestion !== undefined) {
                    throw new OrchestratorError('question-pending', 'an owner question is still unanswered');
                }
                let prNumber;
                if (phase === 'explore') {
                    const evidence = item.publicationEvidence;
                    const summary = item.outbox.find((entry) => entry.id === `summary:${item.workItemId}`);
                    if (evidence === undefined ||
                        evidence.jobId !== job.id ||
                        evidence.generation !== item.generation ||
                        evidence.phase !== phase ||
                        evidence.summaryDigest === undefined ||
                        summary?.state !== 'done' ||
                        summary.payloadDigest !== evidence.summaryDigest) {
                        throw new OrchestratorError('summary-required', 'Explore publication requires a verified summary for the current job');
                    }
                }
                else {
                    const iteration = phase === 'propose' ? Math.max(1, item.planIteration) : 1;
                    const tracked = phasePr(item, phase, iteration);
                    if (tracked === undefined ||
                        tracked.state !== 'open' ||
                        tracked.targetBranch !== binding.targetBranch ||
                        tracked.number <= 0) {
                        throw new OrchestratorError('pr-required', 'the phase pull request is not open for the configured target');
                    }
                    guard();
                    const observed = await adapter.observePullRequest(binding, tracked.number);
                    guard();
                    const fresh = observed.pullRequest;
                    const headBranch = `openspec/${String(item.issueNumber)}/${phase}-${String(iteration)}`;
                    if (fresh.number !== tracked.number ||
                        fresh.state !== 'open' ||
                        fresh.baseBranch !== binding.targetBranch ||
                        fresh.baseBranch === '' ||
                        fresh.headBranch !== headBranch) {
                        throw new OrchestratorError('pr-required', 'the phase pull request is not open for the configured target');
                    }
                    prNumber = tracked.number;
                }
                await this.#label(binding, key, { target: 'issue', number: item.issueNumber }, INTENT_LABELS[phase], false, guard);
                await this.#label(binding, key, { target: 'issue', number: item.issueNumber }, statusLabel(phase), true, guard);
                if (prNumber !== undefined) {
                    await this.#label(binding, key, { target: 'pr', number: prNumber }, statusLabel(phase), true, guard);
                }
                await this.#label(binding, key, { target: 'issue', number: item.issueNumber }, ATTENTION_LABEL, false, guard);
                guard();
                this.#commit(key, (current) => {
                    current.state = 'review';
                    current.reviewed = true;
                    current.intent = undefined;
                    current.attentionReason = undefined;
                    if (current.pending !== undefined &&
                        current.pending.reason !== 'comments' &&
                        current.pending.reason !== 'question-answer') {
                        current.pending = undefined;
                    }
                    if (phase !== 'explore' && prNumber !== undefined) {
                        const record = current.prs.find((entry) => entry.number === prNumber);
                        if (record !== undefined)
                            record.state = 'open';
                        current.publicationEvidence = {
                            jobId: job.id,
                            generation: current.generation,
                            phase,
                            prNumber,
                        };
                    }
                });
                return { ok: true, op, state: 'review' };
            }
            if (op === 'park') {
                const reason = typeof input.reason === 'string' && input.reason.trim() !== ''
                    ? input.reason.trim()
                    : 'owner attention required';
                guard();
                this.#commit(key, (current) => {
                    current.state = 'attention';
                    current.attentionReason = reason.slice(0, 300);
                });
                await this.#attention(binding, key, guard);
                return { ok: true, op, state: 'attention' };
            }
            throw new OrchestratorError('operation-not-allowed', 'publication operation is not allowed');
        });
    }
    async rebind(itemKeyValue, sessionId) {
        this.#checkOwner();
        let dispatchBinding;
        await this.#store.withItemLock(itemKeyValue, async () => {
            this.#checkOwner();
            const item = this.#item(itemKeyValue);
            if (item === undefined)
                throw new OrchestratorError('item-missing', 'work item is not known');
            const exists = await this.#sessions.exists(sessionId, item.assignedNodeId ?? 'local');
            this.#checkOwner();
            if (!exists)
                throw new OrchestratorError('session-not-found', 'the named session does not exist');
            const priorJob = item.job;
            const priorPending = item.pending;
            let pending = priorPending;
            if (priorJob !== undefined && priorJob.state !== 'completed' && item.phase !== undefined) {
                const keyValue = priorPending === undefined
                    ? `rebind:${priorJob.id}`
                    : `${priorPending.key},rebind:${priorJob.id}`;
                pending = {
                    key: keyValue,
                    phase: item.phase,
                    generation: item.generation,
                    reason: priorPending?.reason ?? 'reconcile',
                };
            }
            this.#commit(itemKeyValue, (current) => {
                current.sessionHistory = [...(current.sessionHistory ?? []), current.sessionId];
                current.sessionId = sessionId;
                current.sessionConfirmed = true;
                current.job = undefined;
                current.attentionReason = undefined;
                if (current.pendingQuestion !== undefined) {
                    current.pending = pending;
                    current.state = 'waiting-owner';
                    return;
                }
                current.pending = pending;
                current.state = current.phase === undefined ? 'idle' : 'working';
            });
            const binding = this.#bindings.get(item.bindingId);
            const updated = this.#item(itemKeyValue);
            if (binding !== undefined &&
                updated !== undefined &&
                updated.state === 'working' &&
                updated.pending !== undefined &&
                updated.pendingQuestion === undefined) {
                dispatchBinding = binding;
            }
        });
        if (dispatchBinding !== undefined)
            await this.#dispatchWaiting(dispatchBinding, itemKeyValue);
    }
    async retry(itemKeyValue) {
        this.#checkOwner();
        let dispatchBinding;
        await this.#store.withItemLock(itemKeyValue, async () => {
            this.#checkOwner();
            let item = this.#item(itemKeyValue);
            if (item === undefined)
                throw new OrchestratorError('item-missing', 'work item is not known');
            if (item.sessionConfirmed !== true)
                throw new OrchestratorError('session-not-confirmed', 'retry cannot create a session');
            const binding = this.#bindingOf(item);
            const unresolved = await this.#reconcileOutbox(binding, itemKeyValue, undefined, {
                automatic: false,
            });
            item = this.#item(itemKeyValue);
            if (unresolved > 0) {
                this.#checkOwner();
                this.#commit(itemKeyValue, (current) => {
                    const prior = /\(state: ([a-z-]+)\)$/u.exec(current.attentionReason ?? '')?.[1];
                    const priorState = prior === undefined || prior === 'attention'
                        ? current.phase === undefined
                            ? 'idle'
                            : 'working'
                        : prior;
                    current.attentionReason = `publication outcome is unresolved; retry reconciles (state: ${priorState})`;
                    current.state = 'attention';
                });
                await this.#attention(binding, itemKeyValue);
                return;
            }
            this.#checkOwner();
            this.#commit(itemKeyValue, (current) => {
                this.#clearPublicationAttention(current);
            });
            this.#recoverPendingQuestion(itemKeyValue);
            item = this.#item(itemKeyValue);
            if (item.pendingQuestion !== undefined)
                return;
            if (item.state === 'review' &&
                item.phase !== undefined &&
                isCurrentPhaseMergeConfirmed(item, binding.targetBranch)) {
                const iteration = item.phase === 'propose' ? Math.max(1, item.planIteration) : 1;
                const currentPr = phasePr(item, item.phase, iteration);
                if (currentPr !== undefined) {
                    await this.#completeMergedPhase(binding, itemKeyValue, item.phase, currentPr.number);
                    return;
                }
            }
            const job = item.job;
            if (job !== undefined) {
                if (job.state === 'completed' || job.state === 'cancelled') {
                    this.#commit(itemKeyValue, (current) => {
                        if (current.job?.id !== job.id)
                            return;
                        if (current.job.state === 'completed')
                            current.lastCompletedJob = current.job.id;
                        current.job = undefined;
                    });
                }
                else if (job.state === 'unknown' || job.state === 'dispatching') {
                    let events;
                    try {
                        events = await this.#sessions.events(item.sessionId, job.cursor ?? 0, item.assignedNodeId ?? 'local');
                    }
                    catch {
                        this.#checkOwner();
                        this.#commit(itemKeyValue, (current) => {
                            if (current.job?.id !== job.id)
                                return;
                            if (current.job.state === 'dispatching')
                                current.job.state = 'unknown';
                            this.#noteHistoryAttention(current);
                        });
                        await this.#attention(binding, itemKeyValue);
                        return;
                    }
                    this.#checkOwner();
                    const completion = promptCompletion(events, job.requestId, job.cursor ?? 0);
                    if (completion.completed) {
                        this.#commit(itemKeyValue, (current) => {
                            if (current.job?.id !== job.id)
                                return;
                            current.job = undefined;
                            current.lastCompletedJob = job.id;
                            if (current.state === 'attention' &&
                                current.attentionReason?.startsWith('prompt delivery outcome') === true) {
                                current.state = 'working';
                                current.attentionReason = undefined;
                            }
                            this.#clearHistoryAttention(current);
                        });
                    }
                    else if (completion.found) {
                        this.#commit(itemKeyValue, (current) => {
                            if (current.job?.id !== job.id)
                                return;
                            current.job.state = 'queued';
                            current.job.cursor = current.job.cursor ?? 0;
                            if (current.state === 'attention' &&
                                current.attentionReason?.startsWith('prompt delivery outcome') === true) {
                                current.state = 'working';
                                current.attentionReason = undefined;
                            }
                            this.#clearHistoryAttention(current);
                        });
                    }
                    else if (job.prompt !== undefined) {
                        this.#commit(itemKeyValue, (current) => {
                            if (current.job?.id !== job.id)
                                return;
                            current.job.state = 'dispatching';
                            this.#clearHistoryAttention(current);
                            current.state = 'working';
                            current.attentionReason = undefined;
                        });
                        await this.#deliver(binding, itemKeyValue, job.id);
                        return;
                    }
                    else {
                        return;
                    }
                }
                else {
                    // A queued job is already accepted by the lead session; keep observing it.
                    if (item.state === 'attention' &&
                        item.attentionReason?.startsWith('prompt delivery outcome') === true) {
                        this.#commit(itemKeyValue, (current) => {
                            current.state = 'working';
                            current.attentionReason = undefined;
                        });
                    }
                    return;
                }
            }
            item = this.#item(itemKeyValue);
            if (item.job !== undefined)
                return;
            this.#commit(itemKeyValue, (current) => {
                if (current.phase === undefined) {
                    current.state = 'idle';
                    current.attentionReason = undefined;
                    return;
                }
                current.state = 'working';
                current.attentionReason = undefined;
                if (current.pendingQuestion !== undefined)
                    return;
                if (current.pending === undefined ||
                    current.pending.phase !== current.phase ||
                    current.pending.generation !== current.generation) {
                    const retryKey = job === undefined ? `retry:${this.#now()}` : `retry:${job.id}:${this.#now()}`;
                    current.pending = {
                        key: retryKey,
                        phase: current.phase,
                        generation: current.generation,
                        reason: 'reconcile',
                    };
                }
            });
            const updated = this.#item(itemKeyValue);
            if (updated !== undefined &&
                updated.state === 'working' &&
                updated.pending !== undefined &&
                updated.pendingQuestion === undefined) {
                dispatchBinding = binding;
            }
        });
        if (dispatchBinding !== undefined)
            await this.#dispatchWaiting(dispatchBinding, itemKeyValue);
    }
    status() {
        return projectStatus(this.#store.read());
    }
}
