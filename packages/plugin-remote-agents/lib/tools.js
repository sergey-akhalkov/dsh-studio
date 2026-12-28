/**
 * Model-facing remote-agents orchestration tools.
 *
 * Every tool is scoped to the authenticated lead session bound to the active
 * leader lease. Tool arguments never carry node/session/term/epoch authority;
 * the Host resolves the caller session and the replicated board binding, and a
 * missing/other/stale/offline/no-quorum caller is refused before any board or
 * worker side effect. Human-only lead binding/replacement and administration
 * are intentionally absent, and no tool can decide helper approvals.
 */
import { randomUUID } from 'node:crypto';
import { isPositiveInteger, isRecord } from '@dsh-studio/mesh-core';
import { applyBoardCommand as applyBoardReducer, unsatisfiedTaskDependencies, } from './board.js';
export class OrchestrationToolError extends Error {
    name = 'OrchestrationToolError';
    code;
    revision;
    constructor(code, message, options) {
        super(message, options?.cause === undefined ? undefined : { cause: options.cause });
        this.code = code;
        if (options?.revision !== undefined)
            this.revision = options.revision;
    }
}
export const REMOTE_AGENT_TOOL_NAMES = [
    'remote_agents_create_task',
    'remote_agents_add_dependency',
    'remote_agents_remove_dependency',
    'remote_agents_assign_task',
    'remote_agents_prompt',
    'remote_agents_stop',
    'remote_agents_status',
    'remote_agents_wait',
    'remote_agents_reconcile',
    'remote_agents_placement',
    'remote_agents_summary',
];
const JSON_OUTPUT = {
    schema: { type: 'object', additionalProperties: true },
    render: (_args, value) => [
        { type: 'text', text: JSON.stringify(value, null, 2) },
    ],
};
const DEFAULT_WAIT_MS = 30_000;
const MAX_WAIT_MS = 300_000;
const DEFAULT_POLL_MS = 50;
const MAX_WAIT_EVENTS = 200;
function messageOf(error) {
    if (error instanceof Error)
        return error.message;
    if (isRecord(error) && typeof error.message === 'string')
        return error.message;
    return 'unknown error';
}
function codeOf(error, fallback) {
    if (isRecord(error) && typeof error.code === 'string' && error.code.trim() !== '') {
        return error.code;
    }
    return fallback;
}
function toToolError(error, fallbackCode) {
    if (error instanceof OrchestrationToolError)
        return error;
    const revision = isRecord(error) && typeof error.revision === 'number' ? error.revision : undefined;
    return new OrchestrationToolError(codeOf(error, fallbackCode), messageOf(error), {
        cause: error,
        ...(revision === undefined ? {} : { revision }),
    });
}
function invalid(message) {
    return new OrchestrationToolError('invalid-arguments', message);
}
function boardError(result) {
    return new OrchestrationToolError(result.code, result.message ?? `board command refused: ${result.code}`, { revision: result.revision });
}
function argumentsRecord(value) {
    if (!isRecord(value))
        throw invalid('arguments must be an object');
    return value;
}
function rejectUnknown(record, allowed) {
    const unknown = Object.keys(record).filter((key) => !allowed.includes(key));
    if (unknown.length > 0)
        throw invalid(`unknown argument(s): ${unknown.join(', ')}`);
}
function requiredText(record, name) {
    const value = record[name];
    if (typeof value !== 'string' || value.trim() === '') {
        throw invalid(`${name} must be a non-empty string`);
    }
    return value.trim();
}
function optionalText(record, name) {
    const value = record[name];
    if (value === undefined)
        return undefined;
    if (typeof value !== 'string' || value.trim() === '') {
        throw invalid(`${name} must be a non-empty string when provided`);
    }
    return value.trim();
}
function optionalPositiveInteger(record, name) {
    const value = record[name];
    if (value === undefined)
        return undefined;
    if (!isPositiveInteger(value))
        throw invalid(`${name} must be a positive integer`);
    return value;
}
function optionalNonNegativeInteger(record, name) {
    const value = record[name];
    if (value === undefined)
        return undefined;
    if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
        throw invalid(`${name} must be a non-negative integer`);
    }
    return value;
}
function optionalPositiveNumber(record, name) {
    const value = record[name];
    if (value === undefined)
        return undefined;
    if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
        throw invalid(`${name} must be a positive finite number`);
    }
    return value;
}
function optionalStringArray(record, name) {
    const value = record[name];
    if (value === undefined)
        return undefined;
    if (!Array.isArray(value) ||
        value.some((item) => typeof item !== 'string' || item.trim() === '')) {
        throw invalid(`${name} must be an array of non-empty strings`);
    }
    return value.map((item) => item.trim());
}
function parseConstraints(value) {
    if (value === undefined)
        return undefined;
    if (!isRecord(value))
        throw invalid('constraints must be an object');
    rejectUnknown(value, ['os', 'workspace', 'resources', 'labels', 'preset', 'minFreeSlots']);
    const os = optionalText(value, 'os');
    const workspace = optionalText(value, 'workspace');
    const resources = optionalStringArray(value, 'resources');
    const labels = optionalStringArray(value, 'labels');
    const preset = optionalText(value, 'preset');
    const minFreeSlots = optionalPositiveInteger(value, 'minFreeSlots');
    return {
        ...(os === undefined ? {} : { os }),
        ...(workspace === undefined ? {} : { workspace }),
        ...(resources === undefined ? {} : { resources }),
        ...(labels === undefined ? {} : { labels }),
        ...(preset === undefined ? {} : { preset }),
        ...(minFreeSlots === undefined ? {} : { minFreeSlots }),
    };
}
function parseRepo(value) {
    if (value === undefined)
        return undefined;
    if (!isRecord(value))
        throw invalid('repo must be an object with a commit');
    rejectUnknown(value, ['commit', 'branch']);
    const commit = requiredText(value, 'commit');
    const branch = optionalText(value, 'branch');
    return { commit, ...(branch === undefined ? {} : { branch }) };
}
function parseDispatchOptions(record) {
    const workspaceId = optionalText(record, 'workspaceId');
    const workspacePath = optionalText(record, 'workspacePath');
    const repo = parseRepo(record.repo);
    const agentPreset = optionalText(record, 'agentPreset');
    const resources = optionalStringArray(record, 'resources');
    const timeBudgetMs = optionalPositiveNumber(record, 'timeBudgetMs');
    const costBudget = optionalPositiveNumber(record, 'costBudget');
    return {
        ...(workspaceId === undefined ? {} : { workspaceId }),
        ...(workspacePath === undefined ? {} : { workspacePath }),
        ...(repo === undefined ? {} : { repo }),
        ...(agentPreset === undefined ? {} : { agentPreset }),
        ...(resources === undefined ? {} : { resources }),
        ...(timeBudgetMs === undefined ? {} : { timeBudgetMs }),
        ...(costBudget === undefined ? {} : { costBudget }),
    };
}
function jsonValue(value) {
    return JSON.parse(JSON.stringify(value));
}
function callerFromExec(exec) {
    if (!isRecord(exec))
        return undefined;
    if (typeof exec.sessionId === 'string' && exec.sessionId.trim() !== '') {
        return exec.sessionId.trim();
    }
    const agent = exec.agent;
    if (isRecord(agent) && isRecord(agent.session) && typeof agent.session.id === 'string') {
        const id = agent.session.id.trim();
        return id === '' ? undefined : id;
    }
    return undefined;
}
function isLeadCaller(value) {
    return (isRecord(value) &&
        typeof value.nodeId === 'string' &&
        value.nodeId.trim() !== '' &&
        typeof value.sessionId === 'string' &&
        value.sessionId.trim() !== '' &&
        isPositiveInteger(value.term) &&
        isPositiveInteger(value.epoch));
}
function normalizeResources(info) {
    const locks = Array.isArray(info.resourceLocks)
        ? info.resourceLocks.filter((lock) => isRecord(lock) && typeof lock.resource === 'string')
        : [];
    const raw = Array.isArray(info.resources) ? info.resources : [];
    const resources = [];
    for (const item of raw) {
        if (typeof item === 'string') {
            if (item.trim() === '')
                continue;
            const locked = locks.filter((lock) => lock.resource === item).length;
            resources.push({ id: item, capacity: 1, available: Math.max(0, 1 - locked) });
            continue;
        }
        if (!isRecord(item) || typeof item.id !== 'string' || item.id.trim() === '')
            continue;
        const capacity = isPositiveInteger(item.capacity) ? item.capacity : 1;
        const locked = locks.filter((lock) => lock.resource === item.id).length;
        const available = typeof item.available === 'number' && Number.isFinite(item.available) && item.available >= 0
            ? Math.floor(item.available)
            : Math.max(0, capacity - locked);
        const labels = optionalWorkerLabels(item.labels);
        resources.push({
            id: item.id,
            capacity,
            available,
            ...(labels === undefined ? {} : { labels }),
        });
    }
    return resources;
}
function optionalWorkerLabels(value) {
    if (!Array.isArray(value))
        return undefined;
    const labels = value.filter((item) => typeof item === 'string');
    return labels.length === 0 ? undefined : labels;
}
function placementReasonCode(reason) {
    if (reason === 'worker-offline')
        return 'worker-offline';
    if (reason === 'worker-revoked')
        return 'worker-revoked';
    if (reason === 'saturated' || reason === 'capacity-low')
        return 'saturated';
    if (reason === 'backpressure')
        return 'backpressure';
    if (reason === 'workspace-missing')
        return 'workspace-missing';
    if (reason.startsWith('resource-busy'))
        return 'resource-busy';
    if (reason.startsWith('resource-missing'))
        return 'resource-unavailable';
    return 'constraint-unsatisfied';
}
function evaluateWorker(info, constraints) {
    const reasons = [];
    const online = info.online === true;
    const revoked = info.revoked === true;
    if (!online)
        reasons.push('worker-offline');
    if (revoked)
        reasons.push('worker-revoked');
    const availableRuns = typeof info.availableRuns === 'number' && Number.isFinite(info.availableRuns)
        ? info.availableRuns
        : typeof info.maxConcurrentRuns === 'number' &&
            typeof info.activeRuns === 'number' &&
            Number.isFinite(info.maxConcurrentRuns) &&
            Number.isFinite(info.activeRuns)
            ? Math.max(0, info.maxConcurrentRuns - info.activeRuns)
            : null;
    const saturated = typeof info.saturated === 'boolean'
        ? info.saturated
        : availableRuns !== null && availableRuns <= 0;
    const minFreeSlots = constraints?.minFreeSlots ?? 1;
    if (saturated || (availableRuns !== null && availableRuns <= 0))
        reasons.push('saturated');
    else if (availableRuns !== null && availableRuns < minFreeSlots)
        reasons.push('capacity-low');
    if (info.queueBackpressured === true)
        reasons.push('backpressure');
    const resources = normalizeResources(info);
    const workspaces = Array.isArray(info.workspaces)
        ? info.workspaces.filter((item) => typeof item === 'string')
        : [];
    const labels = optionalWorkerLabels(info.labels) ?? [];
    const presets = Array.isArray(info.presets)
        ? info.presets.filter((item) => typeof item === 'string')
        : [];
    if (constraints !== undefined) {
        if (constraints.os !== undefined && info.os !== constraints.os)
            reasons.push('os-mismatch');
        if (constraints.workspace !== undefined && !workspaces.includes(constraints.workspace)) {
            reasons.push('workspace-missing');
        }
        if (constraints.preset !== undefined && !presets.includes(constraints.preset)) {
            reasons.push(`preset-missing:${constraints.preset}`);
        }
        for (const label of constraints.labels ?? []) {
            if (!labels.includes(label))
                reasons.push(`label-missing:${label}`);
        }
        for (const token of constraints.resources ?? []) {
            const slot = resources.find((resource) => resource.id === token || resource.labels?.includes(token) === true);
            if (slot === undefined)
                reasons.push(`resource-missing:${token}`);
            else if (slot.available <= 0)
                reasons.push(`resource-busy:${token}`);
        }
    }
    return {
        nodeId: info.nodeId,
        eligible: reasons.length === 0,
        reasons,
        online,
        revoked,
        os: typeof info.os === 'string' ? info.os : null,
        labels: [...labels],
        workspaces: [...workspaces],
        presets: [...presets],
        resources,
        maxConcurrentRuns: typeof info.maxConcurrentRuns === 'number' && Number.isFinite(info.maxConcurrentRuns)
            ? info.maxConcurrentRuns
            : null,
        activeRuns: typeof info.activeRuns === 'number' && Number.isFinite(info.activeRuns)
            ? info.activeRuns
            : null,
        availableRuns,
        saturated,
        queueBackpressured: info.queueBackpressured === true,
    };
}
function taskStatusView(state, task) {
    const unsatisfied = unsatisfiedTaskDependencies(state, task.id);
    const blockedReasons = unsatisfied.map((dependency) => ({
        dependency,
        status: state.tasks[dependency]?.status ?? 'missing',
    }));
    return {
        id: task.id,
        title: task.title,
        ...(task.description === undefined ? {} : { description: task.description }),
        status: task.status,
        dependencies: [...task.dependencies],
        unsatisfiedPrerequisites: [...unsatisfied],
        blockedReasons,
        ...(task.assignment === undefined ? {} : { assignment: { ...task.assignment } }),
        ...(task.dispatch === undefined
            ? {}
            : {
                dispatch: {
                    ...task.dispatch,
                    ...(task.dispatch.repo === undefined ? {} : { repo: { ...task.dispatch.repo } }),
                    ...(task.dispatch.resources === undefined
                        ? {}
                        : { resources: [...task.dispatch.resources] }),
                },
            }),
        ...(task.reservation === undefined
            ? {}
            : {
                reservation: {
                    ...task.reservation,
                    resources: [...task.reservation.resources],
                },
            }),
        attempts: task.attempts.map((attempt) => ({ ...attempt })),
        ...(task.attention === undefined ? {} : { attention: { ...task.attention } }),
        ...(task.result === undefined ? {} : { result: task.result }),
        createdAt: task.createdAt,
        updatedAt: task.updatedAt,
    };
}
/**
 * Runtime for the model-facing orchestration tools. All handlers resolve and
 * validate the bound lead caller, serialize state mutations, fence external
 * worker calls, and route board changes through the existing reducer via the
 * replicated lead service.
 */
export class OrchestrationTools {
    deps;
    toolList;
    lockTail = Promise.resolve();
    constructor(deps) {
        if (!isRecord(deps) || !isRecord(deps.lead) || !isRecord(deps.workers)) {
            throw new Error('OrchestrationTools requires lead and workers services');
        }
        if (typeof deps.workers.list !== 'function' || typeof deps.workers.get !== 'function') {
            throw new Error('OrchestrationTools requires workers.list and workers.get');
        }
        this.deps = deps;
        this.toolList = this.buildTools();
    }
    /** All model-facing orchestration tool definitions. */
    get definitions() {
        return this.toolList;
    }
    /** Register all tools against a DSH tools registry; returns a disposer. */
    register(registry) {
        if (!isRecord(registry) || typeof registry.register !== 'function') {
            throw new Error('OrchestrationTools requires a tools registry with register()');
        }
        const disposers = [];
        for (const definition of this.toolList) {
            const result = registry.register(definition);
            if (typeof result === 'function')
                disposers.push(result);
        }
        return () => {
            for (const dispose of disposers.splice(0))
                dispose();
        };
    }
    now() {
        return (this.deps.now ?? Date.now)();
    }
    newId() {
        return (this.deps.newId ?? randomUUID)();
    }
    async withLock(run) {
        const previous = this.lockTail;
        let release = () => { };
        this.lockTail = new Promise((resolveLock) => {
            release = resolveLock;
        });
        await previous;
        try {
            return await run();
        }
        finally {
            release();
        }
    }
    async resolveCaller(exec) {
        const sessionId = callerFromExec(exec);
        if (sessionId === undefined) {
            throw new OrchestrationToolError('unauthenticated', 'orchestration tools require an authenticated lead session');
        }
        let caller;
        try {
            caller = await this.deps.lead.resolveLeadCaller({ sessionId });
        }
        catch (error) {
            throw toToolError(error, 'not-bound-lead');
        }
        if (!isLeadCaller(caller)) {
            throw new OrchestrationToolError('not-bound-lead', 'caller session is not a bound lead session');
        }
        if (caller.sessionId !== sessionId) {
            throw new OrchestrationToolError('not-bound-lead', 'resolved lead caller does not match the calling session');
        }
        return {
            nodeId: caller.nodeId,
            sessionId: caller.sessionId,
            term: caller.term,
            epoch: caller.epoch,
        };
    }
    async assertAuthorized(caller) {
        if (this.deps.lead.assertLeadAuthority !== undefined) {
            try {
                await this.deps.lead.assertLeadAuthority(caller);
            }
            catch (error) {
                throw toToolError(error, 'not-bound-lead');
            }
        }
        let lease;
        try {
            lease = await this.deps.lead.leaseStatus();
        }
        catch (error) {
            throw toToolError(error, 'lease-unavailable');
        }
        if (!isRecord(lease)) {
            throw new OrchestrationToolError('lease-unavailable', 'leader lease status is unavailable');
        }
        if (lease.online === false) {
            throw new OrchestrationToolError('offline', 'leader node is offline for orchestration');
        }
        if (lease.quorum !== true) {
            throw new OrchestrationToolError('no-quorum', 'leader lease has no quorum');
        }
        if (lease.active !== true) {
            throw new OrchestrationToolError('no-active-lease', 'this node does not hold the active leader lease');
        }
        if (!isPositiveInteger(lease.term) || !isPositiveInteger(lease.epoch)) {
            throw new OrchestrationToolError('no-active-lease', 'leader lease has no active term and epoch');
        }
        if (lease.leaderNodeId !== null && lease.leaderNodeId !== caller.nodeId) {
            throw new OrchestrationToolError('not-leader', `leader lease belongs to node ${lease.leaderNodeId}`);
        }
        if (lease.term !== caller.term || lease.epoch !== caller.epoch) {
            throw new OrchestrationToolError('stale-leadership', `caller fence ${caller.term}/${caller.epoch} does not match lease ${lease.term}/${lease.epoch}`);
        }
        const state = this.deps.lead.boardState();
        const binding = state.leadBinding;
        if (binding === undefined) {
            throw new OrchestrationToolError('lead-not-bound', 'no lead session is bound to this term');
        }
        if (binding.term !== lease.term || binding.epoch !== lease.epoch) {
            throw new OrchestrationToolError('stale-leadership', 'replicated lead binding does not match the active leader lease');
        }
        if (binding.term !== caller.term || binding.epoch !== caller.epoch) {
            throw new OrchestrationToolError('stale-leadership', `caller fence ${caller.term}/${caller.epoch} is stale for the bound lead`);
        }
        if (binding.nodeId !== caller.nodeId || binding.sessionId !== caller.sessionId) {
            throw new OrchestrationToolError('not-bound-lead', 'only the bound lead session may use orchestration tools');
        }
    }
    async withAuthorizedMutation(exec, run) {
        const caller = await this.resolveCaller(exec);
        await this.assertAuthorized(caller);
        return await this.withLock(async () => {
            await this.assertAuthorized(caller);
            return jsonValue(await run(caller));
        });
    }
    async withAuthorizedRead(exec, run) {
        const caller = await this.resolveCaller(exec);
        await this.assertAuthorized(caller);
        const value = await run(caller);
        await this.assertAuthorized(caller);
        return jsonValue(value);
    }
    async applyCommand(caller, command) {
        let result;
        try {
            result = await this.deps.lead.applyBoardCommand(caller, command);
        }
        catch (error) {
            throw toToolError(error, 'board-failed');
        }
        if (!isRecord(result) || typeof result.ok !== 'boolean' || typeof result.code !== 'string') {
            throw new OrchestrationToolError('board-failed', 'board command result is invalid');
        }
        if (!result.ok)
            throw boardError(result);
        return result;
    }
    async applyCommandResult(caller, command) {
        try {
            return await this.deps.lead.applyBoardCommand(caller, command);
        }
        catch (error) {
            throw toToolError(error, 'board-failed');
        }
    }
    async callWorker(label, run) {
        try {
            return await run();
        }
        catch (error) {
            if (error instanceof OrchestrationToolError)
                throw error;
            throw new OrchestrationToolError('worker-unavailable', `${label} failed: ${messageOf(error)}`, { cause: error });
        }
    }
    async evaluateWorkers(constraints) {
        let listed;
        try {
            listed = await this.deps.workers.list();
        }
        catch (error) {
            throw new OrchestrationToolError('workers-unavailable', `worker placement query failed: ${messageOf(error)}`, { cause: error });
        }
        if (!Array.isArray(listed))
            listed = [];
        const seen = new Set();
        const evaluations = [];
        for (const info of listed) {
            if (!isRecord(info) || typeof info.nodeId !== 'string' || info.nodeId.trim() === '')
                continue;
            if (seen.has(info.nodeId))
                continue;
            seen.add(info.nodeId);
            evaluations.push(evaluateWorker(info, constraints));
        }
        const candidates = evaluations
            .filter((evaluation) => evaluation.eligible)
            .sort((left, right) => (right.availableRuns ?? 0) - (left.availableRuns ?? 0) ||
            left.nodeId.localeCompare(right.nodeId));
        return { evaluations, candidates };
    }
    buildTaskRequest(caller, taskId, attemptId, prompt, dispatch) {
        const hasWorkspaceId = dispatch.workspaceId !== undefined;
        const hasWorkspacePath = dispatch.workspacePath !== undefined;
        if (hasWorkspaceId === hasWorkspacePath) {
            throw invalid('starting a helper run requires exactly one of workspaceId or workspacePath');
        }
        return {
            taskId,
            attemptId,
            leaderNodeId: caller.nodeId,
            leadSessionId: caller.sessionId,
            ...(this.deps.leadIdentity === undefined
                ? {}
                : {
                    leadProfileId: this.deps.leadIdentity.profileId,
                    leadInstanceId: this.deps.leadIdentity.instanceId,
                }),
            term: caller.term,
            epoch: caller.epoch,
            prompt,
            ...(dispatch.workspaceId === undefined ? {} : { workspaceId: dispatch.workspaceId }),
            ...(dispatch.workspacePath === undefined ? {} : { workspacePath: dispatch.workspacePath }),
            ...(dispatch.repo === undefined ? {} : { repo: dispatch.repo }),
            ...(dispatch.agentPreset === undefined ? {} : { agentPreset: dispatch.agentPreset }),
            ...(dispatch.resources === undefined ? {} : { resources: dispatch.resources }),
            ...(dispatch.timeBudgetMs === undefined ? {} : { timeBudgetMs: dispatch.timeBudgetMs }),
            ...(dispatch.costBudget === undefined ? {} : { costBudget: dispatch.costBudget }),
        };
    }
    async cancelUnconfirmedAttempt(caller, worker, taskId, attemptId, requestId) {
        try {
            await worker.cancel({
                taskId,
                attemptId,
                leaderNodeId: caller.nodeId,
                term: caller.term,
                epoch: caller.epoch,
                requestId,
            });
        }
        catch {
            // Best-effort cleanup after a losing fence; the new leader reconciles the worker.
        }
    }
    async createTask(caller, input) {
        const state = this.deps.lead.boardState();
        const commandId = input.commandId ?? `cmd-${this.newId()}`;
        const taskId = input.taskId ?? `task-${this.newId()}`;
        const duplicate = state.commandResults[commandId] !== undefined;
        const command = {
            id: commandId,
            kind: 'task.create',
            taskId,
            title: input.title,
            ...(input.description === undefined ? {} : { description: input.description }),
            at: this.now(),
        };
        const result = await this.applyCommand(caller, command);
        const after = this.deps.lead.boardState();
        const task = after.tasks[taskId];
        return {
            ok: true,
            duplicate,
            taskId,
            task: task === undefined ? null : taskStatusView(after, task),
            command: result,
            revision: result.revision,
        };
    }
    async addDependency(caller, input) {
        const state = this.deps.lead.boardState();
        const commandId = input.commandId ?? `cmd-${this.newId()}`;
        const duplicate = state.commandResults[commandId] !== undefined;
        const command = {
            id: commandId,
            kind: 'task.edge.add',
            prerequisite: input.prerequisite,
            dependent: input.dependent,
            at: this.now(),
        };
        const result = await this.applyCommand(caller, command);
        const after = this.deps.lead.boardState();
        const task = after.tasks[input.dependent];
        return {
            ok: true,
            duplicate,
            prerequisite: input.prerequisite,
            dependent: input.dependent,
            task: task === undefined ? null : taskStatusView(after, task),
            command: result,
            revision: result.revision,
        };
    }
    async removeDependency(caller, input) {
        const state = this.deps.lead.boardState();
        const commandId = input.commandId ?? `cmd-${this.newId()}`;
        const duplicate = state.commandResults[commandId] !== undefined;
        const command = {
            id: commandId,
            kind: 'task.edge.remove',
            prerequisite: input.prerequisite,
            dependent: input.dependent,
            at: this.now(),
        };
        const result = await this.applyCommand(caller, command);
        const after = this.deps.lead.boardState();
        const task = after.tasks[input.dependent];
        return {
            ok: true,
            duplicate,
            prerequisite: input.prerequisite,
            dependent: input.dependent,
            task: task === undefined ? null : taskStatusView(after, task),
            command: result,
            revision: result.revision,
        };
    }
    async assignTask(caller, input) {
        const initial = this.deps.lead.boardState();
        const commandId = input.commandId ?? `cmd-${this.newId()}`;
        const prior = initial.commandResults[commandId];
        if (prior !== undefined) {
            if (!prior.ok)
                throw boardError(prior);
            const task = initial.tasks[input.taskId];
            return {
                ok: true,
                duplicate: true,
                taskId: input.taskId,
                task: task === undefined ? null : taskStatusView(initial, task),
                command: prior,
                revision: initial.revision,
            };
        }
        if (input.workerId === undefined && input.constraints === undefined) {
            throw invalid('assign requires workerId or constraints');
        }
        const task = initial.tasks[input.taskId];
        if (task === undefined) {
            throw new OrchestrationToolError('unknown-task', `task ${input.taskId} does not exist`);
        }
        const evaluation = await this.evaluateWorkers(input.constraints);
        let selected;
        if (input.workerId !== undefined) {
            selected = evaluation.evaluations.find((item) => item.nodeId === input.workerId);
            if (selected === undefined) {
                throw new OrchestrationToolError('unknown-worker', `worker ${input.workerId} is not in the placement directory`);
            }
            if (!selected.eligible) {
                throw new OrchestrationToolError(placementReasonCode(selected.reasons[0] ?? 'constraint-unsatisfied'), `worker ${selected.nodeId} is not eligible: ${selected.reasons.join(', ')}`);
            }
        }
        else {
            selected = evaluation.candidates[0];
            if (selected === undefined) {
                const details = evaluation.evaluations
                    .map((item) => `${item.nodeId}: ${item.reasons.join(', ') || 'unavailable'}`)
                    .join('; ');
                throw new OrchestrationToolError('no-eligible-worker', `no worker matches the placement constraints${details === '' ? '' : ` (${details})`}`);
            }
        }
        const attemptId = input.attemptId ??
            (input.commandId === undefined ? `attempt-${this.newId()}` : `attempt-${input.commandId}`);
        const agentPreset = input.agentPreset ?? input.constraints?.preset;
        const resources = input.resources ?? input.constraints?.resources;
        const workspaceId = input.workspaceId ??
            (input.workspacePath === undefined ? input.constraints?.workspace : undefined);
        const workspacePath = input.workspacePath;
        const dispatch = {
            ...(workspaceId === undefined ? {} : { workspaceId }),
            ...(workspacePath === undefined ? {} : { workspacePath }),
            ...(input.repo === undefined ? {} : { repo: input.repo }),
            ...(agentPreset === undefined ? {} : { agentPreset }),
            ...(resources === undefined ? {} : { resources }),
            ...(input.timeBudgetMs === undefined ? {} : { timeBudgetMs: input.timeBudgetMs }),
            ...(input.costBudget === undefined ? {} : { costBudget: input.costBudget }),
        };
        const assignCommand = {
            id: commandId,
            kind: 'task.assign',
            taskId: input.taskId,
            workerId: selected.nodeId,
            attemptId,
            ...(Object.keys(dispatch).length === 0 ? {} : { dispatch }),
            at: this.now(),
        };
        const dryRun = applyBoardReducer(initial, assignCommand);
        if (!dryRun.result.ok)
            throw boardError(dryRun.result);
        if (input.prompt === undefined) {
            await this.assertAuthorized(caller);
            const result = await this.applyCommand(caller, assignCommand);
            const after = this.deps.lead.boardState();
            const updated = after.tasks[input.taskId];
            return {
                ok: true,
                duplicate: false,
                taskId: input.taskId,
                workerId: selected.nodeId,
                attemptId,
                started: false,
                task: updated === undefined ? null : taskStatusView(after, updated),
                command: result,
                revision: result.revision,
            };
        }
        const request = this.buildTaskRequest(caller, input.taskId, attemptId, input.prompt, dispatch);
        const worker = this.deps.workers.get(selected.nodeId);
        if (worker === undefined) {
            throw new OrchestrationToolError('unknown-worker', `worker ${selected.nodeId} is unreachable`);
        }
        await this.assertAuthorized(caller);
        const admitted = await this.callWorker('worker admit', () => worker.admit(request));
        if (!admitted.accepted) {
            throw new OrchestrationToolError(admitted.code, admitted.message);
        }
        if (admitted.attempt.result !== undefined) {
            const reason = admitted.attempt.result.reason;
            throw new OrchestrationToolError(typeof reason === 'string' && reason.trim() !== '' ? reason : 'prompt-rejected', 'worker ended the attempt before it could start; the board was not assigned');
        }
        try {
            await this.assertAuthorized(caller);
        }
        catch (error) {
            await this.cancelUnconfirmedAttempt(caller, worker, input.taskId, attemptId, `${commandId}:rollback`);
            throw error;
        }
        try {
            await this.applyCommand(caller, assignCommand);
        }
        catch (error) {
            await this.cancelUnconfirmedAttempt(caller, worker, input.taskId, attemptId, `${commandId}:rollback`);
            throw error;
        }
        const startCommand = {
            id: `${commandId}:start`,
            kind: 'task.start',
            taskId: input.taskId,
            workerId: selected.nodeId,
            attemptId,
            term: caller.term,
            epoch: caller.epoch,
            at: this.now(),
        };
        try {
            await this.applyCommand(caller, startCommand);
        }
        catch (error) {
            await this.cancelUnconfirmedAttempt(caller, worker, input.taskId, attemptId, `${commandId}:start-rollback`);
            throw error;
        }
        const after = this.deps.lead.boardState();
        const updated = after.tasks[input.taskId];
        return {
            ok: true,
            duplicate: false,
            taskId: input.taskId,
            workerId: selected.nodeId,
            attemptId,
            started: true,
            helperSessionId: admitted.attempt.sessionId ?? null,
            task: updated === undefined ? null : taskStatusView(after, updated),
            revision: after.revision,
        };
    }
    async prompt(caller, input) {
        const state = this.deps.lead.boardState();
        const task = state.tasks[input.taskId];
        if (task === undefined) {
            throw new OrchestrationToolError('unknown-task', `task ${input.taskId} does not exist`);
        }
        if (input.commandId !== undefined) {
            const prior = state.commandResults[input.commandId];
            if (prior !== undefined) {
                if (!prior.ok)
                    throw boardError(prior);
                const assignment = task.assignment;
                return {
                    ok: true,
                    duplicate: true,
                    started: true,
                    taskId: input.taskId,
                    ...(assignment === undefined
                        ? {}
                        : { workerId: assignment.workerId, attemptId: assignment.attemptId }),
                    task: taskStatusView(state, task),
                    command: prior,
                    revision: state.revision,
                };
            }
        }
        if (task.status === 'assigned') {
            const assignment = task.assignment;
            if (assignment === undefined || task.attempts.length > 0) {
                throw new OrchestrationToolError('task-not-ready', `task ${input.taskId} is assigned but has no startable attempt`);
            }
            if (input.attemptId !== undefined && input.attemptId !== assignment.attemptId) {
                throw new OrchestrationToolError('stale-attempt', 'prompt start names another attempt than the board assignment');
            }
            const commandId = input.commandId ?? `cmd-${this.newId()}`;
            const saved = task.dispatch ?? {};
            // Board dispatch is authoritative; prompt fields only fill fields it lacks.
            const workspace = saved.workspaceId !== undefined || saved.workspacePath !== undefined
                ? {
                    ...(saved.workspaceId === undefined ? {} : { workspaceId: saved.workspaceId }),
                    ...(saved.workspacePath === undefined ? {} : { workspacePath: saved.workspacePath }),
                }
                : {
                    ...(input.workspaceId === undefined ? {} : { workspaceId: input.workspaceId }),
                    ...(input.workspacePath === undefined ? {} : { workspacePath: input.workspacePath }),
                };
            const dispatch = {
                ...(input.repo === undefined ? {} : { repo: input.repo }),
                ...(input.agentPreset === undefined ? {} : { agentPreset: input.agentPreset }),
                ...(input.resources === undefined ? {} : { resources: input.resources }),
                ...(input.timeBudgetMs === undefined ? {} : { timeBudgetMs: input.timeBudgetMs }),
                ...(input.costBudget === undefined ? {} : { costBudget: input.costBudget }),
                ...saved,
                ...workspace,
            };
            const request = this.buildTaskRequest(caller, input.taskId, assignment.attemptId, input.prompt, dispatch);
            const worker = this.deps.workers.get(assignment.workerId);
            if (worker === undefined) {
                throw new OrchestrationToolError('unknown-worker', `worker ${assignment.workerId} is unreachable`);
            }
            await this.assertAuthorized(caller);
            const admitted = await this.callWorker('worker admit', () => worker.admit(request));
            if (!admitted.accepted) {
                throw new OrchestrationToolError(admitted.code, admitted.message);
            }
            if (admitted.attempt.result !== undefined) {
                const reason = admitted.attempt.result.reason;
                throw new OrchestrationToolError(typeof reason === 'string' && reason.trim() !== '' ? reason : 'prompt-rejected', 'worker ended the attempt before it could start');
            }
            try {
                await this.assertAuthorized(caller);
            }
            catch (error) {
                await this.cancelUnconfirmedAttempt(caller, worker, input.taskId, assignment.attemptId, `${commandId}:rollback`);
                throw error;
            }
            const startCommand = {
                id: commandId,
                kind: 'task.start',
                taskId: input.taskId,
                workerId: assignment.workerId,
                attemptId: assignment.attemptId,
                term: caller.term,
                epoch: caller.epoch,
                at: this.now(),
            };
            try {
                const result = await this.applyCommand(caller, startCommand);
                const after = this.deps.lead.boardState();
                const updated = after.tasks[input.taskId];
                return {
                    ok: true,
                    duplicate: false,
                    started: true,
                    taskId: input.taskId,
                    workerId: assignment.workerId,
                    attemptId: assignment.attemptId,
                    helperSessionId: admitted.attempt.sessionId ?? null,
                    task: updated === undefined ? null : taskStatusView(after, updated),
                    command: result,
                    revision: result.revision,
                };
            }
            catch (error) {
                await this.cancelUnconfirmedAttempt(caller, worker, input.taskId, assignment.attemptId, `${commandId}:rollback`);
                throw error;
            }
        }
        if (task.status === 'waiting-human') {
            throw new OrchestrationToolError('attention-pending', 'task is waiting for a human decision; the lead model cannot answer, approve or bypass attention');
        }
        if (task.status !== 'running') {
            if (task.status === 'blocked' || task.status === 'accepted') {
                throw new OrchestrationToolError('task-not-ready', `task ${input.taskId} is ${task.status}; assign it before sending a prompt`);
            }
            if (task.status === 'unknown') {
                throw new OrchestrationToolError('task-unknown', 'task outcome is unknown; reconcile it before sending another prompt');
            }
            throw new OrchestrationToolError('task-terminal', `task ${input.taskId} is already ${task.status}`);
        }
        const assignment = task.assignment;
        if (assignment === undefined) {
            throw new OrchestrationToolError('stale-attempt', 'running task has no active assignment');
        }
        if (input.attemptId !== undefined && input.attemptId !== assignment.attemptId) {
            throw new OrchestrationToolError('stale-attempt', 'follow-up names another attempt');
        }
        const recordedAttempt = task.attempts.find((attempt) => attempt.attemptId === assignment.attemptId);
        if (recordedAttempt === undefined) {
            throw new OrchestrationToolError('stale-attempt', 'running task has no recorded attempt');
        }
        const worker = this.deps.workers.get(assignment.workerId);
        if (worker === undefined) {
            throw new OrchestrationToolError('unknown-worker', `worker ${assignment.workerId} is unreachable`);
        }
        const requestId = input.requestId ?? input.commandId ?? `followup-${this.newId()}`;
        await this.assertAuthorized(caller);
        const result = await this.callWorker('worker follow-up', () => worker.followUp({
            taskId: input.taskId,
            attemptId: assignment.attemptId,
            leaderNodeId: caller.nodeId,
            term: caller.term,
            epoch: caller.epoch,
            requestId,
            prompt: input.prompt,
        }));
        if (!result.ok)
            throw new OrchestrationToolError(result.code, result.message);
        await this.assertAuthorized(caller);
        const after = this.deps.lead.boardState();
        const updated = after.tasks[input.taskId];
        return {
            ok: true,
            delivered: true,
            followUp: true,
            taskId: input.taskId,
            workerId: assignment.workerId,
            attemptId: assignment.attemptId,
            requestId,
            helperSessionId: result.attempt.sessionId ?? null,
            task: updated === undefined ? null : taskStatusView(after, updated),
            revision: after.revision,
        };
    }
    async stop(caller, input) {
        const state = this.deps.lead.boardState();
        const task = state.tasks[input.taskId];
        if (task === undefined) {
            throw new OrchestrationToolError('unknown-task', `task ${input.taskId} does not exist`);
        }
        if (task.status === 'stopped') {
            return {
                ok: true,
                duplicate: true,
                stopped: true,
                taskId: input.taskId,
                task: taskStatusView(state, task),
                revision: state.revision,
            };
        }
        if (task.status === 'done') {
            throw new OrchestrationToolError('task-terminal', `task ${input.taskId} is already done`);
        }
        const commandId = input.commandId ?? `cmd-${this.newId()}`;
        const prior = state.commandResults[commandId];
        if (prior !== undefined) {
            if (!prior.ok)
                throw boardError(prior);
            return {
                ok: true,
                duplicate: true,
                stopped: true,
                taskId: input.taskId,
                task: taskStatusView(state, task),
                command: prior,
                revision: state.revision,
            };
        }
        if (task.status === 'unknown') {
            throw new OrchestrationToolError('task-unknown', 'task outcome is unknown; reconcile it instead of stopping blindly');
        }
        if (task.status === 'running' || task.status === 'waiting-human') {
            const assignment = task.assignment;
            if (assignment === undefined) {
                throw new OrchestrationToolError('stale-attempt', 'active task has no assigned attempt');
            }
            if (input.attemptId !== undefined && input.attemptId !== assignment.attemptId) {
                throw new OrchestrationToolError('stale-attempt', 'stop names another attempt');
            }
            const recordedAttempt = task.attempts.find((attempt) => attempt.attemptId === assignment.attemptId);
            if (recordedAttempt === undefined) {
                throw new OrchestrationToolError('stale-attempt', 'active task has no recorded attempt');
            }
            const worker = this.deps.workers.get(assignment.workerId);
            if (worker === undefined) {
                throw new OrchestrationToolError('unknown-worker', `worker ${assignment.workerId} is unreachable`);
            }
            await this.assertAuthorized(caller);
            const cancelled = await this.callWorker('worker cancel', () => worker.cancel({
                taskId: input.taskId,
                attemptId: assignment.attemptId,
                leaderNodeId: caller.nodeId,
                term: caller.term,
                epoch: caller.epoch,
                requestId: input.requestId ?? `${commandId}:stop`,
            }));
            if (!cancelled.acknowledged || !cancelled.stopped) {
                throw new OrchestrationToolError(cancelled.code ?? 'stop-not-confirmed', cancelled.message ??
                    'worker did not acknowledge the stop; the task remains active until confirmed');
            }
            await this.assertAuthorized(caller);
            const result = await this.applyCommand(caller, {
                id: commandId,
                kind: 'task.stop',
                taskId: input.taskId,
                attemptId: assignment.attemptId,
                at: this.now(),
            });
            const after = this.deps.lead.boardState();
            const updated = after.tasks[input.taskId];
            return {
                ok: true,
                duplicate: false,
                stopped: true,
                acknowledged: true,
                taskId: input.taskId,
                workerId: assignment.workerId,
                attemptId: assignment.attemptId,
                task: updated === undefined ? null : taskStatusView(after, updated),
                command: result,
                revision: result.revision,
            };
        }
        if (task.status === 'blocked' || task.status === 'accepted' || task.status === 'assigned') {
            if (input.attemptId !== undefined &&
                task.assignment !== undefined &&
                input.attemptId !== task.assignment.attemptId) {
                throw new OrchestrationToolError('stale-attempt', 'stop names another attempt');
            }
            await this.assertAuthorized(caller);
            const result = await this.applyCommand(caller, {
                id: commandId,
                kind: 'task.stop',
                taskId: input.taskId,
                ...(task.assignment === undefined ? {} : { attemptId: task.assignment.attemptId }),
                at: this.now(),
            });
            const after = this.deps.lead.boardState();
            const updated = after.tasks[input.taskId];
            return {
                ok: true,
                duplicate: false,
                stopped: true,
                acknowledged: false,
                taskId: input.taskId,
                task: updated === undefined ? null : taskStatusView(after, updated),
                command: result,
                revision: result.revision,
            };
        }
        throw new OrchestrationToolError('task-terminal', `task ${input.taskId} cannot be stopped from ${task.status}`);
    }
    async acknowledgeEvent(caller, worker, eventId, warnings) {
        if (worker.acknowledgeEvent === undefined)
            return;
        await this.assertAuthorized(caller);
        try {
            await worker.acknowledgeEvent(eventId);
        }
        catch (error) {
            warnings.push(`failed to acknowledge event ${eventId}: ${messageOf(error)}`);
        }
    }
    eventCommandId(workerId, eventId, suffix) {
        return `worker-event:${workerId}:${eventId}:${suffix}`;
    }
    async syncWorkerEvents(caller, taskFilter) {
        const events = [];
        const attention = new Map();
        const warnings = [];
        let listed;
        try {
            listed = await this.deps.workers.list();
        }
        catch (error) {
            warnings.push(`worker list failed: ${messageOf(error)}`);
            return { events, attention, warnings };
        }
        if (!Array.isArray(listed))
            listed = [];
        const seen = new Set();
        for (const info of listed) {
            if (!isRecord(info) || typeof info.nodeId !== 'string' || info.nodeId.trim() === '')
                continue;
            if (seen.has(info.nodeId))
                continue;
            seen.add(info.nodeId);
            const worker = this.deps.workers.get(info.nodeId);
            if (worker?.pendingEvents === undefined)
                continue;
            let pending;
            try {
                pending = await worker.pendingEvents();
            }
            catch (error) {
                warnings.push(`worker ${info.nodeId} pending events failed: ${messageOf(error)}`);
                continue;
            }
            if (!Array.isArray(pending))
                continue;
            const ordered = [...pending].sort((left, right) => left.seq - right.seq || left.id.localeCompare(right.id));
            for (const event of ordered) {
                if (taskFilter !== undefined && event.taskId !== taskFilter)
                    continue;
                await this.assertAuthorized(caller);
                const summary = await this.ingestEvent(caller, info.nodeId, worker, event, attention, warnings);
                if (summary !== undefined && events.length < MAX_WAIT_EVENTS)
                    events.push(summary);
            }
        }
        return { events, attention, warnings };
    }
    async ingestEvent(caller, workerId, worker, event, attention, warnings) {
        const base = {
            workerId,
            eventId: event.id,
            taskId: event.taskId,
            kind: event.kind,
        };
        if (event.kind === 'progress') {
            await this.acknowledgeEvent(caller, worker, event.id, warnings);
            return { ...base, action: 'progress-acknowledged' };
        }
        const state = this.deps.lead.boardState();
        if (event.kind === 'attention') {
            return await this.ingestAttentionEvent(caller, workerId, worker, event, state, attention, warnings, base);
        }
        if (event.kind === 'terminal') {
            return await this.ingestTerminalEvent(caller, workerId, worker, event, state, warnings, base);
        }
        return { ...base, action: 'ignored-unknown-kind' };
    }
    async ingestAttentionEvent(caller, workerId, worker, event, state, attention, warnings, base) {
        const payload = isRecord(event.payload) ? event.payload : undefined;
        if (payload === undefined ||
            typeof payload.interactionId !== 'string' ||
            payload.interactionId.trim() === '') {
            return { ...base, action: 'ignored-invalid' };
        }
        const interactionId = payload.interactionId;
        const interaction = isRecord(payload.interaction) ? payload.interaction : undefined;
        const interactionStatus = interaction !== undefined &&
            (interaction.status === 'pending' ||
                interaction.status === 'answered' ||
                interaction.status === 'expired' ||
                interaction.status === 'closed')
            ? interaction.status
            : 'pending';
        const kind = payload.kind === 'question' || payload.kind === 'approval' ? payload.kind : undefined;
        const attemptId = typeof payload.attemptId === 'string' && payload.attemptId.trim() !== ''
            ? payload.attemptId
            : undefined;
        const expiresAt = typeof payload.expiresAt === 'number' && Number.isFinite(payload.expiresAt)
            ? payload.expiresAt
            : undefined;
        attention.set(`${event.taskId}:${interactionId}`, {
            taskId: event.taskId,
            interactionId,
            ...(attemptId === undefined ? {} : { attemptId }),
            ...(kind === undefined ? {} : { kind }),
            ...(expiresAt === undefined ? {} : { expiresAt }),
            decisionState: interactionStatus,
        });
        const task = state.tasks[event.taskId];
        if (task === undefined)
            return { ...base, action: 'ignored-unknown-task' };
        if (attemptId !== undefined &&
            task.assignment !== undefined &&
            (task.assignment.attemptId !== attemptId || task.assignment.workerId !== workerId)) {
            await this.acknowledgeEvent(caller, worker, event.id, warnings);
            return { ...base, action: 'stale-attempt' };
        }
        if (interactionStatus === 'pending') {
            if (task.status === 'running') {
                if (task.attention?.id === interactionId) {
                    return { ...base, action: 'attention-pending' };
                }
                const result = await this.applyCommandResult(caller, {
                    id: this.eventCommandId(workerId, event.id, 'attention'),
                    kind: 'task.attention',
                    taskId: event.taskId,
                    attentionId: interactionId,
                    at: this.now(),
                });
                if (result.ok)
                    return { ...base, action: 'attention-opened' };
                return { ...base, action: 'refused', detail: result.code };
            }
            if (task.status === 'waiting-human') {
                if (task.attention?.id === interactionId) {
                    return { ...base, action: 'attention-pending' };
                }
                return { ...base, action: 'attention-conflict' };
            }
            return { ...base, action: 'attention-deferred' };
        }
        if (task.status === 'waiting-human') {
            if (task.attention?.id !== interactionId) {
                return { ...base, action: 'attention-conflict' };
            }
            const result = await this.applyCommandResult(caller, {
                id: this.eventCommandId(workerId, event.id, 'resume'),
                kind: 'task.resume',
                taskId: event.taskId,
                attentionId: interactionId,
                at: this.now(),
            });
            if (!result.ok)
                return { ...base, action: 'refused', detail: result.code };
            await this.acknowledgeEvent(caller, worker, event.id, warnings);
            return { ...base, action: 'attention-resolved' };
        }
        await this.acknowledgeEvent(caller, worker, event.id, warnings);
        return { ...base, action: 'attention-resolved' };
    }
    async ingestTerminalEvent(caller, workerId, worker, event, state, warnings, base) {
        const payload = isRecord(event.payload) ? event.payload : undefined;
        if (payload === undefined ||
            payload.taskId !== event.taskId ||
            typeof payload.attemptId !== 'string' ||
            payload.attemptId.trim() === '' ||
            !isPositiveInteger(payload.term) ||
            !isPositiveInteger(payload.epoch) ||
            (payload.outcome !== 'done' && payload.outcome !== 'stopped')) {
            return { ...base, action: 'ignored-invalid' };
        }
        const attemptId = payload.attemptId;
        const outcome = payload.outcome;
        const resultRecord = isRecord(payload.result) ? payload.result : undefined;
        const reference = workerResultReference(resultRecord, payload.reference);
        const task = state.tasks[event.taskId];
        if (task === undefined)
            return { ...base, action: 'ignored-unknown-task' };
        if (task.status === 'done' || task.status === 'stopped') {
            if (task.result?.attemptId === attemptId && task.result.outcome === outcome) {
                await this.acknowledgeEvent(caller, worker, event.id, warnings);
                return { ...base, action: 'duplicate-terminal' };
            }
            await this.acknowledgeEvent(caller, worker, event.id, warnings);
            return { ...base, action: 'stale-attempt' };
        }
        if (task.assignment === undefined ||
            task.assignment.attemptId !== attemptId ||
            task.assignment.workerId !== workerId) {
            await this.acknowledgeEvent(caller, worker, event.id, warnings);
            return { ...base, action: 'stale-attempt' };
        }
        if (task.status === 'unknown') {
            return { ...base, action: 'deferred-unknown' };
        }
        if (task.status !== 'running' && task.status !== 'waiting-human') {
            return { ...base, action: 'deferred-not-started' };
        }
        const boardAttempt = task.attempts.find((attempt) => attempt.attemptId === attemptId);
        if (boardAttempt === undefined ||
            boardAttempt.workerId !== workerId ||
            boardAttempt.term !== payload.term ||
            boardAttempt.epoch !== payload.epoch) {
            await this.acknowledgeEvent(caller, worker, event.id, warnings);
            return { ...base, action: 'stale-attempt' };
        }
        if (outcome === 'done') {
            const result = await this.applyCommandResult(caller, {
                id: this.eventCommandId(workerId, event.id, 'complete'),
                kind: 'task.complete',
                taskId: event.taskId,
                attemptId,
                term: payload.term,
                epoch: payload.epoch,
                resultRef: reference,
                at: this.now(),
            });
            if (!result.ok)
                return { ...base, action: 'refused', detail: result.code };
            await this.acknowledgeEvent(caller, worker, event.id, warnings);
            return { ...base, action: 'task-completed' };
        }
        const result = await this.applyCommandResult(caller, {
            id: this.eventCommandId(workerId, event.id, 'stop'),
            kind: 'task.stop',
            taskId: event.taskId,
            attemptId,
            at: this.now(),
        });
        if (!result.ok)
            return { ...base, action: 'refused', detail: result.code };
        await this.acknowledgeEvent(caller, worker, event.id, warnings);
        return { ...base, action: 'task-stopped' };
    }
    collectAttention(state, details, taskFilter) {
        const items = [];
        const tasks = Object.values(state.tasks).sort((left, right) => left.id.localeCompare(right.id));
        for (const task of tasks) {
            if (taskFilter !== undefined && task.id !== taskFilter)
                continue;
            if (task.attention === undefined && task.status !== 'waiting-human')
                continue;
            const attentionId = task.attention?.id ?? null;
            const info = attentionId === null ? undefined : details.get(`${task.id}:${attentionId}`);
            items.push({
                taskId: task.id,
                attentionId,
                openedAt: task.attention?.openedAt ?? null,
                status: 'waiting-human',
                ...(info?.kind === undefined ? {} : { kind: info.kind }),
                ...(info?.attemptId === undefined ? {} : { attemptId: info.attemptId }),
                ...(info?.expiresAt === undefined ? {} : { expiresAt: info.expiresAt }),
                ...(info?.decisionState === undefined ? {} : { decisionState: info.decisionState }),
            });
        }
        return items;
    }
    countsOf(state) {
        const counts = {
            blocked: 0,
            accepted: 0,
            assigned: 0,
            running: 0,
            'waiting-human': 0,
            done: 0,
            stopped: 0,
            unknown: 0,
        };
        for (const task of Object.values(state.tasks))
            counts[task.status] += 1;
        return counts;
    }
    async status(caller, taskId) {
        const initial = this.deps.lead.boardState();
        if (taskId !== undefined && initial.tasks[taskId] === undefined) {
            throw new OrchestrationToolError('unknown-task', `task ${taskId} does not exist`);
        }
        const sync = await this.syncWorkerEvents(caller, taskId);
        const state = this.deps.lead.boardState();
        const tasks = Object.values(state.tasks)
            .filter((task) => taskId === undefined || task.id === taskId)
            .sort((left, right) => left.id.localeCompare(right.id))
            .map((task) => taskStatusView(state, task));
        const attention = this.collectAttention(state, sync.attention, taskId);
        return {
            ok: true,
            role: 'lead',
            boundLead: {
                nodeId: caller.nodeId,
                sessionId: caller.sessionId,
                term: caller.term,
                epoch: caller.epoch,
            },
            revision: state.revision,
            counts: this.countsOf(state),
            tasks,
            attention,
            events: sync.events,
            warnings: sync.warnings,
        };
    }
    async summary(caller) {
        const sync = await this.syncWorkerEvents(caller);
        const state = this.deps.lead.boardState();
        const tasks = Object.values(state.tasks)
            .sort((left, right) => left.id.localeCompare(right.id))
            .map((task) => {
            const view = taskStatusView(state, task);
            return {
                id: view.id,
                title: view.title,
                status: view.status,
                dependencies: view.dependencies,
                unsatisfiedPrerequisites: view.unsatisfiedPrerequisites,
                blockedReasons: view.blockedReasons,
                ...(view.assignment === undefined
                    ? {}
                    : {
                        workerId: view.assignment.workerId,
                        attemptId: view.assignment.attemptId,
                    }),
                ...(view.dispatch === undefined ? {} : { dispatch: view.dispatch }),
                ...(view.reservation === undefined ? {} : { reservation: view.reservation }),
                ...(view.attention === undefined ? {} : { attention: view.attention }),
                ...(view.result === undefined ? {} : { result: view.result }),
                updatedAt: view.updatedAt,
            };
        });
        return {
            ok: true,
            role: 'lead',
            boundLead: {
                nodeId: caller.nodeId,
                sessionId: caller.sessionId,
                term: caller.term,
                epoch: caller.epoch,
            },
            revision: state.revision,
            counts: this.countsOf(state),
            tasks,
            attention: this.collectAttention(state, sync.attention),
            events: sync.events,
            warnings: sync.warnings,
        };
    }
    async placement(taskId, constraints) {
        const state = this.deps.lead.boardState();
        let taskInfo;
        if (taskId !== undefined) {
            const task = state.tasks[taskId];
            if (task === undefined) {
                throw new OrchestrationToolError('unknown-task', `task ${taskId} does not exist`);
            }
            const view = taskStatusView(state, task);
            taskInfo = {
                id: view.id,
                status: view.status,
                dependencies: view.dependencies,
                unsatisfiedPrerequisites: view.unsatisfiedPrerequisites,
                blockedReasons: view.blockedReasons,
                assignable: view.status === 'accepted' && view.unsatisfiedPrerequisites.length === 0,
                ...(view.dispatch === undefined ? {} : { dispatch: view.dispatch }),
                ...(view.reservation === undefined ? {} : { reservation: view.reservation }),
            };
        }
        const evaluation = await this.evaluateWorkers(constraints);
        const workers = [...evaluation.evaluations].sort((left, right) => left.nodeId.localeCompare(right.nodeId));
        return {
            ok: true,
            revision: state.revision,
            ...(taskInfo === undefined ? {} : { task: taskInfo }),
            constraints: constraints ?? null,
            workers,
            candidates: evaluation.candidates,
        };
    }
    async reconcile(caller, input) {
        const state = this.deps.lead.boardState();
        const task = state.tasks[input.taskId];
        if (task === undefined) {
            throw new OrchestrationToolError('unknown-task', `task ${input.taskId} does not exist`);
        }
        const baseId = input.commandId ?? `cmd-${this.newId()}`;
        const prior = state.commandResults[baseId];
        if (prior !== undefined) {
            if (!prior.ok)
                throw boardError(prior);
            return {
                ok: true,
                duplicate: true,
                taskId: input.taskId,
                task: taskStatusView(state, task),
                command: prior,
                revision: state.revision,
            };
        }
        if (task.status === 'done' || task.status === 'stopped') {
            return {
                ok: true,
                alreadyTerminal: true,
                taskId: input.taskId,
                task: taskStatusView(state, task),
                revision: state.revision,
            };
        }
        if (task.status !== 'unknown' && task.status !== 'running' && task.status !== 'waiting-human') {
            throw new OrchestrationToolError('task-not-active', `task ${input.taskId} is ${task.status}; there is no in-flight attempt to reconcile`);
        }
        const assignment = task.assignment;
        if (assignment === undefined) {
            throw new OrchestrationToolError('stale-attempt', 'task has no active attempt to reconcile');
        }
        const boardAttempt = task.attempts.find((attempt) => attempt.attemptId === assignment.attemptId);
        if (boardAttempt === undefined) {
            throw new OrchestrationToolError('stale-attempt', 'task has no recorded attempt to reconcile');
        }
        const worker = this.deps.workers.get(assignment.workerId);
        if (worker === undefined) {
            throw new OrchestrationToolError('unknown-worker', `worker ${assignment.workerId} is unreachable`);
        }
        await this.assertAuthorized(caller);
        const observed = await this.callWorker('worker reconcile', () => worker.reconcile({
            taskId: input.taskId,
            leaderNodeId: caller.nodeId,
            term: caller.term,
            epoch: caller.epoch,
        }));
        if (!observed.ok)
            throw new OrchestrationToolError(observed.code, observed.message);
        if (observed.attempt !== undefined) {
            if (observed.attempt.taskId !== input.taskId ||
                observed.attempt.attemptId !== boardAttempt.attemptId ||
                observed.attempt.term !== boardAttempt.term ||
                observed.attempt.epoch !== boardAttempt.epoch ||
                observed.attempt.nodeId !== assignment.workerId) {
                throw new OrchestrationToolError('stale-attempt', 'worker reported a different attempt or leadership fence than the board');
            }
        }
        const outcomeResult = observed.result ?? observed.attempt?.result;
        if (outcomeResult !== undefined) {
            if (outcomeResult.taskId !== input.taskId ||
                outcomeResult.attemptId !== boardAttempt.attemptId ||
                outcomeResult.term !== boardAttempt.term ||
                outcomeResult.epoch !== boardAttempt.epoch) {
                throw new OrchestrationToolError('stale-attempt', 'worker result does not match the recorded attempt fence');
            }
        }
        await this.assertAuthorized(caller);
        const outcome = outcomeResult?.outcome;
        const reference = attemptResultReference(outcomeResult);
        if (outcome === 'done' || outcome === 'stopped') {
            if (task.status === 'running' || task.status === 'waiting-human') {
                await this.applyCommand(caller, {
                    id: `${baseId}:unknown`,
                    kind: 'task.unknown',
                    taskId: input.taskId,
                    attemptId: boardAttempt.attemptId,
                    at: this.now(),
                });
            }
            const command = outcome === 'done'
                ? {
                    id: baseId,
                    kind: 'task.reconcile',
                    taskId: input.taskId,
                    attemptId: boardAttempt.attemptId,
                    term: boardAttempt.term,
                    epoch: boardAttempt.epoch,
                    outcome: 'done',
                    ...(reference === undefined ? {} : { resultRef: reference }),
                    at: this.now(),
                }
                : {
                    id: baseId,
                    kind: 'task.reconcile',
                    taskId: input.taskId,
                    attemptId: boardAttempt.attemptId,
                    term: boardAttempt.term,
                    epoch: boardAttempt.epoch,
                    outcome: 'stopped',
                    at: this.now(),
                };
            const result = await this.applyCommand(caller, command);
            const after = this.deps.lead.boardState();
            const updated = after.tasks[input.taskId];
            return {
                ok: true,
                duplicate: false,
                reconciled: true,
                outcome,
                observedRun: observed.observedRun ?? null,
                taskId: input.taskId,
                workerId: assignment.workerId,
                attemptId: boardAttempt.attemptId,
                task: updated === undefined ? null : taskStatusView(after, updated),
                command: result,
                revision: result.revision,
            };
        }
        if (observed.observedRun === 'running') {
            if (task.status === 'unknown') {
                const result = await this.applyCommand(caller, {
                    id: baseId,
                    kind: 'task.reconcile',
                    taskId: input.taskId,
                    attemptId: boardAttempt.attemptId,
                    term: boardAttempt.term,
                    epoch: boardAttempt.epoch,
                    outcome: 'running',
                    at: this.now(),
                });
                const after = this.deps.lead.boardState();
                const updated = after.tasks[input.taskId];
                return {
                    ok: true,
                    duplicate: false,
                    reconciled: true,
                    outcome: 'running',
                    observedRun: 'running',
                    taskId: input.taskId,
                    workerId: assignment.workerId,
                    attemptId: boardAttempt.attemptId,
                    task: updated === undefined ? null : taskStatusView(after, updated),
                    command: result,
                    revision: result.revision,
                };
            }
            return {
                ok: true,
                duplicate: false,
                reconciled: false,
                outcome: 'running',
                observedRun: 'running',
                taskId: input.taskId,
                workerId: assignment.workerId,
                attemptId: boardAttempt.attemptId,
                task: taskStatusView(this.deps.lead.boardState(), task),
                revision: this.deps.lead.boardState().revision,
            };
        }
        const observedRun = observed.observedRun ?? 'unknown';
        if (task.status === 'running' || task.status === 'waiting-human') {
            const result = await this.applyCommand(caller, {
                id: `${baseId}:unknown`,
                kind: 'task.unknown',
                taskId: input.taskId,
                attemptId: boardAttempt.attemptId,
                at: this.now(),
            });
            const after = this.deps.lead.boardState();
            const updated = after.tasks[input.taskId];
            return {
                ok: true,
                duplicate: false,
                reconciled: true,
                outcome: 'unknown',
                observedRun,
                taskId: input.taskId,
                workerId: assignment.workerId,
                attemptId: boardAttempt.attemptId,
                task: updated === undefined ? null : taskStatusView(after, updated),
                command: result,
                revision: result.revision,
            };
        }
        return {
            ok: true,
            duplicate: false,
            reconciled: false,
            outcome: 'unknown',
            observedRun,
            taskId: input.taskId,
            workerId: assignment.workerId,
            attemptId: boardAttempt.attemptId,
            task: taskStatusView(this.deps.lead.boardState(), task),
            revision: this.deps.lead.boardState().revision,
        };
    }
    async waitForEvents(exec, input) {
        const caller = await this.resolveCaller(exec);
        await this.assertAuthorized(caller);
        const timeoutMs = input.timeoutMs ?? this.deps.defaultWaitMs ?? DEFAULT_WAIT_MS;
        const maxWaitMs = this.deps.maxWaitMs ?? MAX_WAIT_MS;
        if (timeoutMs > maxWaitMs)
            throw invalid(`timeoutMs is limited to ${maxWaitMs}`);
        const pollMs = input.pollMs ?? this.deps.defaultPollMs ?? DEFAULT_POLL_MS;
        if (!isPositiveInteger(pollMs))
            throw invalid('pollMs must be a positive integer');
        if (input.taskId !== undefined) {
            const state = this.deps.lead.boardState();
            if (state.tasks[input.taskId] === undefined) {
                throw new OrchestrationToolError('unknown-task', `task ${input.taskId} does not exist`);
            }
        }
        const startRevision = this.deps.lead.boardState().revision;
        const deadline = this.now() + timeoutMs;
        const events = [];
        const seenEvents = new Set();
        const attention = new Map();
        const warnings = [];
        const seenWarnings = new Set();
        const sleep = this.deps.sleep ?? defaultSleep;
        let timedOut = false;
        for (;;) {
            if (exec.signal?.aborted === true) {
                throw new OrchestrationToolError('aborted', 'orchestration wait was aborted');
            }
            const sync = await this.withLock(async () => {
                await this.assertAuthorized(caller);
                const result = await this.syncWorkerEvents(caller, input.taskId);
                const state = this.deps.lead.boardState();
                return { result, revision: state.revision };
            });
            for (const event of sync.result.events) {
                const key = `${event.workerId}:${event.eventId}:${event.action}:${event.detail ?? ''}`;
                if (seenEvents.has(key) || events.length >= MAX_WAIT_EVENTS)
                    continue;
                seenEvents.add(key);
                events.push(event);
            }
            for (const [key, info] of sync.result.attention)
                attention.set(key, info);
            for (const warning of sync.result.warnings) {
                if (seenWarnings.has(warning))
                    continue;
                seenWarnings.add(warning);
                warnings.push(warning);
            }
            const state = this.deps.lead.boardState();
            if (state.revision !== startRevision) {
                const updatedTask = input.taskId === undefined ? undefined : state.tasks[input.taskId];
                const tasks = Object.values(state.tasks)
                    .filter((task) => input.taskId === undefined || task.id === input.taskId)
                    .sort((left, right) => left.id.localeCompare(right.id))
                    .map((task) => taskStatusView(state, task));
                return {
                    ok: true,
                    changed: true,
                    timedOut: false,
                    revision: state.revision,
                    tasks,
                    events,
                    attention: this.collectAttention(state, attention, input.taskId),
                    warnings,
                    ...(updatedTask === undefined ? {} : { task: taskStatusView(state, updatedTask) }),
                };
            }
            const remaining = deadline - this.now();
            if (remaining <= 0) {
                timedOut = true;
                break;
            }
            await sleep(Math.min(pollMs, remaining), exec.signal);
        }
        const state = this.deps.lead.boardState();
        const updatedTask = input.taskId === undefined ? undefined : state.tasks[input.taskId];
        const tasks = Object.values(state.tasks)
            .filter((task) => input.taskId === undefined || task.id === input.taskId)
            .sort((left, right) => left.id.localeCompare(right.id))
            .map((task) => taskStatusView(state, task));
        return {
            ok: true,
            changed: false,
            timedOut,
            revision: state.revision,
            tasks,
            events,
            attention: this.collectAttention(state, attention, input.taskId),
            warnings,
            ...(updatedTask === undefined ? {} : { task: taskStatusView(state, updatedTask) }),
        };
    }
    buildTools() {
        const definitions = [
            {
                name: 'remote_agents_create_task',
                description: 'Create a task on the replicated remote-agents board. Only the bound lead session with the active leader lease may call orchestration tools; other sessions, helpers, stale terms, offline and no-quorum calls are refused. A created task is accepted, never assigned or started automatically; assign it explicitly after prerequisites are done.',
                parameters: {
                    type: 'object',
                    properties: {
                        commandId: {
                            type: 'string',
                            description: 'Optional stable command id for idempotent retries.',
                        },
                        taskId: {
                            type: 'string',
                            description: 'Optional task id; generated when omitted.',
                        },
                        title: { type: 'string', description: 'Short task title.' },
                        description: {
                            type: 'string',
                            description: 'Optional task summary; helper transcripts are never stored on the board.',
                        },
                    },
                    required: ['title'],
                    additionalProperties: false,
                },
                output: JSON_OUTPUT,
                execute: async (args, exec) => await this.withAuthorizedMutation(exec, async (caller) => {
                    const record = argumentsRecord(args);
                    rejectUnknown(record, ['commandId', 'taskId', 'title', 'description']);
                    return await this.createTask(caller, {
                        ...optionalField('commandId', optionalText(record, 'commandId')),
                        ...optionalField('taskId', optionalText(record, 'taskId')),
                        title: requiredText(record, 'title'),
                        ...optionalField('description', optionalText(record, 'description')),
                    });
                }),
            },
            {
                name: 'remote_agents_add_dependency',
                description: 'Add a dependency edge so the dependent task stays blocked until the prerequisite task is done. Self, unknown and cyclic edges, and edges into running or done tasks, are rejected by the board reducer. A stopped or unknown prerequisite keeps dependents blocked until it is reconciled or the edge is removed.',
                parameters: {
                    type: 'object',
                    properties: {
                        commandId: {
                            type: 'string',
                            description: 'Optional stable command id for idempotent retries.',
                        },
                        prerequisite: { type: 'string', description: 'Task id that must finish first.' },
                        dependent: { type: 'string', description: 'Task id that waits for the prerequisite.' },
                    },
                    required: ['prerequisite', 'dependent'],
                    additionalProperties: false,
                },
                output: JSON_OUTPUT,
                execute: async (args, exec) => await this.withAuthorizedMutation(exec, async (caller) => {
                    const record = argumentsRecord(args);
                    rejectUnknown(record, ['commandId', 'prerequisite', 'dependent']);
                    return await this.addDependency(caller, {
                        ...optionalField('commandId', optionalText(record, 'commandId')),
                        prerequisite: requiredText(record, 'prerequisite'),
                        dependent: requiredText(record, 'dependent'),
                    });
                }),
            },
            {
                name: 'remote_agents_remove_dependency',
                description: 'Remove an existing dependency edge, which can unblock the dependent task when its remaining prerequisites are done. Unknown tasks and missing edges are refused.',
                parameters: {
                    type: 'object',
                    properties: {
                        commandId: {
                            type: 'string',
                            description: 'Optional stable command id for idempotent retries.',
                        },
                        prerequisite: { type: 'string', description: 'Task id at the edge source.' },
                        dependent: { type: 'string', description: 'Task id at the edge target.' },
                    },
                    required: ['prerequisite', 'dependent'],
                    additionalProperties: false,
                },
                output: JSON_OUTPUT,
                execute: async (args, exec) => await this.withAuthorizedMutation(exec, async (caller) => {
                    const record = argumentsRecord(args);
                    rejectUnknown(record, ['commandId', 'prerequisite', 'dependent']);
                    return await this.removeDependency(caller, {
                        ...optionalField('commandId', optionalText(record, 'commandId')),
                        prerequisite: requiredText(record, 'prerequisite'),
                        dependent: requiredText(record, 'dependent'),
                    });
                }),
            },
            {
                name: 'remote_agents_assign_task',
                description: 'Assign a ready task explicitly to workerId or by placement constraints over advertised OS, workspace, resource labels and free slots. When prompt is supplied, also start the initial durable helper run on that worker after the board accepts the assignment; without prompt only the assignment is recorded and remote_agents_prompt can start it later. Offline, revoked, saturated, backpressured or incompatible workers are refused. WorkerSupervisor enforces concurrency, resource locks, budgets and workspace isolation.',
                parameters: {
                    type: 'object',
                    properties: {
                        commandId: {
                            type: 'string',
                            description: 'Optional stable command id for idempotent retries.',
                        },
                        taskId: { type: 'string', description: 'Task id to assign.' },
                        workerId: {
                            type: 'string',
                            description: 'Explicit worker node id; mutually optional with constraints.',
                        },
                        constraints: {
                            type: 'object',
                            description: 'Explicit placement constraints instead of a chosen worker.',
                            properties: {
                                os: { type: 'string', description: 'Required worker OS label.' },
                                workspace: {
                                    type: 'string',
                                    description: 'Required workspace id on the worker.',
                                },
                                resources: {
                                    type: 'array',
                                    items: { type: 'string' },
                                    description: 'Required resource ids or resource labels.',
                                },
                                labels: {
                                    type: 'array',
                                    items: { type: 'string' },
                                    description: 'Required worker capability labels.',
                                },
                                preset: { type: 'string', description: 'Required agent preset id.' },
                                minFreeSlots: {
                                    type: 'integer',
                                    description: 'Minimum free concurrency slots; defaults to 1.',
                                },
                            },
                            additionalProperties: false,
                        },
                        attemptId: {
                            type: 'string',
                            description: 'Optional immutable attempt id; generated when omitted.',
                        },
                        prompt: {
                            type: 'string',
                            description: 'Initial work prompt; required with workspaceId or workspacePath to start the helper immediately.',
                        },
                        workspaceId: {
                            type: 'string',
                            description: 'Registered workspace id on the worker.',
                        },
                        workspacePath: {
                            type: 'string',
                            description: 'Allowed absolute workspace path on the worker.',
                        },
                        repo: {
                            type: 'object',
                            description: 'Pinned repository checkout requested on the worker.',
                            properties: {
                                commit: { type: 'string', description: 'Pinned commit.' },
                                branch: { type: 'string', description: 'Optional branch name.' },
                            },
                            required: ['commit'],
                            additionalProperties: false,
                        },
                        agentPreset: {
                            type: 'string',
                            description: 'Optional agent preset id for the helper session.',
                        },
                        resources: {
                            type: 'array',
                            items: { type: 'string' },
                            description: 'Exclusive resource ids to reserve on the worker.',
                        },
                        timeBudgetMs: {
                            type: 'number',
                            description: 'Requested time budget; the worker enforces its maximum.',
                        },
                        costBudget: {
                            type: 'number',
                            description: 'Requested cost budget; the worker enforces its maximum.',
                        },
                    },
                    required: ['taskId'],
                    additionalProperties: false,
                },
                output: JSON_OUTPUT,
                execute: async (args, exec) => await this.withAuthorizedMutation(exec, async (caller) => {
                    const record = argumentsRecord(args);
                    rejectUnknown(record, [
                        'commandId',
                        'taskId',
                        'workerId',
                        'constraints',
                        'attemptId',
                        'prompt',
                        'workspaceId',
                        'workspacePath',
                        'repo',
                        'agentPreset',
                        'resources',
                        'timeBudgetMs',
                        'costBudget',
                    ]);
                    const dispatch = parseDispatchOptions(record);
                    return await this.assignTask(caller, {
                        ...optionalField('commandId', optionalText(record, 'commandId')),
                        taskId: requiredText(record, 'taskId'),
                        ...optionalField('workerId', optionalText(record, 'workerId')),
                        ...optionalField('constraints', parseConstraints(record.constraints)),
                        ...optionalField('attemptId', optionalText(record, 'attemptId')),
                        ...optionalField('prompt', optionalText(record, 'prompt')),
                        ...dispatch,
                    });
                }),
            },
            {
                name: 'remote_agents_prompt',
                description: 'Send the initial prompt to an assigned task worker (starting its helper run), or a follow-up prompt to a running helper on the same worker and durable session. Follow-ups are sent through the worker supervisor and are idempotent by requestId. A waiting-human task needs a human decision; the lead model cannot approve, reject or bypass attention.',
                parameters: {
                    type: 'object',
                    properties: {
                        taskId: { type: 'string', description: 'Task id whose helper receives the prompt.' },
                        prompt: { type: 'string', description: 'Prompt or follow-up text.' },
                        requestId: {
                            type: 'string',
                            description: 'Optional stable follow-up request id for adapter deduplication.',
                        },
                        commandId: {
                            type: 'string',
                            description: 'Optional stable command id for idempotent retries.',
                        },
                        attemptId: {
                            type: 'string',
                            description: 'Optional attempt id; must match the assigned attempt when given.',
                        },
                        workspaceId: {
                            type: 'string',
                            description: 'Registered workspace id; required when starting an assigned task.',
                        },
                        workspacePath: {
                            type: 'string',
                            description: 'Allowed absolute workspace path; required when starting an assigned task.',
                        },
                        repo: {
                            type: 'object',
                            description: 'Pinned repository checkout when starting an assigned task.',
                            properties: {
                                commit: { type: 'string', description: 'Pinned commit.' },
                                branch: { type: 'string', description: 'Optional branch name.' },
                            },
                            required: ['commit'],
                            additionalProperties: false,
                        },
                        agentPreset: {
                            type: 'string',
                            description: 'Optional agent preset id when starting an assigned task.',
                        },
                        resources: {
                            type: 'array',
                            items: { type: 'string' },
                            description: 'Exclusive resource ids when starting an assigned task.',
                        },
                        timeBudgetMs: {
                            type: 'number',
                            description: 'Requested time budget when starting an assigned task.',
                        },
                        costBudget: {
                            type: 'number',
                            description: 'Requested cost budget when starting an assigned task.',
                        },
                    },
                    required: ['taskId', 'prompt'],
                    additionalProperties: false,
                },
                output: JSON_OUTPUT,
                execute: async (args, exec) => await this.withAuthorizedMutation(exec, async (caller) => {
                    const record = argumentsRecord(args);
                    rejectUnknown(record, [
                        'taskId',
                        'prompt',
                        'requestId',
                        'commandId',
                        'attemptId',
                        'workspaceId',
                        'workspacePath',
                        'repo',
                        'agentPreset',
                        'resources',
                        'timeBudgetMs',
                        'costBudget',
                    ]);
                    const dispatch = parseDispatchOptions(record);
                    return await this.prompt(caller, {
                        taskId: requiredText(record, 'taskId'),
                        prompt: requiredText(record, 'prompt'),
                        ...optionalField('requestId', optionalText(record, 'requestId')),
                        ...optionalField('commandId', optionalText(record, 'commandId')),
                        ...optionalField('attemptId', optionalText(record, 'attemptId')),
                        ...dispatch,
                    });
                }),
            },
            {
                name: 'remote_agents_stop',
                description: 'Stop a task or its helper run. For a started attempt the worker must acknowledge the stop before the board records stopped; unacknowledged stops leave the task active. Unknown outcomes must be reconciled instead of stopped blindly. Accepted, assigned or blocked tasks can be stopped without a worker call.',
                parameters: {
                    type: 'object',
                    properties: {
                        taskId: { type: 'string', description: 'Task id to stop.' },
                        commandId: {
                            type: 'string',
                            description: 'Optional stable command id for idempotent retries.',
                        },
                        requestId: {
                            type: 'string',
                            description: 'Optional stable worker cancel request id.',
                        },
                        attemptId: {
                            type: 'string',
                            description: 'Optional attempt id; must match the active attempt when given.',
                        },
                    },
                    required: ['taskId'],
                    additionalProperties: false,
                },
                output: JSON_OUTPUT,
                execute: async (args, exec) => await this.withAuthorizedMutation(exec, async (caller) => {
                    const record = argumentsRecord(args);
                    rejectUnknown(record, ['taskId', 'commandId', 'requestId', 'attemptId']);
                    return await this.stop(caller, {
                        taskId: requiredText(record, 'taskId'),
                        ...optionalField('commandId', optionalText(record, 'commandId')),
                        ...optionalField('requestId', optionalText(record, 'requestId')),
                        ...optionalField('attemptId', optionalText(record, 'attemptId')),
                    });
                }),
            },
            {
                name: 'remote_agents_status',
                description: 'Read orchestration status: tasks, dependencies, unsatisfied prerequisites, blocked reasons, assignments, attempts, attention and result references. Authorized lead calls also ingest pending worker events idempotently by event id. Pass taskId to scope the view and event ingestion to one task.',
                parameters: {
                    type: 'object',
                    properties: {
                        taskId: { type: 'string', description: 'Optional task id to scope the status.' },
                    },
                    additionalProperties: false,
                },
                output: JSON_OUTPUT,
                execute: async (args, exec) => await this.withAuthorizedMutation(exec, async (caller) => {
                    const record = argumentsRecord(args);
                    rejectUnknown(record, ['taskId']);
                    return await this.status(caller, optionalText(record, 'taskId'));
                }),
            },
            {
                name: 'remote_agents_wait',
                description: 'Wait for orchestration progress by ingesting pending worker events until the board revision changes (attention opened or resolved, terminal outcome, and so on) or timeoutMs elapses. The bound lead lease and session are revalidated on every poll; lease loss refuses the call and stops mutation. Pass taskId to process only that task worker events.',
                parameters: {
                    type: 'object',
                    properties: {
                        timeoutMs: {
                            type: 'integer',
                            description: 'Maximum wait in milliseconds; 0 performs one poll.',
                        },
                        pollMs: {
                            type: 'integer',
                            description: 'Polling interval in milliseconds.',
                        },
                        taskId: {
                            type: 'string',
                            description: 'Optional task id to scope event ingestion and attention.',
                        },
                    },
                    additionalProperties: false,
                },
                output: JSON_OUTPUT,
                execute: async (args, exec) => {
                    const record = argumentsRecord(args);
                    rejectUnknown(record, ['timeoutMs', 'pollMs', 'taskId']);
                    const timeoutMs = optionalNonNegativeInteger(record, 'timeoutMs');
                    const pollMs = optionalPositiveInteger(record, 'pollMs');
                    const taskId = optionalText(record, 'taskId');
                    return await this.waitForEvents(exec, {
                        ...(timeoutMs === undefined ? {} : { timeoutMs }),
                        ...(pollMs === undefined ? {} : { pollMs }),
                        ...(taskId === undefined ? {} : { taskId }),
                    });
                },
            },
            {
                name: 'remote_agents_reconcile',
                description: 'Reconcile an unknown or in-flight attempt with its worker without reassigning or retrying elsewhere. Queries the worker and verifies attempt, term and epoch fencing; a confirmed done or stopped outcome is recorded on the board, an in-flight running task whose outcome cannot be confirmed becomes unknown, and stale results are rejected without altering the board.',
                parameters: {
                    type: 'object',
                    properties: {
                        taskId: { type: 'string', description: 'Task id to reconcile.' },
                        commandId: {
                            type: 'string',
                            description: 'Optional stable command id for idempotent retries.',
                        },
                    },
                    required: ['taskId'],
                    additionalProperties: false,
                },
                output: JSON_OUTPUT,
                execute: async (args, exec) => await this.withAuthorizedMutation(exec, async (caller) => {
                    const record = argumentsRecord(args);
                    rejectUnknown(record, ['taskId', 'commandId']);
                    return await this.reconcile(caller, {
                        taskId: requiredText(record, 'taskId'),
                        ...optionalField('commandId', optionalText(record, 'commandId')),
                    });
                }),
            },
            {
                name: 'remote_agents_placement',
                description: 'Query worker placement and capacity: availability, free slots, OS, workspaces, resource capacity and labels, and reasons a worker is ineligible. Optional constraints evaluate explicit placement; optional taskId reports whether the task is ready to assign. Advisory only: the worker enforces concurrency, resource locks, workspace allowlists and budgets.',
                parameters: {
                    type: 'object',
                    properties: {
                        taskId: {
                            type: 'string',
                            description: 'Optional task id to annotate with assignability and blocked reasons.',
                        },
                        constraints: {
                            type: 'object',
                            description: 'Optional explicit placement constraints.',
                            properties: {
                                os: { type: 'string', description: 'Required worker OS label.' },
                                workspace: {
                                    type: 'string',
                                    description: 'Required workspace id on the worker.',
                                },
                                resources: {
                                    type: 'array',
                                    items: { type: 'string' },
                                    description: 'Required resource ids or resource labels.',
                                },
                                labels: {
                                    type: 'array',
                                    items: { type: 'string' },
                                    description: 'Required worker capability labels.',
                                },
                                preset: { type: 'string', description: 'Required agent preset id.' },
                                minFreeSlots: {
                                    type: 'integer',
                                    description: 'Minimum free concurrency slots; defaults to 1.',
                                },
                            },
                            additionalProperties: false,
                        },
                    },
                    additionalProperties: false,
                },
                output: JSON_OUTPUT,
                execute: async (args, exec) => await this.withAuthorizedRead(exec, async () => {
                    const record = argumentsRecord(args);
                    rejectUnknown(record, ['taskId', 'constraints']);
                    return await this.placement(optionalText(record, 'taskId'), parseConstraints(record.constraints));
                }),
            },
            {
                name: 'remote_agents_summary',
                description: 'Read a compact orchestration summary for seeding a new lead session: board revision and counts, task summaries with blocked reasons, unresolved attention items and result references. Helper transcripts are never included.',
                parameters: {
                    type: 'object',
                    properties: {},
                    additionalProperties: false,
                },
                output: JSON_OUTPUT,
                execute: async (args, exec) => await this.withAuthorizedMutation(exec, async (caller) => {
                    const record = argumentsRecord(args);
                    rejectUnknown(record, []);
                    return await this.summary(caller);
                }),
            },
        ];
        return definitions;
    }
}
function optionalField(key, value) {
    return value === undefined ? {} : { [key]: value };
}
function workerResultReference(result, fallback) {
    if (result !== undefined) {
        if (result.reference !== undefined)
            return result.reference;
        if (Array.isArray(result.references) && result.references.length > 0) {
            return { references: result.references };
        }
    }
    return fallback;
}
function attemptResultReference(result) {
    if (result === undefined)
        return undefined;
    if (result.reference !== undefined)
        return result.reference;
    if (result.references.length > 0)
        return { references: result.references };
    return undefined;
}
function defaultSleep(ms, signal) {
    if (ms <= 0)
        return Promise.resolve();
    return new Promise((resolve, reject) => {
        const onAbort = () => {
            clearTimeout(timer);
            reject(new OrchestrationToolError('aborted', 'orchestration wait was aborted'));
        };
        const timer = setTimeout(() => {
            signal?.removeEventListener('abort', onAbort);
            resolve();
        }, ms);
        if (signal?.aborted === true) {
            onAbort();
            return;
        }
        signal?.addEventListener('abort', onAbort, { once: true });
    });
}
/** Build the orchestration tool runtime. */
export function createOrchestrationTools(deps) {
    return new OrchestrationTools(deps);
}
/** Register all model-facing orchestration tools against a DSH tools registry. */
export function registerOrchestrationTools(registry, deps) {
    const runtime = new OrchestrationTools(deps);
    runtime.register(registry);
    return runtime;
}
