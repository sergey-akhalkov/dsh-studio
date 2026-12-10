import { randomUUID } from 'node:crypto';
import { basename } from 'node:path';
import { deliverNotice } from './notices.js';
import { installCoordinatorScope } from './scope.js';
import { coordinatorTitle } from './session-lookup.js';
/** Every published outcome carries the authority boundary with it. */
export const AUTHORITY_LINE = 'Coordination decisions are advisory and never authorize a destructive action; that approval remains with the acting Session.';
/** Most live roots one topic fan-out lists in a notice. */
const MAX_NOTICE_ROOTS = 20;
/** Bound a model-facing string. */
function bound(text, max) {
    return text.length <= max ? text : `${text.slice(0, Math.max(0, max - 1))}…`;
}
function isRecord(value) {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}
/** A required, bounded, non-empty tool string. */
function requireText(value, name, max = 2000) {
    if (typeof value !== 'string' || value.trim() === '') {
        throw new Error(`coordinator: ${name} must be a non-empty string`);
    }
    if (value.length > max)
        throw new Error(`coordinator: ${name} is limited to ${max} characters`);
    return value.trim();
}
/** An optional, bounded, non-empty tool string. */
function optionalText(value, name, max = 2000) {
    if (value === undefined)
        return undefined;
    return requireText(value, name, max);
}
/** The display label of a workspace directory. */
export function workspaceLabel(workspace) {
    const label = basename(workspace);
    return label === '' ? workspace : label;
}
export class Coordinator {
    #deps;
    #locks = new Map();
    constructor(deps) {
        this.#deps = deps;
    }
    /** Current coordinator Session IDs across this Host. */
    currentManagerIds() {
        return this.#deps.board.currentManagerIds();
    }
    /** Whether one Session is a current coordinator. */
    isCoordinator(sessionId) {
        if (sessionId === undefined)
            return false;
        return this.#deps.board.managerOf(sessionId)?.status === 'current';
    }
    /** Serialize manager selection and rotation per workspace. */
    #withLock(workspace, task) {
        const previous = this.#locks.get(workspace) ?? Promise.resolve();
        const next = previous.then(task, task);
        this.#locks.set(workspace, next.then(() => undefined, () => undefined));
        return next;
    }
    #log(message) {
        this.#deps.log?.(message);
    }
    #archived(sessionId) {
        return this.#deps.workspaceRegistry.archivedSessionIds?.includes(sessionId) === true;
    }
    /** A Session that owns a board generation, current or retired. */
    #isManager(sessionId) {
        return this.#deps.board.managerOf(sessionId) !== undefined;
    }
    /** Whether one Session is a parentless root rather than a subagent. */
    #isRoot(session) {
        return session.header?.parentSession === undefined && session.header?.origin !== 'subagent';
    }
    /** The live root Sessions sharing one workspace in this Host. */
    #liveRoots(workspace) {
        const roots = [];
        for (const agent of this.#deps.agents.list()) {
            if (!this.#isRoot(agent.session))
                continue;
            let directory;
            try {
                directory = this.#deps.workingDirectory.get(agent.session);
            }
            catch {
                continue;
            }
            if (directory === workspace)
                roots.push(agent);
        }
        return roots;
    }
    /** The workspace of the calling root. */
    #workspaceOf(session) {
        const workspace = this.#deps.workingDirectory.get(session);
        if (typeof workspace !== 'string' || workspace === '') {
            throw new Error('coordinator: the calling Session has no workspace');
        }
        return workspace;
    }
    /** The setup callback that installs the coordinator prompt and guard. */
    #setupFor(workspace, number) {
        const label = workspaceLabel(workspace);
        return (scope) => {
            installCoordinatorScope(scope, {
                workspace,
                workspaceLabel: label,
                number,
                boardText: () => this.#deps.board.render(workspace),
            });
        };
    }
    /**
     * The default model route, read live: a coordinator is an ordinary Session
     * and needs the same fallback selection the stock new-Session path passes.
     */
    #agentRoute() {
        const selection = () => this.#deps.agentDefaultModel.currentSelection();
        return {
            get provider() {
                return selection().provider;
            },
            get model() {
                return selection().model;
            },
            get reasoningEffort() {
                return selection().reasoningEffort;
            },
        };
    }
    /** Context pressure as a ratio, when the meter can read the Session. */
    #pressureRatio(session) {
        try {
            const reading = this.#deps.tokenMeter.contextPressure(session);
            if (reading.contextWindow <= 0)
                return undefined;
            return reading.pressureTokens / reading.contextWindow;
        }
        catch {
            return undefined;
        }
    }
    #turns(agent) {
        try {
            return this.#deps.agents.turnBoundaryOf(agent.session).lastTurn;
        }
        catch {
            return 0;
        }
    }
    /** No coordinated root of the current generation is live. */
    #generationTurnedOver(manager) {
        if (manager.roots.length === 0)
            return false;
        return !manager.roots.some((sessionId) => this.#deps.agents.get(sessionId) !== undefined);
    }
    /** The hard pressure or consecutive-failure trigger. */
    #immediateDue(manager, agent) {
        if (manager.failures >= this.#deps.config.consecutiveFailures)
            return true;
        const pressure = this.#pressureRatio(agent.session);
        return pressure !== undefined && pressure >= this.#deps.config.immediatePressurePercent / 100;
    }
    /** The quiet pressure, turn, idle, or generation-turnover trigger. */
    #quietDue(manager, agent) {
        const pressure = this.#pressureRatio(agent.session);
        if (pressure !== undefined && pressure >= this.#deps.config.quietPressurePercent / 100) {
            return true;
        }
        if (this.#turns(agent) >= this.#deps.config.quietTurns)
            return true;
        if (this.#deps.now() - manager.lastActivityAt >= this.#deps.config.idleMinutes * 60_000) {
            return true;
        }
        return this.#generationTurnedOver(manager);
    }
    /** Create one fresh manager generation with the next coordinator number. */
    async #createManager(workspace) {
        const number = (this.#deps.board.managersFor(workspace).at(-1)?.number ?? 0) + 1;
        const sessionId = `session-${randomUUID()}`;
        let agent;
        try {
            const handle = await this.#deps.agents.create({
                sessionId,
                meta: { cwd: workspace },
                agentOptions: this.#agentRoute(),
                setup: this.#setupFor(workspace, number),
            });
            agent = handle.agent;
        }
        catch (error) {
            throw new Error(`coordinator: the workspace coordinator could not be created (${error instanceof Error ? error.message : String(error)})`);
        }
        const label = workspaceLabel(workspace);
        try {
            this.#deps.sessionTitle.rename(agent.session, coordinatorTitle(label, number));
        }
        catch (error) {
            this.#log(`coordinator: the title of ${sessionId} could not be set (${error instanceof Error ? error.message : String(error)})`);
        }
        try {
            await this.#deps.workspaceRegistry.pinSession(sessionId);
        }
        catch (error) {
            this.#log(`coordinator: ${sessionId} could not be pinned (${error instanceof Error ? error.message : String(error)})`);
        }
        const openedAt = this.#deps.now();
        const manager = {
            sessionId,
            workspace,
            number,
            status: 'current',
            roots: [],
            generation: number,
            openedAt,
            lastActivityAt: openedAt,
            failures: 0,
            rotationPending: false,
        };
        await this.#deps.board.putManager(manager);
        return { manager, agent };
    }
    /** Retire one generation and create its successor; the board is the handover. */
    async #succeed(manager, handover) {
        const successor = await this.#createManager(manager.workspace);
        await this.#deps.board.putManager({ ...manager, status: 'retired' });
        if (handover) {
            deliverNotice(successor.agent, `You are taking over as coordinator #${successor.manager.number} for ${workspaceLabel(manager.workspace)}. The predecessor's transcript is not copied; this durable board is your state.\n${this.#deps.board.render(manager.workspace)}`, 'Coordinator handover');
        }
        return successor;
    }
    /** Select, resume, or create the manager for one eligible escalation. */
    async #selectManagerLocked(workspace) {
        let manager = this.#deps.board.currentManager(workspace);
        if (manager !== undefined && this.#archived(manager.sessionId)) {
            await this.#deps.board.putManager({ ...manager, status: 'retired' });
            this.#log(`coordinator: ${manager.sessionId} was archived by the user; a successor takes over`);
            manager = undefined;
        }
        if (manager !== undefined) {
            const live = this.#deps.agents.get(manager.sessionId);
            if (live !== undefined) {
                const immediate = this.#immediateDue(manager, live);
                const quiet = immediate || this.#quietDue(manager, live);
                const open = this.#deps.board.openTopics(workspace).length;
                if (immediate || (quiet && open === 0))
                    return await this.#succeed(manager, open > 0);
                if (quiet && !manager.rotationPending) {
                    manager = { ...manager, rotationPending: true };
                    await this.#deps.board.putManager(manager);
                }
                return { manager, agent: live };
            }
            try {
                const handle = await this.#deps.agents.resume({
                    resumeSessionId: manager.sessionId,
                    agentOptions: this.#agentRoute(),
                    setup: this.#setupFor(workspace, manager.number),
                });
                return { manager, agent: handle.agent };
            }
            catch (error) {
                this.#log(`coordinator: ${manager.sessionId} could not resume (${error instanceof Error ? error.message : String(error)})`);
                await this.#closeOpenTopics(manager, 'unavailable');
                await this.#deps.board.putManager({ ...manager, status: 'retired' });
            }
        }
        return await this.#createManager(workspace);
    }
    /** Record one root's claim on a disputed resource. */
    async #recordClaim(workspace, resource, asker) {
        const at = this.#deps.now();
        const existing = this.#deps.board.claim(workspace, resource);
        if (existing === undefined) {
            await this.#deps.board.putClaim({
                workspace,
                resource,
                claims: [{ root: asker, at }],
                state: 'unassigned',
            });
            return;
        }
        if (existing.claims.some((entry) => entry.root === asker))
            return;
        await this.#deps.board.putClaim({
            ...existing,
            claims: [...existing.claims, { root: asker, at }],
        });
    }
    /** Deliver one outcome or notice to the topic's participating roots. */
    #notifyParticipants(topic, text, summary) {
        let delivered = 0;
        for (const sessionId of topic.participants) {
            if (delivered >= MAX_NOTICE_ROOTS)
                break;
            if (this.#isManager(sessionId))
                continue;
            const agent = this.#deps.agents.get(sessionId);
            if (agent === undefined)
                continue;
            deliverNotice(agent, text, summary);
            delivered += 1;
        }
    }
    /**
     * Escalate one coordination question from a live root. A lone root or a
     * subagent never creates a manager or topic.
     */
    async escalate(caller, input) {
        if (this.#deps.board.managerOf(caller.session.id) !== undefined) {
            return {
                kind: 'declined',
                text: 'The workspace coordinator does not escalate coordination questions.',
            };
        }
        let root;
        try {
            root = this.#deps.subagents.rootOf(caller);
        }
        catch {
            root = caller;
        }
        if (root !== caller || !this.#isRoot(caller.session)) {
            return {
                kind: 'declined',
                text: 'Coordination questions come from root Sessions only. Report this question to your root.',
            };
        }
        const workspace = this.#workspaceOf(caller.session);
        const peers = this.#liveRoots(workspace).filter((agent) => agent.session.id !== caller.session.id && !this.#isManager(agent.session.id));
        if (peers.length === 0)
            return { kind: 'no-peers', text: 'no peers' };
        const question = requireText(input.question, 'question');
        const resource = optionalText(input.resource, 'resource', 300);
        const selected = await this.#withLock(workspace, () => this.#selectManagerLocked(workspace));
        const openedAt = this.#deps.now();
        const participants = [caller.session.id, ...peers.map((peer) => peer.session.id)].filter((sessionId, index, all) => all.indexOf(sessionId) === index);
        if (resource !== undefined)
            await this.#recordClaim(workspace, resource, caller.session.id);
        const topic = {
            id: `topic-${randomUUID()}`,
            workspace,
            asker: caller.session.id,
            question,
            ...(resource === undefined ? {} : { resource }),
            participants,
            openedAt,
            status: 'open',
        };
        await this.#deps.board.putManager({
            ...selected.manager,
            roots: [...new Set([...selected.manager.roots, ...participants])],
            lastActivityAt: openedAt,
        });
        await this.#deps.board.putTopic(topic);
        await this.#deps.board.putMessage({
            id: `message-${randomUUID()}`,
            topicId: topic.id,
            workspace,
            author: caller.session.id,
            kind: 'question',
            text: question,
            at: openedAt,
        });
        deliverNotice(selected.agent, `New coordination topic ${topic.id} from ${topic.asker}${resource === undefined ? '' : ` about ${resource}`}: ${bound(question, 1200)}\nPublish one outcome with the coordinator tool: action \`decide\`, topicId \`${topic.id}\`.`, `Coordination topic ${topic.id}`);
        for (const peer of peers) {
            deliverNotice(peer, `Coordination topic ${topic.id} opened for ${resource ?? 'the workspace'}: ${bound(question, 800)}\nThe coordinator records the outcome; this notice is not an approval for any action.`, `Coordination topic ${topic.id}`);
        }
        return {
            kind: 'escalated',
            text: `escalated to coordinator Session ${selected.manager.sessionId} (#${selected.manager.number}) as topic ${topic.id}; continue working, the outcome arrives as a coordination notice.`,
            topicId: topic.id,
            coordinator: selected.manager.sessionId,
        };
    }
    /** The model-facing default outcome for a decision that names no text. */
    #decisionOutcome(topic, holder) {
        if (topic.resource === undefined) {
            return 'The coordinator acknowledged the question; no resource claim changed.';
        }
        if (holder === undefined) {
            return `No root is assigned ${topic.resource}; it stays unassigned and no root gains write scope.`;
        }
        return `${holder} holds ${topic.resource} for this turn; the other roots continue without it. Write scope is unchanged.`;
    }
    /** Publish one coordinator decision: record, then lease, then notify. */
    async decide(caller, input) {
        const manager = this.#deps.board.managerOf(caller.session.id);
        if (manager === undefined || manager.status !== 'current') {
            return { settled: false, text: 'Only the current coordinator can publish a decision.' };
        }
        const topicId = requireText(input.topicId, 'topicId', 200);
        const topic = this.#deps.board.topic(topicId);
        if (topic === undefined || topic.workspace !== manager.workspace) {
            return { settled: false, text: `Topic ${topicId} is not on this coordinator's board.` };
        }
        // A late answer never replaces a recorded outcome.
        if (topic.status !== 'open') {
            return {
                settled: false,
                text: `Topic ${topicId} is already settled; the recorded outcome stands.`,
            };
        }
        const requestedHolder = optionalText(input.holder, 'holder', 200);
        if (requestedHolder !== undefined && topic.resource === undefined) {
            return {
                settled: false,
                text: 'A holder can only be named for a topic that disputes a resource.',
            };
        }
        const claim = topic.resource === undefined
            ? undefined
            : this.#deps.board.claim(topic.workspace, topic.resource);
        if (requestedHolder !== undefined &&
            claim !== undefined &&
            claim.holder !== requestedHolder &&
            !claim.claims.some((entry) => entry.root === requestedHolder)) {
            return {
                settled: false,
                text: `${requestedHolder} has no claim on ${topic.resource ?? 'this resource'}.`,
            };
        }
        const holder = requestedHolder ?? claim?.holder;
        const outcome = optionalText(input.outcome, 'outcome', 1000) ?? this.#decisionOutcome(topic, holder);
        const at = this.#deps.now();
        const decision = {
            id: `decision-${randomUUID()}`,
            topicId: topic.id,
            workspace: topic.workspace,
            decidedBy: 'coordinator',
            reason: 'decision',
            coordinator: manager.sessionId,
            ...(holder === undefined ? {} : { holder }),
            outcome,
            at,
        };
        await this.#deps.board.putDecision(decision);
        if (claim !== undefined) {
            await this.#deps.board.putClaim({
                ...claim,
                ...(holder === undefined ? {} : { holder, leasedAt: at }),
                state: holder === undefined ? 'unassigned' : 'held',
            });
        }
        await this.#deps.board.putTopic({
            ...topic,
            status: 'closed',
            reason: 'decision',
            outcome,
            ...(holder === undefined ? {} : { holder }),
            decidedBy: manager.sessionId,
            closedAt: at,
        });
        await this.#deps.board.putMessage({
            id: `message-${randomUUID()}`,
            topicId: topic.id,
            workspace: topic.workspace,
            author: manager.sessionId,
            kind: 'outcome',
            text: outcome,
            at,
        });
        await this.#deps.board.putManager({ ...manager, failures: 0, lastActivityAt: at });
        this.#notifyParticipants(topic, `Coordination topic ${topic.id} was decided: ${outcome}\n${AUTHORITY_LINE}`, 'Coordination decision');
        await this.#withLock(manager.workspace, () => this.#rotateIfQuiet(manager.workspace));
        return {
            settled: true,
            text: `Recorded outcome for topic ${topic.id}: ${outcome}\n${AUTHORITY_LINE}`,
        };
    }
    /** The state-quo fallback outcome for one reason. */
    #fallbackOutcome(topic, holder, reason) {
        const why = reason === 'timeout'
            ? 'the answer deadline expired'
            : reason === 'unavailable'
                ? 'the coordinator was unavailable'
                : 'the coordinator could not answer';
        if (topic.resource === undefined) {
            return `${why}; no resource claim changed and the asking root continues without coordination.`;
        }
        if (holder === undefined) {
            return `${why}; no root is assigned ${topic.resource}, it stays unassigned, and no root gains write scope. The asking root continues without it.`;
        }
        return `${why}; ${holder} keeps ${topic.resource} and the other roots continue without it. Write scope is unchanged.`;
    }
    /** Close one open topic by fallback, keeping the holder and the status quo. */
    async #closeTopicFallback(topic, reason) {
        const current = this.#deps.board.topic(topic.id);
        if (current === undefined || current.status !== 'open')
            return;
        const at = this.#deps.now();
        const claim = current.resource === undefined
            ? undefined
            : this.#deps.board.claim(current.workspace, current.resource);
        const holder = claim?.holder;
        const outcome = this.#fallbackOutcome(current, holder, reason);
        if (claim !== undefined) {
            await this.#deps.board.putClaim({
                ...claim,
                state: claim.holder === undefined ? 'unassigned' : 'held',
            });
        }
        await this.#deps.board.putDecision({
            id: `decision-${randomUUID()}`,
            topicId: current.id,
            workspace: current.workspace,
            decidedBy: 'fallback',
            reason,
            ...(holder === undefined ? {} : { holder }),
            outcome,
            at,
        });
        await this.#deps.board.putTopic({
            ...current,
            status: 'closed',
            reason,
            outcome,
            ...(holder === undefined ? {} : { holder }),
            decidedBy: 'fallback',
            closedAt: at,
        });
        await this.#deps.board.putMessage({
            id: `message-${randomUUID()}`,
            topicId: current.id,
            workspace: current.workspace,
            author: 'fallback',
            kind: 'outcome',
            text: outcome,
            at,
        });
        this.#notifyParticipants(current, `Coordination topic ${current.id} was settled by fallback: ${outcome}\n${AUTHORITY_LINE}`, 'Coordination fallback outcome');
    }
    /** Close every open topic of one workspace with one fallback reason. */
    async #closeOpenTopics(manager, reason) {
        for (const topic of this.#deps.board.openTopics(manager.workspace)) {
            await this.#closeTopicFallback(topic, reason);
        }
    }
    /** Rotate a pending quiet point once the board has no open topics. */
    async #rotateIfQuiet(workspace) {
        const manager = this.#deps.board.currentManager(workspace);
        if (manager === undefined || !manager.rotationPending)
            return;
        if (this.#deps.board.openTopics(workspace).length > 0)
            return;
        try {
            await this.#succeed(manager, false);
        }
        catch (error) {
            this.#log(`coordinator: the quiet rotation of ${manager.sessionId} failed (${error instanceof Error ? error.message : String(error)})`);
            await this.#deps.board.putManager({ ...manager, rotationPending: false });
        }
    }
    /**
     * Evaluate deadlines and deferred rotations. Called by the Host timer and by
     * tests with a controlled clock.
     */
    async evaluate() {
        const now = this.#deps.now();
        for (const topic of this.#deps.board.topics()) {
            if (topic.status !== 'open')
                continue;
            if (now - topic.openedAt >= this.#deps.config.answerMinutes * 60_000) {
                await this.#closeTopicFallback(topic, 'timeout');
            }
        }
        for (const workspace of this.#deps.board.workspaces()) {
            const manager = this.#deps.board.currentManager(workspace);
            if (manager === undefined)
                continue;
            const live = this.#deps.agents.get(manager.sessionId);
            if (live === undefined)
                continue;
            const open = this.#deps.board.openTopics(workspace).length;
            const immediate = this.#immediateDue(manager, live);
            const quiet = this.#quietDue(manager, live);
            if (quiet && open > 0 && !manager.rotationPending) {
                // Defer the quiet point: rotation happens when the last topic closes.
                await this.#deps.board.putManager({ ...manager, rotationPending: true });
            }
            if (!immediate && !(quiet && open === 0) && !(manager.rotationPending && open === 0))
                continue;
            await this.#withLock(workspace, async () => {
                const current = this.#deps.board.currentManager(workspace);
                if (current === undefined || current.sessionId !== manager.sessionId)
                    return;
                const agent = this.#deps.agents.get(current.sessionId);
                if (agent === undefined)
                    return;
                const openNow = this.#deps.board.openTopics(workspace).length;
                if (!this.#immediateDue(current, agent) &&
                    !(openNow === 0 && (quiet || current.rotationPending))) {
                    return;
                }
                try {
                    await this.#succeed(current, openNow > 0);
                }
                catch (error) {
                    this.#log(`coordinator: the rotation of ${current.sessionId} failed (${error instanceof Error ? error.message : String(error)})`);
                }
            });
        }
    }
    /**
     * Record one coordinator turn outcome: a successful turn resets consecutive
     * failures, an errored turn counts one and may rotate the manager immediately.
     */
    async recordTurnResult(sessionId, failed) {
        const manager = this.#deps.board.managerOf(sessionId);
        if (manager === undefined || manager.status !== 'current')
            return;
        if (!failed) {
            if (manager.failures !== 0) {
                await this.#deps.board.putManager({
                    ...manager,
                    failures: 0,
                    lastActivityAt: this.#deps.now(),
                });
            }
            await this.#withLock(manager.workspace, () => this.#rotateIfQuiet(manager.workspace));
            return;
        }
        const updated = {
            ...manager,
            failures: manager.failures + 1,
            lastActivityAt: this.#deps.now(),
        };
        await this.#deps.board.putManager(updated);
        if (updated.failures < this.#deps.config.consecutiveFailures)
            return;
        await this.#withLock(manager.workspace, async () => {
            const current = this.#deps.board.managerOf(sessionId);
            if (current === undefined ||
                current.status !== 'current' ||
                current.failures < this.#deps.config.consecutiveFailures) {
                return;
            }
            try {
                await this.#succeed(current, true);
            }
            catch (error) {
                this.#log(`coordinator: ${current.sessionId} failed twice and could not be replaced (${error instanceof Error ? error.message : String(error)})`);
                await this.#closeOpenTopics(current, 'failure');
                await this.#deps.board.putManager({ ...current, status: 'retired' });
            }
        });
    }
    /**
     * Mark one manager unavailable: its open topics close with the fallback and
     * the generation retires. The next escalation creates a successor.
     */
    async managerUnavailable(sessionId) {
        const manager = this.#deps.board.managerOf(sessionId);
        if (manager === undefined || manager.status !== 'current')
            return;
        await this.#withLock(manager.workspace, async () => {
            const current = this.#deps.board.managerOf(sessionId);
            if (current === undefined || current.status !== 'current')
                return;
            await this.#closeOpenTopics(current, 'unavailable');
            await this.#deps.board.putManager({ ...current, status: 'retired' });
        });
    }
}
/** Whether one raw coordinator tool argument names a known action. */
export function coordinatorAction(value) {
    if (!isRecord(value))
        return undefined;
    const action = value.action;
    return action === 'escalate' || action === 'decide' ? action : undefined;
}
