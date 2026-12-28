/** Deterministic replicated orchestration board for remote agent tasks. */
import { isRecord } from '@dsh-studio/mesh-core';
function isNonEmpty(value) {
    return typeof value === 'string' && value.trim() !== '';
}
function isInteger(value, minimum = 0) {
    return typeof value === 'number' && Number.isSafeInteger(value) && value >= minimum;
}
function isPositiveFinite(value) {
    return typeof value === 'number' && Number.isFinite(value) && value > 0;
}
const DISPATCH_FIELDS = [
    'workspaceId',
    'workspacePath',
    'repo',
    'agentPreset',
    'resources',
    'timeBudgetMs',
    'costBudget',
];
function parseDispatch(value) {
    if (value === undefined)
        return { ok: true, dispatch: undefined };
    if (!isRecord(value))
        return { ok: false, message: 'dispatch must be an object' };
    const unknownKey = Object.keys(value).find((key) => !DISPATCH_FIELDS.includes(key));
    if (unknownKey !== undefined) {
        return { ok: false, message: `dispatch field ${unknownKey} is not supported` };
    }
    const workspaceId = value.workspaceId;
    if (workspaceId !== undefined && !isNonEmpty(workspaceId)) {
        return { ok: false, message: 'dispatch workspaceId must be a non-empty string' };
    }
    const workspacePath = value.workspacePath;
    if (workspacePath !== undefined && !isNonEmpty(workspacePath)) {
        return { ok: false, message: 'dispatch workspacePath must be a non-empty string' };
    }
    let repo;
    if (value.repo !== undefined) {
        if (!isRecord(value.repo))
            return { ok: false, message: 'dispatch repo must be an object' };
        const repoUnknown = Object.keys(value.repo).find((key) => key !== 'commit' && key !== 'branch');
        if (repoUnknown !== undefined) {
            return { ok: false, message: `dispatch repo field ${repoUnknown} is not supported` };
        }
        const commit = value.repo.commit;
        if (!isNonEmpty(commit)) {
            return { ok: false, message: 'dispatch repo commit must be a non-empty string' };
        }
        const branch = value.repo.branch;
        if (branch !== undefined && !isNonEmpty(branch)) {
            return { ok: false, message: 'dispatch repo branch must be a non-empty string' };
        }
        repo = { commit, ...(branch === undefined ? {} : { branch }) };
    }
    const agentPreset = value.agentPreset;
    if (agentPreset !== undefined && !isNonEmpty(agentPreset)) {
        return { ok: false, message: 'dispatch agentPreset must be a non-empty string' };
    }
    let resources;
    if (value.resources !== undefined) {
        if (!Array.isArray(value.resources)) {
            return { ok: false, message: 'dispatch resources must be an array of non-empty strings' };
        }
        const list = [];
        for (const item of value.resources) {
            if (!isNonEmpty(item)) {
                return { ok: false, message: 'dispatch resources must be an array of non-empty strings' };
            }
            list.push(item);
        }
        resources = list;
    }
    const timeBudgetMs = value.timeBudgetMs;
    if (timeBudgetMs !== undefined && !isPositiveFinite(timeBudgetMs)) {
        return { ok: false, message: 'dispatch timeBudgetMs must be a positive finite number' };
    }
    const costBudget = value.costBudget;
    if (costBudget !== undefined && !isPositiveFinite(costBudget)) {
        return { ok: false, message: 'dispatch costBudget must be a positive finite number' };
    }
    const dispatch = {
        ...(workspaceId === undefined ? {} : { workspaceId }),
        ...(workspacePath === undefined ? {} : { workspacePath }),
        ...(repo === undefined ? {} : { repo }),
        ...(agentPreset === undefined ? {} : { agentPreset }),
        ...(resources === undefined ? {} : { resources }),
        ...(timeBudgetMs === undefined ? {} : { timeBudgetMs }),
        ...(costBudget === undefined ? {} : { costBudget }),
    };
    return { ok: true, dispatch: Object.keys(dispatch).length === 0 ? undefined : dispatch };
}
export function emptyBoardState() {
    return { schema: 1, revision: 0, tasks: {}, commandResults: {} };
}
function error(state, command, code, message) {
    const result = { ok: false, code, message, revision: state.revision };
    return {
        state: {
            ...state,
            commandResults: { ...state.commandResults, [command.id]: result },
        },
        result,
    };
}
function success(state, command, changes) {
    const next = {
        ...state,
        ...changes,
        revision: state.revision + 1,
    };
    const result = { ok: true, code: 'ok', revision: next.revision };
    return {
        state: {
            ...next,
            commandResults: { ...next.commandResults, [command.id]: result },
        },
        result,
    };
}
function noopSuccess(state, command) {
    const result = { ok: true, code: 'ok', revision: state.revision };
    return {
        state: {
            ...state,
            commandResults: { ...state.commandResults, [command.id]: result },
        },
        result,
    };
}
function validateEnvelope(command) {
    if (!isRecord(command) || !isNonEmpty(command.id) || !isNonEmpty(command.kind)) {
        return 'command id and kind are required';
    }
    if (command.at !== undefined && !Number.isFinite(command.at))
        return 'command at is invalid';
    return undefined;
}
function dependencyClosure(tasks, start) {
    const seen = new Set();
    const stack = [start];
    while (stack.length > 0) {
        const id = stack.pop();
        if (id === undefined || seen.has(id))
            continue;
        seen.add(id);
        for (const dependency of tasks[id]?.dependencies ?? [])
            stack.push(dependency);
    }
    return seen;
}
function unsatisfiedDependencies(task, tasks) {
    return task.dependencies.filter((id) => tasks[id]?.status !== 'done');
}
function settledStatus(task, tasks) {
    if (task.status === 'blocked' || task.status === 'accepted') {
        return unsatisfiedDependencies(task, tasks).length === 0 ? 'accepted' : 'blocked';
    }
    if (task.status === 'assigned' && unsatisfiedDependencies(task, tasks).length > 0) {
        return 'blocked';
    }
    return task.status;
}
function refreshDependents(tasks, at) {
    let current = { ...tasks };
    let changed = true;
    while (changed) {
        changed = false;
        for (const [id, task] of Object.entries(current)) {
            const status = settledStatus(task, current);
            if (status === task.status)
                continue;
            current = {
                ...current,
                [id]: {
                    ...task,
                    status,
                    updatedAt: at,
                    ...(status === 'blocked'
                        ? { assignment: undefined, dispatch: undefined, reservation: undefined }
                        : {}),
                },
            };
            changed = true;
        }
    }
    return current;
}
function bindLead(state, command) {
    if (!isNonEmpty(command.nodeId) ||
        !isNonEmpty(command.sessionId) ||
        !isInteger(command.term, 1) ||
        !isInteger(command.epoch, 1)) {
        return error(state, command, 'invalid-command', 'lead binding fields are invalid');
    }
    const current = state.leadBinding;
    if (current !== undefined &&
        (command.term < current.term ||
            (command.term === current.term && command.epoch < current.epoch))) {
        return error(state, command, 'stale-leadership', 'lead binding is older than the current term');
    }
    return success(state, command, {
        leadBinding: {
            nodeId: command.nodeId,
            sessionId: command.sessionId,
            term: command.term,
            epoch: command.epoch,
            boundAt: command.at ?? 0,
        },
    });
}
function createTask(state, command) {
    if (!isNonEmpty(command.taskId) || !isNonEmpty(command.title)) {
        return error(state, command, 'invalid-command', 'task id and title are required');
    }
    if (state.tasks[command.taskId] !== undefined) {
        return error(state, command, 'task-exists', `task ${command.taskId} already exists`);
    }
    const at = command.at ?? 0;
    const task = {
        id: command.taskId,
        title: command.title,
        ...(command.description === undefined ? {} : { description: command.description }),
        status: 'accepted',
        dependencies: [],
        attempts: [],
        createdAt: at,
        updatedAt: at,
    };
    return success(state, command, { tasks: { ...state.tasks, [task.id]: task } });
}
function addEdge(state, command) {
    const prerequisite = state.tasks[command.prerequisite];
    const dependent = state.tasks[command.dependent];
    if (prerequisite === undefined || dependent === undefined) {
        return error(state, command, 'unknown-task', 'both tasks must exist');
    }
    if (command.prerequisite === command.dependent) {
        return error(state, command, 'self-dependency', 'a task cannot depend on itself');
    }
    if (dependent.status === 'running' || dependent.status === 'done') {
        return error(state, command, 'task-in-progress', 'a running or done task cannot gain a dependency');
    }
    if (dependent.dependencies.includes(command.prerequisite)) {
        return noopSuccess(state, command);
    }
    if (dependencyClosure(state.tasks, command.prerequisite).has(command.dependent)) {
        return error(state, command, 'dependency-cycle', 'the dependency would form a cycle');
    }
    const at = command.at ?? 0;
    const dependencies = [...dependent.dependencies, command.prerequisite].sort();
    let tasks = {
        ...state.tasks,
        [dependent.id]: {
            ...dependent,
            dependencies,
            updatedAt: at,
        },
    };
    tasks = { ...refreshDependents(tasks, at) };
    return success(state, command, { tasks });
}
function removeEdge(state, command) {
    const dependent = state.tasks[command.dependent];
    if (dependent === undefined || state.tasks[command.prerequisite] === undefined) {
        return error(state, command, 'unknown-task', 'both tasks must exist');
    }
    if (!dependent.dependencies.includes(command.prerequisite)) {
        return error(state, command, 'unknown-edge', 'the dependency edge does not exist');
    }
    const at = command.at ?? 0;
    let tasks = {
        ...state.tasks,
        [dependent.id]: {
            ...dependent,
            dependencies: dependent.dependencies.filter((id) => id !== command.prerequisite),
            updatedAt: at,
        },
    };
    tasks = { ...refreshDependents(tasks, at) };
    return success(state, command, { tasks });
}
function assignTask(state, command) {
    const task = state.tasks[command.taskId];
    if (task === undefined)
        return error(state, command, 'unknown-task', 'task does not exist');
    if (!isNonEmpty(command.workerId) || !isNonEmpty(command.attemptId)) {
        return error(state, command, 'invalid-command', 'worker and attempt ids are required');
    }
    if (task.status !== 'accepted') {
        return error(state, command, 'task-not-ready', `task ${task.id} is ${task.status}`);
    }
    if (task.attempts.some((attempt) => attempt.attemptId === command.attemptId)) {
        return error(state, command, 'attempt-exists', 'attempt id is already used');
    }
    const parsed = parseDispatch(command.dispatch);
    if (!parsed.ok)
        return error(state, command, 'invalid-command', parsed.message);
    const dispatch = parsed.dispatch;
    const requestedResources = dispatch?.resources ?? [];
    if (requestedResources.length > 0) {
        for (const id of Object.keys(state.tasks).sort()) {
            if (id === task.id)
                continue;
            const reservation = state.tasks[id]?.reservation;
            if (reservation === undefined || reservation.workerId !== command.workerId)
                continue;
            const conflicting = requestedResources.find((resource) => reservation.resources.includes(resource));
            if (conflicting !== undefined) {
                return error(state, command, 'resource-busy', `resource ${conflicting} is already reserved on ${command.workerId} by task ${id}`);
            }
        }
    }
    const at = command.at ?? 0;
    return success(state, command, {
        tasks: {
            ...state.tasks,
            [task.id]: {
                ...task,
                status: 'assigned',
                assignment: { workerId: command.workerId, attemptId: command.attemptId, assignedAt: at },
                dispatch,
                reservation: {
                    taskId: task.id,
                    workerId: command.workerId,
                    attemptId: command.attemptId,
                    resources: [...requestedResources],
                    reservedAt: at,
                },
                updatedAt: at,
            },
        },
    });
}
function startTask(state, command) {
    const task = state.tasks[command.taskId];
    if (task === undefined)
        return error(state, command, 'unknown-task', 'task does not exist');
    if (task.status !== 'assigned') {
        return error(state, command, 'task-not-assigned', `task ${task.id} is ${task.status}`);
    }
    if (task.assignment?.attemptId !== command.attemptId ||
        task.assignment.workerId !== command.workerId ||
        (task.reservation !== undefined &&
            (task.reservation.attemptId !== command.attemptId ||
                task.reservation.workerId !== command.workerId)) ||
        !isInteger(command.term, 1) ||
        !isInteger(command.epoch, 1)) {
        return error(state, command, 'stale-attempt', 'start does not match the assigned attempt');
    }
    const at = command.at ?? 0;
    const attempt = {
        attemptId: command.attemptId,
        workerId: command.workerId,
        term: command.term,
        epoch: command.epoch,
        startedAt: at,
    };
    return success(state, command, {
        tasks: {
            ...state.tasks,
            [task.id]: {
                ...task,
                status: 'running',
                attempts: [...task.attempts, attempt],
                updatedAt: at,
            },
        },
    });
}
function openAttention(state, command) {
    const task = state.tasks[command.taskId];
    if (task === undefined)
        return error(state, command, 'unknown-task', 'task does not exist');
    if (!isNonEmpty(command.attentionId)) {
        return error(state, command, 'invalid-command', 'attention id is required');
    }
    if (task.attention !== undefined) {
        return error(state, command, 'attention-pending', 'task already has open attention');
    }
    if (task.status !== 'running') {
        return error(state, command, 'task-not-running', `task ${task.id} is ${task.status}`);
    }
    const at = command.at ?? 0;
    return success(state, command, {
        tasks: {
            ...state.tasks,
            [task.id]: {
                ...task,
                status: 'waiting-human',
                attention: { id: command.attentionId, openedAt: at },
                updatedAt: at,
            },
        },
    });
}
function resumeTask(state, command) {
    const task = state.tasks[command.taskId];
    if (task === undefined)
        return error(state, command, 'unknown-task', 'task does not exist');
    if (task.status !== 'waiting-human') {
        return error(state, command, 'task-not-waiting', `task ${task.id} is ${task.status}`);
    }
    if (command.attentionId !== undefined && task.attention?.id !== command.attentionId) {
        return error(state, command, 'attention-mismatch', 'resume names another attention');
    }
    const at = command.at ?? 0;
    return success(state, command, {
        tasks: {
            ...state.tasks,
            [task.id]: {
                ...task,
                status: 'running',
                attention: undefined,
                updatedAt: at,
            },
        },
    });
}
function finishTask(state, command, outcome) {
    const task = state.tasks[command.taskId];
    if (task === undefined)
        return error(state, command, 'unknown-task', 'task does not exist');
    if (command.kind === 'task.complete' &&
        task.status !== 'running' &&
        task.status !== 'waiting-human') {
        return error(state, command, 'task-not-running', `task ${task.id} is ${task.status}`);
    }
    if (command.attemptId !== undefined) {
        if (task.assignment?.attemptId !== command.attemptId) {
            return error(state, command, 'stale-attempt', 'result names another attempt');
        }
    }
    else if (task.status !== 'blocked' &&
        task.status !== 'accepted' &&
        task.status !== 'assigned') {
        if (task.assignment === undefined) {
            return error(state, command, 'stale-attempt', 'task has no active attempt to stop');
        }
    }
    if (task.status === 'done' || task.status === 'stopped') {
        return error(state, command, 'task-terminal', `task ${task.id} is already ${task.status}`);
    }
    const at = command.at ?? 0;
    const assignment = task.assignment;
    const attempt = task.attempts.find((item) => item.attemptId === assignment?.attemptId);
    let result;
    if (attempt !== undefined) {
        if (command.kind === 'task.complete' &&
            (attempt.term !== command.term || attempt.epoch !== command.epoch)) {
            return error(state, command, 'stale-attempt', 'result term or epoch is stale');
        }
        result = {
            attemptId: attempt.attemptId,
            term: attempt.term,
            epoch: attempt.epoch,
            outcome,
            ...(command.kind === 'task.complete' ? { reference: command.resultRef } : {}),
        };
    }
    let tasks = {
        ...state.tasks,
        [task.id]: {
            ...task,
            status: outcome,
            attention: undefined,
            assignment: undefined,
            dispatch: undefined,
            reservation: undefined,
            ...(result === undefined ? {} : { result }),
            updatedAt: at,
        },
    };
    if (outcome === 'done')
        tasks = { ...refreshDependents(tasks, at) };
    return success(state, command, { tasks });
}
function markUnknown(state, command) {
    const task = state.tasks[command.taskId];
    if (task === undefined)
        return error(state, command, 'unknown-task', 'task does not exist');
    if (task.status !== 'running' && task.status !== 'waiting-human') {
        return error(state, command, 'task-not-running', `task ${task.id} is ${task.status}`);
    }
    if (command.attemptId !== undefined && task.assignment?.attemptId !== command.attemptId) {
        return error(state, command, 'stale-attempt', 'unknown outcome names another attempt');
    }
    const at = command.at ?? 0;
    // Unknown keeps the assignment, dispatch and reservation: the worker may
    // still hold the attempt and its resources until reconciliation settles it.
    return success(state, command, {
        tasks: {
            ...state.tasks,
            [task.id]: { ...task, status: 'unknown', updatedAt: at },
        },
    });
}
function reconcileTask(state, command) {
    const task = state.tasks[command.taskId];
    if (task === undefined)
        return error(state, command, 'unknown-task', 'task does not exist');
    if (task.status !== 'unknown') {
        return error(state, command, 'task-not-unknown', `task ${task.id} is ${task.status}`);
    }
    const attempt = task.attempts.find((item) => item.attemptId === command.attemptId);
    if (task.assignment?.attemptId !== command.attemptId ||
        attempt === undefined ||
        attempt.term !== command.term ||
        attempt.epoch !== command.epoch) {
        return error(state, command, 'stale-attempt', 'reconcile does not match the active attempt');
    }
    const at = command.at ?? 0;
    if (command.outcome === 'done') {
        let tasks = {
            ...state.tasks,
            [task.id]: {
                ...task,
                status: 'done',
                attention: undefined,
                assignment: undefined,
                dispatch: undefined,
                reservation: undefined,
                result: {
                    attemptId: attempt.attemptId,
                    term: attempt.term,
                    epoch: attempt.epoch,
                    outcome: 'done',
                    ...(command.resultRef === undefined ? {} : { reference: command.resultRef }),
                },
                updatedAt: at,
            },
        };
        tasks = { ...refreshDependents(tasks, at) };
        return success(state, command, { tasks });
    }
    if (command.outcome === 'stopped') {
        return success(state, command, {
            tasks: {
                ...state.tasks,
                [task.id]: {
                    ...task,
                    status: 'stopped',
                    attention: undefined,
                    assignment: undefined,
                    dispatch: undefined,
                    reservation: undefined,
                    result: {
                        attemptId: attempt.attemptId,
                        term: attempt.term,
                        epoch: attempt.epoch,
                        outcome: 'stopped',
                    },
                    updatedAt: at,
                },
            },
        });
    }
    return success(state, command, {
        tasks: {
            ...state.tasks,
            [task.id]: { ...task, status: 'running', updatedAt: at },
        },
    });
}
export function applyBoardCommand(state, command) {
    if (!isRecord(command)) {
        return {
            state,
            result: {
                ok: false,
                code: 'invalid-command',
                message: 'command must be an object',
                revision: state.revision,
            },
        };
    }
    const envelopeProblem = validateEnvelope(command);
    if (envelopeProblem !== undefined || !isNonEmpty(command.id)) {
        return {
            state,
            result: {
                ok: false,
                code: 'invalid-command',
                message: envelopeProblem ?? 'command id is required',
                revision: state.revision,
            },
        };
    }
    const previous = state.commandResults[command.id];
    if (previous !== undefined)
        return { state, result: previous };
    switch (command.kind) {
        case 'lead.bind':
            return bindLead(state, command);
        case 'task.create':
            return createTask(state, command);
        case 'task.edge.add':
            return addEdge(state, command);
        case 'task.edge.remove':
            return removeEdge(state, command);
        case 'task.assign':
            return assignTask(state, command);
        case 'task.start':
            return startTask(state, command);
        case 'task.attention':
            return openAttention(state, command);
        case 'task.resume':
            return resumeTask(state, command);
        case 'task.complete':
            return finishTask(state, command, 'done');
        case 'task.stop':
            return finishTask(state, command, 'stopped');
        case 'task.unknown':
            return markUnknown(state, command);
        case 'task.reconcile':
            return reconcileTask(state, command);
        default:
            return error(state, command, 'unsupported-command', 'unsupported board command');
    }
}
export function unsatisfiedTaskDependencies(state, taskId) {
    const task = state.tasks[taskId];
    return task === undefined ? [] : unsatisfiedDependencies(task, state.tasks);
}
