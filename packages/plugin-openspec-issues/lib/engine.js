import { createHash, randomUUID } from 'node:crypto';
import { beginOutbox, finishOutbox } from './outbox.js';
import { phasePrompt, summaryBody } from './phases.js';
import { markerFor, ProviderError, } from './provider-contract.js';
import { promptCompletion } from './sessions.js';
import { decideIntent, intentPhases, OWNED_LABELS, phasePr, prerequisitesMet } from './workflow.js';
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
export class OpenspecIssuesEngine {
    #store;
    #adapters;
    #sessions;
    #coordinatorId;
    #now;
    #actorCache = new Map();
    #bindings;
    constructor(options) {
        this.#store = options.store;
        this.#adapters = options.adapters;
        this.#bindings = new Map(options.bindings.map((binding) => [binding.id, binding]));
        this.#sessions = options.sessions;
        this.#coordinatorId = options.coordinatorId ?? 'openspec-issues';
        this.#now = options.now ?? (() => new Date().toISOString());
    }
    #adapter(binding) {
        const adapter = this.#adapters.get(binding.provider);
        if (adapter === undefined) {
            throw new OrchestratorError('provider-unavailable', `no adapter for ${binding.provider}`);
        }
        return adapter;
    }
    async #actor(binding, adapter) {
        let cached = this.#actorCache.get(binding.provider);
        if (cached === undefined) {
            cached = adapter.getActor();
            this.#actorCache.set(binding.provider, cached);
        }
        try {
            const actor = await cached;
            if (!adapter.kind)
                throw new Error('invalid');
            return actor;
        }
        catch {
            this.#actorCache.delete(binding.provider);
            throw new OrchestratorError('bot-actor-unavailable', 'provider bot actor could not be verified');
        }
    }
    #actionableLabels(binding, observation, actor) {
        const intent = new Set(Object.values(INTENT_LABELS));
        const labels = observation.issue.labels;
        if (observation.labelEvents === undefined) {
            return binding.maintainers.includes(observation.issue.author) &&
                observation.issue.author !== actor
                ? labels.filter((label) => intent.has(label))
                : [];
        }
        const latest = new Map();
        for (const event of observation.labelEvents) {
            if (!intent.has(event.label) || event.actor === actor)
                continue;
            latest.set(event.label, { action: event.action, actor: event.actor });
        }
        return labels.filter((label) => {
            const event = latest.get(label);
            return (event !== undefined && event.action === 'added' && binding.maintainers.includes(event.actor));
        });
    }
    #item(key) {
        return this.#store.read().items[key];
    }
    #commit(key, mutate) {
        return this.#store.update((state) => {
            const item = state.items[key];
            if (item === undefined)
                throw new OrchestratorError('item-missing', 'work item is missing');
            mutate(item);
            return structuredClone(item);
        });
    }
    async #op(key, record, run, adopt = () => ({})) {
        this.#commit(key, (item) => {
            beginOutbox(item, record);
        });
        try {
            const result = await run();
            const remote = adopt(this.#item(key));
            this.#commit(key, (item) => {
                finishOutbox(item, record.id, {
                    state: 'done',
                    ...(remote.remoteId === undefined ? {} : { remoteId: remote.remoteId }),
                    ...(remote.url === undefined ? {} : { url: remote.url }),
                });
                item.attentionReason = item.attentionReason === undefined ? undefined : item.attentionReason;
            });
            return result;
        }
        catch (error) {
            const unknown = error instanceof ProviderError && !error.definite;
            this.#commit(key, (item) => {
                finishOutbox(item, record.id, {
                    state: unknown ? 'unknown' : 'parked',
                    reason: unknown ? 'unknown provider outcome' : 'provider refused the operation',
                });
            });
            throw error;
        }
    }
    async #ensureSummary(binding, key, observation) {
        const item = this.#item(key);
        if (item === undefined)
            return;
        const adapter = this.#adapter(binding);
        const marker = markerFor(`item:${item.workItemId}`);
        const record = {
            id: `summary:${item.workItemId}:${String(item.generation)}`,
            kind: 'comment',
            state: 'pending',
            marker,
        };
        await this.#op(key, record, async () => {
            await adapter.upsertComment(binding, {
                target: 'issue',
                number: item.issueNumber,
                body: summaryBody(item, observation?.issue.title ?? ''),
                marker,
            });
        });
    }
    async #ensureSession(binding, key) {
        const item = this.#item(key);
        if (item.sessionConfirmed === true) {
            if (!(await this.#sessions.exists(item.sessionId))) {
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
        try {
            await this.#sessions.ensure({
                workspaceId: item.workspaceId,
                sessionId: item.sessionId,
                agentPreset: item.agentPreset,
            });
        }
        catch (error) {
            if (error instanceof ProviderError && !error.definite)
                throw error;
            throw new OrchestratorError('session-unavailable', 'lead session could not be created or adopted');
        }
        return this.#commit(key, (current) => {
            current.sessionConfirmed = true;
        });
    }
    async #attention(binding, key) {
        const item = this.#item(key);
        if (item === undefined)
            return;
        await this.#label(binding, key, { target: 'issue', number: item.issueNumber }, ATTENTION_LABEL, true);
    }
    #labelId(item, target, label, present) {
        return `label:${target.target}:${String(target.number)}:${label}:${present ? 'add' : 'remove'}:${String(item.generation)}`;
    }
    async #label(binding, key, target, label, present) {
        const adapter = this.#adapter(binding);
        const item = this.#item(key);
        if (item === undefined)
            return;
        const id = this.#labelId(item, target, label, present);
        const existing = item.outbox.find((entry) => entry.id === id);
        if (existing?.state === 'done')
            return;
        const record = {
            id,
            kind: 'label',
            state: 'pending',
            marker: markerFor(id),
            target: `${target.target}:${String(target.number)}`,
        };
        await this.#op(key, record, async () => {
            await adapter.setLabel(binding, target, label, present);
        });
    }
    async #syncStartLabels(binding, key) {
        const item = this.#item(key);
        if (item?.phase === undefined)
            return;
        for (const label of OWNED_LABELS) {
            if (label === INTENT_LABELS[item.phase])
                continue;
            if (label === ATTENTION_LABEL)
                continue;
            await this.#label(binding, key, { target: 'issue', number: item.issueNumber }, label, false);
        }
    }
    async #completePhase(binding, key, pr, phase) {
        const item = this.#item(key);
        if (phase !== 'explore') {
            await this.#label(binding, key, { target: 'issue', number: item.issueNumber }, statusLabel(phase), false);
            if (pr.number > 0) {
                await this.#label(binding, key, { target: 'pr', number: pr.number }, statusLabel(phase), false);
            }
        }
        await this.#label(binding, key, { target: 'issue', number: item.issueNumber }, DONE_LABEL[phase], true);
    }
    async #dispatch(binding, key) {
        const initial = this.#item(key);
        if (initial === undefined ||
            initial.state === 'attention' ||
            initial.phase === undefined ||
            initial.pending === undefined ||
            initial.job !== undefined ||
            initial.pendingQuestion !== undefined) {
            return;
        }
        const session = await this.#ensureSession(binding, key);
        if (session.state === 'attention' || session.sessionConfirmed !== true)
            return;
        const current = this.#item(key);
        if (current.pending === undefined || current.phase === undefined || current.job !== undefined)
            return;
        const pending = current.pending;
        const adapter = this.#adapter(binding);
        if (pending.phase !== current.phase || pending.generation !== current.generation) {
            this.#commit(key, (item) => {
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
                state: 'pending',
                prompt,
                createdAt,
            };
        });
        this.#commit(key, (item) => {
            if (item.job !== undefined)
                item.job.state = 'dispatching';
        });
        const result = await this.#sessions.prompt(current.sessionId, requestId, prompt);
        if (result.outcome === 'accepted') {
            this.#commit(key, (item) => {
                if (item.job !== undefined) {
                    item.job.state = 'queued';
                    item.job.cursor = result.cursor ?? 0;
                    item.job.prompt = undefined;
                }
                item.pending = undefined;
            });
            return;
        }
        if (result.outcome === 'unknown') {
            this.#commit(key, (item) => {
                if (item.job !== undefined)
                    item.job.state = 'unknown';
                item.state = 'attention';
                item.attentionReason = 'prompt delivery outcome is unknown; reconcile before retry';
            });
            await this.#attention(binding, key);
            return;
        }
        this.#commit(key, (item) => {
            if (item.job !== undefined)
                item.job.state = 'cancelled';
            item.state = 'attention';
            item.attentionReason = 'lead session refused the job prompt';
        });
        await this.#attention(binding, key);
        void adapter;
    }
    async processIssue(binding, observation) {
        const key = itemKey(binding, observation.issue.number);
        await this.#store.withItemLock(key, async () => {
            const adapter = this.#adapter(binding);
            let actor;
            try {
                actor = await this.#actor(binding, adapter);
            }
            catch {
                return;
            }
            const actionable = this.#actionableLabels(binding, observation, actor);
            const intents = intentPhases(actionable);
            let item = this.#item(key);
            if (item === undefined) {
                if (intents.length === 0)
                    return;
                const workItemId = randomUUID();
                const sessionId = sessionIdFor(this.#coordinatorId, workItemId);
                item = {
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
                this.#store.update((state) => {
                    state.items[key] = item;
                });
                await this.#ensureSummary(binding, key, observation);
            }
            item = this.#item(key);
            const decision = decideIntent(actionable, item);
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
                return;
            }
            if (item.state === 'idle') {
                // The initial summary succeeded but a prior attempt stopped before accepting work.
                return;
            }
            const current = this.#item(key);
            const maintainerCache = new Map();
            const isMaintainer = async (name) => {
                if (name === actor)
                    return false;
                if (!binding.maintainers.includes(name))
                    return false;
                const cached = maintainerCache.get(name);
                if (cached !== undefined)
                    return cached;
                const allowed = await adapter.isMaintainer(binding, name);
                maintainerCache.set(name, allowed);
                return allowed;
            };
            const fresh = (comment) => current.processedRevisions[comment.id] !== comment.revision;
            if (current.pendingQuestion !== undefined) {
                const answers = [];
                for (const comment of observation.comments) {
                    if (!fresh(comment) || !(await isMaintainer(comment.author)))
                        continue;
                    answers.push(comment);
                }
                if (answers.length > 0) {
                    const answerKey = answers.map((comment) => `${comment.id}:${comment.revision}`).join(',');
                    const reviewed = observation.issue.labels.includes(current.phase === undefined ? '__none__' : REVIEW_LABEL[current.phase]);
                    this.#commit(key, (entry) => {
                        for (const comment of answers) {
                            entry.processedRevisions[comment.id] = comment.revision;
                            entry.consumedAnswers.push(comment.revision);
                        }
                        entry.pendingQuestion = undefined;
                        entry.state = reviewed ? 'review' : 'working';
                        entry.pending = {
                            key: `answer:${answerKey}`,
                            phase: entry.phase,
                            generation: entry.generation,
                            reason: 'question-answer',
                        };
                    });
                    await this.#dispatch(binding, key);
                    return;
                }
            }
            if (current.state === 'review' && current.pendingQuestion === undefined) {
                const feedback = [];
                for (const comment of observation.comments) {
                    if (!fresh(comment) || !(await isMaintainer(comment.author)))
                        continue;
                    feedback.push(comment);
                }
                if (feedback.length > 0) {
                    const batch = feedback.map((comment) => `${comment.id}:${comment.revision}`).join(',');
                    this.#commit(key, (entry) => {
                        for (const comment of feedback)
                            entry.processedRevisions[comment.id] = comment.revision;
                        entry.pending = {
                            key: `comments:${batch}`,
                            phase: entry.phase,
                            generation: entry.generation,
                            reason: 'comments',
                        };
                    });
                    await this.#dispatch(binding, key);
                }
            }
        });
    }
    async processPull(binding, observation) {
        const state = this.#store.read();
        const found = Object.entries(state.items).find(([, item]) => item.bindingId === binding.id &&
            item.prs.some((entry) => entry.number === observation.pullRequest.number));
        if (found === undefined)
            return;
        const [key] = found;
        await this.#store.withItemLock(key, async () => {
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
            this.#commit(key, (current) => {
                const record = current.prs.find((entry) => entry.number === pr.number);
                if (record === undefined)
                    return;
                record.state = pr.state;
                if (pr.mergeCommit !== undefined)
                    record.mergeCommit = pr.mergeCommit;
            });
            if (pr.state === 'merged' && tracked.phase === item.phase && item.state === 'review') {
                if (pr.mergeCommit !== undefined &&
                    (pr.baseBranch === '' || pr.baseBranch === binding.targetBranch)) {
                    const phase = item.phase;
                    await this.#completePhase(binding, key, pr, phase);
                    const pendingNext = item.intent;
                    let startNext;
                    this.#commit(key, (current) => {
                        current.state = 'done';
                        current.generation += 1;
                        current.pending = undefined;
                        current.job = undefined;
                        if (pendingNext !== undefined &&
                            pendingNext !== phase &&
                            prerequisitesMet(pendingNext, current, binding.targetBranch)) {
                            startNext = pendingNext;
                            current.phase = pendingNext;
                            current.intent = pendingNext;
                            current.state = 'working';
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
                    return;
                }
            }
            if (pr.state === 'closed' && tracked.phase === item.phase && item.state !== 'done') {
                this.#commit(key, (current) => {
                    current.state = 'attention';
                    current.attentionReason = 'phase pull request was closed without merge';
                    current.generation += 1;
                });
                await this.#attention(binding, key);
                return;
            }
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
                    const batch = feedback.map((comment) => `${comment.id}:${comment.revision}`).join(',');
                    this.#commit(key, (current) => {
                        for (const comment of feedback)
                            current.processedRevisions[comment.id] = comment.revision;
                        current.pending = {
                            key: `pr-comments:${batch}`,
                            phase: current.phase,
                            generation: current.generation,
                            reason: 'comments',
                        };
                    });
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
        let completed = false;
        await this.#store.withItemLock(key, async () => {
            const item = this.#item(key);
            const job = item.job;
            if (job === undefined)
                return;
            const eventPage = events === undefined ? await this.#sessions.events(sessionId, job.cursor ?? 0) : events;
            const completion = promptCompletion(eventPage, job.requestId, job.cursor ?? 0);
            if (!completion.completed) {
                if (completion.found && job.state === 'dispatching') {
                    this.#commit(key, (current) => {
                        if (current.job !== undefined)
                            current.job.state = 'queued';
                    });
                }
                return;
            }
            completed = true;
            this.#commit(key, (current) => {
                current.lastCompletedJob = job.id;
                current.job = undefined;
                if (current.state === 'attention' &&
                    current.attentionReason?.startsWith('prompt delivery') === true) {
                    current.state = 'working';
                    current.attentionReason = undefined;
                }
            });
        });
        if (!completed)
            return;
        const completedItem = this.#item(key);
        if (completedItem !== undefined) {
            const binding = this.#bindings.get(completedItem.bindingId);
            if (binding !== undefined)
                await this.#dispatch(binding, key);
        }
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
            if (item.bindingId === binding.id && item.state === 'working' && item.pending !== undefined) {
                await this.#dispatch(binding, key);
            }
        }
    }
    // ---------- publication gateway ----------
    #activeItemForSession(sessionId) {
        const found = Object.entries(this.#store.read().items).find(([, item]) => item.sessionId === sessionId && item.job !== undefined);
        if (found === undefined)
            throw new OrchestratorError('not-active-session', 'caller is not the active lead session');
        const [key, item] = found;
        if (item.job?.generation !== item.generation) {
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
    async publish(sessionId, args) {
        if (typeof args !== 'object' || args === null || Array.isArray(args)) {
            throw new OrchestratorError('invalid-request', 'publication arguments must be an object');
        }
        const input = args;
        const op = input.op;
        const [key, item] = this.#activeItemForSession(sessionId);
        const binding = this.#bindingOf(item);
        const adapter = this.#adapter(binding);
        if (op === 'summary') {
            const body = typeof input.body === 'string' ? input.body : '';
            if (body.trim() === '')
                throw new OrchestratorError('invalid-request', 'summary body is required');
            const marker = markerFor(`item:${item.workItemId}`);
            await adapter.upsertComment(binding, {
                target: 'issue',
                number: item.issueNumber,
                body,
                marker,
            });
            return { ok: true, op };
        }
        if (op === 'answer') {
            const body = typeof input.body === 'string' ? input.body : '';
            const operationId = typeof input.operationId === 'string' ? input.operationId : '';
            if (body.trim() === '' || operationId.trim() === '') {
                throw new OrchestratorError('invalid-request', 'answer body and operationId are required');
            }
            const targetType = input.targetType === 'pr' ? 'pr' : 'issue';
            const number = targetType === 'pr' ? Number(input.number) : item.issueNumber;
            if (!Number.isInteger(number) || number <= 0)
                throw new OrchestratorError('invalid-request', 'target number is invalid');
            const marker = markerFor(`answer:${item.workItemId}:${operationId}`);
            await adapter.upsertComment(binding, { target: targetType, number, body, marker });
            return { ok: true, op };
        }
        if (op === 'ask') {
            const question = typeof input.question === 'string' ? input.question.trim() : '';
            const operationId = typeof input.operationId === 'string' ? input.operationId : '';
            if (question === '' || operationId === '')
                throw new OrchestratorError('invalid-request', 'question and operationId are required');
            if (item.pendingQuestion !== undefined)
                throw new OrchestratorError('question-pending', 'an owner question is already open');
            const questionId = `question:${item.workItemId}:${operationId}`;
            const marker = markerFor(questionId);
            const ref = await adapter.upsertComment(binding, {
                target: 'issue',
                number: item.issueNumber,
                body: question,
                marker,
            });
            this.#commit(key, (current) => {
                current.pendingQuestion = {
                    id: questionId,
                    phase: current.phase,
                    generation: current.generation,
                    target: `issue:${String(current.issueNumber)}`,
                    commentId: ref.id,
                    publishedAt: this.#now(),
                    consumedAnswers: [],
                };
                current.state = 'waiting-owner';
            });
            return { ok: true, op, questionId };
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
            const pr = await this.#op(key, {
                id: recordId,
                kind: 'pr',
                state: 'pending',
                marker,
                phase,
                generation: item.generation,
            }, async () => {
                return await adapter.ensurePullRequest(binding, {
                    headBranch,
                    baseBranch: binding.targetBranch,
                    title,
                    body,
                    marker,
                });
            }, () => ({}));
            this.#commit(key, (current) => {
                const existing = current.prs.find((entry) => entry.number === pr.number);
                const phasePrRecord = {
                    phase,
                    iteration,
                    number: pr.number,
                    url: pr.url,
                    headBranch: pr.headBranch || headBranch,
                    targetBranch: pr.baseBranch || binding.targetBranch,
                    state: pr.state,
                    ...(pr.mergeCommit === undefined ? {} : { mergeCommit: pr.mergeCommit }),
                };
                if (existing === undefined)
                    current.prs.push(phasePrRecord);
                else
                    Object.assign(existing, phasePrRecord);
            });
            return { ok: true, op, number: pr.number, url: pr.url, state: pr.state };
        }
        if (op === 'reportPublished') {
            const phase = item.phase;
            if (phase === undefined || item.state === 'attention')
                throw new OrchestratorError('invalid-phase', 'no active phase');
            if (item.generation !== item.job?.generation)
                throw new OrchestratorError('stale-generation', 'job is stale');
            let prNumber;
            if (phase !== 'explore') {
                const pr = phasePr(item, phase, phase === 'propose' ? item.planIteration : 1);
                if (pr === undefined || pr.state !== 'open' || pr.targetBranch !== binding.targetBranch) {
                    throw new OrchestratorError('pr-required', 'the phase pull request is not open for the configured target');
                }
                prNumber = pr.number;
            }
            await this.#label(binding, key, { target: 'issue', number: item.issueNumber }, INTENT_LABELS[phase], false);
            await this.#label(binding, key, { target: 'issue', number: item.issueNumber }, statusLabel(phase), true);
            if (prNumber !== undefined) {
                await this.#label(binding, key, { target: 'pr', number: prNumber }, statusLabel(phase), true);
            }
            await this.#label(binding, key, { target: 'issue', number: item.issueNumber }, ATTENTION_LABEL, false);
            this.#commit(key, (current) => {
                current.state = 'review';
                current.intent = undefined;
                current.pending = undefined;
            });
            return { ok: true, op, state: 'review' };
        }
        if (op === 'park') {
            const reason = typeof input.reason === 'string' && input.reason.trim() !== ''
                ? input.reason.trim()
                : 'owner attention required';
            this.#commit(key, (current) => {
                current.state = 'attention';
                current.attentionReason = reason.slice(0, 300);
            });
            await this.#attention(binding, key);
            return { ok: true, op, state: 'attention' };
        }
        throw new OrchestratorError('operation-not-allowed', 'publication operation is not allowed');
    }
    async rebind(itemKeyValue, sessionId) {
        if (!(await this.#sessions.exists(sessionId)))
            throw new OrchestratorError('session-not-found', 'the named session does not exist');
        this.#commit(itemKeyValue, (item) => {
            item.sessionHistory = [...(item.sessionHistory ?? []), item.sessionId];
            item.sessionId = sessionId;
            item.sessionConfirmed = true;
            item.state = 'working';
            item.attentionReason = undefined;
        });
    }
    async retry(itemKeyValue) {
        const item = this.#item(itemKeyValue);
        if (item === undefined)
            throw new OrchestratorError('item-missing', 'work item is not known');
        if (item.sessionConfirmed !== true)
            throw new OrchestratorError('session-not-confirmed', 'retry cannot create a session');
        this.#commit(itemKeyValue, (current) => {
            current.state =
                current.phase === undefined
                    ? 'idle'
                    : current.state === 'attention'
                        ? 'working'
                        : current.state;
            current.attentionReason = undefined;
            if (current.phase !== undefined) {
                current.pending = {
                    key: `retry:${this.#now()}`,
                    phase: current.phase,
                    generation: current.generation,
                    reason: 'reconcile',
                };
            }
        });
    }
    status() {
        const state = this.#store.read();
        const counts = { queued: 0, running: 0, waiting: 0, parked: 0, done: 0 };
        for (const item of Object.values(state.items)) {
            if (item.state === 'attention')
                counts.parked += 1;
            else if (item.state === 'waiting-owner')
                counts.waiting += 1;
            else if (item.state === 'done')
                counts.done += 1;
            else if (item.job?.state === 'queued' ||
                item.job?.state === 'dispatching' ||
                item.job?.state === 'unknown')
                counts.running += 1;
            else if (item.pending !== undefined || item.state === 'working')
                counts.queued += 1;
        }
        return {
            bindings: Object.entries(state.bindings).map(([id, entry]) => ({
                id,
                cursor: entry.cursor ?? null,
                lastScanAt: entry.lastScanAt ?? null,
                backoffUntil: entry.backoffUntil ?? null,
                lastError: entry.lastError ?? null,
            })),
            counts,
            items: Object.entries(state.items).map(([key, item]) => ({
                key,
                phase: item.phase ?? null,
                state: item.state,
                sessionId: item.sessionId,
                prs: item.prs.map((pr) => ({
                    phase: pr.phase,
                    iteration: pr.iteration,
                    url: pr.url,
                    state: pr.state,
                })),
                attentionReason: item.attentionReason ?? null,
            })),
        };
    }
}
