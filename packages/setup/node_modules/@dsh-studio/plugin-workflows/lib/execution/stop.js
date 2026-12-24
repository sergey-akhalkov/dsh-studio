import { executionIdFor } from './contracts.js';
function compareStrings(left, right) {
    return left < right ? -1 : left > right ? 1 : 0;
}
/** Every worktree the execution could still need; stop never removes one. */
export function preservedWorktreesFor(state, executionId) {
    const roots = new Set();
    const execution = state.executions[executionId];
    for (const assignment of Object.values(state.changeLeads ?? {})) {
        if (assignment.rootExecutionId === executionId ||
            (execution !== undefined && assignment.rootSessionId === execution.rootSessionId)) {
            roots.add(assignment.canonicalWorkspace);
        }
    }
    for (const lane of Object.values(state.lanes)) {
        if (lane.executionId !== executionId)
            continue;
        if (lane.worktree !== undefined && lane.worktree !== '')
            roots.add(lane.worktree);
    }
    for (const assignment of Object.values(state.assignments)) {
        if (assignment.executionId !== executionId)
            continue;
        if (assignment.root !== undefined && assignment.root !== '')
            roots.add(assignment.root);
    }
    if (execution !== undefined) {
        for (const lane of execution.lanes) {
            if (lane.worktree !== undefined && lane.worktree !== '')
                roots.add(lane.worktree);
        }
    }
    return [...roots].sort(compareStrings);
}
/** Bounded identities of retained evidence and unfinished obligations. */
export function preservedEvidenceFor(state, executionId) {
    const references = new Set();
    for (const lane of Object.values(state.lanes)) {
        if (lane.executionId === executionId)
            references.add(`lane:${lane.id}:${lane.state}`);
    }
    for (const assignment of Object.values(state.assignments)) {
        if (assignment.executionId === executionId) {
            references.add(`assignment:${assignment.assignmentId}:${assignment.attemptState}`);
        }
    }
    for (const trigger of state.triggers[executionId] ?? []) {
        references.add(`trigger:${trigger.triggerId}`);
    }
    for (const assessment of state.assessments[executionId] ?? []) {
        references.add(`assessment:${assessment.assessmentId}`);
    }
    for (const bottleneck of state.bottlenecks[executionId] ?? []) {
        references.add(`bottleneck:${bottleneck.id}`);
    }
    for (const wait of Object.values(state.waits)) {
        if (wait.executionId === executionId)
            references.add(`wait:${wait.laneId}:${wait.fingerprint}`);
    }
    const execution = state.executions[executionId];
    for (const assignment of Object.values(state.changeLeads ?? {})) {
        if (assignment.rootExecutionId === executionId ||
            (execution !== undefined && assignment.rootSessionId === execution.rootSessionId)) {
            references.add(`change-lead:${assignment.assignmentId}:${assignment.state}`);
        }
    }
    return [...references].sort(compareStrings);
}
export function stoppedGeneration(state, executionId) {
    const stopped = state.stopped[executionId];
    if (stopped !== undefined)
        return stopped.generation;
    const execution = state.executions[executionId];
    if (execution !== undefined &&
        (execution.state === 'stopped' || execution.state === 'stopping')) {
        return execution.cancellationGeneration;
    }
    return undefined;
}
export function cancellationGenerationFor(state, executionId) {
    return (stoppedGeneration(state, executionId) ??
        state.executions[executionId]?.cancellationGeneration ??
        0);
}
export function isExecutionStopped(state, executionId) {
    return stoppedGeneration(state, executionId) !== undefined;
}
/**
 * Pure durable-stop reducer. The first call creates the cancellation generation
 * and disables admissions; every repeated call returns the persisted stop
 * without changing the state or scheduling any cleanup.
 */
export function applyDurableStop(state, executionId, at, reason) {
    const execution = state.executions[executionId];
    const existing = state.stopped[executionId];
    if (existing !== undefined) {
        return {
            ok: true,
            state,
            record: { executionId, generation: existing.generation, at: existing.at },
            repeated: true,
            preservedWorktrees: preservedWorktreesFor(state, executionId),
            preservedEvidence: preservedEvidenceFor(state, executionId),
            releasedLeadSessionIds: [],
        };
    }
    if (execution === undefined) {
        return {
            ok: false,
            executionId,
            code: 'EXECUTION_NOT_FOUND',
            message: `execution "${executionId}" was not found`,
        };
    }
    if (execution.state === 'stopped' || execution.state === 'stopping') {
        return {
            ok: true,
            state,
            record: {
                executionId,
                generation: execution.cancellationGeneration,
                at,
                ...(reason === undefined ? {} : { reason }),
            },
            repeated: true,
            preservedWorktrees: preservedWorktreesFor(state, executionId),
            preservedEvidence: preservedEvidenceFor(state, executionId),
            releasedLeadSessionIds: [],
        };
    }
    const generation = Math.max(execution.cancellationGeneration, state.stopped[executionId]?.generation ?? 0) + 1;
    const nextSummary = {
        ...execution,
        state: 'stopped',
        cancellationGeneration: generation,
        nextAssessmentAt: null,
    };
    const suspendedLeads = {};
    const releasedLeadSessionIds = [];
    let suspendedAny = false;
    for (const [change, assignment] of Object.entries(state.changeLeads ?? {})) {
        if (assignment.rootExecutionId !== executionId)
            continue;
        if (assignment.state !== 'active' && assignment.state !== 'parked')
            continue;
        const copy = {
            ...assignment,
            state: 'suspended',
            writing: false,
            stoppedByExecutionId: executionId,
            sessionReleasedAt: at,
            updatedAt: at,
        };
        if (assignment.leadSessionId !== undefined) {
            releasedLeadSessionIds.push(assignment.leadSessionId);
            copy.releasedLeadSessionId = assignment.leadSessionId;
        }
        delete copy.leadSessionId;
        delete copy.writingCallId;
        suspendedLeads[change] = copy;
        suspendedAny = true;
    }
    const nextState = {
        ...state,
        generation: state.generation + 1,
        executions: { ...state.executions, [executionId]: nextSummary },
        stopped: { ...state.stopped, [executionId]: { generation, at } },
        ...(suspendedAny ? { changeLeads: { ...state.changeLeads, ...suspendedLeads } } : {}),
    };
    return {
        ok: true,
        state: nextState,
        record: { executionId, generation, at, ...(reason === undefined ? {} : { reason }) },
        repeated: false,
        preservedWorktrees: preservedWorktreesFor(nextState, executionId),
        preservedEvidence: preservedEvidenceFor(nextState, executionId),
        releasedLeadSessionIds: [...new Set(releasedLeadSessionIds)],
    };
}
/**
 * Check one admission boundary against the persisted state. A stale expected
 * generation is refused as well, so an asynchronous preparation that started
 * before a stop cannot begin its side effect afterwards.
 */
export function admitOperation(state, executionId, kind, expectedGeneration) {
    const execution = state.executions[executionId];
    const stop = state.stopped[executionId];
    if (stop !== undefined) {
        return {
            allowed: false,
            executionId,
            kind,
            reason: 'execution_stopped',
            cancellationGeneration: stop.generation,
            requiresRenewedAuthorization: true,
        };
    }
    if (execution === undefined) {
        return { allowed: false, executionId, kind, reason: 'execution_not_found' };
    }
    if (execution.state === 'stopped' || execution.state === 'stopping') {
        return {
            allowed: false,
            executionId,
            kind,
            reason: 'execution_stopped',
            cancellationGeneration: execution.cancellationGeneration,
            requiresRenewedAuthorization: true,
        };
    }
    if (execution.state === 'completed' || execution.state === 'failed') {
        return {
            allowed: false,
            executionId,
            kind,
            reason: 'execution_terminal',
            cancellationGeneration: execution.cancellationGeneration,
        };
    }
    if (expectedGeneration !== undefined && expectedGeneration !== execution.cancellationGeneration) {
        return {
            allowed: false,
            executionId,
            kind,
            reason: 'cancellation_generation_stale',
            cancellationGeneration: execution.cancellationGeneration,
        };
    }
    return {
        allowed: true,
        permit: { executionId, kind, cancellationGeneration: execution.cancellationGeneration },
    };
}
/** Recheck a previously issued permit after an asynchronous boundary. */
export function recheckAdmission(state, permit) {
    return admitOperation(state, permit.executionId, permit.kind, permit.cancellationGeneration);
}
/**
 * Authorize a subordinate admission (worker start, handoff, review request or
 * dispatch) under the current logical Change Lead assignment. It fails closed
 * after an owner stop and on any stale generation.
 */
export function admitChangeLeadSubordinate(state, input) {
    const assignment = state.changeLeads?.[input.change];
    if (assignment === undefined) {
        return {
            allowed: false,
            code: 'ASSIGNMENT_NOT_FOUND',
            reason: `change "${input.change}" has no authenticated Change Lead assignment`,
        };
    }
    if (input.generation !== assignment.generation) {
        return {
            allowed: false,
            code: 'STALE_GENERATION',
            reason: `Change Lead generation ${String(input.generation)} is stale; current generation is ${String(assignment.generation)}`,
            assignment,
        };
    }
    if (assignment.state !== 'active') {
        return {
            allowed: false,
            code: 'ASSIGNMENT_INACTIVE',
            reason: `Change Lead assignment "${assignment.assignmentId}" is ${assignment.state}; no subordinate admission is allowed`,
            assignment,
        };
    }
    const decision = admitOperation(state, assignment.rootExecutionId, 'subordinate');
    if (!decision.allowed) {
        return {
            allowed: false,
            code: decision.reason === 'execution_terminal' ? 'EXECUTION_TERMINAL' : 'EXECUTION_STOPPED',
            reason: `subordinate admission refused: ${decision.reason}`,
            assignment,
        };
    }
    return { allowed: true, assignment };
}
/**
 * Resume an owner-stopped Change Lead only under a valid renewed authorization
 * covering its change. Completed operations, delivery progress and outstanding
 * obligations are kept as they were; nothing is replayed by this transition.
 */
export function resumeStoppedChangeLead(state, input) {
    const assignment = state.changeLeads?.[input.change];
    if (assignment === undefined) {
        return {
            ok: false,
            code: 'ASSIGNMENT_NOT_FOUND',
            reason: `change "${input.change}" has no Change Lead assignment`,
        };
    }
    if (assignment.state !== 'suspended' && assignment.state !== 'stopped') {
        return {
            ok: false,
            code: 'NOT_STOPPED',
            reason: `Change Lead assignment "${assignment.assignmentId}" is ${assignment.state}, not stopped`,
        };
    }
    const authorization = state.authorizations[input.authorizationId];
    if (authorization === undefined ||
        authorization.rootSessionId !== assignment.rootSessionId ||
        !authorization.units.includes(assignment.change)) {
        return {
            ok: false,
            code: 'AUTHORIZATION_REQUIRED',
            reason: 'resuming a stopped Change Lead requires renewed authorization from its root covering the change',
        };
    }
    const executionId = executionIdFor(authorization);
    if (state.stopped[executionId] !== undefined) {
        return {
            ok: false,
            code: 'AUTHORIZATION_STALE',
            reason: 'the renewed authorization resolves to a stopped execution',
        };
    }
    const execution = state.executions[executionId];
    if (execution !== undefined &&
        (execution.state === 'stopped' ||
            execution.state === 'stopping' ||
            execution.state === 'completed' ||
            execution.state === 'failed')) {
        return {
            ok: false,
            code: 'AUTHORIZATION_STALE',
            reason: `the renewed authorization execution is ${execution.state}`,
        };
    }
    const copy = {
        ...assignment,
        state: 'active',
        rootExecutionId: executionId,
        updatedAt: input.now,
    };
    delete copy.stoppedByExecutionId;
    delete copy.sessionReleasedAt;
    const updated = copy;
    return {
        ok: true,
        state: {
            ...state,
            generation: state.generation + 1,
            changeLeads: { ...(state.changeLeads ?? {}), [input.change]: updated },
        },
        assignment: updated,
    };
}
/** Queue-side revocation: every queued message of this execution is obsolete. */
export function revokeQueuedMessagesFor(messages, executionId) {
    const kept = [];
    const revoked = [];
    for (const message of messages) {
        if (message.executionId === executionId)
            revoked.push(message.messageId);
        else
            kept.push(message);
    }
    return { kept, revoked };
}
function errorMessage(error) {
    return error instanceof Error ? error.message : String(error);
}
/**
 * Persist the durable stop first, then revoke queued work and request
 * cancellation of owned operations. Persistence failure performs no side
 * effects. Repeated stops never repeat cancellation or cleanup, even after a
 * partial revocation/cancellation failure; those failures stay visible for the
 * caller to reconcile. Worktrees, dirty files, reviews and pending records are
 * never modified here.
 */
export async function durableStop(state, request, deps) {
    const at = request.at ?? Date.now();
    const transition = applyDurableStop(state, request.executionId, at, request.reason);
    if (!transition.ok) {
        return {
            ok: false,
            executionId: request.executionId,
            code: transition.code,
            message: transition.message,
            retryable: false,
        };
    }
    if (transition.repeated) {
        return {
            ok: true,
            executionId: request.executionId,
            state: transition.state,
            executionState: 'stopped',
            admissionEnabled: false,
            cancellationGeneration: transition.record.generation,
            cancellationRequested: false,
            repeated: true,
            preservedWorktrees: transition.preservedWorktrees,
            preservedEvidence: transition.preservedEvidence,
            revokedMessageIds: [],
            revokedMessagesComplete: false,
            cancellationRequests: [],
            cancellationComplete: false,
            errors: [
                'the repeated stop does not repeat revocation or cancellation; the prior outcome is unconfirmed',
            ],
        };
    }
    try {
        await deps.persistStop(transition.state, transition.record, state);
    }
    catch (error) {
        return {
            ok: false,
            executionId: request.executionId,
            code: 'STOP_NOT_PERSISTED',
            message: `the execution stop was not persisted: ${errorMessage(error)}`,
            retryable: true,
        };
    }
    const errors = [];
    let revokedMessageIds = [];
    let revokedMessagesComplete = true;
    try {
        revokedMessageIds = [
            ...(await deps.revokeQueued(request.executionId, transition.record.generation)),
        ];
    }
    catch (error) {
        revokedMessagesComplete = false;
        errors.push(`queued messages were not revoked: ${errorMessage(error)}`);
    }
    let owned = [];
    let operationsComplete = true;
    try {
        owned = (await deps.ownedOperations(request.executionId))
            .filter((operation) => operation.executionId === request.executionId)
            .sort((left, right) => compareStrings(left.operationId, right.operationId));
    }
    catch (error) {
        operationsComplete = false;
        errors.push(`owned operations could not be listed: ${errorMessage(error)}`);
    }
    const cancellationRequests = [];
    for (const operation of owned) {
        try {
            const requested = await deps.cancelOperation(operation, transition.record.generation);
            if (requested === false) {
                cancellationRequests.push({
                    operationId: operation.operationId,
                    requested: false,
                    error: 'the cancellation request was declined',
                });
            }
            else {
                cancellationRequests.push({ operationId: operation.operationId, requested: true });
            }
        }
        catch (error) {
            cancellationRequests.push({
                operationId: operation.operationId,
                requested: false,
                error: errorMessage(error),
            });
            errors.push(`operation ${operation.operationId} was not cancelled: ${errorMessage(error)}`);
        }
    }
    const cancellationComplete = operationsComplete && cancellationRequests.every((request) => request.requested);
    return {
        ok: true,
        executionId: request.executionId,
        state: transition.state,
        executionState: 'stopped',
        admissionEnabled: false,
        cancellationGeneration: transition.record.generation,
        cancellationRequested: cancellationComplete,
        repeated: false,
        preservedWorktrees: transition.preservedWorktrees,
        preservedEvidence: transition.preservedEvidence,
        revokedMessageIds,
        revokedMessagesComplete,
        cancellationRequests,
        cancellationComplete,
        errors,
    };
}
