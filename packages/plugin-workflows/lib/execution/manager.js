import { execFileSync, spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { managedCompletionRefusal, } from '../gates.js';
import { defaultGit, isAncestor, resolveCommit } from '../git.js';
import { startTagsOf } from '../lanes.js';
import { buildCheckpointCoverage, issueCapacityDeferral, resolveManagedStandaloneLane, } from '../parity.js';
import { hostSubagentRunner, observeSubagentRuntime, SubagentAssignmentError, subagentRuntimeObservable, submitAssignment, } from '../subagent-adapter.js';
import { assessBottlenecks, assessSessionReviewBottlenecks, planSessionReviewActions, sessionReviewCoverageFact, } from './bottlenecks.js';
import { EMPTY_EXECUTION_REGISTRY, evaluateChangeLeadCapability, resolveSessionReviewConfig, SESSION_REVIEW_DEFAULTS, } from './contracts.js';
import { acceptedMainSpecRevision, changeDependencyBlockers, evaluateChangeDependencies, isCanonicalRepoPath, normalizeRepoPath, reconcileDependentInputs, verifiedDependencyCommitParents, } from './dependencies.js';
import { batchFailureRecipients, evaluateLiveReviewExclusion, freezeIntegrationBatch, groupCompatiblePreparedRevisions, integrateRootCandidate, verifyIntegrationBatch as runIntegrationBatchGate, validateBatchCoverage, verifyAdministrativeTransition, verifyBaseTransitionForBatch, } from './integration.js';
import { ASSESSMENT_BOUNDS, captureAssessmentInputs, createAssessmentSchedule, recordAssessmentTrigger, resolveAssessmentRoute, } from './planning.js';
import { projectChangePortfolio, projectExecutionStatus, unavailableExecutionProjection, } from './projection.js';
import { collectSessionReviewRedFlags, } from './redflags.js';
import { executionCoordinationPaths } from './registry.js';
import { verifyArchivedChangeLeadCandidate } from './reviews.js';
import { computeSchedulingCapacity, createSystemSchedulerClock, ExecutionScheduler, evaluateReviewLaneAction, replaceChangeLeadOwner, verifyCapacityWait, } from './scheduler.js';
import { createInMemoryExecutionService, executionFailure, } from './scope.js';
import { advanceSessionReviewClocks, appendSessionReviewRecord, recordSessionReviewActivity as applySessionReviewActivity, applyValidatedSessionReview, captureSessionReview, claimDueSessions, closeSessionReview, observeSessionReview, pauseSessionReview, rebaseSessionReviewClocks, replaceRedFlags, sessionReviewState, sessionReviewUsage, validateSessionReviewResult, } from './session-review.js';
import { admitChangeLeadSubordinate, resumeStoppedChangeLead } from './stop.js';
import { prepareChangeLeadWorkspace, prepareExecutionWorktree } from './worktrees.js';
const STATE_VERSION = 1;
const STATE_DOMAIN = 'workflows/execution-state/v1';
const STATE_FILE = 'workflows-state.json';
const LOCK_TIMEOUT_MS = 5_000;
const LOCK_RETRY_MS = 10;
const LOCK_STALE_MS = 10_000;
const RECONCILE_INTERVAL_MS = 5_000;
class ManagerStateError extends Error {
    code;
    constructor(code, message) {
        super(message);
        this.code = code;
    }
}
function isRecord(value) {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}
function foldPath(value) {
    const normalized = resolve(value).replaceAll('\\', '/').replace(/\/+$/u, '');
    return process.platform === 'win32' ? normalized.toLowerCase() : normalized;
}
function validState(value) {
    if (!isRecord(value))
        return false;
    if (value.version !== 1 ||
        typeof value.generation !== 'number' ||
        !Number.isSafeInteger(value.generation) ||
        value.generation < 0) {
        return false;
    }
    for (const key of [
        'executions',
        'authorizations',
        'lanes',
        'assignments',
        'triggers',
        'assessments',
        'bottlenecks',
        'waits',
        'stopped',
    ]) {
        if (!isRecord(value[key]))
            return false;
    }
    for (const [id, stop] of Object.entries(value.stopped)) {
        if (!isRecord(stop) || typeof stop.generation !== 'number' || typeof stop.at !== 'number') {
            return false;
        }
        const execution = value.executions[id];
        if (!isRecord(execution))
            return false;
        if (execution.state !== 'stopped' && execution.state !== 'stopping') {
            return false;
        }
        if (typeof execution.cancellationGeneration !== 'number' ||
            execution.cancellationGeneration < stop.generation) {
            return false;
        }
    }
    return true;
}
function validStoredState(value) {
    if (!isRecord(value) || value.version !== STATE_VERSION)
        return undefined;
    if (value.signature !== undefined && typeof value.signature !== 'string')
        return undefined;
    if (!validState(value.state))
        return undefined;
    return value;
}
function cloneState(state) {
    return structuredClone(state);
}
function mergePreservingStops(previous, proposed) {
    const stopped = {
        ...previous.stopped,
    };
    for (const [id, stop] of Object.entries(proposed.stopped ?? {})) {
        const existing = stopped[id];
        if (existing === undefined || stop.generation > existing.generation)
            stopped[id] = stop;
    }
    const executions = { ...proposed.executions };
    for (const [id, execution] of Object.entries(previous.executions)) {
        if (executions[id] === undefined)
            executions[id] = execution;
    }
    for (const [id, stop] of Object.entries(stopped)) {
        const previousExecution = previous.executions[id];
        const proposedExecution = executions[id];
        const base = previousExecution?.state === 'stopped' ? previousExecution : proposedExecution;
        if (base === undefined)
            continue;
        executions[id] = {
            ...base,
            state: 'stopped',
            cancellationGeneration: Math.max(base.cancellationGeneration, stop.generation),
            assessmentsDue: previousExecution?.assessmentsDue ?? base.assessmentsDue,
            nextAssessmentAt: null,
        };
    }
    const assignments = { ...previous.assignments };
    const attemptRank = (attempt) => {
        switch (attempt.attemptState) {
            case 'intent':
                return 0;
            case 'submitted':
                return 1;
            case 'accepted':
                return 2;
            case 'failed':
                return 2;
            case 'confirmed':
                return 3;
            case 'exited':
                return 4;
            default:
                return 0;
        }
    };
    for (const [id, attempt] of Object.entries(proposed.assignments)) {
        const prior = previous.assignments[id];
        if (stopped[attempt.executionId] !== undefined) {
            if (prior !== undefined)
                assignments[id] = prior;
            else
                delete assignments[id];
            continue;
        }
        if (prior !== undefined && attemptRank(prior) > attemptRank(attempt)) {
            assignments[id] = prior;
            continue;
        }
        const previousStart = prior?.hostStartSequence;
        assignments[id] =
            previousStart !== undefined &&
                attempt.hostStartSequence === undefined
                ? { ...attempt, hostStartSequence: previousStart }
                : attempt;
    }
    const previousManager = previous;
    const proposedManager = proposed;
    const processedOwnerEvents = {
        ...(previousManager.processedOwnerEvents ?? {}),
        ...(proposedManager.processedOwnerEvents ?? {}),
    };
    const pendingIntakes = proposed.generation > previous.generation && proposedManager.pendingIntakes !== undefined
        ? proposedManager.pendingIntakes
        : previousManager.pendingIntakes;
    const eventSequence = Math.max(previousManager.eventSequence ?? 0, proposedManager.eventSequence ?? 0);
    const assessmentSchedules = {
        ...(previousManager.assessmentSchedules ?? {}),
        ...(proposedManager.assessmentSchedules ?? {}),
    };
    for (const [id, previousSchedule] of Object.entries(previousManager.assessmentSchedules ?? {})) {
        const proposedSchedule = proposedManager.assessmentSchedules?.[id];
        if (proposedSchedule === undefined)
            continue;
        const rank = (schedule) => [
            schedule.terminal === null ? 1 : 0,
            schedule.lastValidatedAt ?? -1,
            schedule.lastInitiatedAt ?? -1,
            schedule.initiatedCount,
            schedule.triggerOrdinal,
        ];
        const previousRank = rank(previousSchedule);
        const proposedRank = rank(proposedSchedule);
        let keepProposed = true;
        for (let index = 0; index < previousRank.length; index += 1) {
            const left = previousRank[index] ?? 0;
            const right = proposedRank[index] ?? 0;
            if (left === right)
                continue;
            keepProposed = right > left;
            break;
        }
        assessmentSchedules[id] = keepProposed ? proposedSchedule : previousSchedule;
    }
    const sessionReviewSignals = {
        ...(previousManager.sessionReviewSignals ?? {}),
        ...(proposedManager.sessionReviewSignals ?? {}),
    };
    const leadObligations = {
        ...(previousManager.leadObligations ?? {}),
        ...(proposedManager.leadObligations ?? {}),
    };
    for (const [id, previousObligation] of Object.entries(previousManager.leadObligations ?? {})) {
        const proposedObligation = proposedManager.leadObligations?.[id];
        if (proposedObligation === undefined)
            continue;
        leadObligations[id] =
            previousObligation.state === 'delivered' && proposedObligation.state !== 'delivered'
                ? previousObligation
                : proposedObligation;
    }
    const queuedLeadMessages = {
        ...(previousManager.queuedLeadMessages ?? {}),
        ...(proposedManager.queuedLeadMessages ?? {}),
    };
    const workerStartDeclarations = {
        ...(previousManager.workerStartDeclarations ?? {}),
        ...(proposedManager.workerStartDeclarations ?? {}),
    };
    const remedyDeclarations = {
        ...(previousManager.remedyDeclarations ?? {}),
        ...(proposedManager.remedyDeclarations ?? {}),
    };
    const changeLeads = { ...(previous.changeLeads ?? {}), ...(proposed.changeLeads ?? {}) };
    const changeDependencies = proposed.changeDependencies !== undefined
        ? proposed.changeDependencies
        : (previous.changeDependencies ?? {});
    const integrationBatches = {
        ...(previous.integrationBatches ?? {}),
        ...(proposed.integrationBatches ?? {}),
    };
    return {
        ...proposed,
        version: 1,
        generation: Math.max(previous.generation, proposed.generation),
        stopped,
        executions,
        authorizations: { ...previous.authorizations, ...proposed.authorizations },
        lanes: { ...previous.lanes, ...proposed.lanes },
        assignments,
        triggers: { ...previous.triggers, ...proposed.triggers },
        assessments: { ...previous.assessments, ...proposed.assessments },
        bottlenecks: { ...previous.bottlenecks, ...proposed.bottlenecks },
        waits: { ...previous.waits, ...proposed.waits },
        observationSequences: {
            ...previous.observationSequences,
            ...proposed.observationSequences,
        },
        ...(Object.keys(processedOwnerEvents).length === 0 ? {} : { processedOwnerEvents }),
        ...(pendingIntakes === undefined ? {} : { pendingIntakes }),
        ...(eventSequence === 0 ? {} : { eventSequence }),
        ...(Object.keys(assessmentSchedules).length === 0 ? {} : { assessmentSchedules }),
        ...(Object.keys(leadObligations).length === 0 ? {} : { leadObligations }),
        ...(Object.keys(queuedLeadMessages).length === 0 ? {} : { queuedLeadMessages }),
        ...(Object.keys(workerStartDeclarations).length === 0 ? {} : { workerStartDeclarations }),
        ...(Object.keys(remedyDeclarations).length === 0 ? {} : { remedyDeclarations }),
        ...(Object.keys(changeLeads).length === 0 ? {} : { changeLeads }),
        ...(Object.keys(changeDependencies).length === 0 ? {} : { changeDependencies }),
        ...(Object.keys(integrationBatches).length === 0 ? {} : { integrationBatches }),
        ...(Object.keys(sessionReviewSignals).length === 0 ? {} : { sessionReviewSignals }),
        ...((proposed.sessionReviews ?? previous.sessionReviews) === undefined
            ? {}
            : { sessionReviews: proposed.sessionReviews ?? previous.sessionReviews }),
    };
}
function sleep(milliseconds) {
    return new Promise((resolvePromise) => setTimeout(resolvePromise, milliseconds));
}
function inputReconciliationObligationIds(predecessor, revision) {
    return [`reconcile:${predecessor}@${revision}`, `reverify:${predecessor}@${revision}`];
}
function isInputReconciliationObligation(id) {
    return id.startsWith('reconcile:') || id.startsWith('reverify:');
}
function withLeadObligation(assignment, obligation, now) {
    return {
        ...assignment,
        obligations: [...new Set([...assignment.obligations, obligation])],
        delivery: {
            ...assignment.delivery,
            outstanding: [...new Set([...assignment.delivery.outstanding, obligation])],
        },
        updatedAt: now,
    };
}
function isIntegrationReturnKind(obligation) {
    return (obligation.kind === 'verification_failure' ||
        obligation.kind === 'merge_conflict' ||
        obligation.kind === 'authorization_blocked');
}
function resolveIntegrationReturn(state, obligation) {
    if (obligation.change === undefined || obligation.assignmentId === undefined) {
        return { kind: 'ready', recipient: obligation.rootSessionId };
    }
    const assignment = Object.values(state.changeLeads ?? {}).find((entry) => entry.change === obligation.change && entry.assignmentId === obligation.assignmentId);
    if (assignment === undefined ||
        assignment.state !== 'active' ||
        assignment.leadSessionId === undefined) {
        return { kind: 'inactive' };
    }
    const summary = state.executions[obligation.executionId];
    const closed = summary === undefined ||
        summary.state === 'stopped' ||
        summary.state === 'stopping' ||
        summary.state === 'completed' ||
        summary.state === 'failed' ||
        state.stopped[obligation.executionId] !== undefined;
    if (closed)
        return { kind: 'blocked', reason: 'the execution is stopped or terminal' };
    if (summary.cancellationGeneration !== obligation.generation) {
        return {
            kind: 'blocked',
            reason: 'the execution generation changed after the return was recorded',
        };
    }
    return { kind: 'ready', recipient: assignment.leadSessionId };
}
function resolveWorkerReturn(state, obligation) {
    let change = obligation.change;
    if (change === undefined) {
        const summary = state.executions[obligation.executionId];
        const lane = summary?.lanes.find((entry) => entry.id === obligation.laneId);
        const unit = summary?.units.find((entry) => entry.id === lane?.unitId);
        change = unit?.change;
    }
    const assignment = change === undefined ? undefined : state.changeLeads?.[change];
    if (assignment !== undefined) {
        if (assignment.state !== 'active' || assignment.leadSessionId === undefined) {
            return { kind: 'waiting' };
        }
        return { kind: 'ready', recipient: assignment.leadSessionId };
    }
    const summary = state.executions[obligation.executionId];
    const recipient = summary?.rootSessionId ??
        (obligation.rootSessionId === '' ? undefined : obligation.rootSessionId);
    return recipient === undefined ? { kind: 'waiting' } : { kind: 'ready', recipient };
}
function rootIntegrationOwnershipDenial(state, ownerSessionId, changes) {
    if (ownerSessionId.trim() === '') {
        return 'the root integration caller session is missing';
    }
    for (const change of changes) {
        const assignment = state.changeLeads?.[change];
        if (assignment === undefined) {
            return `change "${change}" has no Change Lead assignment owned by this root session`;
        }
        if (assignment.rootSessionId !== ownerSessionId) {
            return `change "${change}" belongs to another root session`;
        }
        const execution = state.executions[assignment.rootExecutionId];
        if (execution === undefined || execution.rootSessionId !== ownerSessionId) {
            return `change "${change}" has no owning root execution for this session`;
        }
        const authorization = state.authorizations[execution.authorizationId];
        if (authorization === undefined || authorization.rootSessionId !== ownerSessionId) {
            return `change "${change}" has no root authorization for this session`;
        }
        if (state.stopped[execution.executionId] !== undefined ||
            execution.state === 'stopping' ||
            execution.state === 'stopped' ||
            execution.state === 'completed' ||
            execution.state === 'failed') {
            return `the owning root execution for change "${change}" is stopped or terminal`;
        }
    }
    return undefined;
}
function leadReturnObligationFor(state, assignment, workspace, kind, obligationId, change, reason, now) {
    const summary = state.executions[assignment.rootExecutionId];
    return {
        obligationId,
        executionId: assignment.rootExecutionId,
        rootSessionId: assignment.leadSessionId ?? assignment.rootSessionId,
        workspace,
        assignmentId: assignment.assignmentId,
        kind,
        change,
        state: 'pending',
        attempts: 0,
        maxAttempts: 3,
        generation: summary?.cancellationGeneration ?? 0,
        createdAt: now,
        updatedAt: now,
        reason,
    };
}
function assignmentSatisfiesCompletionBoundary(assignment, boundary) {
    const delivery = assignment.delivery;
    const clean = assignment.obligations.length === 0 && delivery.outstanding.length === 0;
    if (!clean)
        return false;
    if (boundary === 'integrate') {
        return (assignment.state === 'delivered' &&
            delivery.milestone === 'merged' &&
            delivery.mergedRevision !== undefined);
    }
    if (boundary === 'archive') {
        return (assignment.state !== 'stopped' &&
            assignment.state !== 'suspended' &&
            assignment.state !== 'replaced' &&
            delivery.archivedRevision !== undefined &&
            (delivery.milestone === 'ready_for_merge' ||
                delivery.milestone === 'merged' ||
                assignment.state === 'delivered'));
    }
    return (assignment.state !== 'stopped' &&
        assignment.state !== 'suspended' &&
        assignment.state !== 'replaced' &&
        delivery.implementationRevision !== undefined &&
        (delivery.verificationRevision !== undefined || delivery.verificationInputDigest !== undefined));
}
function dependencyFactsForLeads(state) {
    const facts = [];
    for (const lead of Object.values(state.changeLeads ?? {})) {
        const delivery = lead.delivery;
        const contractRevision = parentInputRevisionFor('contract', delivery);
        if (contractRevision !== undefined) {
            facts.push({
                kind: 'contract_committed',
                targetId: lead.change,
                revision: contractRevision,
            });
        }
        const implementationRevision = delivery.implementationRevision ?? delivery.mergedRevision;
        if (implementationRevision !== undefined) {
            facts.push({
                kind: 'implementation_ready',
                targetId: lead.change,
                revision: implementationRevision,
            });
        }
        if (delivery.archivedRevision !== undefined) {
            facts.push({
                kind: 'change_archived',
                targetId: lead.change,
                revision: delivery.archivedRevision,
            });
            const accepted = acceptedMainSpecRevision(state, lead);
            if (accepted !== undefined) {
                facts.push({
                    kind: 'main_spec_accepted',
                    targetId: lead.change,
                    revision: accepted,
                });
            }
        }
        if (delivery.mergedRevision !== undefined) {
            facts.push({
                kind: 'integrated',
                targetId: lead.change,
                revision: delivery.mergedRevision,
            });
        }
        if (delivery.verificationRevision !== undefined) {
            facts.push({
                kind: 'review_passed',
                targetId: lead.change,
                revision: delivery.verificationRevision,
            });
        }
    }
    return facts;
}
function gitAncestorAt(cwd, ancestor, descendant, cache) {
    if (ancestor === descendant)
        return true;
    const key = `${cwd}\u0000${ancestor}\u0000${descendant}`;
    const cached = cache.get(key);
    if (cached !== undefined)
        return cached;
    let result = false;
    try {
        execFileSync('git', ['merge-base', '--is-ancestor', ancestor, descendant], {
            cwd,
            stdio: 'ignore',
            windowsHide: true,
            timeout: 5_000,
        });
        result = true;
    }
    catch {
        result = false;
    }
    cache.set(key, result);
    return result;
}
function observedLaneRevision(lane) {
    if (lane.worktree === undefined || lane.worktree === '')
        return undefined;
    try {
        const head = execFileSync('git', ['rev-parse', 'HEAD'], {
            cwd: lane.worktree,
            encoding: 'utf8',
            stdio: ['ignore', 'pipe', 'ignore'],
            windowsHide: true,
            timeout: 5_000,
        }).trim();
        return head === '' ? undefined : head;
    }
    catch {
        return undefined;
    }
}
/**
 * Verified Git ancestry and per-lane checkout observations for the standard
 * planning path. Every edge is confirmed with git merge-base --is-ancestor.
 */
function verifiedDependencyWorld(workspace, state) {
    const dependencies = Object.values(state.changeDependencies ?? {});
    const lanesByChange = new Map();
    const idCounts = new Map();
    for (const execution of Object.values(state.executions)) {
        for (const lane of execution.lanes) {
            const unit = execution.units.find((entry) => entry.id === lane.unitId);
            const change = unit?.change;
            if (change === undefined)
                continue;
            const revision = observedLaneRevision(lane);
            const list = lanesByChange.get(change) ?? [];
            list.push({
                executionId: execution.executionId,
                lane,
                ...(revision === undefined ? {} : { revision }),
            });
            lanesByChange.set(change, list);
            idCounts.set(lane.id, (idCounts.get(lane.id) ?? 0) + 1);
        }
    }
    const checkouts = {};
    for (const [change, entries] of lanesByChange) {
        for (const entry of entries) {
            if (entry.revision === undefined)
                continue;
            checkouts[`${entry.executionId}:${entry.lane.id}`] = entry.revision;
            if (idCounts.get(entry.lane.id) === 1)
                checkouts[entry.lane.id] = entry.revision;
            if (entry.lane.worktree !== undefined && entry.lane.worktree !== '') {
                checkouts[entry.lane.worktree] = entry.revision;
            }
            if (entries.length === 1)
                checkouts[change] = entry.revision;
        }
    }
    const commitParents = {};
    const cache = new Map();
    const addParent = (child, parent) => {
        if (child === parent)
            return;
        commitParents[child] = [...new Set([...(commitParents[child] ?? []), parent])];
    };
    for (const dependency of dependencies) {
        const parent = state.changeLeads?.[dependency.predecessor];
        if (parent === undefined)
            continue;
        const actual = parentInputRevisionFor(dependency.kind, parent.delivery);
        const pinned = dependencyAppliedRevision(dependency) ?? actual;
        if (pinned === undefined)
            continue;
        const cwd = workspace !== '' ? workspace : parent.canonicalWorkspace;
        if (actual !== undefined && actual !== pinned && gitAncestorAt(cwd, pinned, actual, cache)) {
            addParent(actual, pinned);
        }
        for (const entry of lanesByChange.get(dependency.change) ?? []) {
            if (entry.revision !== undefined &&
                entry.revision !== pinned &&
                gitAncestorAt(cwd, pinned, entry.revision, cache)) {
                addParent(entry.revision, pinned);
            }
        }
    }
    return { facts: [], commitParents, checkouts };
}
function parentInputRevisionFor(kind, delivery) {
    if (kind === 'completion')
        return delivery.archivedRevision;
    if (kind === 'contract')
        return delivery.contractRevision;
    return delivery.implementationRevision ?? delivery.mergedRevision;
}
function dependencyAppliedRevision(dependency) {
    // Prefer the confirmed applied revision; a changed declaration keeps its required pin separate.
    return dependency.appliedRevision ?? dependency.requiredRevision;
}
function executionCompletionBoundary(state, assignment) {
    const summary = state.executions[assignment.rootExecutionId];
    const authorization = summary === undefined ? undefined : state.authorizations[summary.authorizationId];
    return authorization?.completion ?? 'implement';
}
function pendingInputReconciliationIds(state, change) {
    const pending = [];
    for (const dependency of Object.values(state.changeDependencies ?? {})) {
        if (dependency.change !== change)
            continue;
        const parent = state.changeLeads?.[dependency.predecessor];
        if (parent === undefined)
            continue;
        const currentParent = parentInputRevisionFor(dependency.kind, parent.delivery);
        const applied = dependencyAppliedRevision(dependency);
        if (currentParent === undefined || applied === undefined || applied === currentParent)
            continue;
        pending.push(...inputReconciliationObligationIds(dependency.predecessor, currentParent));
    }
    return [...new Set(pending)];
}
function dependencyVerificationInputs(state, change) {
    const inputs = {};
    for (const dependency of Object.values(state.changeDependencies ?? {})) {
        if (dependency.change !== change)
            continue;
        const parent = state.changeLeads?.[dependency.predecessor];
        const revision = parent === undefined
            ? dependencyAppliedRevision(dependency)
            : parentInputRevisionFor(dependency.kind, parent.delivery);
        if (revision !== undefined)
            inputs[`${dependency.predecessor}:${dependency.kind}`] = revision;
    }
    return inputs;
}
function withInputReconciliationObligations(assignment, predecessor, revision, now) {
    const added = inputReconciliationObligationIds(predecessor, revision);
    const obligations = [...new Set([...assignment.obligations, ...added])];
    const outstanding = [...new Set([...assignment.delivery.outstanding, ...added])];
    const delivery = {
        ...assignment.delivery,
        milestone: assignment.delivery.milestone === 'prepared_for_verification' ||
            assignment.delivery.milestone === 'ready_for_merge'
            ? 'implementing'
            : assignment.delivery.milestone,
        outstanding,
    };
    delete delivery.verificationBatchId;
    delete delivery.verificationRevision;
    delete delivery.verificationInputDigest;
    return {
        ...assignment,
        obligations,
        delivery: delivery,
        updatedAt: now,
    };
}
function applyParentInputReconciliation(input) {
    const leads = { ...(input.state.changeLeads ?? {}) };
    const dependencies = Object.values(input.state.changeDependencies ?? {}).filter((dependency) => dependency.predecessor === input.parentChange);
    if (dependencies.length === 0)
        return { changeLeads: leads, changed: false };
    const affectedConsumers = new Map();
    const addAffected = (consumer, predecessor, newRevision) => {
        const entries = affectedConsumers.get(consumer) ?? [];
        if (!entries.some((entry) => entry.predecessor === predecessor && entry.newRevision === newRevision)) {
            entries.push({ predecessor, newRevision });
        }
        affectedConsumers.set(consumer, entries);
    };
    const observations = [];
    const previousContract = input.previous.contractRevision;
    const updatedContract = input.updated.contractRevision;
    if (updatedContract !== undefined && previousContract !== updatedContract) {
        observations.push({
            kinds: ['contract'],
            update: {
                change: input.parentChange,
                previousRevision: previousContract ?? '',
                newRevision: updatedContract,
            },
        });
    }
    if (input.updated.implementationRevision !== input.previous.implementationRevision) {
        const updatedImplementation = input.updated.implementationRevision ?? input.updated.mergedRevision;
        const previousImplementation = input.previous.implementationRevision ?? input.previous.mergedRevision;
        if (updatedImplementation !== undefined && updatedImplementation !== previousImplementation) {
            observations.push({
                kinds: ['implementation'],
                update: {
                    change: input.parentChange,
                    previousRevision: previousImplementation ?? '',
                    newRevision: updatedImplementation,
                },
            });
        }
    }
    else if (input.updated.mergedRevision !== input.previous.mergedRevision) {
        if (input.updated.implementationRevision === undefined) {
            const updatedImplementation = input.updated.mergedRevision;
            if (updatedImplementation !== undefined) {
                observations.push({
                    kinds: ['implementation'],
                    update: {
                        change: input.parentChange,
                        previousRevision: input.previous.mergedRevision ?? '',
                        newRevision: updatedImplementation,
                    },
                });
            }
        }
    }
    if (input.updated.archivedRevision !== undefined &&
        input.previous.archivedRevision !== input.updated.archivedRevision) {
        observations.push({
            kinds: ['completion'],
            update: {
                change: input.parentChange,
                previousRevision: input.previous.archivedRevision ?? '',
                newRevision: input.updated.archivedRevision,
            },
        });
    }
    for (const observation of observations) {
        const tracked = dependencies
            .filter((dependency) => observation.kinds.includes(dependency.kind) && leads[dependency.change] !== undefined)
            .map((dependency) => ({
            consumer: dependency.change,
            predecessor: dependency.predecessor,
            kind: dependency.kind,
            ...(dependencyAppliedRevision(dependency) === undefined
                ? {}
                : { pinnedRevision: dependencyAppliedRevision(dependency) }),
        }));
        if (tracked.length === 0)
            continue;
        const result = reconcileDependentInputs({ tracked, updates: [observation.update] });
        for (const affected of result.affected) {
            addAffected(affected.consumer, affected.predecessor, affected.newRevision);
        }
    }
    let changed = false;
    for (const [consumerChange, entries] of affectedConsumers) {
        let current = leads[consumerChange];
        if (current === undefined || current.state === 'delivered' || current.state === 'replaced') {
            continue;
        }
        for (const entry of entries) {
            const next = withInputReconciliationObligations(current, entry.predecessor, entry.newRevision, input.now);
            if (JSON.stringify(next) !== JSON.stringify(current)) {
                current = next;
                leads[consumerChange] = next;
                changed = true;
            }
        }
    }
    return { changeLeads: leads, changed };
}
const localQueues = new Map();
function serialize(key, action) {
    const previous = localQueues.get(key) ?? Promise.resolve();
    const next = previous.then(action, action);
    localQueues.set(key, next.catch(() => undefined));
    return next;
}
async function acquireDirectoryLock(lock, timeoutMs = LOCK_TIMEOUT_MS) {
    await mkdir(dirname(lock), { recursive: true, mode: 0o700 });
    const token = `${String(process.pid)}-${randomUUID()}`;
    const staged = `${lock}.${token}.tmp`;
    await mkdir(staged, { recursive: true, mode: 0o700 });
    const ownerPath = join(staged, 'owner.json');
    await writeFile(ownerPath, JSON.stringify({ token, pid: process.pid, at: Date.now() }), 'utf8');
    const release = async () => {
        try {
            const raw = JSON.parse(await readFile(join(lock, 'owner.json'), 'utf8'));
            if (!isRecord(raw) || raw.token !== token)
                return;
            const released = `${lock}.released.${token}`;
            await rename(lock, released).catch(() => undefined);
            await rm(released, { recursive: true, force: true }).catch(() => undefined);
        }
        catch {
            // A lock already released or reclaimed by another owner is left alone.
        }
    };
    const deadline = Date.now() + timeoutMs;
    for (;;) {
        try {
            await rename(staged, lock);
            return release;
        }
        catch (error) {
            const code = error.code;
            if (code !== 'EEXIST' && code !== 'EPERM' && code !== 'EACCES' && code !== 'ENOTEMPTY') {
                await rm(staged, { recursive: true, force: true }).catch(() => undefined);
                throw new ManagerStateError('lock_failed', 'the execution state lock could not be taken');
            }
            let abandoned = false;
            try {
                const owner = JSON.parse(await readFile(join(lock, 'owner.json'), 'utf8'));
                if (isRecord(owner) && typeof owner.pid === 'number' && owner.pid !== process.pid) {
                    try {
                        process.kill(owner.pid, 0);
                    }
                    catch (killError) {
                        abandoned = killError.code === 'ESRCH';
                    }
                }
            }
            catch {
                try {
                    abandoned = Date.now() - (await stat(lock)).mtimeMs > LOCK_STALE_MS;
                }
                catch {
                    // The owner may have released it between checks.
                }
            }
            if (abandoned) {
                const dead = `${lock}.dead.${token}`;
                try {
                    await rename(lock, dead);
                    await rm(dead, { recursive: true, force: true });
                    continue;
                }
                catch {
                    // Another process reclaimed or released it.
                }
            }
            if (Date.now() >= deadline) {
                await rm(staged, { recursive: true, force: true }).catch(() => undefined);
                throw new ManagerStateError('lock_failed', 'the execution state lock is held by another process');
            }
            await sleep(LOCK_RETRY_MS);
        }
    }
}
export class ContinuousExecutionManager {
    config;
    enabled;
    sessionReviewConfig;
    sessionReviewEnabled;
    options;
    sessionReviewConfigured;
    sessionReviewHydrated = new Set();
    sessionReviewRunning = new Set();
    reviewProcessSessions = new Set();
    stateFiles = new Map();
    repositoryKeys = new Map();
    observationQueues = new Map();
    deferredObservations = new Map();
    flushingObservations = new Set();
    writeQueues = new Map();
    knownWorkspaces = new Set();
    reconcileQueues = new Map();
    activationControllers = new Map();
    integrationVerifications = new Set();
    disposed = false;
    onExecution;
    timer;
    constructor(options) {
        this.options = options;
        this.config = options.config;
        this.enabled = options.config.enabled;
        const resolvedSessionReview = resolveSessionReviewConfig(options.sessionReview);
        this.sessionReviewConfig = resolvedSessionReview.ok
            ? resolvedSessionReview.config
            : { ...SESSION_REVIEW_DEFAULTS };
        this.sessionReviewEnabled = this.sessionReviewConfig.enabled;
        this.sessionReviewConfigured = options.sessionReview !== undefined;
        this.onExecution = options.onAdmit;
        if ((this.enabled && options.runtime !== undefined) ||
            (this.sessionReviewConfigured && this.sessionReviewEnabled)) {
            this.timer = setInterval(() => {
                void this.reconcileAll();
            }, RECONCILE_INTERVAL_MS);
            this.timer.unref?.();
        }
    }
    now() {
        return this.options.now?.() ?? Date.now();
    }
    sessionReviewIntervalMs() {
        return this.sessionReviewConfig.activeIntervalMinutes * 60_000;
    }
    stripReviewProcessSessions(review) {
        if (this.reviewProcessSessions.size === 0)
            return review;
        const sessions = { ...review.sessions };
        let changed = false;
        for (const id of this.reviewProcessSessions) {
            if (sessions[id] === undefined)
                continue;
            delete sessions[id];
            changed = true;
        }
        return changed ? { ...review, sessions } : review;
    }
    async mutateSessionReview(workspace, at, mutate) {
        const key = foldPath(workspace);
        let result;
        let changed = false;
        try {
            await this.mutateLocked(workspace, async (base) => {
                const original = sessionReviewState(base);
                const hydrated = this.sessionReviewHydrated.has(key);
                const rebased = hydrated ? original : rebaseSessionReviewClocks(original, at);
                const cleaned = this.stripReviewProcessSessions(rebased);
                const mutated = mutate(cleaned, base);
                result = mutated.result;
                changed = mutated.changed || cleaned !== original || mutated.review !== cleaned;
                return {
                    state: changed ? { ...base, sessionReviews: mutated.review } : base,
                    changed,
                    result: undefined,
                };
            });
            if (changed)
                this.sessionReviewHydrated.add(key);
        }
        catch {
            // Session review bookkeeping is contained; the next event reconciles it.
        }
        return result;
    }
    redFlagInputFor(review, base, now, signals, rootSessionId) {
        const allSessions = Object.values(review.sessions);
        const sessions = rootSessionId === undefined
            ? allSessions
            : allSessions.filter((session) => session.rootSessionId === rootSessionId);
        const treeSessionIds = new Set(sessions.map((session) => session.sessionId));
        const agents = sessions.map((session) => ({
            sessionId: session.sessionId,
            ...(session.parentSessionId === undefined
                ? {}
                : { parentSessionId: session.parentSessionId }),
            role: session.role,
            state: session.status === 'active'
                ? 'active'
                : session.status === 'stopped'
                    ? 'stopped'
                    : session.status === 'completed'
                        ? 'completed'
                        : session.lastActivityKind === 'subagent_end'
                            ? 'exited'
                            : session.pauseReason === 'owner_decision'
                                ? 'blocked'
                                : 'paused',
            ...(session.lastProgressAt === undefined ? {} : { lastProgressAt: session.lastProgressAt }),
            openObligationIds: session.obligations
                .filter((obligation) => obligation.status === 'open')
                .map((obligation) => obligation.id),
            ...(session.lastActivityKind === undefined
                ? {}
                : { lastActivityKind: session.lastActivityKind }),
        }));
        const obligations = sessions.flatMap((session) => session.obligations.filter((obligation) => obligation.status === 'open'));
        const ownerDecisions = Object.values(review.ownerDecisions)
            .filter((decision) => rootSessionId === undefined ||
            decision.sessionId === rootSessionId ||
            treeSessionIds.has(decision.sessionId))
            .map((decision) => ({
            id: decision.id,
            sessionId: decision.sessionId,
            question: decision.question,
            requestedAt: decision.requestedAt,
            status: decision.status,
            ...(decision.answer === undefined ? {} : { answer: decision.answer }),
            ...(decision.releaseCondition === undefined
                ? {}
                : { releaseCondition: decision.releaseCondition }),
        }));
        const efforts = sessions
            .filter((session) => session.status === 'active' && session.activeMs > 0)
            .map((session) => ({
            subject: session.sessionId,
            sessionId: session.sessionId,
            baseline: {
                at: session.firstSeenAt,
                activeMs: 0,
                inputTokens: 0,
                outputTokens: 0,
            },
            current: {
                at: now,
                activeMs: session.activeMs,
                inputTokens: session.tokens?.input ?? 0,
                outputTokens: session.tokens?.output ?? 0,
            },
            ...(session.lastProgressAt === undefined
                ? {}
                : { lastVerifiedProgressAt: session.lastProgressAt }),
            progress: session.lastProgressAt === undefined
                ? []
                : [{ at: session.lastProgressAt, evidence: 'verified progress observed' }],
        }));
        const scopedExecutions = rootSessionId === undefined
            ? Object.values(base.executions)
            : Object.values(base.executions).filter((summary) => summary.rootSessionId === rootSessionId);
        const waits = [
            ...sessions
                .filter((session) => session.status === 'paused' && session.pauseReason === 'owner_decision')
                .map((session) => ({
                id: `owner-wait:${session.sessionId}`,
                kind: 'decision',
                waitingSince: session.updatedAt,
                progressBlocked: true,
                reason: 'waiting for the owner decision',
                owner: session.rootSessionId,
                subject: session.sessionId,
            })),
            ...scopedExecutions.flatMap((summary) => summary.lanes.flatMap((lane) => lane.capacityWait === undefined || !treeSessionIds.has(lane.capacityWait.ownerSessionId)
                ? []
                : [
                    {
                        id: `capacity:${summary.executionId}:${lane.id}`,
                        kind: 'resource',
                        waitingSince: lane.capacityWait.firstWaitingAt,
                        progressBlocked: true,
                        reason: lane.capacityWait.releaseCondition,
                        owner: summary.rootSessionId,
                        subject: lane.id,
                    },
                ])),
        ];
        const executions = scopedExecutions.filter((summary) => summary.state !== 'stopped' &&
            summary.state !== 'stopping' &&
            summary.state !== 'completed' &&
            summary.state !== 'failed');
        const lanes = executions.flatMap((summary) => summary.lanes);
        const freeWriteSlots = executions.reduce((free, summary) => {
            const occupied = summary.lanes.filter((lane) => ['reserved', 'preparing', 'starting', 'running', 'recovering'].includes(lane.state)).length;
            return free + Math.max(0, Math.min(summary.writingLimit, summary.maxWriteLanes) - occupied);
        }, 0);
        const capacityObservation = lanes.length === 0
            ? undefined
            : {
                freeWriteSlots,
                lanes: lanes.map((lane) => ({
                    laneId: lane.id,
                    independent: lane.dependencies.length === 0,
                    ready: lane.state === 'ready' || lane.state === 'planned',
                    mode: lane.mode,
                    hasActiveWriter: ['reserved', 'preparing', 'starting', 'running'].includes(lane.state),
                })),
            };
        return {
            now,
            previousFlags: Object.values(review.redFlags),
            ...(signals ?? {}),
            agents,
            obligations,
            ownerDecisions,
            efforts,
            waits,
            ...(capacityObservation === undefined ? {} : { capacity: capacityObservation }),
        };
    }
    mergeSessionReviewSignals(signals, sessionIds) {
        if (signals === undefined)
            return undefined;
        const entries = [...sessionIds]
            .sort()
            .map((id) => signals[id])
            .filter((entry) => entry !== undefined);
        if (entries.length === 0)
            return undefined;
        let merged = {};
        const reviewRounds = [];
        const seenRounds = new Set();
        const commandAttempts = [];
        const seenAttempts = new Set();
        for (const entry of entries) {
            merged = { ...merged, ...entry };
            for (const round of entry.reviewRounds ?? []) {
                if (seenRounds.has(round.id))
                    continue;
                seenRounds.add(round.id);
                reviewRounds.push(round);
            }
            for (const attempt of entry.commandAttempts ?? []) {
                const key = `${attempt.sessionId}\u0000${attempt.callId}`;
                if (seenAttempts.has(key))
                    continue;
                seenAttempts.add(key);
                commandAttempts.push(attempt);
            }
        }
        return {
            ...merged,
            ...(reviewRounds.length === 0 ? {} : { reviewRounds }),
            ...(commandAttempts.length === 0 ? {} : { commandAttempts }),
        };
    }
    refreshSessionReviewFlags(review, base, now, signals) {
        const roots = [
            ...new Set(Object.values(review.sessions).map((session) => session.rootSessionId)),
        ].sort();
        const active = [];
        for (const rootSessionId of roots) {
            const sessionIds = new Set(Object.values(review.sessions)
                .filter((session) => session.rootSessionId === rootSessionId)
                .map((session) => session.sessionId));
            const previousFlags = Object.values(review.redFlags).filter((flag) => flag.rootSessionId === rootSessionId);
            const collection = collectSessionReviewRedFlags({
                ...this.redFlagInputFor(review, base, now, this.mergeSessionReviewSignals(signals, sessionIds), rootSessionId),
                rootSessionId,
                previousFlags,
            });
            active.push(...collection.active);
        }
        return replaceRedFlags(review, active);
    }
    async stateFile(workspace) {
        const cached = this.stateFiles.get(workspace);
        if (cached !== undefined)
            return cached;
        let directory;
        try {
            directory = (await executionCoordinationPaths(workspace)).directory;
        }
        catch {
            const hasGit = await stat(join(workspace, '.git'))
                .then(() => true)
                .catch(() => false);
            if (hasGit)
                throw new Error('the execution state location is unavailable');
            directory = join(workspace, '.dsh', 'workflows', 'execution');
        }
        const file = join(directory, STATE_FILE);
        this.stateFiles.set(workspace, file);
        return file;
    }
    repositoryKey(workspace) {
        const cached = this.repositoryKeys.get(workspace);
        if (cached !== undefined)
            return cached;
        const key = (async () => {
            try {
                return foldPath((await executionCoordinationPaths(workspace)).commonDir);
            }
            catch {
                return foldPath(workspace);
            }
        })();
        this.repositoryKeys.set(workspace, key);
        return key;
    }
    async matchesRepository(workspace, workspaceKey, target) {
        for (const candidate of [target.workspaceId, target.repositoryId]) {
            if (candidate === undefined || candidate === '')
                continue;
            if (candidate === workspace || foldPath(candidate) === foldPath(workspace))
                return true;
            if ((await this.repositoryKey(candidate)) === workspaceKey)
                return true;
        }
        return false;
    }
    async signer() {
        try {
            return await this.options.auth?.();
        }
        catch {
            return undefined;
        }
    }
    /** Pure verified read: no lock directory, no mkdir, no cache creation. */
    async readVerified(workspace) {
        let file;
        try {
            file = await this.stateFile(workspace);
        }
        catch {
            return {
                status: 'unavailable',
                state: EMPTY_EXECUTION_REGISTRY,
                reason: 'the execution state location is unavailable',
            };
        }
        let raw;
        try {
            raw = JSON.parse(await readFile(file, 'utf8'));
        }
        catch (error) {
            if (error.code === 'ENOENT') {
                return { status: 'missing', state: EMPTY_EXECUTION_REGISTRY };
            }
            return {
                status: 'unavailable',
                state: EMPTY_EXECUTION_REGISTRY,
                reason: 'the execution state is unreadable or malformed',
            };
        }
        const stored = validStoredState(raw);
        if (stored === undefined || stored.signature === undefined) {
            return {
                status: 'unavailable',
                state: EMPTY_EXECUTION_REGISTRY,
                reason: 'the execution state is malformed or unsigned',
            };
        }
        const auth = await this.signer();
        if (auth === undefined) {
            return {
                status: 'unavailable',
                state: EMPTY_EXECUTION_REGISTRY,
                reason: 'Host authentication is unavailable; the execution state cannot be verified',
            };
        }
        if (!auth.verify(STATE_DOMAIN, stored.state, stored.signature)) {
            return {
                status: 'unavailable',
                state: EMPTY_EXECUTION_REGISTRY,
                reason: 'the execution state failed authentication',
            };
        }
        return { status: 'ok', state: stored.state };
    }
    async mutateLocked(workspace, action, lockTimeoutMs = LOCK_TIMEOUT_MS) {
        const file = await this.stateFile(workspace);
        this.knownWorkspaces.add(workspace);
        return serialize(file, async () => {
            const release = await acquireDirectoryLock(`${file}.lock`, lockTimeoutMs);
            try {
                const auth = await this.signer();
                if (auth === undefined) {
                    throw new ManagerStateError('auth_unavailable', 'Host authentication is unavailable; the execution state was not overwritten');
                }
                const loaded = await this.readVerified(workspace);
                if (loaded.status === 'unavailable') {
                    throw new ManagerStateError('state_unavailable', `${loaded.reason}; the existing execution state was preserved`);
                }
                const base = cloneState(loaded.status === 'ok' ? loaded.state : EMPTY_EXECUTION_REGISTRY);
                const outcome = await action(base);
                if (!outcome.changed)
                    return outcome.result;
                const merged = mergePreservingStops(base, outcome.state);
                const next = {
                    ...merged,
                    version: 1,
                    generation: Math.max(base.generation + 1, merged.generation),
                };
                const envelope = {
                    version: STATE_VERSION,
                    state: next,
                    signature: auth.sign(STATE_DOMAIN, JSON.parse(JSON.stringify(next))),
                };
                await mkdir(dirname(file), { recursive: true, mode: 0o700 });
                const temporary = `${file}.${String(process.pid)}-${randomUUID()}.tmp`;
                await writeFile(temporary, `${JSON.stringify(envelope)}\n`, 'utf8');
                await rename(temporary, file);
                return outcome.result;
            }
            finally {
                await release();
            }
        });
    }
    stateFailure(error) {
        if (error instanceof ManagerStateError) {
            return executionFailure('CAPABILITY_UNAVAILABLE', error.message, {
                retryable: error.code !== 'state_unavailable',
            });
        }
        return executionFailure('INTERNAL_ERROR', error instanceof Error ? error.message.slice(0, 240) : 'the execution state operation failed');
    }
    async runScope(workspace, operation, sideEffects = {}, lockTimeoutMs = LOCK_TIMEOUT_MS) {
        const captured = {};
        const result = await this.mutateLocked(workspace, async (base) => {
            const inner = createInMemoryExecutionService({
                config: this.options.config,
                resolver: this.options.resolver,
                ...(this.options.now === undefined ? {} : { now: this.options.now }),
                state: base,
                hooks: {
                    persist: async (state) => {
                        captured.state = cloneState(state);
                        sideEffects.persist?.(state);
                    },
                    admit: async (summary) => {
                        captured.admit = summary;
                    },
                    onStop: async (stopResult) => {
                        captured.stop = stopResult;
                    },
                },
            });
            const value = await operation(inner);
            const finalState = captured.state === undefined || sideEffects.afterPersist === undefined
                ? (captured.state ?? base)
                : sideEffects.afterPersist(captured.state, value);
            return {
                state: finalState,
                changed: captured.state !== undefined,
                result: value,
            };
        }, lockTimeoutMs);
        if (captured.state !== undefined) {
            if (captured.admit !== undefined) {
                sideEffects.admit?.(captured.admit);
                await this.onExecution?.(captured.admit);
            }
            if (captured.stop !== undefined) {
                sideEffects.stop?.(captured.stop);
                await this.options.onStop?.(captured.stop);
            }
        }
        return result;
    }
    runtimeAvailability() {
        const adapter = this.options.runtime;
        if (adapter === undefined) {
            return { ok: false, reason: 'the execution runtime adapter is unavailable' };
        }
        let runtime;
        try {
            runtime = adapter.runtime();
        }
        catch {
            runtime = undefined;
        }
        if (runtime === undefined) {
            return { ok: false, reason: 'the subagent runtime is unavailable' };
        }
        if (!subagentRuntimeObservable(runtime)) {
            return { ok: false, reason: 'the subagent runtime capacity cannot be observed' };
        }
        return { ok: true, runtime };
    }
    observedLeadSessionState(sessionId) {
        const adapter = this.options.runtime;
        if (adapter === undefined)
            return 'released';
        let runtime;
        try {
            runtime = adapter.runtime();
        }
        catch {
            runtime = undefined;
        }
        if (runtime === undefined || !subagentRuntimeObservable(runtime))
            return 'unavailable';
        const live = observeSubagentRuntime(runtime).some((occupant) => occupant.childId === sessionId &&
            (occupant.phase === 'resident' ||
                occupant.phase === 'pending' ||
                occupant.phase === 'materializing' ||
                occupant.phase === 'cleanup' ||
                occupant.phase === 'stopping'));
        return live ? 'live' : 'released';
    }
    executionManagedPortfolio(summary) {
        if (summary?.changeLeadMode !== undefined)
            return summary.changeLeadMode === 'managed';
        return this.changeLeadCapability()?.managed === true;
    }
    async freezeChangeLeadMode(workspace, executionId, mode) {
        await this.mutateLocked(workspace, async (base) => {
            const summary = base.executions[executionId];
            if (summary === undefined || summary.changeLeadMode !== undefined) {
                return { state: base, changed: false, result: undefined };
            }
            return {
                state: {
                    ...base,
                    executions: {
                        ...base.executions,
                        [executionId]: { ...summary, changeLeadMode: mode },
                    },
                },
                changed: true,
                result: undefined,
            };
        });
    }
    changeLeadCapability() {
        if (this.options.runtime === undefined)
            return undefined;
        const availability = this.runtimeAvailability();
        if (!availability.ok) {
            return evaluateChangeLeadCapability({ runtimeAvailable: false });
        }
        const runtime = availability.runtime;
        const readNumber = (value) => {
            if (typeof value === 'number' && Number.isSafeInteger(value))
                return value;
            if (typeof value === 'object' && value !== null) {
                const getter = value.get;
                if (typeof getter === 'function') {
                    try {
                        const resolved = getter.call(value);
                        return typeof resolved === 'number' && Number.isSafeInteger(resolved) ? resolved : null;
                    }
                    catch {
                        return null;
                    }
                }
            }
            return null;
        };
        const config = runtime.config;
        const manager = runtime.manager;
        const maxDepth = readNumber(runtime.maxDepth) ?? readNumber(config?.maxDepth) ?? readNumber(manager?.maxDepth);
        const maxActiveSubagents = readNumber(config?.maxActiveSubagents) ??
            readNumber(runtime.maxActiveSubagents) ??
            readNumber(manager?.maxActiveSubagents);
        const supportsNestedDelegation = maxDepth !== null && maxDepth >= 2;
        const supportsCancellation = typeof runtime.disposeActivation === 'function' ||
            typeof runtime.cancel === 'function' ||
            typeof runtime.abort === 'function' ||
            (manager !== undefined && typeof manager === 'object');
        const getProvider = runtime.getProvider;
        const provider = typeof getProvider === 'function'
            ? getProvider.call(runtime, 'spawn')
            : undefined;
        const supportsSafeContinuation = provider !== undefined && provider.continuable === true && provider.coldResume === true;
        return evaluateChangeLeadCapability({
            runtimeAvailable: true,
            ...(maxDepth === null ? {} : { maxDepth }),
            ...(maxActiveSubagents === null ? {} : { maxActiveSubagents }),
            supportsNestedDelegation,
            supportsCancellation,
            supportsSafeContinuation,
        });
    }
    /**
     * Advance the durable assessment schedule from the persisted planning
     * primitives. Coverage is never cleared without a validated semantic result.
     */
    cycleAssessments(workspace, state, executionIds, now) {
        void workspace;
        const managerState = state;
        const route = this.options.assessmentRoute === undefined
            ? 'assessment-route-unavailable'
            : `${this.options.assessmentRoute.provider ?? 'unknown'}:${this.options.assessmentRoute.model ?? 'default'}`;
        let next = managerState;
        let changed = false;
        const schedules = {
            ...(managerState.assessmentSchedules ?? {}),
        };
        for (const executionId of executionIds) {
            const summary = next.executions[executionId];
            if (summary === undefined)
                continue;
            if (next.stopped[executionId] !== undefined ||
                summary.state === 'stopped' ||
                summary.state === 'stopping' ||
                summary.state === 'completed' ||
                summary.state === 'failed') {
                continue;
            }
            let schedule = schedules[executionId];
            if (schedule === undefined || schedule.scopeRevision !== summary.scopeRevision) {
                schedule = createAssessmentSchedule({
                    executionId,
                    scopeRevision: summary.scopeRevision,
                    intervalSeconds: summary.assessmentIntervalSeconds,
                });
                for (const trigger of summary.assessmentsDue) {
                    if (trigger.scopeRevision !== summary.scopeRevision)
                        continue;
                    const recorded = recordAssessmentTrigger(schedule, {
                        triggerId: trigger.triggerId,
                        kind: trigger.kind,
                        observedAt: trigger.observedAt,
                        scopeRevision: trigger.scopeRevision,
                    });
                    if (recorded.accepted)
                        schedule = recorded.schedule;
                }
                changed = true;
            }
            else {
                const known = new Set(schedule.triggers.map((trigger) => trigger.triggerId));
                let updated = schedule;
                for (const trigger of summary.assessmentsDue) {
                    if (trigger.scopeRevision !== summary.scopeRevision || known.has(trigger.triggerId)) {
                        continue;
                    }
                    const recorded = recordAssessmentTrigger(updated, {
                        triggerId: trigger.triggerId,
                        kind: trigger.kind,
                        observedAt: trigger.observedAt,
                        scopeRevision: trigger.scopeRevision,
                    });
                    if (recorded.accepted) {
                        updated = recorded.schedule;
                        known.add(trigger.triggerId);
                        changed = true;
                    }
                }
                schedule = updated;
            }
            const inputDigest = createHash('sha256')
                .update(JSON.stringify({
                executionId,
                scopeRevision: summary.scopeRevision,
                triggers: schedule.triggers.map((trigger) => [
                    trigger.triggerId,
                    trigger.kind,
                    trigger.observedAt,
                ]),
                lanes: summary.lanes.map((lane) => [lane.id, lane.state, lane.fingerprint]),
                assignments: Object.values(next.assignments)
                    .filter((attempt) => attempt.executionId === executionId)
                    .map((attempt) => [attempt.assignmentId, attempt.attemptState]),
            }))
                .digest('hex');
            const captured = captureAssessmentInputs(schedule, now, { inputDigest });
            schedule = captured.schedule;
            if (captured.capture !== null) {
                changed = true;
                const capture = captured.capture;
                const record = {
                    assessmentId: capture.captureId,
                    triggerIds: [...capture.triggerIds],
                    scopeRevision: summary.scopeRevision,
                    inputDigest,
                    coveredObligations: [],
                    proposedPartitions: [],
                    retainedConstraints: [
                        {
                            obligationId: `assessment:${capture.captureId}`,
                            reason: 'no validated semantic assessment result is available',
                            releaseCondition: 'a bounded read-only semantic assessment validates this capture',
                        },
                    ],
                    alternatives: [],
                    bottlenecks: next.bottlenecks[executionId] ?? [],
                    actions: [],
                    releaseConditions: ['a validated semantic assessment result for every captured trigger'],
                    uncovered: capture.triggerIds.map((triggerId) => `${triggerId}: semantic assessment has not validated coverage`),
                    nextReviewAt: schedule.nextAssessmentAt,
                };
                const existingAssessments = next.assessments[executionId] ?? [];
                if (!existingAssessments.some((entry) => entry.assessmentId === record.assessmentId)) {
                    next = {
                        ...next,
                        assessments: {
                            ...next.assessments,
                            [executionId]: [...existingAssessments, record],
                        },
                    };
                }
                try {
                    this.options.metrics?.recordAssessment?.({
                        assessmentId: record.assessmentId,
                        executionId,
                        workspace: summary.workspaceId,
                        triggers: schedule.triggers
                            .filter((trigger) => capture.triggerIds.includes(trigger.triggerId))
                            .map((trigger) => ({
                            triggerId: trigger.triggerId,
                            kind: trigger.kind,
                            observedAt: trigger.observedAt,
                        })),
                        validatedAt: now,
                        route,
                        cause: 'mandatory_milestone',
                        validated: false,
                        attempts: 1,
                        retries: 0,
                        usage: [{ inputTokens: null, outputTokens: null }],
                        examined: summary.lanes.length,
                        outstanding: record.uncovered.length,
                        splits: [],
                    });
                }
                catch {
                    // Measurement failure never blocks the mandatory milestone.
                }
            }
            const findings = [];
            for (const lane of summary.lanes) {
                if (lane.state === 'completed' || lane.state === 'cancelled')
                    continue;
                const waiting = lane.state === 'capacity_wait' && lane.capacityWait !== undefined;
                findings.push({
                    cause: waiting
                        ? `capacity:${lane.id}`
                        : lane.state === 'blocked'
                            ? `blocked:${lane.id}`
                            : `unfinished:${lane.id}`,
                    kind: waiting
                        ? 'capacity_saturation'
                        : lane.state === 'awaiting_review'
                            ? 'delayed_review'
                            : lane.state === 'awaiting_integration'
                                ? 'integration_congestion'
                                : lane.state === 'blocked'
                                    ? 'other'
                                    : 'under_decomposition',
                    affectedLanes: [lane.id],
                    owner: summary.rootSessionId,
                    expectedReleaseCondition: waiting
                        ? (lane.capacityWait?.releaseCondition ?? 'a compatible capacity slot is released')
                        : `lane ${lane.id} completes with verified evidence`,
                    proposedRemedy: waiting
                        ? 'start a compatible worker when capacity is released'
                        : `assign or continue lane ${lane.id}`,
                    nextReviewAt: now + summary.assessmentIntervalSeconds * 1000,
                });
            }
            const assessmentId = `assessment:${executionId}:${String(schedule.triggers.at(-1)?.triggerId ?? `generation:${String(next.generation)}`)}`;
            const assessment = assessBottlenecks({
                assessmentId,
                executionId,
                now,
                reviewIntervalMs: summary.assessmentIntervalSeconds * 1000,
                findings,
                previous: next.bottlenecks[executionId] ?? [],
            });
            const bottlenecks = assessment.bottlenecks;
            if (JSON.stringify(bottlenecks) !== JSON.stringify(next.bottlenecks[executionId] ?? [])) {
                changed = true;
            }
            const uncoveredTriggers = schedule.triggers.filter((trigger) => !schedule.coveredTriggerIds.includes(trigger.triggerId));
            const nextSummary = {
                ...summary,
                assessmentsDue: uncoveredTriggers.slice(-64),
                ...(schedule.lastInitiatedAt === null
                    ? {}
                    : { lastAssessmentAt: schedule.lastInitiatedAt }),
                nextAssessmentAt: schedule.nextAssessmentAt ?? summary.nextAssessmentAt ?? null,
                bottleneckIds: bottlenecks.map((bottleneck) => bottleneck.id),
            };
            if (JSON.stringify(nextSummary) !== JSON.stringify(summary) ||
                JSON.stringify(bottlenecks) !== JSON.stringify(next.bottlenecks[executionId] ?? [])) {
                changed = true;
            }
            schedules[executionId] = schedule;
            next = {
                ...next,
                bottlenecks: { ...next.bottlenecks, [executionId]: bottlenecks },
                executions: { ...next.executions, [executionId]: nextSummary },
                triggers: { ...next.triggers, [executionId]: schedule.triggers },
            };
        }
        if (!changed)
            return managerState;
        return {
            ...next,
            assessmentSchedules: schedules,
        };
    }
    async runAssessmentCycle(workspace, executionIds, now) {
        try {
            await this.mutateLocked(workspace, async (base) => {
                const ids = executionIds ??
                    Object.values(base.executions)
                        .filter((summary) => summary.state !== 'stopped' &&
                        summary.state !== 'completed' &&
                        summary.state !== 'failed' &&
                        base.stopped[summary.executionId] === undefined)
                        .map((summary) => summary.executionId);
                const at = now ?? this.now();
                const next = this.cycleAssessments(workspace, base, ids, at);
                return {
                    state: next,
                    changed: next !== base,
                    result: undefined,
                };
            });
        }
        catch {
            // Assessment bookkeeping is contained; the next milestone reconciles it.
        }
    }
    assessMilestones(workspace, state, executionIds, now) {
        return this.cycleAssessments(workspace, state, executionIds, now);
    }
    /**
     * Observe an ordinary root prompt or subagent independently of authorization,
     * goal presence, OpenSpec scope, or execution_begin.
     */
    async recordSessionReviewSignals(workspace, sessionId, signals) {
        if (this.disposed || !this.sessionReviewEnabled)
            return;
        const now = this.now();
        this.knownWorkspaces.add(workspace);
        try {
            await this.mutateLocked(workspace, async (base) => {
                const managerState = base;
                const existing = managerState.sessionReviewSignals ?? {};
                const merged = {
                    ...existing,
                    [sessionId]: {
                        ...(existing[sessionId] ?? {}),
                        ...signals,
                    },
                };
                const review = this.refreshSessionReviewFlags(sessionReviewState(base), base, now, merged);
                return {
                    state: {
                        ...base,
                        sessionReviewSignals: merged,
                        sessionReviews: review,
                    },
                    changed: true,
                    result: undefined,
                };
            });
        }
        catch {
            // Deterministic red-flag observation is contained.
        }
    }
    async observeSessionPrompt(input) {
        if (this.disposed)
            return { ok: false, reason: 'the execution service is disposed' };
        if (!this.sessionReviewEnabled) {
            return { ok: false, reason: 'session review is disabled by Host configuration' };
        }
        const now = input.observedAt ?? this.now();
        this.knownWorkspaces.add(input.workspaceId);
        const result = await this.mutateSessionReview(input.workspaceId, now, (review) => {
            const mutated = observeSessionReview(review, input, now, this.sessionReviewIntervalMs());
            return {
                review: mutated.state,
                changed: mutated.changed,
                result: { ok: true, sessionId: input.sessionId },
            };
        });
        if (result?.ok === true) {
            void this.requestReconcile(input.workspaceId).catch(() => undefined);
        }
        return result ?? { ok: false, reason: 'session review state is unavailable' };
    }
    /** Record active work, progress evidence, token usage, or a verified owner wait. */
    async recordSessionActivity(input) {
        if (this.disposed || !this.sessionReviewEnabled)
            return;
        const now = this.now();
        this.knownWorkspaces.add(input.workspaceId);
        const result = await this.mutateSessionReview(input.workspaceId, now, (review) => {
            const mutated = applySessionReviewActivity(review, { ...input, ...(input.observedAt === undefined ? {} : { observedAt: input.observedAt }) }, now, this.sessionReviewIntervalMs());
            return { review: mutated.state, changed: mutated.changed, result: mutated.dueRoots };
        });
        if ((result?.length ?? 0) > 0) {
            void this.requestReconcile(input.workspaceId).catch(() => undefined);
        }
    }
    /** Pause or resume a tree only for a verified authenticated owner decision wait. */
    async recordSessionOwnerWait(workspaceId, rootSessionId, waiting) {
        if (this.disposed || !this.sessionReviewEnabled)
            return;
        const now = this.now();
        this.knownWorkspaces.add(workspaceId);
        await this.mutateSessionReview(workspaceId, now, (review) => {
            if (waiting) {
                const paused = pauseSessionReview(review, rootSessionId, now, 'owner_decision');
                return { review: paused, changed: true, result: undefined };
            }
            const resumed = { ...review, sessions: { ...review.sessions } };
            for (const [id, session] of Object.entries(resumed.sessions)) {
                if (session.rootSessionId !== rootSessionId || session.status !== 'paused')
                    continue;
                if (session.pauseReason !== 'owner_decision')
                    continue;
                const copy = {
                    ...session,
                    status: 'active',
                    lastAccountedAt: now,
                    updatedAt: now,
                    ...(session.nextReviewAt === null || session.due
                        ? {}
                        : { nextReviewAt: now + Math.max(0, session.nextDueActiveMs - session.activeMs) }),
                };
                delete copy.pauseReason;
                resumed.sessions[id] = copy;
            }
            return { review: resumed, changed: true, result: undefined };
        });
    }
    /** A subagent exit pauses its own clock while the lead may still have work. */
    async pauseExitedSubagentSession(workspaceId, sessionId) {
        if (this.disposed || !this.sessionReviewEnabled)
            return;
        const now = this.now();
        await this.mutateSessionReview(workspaceId, now, (review) => {
            const session = review.sessions[sessionId];
            if (session === undefined || session.status !== 'active') {
                return { review, changed: false, result: undefined };
            }
            return {
                review: {
                    ...review,
                    sessions: {
                        ...review.sessions,
                        [sessionId]: {
                            ...session,
                            status: 'paused',
                            pauseReason: 'external_wait',
                            lastAccountedAt: now,
                            updatedAt: now,
                            lastActivityKind: 'subagent_end',
                        },
                    },
                },
                changed: true,
                result: undefined,
            };
        });
    }
    /** Disarm review automation on stop, completion, or disabled rollout. */
    async closeSessionReview(workspaceId, sessionId, status, reason) {
        if (this.disposed)
            return;
        const now = this.now();
        await this.mutateSessionReview(workspaceId, now, (review) => {
            const next = closeSessionReview(review, sessionId, status, now, reason);
            return {
                review: next,
                changed: JSON.stringify(next) !== JSON.stringify(review),
                result: undefined,
            };
        });
    }
    nextSessionReviewAt(review, rootSessionId, now) {
        const active = Object.values(review.sessions).filter((session) => session.rootSessionId === rootSessionId && session.status === 'active');
        if (active.length === 0)
            return null;
        const remaining = Math.min(...active.map((session) => Math.max(0, session.nextDueActiveMs - session.activeMs)));
        return now + remaining;
    }
    isReviewProcessSession(sessionId) {
        return this.reviewProcessSessions.has(sessionId);
    }
    async runSessionReviewModel(workspace, rootSessionId, request, signal) {
        const custom = this.options.sessionReviewRunner;
        if (custom !== undefined)
            return custom.run(request, signal);
        if (request.route === 'lead_read_only') {
            const leadRunner = this.options.sessionReviewLeadRunner;
            if (leadRunner !== undefined)
                return leadRunner.run(request, signal);
            return {
                completed: false,
                error: 'the authorized lead context has no bounded assessment runner; no child was launched',
            };
        }
        const adapter = this.options.runtime;
        const runtime = adapter?.runtime();
        if (adapter === undefined || runtime === undefined) {
            return {
                completed: false,
                error: 'the subagent runtime is unavailable; no assessment was launched',
            };
        }
        const agent = adapter.agent(rootSessionId);
        if (agent === undefined) {
            return {
                completed: false,
                error: 'the owning lead session is offline; no assessment was launched',
            };
        }
        const provider = request.provider;
        if (provider === undefined || provider.trim() === '') {
            return {
                completed: false,
                error: 'the Flash assessment route has no provider; no assessment was launched',
            };
        }
        try {
            const providerEntry = typeof runtime.getProvider === 'function'
                ? runtime.getProvider(provider)
                : undefined;
            if (typeof runtime.getProvider === 'function' && providerEntry === undefined) {
                return {
                    completed: false,
                    error: `provider "${provider}" is not registered; no assessment was launched`,
                };
            }
            if (providerEntry?.capabilities?.agentOptions !== true) {
                return {
                    completed: false,
                    error: `provider "${provider}" cannot enforce the bounded output token limit; no assessment was launched`,
                };
            }
            const excludeReviewProcessChild = (childId) => {
                this.reviewProcessSessions.add(childId);
                void this.mutateSessionReview(workspace, this.now(), (review) => {
                    if (review.sessions[childId] === undefined) {
                        return { review, changed: false, result: undefined };
                    }
                    const sessions = { ...review.sessions };
                    delete sessions[childId];
                    return { review: { ...review, sessions }, changed: true, result: undefined };
                });
            };
            const runner = hostSubagentRunner(runtime, agent);
            const result = await runner.run({
                provider,
                prompt: request.prompt,
                label: `workflows session review ${request.reviewId}`.slice(0, 120),
                delivery: 'caller',
                ...(request.model === undefined ? {} : { model: request.model }),
                ...(request.reasoningEffort === undefined
                    ? {}
                    : { reasoningEffort: request.reasoningEffort }),
                agentOptions: {
                    provider,
                    ...(request.model === undefined ? {} : { model: request.model }),
                    ...(request.reasoningEffort === undefined
                        ? {}
                        : { reasoningEffort: request.reasoningEffort }),
                    maxTokens: request.maxOutputTokens,
                },
                readOnly: true,
                reviewAuthority: false,
                delegation: 'none',
                bounds: ASSESSMENT_BOUNDS,
                onChildStarted: excludeReviewProcessChild,
            }, signal);
            if (typeof result.childId === 'string') {
                excludeReviewProcessChild(result.childId);
            }
            return {
                completed: result.completed,
                ...(result.result === undefined ? {} : { result: result.result }),
                ...(result.text === undefined ? {} : { text: result.text }),
                ...(result.error === undefined ? {} : { error: result.error }),
            };
        }
        catch (error) {
            return {
                completed: false,
                error: error instanceof Error ? error.message : String(error),
            };
        }
    }
    async deliverSessionReviewActions(workspace, rootSessionId, record, actions, state, now) {
        const updated = [];
        const steerActions = actions.filter((action) => action.delivery === 'agent_steer' && action.status === 'pending');
        const appliedReview = sessionReviewState(state);
        const recordFindings = record.findingIds
            .map((id) => appliedReview.findings[id])
            .filter((finding) => finding !== undefined);
        const findingText = recordFindings
            .map((finding) => `${finding.severity} finding: ${finding.title} — ${finding.description}`)
            .join(' ');
        const steerText = steerActions.length === 0
            ? undefined
            : `Session Execution Review found actionable work (${record.reviewId}). ${findingText === '' ? '' : `${findingText} `}${steerActions
                .map((action) => `${action.description}${action.expectedEffect === undefined ? '' : ` Expected effect: ${action.expectedEffect}`}${action.verificationCriterion === undefined ? '' : ` Verify by: ${action.verificationCriterion}`}`)
                .join(' ')}`.slice(0, 2000);
        let deliveredMessageId;
        let deliveryFailure;
        if (steerActions.length > 0 && steerText !== undefined) {
            const fresh = await this.readVerified(workspace);
            const rootState = fresh.status === 'ok' ? fresh.state : state;
            const session = sessionReviewState(rootState).sessions[rootSessionId];
            const stopped = session === undefined ||
                session.status === 'stopped' ||
                session.status === 'completed' ||
                session.status === 'paused' ||
                rootState.stopped[`session:${rootSessionId}`] !== undefined;
            if (stopped) {
                deliveryFailure = 'the owning session is stopped, completed, or paused; no steer was sent';
            }
            else if (this.options.runtime?.deliverSessionReview === undefined) {
                deliveryFailure = 'the Host session-review delivery adapter is unavailable';
            }
            else {
                try {
                    const delivered = await this.options.runtime.deliverSessionReview({
                        sessionId: rootSessionId,
                        rootSessionId,
                        text: steerText,
                        reviewId: record.reviewId,
                        kind: 'agent_steer',
                    });
                    if (delivered.delivered)
                        deliveredMessageId = delivered.messageId;
                    else
                        deliveryFailure =
                            delivered.reason ?? 'the owning active session could not accept the steer';
                }
                catch (error) {
                    deliveryFailure = error instanceof Error ? error.message : String(error);
                }
            }
        }
        for (const action of actions) {
            if (action.status !== 'pending') {
                updated.push(action);
                continue;
            }
            if (action.delivery === 'no_action' || action.kind === 'no_action') {
                updated.push({ ...action, status: 'no_action' });
                continue;
            }
            if (action.delivery === 'owner_clarification' || action.kind === 'owner_clarification') {
                updated.push({
                    ...action,
                    status: 'blocked',
                    blockedReason: 'owner clarification is required; no automatic action was taken',
                });
                continue;
            }
            if (action.delivery === 'agent_steer') {
                updated.push(deliveredMessageId === undefined
                    ? {
                        ...action,
                        status: 'blocked',
                        ...(deliveryFailure === undefined ? {} : { blockedReason: deliveryFailure }),
                    }
                    : { ...action, status: 'executed', executedAt: now });
                continue;
            }
            // Direct mechanical actions are executed only through an existing
            // authorized managed execution; review findings never grant authority.
            const summary = Object.values(state.executions).find((entry) => entry.rootSessionId === rootSessionId &&
                entry.state !== 'stopped' &&
                entry.state !== 'stopping' &&
                entry.state !== 'completed' &&
                entry.state !== 'failed' &&
                state.stopped[entry.executionId] === undefined);
            const authorization = summary === undefined ? undefined : state.authorizations[summary.authorizationId];
            const delegatedAllowed = authorization !== undefined &&
                authorization.childDelegation !== 'forbidden';
            if (summary === undefined ||
                authorization === undefined ||
                !delegatedAllowed ||
                (action.kind !== 'dispatch_lane' &&
                    action.kind !== 'queue_worker' &&
                    action.kind !== 'unblock_dependency')) {
                updated.push({
                    ...action,
                    status: 'refused',
                    blockedReason: summary === undefined || authorization === undefined
                        ? 'no authorized managed execution exists; review findings grant no write authority'
                        : !delegatedAllowed
                            ? 'the owner forbids child delegation; no worker was dispatched'
                            : 'the action is outside the existing mechanical authority',
                });
            }
            else {
                // Pending until the scheduler confirms a launch or queue placement.
                updated.push(action);
            }
        }
        return updated;
    }
    async confirmSessionReviewMechanicalActions(workspace, deliveries) {
        if (deliveries.length === 0)
            return;
        const now = this.now();
        await this.mutateSessionReview(workspace, now, (review, base) => {
            const actions = { ...review.actions };
            let changed = false;
            for (const delivery of deliveries) {
                const action = actions[delivery.actionId];
                if (action === undefined ||
                    action.status !== 'pending' ||
                    action.delivery !== 'direct_mechanical') {
                    continue;
                }
                const laneId = action.laneId;
                let confirmed = false;
                if (laneId !== undefined) {
                    for (const execution of Object.values(base.executions)) {
                        if (execution.rootSessionId !== delivery.rootSessionId)
                            continue;
                        const assignment = Object.values(base.assignments).some((attempt) => attempt.executionId === execution.executionId &&
                            attempt.laneId === laneId &&
                            (attempt.attemptState === 'intent' ||
                                attempt.attemptState === 'submitted' ||
                                attempt.attemptState === 'accepted' ||
                                attempt.attemptState === 'confirmed'));
                        const lane = execution.lanes.find((entry) => entry.id === laneId);
                        const waitKey = `${execution.executionId}\u0000${laneId}`;
                        const queued = lane?.state === 'capacity_wait' &&
                            (base.waits[waitKey] !== undefined || lane.capacityWait !== undefined);
                        if (assignment || queued) {
                            confirmed = true;
                            break;
                        }
                    }
                }
                actions[delivery.actionId] = confirmed
                    ? { ...action, status: 'executed', executedAt: now }
                    : {
                        ...action,
                        status: 'blocked',
                        blockedReason: `scheduler did not confirm launch or queue placement for lane "${laneId ?? ''}"`,
                    };
                changed = true;
            }
            return {
                review: changed ? { ...review, actions } : review,
                changed,
                result: undefined,
            };
        });
    }
    async reconcileSessionReviews(workspace) {
        if (this.disposed || !this.sessionReviewEnabled)
            return [];
        const now = this.now();
        this.knownWorkspaces.add(workspace);
        const launches = await this.mutateSessionReview(workspace, now, (review, base) => {
            const intervalMs = this.sessionReviewIntervalMs();
            const signals = base.sessionReviewSignals;
            let next = this.refreshSessionReviewFlags(advanceSessionReviewClocks(review, now, intervalMs), base, now, signals);
            let changed = next !== review;
            const recorded = [];
            const dueRoots = [
                ...new Set(Object.values(next.sessions)
                    .filter((session) => session.due && session.status === 'active')
                    .map((session) => session.rootSessionId)),
            ].sort();
            const retryableRecords = Object.values(next.reviews)
                .filter((record) => (record.status === 'pending' ||
                record.status === 'overdue' ||
                record.status === 'invalid') &&
                record.attempts < ASSESSMENT_BOUNDS.maxAttempts &&
                !this.sessionReviewRunning.has(`${foldPath(workspace)}\u0000${record.reviewId}`) &&
                now >=
                    record.capturedAt +
                        Math.min(ASSESSMENT_BOUNDS.retryDelayMs * record.attempts, 5_000) &&
                next.sessions[record.rootSessionId]?.status === 'active')
                .sort((left, right) => left.capturedAt - right.capturedAt);
            const roots = new Set([...dueRoots]);
            for (const record of retryableRecords)
                roots.add(record.rootSessionId);
            for (const rootSessionId of [...roots].sort()) {
                const rootSession = next.sessions[rootSessionId];
                if (rootSession === undefined || rootSession.status !== 'active')
                    continue;
                const existing = retryableRecords.find((record) => record.rootSessionId === rootSessionId) ??
                    Object.values(next.reviews)
                        .filter((record) => record.rootSessionId === rootSessionId &&
                        record.status === 'pending' &&
                        !this.sessionReviewRunning.has(`${foldPath(workspace)}\u0000${record.reviewId}`))
                        .sort((left, right) => right.capturedAt - left.capturedAt)[0];
                const running = Object.values(next.reviews).some((record) => record.rootSessionId === rootSessionId &&
                    this.sessionReviewRunning.has(`${foldPath(workspace)}\u0000${record.reviewId}`));
                if (running)
                    continue;
                const captureResult = captureSessionReview(next, rootSessionId, now, {
                    executionState: base,
                    ...(existing === undefined
                        ? {}
                        : { reviewId: existing.reviewId, triggerSessionIds: existing.triggerSessionIds }),
                });
                if (!captureResult.ok) {
                    if (existing !== undefined) {
                        next = appendSessionReviewRecord(next, {
                            ...existing,
                            status: 'overdue',
                            overdueSince: existing.overdueSince ?? now,
                            overdueCause: captureResult.reason,
                            error: captureResult.reason,
                            capabilityGap: captureResult.reason,
                        });
                        changed = true;
                        continue;
                    }
                    if (dueRoots.includes(rootSessionId)) {
                        const blockedRecord = {
                            reviewId: `session-review:${rootSessionId}:blocked:${String(now)}`,
                            rootSessionId,
                            workspaceId: workspace,
                            treeSessionIds: Object.values(next.sessions)
                                .filter((session) => session.rootSessionId === rootSessionId)
                                .map((session) => session.sessionId),
                            triggerSessionIds: captureResult.triggerSessionIds,
                            cause: 'timer',
                            status: 'overdue',
                            capturedAt: now,
                            inputDigest: captureResult.inputDigest,
                            attempts: ASSESSMENT_BOUNDS.maxAttempts,
                            retries: 0,
                            overdueSince: now,
                            overdueCause: captureResult.reason,
                            error: captureResult.reason,
                            capabilityGap: captureResult.reason,
                            coveredSessionIds: [],
                            coveredObligations: [],
                            uncoveredObligations: Object.values(next.sessions)
                                .filter((session) => session.rootSessionId === rootSessionId)
                                .flatMap((session) => session.obligations
                                .filter((entry) => entry.status === 'open')
                                .map((entry) => entry.id)),
                            missingObligations: [],
                            redFlagIds: [],
                            findingIds: [],
                            actionIds: [],
                            remedyOutcomes: [],
                            usage: sessionReviewUsage('timer', undefined, 0),
                        };
                        next = appendSessionReviewRecord(next, blockedRecord);
                        next = claimDueSessions(next, rootSessionId, now);
                        changed = true;
                    }
                    continue;
                }
                const capture = captureResult.capture;
                const routeDecision = resolveAssessmentRoute(this.options.reviewers ?? {}, { childDelegation: rootSession.childDelegation }, undefined);
                const route = routeDecision.ok ? routeDecision.route : undefined;
                const previousAttempts = existing?.attempts ?? 0;
                const attempts = Math.min(previousAttempts + 1, ASSESSMENT_BOUNDS.maxAttempts);
                const cause = capture.cause;
                const baseRecord = {
                    reviewId: capture.reviewId,
                    rootSessionId,
                    workspaceId: workspace,
                    treeSessionIds: capture.treeSessionIds,
                    triggerSessionIds: capture.triggerSessionIds,
                    cause,
                    status: 'pending',
                    capturedAt: existing?.capturedAt ?? now,
                    inputDigest: capture.inputDigest,
                    attempts,
                    retries: Math.max(0, attempts - 1),
                    ...(route === undefined
                        ? {}
                        : {
                            routeKind: route.kind,
                            ...(route.kind === 'flash_subagent'
                                ? {
                                    provider: route.provider,
                                    ...(route.model === undefined ? {} : { model: route.model }),
                                }
                                : {}),
                        }),
                    coveredSessionIds: existing?.coveredSessionIds ?? [],
                    coveredObligations: existing?.coveredObligations ?? [],
                    uncoveredObligations: capture.obligations.map((obligation) => obligation.id),
                    missingObligations: [],
                    redFlagIds: capture.redFlags.map((flag) => flag.id),
                    findingIds: existing?.findingIds ?? [],
                    actionIds: existing?.actionIds ?? [],
                    remedyOutcomes: existing?.remedyOutcomes ?? [],
                    usage: existing?.usage ?? sessionReviewUsage(cause, undefined, Math.max(0, attempts - 1)),
                    inputPreview: capture.storedPreview,
                };
                if (!routeDecision.ok) {
                    next = appendSessionReviewRecord(next, {
                        ...baseRecord,
                        status: attempts >= ASSESSMENT_BOUNDS.maxAttempts ? 'overdue' : 'overdue',
                        overdueSince: existing?.overdueSince ?? now,
                        overdueCause: routeDecision.error.message,
                        error: routeDecision.error.message,
                        capabilityGap: routeDecision.error.message,
                    });
                    next = claimDueSessions(next, rootSessionId, now);
                    changed = true;
                    continue;
                }
                if (route === undefined)
                    continue;
                next = appendSessionReviewRecord(next, baseRecord);
                next = claimDueSessions(next, rootSessionId, now);
                changed = true;
                recorded.push({
                    capture,
                    record: baseRecord,
                    route: route.kind,
                    ...(route.kind === 'flash_subagent'
                        ? {
                            provider: route.provider,
                            ...(route.model === undefined ? {} : { model: route.model }),
                            ...(route.reasoningEffort === undefined
                                ? {}
                                : { reasoningEffort: route.reasoningEffort }),
                        }
                        : {}),
                });
            }
            return { review: next, changed, result: recorded };
        });
        if (launches === undefined)
            return [];
        const mechanicalDeliveries = [];
        for (const launch of launches ?? []) {
            const key = `${foldPath(workspace)}\u0000${launch.record.reviewId}`;
            if (this.sessionReviewRunning.has(key))
                continue;
            this.sessionReviewRunning.add(key);
            try {
                const request = {
                    reviewId: launch.capture.reviewId,
                    rootSessionId: launch.capture.rootSessionId,
                    route: launch.route,
                    ...(launch.provider === undefined ? {} : { provider: launch.provider }),
                    ...(launch.model === undefined ? {} : { model: launch.model }),
                    ...(launch.reasoningEffort === undefined
                        ? {}
                        : { reasoningEffort: launch.reasoningEffort }),
                    prompt: launch.capture.prompt,
                    maxOutputTokens: ASSESSMENT_BOUNDS.maxOutputTokens,
                    maxInputCharacters: ASSESSMENT_BOUNDS.maxInputCharacters,
                    timeoutMs: ASSESSMENT_BOUNDS.timeoutMs,
                    readOnly: true,
                    reviewAuthority: false,
                    delegation: 'none',
                };
                const controller = new AbortController();
                const timer = setTimeout(() => controller.abort(), ASSESSMENT_BOUNDS.timeoutMs);
                timer.unref?.();
                let model;
                try {
                    model = await this.runSessionReviewModel(workspace, launch.capture.rootSessionId, request, controller.signal);
                }
                catch (error) {
                    model = {
                        completed: false,
                        error: error instanceof Error ? error.message : String(error),
                    };
                }
                finally {
                    clearTimeout(timer);
                }
                if (!model.completed) {
                    await this.mutateSessionReview(workspace, now, (review) => {
                        const prior = review.reviews[launch.record.reviewId];
                        if (prior === undefined)
                            return { review, changed: false, result: undefined };
                        const nextRecord = {
                            ...prior,
                            status: 'overdue',
                            overdueSince: prior.overdueSince ?? now,
                            overdueCause: model.error ?? 'the bounded semantic review did not complete',
                            error: model.error ?? 'the bounded semantic review did not complete',
                            capabilityGap: model.error ?? 'the bounded semantic review did not complete',
                            usage: sessionReviewUsage(prior.cause, model.usage, prior.retries),
                        };
                        return {
                            review: appendSessionReviewRecord(review, nextRecord),
                            changed: true,
                            result: undefined,
                        };
                    });
                    continue;
                }
                const validated = validateSessionReviewResult(launch.capture, model.result ?? model.text, now);
                if (!validated.ok) {
                    await this.mutateSessionReview(workspace, now, (review) => {
                        const prior = review.reviews[launch.record.reviewId];
                        if (prior === undefined)
                            return { review, changed: false, result: undefined };
                        const nextRecord = {
                            ...prior,
                            status: 'invalid',
                            error: validated.reason,
                            overdueSince: prior.overdueSince ?? now,
                            overdueCause: `invalid semantic review output: ${validated.reason}`,
                            usage: sessionReviewUsage(prior.cause, model.usage, prior.retries),
                        };
                        return {
                            review: appendSessionReviewRecord(review, nextRecord),
                            changed: true,
                            result: undefined,
                        };
                    });
                    continue;
                }
                let deliveredActions = [];
                const completion = await this.mutateSessionReview(workspace, now, (review, base) => {
                    const root = review.sessions[launch.capture.rootSessionId];
                    if (!this.sessionReviewEnabled ||
                        this.disposed ||
                        root === undefined ||
                        root.status === 'stopped' ||
                        root.status === 'completed') {
                        const prior = review.reviews[launch.record.reviewId];
                        const nextRecord = prior === undefined
                            ? prior
                            : {
                                ...prior,
                                status: 'stopped',
                                error: 'session stopped or completed before validation',
                            };
                        return {
                            review: nextRecord === undefined ? review : appendSessionReviewRecord(review, nextRecord),
                            changed: nextRecord !== undefined,
                            result: { stopped: true, actions: [], state: { ...base, sessionReviews: review } },
                        };
                    }
                    const prior = review.reviews[launch.record.reviewId] ?? launch.record;
                    const usage = sessionReviewUsage(prior.cause, model.usage, prior.retries);
                    const nextReviewAt = this.nextSessionReviewAt(review, launch.capture.rootSessionId, now);
                    const activeExecution = Object.values(base.executions).find((summary) => summary.rootSessionId === launch.capture.rootSessionId &&
                        summary.state !== 'stopped' &&
                        summary.state !== 'stopping' &&
                        summary.state !== 'completed' &&
                        summary.state !== 'failed' &&
                        base.stopped[summary.executionId] === undefined);
                    const authorization = activeExecution === undefined
                        ? undefined
                        : base.authorizations[activeExecution.authorizationId];
                    const occupiedWriters = activeExecution?.lanes.filter((lane) => ['reserved', 'preparing', 'starting', 'running', 'recovering'].includes(lane.state)).length ?? 0;
                    const schedulerEnvironment = activeExecution === undefined ? undefined : this.runtimeEnvironment(workspace, base);
                    const readyLaneIds = [];
                    const unavailableLaneReasons = {};
                    if (activeExecution !== undefined && schedulerEnvironment !== undefined) {
                        for (const lane of activeExecution.lanes) {
                            if (!['ready', 'planned', 'capacity_wait'].includes(lane.state))
                                continue;
                            const eligibility = evaluateReviewLaneAction(base, activeExecution.executionId, lane.id, schedulerEnvironment);
                            if (eligibility.eligible)
                                readyLaneIds.push(lane.id);
                            else
                                unavailableLaneReasons[lane.id] = eligibility.reason ?? 'lane is unavailable';
                        }
                    }
                    const ownerDecisionObligationIds = validated.value.result.obligations
                        .filter((obligation) => obligation.requiresOwnerDecision === true)
                        .map((obligation) => obligation.id);
                    const proposals = validated.value.actions.map((action) => ({
                        ...(action.id === undefined ? {} : { id: action.id }),
                        kind: action.kind,
                        description: action.description,
                        owner: action.owner,
                        ...(action.obligationId === undefined ? {} : { obligationId: action.obligationId }),
                        ...(action.bottleneckId === undefined ? {} : { bottleneckId: action.bottleneckId }),
                        ...(action.findingId === undefined ? {} : { findingId: action.findingId }),
                        ...(action.laneId === undefined ? {} : { laneId: action.laneId }),
                        ...(action.expectedEffect === undefined
                            ? {}
                            : { expectedEffect: action.expectedEffect }),
                        ...(action.verificationCriterion === undefined
                            ? {}
                            : { verificationCriterion: action.verificationCriterion }),
                        ...(action.kind === 'owner_clarification' ? { requiresOwnerDecision: true } : {}),
                    }));
                    const actionPlan = planSessionReviewActions({
                        reviewId: launch.capture.reviewId,
                        createdAt: now,
                        findings: validated.value.findings,
                        proposals,
                        ownerDecisionObligationIds,
                        ...(authorization === undefined || activeExecution === undefined
                            ? {}
                            : {
                                authority: {
                                    authorization,
                                    readyLaneIds,
                                    unavailableLaneReasons,
                                    availableCapacity: Math.max(0, Math.min(activeExecution.writingLimit, activeExecution.maxWriteLanes) -
                                        occupiedWriters),
                                },
                            }),
                    });
                    const treeSessionIds = new Set(launch.capture.treeSessionIds);
                    const previousBottlenecks = Object.values(review.bottlenecks).filter((bottleneck) => bottleneck.rootSessionId === launch.capture.rootSessionId ||
                        (bottleneck.rootSessionId === undefined &&
                            (treeSessionIds.has(bottleneck.subject) ||
                                bottleneck.subject === launch.capture.rootSessionId)));
                    const modelBottlenecks = validated.value.bottlenecks;
                    const observedCauses = new Set(modelBottlenecks.map((bottleneck) => bottleneck.cause));
                    const bottleneckAssessment = assessSessionReviewBottlenecks({
                        now,
                        rootSessionId: launch.capture.rootSessionId,
                        previous: previousBottlenecks,
                        actions: actionPlan.actions,
                        observations: [
                            ...modelBottlenecks.map((bottleneck) => ({
                                id: bottleneck.id,
                                cause: bottleneck.cause,
                                description: bottleneck.description,
                                owner: bottleneck.owner,
                                subject: bottleneck.subject,
                                ...(bottleneck.releaseObserved === true ? { releaseObserved: true } : {}),
                                ...(bottleneck.changedObserved === true ? { changedObserved: true } : {}),
                                evidence: bottleneck.evidence ?? 'semantic review reported this bottleneck',
                            })),
                            ...previousBottlenecks
                                .filter((bottleneck) => bottleneck.status !== 'released' && !observedCauses.has(bottleneck.cause))
                                .map((bottleneck) => ({
                                id: bottleneck.id,
                                cause: bottleneck.cause,
                                description: bottleneck.description,
                                owner: bottleneck.owner,
                                subject: bottleneck.subject,
                                evidence: 'previous bottleneck remains unresolved at the next review',
                            })),
                        ],
                    });
                    const remedyOutcomes = [
                        ...prior.remedyOutcomes.filter((outcome) => !bottleneckAssessment.outcomes.some((next) => next.bottleneckId === outcome.bottleneckId &&
                            next.actionId === outcome.actionId)),
                        ...bottleneckAssessment.outcomes,
                    ].slice(-50);
                    const actionIds = actionPlan.actions.map((action) => action.id);
                    const coverageFact = sessionReviewCoverageFact({
                        reviewId: launch.capture.reviewId,
                        coveredSessionIds: validated.value.result.coveredSessionIds,
                        coveredObligations: validated.value.coveredObligations,
                        uncoveredObligations: validated.value.uncoveredObligations,
                        findingIds: validated.value.findings.map((finding) => finding.id),
                        actionIds,
                    });
                    const { overdueSince: _clearedOverdueSince, overdueCause: _clearedOverdueCause, error: _clearedError, capabilityGap: _clearedCapabilityGap, ...priorValidated } = prior;
                    void _clearedOverdueSince;
                    void _clearedOverdueCause;
                    void _clearedError;
                    void _clearedCapabilityGap;
                    const record = {
                        ...priorValidated,
                        status: 'validated',
                        validatedAt: now,
                        nextReviewAt,
                        coveredSessionIds: validated.value.result.coveredSessionIds,
                        coveredObligations: validated.value.coveredObligations,
                        uncoveredObligations: validated.value.uncoveredObligations,
                        missingObligations: validated.value.missingObligations,
                        findingIds: validated.value.findings.map((finding) => finding.id),
                        actionIds,
                        remedyOutcomes,
                        usage,
                        summary: validated.value.findings.length === 0 ? coverageFact : validated.value.result.summary,
                    };
                    const applied = applyValidatedSessionReview(review, launch.capture, {
                        ...validated.value,
                        actions: actionPlan.actions,
                        bottlenecks: [],
                    }, record, now);
                    const bottlenecks = {
                        ...applied.bottlenecks,
                    };
                    for (const bottleneck of bottleneckAssessment.bottlenecks) {
                        bottlenecks[bottleneck.id] = bottleneck;
                    }
                    const appliedWithBottlenecks = { ...applied, bottlenecks };
                    const openActions = actionIds
                        .map((id) => appliedWithBottlenecks.actions[id])
                        .filter((action) => action !== undefined);
                    return {
                        review: appliedWithBottlenecks,
                        changed: true,
                        result: {
                            stopped: false,
                            record,
                            actions: openActions,
                            state: { ...base, sessionReviews: appliedWithBottlenecks },
                        },
                    };
                });
                if (completion === undefined || completion.stopped || completion.record === undefined)
                    continue;
                if (completion.actions.length > 0) {
                    deliveredActions = await this.deliverSessionReviewActions(workspace, launch.capture.rootSessionId, completion.record, completion.actions, completion.state, now);
                    const statusById = new Map(deliveredActions.map((action) => [action.id, action]));
                    for (const action of deliveredActions) {
                        if (action.status === 'pending' && action.delivery === 'direct_mechanical') {
                            mechanicalDeliveries.push({
                                actionId: action.id,
                                rootSessionId: launch.capture.rootSessionId,
                            });
                        }
                    }
                    await this.mutateSessionReview(workspace, now, (review) => {
                        const actions = { ...review.actions };
                        let changed = false;
                        for (const action of deliveredActions) {
                            if (actions[action.id] !== undefined &&
                                JSON.stringify(actions[action.id]) !== JSON.stringify(action)) {
                                actions[action.id] = action;
                                changed = true;
                            }
                        }
                        const decisions = { ...review.ownerDecisions };
                        for (const action of deliveredActions) {
                            if (action.delivery !== 'owner_clarification' &&
                                action.kind !== 'owner_clarification')
                                continue;
                            if (decisions[action.id] !== undefined)
                                continue;
                            decisions[action.id] = {
                                id: action.id,
                                sessionId: launch.capture.rootSessionId,
                                question: action.description,
                                requestedAt: now,
                                status: 'open',
                                releaseCondition: action.verificationCriterion ??
                                    action.expectedEffect ??
                                    'owner answers the clarification',
                            };
                            changed = true;
                        }
                        return {
                            review: changed ? { ...review, actions, ownerDecisions: decisions } : review,
                            changed,
                            result: undefined,
                        };
                    });
                    void statusById;
                }
            }
            finally {
                this.sessionReviewRunning.delete(key);
            }
        }
        return mechanicalDeliveries;
    }
    async recordOwnerEvent(event) {
        if (this.disposed)
            return { status: 'ignored', reason: 'the execution service is disposed' };
        if (this.sessionReviewConfigured && this.sessionReviewEnabled) {
            const sourceKind = event.sourceKind;
            const authenticated = sourceKind === 'direct_owner_event' ||
                sourceKind === 'structured_owner_action' ||
                sourceKind === 'authenticated_clarification';
            if (authenticated) {
                await this.observeSessionPrompt({
                    workspaceId: event.workspaceId,
                    repositoryId: event.repositoryId,
                    sessionId: event.rootSessionId,
                    rootSessionId: event.rootSessionId,
                    role: 'root',
                    ...(event.text === undefined ? {} : { ownerRequest: event.text }),
                    requestEventId: event.eventId,
                    ...(event.childDelegation === undefined
                        ? {}
                        : { childDelegation: event.childDelegation, delegationSource: sourceKind }),
                });
            }
        }
        if (!this.enabled) {
            return { status: 'ignored', reason: 'continuous execution is disabled' };
        }
        try {
            const result = await this.runScope(event.workspaceId, (inner) => inner.recordOwnerEvent(event), {
                afterPersist: (state, value) => value.status === 'authorized'
                    ? this.assessMilestones(event.workspaceId, state, [value.executionId], this.now())
                    : state,
            }, 150);
            if (result.status === 'authorized' && result.created) {
                await this.requestReconcile(event.workspaceId);
            }
            return result;
        }
        catch (error) {
            if (error instanceof ManagerStateError) {
                return { status: 'ignored', reason: error.message, retryable: true };
            }
            throw error;
        }
    }
    async resumeStoppedChangeLeadForExecution(workspace, sessionId, executionId, change) {
        try {
            return await this.mutateLocked(workspace, async (base) => {
                const state = base;
                const existing = state.changeLeads?.[change];
                if (existing === undefined ||
                    (existing.state !== 'suspended' && existing.state !== 'stopped')) {
                    return { state: base, changed: false, result: { kind: 'none' } };
                }
                if (existing.rootSessionId !== sessionId) {
                    return { state: base, changed: false, result: { kind: 'none' } };
                }
                const summary = state.executions[executionId];
                const authorization = summary === undefined ? undefined : state.authorizations[summary.authorizationId];
                if (summary === undefined ||
                    authorization === undefined ||
                    authorization.rootSessionId !== sessionId ||
                    !authorization.units.includes(change)) {
                    return { state: base, changed: false, result: { kind: 'none' } };
                }
                const predecessor = existing.releasedLeadSessionId ?? existing.leadSessionId;
                const checkoutHead = await resolveCommit(existing.canonicalWorkspace, 'HEAD', defaultGit);
                const checkoutBranch = await resolveCommit(existing.canonicalWorkspace, existing.branch, defaultGit);
                if (checkoutHead === undefined ||
                    checkoutBranch === undefined ||
                    checkoutHead !== checkoutBranch) {
                    return {
                        state: base,
                        changed: false,
                        result: {
                            kind: 'failed',
                            code: 'WORKTREE_UNVERIFIED',
                            reason: `the canonical Change Lead checkout for "${change}" is missing, foreign or not on branch "${existing.branch}"`,
                        },
                    };
                }
                if (this.options.runtime !== undefined) {
                    const availability = this.runtimeAvailability();
                    if (!availability.ok) {
                        return {
                            state: base,
                            changed: false,
                            result: {
                                kind: 'failed',
                                code: 'CAPABILITY_UNAVAILABLE',
                                reason: `${availability.reason}; managed resumption was not admitted`,
                            },
                        };
                    }
                    if (predecessor !== undefined && predecessor !== '') {
                        const observed = this.observedLeadSessionState(predecessor);
                        if (observed === 'live') {
                            return {
                                state: base,
                                changed: false,
                                result: {
                                    kind: 'failed',
                                    code: 'SESSION_STILL_ACTIVE',
                                    reason: `prior lead session "${predecessor}" is still observed live; replacement is refused`,
                                },
                            };
                        }
                        if (observed === 'unavailable') {
                            return {
                                state: base,
                                changed: false,
                                result: {
                                    kind: 'failed',
                                    code: 'CAPABILITY_UNAVAILABLE',
                                    reason: 'the prior Change Lead session release cannot be observed',
                                },
                            };
                        }
                    }
                    for (const attempt of Object.values(state.assignments)) {
                        if (attempt.executionId !== existing.rootExecutionId || attempt.childId === undefined) {
                            continue;
                        }
                        if (attempt.attemptState !== 'intent' &&
                            attempt.attemptState !== 'submitted' &&
                            attempt.attemptState !== 'accepted' &&
                            attempt.attemptState !== 'confirmed') {
                            continue;
                        }
                        if (this.observedLeadSessionState(attempt.childId) === 'live') {
                            return {
                                state: base,
                                changed: false,
                                result: {
                                    kind: 'failed',
                                    code: 'SESSION_STILL_ACTIVE',
                                    reason: `child session "${attempt.childId}" from the stopped execution is still observed live; resumption is refused`,
                                },
                            };
                        }
                    }
                    if (this.runtimeEnvironment(workspace, base) === undefined) {
                        return {
                            state: base,
                            changed: false,
                            result: {
                                kind: 'failed',
                                code: 'CAPABILITY_UNAVAILABLE',
                                reason: 'the subagent runtime capacity cannot be observed; managed resumption was not admitted',
                            },
                        };
                    }
                }
                const resumed = resumeStoppedChangeLead(state, {
                    change,
                    authorizationId: authorization.authorizationId,
                    now: this.now(),
                });
                if (!resumed.ok) {
                    return {
                        state: base,
                        changed: false,
                        result: { kind: 'failed', code: resumed.code, reason: resumed.reason },
                    };
                }
                let nextState = resumed.state;
                const obligations = nextState.leadObligations;
                if (obligations !== undefined) {
                    const migrated = { ...obligations };
                    let changed = false;
                    const now = this.now();
                    for (const [id, obligation] of Object.entries(obligations)) {
                        if (obligation.executionId !== existing.rootExecutionId ||
                            obligation.change !== change ||
                            obligation.state === 'delivered') {
                            continue;
                        }
                        const copy = {
                            ...obligation,
                            executionId,
                            state: 'pending',
                            generation: summary.cancellationGeneration ?? 0,
                            updatedAt: now,
                        };
                        delete copy.reason;
                        delete copy.messageId;
                        delete copy.deliveredAt;
                        migrated[id] = copy;
                        changed = true;
                    }
                    if (changed)
                        nextState = { ...nextState, leadObligations: migrated };
                }
                return {
                    state: nextState,
                    changed: true,
                    result: { kind: 'resumed' },
                };
            });
        }
        catch (error) {
            return {
                kind: 'failed',
                code: 'STATE_UNAVAILABLE',
                reason: error instanceof Error ? error.message : String(error),
            };
        }
    }
    async activateChangeLeadSession(workspace, assignment, rootSessionId) {
        const executionId = assignment.rootExecutionId;
        const verify = (state) => {
            const summary = state.executions[executionId];
            const current = state.changeLeads?.[assignment.change];
            if (summary === undefined ||
                summary.state === 'stopped' ||
                summary.state === 'stopping' ||
                summary.state === 'completed' ||
                summary.state === 'failed' ||
                state.stopped[executionId] !== undefined) {
                return {
                    ok: false,
                    reason: 'the execution is stopped or terminal and admits no Change Lead activation',
                };
            }
            if (current === undefined ||
                current.state !== 'active' ||
                current.rootExecutionId !== executionId ||
                current.generation !== assignment.generation ||
                current.leadSessionId !== undefined) {
                return { ok: false, reason: 'the Change Lead assignment changed before activation' };
            }
            return { ok: true, cancellationGeneration: summary.cancellationGeneration };
        };
        const fresh = await this.readVerified(workspace);
        if (fresh.status !== 'ok') {
            return {
                ok: false,
                reason: `the execution state is unavailable: ${fresh.status === 'unavailable' ? fresh.reason : 'not verified'}`,
            };
        }
        const before = verify(fresh.state);
        if (!before.ok)
            return before;
        const adapter = this.options.runtime;
        if (adapter === undefined) {
            return { ok: false, reason: 'the execution runtime adapter is unavailable' };
        }
        const availability = this.runtimeAvailability();
        if (!availability.ok)
            return { ok: false, reason: availability.reason };
        let root;
        try {
            root = adapter.agent(rootSessionId);
        }
        catch {
            root = undefined;
        }
        if (root === undefined) {
            return {
                ok: false,
                reason: `the authorized root session "${rootSessionId}" is not active`,
            };
        }
        const preLaunch = await this.readVerified(workspace);
        if (preLaunch.status !== 'ok') {
            return {
                ok: false,
                reason: 'the execution state is unavailable immediately before activation',
            };
        }
        const rechecked = verify(preLaunch.state);
        if (!rechecked.ok)
            return rechecked;
        if (rechecked.cancellationGeneration !== before.cancellationGeneration) {
            return {
                ok: false,
                reason: 'the execution cancellation generation changed before activation',
            };
        }
        const controller = new AbortController();
        const controllers = this.activationControllers.get(executionId) ?? new Set();
        controllers.add(controller);
        this.activationControllers.set(executionId, controllers);
        let childId = '';
        let dispose;
        const cancel = async () => {
            if (childId !== '') {
                try {
                    if (typeof availability.runtime.interrupt === 'function') {
                        availability.runtime.interrupt(childId, { kind: 'user' });
                    }
                }
                catch {
                    // The activation may already have settled.
                }
            }
            try {
                await dispose?.();
            }
            catch {
                // The activation may already have settled.
            }
        };
        try {
            if (controller.signal.aborted) {
                return { ok: false, reason: 'the execution stopped before Change Lead activation' };
            }
            const activation = await availability.runtime.startActivation({
                provider: 'spawn',
                label: `change-lead:${assignment.change}`,
                parent: root,
                prompt: [
                    {
                        type: 'text',
                        text: `You are the accountable Change Lead for change "${assignment.change}" in canonical workspace ${assignment.canonicalWorkspace} on branch ${assignment.branch}.`,
                    },
                ],
                cwd: assignment.canonicalWorkspace,
                delivery: 'parent',
                signal: controller.signal,
            });
            const activationRecord = activation;
            if (typeof activationRecord.dispose === 'function') {
                dispose = activationRecord.dispose.bind(activation);
            }
            try {
                void Promise.resolve(activationRecord.result).catch(() => undefined);
            }
            catch {
                // A non-promise result is not this adapter's observation channel.
            }
            childId = String(activationRecord.childId ?? '');
            if (childId.trim() === '') {
                await cancel();
                return { ok: false, reason: 'the runtime returned no physical lead session identity' };
            }
            const after = await this.readVerified(workspace);
            const verified = after.status === 'ok' &&
                !controller.signal.aborted &&
                (() => {
                    const check = verify(after.state);
                    return check.ok && check.cancellationGeneration === rechecked.cancellationGeneration;
                })();
            if (!verified) {
                await cancel();
                return {
                    ok: false,
                    reason: 'the execution stopped or the Change Lead assignment changed during activation',
                };
            }
            return { ok: true, leadSessionId: childId, cancel };
        }
        catch (error) {
            await cancel();
            return { ok: false, reason: error instanceof Error ? error.message : String(error) };
        }
        finally {
            controllers.delete(controller);
            if (controllers.size === 0)
                this.activationControllers.delete(executionId);
        }
    }
    async begin(caller, input) {
        if (this.disposed) {
            return executionFailure('INTERNAL_ERROR', 'the execution service is disposed', {
                retryable: true,
            });
        }
        if (!this.enabled) {
            return executionFailure('CAPABILITY_UNAVAILABLE', 'continuous execution is disabled by Host configuration');
        }
        const capability = this.runtimeAvailability();
        try {
            const result = await this.runScope(caller.workspace, (inner) => inner.begin(caller, input), {
                afterPersist: (state, value) => value.ok
                    ? this.assessMilestones(caller.workspace, state, [value.executionId], this.now())
                    : state,
            });
            if (!capability.ok) {
                if (result.ok) {
                    return executionFailure('CAPABILITY_UNAVAILABLE', `${capability.reason}; managed execution was not admitted`, { retryable: true, executionId: result.executionId });
                }
                return result;
            }
            if (result.ok) {
                let changeLeadCapability = this.changeLeadCapability();
                const loaded = await this.readVerified(caller.workspace);
                const authorizationRecord = loaded.status === 'ok' ? loaded.state.authorizations[result.authorizationId] : undefined;
                const existingSummary = loaded.status === 'ok' ? loaded.state.executions[result.executionId] : undefined;
                if (existingSummary?.changeLeadMode === 'manual' &&
                    changeLeadCapability?.managed === true) {
                    changeLeadCapability = {
                        ...changeLeadCapability,
                        managed: false,
                        fallback: 'manual',
                        missing: [...new Set([...changeLeadCapability.missing, 'manual_mode_frozen'])],
                        reason: 'this execution was admitted with the manual orchestration mode; runtime capability changes do not upgrade it',
                    };
                }
                if (changeLeadCapability?.managed === true &&
                    authorizationRecord?.childDelegation ===
                        'forbidden') {
                    changeLeadCapability = {
                        ...changeLeadCapability,
                        managed: false,
                        fallback: 'manual',
                        missing: [...new Set([...changeLeadCapability.missing, 'child_delegation_forbidden'])],
                        reason: 'the owner forbids child agents; managed Change Lead delegation is unavailable (child_delegation_forbidden); preserve obligations on the supported manual path',
                    };
                }
                const admittedMode = changeLeadCapability?.managed === true ? 'managed' : 'manual';
                await this.freezeChangeLeadMode(caller.workspace, result.executionId, admittedMode);
                const changeNames = [
                    ...new Set(result.units
                        .map((unit) => unit.change)
                        .filter((change) => change !== undefined)),
                ];
                if (changeLeadCapability?.managed) {
                    for (const change of changeNames) {
                        const resumed = await this.resumeStoppedChangeLeadForExecution(caller.workspace, caller.sessionId, result.executionId, change);
                        if (resumed.kind === 'failed') {
                            return executionFailure('ASSIGNMENT_CONFLICT', resumed.reason, {
                                executionId: result.executionId,
                            });
                        }
                    }
                    for (const change of changeNames) {
                        const assigned = await this.assignChangeLead(caller.workspace, {
                            rootSessionId: caller.sessionId,
                            rootExecutionId: result.executionId,
                            change,
                        });
                        if (!assigned.ok) {
                            const existing = assigned.existingAssignment;
                            const ownerSuffix = existing === undefined
                                ? ''
                                : `; existing owner is root session "${existing.rootSessionId}" (${existing.state})`;
                            return executionFailure(existing !== undefined || assigned.code === 'ASSIGNMENT_CONFLICT'
                                ? 'ASSIGNMENT_CONFLICT'
                                : 'SCOPE_NOT_AUTHORIZED', `${assigned.reason}${ownerSuffix}`, {
                                executionId: result.executionId,
                                ...(existing === undefined
                                    ? {}
                                    : {
                                        details: {
                                            existingOwner: existing.rootSessionId,
                                            existingAssignmentId: existing.assignmentId,
                                            change,
                                        },
                                    }),
                            });
                        }
                    }
                    for (const change of changeNames) {
                        const current = await this.getChangeLead(caller.workspace, change);
                        if (current === undefined ||
                            current.state !== 'active' ||
                            current.leadSessionId !== undefined) {
                            continue;
                        }
                        const activated = await this.activateChangeLeadSession(caller.workspace, current, caller.sessionId);
                        if (!activated.ok) {
                            return executionFailure('CAPABILITY_UNAVAILABLE', `Change Lead activation for "${change}" failed: ${activated.reason}`, { executionId: result.executionId, retryable: true });
                        }
                        let bound;
                        try {
                            bound = await this.assignChangeLead(caller.workspace, {
                                rootSessionId: caller.sessionId,
                                rootExecutionId: result.executionId,
                                change,
                                leadSessionId: activated.leadSessionId,
                            });
                        }
                        catch (error) {
                            await activated.cancel();
                            throw error;
                        }
                        if (!bound.ok) {
                            await activated.cancel();
                            return executionFailure('CAPABILITY_UNAVAILABLE', bound.reason, {
                                executionId: result.executionId,
                                retryable: true,
                            });
                        }
                    }
                }
                await this.requestReconcile(caller.workspace);
                if (changeLeadCapability !== undefined) {
                    return { ...result, changeLeadCapability };
                }
            }
            return result;
        }
        catch (error) {
            return this.stateFailure(error);
        }
    }
    async status(caller, input) {
        const loaded = await this.readVerified(caller.workspace);
        if (loaded.status === 'unavailable') {
            return executionFailure('CAPABILITY_UNAVAILABLE', `${loaded.reason}; the status is unavailable`);
        }
        const inner = createInMemoryExecutionService({
            config: this.options.config,
            resolver: this.options.resolver,
            ...(this.options.now === undefined ? {} : { now: this.options.now }),
            state: loaded.state,
        });
        const result = await inner.status(caller, input);
        if (!result.ok)
            return result;
        const at = this.now();
        const stateForPortfolio = loaded.status === 'ok' ? loaded.state : EMPTY_EXECUTION_REGISTRY;
        const changeLeadCapability = this.changeLeadCapability();
        const authorizedChanges = [
            ...new Set(result.units
                .map((unit) => unit.change)
                .filter((change) => change !== undefined)),
        ];
        const changePortfolio = projectChangePortfolio(stateForPortfolio, {
            now: at,
            workspaceId: caller.workspace,
            authorizedExecutionIds: new Set([result.executionId]),
            authorizedChanges: this.executionManagedPortfolio(stateForPortfolio.executions[result.executionId])
                ? authorizedChanges
                : [],
            dependencyBlockers: changeDependencyBlockers(stateForPortfolio),
            ...(input.offset === undefined ? {} : { offset: input.offset }),
        });
        const withPortfolio = {
            ...result,
            changePortfolio,
            ...(changeLeadCapability === undefined ? {} : { changeLeadCapability }),
        };
        const capability = this.runtimeAvailability();
        if (capability.ok)
            return withPortfolio;
        if (result.state === 'stopped' ||
            result.state === 'completed' ||
            result.state === 'failed' ||
            result.state === 'stopping') {
            return withPortfolio;
        }
        const blocker = {
            id: `capability:runtime:${result.executionId}`,
            cause: capability.reason,
            executionId: result.executionId,
            affectedLanes: result.lanes
                .filter((lane) => lane.state !== 'completed' && lane.state !== 'cancelled')
                .map((lane) => lane.id)
                .slice(0, 16),
            firstObservedAt: at,
            owner: result.rootSessionId,
            attemptedRemedies: [],
            expectedReleaseCondition: 'the subagent runtime becomes available and observable',
            nextReviewAt: at + result.assessmentIntervalSeconds * 1000,
        };
        return {
            ...withPortfolio,
            blockers: [...result.blockers, blocker].slice(-16),
            idleReasons: [...new Set([...result.idleReasons, capability.reason])],
        };
    }
    async stop(caller, input) {
        let stoppedNow = false;
        try {
            const result = await this.runScope(caller.workspace, (inner) => inner.stop(caller, input), {
                stop: () => {
                    stoppedNow = true;
                },
            });
            if (result.ok) {
                if (stoppedNow) {
                    await this.applyStopEffects(caller.workspace, result.executionId, result.releasedLeadSessionIds ?? []);
                }
                this.notifyScheduler(caller.workspace, 'stop', result.executionId);
            }
            return result;
        }
        catch (error) {
            return this.stateFailure(error);
        }
    }
    async applyStopEffects(workspace, executionId, releasedLeadSessionIds = []) {
        for (const controller of this.activationControllers.get(executionId) ?? []) {
            controller.abort();
        }
        const adapter = this.options.runtime;
        let runtime;
        try {
            runtime = adapter?.runtime();
        }
        catch {
            runtime = undefined;
        }
        const interruptedSessions = new Set();
        const interruptLead = (leadSessionId) => {
            if (leadSessionId === '' || interruptedSessions.has(leadSessionId))
                return;
            interruptedSessions.add(leadSessionId);
            let requested = false;
            if (runtime !== undefined && typeof runtime.interrupt === 'function') {
                try {
                    runtime.interrupt(leadSessionId, { kind: 'user' });
                    requested = true;
                }
                catch {
                    requested = false;
                }
            }
            if (!requested) {
                const leadAgent = adapter?.agent(leadSessionId);
                try {
                    leadAgent?.cancel?.({ kind: 'user' });
                }
                catch {
                    // The lead activation already settled.
                }
            }
        };
        for (const leadSessionId of releasedLeadSessionIds)
            interruptLead(leadSessionId);
        const loaded = await this.readVerified(workspace);
        if (loaded.status !== 'ok')
            return;
        const state = loaded.state;
        const rootSessionId = state.executions[executionId]?.rootSessionId;
        if (rootSessionId !== undefined) {
            await this.closeSessionReview(workspace, rootSessionId, 'stopped', 'stop');
        }
        const messageRecipients = new Map();
        const queuedMessageIds = new Set(state.queuedLeadMessages?.[executionId] ?? []);
        for (const obligation of Object.values(state.leadObligations ?? {})) {
            if (obligation.executionId !== executionId || obligation.messageId === undefined)
                continue;
            queuedMessageIds.add(obligation.messageId);
            messageRecipients.set(obligation.messageId, obligation.rootSessionId);
        }
        for (const messageId of queuedMessageIds) {
            const recipient = messageRecipients.get(messageId) ?? rootSessionId;
            if (recipient === undefined)
                continue;
            const mailbox = adapter?.agent(recipient);
            try {
                mailbox?.inbox?.remove?.(messageId);
            }
            catch {
                // The message was already claimed or its mailbox is gone.
            }
        }
        for (const assignment of Object.values(state.changeLeads ?? {})) {
            if (assignment.rootExecutionId !== executionId || assignment.leadSessionId === undefined) {
                continue;
            }
            interruptLead(assignment.leadSessionId);
        }
        for (const attempt of Object.values(state.assignments)) {
            if (attempt.executionId !== executionId)
                continue;
            if (attempt.attemptState !== 'intent' &&
                attempt.attemptState !== 'submitted' &&
                attempt.attemptState !== 'accepted' &&
                attempt.attemptState !== 'confirmed') {
                continue;
            }
            if (attempt.childId === undefined)
                continue;
            let requested = false;
            if (runtime !== undefined && typeof runtime.interrupt === 'function') {
                try {
                    runtime.interrupt(attempt.childId, { kind: 'user' });
                    requested = true;
                }
                catch {
                    requested = false;
                }
            }
            if (!requested) {
                const child = adapter?.agent(attempt.childId);
                if (child !== undefined && typeof child.cancel === 'function') {
                    try {
                        child.cancel({ kind: 'user' });
                    }
                    catch {
                        // The child already settled.
                    }
                }
            }
        }
        try {
            await this.mutateLocked(workspace, async (base) => {
                const managerState = base;
                let changed = false;
                const waits = { ...base.waits };
                for (const [key, wait] of Object.entries(base.waits)) {
                    if (wait.executionId === executionId) {
                        delete waits[key];
                        changed = true;
                    }
                }
                let leadObligations = managerState.leadObligations;
                if (leadObligations !== undefined) {
                    const next = {};
                    for (const [id, obligation] of Object.entries(leadObligations)) {
                        if (obligation.executionId === executionId && obligation.state !== 'delivered') {
                            next[id] = {
                                ...obligation,
                                state: 'blocked',
                                reason: 'the execution is stopped',
                                updatedAt: this.now(),
                            };
                            changed = true;
                        }
                        else {
                            next[id] = obligation;
                        }
                    }
                    leadObligations = next;
                }
                let queuedLeadMessages = managerState.queuedLeadMessages;
                if (queuedLeadMessages?.[executionId] !== undefined) {
                    const next = { ...queuedLeadMessages };
                    delete next[executionId];
                    queuedLeadMessages = next;
                    changed = true;
                }
                if (!changed)
                    return { state: base, changed: false, result: undefined };
                return {
                    state: {
                        ...base,
                        waits,
                        ...(leadObligations === undefined ? {} : { leadObligations }),
                        ...(queuedLeadMessages === undefined ? {} : { queuedLeadMessages }),
                    },
                    changed: true,
                    result: undefined,
                };
            });
        }
        catch {
            // A stop whose effects could not be persisted still admits no work.
        }
    }
    /** Stop every active managed execution owned by a root session. */
    async stopSession(workspace, sessionId, reason) {
        if (this.disposed)
            return;
        if (this.sessionReviewEnabled) {
            await this.closeSessionReview(workspace, sessionId, 'stopped', 'stop');
        }
        if (!this.enabled)
            return;
        const loaded = await this.readVerified(workspace);
        if (loaded.status !== 'ok')
            return;
        const active = Object.values(loaded.state.executions).filter((summary) => summary.rootSessionId === sessionId &&
            summary.state !== 'stopped' &&
            summary.state !== 'stopping' &&
            summary.state !== 'completed' &&
            summary.state !== 'failed' &&
            loaded.state.stopped[summary.executionId] === undefined);
        for (const summary of active) {
            await this.stop({
                sessionId,
                workspace,
                repositoryId: summary.repositoryId,
            }, { executionId: summary.executionId });
        }
        void reason;
    }
    async ensureLeadObligations(workspace) {
        try {
            await this.mutateLocked(workspace, async (base) => {
                const state = base;
                const obligations = {
                    ...(state.leadObligations ?? {}),
                };
                let changed = false;
                const now = this.now();
                for (const summary of Object.values(base.executions)) {
                    if (summary.state === 'stopped' ||
                        summary.state === 'stopping' ||
                        summary.state === 'completed' ||
                        summary.state === 'failed' ||
                        base.stopped[summary.executionId] !== undefined) {
                        continue;
                    }
                    const ended = Object.values(base.assignments).filter((attempt) => attempt.executionId === summary.executionId &&
                        (attempt.attemptState === 'exited' || attempt.attemptState === 'failed'));
                    for (const attempt of ended) {
                        const obligationId = `${summary.executionId}:worker_end:${attempt.assignmentId}`;
                        const existing = obligations[obligationId];
                        if (existing !== undefined && existing.state !== 'pending')
                            continue;
                        if (existing !== undefined)
                            continue;
                        const lane = summary.lanes.find((entry) => entry.id === attempt.laneId);
                        const unit = summary.units.find((entry) => entry.id === lane?.unitId);
                        const change = unit?.change;
                        const assignment = change === undefined ? undefined : base.changeLeads?.[change];
                        const responsibleLead = assignment !== undefined && assignment.state === 'active'
                            ? assignment.leadSessionId
                            : undefined;
                        obligations[obligationId] = {
                            obligationId,
                            executionId: summary.executionId,
                            rootSessionId: assignment === undefined ? summary.rootSessionId : (responsibleLead ?? ''),
                            workspace,
                            laneId: attempt.laneId,
                            assignmentId: attempt.assignmentId,
                            ...(change === undefined ? {} : { change }),
                            kind: 'worker_completion',
                            state: 'pending',
                            attempts: 0,
                            maxAttempts: 3,
                            generation: summary.cancellationGeneration,
                            createdAt: attempt.endedAt ?? now,
                            updatedAt: now,
                        };
                        changed = true;
                    }
                }
                if (!changed)
                    return { state: base, changed: false, result: undefined };
                return {
                    state: { ...base, leadObligations: obligations },
                    changed: true,
                    result: undefined,
                };
            });
        }
        catch {
            // A missing lead obligation is re-derived on the next reconciliation.
        }
    }
    executionClosed(state, executionId) {
        const summary = state.executions[executionId];
        return (summary === undefined ||
            summary.state === 'stopped' ||
            summary.state === 'stopping' ||
            summary.state === 'completed' ||
            summary.state === 'failed' ||
            state.stopped[executionId] !== undefined);
    }
    /** Deliver at most one confirmed lead return per persisted obligation. */
    async deliverLeadReturns(workspace) {
        if (!this.enabled || this.disposed)
            return;
        await this.ensureLeadObligations(workspace);
        const loaded = await this.readVerified(workspace);
        if (loaded.status !== 'ok')
            return;
        const state = loaded.state;
        const pending = Object.values(state.leadObligations ?? {})
            .filter((obligation) => obligation.workspace === workspace && obligation.state === 'pending')
            .sort((left, right) => left.createdAt - right.createdAt);
        if (pending.length === 0)
            return;
        const adapter = this.options.runtime;
        for (const obligation of pending) {
            const now = this.now();
            const fresh = await this.readVerified(workspace);
            if (fresh.status !== 'ok')
                return;
            const freshState = fresh.state;
            const summary = freshState.executions[obligation.executionId];
            const integrationKind = isIntegrationReturnKind(obligation);
            let recipient = obligation.rootSessionId;
            if (integrationKind) {
                const resolved = resolveIntegrationReturn(freshState, obligation);
                if (resolved.kind === 'inactive')
                    continue;
                if (resolved.kind === 'blocked') {
                    await this.updateLeadObligation(workspace, obligation.obligationId, {
                        state: 'blocked',
                        reason: resolved.reason,
                        updatedAt: now,
                    });
                    continue;
                }
                recipient = resolved.recipient;
            }
            else {
                if (this.executionClosed(freshState, obligation.executionId) ||
                    summary?.cancellationGeneration !== obligation.generation) {
                    await this.updateLeadObligation(workspace, obligation.obligationId, {
                        state: 'blocked',
                        reason: 'the execution is stopped or terminal',
                        updatedAt: now,
                    });
                    continue;
                }
                const resolved = resolveWorkerReturn(freshState, obligation);
                if (resolved.kind === 'waiting')
                    continue;
                recipient = resolved.recipient;
            }
            const current = freshState.leadObligations?.[obligation.obligationId];
            if (current === undefined || current.state !== 'pending')
                continue;
            if (Object.values(freshState.leadObligations ?? {}).some((other) => other.obligationId !== obligation.obligationId &&
                other.rootSessionId === recipient &&
                other.state === 'delivering')) {
                continue;
            }
            if (current.attempts >= current.maxAttempts) {
                await this.updateLeadObligation(workspace, obligation.obligationId, {
                    state: 'blocked',
                    reason: 'lead return attempts exhausted',
                    updatedAt: now,
                });
                continue;
            }
            if (this.options.continuationAllowed !== undefined) {
                let allowed = false;
                try {
                    allowed = await this.options.continuationAllowed(workspace, recipient);
                }
                catch {
                    allowed = false;
                }
                if (!allowed)
                    continue;
            }
            const agent = adapter?.agent(recipient);
            if (agent === undefined)
                continue;
            if (agent.status === 'running')
                continue;
            try {
                await this.mutateLocked(workspace, async (base) => {
                    const managerState = base;
                    const live = managerState.leadObligations?.[obligation.obligationId];
                    if (live === undefined || live.state !== 'pending') {
                        return { state: base, changed: false, result: undefined };
                    }
                    const liveSummary = base.executions[live.executionId];
                    const integrationLive = isIntegrationReturnKind(live);
                    let liveRecipient = live.rootSessionId;
                    if (integrationLive) {
                        const resolved = resolveIntegrationReturn(base, live);
                        if (resolved.kind === 'inactive') {
                            return { state: base, changed: false, result: undefined };
                        }
                        if (resolved.kind === 'blocked') {
                            return {
                                state: {
                                    ...base,
                                    leadObligations: {
                                        ...managerState.leadObligations,
                                        [live.obligationId]: {
                                            ...live,
                                            state: 'blocked',
                                            reason: resolved.reason,
                                            updatedAt: now,
                                        },
                                    },
                                },
                                changed: true,
                                result: undefined,
                            };
                        }
                        liveRecipient = resolved.recipient;
                    }
                    else {
                        if (this.executionClosed(base, live.executionId) ||
                            liveSummary?.cancellationGeneration !== live.generation) {
                            return {
                                state: {
                                    ...base,
                                    leadObligations: {
                                        ...managerState.leadObligations,
                                        [live.obligationId]: {
                                            ...live,
                                            state: 'blocked',
                                            reason: 'the execution is stopped or terminal',
                                            updatedAt: now,
                                        },
                                    },
                                },
                                changed: true,
                                result: undefined,
                            };
                        }
                        const resolved = resolveWorkerReturn(base, live);
                        if (resolved.kind === 'waiting') {
                            return { state: base, changed: false, result: undefined };
                        }
                        liveRecipient = resolved.recipient;
                    }
                    if (live.attempts >= live.maxAttempts) {
                        return {
                            state: {
                                ...base,
                                leadObligations: {
                                    ...managerState.leadObligations,
                                    [live.obligationId]: {
                                        ...live,
                                        state: 'blocked',
                                        reason: 'lead return attempts exhausted',
                                        updatedAt: now,
                                    },
                                },
                            },
                            changed: true,
                            result: undefined,
                        };
                    }
                    if (Object.values(managerState.leadObligations ?? {}).some((other) => other.obligationId !== live.obligationId &&
                        other.rootSessionId === liveRecipient &&
                        other.state === 'delivering')) {
                        return { state: base, changed: false, result: undefined };
                    }
                    if (this.options.continuationAllowed !== undefined) {
                        let allowed = false;
                        try {
                            allowed = await this.options.continuationAllowed(workspace, liveRecipient);
                        }
                        catch {
                            allowed = false;
                        }
                        if (!allowed)
                            return { state: base, changed: false, result: undefined };
                    }
                    const liveAgent = adapter?.agent(liveRecipient);
                    if (liveAgent === undefined || liveAgent.status === 'running') {
                        return { state: base, changed: false, result: undefined };
                    }
                    const message = {
                        id: randomUUID(),
                        role: 'user',
                        content: [
                            {
                                type: 'text',
                                text: integrationLive
                                    ? `Change Lead attention required for change "${live.change ?? ''}": ${live.kind === 'verification_failure' ? 'combined verification failed' : live.kind === 'merge_conflict' ? 'integration merge conflict' : 'integration authorization blocked'} (${live.reason ?? live.obligationId})`
                                    : `Continuous execution ${live.executionId} has a completed worker${live.laneId === undefined ? '' : ` for lane ${live.laneId}`}. Reconcile the remaining authorized work and continue.`,
                            },
                        ],
                        source: { kind: 'workflows-lead-return' },
                    };
                    try {
                        const controller = this.options.goalController?.(liveRecipient);
                        if (controller?.suppress === true) {
                            return { state: base, changed: false, result: undefined };
                        }
                        if (typeof controller?.notify === 'function') {
                            await controller.notify(liveRecipient, {
                                kind: 'worker-event',
                                detail: message.content[0]?.text ?? 'workflows worker event',
                            });
                        }
                        else {
                            if (typeof liveAgent.steer !== 'function')
                                throw new Error('the lead cannot be steered');
                            liveAgent.steer(message);
                        }
                    }
                    catch (error) {
                        return {
                            state: {
                                ...base,
                                leadObligations: {
                                    ...managerState.leadObligations,
                                    [live.obligationId]: {
                                        ...live,
                                        state: 'pending',
                                        attempts: live.attempts + 1,
                                        reason: error instanceof Error ? error.message.slice(0, 200) : 'lead delivery failed',
                                        updatedAt: now,
                                    },
                                },
                            },
                            changed: true,
                            result: undefined,
                        };
                    }
                    const queued = managerState.queuedLeadMessages?.[live.executionId] ?? [];
                    return {
                        state: {
                            ...base,
                            leadObligations: {
                                ...managerState.leadObligations,
                                [live.obligationId]: {
                                    ...live,
                                    rootSessionId: liveRecipient,
                                    state: 'delivered',
                                    messageId: message.id,
                                    deliveredAt: now,
                                    updatedAt: now,
                                },
                            },
                            queuedLeadMessages: {
                                ...(managerState.queuedLeadMessages ?? {}),
                                [live.executionId]: [...new Set([...queued, message.id])],
                            },
                        },
                        changed: true,
                        result: undefined,
                    };
                });
            }
            catch {
                // A failed transactional delivery leaves the persisted obligation unchanged.
            }
        }
    }
    async updateLeadObligation(workspace, obligationId, patch) {
        try {
            await this.mutateLocked(workspace, async (base) => {
                const state = base;
                const current = state.leadObligations?.[obligationId];
                if (current === undefined)
                    return { state: base, changed: false, result: undefined };
                return {
                    state: {
                        ...base,
                        leadObligations: {
                            ...state.leadObligations,
                            [obligationId]: { ...current, ...patch },
                        },
                    },
                    changed: true,
                    result: undefined,
                };
            });
        }
        catch {
            // A failed observation write leaves the persisted obligation intact.
        }
    }
    async recordMilestone(executionId, kind, observedAt, attemptKey) {
        for (const workspace of this.knownWorkspaces) {
            const loaded = await this.readVerified(workspace);
            if (loaded.status !== 'ok' || loaded.state.executions[executionId] === undefined)
                continue;
            try {
                const result = await this.runScope(workspace, (inner) => {
                    const method = inner.recordMilestone;
                    if (method === undefined)
                        throw new Error('execution milestone recording is unavailable');
                    return method.call(inner, executionId, kind, observedAt, attemptKey);
                }, {
                    afterPersist: (state) => this.assessMilestones(workspace, state, [executionId], observedAt ?? this.now()),
                });
                if (result.ok) {
                    await this.reconcileChangeLeadInputs(workspace);
                    this.notifyScheduler(workspace, schedulerEventKind(kind), executionId);
                }
                return result;
            }
            catch (error) {
                return this.stateFailure(error);
            }
        }
        return {
            ok: false,
            error: {
                code: 'EXECUTION_NOT_FOUND',
                message: `execution "${executionId}" is not registered`,
                executionId,
                laneId: null,
                retryable: false,
                requiresOwner: false,
            },
        };
    }
    /** Record one Host milestone for every active execution owned by a session. */
    async recordSessionMilestone(workspace, sessionId, kind, observedAt, attemptKey) {
        if (!this.enabled || this.disposed)
            return;
        const loaded = await this.readVerified(workspace);
        if (loaded.status !== 'ok')
            return;
        const ids = Object.values(loaded.state.executions)
            .filter((summary) => summary.rootSessionId === sessionId &&
            summary.state !== 'stopped' &&
            summary.state !== 'completed' &&
            summary.state !== 'failed')
            .map((summary) => summary.executionId);
        if (ids.length === 0)
            return;
        try {
            await this.runScope(workspace, async (inner) => {
                const method = inner.recordMilestone;
                if (method === undefined)
                    return;
                for (const id of ids)
                    await method.call(inner, id, kind, observedAt, attemptKey);
            }, {
                afterPersist: (state) => this.assessMilestones(workspace, state, ids, observedAt ?? this.now()),
            }, 150);
            await this.reconcileChangeLeadInputs(workspace);
            this.notifyScheduler(workspace, schedulerEventKind(kind));
        }
        catch {
            // A milestone observation never breaks the Host turn.
        }
    }
    /** Record one Host milestone for every active execution in a workspace. */
    async recordWorkspaceMilestone(workspace, kind, observedAt, attemptKey, sessionId) {
        if (!this.enabled || this.disposed)
            return;
        const loaded = await this.readVerified(workspace);
        if (loaded.status !== 'ok')
            return;
        const ids = Object.values(loaded.state.executions)
            .filter((summary) => (sessionId === undefined || summary.rootSessionId === sessionId) &&
            summary.state !== 'stopped' &&
            summary.state !== 'completed' &&
            summary.state !== 'failed' &&
            loaded.state.stopped[summary.executionId] === undefined)
            .map((summary) => summary.executionId);
        if (ids.length === 0)
            return;
        try {
            await this.runScope(workspace, async (inner) => {
                const method = inner.recordMilestone;
                if (method === undefined)
                    return;
                for (const id of ids)
                    await method.call(inner, id, kind, observedAt, attemptKey);
            }, {
                afterPersist: (state) => this.assessMilestones(workspace, state, ids, observedAt ?? this.now()),
            }, 150);
            await this.reconcileChangeLeadInputs(workspace);
            this.notifyScheduler(workspace, schedulerEventKind(kind));
        }
        catch {
            // A milestone observation never breaks the Host turn.
        }
    }
    /** Register a workspace for recovery only from a Host lifecycle event. */
    registerWorkspace(workspace) {
        if (workspace !== '')
            this.knownWorkspaces.add(workspace);
    }
    /** Drive one reconciliation pass for a workspace (event or timer path). */
    async reconcileNow(workspace) {
        await this.requestReconcile(workspace);
    }
    /** Persist reconciliation obligations for consumers pinned to a moved parent input. */
    async reconcileChangeLeadInputs(workspace) {
        if (this.disposed)
            return;
        try {
            await this.mutateLocked(workspace, async (base) => {
                const state = base;
                const leads = { ...(state.changeLeads ?? {}) };
                let changed = false;
                const now = this.now();
                for (const dependency of Object.values(state.changeDependencies ?? {})) {
                    const consumer = leads[dependency.change];
                    const parent = leads[dependency.predecessor];
                    if (consumer === undefined ||
                        parent === undefined ||
                        consumer.state === 'delivered' ||
                        consumer.state === 'replaced') {
                        continue;
                    }
                    const parentRevision = parentInputRevisionFor(dependency.kind, parent.delivery);
                    const applied = dependencyAppliedRevision(dependency);
                    if (parentRevision === undefined || applied === undefined)
                        continue;
                    if (applied === parentRevision)
                        continue;
                    const requiredIds = inputReconciliationObligationIds(dependency.predecessor, parentRevision);
                    if (requiredIds.every((id) => consumer.obligations.includes(id) || consumer.delivery.outstanding.includes(id))) {
                        continue;
                    }
                    const next = withInputReconciliationObligations(consumer, dependency.predecessor, parentRevision, now);
                    if (JSON.stringify(next) !== JSON.stringify(consumer)) {
                        leads[dependency.change] = next;
                        changed = true;
                    }
                }
                return {
                    state: changed ? { ...base, changeLeads: leads } : base,
                    changed,
                    result: undefined,
                };
            });
        }
        catch {
            // Unavailable or unverifiable state never breaks reconciliation.
        }
    }
    /** Record a recovery milestone for restored active executions of a session. */
    async recordRecovery(workspace, sessionId) {
        if (!this.enabled || this.disposed)
            return;
        const loaded = await this.readVerified(workspace);
        if (loaded.status !== 'ok')
            return;
        const active = Object.values(loaded.state.executions).some((summary) => summary.rootSessionId === sessionId &&
            summary.state !== 'stopped' &&
            summary.state !== 'completed' &&
            summary.state !== 'failed' &&
            loaded.state.stopped[summary.executionId] === undefined);
        if (!active)
            return;
        this.knownWorkspaces.add(workspace);
        await this.recordSessionMilestone(workspace, sessionId, 'recovery');
    }
    async dispose() {
        this.disposed = true;
        if (this.timer !== undefined)
            clearInterval(this.timer);
        this.timer = undefined;
        await Promise.allSettled([...this.writeQueues.values()]);
        await Promise.allSettled([...this.reconcileQueues.values()]);
    }
    get isDisposed() {
        return this.disposed;
    }
    async snapshotState(workspace) {
        const loaded = await this.readVerified(workspace);
        if (loaded.status === 'unavailable') {
            throw new Error(`${loaded.reason}; the execution state cannot be read`);
        }
        return loaded.status === 'ok' ? loaded.state : EMPTY_EXECUTION_REGISTRY;
    }
    async projection(workspace, now, sessionId) {
        const at = now ?? this.now();
        const loaded = await this.readVerified(workspace);
        if (loaded.status === 'unavailable') {
            return unavailableExecutionProjection(at, loaded.reason);
        }
        const state = loaded.status === 'ok' ? loaded.state : EMPTY_EXECUTION_REGISTRY;
        const observations = await this.observationsFor(workspace, state);
        const source = {
            registry: state,
            ...(observations === undefined ? {} : { observations }),
            availability: 'available',
        };
        return projectExecutionStatus(source, {
            workspaceId: workspace,
            now: at,
            ...(sessionId === undefined ? {} : { sessionId }),
        });
    }
    runtimeLimit(runtime) {
        if (runtime === undefined)
            return undefined;
        try {
            const config = runtime.config;
            const value = config?.maxActiveSubagents?.get?.();
            return typeof value === 'number' && Number.isSafeInteger(value) && value > 0
                ? value
                : undefined;
        }
        catch {
            return undefined;
        }
    }
    runtimeEnvironment(workspace, state) {
        const adapter = this.options.runtime;
        if (adapter === undefined)
            return undefined;
        const runtime = adapter.runtime();
        if (runtime === undefined || !subagentRuntimeObservable(runtime))
            return undefined;
        const roleOfOccupant = (input) => {
            for (const attempt of Object.values(state.assignments)) {
                if ((input.assignmentId !== undefined && attempt.assignmentId === input.assignmentId) ||
                    (input.childId !== undefined && attempt.childId === input.childId)) {
                    const summary = state.executions[attempt.executionId];
                    const lane = summary?.lanes.find((entry) => entry.id === attempt.laneId);
                    if (lane?.mode === 'write')
                        return 'writing';
                    if (lane?.kind === 'lead')
                        return 'assessment';
                }
            }
            return 'other';
        };
        const treeIds = new Set();
        for (const summary of Object.values(state.executions)) {
            if (summary.state !== 'stopped' &&
                summary.state !== 'completed' &&
                summary.state !== 'failed') {
                treeIds.add(summary.rootSessionId);
            }
        }
        const limit = this.runtimeLimit(runtime);
        if (limit === undefined)
            return undefined;
        const runtimeSnapshots = [...treeIds].map((treeId) => ({
            treeId,
            limit,
            occupants: observeSubagentRuntime(runtime, treeId, roleOfOccupant),
        }));
        const leadRoots = {};
        for (const summary of Object.values(state.executions)) {
            leadRoots[summary.workspaceId] = summary.workspaceId || workspace;
        }
        return {
            runtime: runtimeSnapshots,
            leadRoots,
            dependencyWorld: verifiedDependencyWorld(workspace, state),
            dependencyCheckoutsAuthoritative: true,
        };
    }
    async observationsFor(workspace, state) {
        const observations = {};
        const adapterEnvironment = this.runtimeEnvironment(workspace, state);
        if (adapterEnvironment?.runtime !== undefined) {
            let occupied = 0;
            let pending = 0;
            let foreignOccupied = 0;
            let assessmentOccupants = 0;
            let reviewOccupants = 0;
            let limit = 0;
            for (const tree of adapterEnvironment.runtime) {
                limit += tree.limit;
                for (const occupant of tree.occupants) {
                    occupied += 1;
                    if (occupant.phase === 'pending' || occupant.phase === 'materializing')
                        pending += 1;
                    if (occupant.role === 'assessment')
                        assessmentOccupants += 1;
                    if (occupant.role === 'review')
                        reviewOccupants += 1;
                    if (occupant.assignmentId === undefined)
                        foreignOccupied += 1;
                }
            }
            observations.capacity = {
                runtime: {
                    limit,
                    occupied,
                    pending,
                    foreignOccupied,
                    assessmentOccupants,
                    reviewOccupants,
                },
            };
        }
        if (this.options.assessmentRoute !== undefined) {
            observations.assessmentRoute = this.options.assessmentRoute;
        }
        const usageFor = this.options.metrics?.usageFor;
        if (typeof usageFor === 'function') {
            const usageByExecution = {};
            for (const summary of Object.values(state.executions)) {
                if (summary.workspaceId !== workspace && summary.repositoryId !== workspace) {
                    continue;
                }
                try {
                    const usage = usageFor.call(this.options.metrics, summary.executionId);
                    if (usage !== undefined)
                        usageByExecution[summary.executionId] = usage;
                }
                catch {
                    // Unavailable metrics stay unknown for this execution.
                }
            }
            if (Object.keys(usageByExecution).length > 0) {
                observations.usageByExecution = usageByExecution;
            }
        }
        const [runtimeObs, customObs] = await Promise.all([
            adapterEnvironment === undefined
                ? undefined
                : this.options.runtime?.observations?.(workspace, state),
            this.options.observations?.(workspace, state),
        ]);
        for (const source of [runtimeObs, customObs]) {
            if (source === undefined)
                continue;
            for (const [key, value] of Object.entries(source)) {
                if (value !== undefined)
                    observations[key] = value;
            }
        }
        return Object.keys(observations).length === 0
            ? undefined
            : observations;
    }
    async prepareWorktrees(workspace, state) {
        const requests = [];
        for (const summary of Object.values(state.executions)) {
            if (summary.state === 'stopped' ||
                summary.state === 'completed' ||
                summary.state === 'failed' ||
                state.stopped[summary.executionId] !== undefined) {
                continue;
            }
            const authorization = state.authorizations[summary.authorizationId];
            if ((authorization?.parallel ?? summary.parallel) === false)
                continue;
            if (authorization?.childDelegation === 'forbidden')
                continue;
            for (const lane of summary.lanes) {
                if (lane.mode !== 'write' || lane.worktree !== undefined)
                    continue;
                if (lane.state !== 'planned' && lane.state !== 'ready')
                    continue;
                requests.push({
                    executionId: summary.executionId,
                    laneId: lane.id,
                    request: {
                        workspace: summary.workspaceId || workspace,
                        executionId: summary.executionId,
                        laneId: lane.id,
                        baseRevision: 'HEAD',
                        callId: `prepare:${summary.executionId}:${lane.id}`,
                        laneKey: lane.id,
                        session: summary.rootSessionId,
                    },
                });
            }
        }
        if (requests.length === 0)
            return false;
        const results = await Promise.all(requests.map(async (entry) => {
            try {
                return { entry, prepared: await prepareExecutionWorktree(entry.request) };
            }
            catch {
                return { entry, prepared: undefined };
            }
        }));
        const ready = results.flatMap(({ entry, prepared }) => prepared?.ok === true ? [{ entry, prepared }] : []);
        if (ready.length === 0)
            return false;
        let changed = false;
        try {
            await this.mutateLocked(workspace, async (base) => {
                let nextState = base;
                let applied = false;
                for (const { entry, prepared } of ready) {
                    if (!prepared.ok)
                        continue;
                    const summary = nextState.executions[entry.executionId];
                    const currentLane = summary?.lanes.find((lane) => lane.id === entry.laneId);
                    if (summary === undefined ||
                        nextState.stopped[entry.executionId] !== undefined ||
                        summary.state === 'stopped' ||
                        summary.state === 'stopping' ||
                        summary.state === 'completed' ||
                        summary.state === 'failed' ||
                        currentLane === undefined ||
                        currentLane.worktree !== undefined) {
                        continue;
                    }
                    const updatedLane = {
                        ...currentLane,
                        worktree: prepared.path,
                        branch: prepared.branch,
                        baseRevision: prepared.baseRevision,
                    };
                    nextState = {
                        ...nextState,
                        executions: {
                            ...nextState.executions,
                            [entry.executionId]: {
                                ...summary,
                                lanes: summary.lanes.map((entryLane) => entryLane.id === entry.laneId ? updatedLane : entryLane),
                            },
                        },
                        lanes: {
                            ...nextState.lanes,
                            [`${entry.executionId}\u0000${entry.laneId}`]: updatedLane,
                        },
                    };
                    applied = true;
                }
                return { state: nextState, changed: applied, result: undefined };
            });
            changed = true;
        }
        catch {
            // Worktree preparation failure leaves the lane unprepared; no write is admitted.
        }
        return changed;
    }
    notifyScheduler(workspace, kind, executionId) {
        if (!this.enabled || this.disposed)
            return;
        void this.requestReconcile(workspace, {
            id: `host:${kind}:${String(this.now())}:${randomUUID().slice(0, 8)}`,
            kind,
            ...(executionId === undefined ? {} : { executionId }),
        });
    }
    async reconcileAll() {
        if (this.disposed)
            return;
        for (const workspace of this.knownWorkspaces) {
            try {
                await this.reconcileChangeLeadInputs(workspace);
                await this.requestReconcile(workspace);
            }
            catch {
                // A periodic reconciliation failure never breaks the Host.
            }
        }
    }
    async requestReconcile(workspace, _event) {
        if ((!this.enabled && !this.sessionReviewEnabled) || this.disposed)
            return;
        await this.reconcileChangeLeadInputs(workspace);
        if (this.options.runtime === undefined && !this.sessionReviewEnabled)
            return;
        const key = await this.stateFile(workspace);
        const previous = this.reconcileQueues.get(key) ?? Promise.resolve();
        const next = previous.catch(() => undefined).then(() => this.reconcileOnce(workspace));
        this.reconcileQueues.set(key, next.catch(() => undefined));
        return next;
    }
    async reconcileOnce(workspace) {
        if (this.disposed || (!this.enabled && !this.sessionReviewEnabled))
            return;
        await this.reconcileChangeLeadInputs(workspace);
        const pendingMechanicalDeliveries = this.sessionReviewEnabled
            ? await this.reconcileSessionReviews(workspace)
            : [];
        const finish = async () => {
            if (pendingMechanicalDeliveries.length > 0) {
                await this.confirmSessionReviewMechanicalActions(workspace, pendingMechanicalDeliveries);
            }
        };
        if (!this.enabled) {
            await finish();
            return;
        }
        let loaded = await this.readVerified(workspace);
        if (loaded.status !== 'ok') {
            await finish();
            return;
        }
        const active = (state) => Object.values(state.executions).some((summary) => summary.state !== 'stopped' &&
            summary.state !== 'stopping' &&
            summary.state !== 'completed' &&
            summary.state !== 'failed' &&
            state.stopped[summary.executionId] === undefined);
        if (!active(loaded.state)) {
            await finish();
            return;
        }
        await this.runAssessmentCycle(workspace);
        await this.deliverLeadReturns(workspace);
        loaded = await this.readVerified(workspace);
        if (loaded.status !== 'ok' || !active(loaded.state)) {
            await finish();
            return;
        }
        const capability = this.runtimeAvailability();
        if (!capability.ok) {
            await finish();
            return;
        }
        await this.prepareWorktrees(workspace, loaded.state);
        loaded = await this.readVerified(workspace);
        if (loaded.status !== 'ok' || !active(loaded.state)) {
            await finish();
            return;
        }
        const state = loaded.state;
        const adapter = this.options.runtime;
        if (adapter === undefined) {
            await finish();
            return;
        }
        const adapterEnvironment = this.runtimeEnvironment(workspace, state);
        if (adapterEnvironment === undefined) {
            await finish();
            return;
        }
        const observedGenerations = new Map(Object.values(state.executions).map((summary) => [
            summary.executionId,
            summary.cancellationGeneration,
        ]));
        const pendingSubmits = [];
        const scheduler = new ExecutionScheduler({
            clock: createSystemSchedulerClock(),
            state,
            observe: () => {
                const runtime = adapter.runtime();
                if (runtime === undefined || !subagentRuntimeObservable(runtime)) {
                    throw new Error('the subagent runtime capacity cannot be observed');
                }
                const fresh = this.runtimeEnvironment(workspace, state);
                if (fresh === undefined)
                    throw new Error('the subagent runtime capacity cannot be observed');
                return fresh;
            },
            submit: (submission) => {
                const task = (async () => {
                    const queued = this.writeQueues.get(workspace);
                    if (queued !== undefined)
                        await queued;
                    const fresh = await this.readVerified(workspace);
                    if (fresh.status !== 'ok') {
                        throw new SubagentAssignmentError('STATE_UNAVAILABLE', 'the execution state cannot be verified; no assignment was started', true);
                    }
                    const freshSummary = fresh.state.executions[submission.executionId];
                    if (freshSummary === undefined ||
                        freshSummary.state === 'stopped' ||
                        freshSummary.state === 'stopping' ||
                        freshSummary.state === 'completed' ||
                        freshSummary.state === 'failed' ||
                        fresh.state.stopped[submission.executionId] !== undefined) {
                        throw new SubagentAssignmentError('EXECUTION_STOPPED', 'the execution is stopped or terminal; no assignment was started');
                    }
                    if (freshSummary.cancellationGeneration !==
                        (observedGenerations.get(submission.executionId) ?? freshSummary.cancellationGeneration)) {
                        throw new SubagentAssignmentError('CANCELLATION_GENERATION_STALE', 'the execution cancellation generation changed before dispatch; no assignment was started');
                    }
                    const authorization = fresh.state.authorizations[freshSummary.authorizationId];
                    if (authorization?.childDelegation === 'forbidden') {
                        throw new SubagentAssignmentError('DELEGATION_FORBIDDEN', 'the owner forbids child agents; no assignment was started');
                    }
                    if ((authorization?.parallel ?? freshSummary.parallel) === false &&
                        submission.mode === 'write') {
                        throw new SubagentAssignmentError('DELEGATION_FORBIDDEN', 'the owner forbids implementation delegation; no worker was started');
                    }
                    const durableIntent = fresh.state.assignments[submission.attempt.assignmentId];
                    if (durableIntent === undefined ||
                        durableIntent.executionId !== submission.executionId ||
                        durableIntent.laneId !== submission.laneId ||
                        (durableIntent.attemptState !== 'intent' && durableIntent.attemptState !== 'submitted')) {
                        throw new SubagentAssignmentError('STATE_UNAVAILABLE', 'the assignment intent was not durably recorded; no assignment was started', true);
                    }
                    const runtime = adapter.runtime();
                    if (runtime === undefined) {
                        throw new SubagentAssignmentError('RUNTIME_UNAVAILABLE', 'the subagent runtime is unavailable; no assignment was started', true);
                    }
                    const parent = adapter.agent(submission.ownerSessionId);
                    if (parent === undefined) {
                        throw new SubagentAssignmentError('PARENT_UNAVAILABLE', 'the authorized root session is offline; no assignment was started');
                    }
                    const controller = new AbortController();
                    const controllers = this.activationControllers.get(submission.executionId) ?? new Set();
                    controllers.add(controller);
                    this.activationControllers.set(submission.executionId, controllers);
                    const expectedCancellation = freshSummary.cancellationGeneration;
                    const expectedGeneration = freshSummary.generation;
                    return submitAssignment({
                        runtime,
                        parent,
                        submission,
                        provider: submission.provider ?? 'spawn',
                        delivery: 'parent',
                        signal: controller.signal,
                        now: this.options.now,
                    })
                        .then(async (ack) => {
                        const after = await this.readVerified(workspace);
                        const afterSummary = after.status === 'ok' ? after.state.executions[submission.executionId] : undefined;
                        const changedAfterDispatch = controller.signal.aborted ||
                            after.status !== 'ok' ||
                            afterSummary === undefined ||
                            afterSummary.state === 'stopped' ||
                            afterSummary.state === 'stopping' ||
                            after.state.stopped[submission.executionId] !== undefined ||
                            afterSummary.cancellationGeneration !== expectedCancellation ||
                            afterSummary.generation !== expectedGeneration;
                        if (changedAfterDispatch) {
                            let interrupted = false;
                            try {
                                if (typeof runtime.interrupt === 'function') {
                                    runtime.interrupt(ack.childId, { kind: 'user' });
                                    interrupted = true;
                                }
                            }
                            catch {
                                interrupted = false;
                            }
                            if (!interrupted) {
                                const child = adapter.agent(ack.childId);
                                try {
                                    child?.cancel?.({ kind: 'user' });
                                }
                                catch {
                                    // The published child already settled or cannot be reached.
                                }
                            }
                            throw new SubagentAssignmentError('EXECUTION_STOPPED', 'the execution changed or stopped while the assignment was in flight; the child was cancelled');
                        }
                        return ack;
                    })
                        .finally(() => {
                        controllers.delete(controller);
                        if (controllers.size === 0)
                            this.activationControllers.delete(submission.executionId);
                    });
                })();
                pendingSubmits.push(task);
                return task;
            },
            onStateChange: (nextState, change) => {
                const write = this.enqueueSchedulerStateWrite(workspace, nextState, change);
                this.writeQueues.set(workspace, write);
            },
        });
        try {
            const pass = await scheduler.reconcile();
            await Promise.allSettled(pendingSubmits);
            for (let turn = 0; turn < 8; turn += 1) {
                await Promise.resolve();
                await this.writeQueues.get(workspace);
            }
            if (pass !== undefined && pass.admissions.length > 0) {
                await this.recordSessionAdmissionMilestone(workspace, state);
            }
        }
        finally {
            scheduler.dispose();
        }
        await finish();
    }
    async recordSessionAdmissionMilestone(workspace, _state) {
        // Admission changes are persisted by scheduler state writes; a scope change
        // is re-evaluated on the next reconciliation pass.
        void workspace;
    }
    enqueueSchedulerStateWrite(workspace, proposed, change) {
        const previous = this.writeQueues.get(workspace) ?? Promise.resolve();
        const next = previous
            .catch(() => undefined)
            .then(async () => {
            try {
                await this.mutateLocked(workspace, async (base) => {
                    const merged = mergePreservingStops(base, proposed);
                    const executions = {};
                    for (const [id, summary] of Object.entries(merged.executions)) {
                        const hasAssignment = Object.values(merged.assignments).some((attempt) => attempt.executionId === id &&
                            (attempt.attemptState === 'accepted' ||
                                attempt.attemptState === 'confirmed' ||
                                attempt.attemptState === 'submitted'));
                        executions[id] =
                            summary.state === 'planning' && hasAssignment
                                ? { ...summary, state: 'running' }
                                : summary;
                    }
                    return {
                        state: { ...merged, executions },
                        changed: true,
                        result: undefined,
                    };
                });
            }
            catch {
                // An unavailable auth/runtime never overwrites the signed state.
            }
            finally {
                await this.flushDeferredObservations(workspace).catch(() => undefined);
            }
        });
        this.writeQueues.set(workspace, next.catch(() => undefined));
        void change;
        return next;
    }
    /** Feed one actual runtime observation (start/end/confirmation) into scheduling. */
    async observeRuntime(workspace, observation) {
        if (!this.enabled || this.disposed || this.options.runtime === undefined)
            return;
        let key;
        try {
            key = await this.stateFile(workspace);
        }
        catch {
            return;
        }
        const previous = this.observationQueues.get(key) ?? Promise.resolve();
        const next = previous
            .catch(() => undefined)
            .then(() => this.applyRuntimeObservation(workspace, key, observation));
        this.observationQueues.set(key, next.catch(() => undefined));
        return next;
    }
    deferObservation(key, observation) {
        const pending = this.deferredObservations.get(key) ?? [];
        if (pending.some((entry) => entry.childId === observation.childId &&
            entry.runId === observation.runId &&
            entry.exited === observation.exited &&
            entry.assignmentId === observation.assignmentId)) {
            return;
        }
        pending.push(observation);
        this.deferredObservations.set(key, pending);
    }
    async flushDeferredObservations(workspace) {
        let key;
        try {
            key = await this.stateFile(workspace);
        }
        catch {
            return;
        }
        if (this.flushingObservations.has(key))
            return;
        const pending = this.deferredObservations.get(key);
        if (pending === undefined || pending.length === 0)
            return;
        this.deferredObservations.delete(key);
        this.flushingObservations.add(key);
        try {
            for (const observation of pending)
                await this.observeRuntime(workspace, observation);
            await this.observationQueues.get(key);
        }
        catch {
            // A deferred observation is retried after the next state write.
        }
        finally {
            this.flushingObservations.delete(key);
        }
    }
    async applyRuntimeObservation(workspace, key, observation) {
        let seen = false;
        let deferred = false;
        try {
            await this.mutateLocked(workspace, async (base) => {
                const attempt = Object.values(base.assignments).find((candidate) => (observation.assignmentId !== undefined &&
                    candidate.assignmentId === observation.assignmentId) ||
                    (observation.childId !== '' && candidate.childId === observation.childId) ||
                    (observation.runId !== undefined &&
                        observation.runId !== '' &&
                        candidate.runId === observation.runId));
                if (attempt === undefined) {
                    deferred = true;
                    return { state: base, changed: false, result: undefined };
                }
                seen = true;
                const observed = observation.cwd === undefined &&
                    observation.root === undefined &&
                    attempt.root !== undefined
                    ? { ...observation, root: attempt.root }
                    : observation;
                const scheduler = new ExecutionScheduler({
                    clock: createSystemSchedulerClock(),
                    state: base,
                    observe: () => this.runtimeEnvironment(workspace, base) ?? {},
                    submit: () => {
                        throw new Error('observation-only scheduler cannot submit');
                    },
                });
                try {
                    scheduler.applyObservations([observed]);
                    const next = scheduler.snapshot();
                    if (next === base)
                        return { state: base, changed: false, result: undefined };
                    return { state: next, changed: true, result: undefined };
                }
                finally {
                    scheduler.dispose();
                }
            });
        }
        catch {
            // An unverifiable observation never damages the signed registry.
        }
        if (deferred)
            this.deferObservation(key, observation);
        if (seen)
            void this.requestReconcile(workspace).catch(() => undefined);
    }
    /**
     * Record the Host observation sequence of a checkpoint or worker-start tool
     * call in the same sequence space the checkpoint gates compare. This is
     * bookkeeping only: it never confirms an assignment or starts work.
     */
    async recordHostObservation(workspace, sessionId, callId, sequence, input) {
        if (this.disposed ||
            !this.enabled ||
            !Number.isFinite(sequence) ||
            callId === '' ||
            sessionId === '')
            return;
        const loaded = await this.readVerified(workspace);
        if (loaded.status !== 'ok')
            return;
        try {
            await this.mutateLocked(workspace, async (base) => {
                const state = base;
                const key = `${sessionId}\u0000${callId}`;
                const existingSequence = state.observationSequences?.[key];
                let changed = existingSequence !== sequence;
                const observationSequences = {
                    ...(state.observationSequences ?? {}),
                    [key]: sequence,
                };
                let workerStartDeclarations = state.workerStartDeclarations;
                if (input?.kind === 'worker_start' && input.arguments !== undefined) {
                    const tags = startTagsOf(input.arguments);
                    const tag = tags.length === 1 ? tags[0]?.text : undefined;
                    const previousDeclaration = state.workerStartDeclarations?.[key];
                    if (previousDeclaration === undefined ||
                        previousDeclaration.sequence !== sequence ||
                        previousDeclaration.tag !== tag) {
                        workerStartDeclarations = {
                            ...(state.workerStartDeclarations ?? {}),
                            [key]: {
                                sessionId,
                                callId,
                                sequence,
                                ...(tag === undefined ? {} : { tag }),
                                at: this.now(),
                            },
                        };
                        changed = true;
                    }
                }
                if (!changed)
                    return { state: base, changed: false, result: undefined };
                const next = {
                    ...base,
                    observationSequences,
                    ...(workerStartDeclarations === undefined ? {} : { workerStartDeclarations }),
                };
                return { state: next, changed: true, result: undefined };
            }, 150);
        }
        catch {
            // Observation bookkeeping is best-effort and never blocks the tool call.
        }
    }
    async notifyMilestone(kind) {
        for (const workspace of this.knownWorkspaces) {
            const loaded = await this.readVerified(workspace);
            if (loaded.status !== 'ok')
                continue;
            for (const summary of Object.values(loaded.state.executions)) {
                if (summary.state === 'planning' ||
                    summary.state === 'running' ||
                    summary.state === 'recovering' ||
                    summary.state === 'blocked') {
                    await this.recordMilestone(summary.executionId, kind);
                }
            }
        }
    }
    async summaryFor(state, workspace, sessionId, goalEpoch) {
        const candidates = [];
        for (const summary of Object.values(state.executions)) {
            if (summary.rootSessionId !== sessionId)
                continue;
            if (foldPath(summary.workspaceId) !== foldPath(workspace))
                continue;
            const authorization = state.authorizations[summary.authorizationId];
            if (goalEpoch !== undefined &&
                authorization?.goalEpoch !== undefined &&
                authorization.goalEpoch.split(':')[0] !== goalEpoch.split(':')[0]) {
                continue;
            }
            candidates.push(summary);
        }
        return candidates.sort((left, right) => right.generation - left.generation ||
            right.scopeRevision - left.scopeRevision ||
            right.cancellationGeneration - left.cancellationGeneration)[0];
    }
    async authorizationFor(state, workspace, sessionId, goalEpoch) {
        const candidates = [];
        for (const authorization of Object.values(state.authorizations)) {
            if (authorization.rootSessionId !== sessionId)
                continue;
            if (authorization.workspaceId !== undefined &&
                foldPath(authorization.workspaceId) !== foldPath(workspace)) {
                continue;
            }
            if (goalEpoch !== undefined &&
                authorization.goalEpoch !== undefined &&
                authorization.goalEpoch.split(':')[0] !== goalEpoch.split(':')[0]) {
                continue;
            }
            candidates.push(authorization);
        }
        return candidates.sort((left, right) => right.generation - left.generation || right.scopeRevision - left.scopeRevision)[0];
    }
    liveLanes(state, summary) {
        const laneIndex = new Map(summary.lanes.map((lane) => [lane.id, lane]));
        const attempts = Object.values(state.assignments).filter((attempt) => attempt.executionId === summary.executionId &&
            (attempt.attemptState === 'confirmed' || attempt.attemptState === 'accepted'));
        const live = [];
        for (const attempt of attempts) {
            const lane = laneIndex.get(attempt.laneId);
            if (lane === undefined)
                continue;
            const record = attempt;
            const attemptMode = record.metadata?.mode ?? lane.mode;
            const attemptOwner = record.owner ?? record.metadata?.owner ?? lane.owner ?? summary.rootSessionId;
            const attemptScope = record.scope ?? record.metadata?.scope ?? lane.paths;
            if (attempt.generation !== summary.generation ||
                attempt.fingerprint !== lane.fingerprint ||
                attemptMode !== lane.mode ||
                attemptOwner !== (lane.owner ?? summary.rootSessionId) ||
                JSON.stringify([...attemptScope].sort()) !== JSON.stringify([...lane.paths].sort()) ||
                (lane.worktree !== undefined &&
                    attempt.root !== undefined &&
                    attempt.root.replaceAll('\\', '/').toLowerCase() !==
                        lane.worktree.replaceAll('\\', '/').toLowerCase())) {
                continue;
            }
            const confirmedAt = attempt.confirmedAt ?? attempt.startedAt ?? 0;
            live.push({
                laneId: lane.id,
                assignmentId: attempt.assignmentId,
                fingerprint: attempt.fingerprint,
                confirmedAt,
                ...(attempt.startedAt === undefined ? {} : { startedAt: attempt.startedAt }),
                tag: attempt.tag,
                ...(lane.kind === 'child' ? { childId: lane.id } : {}),
                ...(lane.owner === undefined ? {} : { owner: lane.owner }),
                mode: lane.mode,
                kind: lane.kind,
                ...(lane.owner === 'lead' ? { lead: true } : {}),
                startKind: attempt.kind,
                attemptState: attempt.attemptState,
                runtimeConfirmed: attempt.attemptState === 'confirmed',
                ...(typeof attempt.hostStartSequence === 'number'
                    ? { startSequence: attempt.hostStartSequence }
                    : {}),
            });
        }
        return live;
    }
    queuedLanes(state, summary) {
        const laneIndex = new Map(summary.lanes.map((lane) => [lane.id, lane]));
        return Object.values(state.waits)
            .filter((wait) => wait.executionId === summary.executionId)
            .flatMap((wait) => {
            const lane = laneIndex.get(wait.laneId);
            if (lane === undefined)
                return [];
            return [
                {
                    laneId: wait.laneId,
                    fingerprint: wait.fingerprint,
                    wait,
                    prerequisitesSatisfied: true,
                    ...(lane.owner === undefined ? {} : { owner: lane.owner }),
                    mode: lane.mode,
                    planKey: lane.id,
                },
            ];
        });
    }
    unitsForOutcome(outcomes, units, outcomeId) {
        const direct = units.filter((unit) => unit.id === outcomeId || unit.change === outcomeId);
        if (direct.length > 0)
            return direct;
        const index = outcomes.findIndex((outcome) => outcome.id === outcomeId);
        const positional = index >= 0 ? units[index] : undefined;
        return positional === undefined ? [] : [positional];
    }
    completionObligations(state, summary, authorization, completion) {
        const obligations = [];
        const executionId = summary?.executionId ??
            (authorization === undefined ? undefined : `exec-${authorization.authorizationId}`);
        const outcomes = authorization?.outcomes ?? summary?.outcomes ?? [];
        const units = summary?.units ?? [];
        const lanes = summary?.lanes ??
            (state === undefined || executionId === undefined
                ? []
                : Object.values(state.lanes).filter((lane) => lane.executionId === executionId));
        const lanesForUnit = (unitId) => lanes.filter((lane) => lane.unitId === unitId);
        const laneVerified = (lane) => {
            if (lane.state !== 'completed')
                return false;
            if (state === undefined || executionId === undefined)
                return true;
            return Object.values(state.assignments).some((attempt) => attempt.executionId === executionId &&
                attempt.laneId === lane.id &&
                (attempt.attemptState === 'confirmed' ||
                    (attempt.attemptState === 'exited' && attempt.confirmedAt !== undefined)));
        };
        for (const outcome of outcomes) {
            const mapped = this.unitsForOutcome(outcomes, units, outcome.id);
            const mappedLanes = mapped.flatMap((unit) => lanesForUnit(unit.id));
            const completed = mapped.length > 0 &&
                mapped.every((unit) => {
                    const unitLanes = lanesForUnit(unit.id);
                    const tasksCompleted = unit.tasks.length === 0 ||
                        unit.tasks.every((task) => unitLanes.some((lane) => laneVerified(lane) && lane.taskCoverage.includes(task)));
                    return (unitLanes.length > 0 && unitLanes.every((lane) => laneVerified(lane)) && tasksCompleted);
                });
            obligations.push({
                id: `outcome:${outcome.id}`,
                kind: 'outcome',
                state: completed ? 'completed' : mapped.length === 0 ? 'unplanned' : 'pending',
                verified: completed,
                current: true,
                ...(completed
                    ? {
                        evidence: `completed lanes: ${mappedLanes
                            .map((lane) => lane.id)
                            .sort()
                            .join(', ')}`,
                    }
                    : {}),
            });
        }
        for (const unit of units) {
            const unitLanes = lanesForUnit(unit.id);
            const completed = unitLanes.length > 0 && unitLanes.every((lane) => laneVerified(lane));
            obligations.push({
                id: `unit:${unit.id}`,
                kind: 'other',
                state: completed ? 'completed' : unitLanes.length === 0 ? 'unplanned' : 'pending',
                verified: completed,
                current: true,
                ...(completed
                    ? {
                        evidence: `completed lanes: ${unitLanes
                            .map((lane) => lane.id)
                            .sort()
                            .join(', ')}`,
                    }
                    : {}),
            });
            for (const task of unit.tasks) {
                const covering = unitLanes.filter((lane) => lane.taskCoverage.includes(task));
                const taskCompleted = covering.length > 0 && covering.every((lane) => laneVerified(lane));
                obligations.push({
                    id: `task:${unit.id}:${task}`,
                    kind: 'task',
                    state: taskCompleted ? 'completed' : covering.length === 0 ? 'unplanned' : 'pending',
                    verified: taskCompleted,
                    current: true,
                    ...(taskCompleted
                        ? {
                            evidence: `completed lanes: ${covering
                                .map((lane) => lane.id)
                                .sort()
                                .join(', ')}`,
                        }
                        : {}),
                });
            }
        }
        if (authorization !== undefined && summary !== undefined) {
            for (const unitId of authorization.units) {
                if (units.some((unit) => unit.id === unitId))
                    continue;
                obligations.push({
                    id: `authorized-unit:${unitId}`,
                    kind: 'other',
                    state: 'missing',
                    verified: false,
                    current: true,
                });
            }
        }
        if (state !== undefined && executionId !== undefined) {
            const managerState = state;
            for (const obligation of Object.values(managerState.leadObligations ?? {})) {
                if (obligation.executionId !== executionId)
                    continue;
                if (obligation.state === 'delivered')
                    continue;
                obligations.push({
                    id: `handoff:${obligation.obligationId}`,
                    kind: 'handoff',
                    state: obligation.state,
                    verified: false,
                    current: true,
                });
            }
            for (const attempt of Object.values(state.assignments)) {
                if (attempt.executionId !== executionId || attempt.confirmedAt === undefined)
                    continue;
                if (attempt.attemptState !== 'exited' && attempt.attemptState !== 'failed')
                    continue;
                const obligationId = `${executionId}:worker_end:${attempt.assignmentId}`;
                if (managerState.leadObligations?.[obligationId] !== undefined)
                    continue;
                obligations.push({
                    id: `handoff:${obligationId}`,
                    kind: 'handoff',
                    state: 'pending',
                    verified: false,
                    current: true,
                });
            }
        }
        const started = lanes.some((lane) => lane.state !== 'planned') ||
            (state !== undefined &&
                executionId !== undefined &&
                Object.values(state.assignments).some((attempt) => attempt.executionId === executionId));
        if (summary === undefined) {
            obligations.push({
                id: `execution:${executionId ?? 'missing'}`,
                kind: 'other',
                state: 'missing',
                verified: false,
                current: true,
            });
        }
        else if (summary.state === 'planning' && !started) {
            obligations.push({
                id: `planning:${summary.executionId}`,
                kind: 'planning',
                state: 'pending',
                verified: false,
                current: true,
            });
        }
        const due = summary === undefined ? [] : summary.assessmentsDue;
        if (summary === undefined || due.length > 0) {
            obligations.push({
                id: `assessment:${executionId ?? 'missing'}`,
                kind: 'assessment',
                state: 'pending',
                verified: false,
                current: true,
            });
        }
        for (const lane of lanes) {
            if (lane.state === 'completed' || lane.state === 'cancelled')
                continue;
            const kind = lane.state === 'awaiting_review'
                ? 'review'
                : lane.state === 'needs_correction'
                    ? 'correction'
                    : lane.state === 'awaiting_integration'
                        ? 'integration'
                        : lane.state === 'recovering'
                            ? 'recovery'
                            : lane.state === 'capacity_wait'
                                ? 'capacity_wait'
                                : lane.state === 'blocked'
                                    ? 'other'
                                    : 'assignment';
            obligations.push({
                id: `lane:${lane.id}`,
                kind,
                state: lane.state,
                verified: false,
                current: true,
                required: kind === 'integration' ? true : undefined,
            });
        }
        if (completion === 'integrate') {
            const allCompleted = summary?.state === 'completed' &&
                lanes.length > 0 &&
                lanes.every((lane) => lane.state === 'completed');
            obligations.push({
                id: `integration:${executionId ?? 'missing'}`,
                kind: 'integration',
                state: allCompleted ? 'completed' : 'pending',
                verified: allCompleted,
                current: true,
                required: true,
                ...(allCompleted
                    ? { evidence: 'all execution lanes completed under integrate boundary' }
                    : {}),
            });
        }
        if (completion === 'archive') {
            const archived = summary?.state === 'completed';
            obligations.push({
                id: `archive:${executionId ?? 'missing'}`,
                kind: 'archive',
                state: archived ? 'completed' : 'pending',
                verified: archived,
                current: true,
                required: true,
                ...(archived ? { evidence: 'execution completed under archive boundary' } : {}),
            });
        }
        const stopped = state?.stopped[executionId ?? ''] !== undefined;
        if (stopped || (summary?.state !== 'stopped' && summary?.state !== 'stopping')) {
            // Stop state is conveyed through the execution block; no extra row.
        }
        return obligations;
    }
    changeCompletionBlocker(state, changes, boundary = 'integrate') {
        if (changes.length === 0)
            return undefined;
        const dependencies = Object.values(state.changeDependencies ?? {});
        if (dependencies.length === 0)
            return undefined;
        const names = [
            ...new Set([
                ...changes,
                ...dependencies.flatMap((dependency) => [dependency.change, dependency.predecessor]),
            ]),
        ];
        const checkouts = {};
        for (const lead of Object.values(state.changeLeads ?? {})) {
            try {
                const observed = execFileSync('git', ['rev-parse', 'HEAD'], {
                    cwd: lead.canonicalWorkspace,
                    encoding: 'utf8',
                    stdio: ['ignore', 'pipe', 'ignore'],
                    windowsHide: true,
                    timeout: 5_000,
                }).trim();
                if (observed !== '')
                    checkouts[lead.change] = observed;
            }
            catch {
                // An unreadable canonical checkout stays unobserved and fails closed.
            }
        }
        const commitParents = verifiedDependencyCommitParents(state, checkouts);
        const report = evaluateChangeDependencies({
            changes: names.map((change) => ({
                change,
                dependencies: dependencies.filter((dependency) => dependency.change === change),
            })),
            world: {
                facts: dependencyFactsForLeads(state),
                checkouts,
                ...(Object.keys(commitParents).length === 0 ? {} : { commitParents }),
            },
        });
        for (const change of changes) {
            const readiness = report.changes.find((entry) => entry.change === change);
            const ready = readiness === undefined
                ? true
                : boundary === 'implement'
                    ? readiness.implementationReady
                    : readiness.completionReady;
            if (!ready) {
                return `change "${change}" has unmet ${boundary === 'implement' ? 'implementation' : 'completion'} dependency: ${readiness?.blockers[0]?.message ?? 'dependency prerequisite unsatisfied'}`;
            }
        }
        return undefined;
    }
    snapshotFor(state, summary, now, request) {
        const live = this.liveLanes(state, summary);
        const schedulerEnvironment = this.runtimeEnvironment(summary.workspaceId, state) ?? {};
        const queued = this.queuedLanes(state, summary).filter((entry) => verifyCapacityWait(entry.wait, state, schedulerEnvironment).ok);
        const obligations = this.completionObligations(state, summary, state.authorizations[summary.authorizationId], summary.completion).map((item) => ({
            id: item.id,
            kind: item.kind,
            state: item.state,
            ...(item.verified === undefined ? {} : { verified: item.verified }),
            ...(item.evidence === undefined ? {} : { evidence: item.evidence }),
            ...(item.required === undefined ? {} : { required: item.required }),
        }));
        const inventory = obligations.filter((item) => item.kind !== 'other' && item.kind !== 'assessment');
        const liveIds = new Set(live.map((lane) => lane.laneId));
        const queuedIds = new Set(queued.map((lane) => lane.laneId));
        const remaining = obligations.filter((item) => item.verified !== true &&
            !liveIds.has(item.id.replace(/^lane:/u, '')) &&
            !queuedIds.has(item.id.replace(/^lane:/u, '')));
        const latestAssessment = (state.assessments[summary.executionId] ?? []).at(-1);
        const assessmentCurrent = summary.assessmentsDue.length === 0 &&
            latestAssessment !== undefined &&
            latestAssessment.scopeRevision === summary.scopeRevision &&
            latestAssessment.uncovered.length === 0;
        const deadline = typeof summary.nextAssessmentAt === 'number' &&
            Number.isFinite(summary.nextAssessmentAt) &&
            summary.nextAssessmentAt > now
            ? summary.nextAssessmentAt
            : now + summary.assessmentIntervalSeconds * 1000;
        const noUsefulAlternative = queued.length > 0 &&
            !summary.lanes.some((lane) => (lane.state === 'planned' || lane.state === 'ready') &&
                lane.kind !== 'lead' &&
                !liveIds.has(lane.id));
        const declarations = Object.values(state.workerStartDeclarations ?? {})
            .filter((entry) => entry.sessionId === summary.rootSessionId && entry.tag !== undefined)
            .sort((left, right) => left.sequence - right.sequence);
        const usedSequences = new Set();
        const occupiedCapacity = computeSchedulingCapacity(state, schedulerEnvironment, {});
        const occupiedRepository = occupiedCapacity.repositories[summary.repositoryId];
        const occupiedTree = occupiedCapacity.trees[summary.rootSessionId];
        const ownChanges = new Set(summary.units
            .map((unit) => unit.change)
            .filter((change) => change !== undefined));
        const ownAssignmentIds = new Set(Object.values(state.assignments)
            .filter((attempt) => attempt.executionId === summary.executionId)
            .map((attempt) => attempt.assignmentId));
        const ownReservation = (id) => {
            if (ownAssignmentIds.has(id))
                return true;
            if (id === `reserve:assessment:${summary.rootSessionId}` ||
                id === `reserve:review:${summary.rootSessionId}`) {
                return true;
            }
            if (id.startsWith('change-lead:')) {
                const assignmentId = id.slice('change-lead:'.length);
                return [...ownChanges].some((change) => state.changeLeads?.[change]?.assignmentId === assignmentId);
            }
            return false;
        };
        const occupiedRepositoryIds = (occupiedRepository?.occupyingIds ?? []).filter(ownReservation);
        const occupiedTreeIds = (occupiedTree?.occupyingIds ?? []).filter(ownReservation);
        const occupiedByResource = {
            ...(occupiedRepository === undefined ? {} : { writing: occupiedRepositoryIds }),
            ...(occupiedTree === undefined ? {} : { runtime_child: occupiedTreeIds }),
        };
        const occupiedReservationIds = [
            ...new Set([
                ...occupiedRepositoryIds,
                ...occupiedTreeIds,
                ...live.filter((lane) => lane.mode === 'write').map((lane) => lane.assignmentId),
            ]),
        ].sort();
        const confirmedStarts = Object.values(state.assignments)
            .filter((attempt) => attempt.executionId === summary.executionId && attempt.attemptState === 'confirmed')
            .flatMap((attempt) => {
            let sequence = attempt.hostStartSequence;
            if (sequence === undefined) {
                const declaration = declarations.find((entry) => entry.tag === attempt.tag &&
                    !usedSequences.has(entry.sequence) &&
                    entry.at <= (attempt.confirmedAt ?? 0));
                if (declaration !== undefined) {
                    sequence = declaration.sequence;
                    usedSequences.add(sequence);
                }
            }
            if (sequence === undefined)
                return [];
            return [
                {
                    assignmentId: attempt.assignmentId,
                    laneId: attempt.laneId,
                    fingerprint: attempt.fingerprint,
                    kind: attempt.kind,
                    attemptState: attempt.attemptState,
                    confirmed: true,
                    startSequence: sequence,
                    ...(attempt.startedAt === undefined ? {} : { startedAt: attempt.startedAt }),
                    ...(attempt.tag === undefined ? {} : { tag: attempt.tag }),
                },
            ];
        });
        const runtimeLimit = this.runtimeLimit(this.options.runtime?.runtime()) ?? 8;
        const snapshot = {
            executionId: summary.executionId,
            authorizationId: summary.authorizationId,
            rootSessionId: summary.rootSessionId,
            workspaceId: summary.workspaceId,
            repositoryId: summary.repositoryId,
            scopeRevision: summary.scopeRevision,
            generation: summary.generation,
            cancellationGeneration: summary.cancellationGeneration,
            snapshotGeneration: state.generation,
            writingLimit: summary.writingLimit,
            runtimeLimit,
            resourceLimit: occupiedRepository?.limit,
            live,
            queued,
            remaining,
            inventory,
            occupiedReservationIds,
            occupiedByResource,
            confirmedStarts,
            assessmentCurrent,
            assessmentDeadline: deadline,
            noUsefulAlternative,
            unrelatedObligationsHold: !obligations.some((item) => (item.kind === 'review' ||
                item.kind === 'correction' ||
                item.kind === 'decision' ||
                item.kind === 'recovery') &&
                item.verified !== true),
            ownerDecisionPending: false,
            actionableStaleBottleneck: false,
            retroOwned: request?.legacyAutomation === false,
            legacyAutomation: request?.legacyAutomation === true,
            state: 'current',
            now,
        };
        return snapshot;
    }
    async prepareCheckpoint(request) {
        const loaded = await this.readVerified(request.workspace);
        if (loaded.status !== 'ok')
            return undefined;
        const state = loaded.state;
        const summary = await this.summaryFor(state, request.workspace, request.sessionId);
        if (summary === undefined)
            return undefined;
        const snapshot = this.snapshotFor(state, summary, request.now, request);
        let projection;
        try {
            projection = buildCheckpointCoverage(snapshot);
        }
        catch {
            return undefined;
        }
        const pending = {
            queuedLaneIds: projection.queuedLaneIds,
            overflowLaneIds: projection.overflowLiveLaneIds,
            obligationIds: snapshot.remaining.map((item) => item.id),
        };
        const bottleneck = isRecord(request.arguments.bottleneck)
            ? request.arguments.bottleneck
            : undefined;
        let deferral;
        let remedyLineage;
        if (request.outcome === 'continue' &&
            bottleneck !== undefined &&
            bottleneck.action === 'worker_start' &&
            typeof bottleneck.id === 'string' &&
            bottleneck.id.trim() !== '') {
            const blocking = Array.isArray(bottleneck.blockingLanes)
                ? bottleneck.blockingLanes.filter((entry) => typeof entry === 'string')
                : [];
            const target = snapshot.queued.find((lane) => blocking.includes(lane.laneId)) ?? snapshot.queued[0];
            const declarationKey = `${request.sessionId}\u0000${request.checkpointId}\u0000${bottleneck.id.trim()}`;
            const originalDeclaration = state.remedyDeclarations?.[declarationKey];
            const observationSequencesForDeclaration = state.observationSequences ?? {};
            const declarationSequence = observationSequencesForDeclaration[`${request.sessionId}\u0000${request.callId}`];
            if (request.previousRecord === undefined &&
                originalDeclaration === undefined &&
                target !== undefined) {
                try {
                    await this.mutateLocked(request.workspace, async (base) => {
                        const registry = base;
                        if (registry.remedyDeclarations?.[declarationKey] !== undefined) {
                            return { state: base, changed: false, result: undefined };
                        }
                        return {
                            state: {
                                ...base,
                                remedyDeclarations: {
                                    ...(registry.remedyDeclarations ?? {}),
                                    [declarationKey]: {
                                        callId: request.callId,
                                        bottleneckId: bottleneck.id.trim(),
                                        laneId: target.laneId,
                                        fingerprint: target.fingerprint,
                                        ...(declarationSequence === undefined ? {} : { sequence: declarationSequence }),
                                    },
                                },
                            },
                            changed: true,
                            result: undefined,
                        };
                    });
                }
                catch {
                    // A failed declaration write never authorizes a remedy lineage.
                }
            }
            if (target !== undefined) {
                const issued = issueCapacityDeferral({
                    snapshot,
                    checkpointId: request.checkpointId,
                    callId: request.callId,
                    bottleneckId: bottleneck.id.trim(),
                    laneId: target.laneId,
                    now: request.now,
                });
                if (issued.ok)
                    deferral = issued.deferral;
            }
            const previous = request.previousRecord;
            const observationSequences = state.observationSequences ?? {};
            const observationSequenceFor = (callId) => {
                if (callId === undefined)
                    return undefined;
                const value = observationSequences[`${request.sessionId}\u0000${callId}`];
                return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
            };
            if (previous !== undefined && deferral === undefined) {
                const previousDeferral = isRecord(previous.managedDeferral)
                    ? previous.managedDeferral
                    : undefined;
                const previousCallId = typeof previous.callId === 'string'
                    ? previous.callId
                    : typeof previousDeferral?.callId === 'string'
                        ? previousDeferral.callId
                        : undefined;
                const originalSequence = observationSequenceFor(previousCallId);
                const refreshSequence = observationSequenceFor(request.callId);
                const expectedLaneId = typeof previousDeferral?.laneId === 'string'
                    ? previousDeferral.laneId
                    : (originalDeclaration?.laneId ?? (blocking.length === 1 ? blocking[0] : undefined));
                const expectedFingerprint = typeof previousDeferral?.targetFingerprint === 'string'
                    ? previousDeferral.targetFingerprint
                    : originalDeclaration?.fingerprint;
                const confirmed = (snapshot.confirmedStarts ?? []).find((start) => start.confirmed === true &&
                    start.kind !== 'continuation' &&
                    (blocking.length === 0 || blocking.includes(start.laneId)) &&
                    (expectedLaneId === undefined || start.laneId === expectedLaneId) &&
                    expectedFingerprint !== undefined &&
                    start.fingerprint === expectedFingerprint &&
                    (previousDeferral === undefined ||
                        previousDeferral.bottleneckId === undefined ||
                        previousDeferral.bottleneckId === bottleneck.id) &&
                    (previousDeferral === undefined ||
                        previousDeferral.checkpointId === undefined ||
                        previousDeferral.checkpointId === request.checkpointId) &&
                    start.startSequence !== undefined &&
                    originalSequence !== undefined &&
                    refreshSequence !== undefined &&
                    start.startSequence > originalSequence &&
                    start.startSequence < refreshSequence);
                const originalDigest = typeof previous.managedDigest === 'string'
                    ? previous.managedDigest
                    : typeof previousDeferral?.originalDigest === 'string'
                        ? previousDeferral.originalDigest
                        : undefined;
                if (previousCallId !== undefined &&
                    confirmed !== undefined &&
                    confirmed.startSequence !== undefined &&
                    originalSequence !== undefined &&
                    refreshSequence !== undefined &&
                    originalDigest !== undefined &&
                    refreshSequence > confirmed.startSequence) {
                    remedyLineage = {
                        version: 1,
                        executionId: summary.executionId,
                        scopeRevision: summary.scopeRevision,
                        generation: summary.generation,
                        checkpointId: request.checkpointId,
                        bottleneckId: bottleneck.id.trim(),
                        action: 'worker_start',
                        laneId: confirmed.laneId,
                        targetFingerprint: confirmed.fingerprint,
                        originalCallId: previousCallId,
                        originalSequence,
                        originalDigest,
                        confirmedAttemptId: confirmed.assignmentId,
                        confirmedStartSequence: confirmed.startSequence,
                    };
                }
            }
        }
        return {
            coverage: projection.coverage,
            pending,
            ...(deferral === undefined ? {} : { deferral }),
            ...(remedyLineage === undefined ? {} : { remedyLineage }),
        };
    }
    async completionRefusal(request) {
        if (this.enabled && !this.disposed)
            await this.reconcileChangeLeadInputs(request.workspace);
        const loaded = await this.readVerified(request.workspace);
        if (loaded.status === 'missing')
            return undefined;
        if (loaded.status === 'unavailable') {
            return `managed completion refused: ${loaded.reason}; the completion cannot be verified`;
        }
        const state = loaded.state;
        const workspaceKey = await this.repositoryKey(request.workspace);
        const summary = await this.summaryFor(state, request.workspace, request.sessionId, request.goalEpoch);
        const authorization = summary === undefined
            ? await this.authorizationFor(state, request.workspace, request.sessionId, request.goalEpoch)
            : state.authorizations[summary.authorizationId];
        if (summary === undefined && authorization === undefined)
            return undefined;
        if (request.goalEpoch !== undefined &&
            authorization?.goalEpoch !== undefined &&
            authorization.goalEpoch !== request.goalEpoch) {
            const authorizedGoal = authorization.goalEpoch.split(':')[0];
            const requestedGoal = request.goalEpoch.split(':')[0];
            if (authorizedGoal !== requestedGoal)
                return undefined;
            return 'managed completion refused: the linked goal epoch changed since authorization';
        }
        const executionId = summary?.executionId ??
            (authorization === undefined ? undefined : `exec-${authorization.authorizationId}`);
        const stopped = executionId !== undefined && authorization?.generation !== summary?.generation;
        const completion = summary?.completion ?? authorization?.completion ?? 'implement';
        const portfolioLeads = Object.values(state.changeLeads ?? {}).filter((assignment) => assignment.rootSessionId === request.sessionId &&
            (executionId === undefined || assignment.rootExecutionId === executionId));
        if (portfolioLeads.length > 0) {
            const unresolved = portfolioLeads.filter((assignment) => !assignmentSatisfiesCompletionBoundary(assignment, executionCompletionBoundary(state, assignment)));
            if (unresolved.length > 0) {
                const names = unresolved
                    .slice(0, 5)
                    .map((assignment) => `${assignment.change} (${assignment.state}, ${assignment.delivery.milestone})`)
                    .join(', ');
                return `managed completion refused: ${String(unresolved.length)} authorized change(s) remain undelivered: ${names}${unresolved.length > 5 ? ' …' : ''}`;
            }
        }
        const obligations = this.completionObligations(state, summary, authorization, completion);
        if (summary === undefined) {
            // Authorization without an execution summary is an incomplete managed record.
            obligations.unshift({
                id: `execution:${executionId ?? 'missing'}`,
                kind: 'other',
                state: 'missing',
                verified: false,
                current: true,
            });
        }
        const changedUnits = (summary?.units ?? [])
            .map((unit) => unit.change)
            .filter((change) => change !== undefined);
        const managedPortfolio = this.executionManagedPortfolio(summary);
        const missingAssignments = managedPortfolio
            ? [...new Set(changedUnits)].filter((change) => {
                const assignment = state.changeLeads?.[change];
                return (assignment === undefined ||
                    assignment.rootSessionId !== request.sessionId ||
                    (executionId !== undefined && assignment.rootExecutionId !== executionId));
            })
            : [];
        const completionBlocker = this.changeCompletionBlocker(state, changedUnits, completion);
        if (completionBlocker !== undefined) {
            return `managed completion refused: ${completionBlocker}`;
        }
        const obligated = obligations;
        const authorizationCurrent = authorization !== undefined &&
            (summary === undefined || authorization.generation === summary.generation) &&
            (summary === undefined || authorization.scopeRevision === summary.scopeRevision);
        const authorizationGeneration = authorization?.generation ?? -1;
        const expectedGeneration = summary?.generation ?? authorizationGeneration;
        const scopeRevision = summary?.scopeRevision ?? authorization?.scopeRevision ?? -1;
        const scopeRevisionCurrent = authorization?.scopeRevision ?? summary?.scopeRevision ?? -1;
        const input = {
            linked: true,
            execution: {
                state: summary?.state ?? (stopped ? 'stopped' : 'planning'),
                scopeRevision,
                scopeRevisionCurrent,
                canceled: summary?.state === 'stopped' ||
                    summary?.state === 'stopping' ||
                    (executionId !== undefined && state.stopped[executionId] !== undefined),
            },
            authorization: {
                current: authorizationCurrent,
                generation: authorizationGeneration,
                expectedGeneration,
                ownerAuthorized: authorization !== undefined &&
                    authorization.rootSessionId === request.sessionId &&
                    (await this.matchesRepository(request.workspace, workspaceKey, authorization)),
            },
            completion,
            obligations: obligated,
        };
        const refusal = managedCompletionRefusal(input);
        if (refusal !== undefined)
            return refusal;
        if (missingAssignments.length > 0) {
            return `managed completion refused: authorized change(s) have no Change Lead assignment: ${missingAssignments.slice(0, 5).join(', ')}${missingAssignments.length > 5 ? ' …' : ''}`;
        }
        return undefined;
    }
    async resolveLaneStart(request) {
        const loaded = await this.readVerified(request.workspace);
        if (loaded.status !== 'ok')
            return undefined;
        const state = loaded.state;
        const summary = await this.summaryFor(state, request.workspace, request.sessionId);
        if (summary === undefined)
            return undefined;
        const authorization = state.authorizations[summary.authorizationId];
        if (authorization === undefined)
            return undefined;
        if (summary.state === 'stopped' ||
            summary.state === 'stopping' ||
            summary.state === 'completed' ||
            summary.state === 'failed' ||
            state.stopped[summary.executionId] !== undefined) {
            return undefined;
        }
        const identity = request.kind === 'plan'
            ? request.change === undefined
                ? request.laneId
                : `${request.change}#${String(request.n ?? '')}`
            : request.laneId;
        const lane = summary.lanes.find((candidate) => candidate.id === identity) ??
            (request.kind === 'plan'
                ? summary.lanes.find((candidate) => candidate.child?.parentPlanKey === identity)
                : undefined);
        if (lane === undefined)
            return undefined;
        const candidateAssignments = Object.values(state.assignments).filter((attempt) => attempt.executionId === summary.executionId &&
            attempt.laneId === lane.id &&
            attempt.attemptState === 'confirmed');
        const assignment = candidateAssignments.find((attempt) => {
            const record = attempt;
            const metadata = record.metadata;
            return (attempt.generation === summary.generation &&
                attempt.fingerprint === lane.fingerprint &&
                (metadata?.mode ?? lane.mode) === lane.mode &&
                (record.owner ?? metadata?.owner ?? lane.owner ?? summary.rootSessionId) ===
                    (lane.owner ?? summary.rootSessionId) &&
                JSON.stringify([...(record.scope ?? metadata?.scope ?? lane.paths)].sort()) ===
                    JSON.stringify([...lane.paths].sort()));
        });
        if (assignment === undefined)
            return undefined;
        const metadata = assignment.metadata;
        const checkpointId = (typeof assignment.checkpointId === 'string'
            ? assignment.checkpointId
            : undefined) ??
            (typeof metadata?.checkpointId === 'string' ? metadata.checkpointId : undefined) ??
            request.checkpointId;
        const originTurn = typeof assignment.originTurn === 'number'
            ? assignment.originTurn
            : typeof metadata?.originTurn === 'number'
                ? metadata.originTurn
                : authorization.originTurn;
        const planKey = lane.child?.parentPlanKey ?? (request.kind === 'plan' ? lane.id : undefined);
        const tag = request.kind === 'plan'
            ? {
                kind: 'plan',
                change: request.change,
                n: request.n,
                checkpointId,
                laneId: lane.id,
            }
            : {
                kind: 'checkpoint',
                checkpointId,
                laneId: lane.id,
            };
        const record = assignment;
        const stored = record.metadata;
        const binding = {
            executionId: summary.executionId,
            scopeRevision: summary.scopeRevision,
            rootSessionId: summary.rootSessionId,
            originTurn: stored?.originTurn ?? record.originTurn ?? originTurn,
            checkpointId: stored?.checkpointId ?? record.checkpointId ?? checkpointId,
            laneId: lane.id,
            owner: record.owner ?? stored?.owner ?? lane.owner ?? summary.rootSessionId,
            scope: record.scope ?? stored?.scope ?? lane.paths,
            mode: stored?.mode ?? lane.mode,
            fingerprint: assignment.fingerprint,
            assignmentId: assignment.assignmentId,
            ...(assignment.root === undefined ? {} : { root: assignment.root }),
            generation: assignment.generation,
            tag: assignment.tag,
            ...(planKey === undefined ? {} : { planKey }),
            ...(assignment.childId === undefined ? {} : { childId: assignment.childId }),
            confirmed: true,
            exited: false,
        };
        const resolved = resolveManagedStandaloneLane({
            binding,
            tag,
            context: {
                executionId: summary.executionId,
                scopeRevision: summary.scopeRevision,
                generation: summary.generation,
                rootSessionId: summary.rootSessionId,
                turn: request.turn ?? originTurn,
                checkpointId,
                currentFingerprint: lane.fingerprint,
                currentMode: lane.mode,
                ...(lane.owner === undefined ? {} : { currentOwner: lane.owner }),
                currentScope: lane.paths,
                ...(request.kind === 'plan' ? { expectedPlanKey: identity } : { expectedLaneId: lane.id }),
            },
        });
        if (!resolved.ok)
            return undefined;
        return {
            laneKey: resolved.laneKey,
            fingerprint: resolved.fingerprint,
            mode: resolved.mode,
            scope: resolved.scope,
            ...(resolved.root === undefined ? {} : { root: resolved.root }),
            ...(resolved.owner === undefined ? {} : { owner: resolved.owner }),
            assignmentId: resolved.assignmentId,
            checkpointId,
            confirmed: true,
            exited: false,
            ...(resolved.childId === undefined ? {} : { childId: resolved.childId }),
            ...(resolved.planKey === undefined ? {} : { planKey: resolved.planKey }),
        };
    }
    /** Shared current snapshot and authority context for every managed close path. */
    async checkpointContext(workspace, sessionId, now) {
        const loaded = await this.readVerified(workspace);
        if (loaded.status === 'unavailable') {
            return {
                state: 'unavailable',
                ...(now === undefined ? {} : { now }),
                currentFingerprints: {},
            };
        }
        if (loaded.status === 'missing')
            return undefined;
        const state = loaded.state;
        const summary = await this.summaryFor(state, workspace, sessionId);
        if (summary === undefined)
            return undefined;
        const at = now ?? this.now();
        const snapshot = this.snapshotFor(state, summary, at);
        const currentFingerprints = {};
        for (const lane of summary.lanes)
            currentFingerprints[lane.id] = lane.fingerprint;
        return {
            snapshot,
            now: at,
            state: 'current',
            currentScopeRevision: summary.scopeRevision,
            currentGeneration: summary.generation,
            currentRegistryGeneration: state.generation,
            currentFingerprints,
            lanes: summary.lanes,
            children: summary.lanes.flatMap((lane) => (lane.child === undefined ? [] : [lane.child])),
            blockedLaneIds: summary.lanes
                .filter((lane) => lane.state === 'blocked')
                .map((lane) => lane.id),
            ...(state.changeLeads === undefined &&
                !summary.units.some((unit) => unit.change !== undefined)
                ? {}
                : {
                    changePortfolio: projectChangePortfolio(state, {
                        now: at,
                        workspaceId: workspace,
                        authorizedExecutionIds: new Set([summary.executionId]),
                        authorizedChanges: this.executionManagedPortfolio(summary)
                            ? [
                                ...new Set(summary.units
                                    .map((unit) => unit.change)
                                    .filter((change) => change !== undefined)),
                            ]
                            : [],
                        dependencyBlockers: changeDependencyBlockers(state),
                    }),
                }),
        };
    }
    /** Read one logical Change Lead assignment without mutating registry state. */
    async getChangeLead(workspace, change) {
        const loaded = await this.readVerified(workspace);
        return loaded.status === 'unavailable' ? undefined : loaded.state.changeLeads?.[change];
    }
    /** Bounded read of all logical Change Lead assignments in this registry. */
    async listChangeLeads(workspace) {
        const loaded = await this.readVerified(workspace);
        if (loaded.status === 'unavailable')
            return [];
        return Object.values(loaded.state.changeLeads ?? {}).sort((left, right) => left.change.localeCompare(right.change));
    }
    /**
     * Establish or reuse the single authenticated Change Lead assignment for a
     * change, preparing its canonical branch/worktree before persisting it.
     */
    async assignChangeLead(workspace, input) {
        if (this.disposed) {
            return {
                ok: false,
                code: 'CAPABILITY_UNAVAILABLE',
                reason: 'the execution service is disposed',
            };
        }
        const workspaceKey = await this.repositoryKey(workspace);
        try {
            return await this.mutateLocked(workspace, async (base) => {
                const state = base;
                let owner;
                let authorization;
                const coversChange = (summary, record) => summary.units.some((unit) => unit.change === input.change) &&
                    record !== undefined &&
                    record.rootSessionId === input.rootSessionId &&
                    (record.units.includes(input.change) ||
                        record.outcomes.some((outcome) => outcome.id === input.change));
                const activeOwner = (summary) => summary.state !== 'stopped' &&
                    summary.state !== 'stopping' &&
                    summary.state !== 'completed' &&
                    summary.state !== 'failed' &&
                    state.stopped[summary.executionId] === undefined;
                if (input.rootExecutionId !== undefined) {
                    const candidate = state.executions[input.rootExecutionId];
                    const record = candidate === undefined ? undefined : state.authorizations[candidate.authorizationId];
                    if (candidate === undefined ||
                        candidate.rootSessionId !== input.rootSessionId ||
                        !activeOwner(candidate) ||
                        !coversChange(candidate, record)) {
                        return {
                            state: base,
                            changed: false,
                            result: {
                                ok: false,
                                code: 'ROOT_EXECUTION_REQUIRED',
                                reason: `execution "${input.rootExecutionId}" is not an active authorized root execution for "${input.change}" owned by session "${input.rootSessionId}"`,
                            },
                        };
                    }
                    owner = candidate;
                    authorization = record;
                }
                else {
                    for (const summary of Object.values(state.executions)) {
                        if (summary.rootSessionId !== input.rootSessionId)
                            continue;
                        if (!activeOwner(summary))
                            continue;
                        const record = state.authorizations[summary.authorizationId];
                        if (!coversChange(summary, record))
                            continue;
                        owner = summary;
                        authorization = record;
                        break;
                    }
                }
                if (owner === undefined || authorization === undefined) {
                    return {
                        state: base,
                        changed: false,
                        result: {
                            ok: false,
                            code: 'ROOT_EXECUTION_REQUIRED',
                            reason: `no authorized root execution covers change "${input.change}"`,
                        },
                    };
                }
                if ((input.repositoryId !== undefined &&
                    foldPath(input.repositoryId) !== foldPath(owner.repositoryId)) ||
                    !(await this.matchesRepository(workspace, workspaceKey, owner)) ||
                    (authorization.workspaceId !== undefined &&
                        foldPath(authorization.workspaceId) !== foldPath(workspace) &&
                        foldPath(owner.repositoryId) !== foldPath(workspace) &&
                        !(await this.matchesRepository(workspace, workspaceKey, authorization)))) {
                    return {
                        state: base,
                        changed: false,
                        result: {
                            ok: false,
                            code: 'FOREIGN_WORKSPACE',
                            reason: `change "${input.change}" is not authorized in this repository`,
                        },
                    };
                }
                const existing = state.changeLeads?.[input.change];
                const conflictingLeadSessionOwner = (leadSessionId, ignoreChange) => {
                    if (leadSessionId === undefined)
                        return undefined;
                    return Object.values(state.changeLeads ?? {}).find((other) => other.change !== ignoreChange &&
                        other.leadSessionId === leadSessionId &&
                        (other.state === 'active' ||
                            other.state === 'parked' ||
                            other.state === 'suspended' ||
                            other.state === 'delivered'));
                };
                const branch = input.branch ?? `change/${input.change}`;
                if (existing !== undefined) {
                    const sameOwner = existing.rootSessionId === input.rootSessionId &&
                        existing.rootExecutionId === owner.executionId;
                    if (sameOwner &&
                        (existing.state === 'active' || existing.state === 'parked') &&
                        existing.branch === branch &&
                        (input.worktree === undefined ||
                            foldPath(input.worktree) === foldPath(existing.canonicalWorkspace))) {
                        if (input.leadSessionId !== undefined &&
                            existing.state === 'active' &&
                            existing.leadSessionId === undefined) {
                            const conflict = conflictingLeadSessionOwner(input.leadSessionId, input.change);
                            if (conflict !== undefined) {
                                return {
                                    state: base,
                                    changed: false,
                                    result: {
                                        ok: false,
                                        code: 'ASSIGNMENT_CONFLICT',
                                        reason: `lead session "${input.leadSessionId}" already owns change "${conflict.change}"`,
                                        existingAssignment: conflict,
                                    },
                                };
                            }
                            const released = existing.releasedLeadSessionId;
                            const replacingPhysical = released !== undefined && input.leadSessionId !== released;
                            if (replacingPhysical) {
                                const observed = this.observedLeadSessionState(released);
                                if (observed === 'live') {
                                    return {
                                        state: base,
                                        changed: false,
                                        result: {
                                            ok: false,
                                            code: 'ASSIGNMENT_CONFLICT',
                                            reason: `prior lead session "${released}" is still observed live; replacement is refused`,
                                            existingAssignment: existing,
                                        },
                                    };
                                }
                                if (observed === 'unavailable') {
                                    return {
                                        state: base,
                                        changed: false,
                                        result: {
                                            ok: false,
                                            code: 'CAPABILITY_UNAVAILABLE',
                                            reason: 'the prior Change Lead session release cannot be observed',
                                            existingAssignment: existing,
                                        },
                                    };
                                }
                            }
                            const boundCopy = {
                                ...existing,
                                leadSessionId: input.leadSessionId,
                                ...(replacingPhysical ? { generation: existing.generation + 1 } : {}),
                                updatedAt: this.now(),
                            };
                            delete boundCopy.releasedLeadSessionId;
                            const bound = boundCopy;
                            const nextObligations = {};
                            let obligationsChanged = false;
                            for (const [id, obligation] of Object.entries(state.leadObligations ?? {})) {
                                if (obligation.change === input.change &&
                                    obligation.executionId === existing.rootExecutionId &&
                                    obligation.state !== 'delivered' &&
                                    obligation.rootSessionId !== input.leadSessionId) {
                                    nextObligations[id] = {
                                        ...obligation,
                                        rootSessionId: input.leadSessionId,
                                        updatedAt: this.now(),
                                    };
                                    obligationsChanged = true;
                                }
                                else {
                                    nextObligations[id] = obligation;
                                }
                            }
                            const nextState = {
                                ...base,
                                changeLeads: { ...(state.changeLeads ?? {}), [input.change]: bound },
                                ...(obligationsChanged ? { leadObligations: nextObligations } : {}),
                            };
                            return {
                                state: nextState,
                                changed: true,
                                result: { ok: true, assignment: bound, created: false, reused: false },
                            };
                        }
                        if (input.leadSessionId === undefined ||
                            existing.leadSessionId === input.leadSessionId) {
                            return {
                                state: base,
                                changed: false,
                                result: {
                                    ok: true,
                                    assignment: existing,
                                    created: false,
                                    reused: true,
                                },
                            };
                        }
                    }
                    return {
                        state: base,
                        changed: false,
                        result: {
                            ok: false,
                            code: 'ASSIGNMENT_CONFLICT',
                            reason: `change "${input.change}" already has Change Lead assignment "${existing.assignmentId}" (${existing.state}, owner ${existing.rootSessionId}); conflicting ownership is refused`,
                            existingAssignment: existing,
                        },
                    };
                }
                const ownerConflict = conflictingLeadSessionOwner(input.leadSessionId, input.change);
                if (ownerConflict !== undefined) {
                    return {
                        state: base,
                        changed: false,
                        result: {
                            ok: false,
                            code: 'ASSIGNMENT_CONFLICT',
                            reason: `lead session "${input.leadSessionId}" already owns change "${ownerConflict.change}"`,
                            existingAssignment: ownerConflict,
                        },
                    };
                }
                const activeOthers = Object.values(state.changeLeads ?? {}).filter((entry) => entry.state === 'active' ||
                    entry.state === 'parked' ||
                    entry.state === 'suspended' ||
                    entry.state === 'delivered');
                for (const other of activeOthers) {
                    if (other.branch === branch) {
                        return {
                            state: base,
                            changed: false,
                            result: {
                                ok: false,
                                code: 'ASSIGNMENT_CONFLICT',
                                reason: `branch "${branch}" is already owned by change "${other.change}"`,
                                existingAssignment: other,
                            },
                        };
                    }
                    if (input.worktree !== undefined &&
                        foldPath(other.canonicalWorkspace) === foldPath(input.worktree)) {
                        return {
                            state: base,
                            changed: false,
                            result: {
                                ok: false,
                                code: 'ASSIGNMENT_CONFLICT',
                                reason: `canonical workspace already belongs to change "${other.change}"`,
                                existingAssignment: other,
                            },
                        };
                    }
                }
                if (input.writing === true) {
                    const capacity = computeSchedulingCapacity(state, {
                        ...(this.runtimeEnvironment(workspace, state) ?? {}),
                        repositoryWritingLimit: this.options.config.maxWriteLanes,
                    });
                    const repositoryId = input.repositoryId ?? owner.repositoryId;
                    const repository = capacity.repositories[repositoryId];
                    if (repository === undefined || repository.available <= 0) {
                        return {
                            state: base,
                            changed: false,
                            result: {
                                ok: false,
                                code: 'CAPACITY_WAIT',
                                reason: `the repository writing limit ${String(repository?.limit ?? this.options.config.maxWriteLanes)} is saturated; Change Lead "${input.change}" cannot receive a direct writing permit`,
                            },
                        };
                    }
                }
                let prepared;
                try {
                    prepared = await prepareChangeLeadWorkspace({
                        workspace,
                        change: input.change,
                        ...(input.baseRevision === undefined ? {} : { baseRevision: input.baseRevision }),
                        branch,
                        ...(input.worktree === undefined ? {} : { path: input.worktree }),
                    });
                }
                catch (error) {
                    return {
                        state: base,
                        changed: false,
                        result: {
                            ok: false,
                            code: 'PREPARATION_FAILED',
                            reason: error instanceof Error ? error.message : String(error),
                        },
                    };
                }
                if (!prepared.ok) {
                    const conflicting = activeOthers.find((other) => foldPath(other.canonicalWorkspace) === foldPath(prepared.root ?? ''));
                    return {
                        state: base,
                        changed: false,
                        result: {
                            ok: false,
                            code: conflicting === undefined ? prepared.code : 'ASSIGNMENT_CONFLICT',
                            reason: conflicting === undefined
                                ? prepared.reason
                                : `canonical workspace already belongs to change "${conflicting.change}"`,
                            ...(conflicting === undefined ? {} : { existingAssignment: conflicting }),
                        },
                    };
                }
                const collision = activeOthers.find((other) => foldPath(other.canonicalWorkspace) === foldPath(prepared.path) ||
                    other.branch === prepared.branch);
                if (collision !== undefined) {
                    return {
                        state: base,
                        changed: false,
                        result: {
                            ok: false,
                            code: 'ASSIGNMENT_CONFLICT',
                            reason: `canonical workspace or branch already belongs to change "${collision.change}"`,
                            existingAssignment: collision,
                        },
                    };
                }
                const now = this.now();
                const assignment = {
                    assignmentId: `change-lead:${input.change}`,
                    change: input.change,
                    repositoryId: input.repositoryId ?? owner.repositoryId,
                    rootExecutionId: owner.executionId,
                    rootSessionId: input.rootSessionId,
                    canonicalWorkspace: prepared.path,
                    branch: prepared.branch,
                    generation: 1,
                    ...(input.leadSessionId === undefined ? {} : { leadSessionId: input.leadSessionId }),
                    state: 'active',
                    phase: 'planned',
                    writing: input.writing ?? false,
                    createdAt: now,
                    updatedAt: now,
                    completedOperations: [],
                    obligations: [],
                    delivery: {
                        milestone: 'implementing',
                        baseRevision: prepared.baseRevision,
                        outstanding: [],
                    },
                };
                return {
                    state: {
                        ...base,
                        changeLeads: { ...(state.changeLeads ?? {}), [input.change]: assignment },
                    },
                    changed: true,
                    result: {
                        ok: true,
                        assignment,
                        created: prepared.created,
                        reused: false,
                    },
                };
            });
        }
        catch (error) {
            if (error instanceof ManagerStateError) {
                return { ok: false, code: error.code, reason: error.message };
            }
            throw error;
        }
    }
    /**
     * Replace the physical lead session under a new generation after confirming
     * the previous writing owner is inactive. The logical assignment survives.
     */
    async replaceChangeLead(workspace, input) {
        if (this.disposed) {
            return {
                ok: false,
                code: 'CAPABILITY_UNAVAILABLE',
                reason: 'the execution service is disposed',
            };
        }
        if (input.leadSessionId.trim() === '') {
            return { ok: false, code: 'INVALID_INPUT', reason: 'a replacement needs a lead session' };
        }
        try {
            return await this.mutateLocked(workspace, async (base) => {
                const state = base;
                const existing = state.changeLeads?.[input.change];
                if (existing === undefined) {
                    return {
                        state: base,
                        changed: false,
                        result: {
                            ok: false,
                            code: 'ASSIGNMENT_NOT_FOUND',
                            reason: `change "${input.change}" has no Change Lead assignment`,
                        },
                    };
                }
                if (existing.generation !== input.expectedGeneration) {
                    return {
                        state: base,
                        changed: false,
                        result: {
                            ok: false,
                            code: 'STALE_GENERATION',
                            reason: `expected generation ${String(input.expectedGeneration)} is stale; current generation is ${String(existing.generation)}`,
                            existingAssignment: existing,
                        },
                    };
                }
                if (existing.state === 'suspended' || existing.state === 'stopped') {
                    return {
                        state: base,
                        changed: false,
                        result: {
                            ok: false,
                            code: 'AUTHORIZATION_REQUIRED',
                            reason: 'an owner-stopped Change Lead requires renewed authorization, not replacement',
                            existingAssignment: existing,
                        },
                    };
                }
                if (existing.state === 'delivered' || existing.state === 'replaced') {
                    return {
                        state: base,
                        changed: false,
                        result: {
                            ok: false,
                            code: 'ASSIGNMENT_TERMINAL',
                            reason: `Change Lead assignment is ${existing.state}`,
                            existingAssignment: existing,
                        },
                    };
                }
                if (existing.leadSessionId === input.leadSessionId) {
                    return {
                        state: base,
                        changed: false,
                        result: {
                            ok: false,
                            code: 'INVALID_INPUT',
                            reason: 'a replacement requires a new physical lead session',
                            existingAssignment: existing,
                        },
                    };
                }
                const now = input.now ?? this.now();
                const checkoutHead = await resolveCommit(existing.canonicalWorkspace, 'HEAD', defaultGit);
                const checkoutBranch = await resolveCommit(existing.canonicalWorkspace, existing.branch, defaultGit);
                if (checkoutHead === undefined ||
                    checkoutBranch === undefined ||
                    checkoutHead !== checkoutBranch) {
                    return {
                        state: base,
                        changed: false,
                        result: {
                            ok: false,
                            code: 'WORKTREE_UNVERIFIED',
                            reason: `the canonical Change Lead checkout for "${input.change}" is missing, foreign or not on branch "${existing.branch}"`,
                            existingAssignment: existing,
                        },
                    };
                }
                if (this.options.runtime !== undefined) {
                    const capability = this.runtimeAvailability();
                    if (!capability.ok || this.runtimeEnvironment(workspace, state) === undefined) {
                        return {
                            state: base,
                            changed: false,
                            result: {
                                ok: false,
                                code: 'CAPABILITY_UNAVAILABLE',
                                reason: `${capability.ok ? 'the subagent runtime capacity cannot be observed' : capability.reason}; managed lead replacement was not admitted`,
                                existingAssignment: existing,
                            },
                        };
                    }
                }
                if (this.options.runtime !== undefined) {
                    let observedRuntime;
                    try {
                        observedRuntime = this.options.runtime.runtime();
                    }
                    catch {
                        observedRuntime = undefined;
                    }
                    if (observedRuntime !== undefined && subagentRuntimeObservable(observedRuntime)) {
                        const ownerSummary = state.executions[existing.rootExecutionId];
                        const treeId = ownerSummary?.rootSessionId ?? existing.rootSessionId;
                        const occupants = observeSubagentRuntime(observedRuntime, treeId);
                        if (existing.leadSessionId !== undefined &&
                            occupants.some((occupant) => occupant.childId === existing.leadSessionId &&
                                (occupant.phase === 'resident' ||
                                    occupant.phase === 'pending' ||
                                    occupant.phase === 'materializing'))) {
                            return {
                                state: base,
                                changed: false,
                                result: {
                                    ok: false,
                                    code: 'SESSION_STILL_ACTIVE',
                                    reason: `lead session "${existing.leadSessionId}" is still observed live by the runtime; replacement is refused`,
                                    existingAssignment: existing,
                                },
                            };
                        }
                    }
                }
                const environment = {
                    ...(this.runtimeEnvironment(workspace, state) ?? {}),
                    repositoryWritingLimit: this.options.config.maxWriteLanes,
                };
                const replaced = replaceChangeLeadOwner({
                    state,
                    change: input.change,
                    leadSessionId: input.leadSessionId,
                    confirmedInactiveSessions: input.confirmedInactiveSessions ?? [],
                    ...(input.confirmedInactiveAssignmentIds === undefined
                        ? {}
                        : { confirmedInactiveAssignmentIds: input.confirmedInactiveAssignmentIds }),
                    writing: input.writing ?? false,
                    environment,
                    requireRuntimeObservation: this.options.runtime !== undefined,
                    now,
                });
                if (!replaced.ok) {
                    return {
                        state: base,
                        changed: false,
                        result: {
                            ok: false,
                            code: replaced.code,
                            reason: replaced.reason,
                            ...(replaced.existingAssignment === undefined
                                ? {}
                                : { existingAssignment: replaced.existingAssignment }),
                        },
                    };
                }
                return {
                    state: replaced.state,
                    changed: true,
                    result: {
                        ok: true,
                        assignment: replaced.assignment,
                        previousGeneration: existing.generation,
                    },
                };
            });
        }
        catch (error) {
            if (error instanceof ManagerStateError) {
                return { ok: false, code: error.code, reason: error.message };
            }
            throw error;
        }
    }
    /** Release a confirmed inactive physical lead session; obligations stay logical. */
    async releaseChangeLead(workspace, input) {
        if (this.disposed) {
            return {
                ok: false,
                code: 'CAPABILITY_UNAVAILABLE',
                reason: 'the execution service is disposed',
            };
        }
        try {
            return await this.mutateLocked(workspace, async (base) => {
                const state = base;
                const existing = state.changeLeads?.[input.change];
                if (existing === undefined) {
                    return {
                        state: base,
                        changed: false,
                        result: {
                            ok: false,
                            code: 'ASSIGNMENT_NOT_FOUND',
                            reason: `change "${input.change}" has no Change Lead assignment`,
                        },
                    };
                }
                if (existing.generation !== input.generation) {
                    return {
                        state: base,
                        changed: false,
                        result: {
                            ok: false,
                            code: 'STALE_GENERATION',
                            reason: `Change Lead generation ${String(input.generation)} is stale`,
                        },
                    };
                }
                if (existing.state !== 'active') {
                    return {
                        state: base,
                        changed: false,
                        result: {
                            ok: false,
                            code: 'ASSIGNMENT_INACTIVE',
                            reason: `Change Lead assignment is ${existing.state}, not active`,
                        },
                    };
                }
                const confirmedInactive = existing.leadSessionId !== undefined
                    ? input.confirmedInactiveSessions.includes(existing.leadSessionId)
                    : input.confirmedInactiveSessions.includes(existing.assignmentId) ||
                        (input.confirmedInactiveAssignmentIds ?? []).includes(existing.assignmentId);
                if (!confirmedInactive) {
                    return {
                        state: base,
                        changed: false,
                        result: {
                            ok: false,
                            code: 'SESSION_STILL_ACTIVE',
                            reason: existing.leadSessionId !== undefined
                                ? `lead session "${existing.leadSessionId}" is not confirmed inactive`
                                : `assignment "${existing.assignmentId}" has no runtime-confirmed inactive owner`,
                        },
                    };
                }
                const now = input.now ?? this.now();
                const updated = {
                    ...existing,
                    state: 'parked',
                    writing: false,
                    sessionReleasedAt: now,
                    updatedAt: now,
                    obligations: [...new Set([...existing.obligations, ...input.preservedObligations])],
                };
                const copy = { ...updated };
                delete copy.leadSessionId;
                delete copy.writingCallId;
                const nextAssignment = copy;
                return {
                    state: {
                        ...base,
                        changeLeads: { ...(state.changeLeads ?? {}), [input.change]: nextAssignment },
                    },
                    changed: true,
                    result: { ok: true, assignment: nextAssignment },
                };
            });
        }
        catch (error) {
            if (error instanceof ManagerStateError) {
                return { ok: false, code: error.code, reason: error.message };
            }
            throw error;
        }
    }
    /** Persist one authenticated Change Lead delivery milestone or evidence update. */
    async updateChangeLeadDelivery(workspace, input) {
        if (this.disposed) {
            return {
                ok: false,
                code: 'CAPABILITY_UNAVAILABLE',
                reason: 'the execution service is disposed',
            };
        }
        try {
            return await this.mutateLocked(workspace, async (base) => {
                const state = base;
                const existing = state.changeLeads?.[input.change];
                if (existing === undefined) {
                    return {
                        state: base,
                        changed: false,
                        result: {
                            ok: false,
                            code: 'ASSIGNMENT_NOT_FOUND',
                            reason: `change "${input.change}" has no Change Lead assignment`,
                        },
                    };
                }
                if (existing.generation !== input.generation) {
                    return {
                        state: base,
                        changed: false,
                        result: {
                            ok: false,
                            code: 'STALE_GENERATION',
                            reason: `Change Lead generation ${String(input.generation)} is stale`,
                        },
                    };
                }
                if (existing.state !== 'active') {
                    return {
                        state: base,
                        changed: false,
                        result: {
                            ok: false,
                            code: 'INACTIVE_ASSIGNMENT',
                            reason: `Change Lead assignment "${existing.assignmentId}" is ${existing.state}, not active`,
                        },
                    };
                }
                if (foldPath(workspace) !== foldPath(existing.canonicalWorkspace)) {
                    return {
                        state: base,
                        changed: false,
                        result: {
                            ok: false,
                            code: 'FOREIGN_WORKSPACE',
                            reason: 'delegated delivery updates may only be made in the canonical Change Lead workspace',
                        },
                    };
                }
                if (input.leadSessionId === undefined ||
                    existing.leadSessionId === undefined ||
                    existing.leadSessionId !== input.leadSessionId) {
                    return {
                        state: base,
                        changed: false,
                        result: {
                            ok: false,
                            code: 'NOT_ACCOUNTABLE_LEAD',
                            reason: 'only the accountable physical Change Lead session may update delivery state',
                        },
                    };
                }
                if (input.milestone === 'merged' || input.mergedRevision !== undefined) {
                    return {
                        state: base,
                        changed: false,
                        result: {
                            ok: false,
                            code: 'ROOT_ONLY',
                            reason: 'merge confirmation and mergedRevision are recorded only by the verified root integration path',
                        },
                    };
                }
                const now = input.now ?? this.now();
                const appliedDependencies = Object.entries(state.changeDependencies ?? {}).filter(([, dependency]) => dependency.change === input.change);
                const existingPending = [
                    ...new Set([
                        ...existing.obligations,
                        ...existing.delivery.outstanding,
                        ...pendingInputReconciliationIds(state, input.change),
                    ]),
                ].filter(isInputReconciliationObligation);
                const requestedCompleted = new Set(input.completedOperations ?? []);
                const nextCompleted = new Set(requestedCompleted);
                const remainingPending = existingPending.filter((id) => !nextCompleted.has(id));
                const completionConfirmation = input.archivedRevision !== undefined || input.milestone === 'ready_for_merge';
                if (completionConfirmation) {
                    const completionBlocker = this.changeCompletionBlocker(state, [input.change]);
                    if (completionBlocker !== undefined) {
                        return {
                            state: base,
                            changed: false,
                            result: {
                                ok: false,
                                code: 'DEPENDENCY_UNSATISFIED',
                                reason: completionBlocker,
                            },
                        };
                    }
                }
                if (remainingPending.length > 0 &&
                    (input.verificationBatchId !== undefined ||
                        input.verificationRevision !== undefined ||
                        input.verificationInputDigest !== undefined ||
                        completionConfirmation)) {
                    return {
                        state: base,
                        changed: false,
                        result: {
                            ok: false,
                            code: 'RECONCILIATION_REQUIRED',
                            reason: `pending input reconciliation obligations (${remainingPending.join(', ')}) must be completed before verification or completion confirmation`,
                        },
                    };
                }
                let nextOutstanding = existing.delivery.outstanding;
                let delivery = {
                    ...existing.delivery,
                    ...(input.milestone === undefined ? {} : { milestone: input.milestone }),
                    ...(input.baseRevision === undefined ? {} : { baseRevision: input.baseRevision }),
                    ...(input.contractRevision === undefined
                        ? {}
                        : { contractRevision: input.contractRevision }),
                    ...(input.implementationRevision === undefined
                        ? {}
                        : { implementationRevision: input.implementationRevision }),
                    ...(input.archivedRevision === undefined
                        ? {}
                        : { archivedRevision: input.archivedRevision }),
                    ...(input.archivedPath === undefined ? {} : { archivedPath: input.archivedPath }),
                    ...(input.mergedRevision === undefined ? {} : { mergedRevision: input.mergedRevision }),
                    ...(input.verificationBatchId === undefined
                        ? {}
                        : { verificationBatchId: input.verificationBatchId }),
                    ...(input.verificationRevision === undefined
                        ? {}
                        : { verificationRevision: input.verificationRevision }),
                    ...(input.verificationInputDigest === undefined
                        ? {}
                        : { verificationInputDigest: input.verificationInputDigest }),
                    outstanding: nextOutstanding,
                };
                if (remainingPending.length > 0) {
                    const cleared = { ...delivery };
                    delete cleared.verificationBatchId;
                    delete cleared.verificationRevision;
                    delete cleared.verificationInputDigest;
                    delivery = cleared;
                }
                // Closing re-verification obligations requires one validated passed
                // batch whose covered obligations name every changed parent input.
                const changedInputs = [];
                for (const [, dependency] of appliedDependencies) {
                    const parent = state.changeLeads?.[dependency.predecessor];
                    if (parent === undefined)
                        continue;
                    const currentParent = parentInputRevisionFor(dependency.kind, parent.delivery);
                    const applied = dependencyAppliedRevision(dependency);
                    if (currentParent === undefined || applied === undefined || applied === currentParent) {
                        continue;
                    }
                    const [reconcileId, reverifyId] = inputReconciliationObligationIds(dependency.predecessor, currentParent);
                    if (reconcileId === undefined || reverifyId === undefined)
                        continue;
                    if (!nextCompleted.has(reverifyId) && !nextCompleted.has(reconcileId))
                        continue;
                    changedInputs.push({ dependency, currentParent, reconcileId, reverifyId });
                }
                const verificationReplacementRequested = input.verificationBatchId !== undefined ||
                    input.verificationRevision !== undefined ||
                    input.verificationInputDigest !== undefined;
                const completedReconciliationRequested = [...requestedCompleted].some((id) => isInputReconciliationObligation(id));
                const requestedVerifyFailed = [...requestedCompleted].filter((id) => id.startsWith('verify-failed:'));
                const replacementNeedsBatch = appliedDependencies.length > 0 &&
                    (verificationReplacementRequested || completedReconciliationRequested);
                let coveredByVerification;
                const verificationBatchCandidate = input.verificationBatchId ?? existing.delivery.verificationBatchId;
                if (changedInputs.length > 0 ||
                    replacementNeedsBatch ||
                    (requestedVerifyFailed.length > 0 && verificationBatchCandidate !== undefined)) {
                    const batchId = input.verificationBatchId ?? existing.delivery.verificationBatchId;
                    const batch = batchId === undefined ? undefined : state.integrationBatches?.[batchId];
                    if (batch === undefined) {
                        return {
                            state: base,
                            changed: false,
                            result: {
                                ok: false,
                                code: 'RECONCILIATION_REQUIRED',
                                reason: 'confirmation requires a recorded integration batch result covering the current inputs',
                            },
                        };
                    }
                    const candidate = batch.candidates.find((entry) => entry.change === input.change);
                    const currentHead = delivery.archivedRevision ??
                        delivery.implementationRevision ??
                        existing.delivery.archivedRevision ??
                        existing.delivery.implementationRevision ??
                        candidate?.head ??
                        '';
                    const currentBase = delivery.baseRevision ?? existing.delivery.baseRevision ?? batch.targetBaseHead;
                    const coverage = validateBatchCoverage({
                        batch,
                        change: input.change,
                        workspace: existing.canonicalWorkspace,
                        branch: existing.branch,
                        head: currentHead,
                        baseHead: currentBase,
                        verificationInputs: dependencyVerificationInputs(state, input.change),
                    });
                    if (!coverage.ok) {
                        return {
                            state: base,
                            changed: false,
                            result: {
                                ok: false,
                                code: 'RECONCILIATION_REQUIRED',
                                reason: `the saved integration batch does not cover the current inputs: ${coverage.code}: ${coverage.reason}`,
                            },
                        };
                    }
                    const covered = new Set(coverage.coveredObligations);
                    coveredByVerification = covered;
                    for (const changed of changedInputs) {
                        if (!covered.has(changed.reconcileId) || !covered.has(changed.reverifyId)) {
                            return {
                                state: base,
                                changed: false,
                                result: {
                                    ok: false,
                                    code: 'RECONCILIATION_REQUIRED',
                                    reason: `the saved integration batch does not cover ${changed.dependency.predecessor}@${changed.currentParent}`,
                                },
                            };
                        }
                    }
                    for (const id of requestedCompleted) {
                        if (isInputReconciliationObligation(id) && !covered.has(id)) {
                            return {
                                state: base,
                                changed: false,
                                result: {
                                    ok: false,
                                    code: 'RECONCILIATION_REQUIRED',
                                    reason: `the saved integration batch does not cover completed obligation ${id}`,
                                },
                            };
                        }
                    }
                    if (batch.verification === undefined) {
                        return {
                            state: base,
                            changed: false,
                            result: {
                                ok: false,
                                code: 'RECONCILIATION_REQUIRED',
                                reason: 'the saved integration batch has no verified result to record',
                            },
                        };
                    }
                    delivery = {
                        ...delivery,
                        verificationBatchId: batch.batchId,
                        verificationRevision: batch.verification.verifiedRevision,
                        verificationInputDigest: batch.verification.coveredInputDigest,
                    };
                }
                const confirmedCompleted = new Set(existing.completedOperations);
                for (const id of requestedCompleted) {
                    const pending = existing.obligations.includes(id) ||
                        existing.delivery.outstanding.includes(id) ||
                        existingPending.includes(id);
                    if (!pending || coveredByVerification?.has(id) === true)
                        confirmedCompleted.add(id);
                }
                nextOutstanding = [
                    ...new Set([
                        ...existing.delivery.outstanding,
                        ...(input.outstanding ?? []),
                        ...remainingPending,
                    ]),
                ].filter((id) => !confirmedCompleted.has(id));
                delivery = { ...delivery, outstanding: nextOutstanding };
                const nextDependencies = {
                    ...(state.changeDependencies ?? {}),
                };
                let dependenciesChanged = false;
                for (const [key, dependency] of appliedDependencies) {
                    const parent = state.changeLeads?.[dependency.predecessor];
                    if (parent === undefined)
                        continue;
                    const currentParent = parentInputRevisionFor(dependency.kind, parent.delivery);
                    const applied = dependencyAppliedRevision(dependency);
                    if (currentParent === undefined || applied === undefined || applied === currentParent) {
                        continue;
                    }
                    const [reconcileId, reverifyId] = inputReconciliationObligationIds(dependency.predecessor, currentParent);
                    if (reconcileId === undefined ||
                        reverifyId === undefined ||
                        !confirmedCompleted.has(reconcileId) ||
                        !confirmedCompleted.has(reverifyId)) {
                        continue;
                    }
                    const declaredRevision = dependency.declaredRevision ?? dependency.requiredRevision;
                    nextDependencies[key] = {
                        ...dependency,
                        ...(declaredRevision === undefined ? {} : { declaredRevision }),
                        requiredRevision: currentParent,
                        appliedRevision: currentParent,
                    };
                    dependenciesChanged = true;
                }
                if (delivery.milestone === 'ready_for_merge') {
                    const archivedHead = delivery.archivedRevision ?? existing.delivery.archivedRevision;
                    if (archivedHead === undefined) {
                        return {
                            state: base,
                            changed: false,
                            result: {
                                ok: false,
                                code: 'READY_FOR_MERGE_UNVERIFIED',
                                reason: 'ready_for_merge requires a verified archived change candidate in the canonical workspace',
                            },
                        };
                    }
                    const resolvedArchived = await resolveCommit(existing.canonicalWorkspace, archivedHead, defaultGit);
                    let reviewedHead;
                    if (resolvedArchived !== undefined) {
                        try {
                            const raw = await defaultGit(['rev-list', '--parents', '-n', '1', resolvedArchived], existing.canonicalWorkspace);
                            const parents = raw.toString('utf8').trim().split(/\s+/u).slice(1);
                            if (parents.length === 1)
                                reviewedHead = parents[0];
                        }
                        catch {
                            reviewedHead = undefined;
                        }
                    }
                    const verified = resolvedArchived === undefined || reviewedHead === undefined
                        ? undefined
                        : await verifyArchivedChangeLeadCandidate({
                            workspace: existing.canonicalWorkspace,
                            change: input.change,
                            changeLead: {
                                assignment: existing,
                                generation: existing.generation,
                                authoritative: true,
                            },
                            reviewedHead,
                            archivedHead: resolvedArchived,
                            runGit: defaultGit,
                        });
                    if (verified === undefined || !verified.ok) {
                        return {
                            state: base,
                            changed: false,
                            result: {
                                ok: false,
                                code: 'READY_FOR_MERGE_UNVERIFIED',
                                reason: `ready_for_merge requires a verified archived change candidate in the canonical workspace: ${verified === undefined ? 'the archived revision and its reviewed parent cannot be resolved' : `${verified.code}: ${verified.reason}`}`,
                            },
                        };
                    }
                    if (delivery.archivedPath !== undefined &&
                        delivery.archivedPath !== verified.archivedPath) {
                        return {
                            state: base,
                            changed: false,
                            result: {
                                ok: false,
                                code: 'READY_FOR_MERGE_UNVERIFIED',
                                reason: 'ready_for_merge archived path does not match the verified archive transition',
                            },
                        };
                    }
                    delivery = {
                        ...delivery,
                        archivedRevision: resolvedArchived,
                        archivedPath: verified.archivedPath,
                    };
                }
                const nextObligations = [
                    ...new Set([...existing.obligations, ...(input.obligations ?? []), ...remainingPending]),
                ].filter((id) => !confirmedCompleted.has(id));
                const updated = {
                    ...existing,
                    ...(input.phase === undefined ? {} : { phase: input.phase }),
                    obligations: nextObligations,
                    completedOperations: [...confirmedCompleted],
                    delivery,
                    updatedAt: now,
                };
                const parentState = {
                    ...base,
                    changeLeads: { ...(state.changeLeads ?? {}), [input.change]: updated },
                };
                const reconciled = applyParentInputReconciliation({
                    state: parentState,
                    parentChange: input.change,
                    previous: existing.delivery,
                    updated: delivery,
                    now,
                });
                return {
                    state: {
                        ...parentState,
                        ...(dependenciesChanged ? { changeDependencies: nextDependencies } : {}),
                        ...(reconciled.changed ? { changeLeads: reconciled.changeLeads } : {}),
                    },
                    changed: true,
                    result: { ok: true, assignment: updated },
                };
            });
        }
        catch (error) {
            if (error instanceof ManagerStateError) {
                return { ok: false, code: error.code, reason: error.message };
            }
            throw error;
        }
    }
    /** Resolve the current active Change Lead assignment bound to one session. */
    /** Completion-dependency refusal for a dependent synchronization, archive or confirmation. */
    async changeCompletionRefusal(workspace, change) {
        if (!this.enabled || this.disposed)
            return undefined;
        const loaded = await this.readVerified(workspace);
        if (loaded.status === 'missing')
            return undefined;
        if (loaded.status === 'unavailable') {
            return `change "${change}" completion dependencies cannot be verified: ${loaded.reason}`;
        }
        const blocker = this.changeCompletionBlocker(loaded.state, [change]);
        if (blocker !== undefined)
            return blocker;
        const assignment = loaded.state.changeLeads?.[change];
        if (assignment === undefined)
            return undefined;
        const pending = [
            ...new Set([
                ...assignment.obligations,
                ...assignment.delivery.outstanding,
                ...pendingInputReconciliationIds(loaded.state, change),
            ]),
        ].filter(isInputReconciliationObligation);
        if (pending.length > 0) {
            return `change "${change}" has pending input reconciliation obligations (${pending.join(', ')})`;
        }
        return undefined;
    }
    async resolveChangeLeadBySession(workspace, sessionId) {
        if (sessionId.trim() === '')
            return undefined;
        const loaded = await this.readVerified(workspace);
        if (loaded.status === 'unavailable')
            return undefined;
        return Object.values(loaded.state.changeLeads ?? {}).find((assignment) => assignment.state === 'active' && assignment.leadSessionId === sessionId);
    }
    /**
     * Admit a model-originated write only inside the session's current owner
     * authorization and confirmed assignment. Opaque shell/code channels stay
     * withheld until verified confinement exists.
     */
    async authorizeSessionWrite(workspace, input) {
        if (!this.enabled || this.disposed)
            return { ok: true };
        const deny = (code, reason) => ({
            ok: false,
            code,
            reason,
        });
        if (input.opaqueChannel !== undefined) {
            return deny('CAPABILITY_UNAVAILABLE', `managed execution has no verified confinement for opaque write channel "${input.opaqueChannel}"; the channel is withheld until confinement is proven`);
        }
        if (input.paths.length === 0) {
            return deny('SCOPE_NOT_AUTHORIZED', 'the write call names no canonical target path');
        }
        const targets = [];
        for (const raw of input.paths) {
            const normalized = normalizeRepoPath(raw);
            if (!isCanonicalRepoPath(normalized)) {
                return deny('SCOPE_NOT_AUTHORIZED', `the write target "${raw}" is not a canonical repository-relative path`);
            }
            targets.push(normalized);
        }
        const loaded = await this.readVerified(workspace);
        if (loaded.status === 'unavailable') {
            return deny('STATE_UNAVAILABLE', `write admission cannot verify the current execution authorization: ${loaded.reason}`);
        }
        const state = loaded.state;
        const terminal = new Set(['stopped', 'completed', 'failed']);
        const activeExecutions = Object.values(state.executions).filter((summary) => !terminal.has(summary.state) && state.stopped[summary.executionId] === undefined);
        const fold = (value) => process.platform === 'win32' ? value.toLowerCase() : value;
        const within = (target, scopes) => {
            const foldedTarget = fold(target);
            return scopes.some((scope) => {
                let normalized = normalizeRepoPath(scope);
                if (normalized === '*' || normalized === '**')
                    return true;
                if (normalized.endsWith('/**'))
                    normalized = normalized.slice(0, -3);
                else if (normalized.endsWith('/*'))
                    normalized = normalized.slice(0, -2);
                const base = fold(normalized);
                if (base === '')
                    return true;
                return foldedTarget === base || foldedTarget.startsWith(`${base}/`);
            });
        };
        const allowedFor = (auth, scopes) => targets.find((target) => !scopes.some((scope) => within(target, [scope]))) ??
            targets.find((target) => !within(target, Object.values(auth.allowedPaths).flat()));
        const rootAllowed = [];
        let rootAuth;
        for (const summary of activeExecutions) {
            const auth = state.authorizations[summary.authorizationId];
            if (auth?.rootSessionId !== input.sessionId)
                continue;
            rootAuth = auth;
            rootAllowed.push(...Object.values(auth.allowedPaths).flat());
        }
        if (rootAuth !== undefined) {
            const deniedTarget = targets.find((target) => !within(target, rootAllowed));
            if (deniedTarget !== undefined) {
                return deny('SCOPE_NOT_AUTHORIZED', `write target "${deniedTarget}" is outside the current authorized write scope for session "${input.sessionId}"`);
            }
            return { ok: true };
        }
        for (const summary of activeExecutions) {
            const auth = state.authorizations[summary.authorizationId];
            for (const candidate of Object.values(state.assignments)) {
                if (candidate.executionId !== summary.executionId ||
                    candidate.childId !== input.sessionId ||
                    candidate.attemptState !== 'confirmed' ||
                    candidate.endedAt !== undefined ||
                    (candidate.generation !== summary.generation && candidate.generation !== auth?.generation)) {
                    continue;
                }
                const lane = summary.lanes.find((entry) => entry.id === candidate.laneId) ??
                    state.lanes[`${summary.executionId}\u0000${candidate.laneId}`];
                if (lane?.mode === 'read')
                    continue;
                const attemptRecord = candidate;
                const metadata = attemptRecord.metadata;
                const extraScope = [
                    attemptRecord.scope,
                    isRecord(metadata) ? metadata.scope : undefined,
                ].find((value) => Array.isArray(value) && value.every((entry) => typeof entry === 'string'));
                const scopes = extraScope ?? lane?.paths;
                if (auth === undefined || scopes === undefined || scopes.length === 0) {
                    return deny('SCOPE_NOT_AUTHORIZED', `the confirmed assignment for session "${input.sessionId}" has no current write scope`);
                }
                const deniedTarget = allowedFor(auth, scopes);
                if (deniedTarget !== undefined) {
                    return deny('SCOPE_NOT_AUTHORIZED', `write target "${deniedTarget}" is outside the current authorized write scope for confirmed assignment "${candidate.assignmentId}"`);
                }
                return { ok: true };
            }
        }
        const changeLead = Object.values(state.changeLeads ?? {}).find((assignment) => assignment.state === 'active' && assignment.leadSessionId === input.sessionId);
        if (changeLead !== undefined) {
            const summary = Object.values(state.executions).find((entry) => entry.executionId === changeLead.rootExecutionId);
            const auth = summary === undefined ? undefined : state.authorizations[summary.authorizationId];
            const scopes = auth === undefined
                ? undefined
                : (auth.allowedPaths[changeLead.change] ??
                    auth.units
                        .filter((unit) => unit === changeLead.change)
                        .flatMap((unit) => auth.allowedPaths[unit] ?? []));
            if (auth === undefined || scopes === undefined || scopes.length === 0) {
                return deny('SCOPE_NOT_AUTHORIZED', `the Change Lead write for "${changeLead.change}" has no current authorized write scope`);
            }
            const deniedTarget = allowedFor(auth, scopes);
            if (deniedTarget !== undefined) {
                return deny('SCOPE_NOT_AUTHORIZED', `write target "${deniedTarget}" is outside the current authorized write scope for change "${changeLead.change}"`);
            }
            return { ok: true };
        }
        return deny('SCOPE_NOT_AUTHORIZED', activeExecutions.length > 0
            ? `session "${input.sessionId}" has no current write authorization or confirmed assignment in the active execution`
            : 'no accepted execution scope covers this write; registration must resolve first');
    }
    /**
     * Admit one direct Change Lead write through the shared repository writing
     * reservation. The slot is held durably on the logical assignment until the
     * matching call releases it.
     */
    async admitChangeLeadWrite(workspace, input) {
        if (this.disposed) {
            return {
                ok: false,
                code: 'CAPABILITY_UNAVAILABLE',
                reason: 'the execution service is disposed',
            };
        }
        try {
            return await this.mutateLocked(workspace, async (base) => {
                const state = base;
                const existing = state.changeLeads?.[input.change];
                if (existing === undefined) {
                    return {
                        state: base,
                        changed: false,
                        result: {
                            ok: false,
                            code: 'ASSIGNMENT_NOT_FOUND',
                            reason: `change "${input.change}" has no Change Lead assignment`,
                        },
                    };
                }
                if (foldPath(workspace) !== foldPath(existing.canonicalWorkspace)) {
                    return {
                        state: base,
                        changed: false,
                        result: {
                            ok: false,
                            code: 'FOREIGN_WORKSPACE',
                            reason: 'a Change Lead may write only inside its canonical change workspace',
                        },
                    };
                }
                if (existing.leadSessionId !== input.leadSessionId) {
                    return {
                        state: base,
                        changed: false,
                        result: {
                            ok: false,
                            code: 'NOT_ACCOUNTABLE_LEAD',
                            reason: 'only the accountable Change Lead session may write for this change',
                        },
                    };
                }
                const admission = admitChangeLeadSubordinate(state, {
                    change: input.change,
                    generation: existing.generation,
                });
                if (!admission.allowed) {
                    return {
                        state: base,
                        changed: false,
                        result: {
                            ok: false,
                            code: admission.code === 'STALE_GENERATION' ? 'STALE_GENERATION' : 'INACTIVE_ASSIGNMENT',
                            reason: admission.reason,
                        },
                    };
                }
                if (existing.writing) {
                    if (existing.writingCallId === undefined || existing.writingCallId === input.callId) {
                        return {
                            state: base,
                            changed: false,
                            result: { ok: true, assignment: existing },
                        };
                    }
                    return {
                        state: base,
                        changed: false,
                        result: {
                            ok: false,
                            code: 'WRITE_IN_PROGRESS',
                            reason: `Change Lead direct-write reservation is already held by call "${existing.writingCallId}"`,
                        },
                    };
                }
                const capacity = computeSchedulingCapacity(state, {
                    repositoryWritingLimit: this.options.config.maxWriteLanes,
                });
                const repository = capacity.repositories[existing.repositoryId];
                if (repository !== undefined && repository.available <= 0) {
                    return {
                        state: base,
                        changed: false,
                        result: {
                            ok: false,
                            code: 'CAPACITY_WAIT',
                            reason: `the repository writing limit ${String(repository.limit)} is saturated; Change Lead direct write "${input.callId}" waits for a released slot`,
                        },
                    };
                }
                const now = input.now ?? this.now();
                const updated = {
                    ...existing,
                    writing: true,
                    writingCallId: input.callId,
                    updatedAt: now,
                };
                return {
                    state: {
                        ...base,
                        changeLeads: { ...(state.changeLeads ?? {}), [input.change]: updated },
                    },
                    changed: true,
                    result: { ok: true, assignment: updated },
                };
            });
        }
        catch (error) {
            if (error instanceof ManagerStateError) {
                return { ok: false, code: error.code, reason: error.message };
            }
            throw error;
        }
    }
    /** Release the direct-write reservation held by one completed Change Lead call. */
    async releaseChangeLeadWrite(workspace, input) {
        if (this.disposed)
            return { ok: true, released: false };
        try {
            return await this.mutateLocked(workspace, async (base) => {
                const state = base;
                const entry = Object.entries(state.changeLeads ?? {}).find(([change, assignment]) => input.change !== undefined
                    ? change === input.change
                    : input.leadSessionId !== undefined
                        ? assignment.leadSessionId === input.leadSessionId
                        : false);
                if (entry === undefined) {
                    return {
                        state: base,
                        changed: false,
                        result: { ok: true, released: false },
                    };
                }
                const [change, existing] = entry;
                if (input.leadSessionId === undefined ||
                    existing.leadSessionId === undefined ||
                    existing.leadSessionId !== input.leadSessionId ||
                    existing.writingCallId !== input.callId ||
                    !existing.writing) {
                    return {
                        state: base,
                        changed: false,
                        result: { ok: true, released: false },
                    };
                }
                const copy = {
                    ...existing,
                    writing: false,
                    updatedAt: input.now ?? this.now(),
                };
                delete copy.writingCallId;
                return {
                    state: {
                        ...base,
                        changeLeads: {
                            ...(state.changeLeads ?? {}),
                            [change]: copy,
                        },
                    },
                    changed: true,
                    result: { ok: true, released: true },
                };
            });
        }
        catch {
            return { ok: true, released: false };
        }
    }
    /** Freeze and persist compatible prepared change revisions into integration batches. */
    async enqueueIntegrationBatches(workspace, input) {
        if (this.disposed) {
            return {
                ok: false,
                code: 'CAPABILITY_UNAVAILABLE',
                reason: 'the execution service is disposed',
            };
        }
        await this.reconcileChangeLeadInputs(workspace);
        const loaded = await this.readVerified(workspace);
        if (loaded.status === 'unavailable') {
            return { ok: false, code: 'STATE_UNAVAILABLE', reason: loaded.reason };
        }
        const state = loaded.state;
        const targetBaseHead = await resolveCommit(workspace, input.targetBaseRef, defaultGit);
        if (targetBaseHead === undefined) {
            return {
                ok: false,
                code: 'INVALID_BASE',
                reason: `the target base "${input.targetBaseRef}" cannot be resolved`,
            };
        }
        const requested = input.changes === undefined ? undefined : new Set(input.changes);
        if (input.ownerSessionId === undefined || input.ownerSessionId.trim() === '') {
            return {
                ok: false,
                code: 'OWNERSHIP_DENIED',
                reason: 'the authenticated root session is required for integration queue operations',
            };
        }
        {
            const ownedChanges = requested === undefined
                ? Object.values(state.changeLeads ?? {})
                    .filter((assignment) => assignment.rootSessionId === input.ownerSessionId)
                    .map((assignment) => assignment.change)
                : [...requested].filter((change) => state.changeLeads?.[change] !== undefined);
            const denial = rootIntegrationOwnershipDenial(state, input.ownerSessionId, ownedChanges);
            if (denial !== undefined) {
                return {
                    ok: false,
                    code: 'OWNERSHIP_DENIED',
                    reason: denial,
                    ...(ownedChanges[0] === undefined ? {} : { failedChange: ownedChanges[0] }),
                };
            }
        }
        const assignments = Object.values(state.changeLeads ?? {}).filter((assignment) => (requested === undefined || requested.has(assignment.change)) &&
            assignment.rootSessionId === input.ownerSessionId &&
            assignment.delivery.milestone === 'prepared_for_verification');
        if (requested !== undefined) {
            for (const change of requested) {
                const assignment = state.changeLeads?.[change];
                if (assignment === undefined) {
                    return {
                        ok: false,
                        code: 'ASSIGNMENT_NOT_FOUND',
                        reason: `change "${change}" has no Change Lead assignment`,
                    };
                }
                if (assignment.delivery.milestone !== 'prepared_for_verification') {
                    return {
                        ok: false,
                        code: 'NOT_PREPARED',
                        reason: `change "${change}" is ${assignment.delivery.milestone}, not prepared_for_verification`,
                        failedChange: change,
                    };
                }
            }
        }
        if (assignments.length === 0) {
            return {
                ok: false,
                code: 'NO_PREPARED_CHANGES',
                reason: 'no authorized change is prepared for shared verification',
            };
        }
        const prepared = [];
        for (const assignment of assignments) {
            const head = await resolveCommit(assignment.canonicalWorkspace, assignment.branch, defaultGit);
            if (head === undefined) {
                return {
                    ok: false,
                    code: 'STALE_HEAD',
                    reason: `change "${assignment.change}" branch "${assignment.branch}" cannot be resolved`,
                    failedChange: assignment.change,
                };
            }
            if (assignment.delivery.implementationRevision !== undefined &&
                assignment.delivery.implementationRevision !== head) {
                return {
                    ok: false,
                    code: 'STALE_HEAD',
                    reason: `change "${assignment.change}" branch moved from its prepared revision`,
                    failedChange: assignment.change,
                };
            }
            prepared.push({
                change: assignment.change,
                workspace: assignment.canonicalWorkspace,
                branch: assignment.branch,
                head,
                milestone: assignment.delivery.milestone,
                baseHead: assignment.delivery.baseRevision ?? targetBaseHead,
                ...(assignment.obligations.length === 0 ? {} : { obligations: assignment.obligations }),
                verificationInputs: dependencyVerificationInputs(state, assignment.change),
            });
        }
        const groups = groupCompatiblePreparedRevisions({
            prepared,
            targetBaseRef: input.targetBaseRef,
            targetBaseHead,
        });
        if (groups.length === 0) {
            return {
                ok: false,
                code: 'NO_COMPATIBLE_BATCH',
                reason: 'prepared revisions are not on the current target base or have no compatible group',
            };
        }
        const now = input.now ?? this.now();
        const frozenBatches = [];
        for (const group of groups) {
            const frozen = await freezeIntegrationBatch({
                workspace,
                targetBaseRef: input.targetBaseRef,
                targetBaseHead,
                candidates: group.candidates,
                now,
            });
            if (!frozen.ok) {
                return {
                    ok: false,
                    code: frozen.code,
                    reason: frozen.reason,
                    ...(frozen.failedChange === undefined ? {} : { failedChange: frozen.failedChange }),
                };
            }
            frozenBatches.push(frozen.batch);
        }
        try {
            const persisted = await this.mutateLocked(workspace, async (base) => {
                const stateBase = base;
                const existing = stateBase.integrationBatches ?? {};
                const added = [];
                let changed = false;
                const next = { ...existing };
                for (const batch of frozenBatches) {
                    if (existing[batch.batchId] !== undefined) {
                        added.push(existing[batch.batchId]);
                        continue;
                    }
                    next[batch.batchId] = batch;
                    added.push(batch);
                    changed = true;
                }
                return {
                    state: changed ? { ...base, integrationBatches: next } : base,
                    changed,
                    result: added,
                };
            });
            return { ok: true, batches: persisted };
        }
        catch (error) {
            if (error instanceof ManagerStateError) {
                return { ok: false, code: error.code, reason: error.message };
            }
            throw error;
        }
    }
    /** Bounded read of persisted integration batches. */
    async listIntegrationBatches(workspace) {
        const loaded = await this.readVerified(workspace);
        if (loaded.status === 'unavailable')
            return [];
        return Object.values(loaded.state.integrationBatches ?? {}).sort((left, right) => left.createdAt - right.createdAt || left.batchId.localeCompare(right.batchId));
    }
    /** Queue status read for Host tools and status surfaces. */
    async integrationQueueStatus(workspace, input = {}) {
        const loaded = await this.readVerified(workspace);
        if (loaded.status === 'unavailable') {
            return { ok: false, code: 'STATE_UNAVAILABLE', reason: loaded.reason };
        }
        if (input.ownerSessionId === undefined || input.ownerSessionId.trim() === '') {
            return {
                ok: false,
                code: 'OWNERSHIP_DENIED',
                reason: 'the authenticated root session is required for integration queue status',
            };
        }
        const ownerSessionId = input.ownerSessionId;
        const allBatches = Object.values(loaded.state.integrationBatches ?? {});
        const owned = (batch) => rootIntegrationOwnershipDenial(loaded.state, ownerSessionId, batch.candidates.map((candidate) => candidate.change)) === undefined;
        const batches = allBatches
            .filter(owned)
            .sort((left, right) => left.createdAt - right.createdAt || left.batchId.localeCompare(right.batchId));
        if (input.batchId === undefined)
            return { ok: true, batches };
        const batch = batches.find((entry) => entry.batchId === input.batchId);
        if (batch === undefined) {
            const existing = allBatches.find((entry) => entry.batchId === input.batchId);
            if (existing !== undefined && input.ownerSessionId !== undefined) {
                const denial = rootIntegrationOwnershipDenial(loaded.state, input.ownerSessionId, existing.candidates.map((candidate) => candidate.change));
                if (denial !== undefined) {
                    return { ok: false, code: 'OWNERSHIP_DENIED', reason: denial };
                }
            }
            return {
                ok: false,
                code: 'BATCH_NOT_FOUND',
                reason: `integration batch "${input.batchId}" is not recorded`,
            };
        }
        return { ok: true, batches: [batch], batch };
    }
    /** Run one gate request for a persisted frozen batch and persist its outcome. */
    async verifyQueuedIntegrationBatch(workspace, input) {
        if (this.disposed) {
            return { ok: false, code: 'STATE_UNAVAILABLE', reason: 'the execution service is disposed' };
        }
        if (input.ownerSessionId === undefined || input.ownerSessionId.trim() === '') {
            return {
                ok: false,
                code: 'OWNERSHIP_DENIED',
                reason: 'the authenticated root session is required to verify an integration batch',
            };
        }
        await this.reconcileChangeLeadInputs(workspace);
        const now = input.now ?? this.now();
        const verificationKey = `${foldPath(workspace)}\u0000${input.batchId}`;
        let step;
        try {
            step = await this.mutateLocked(workspace, async (base) => {
                const state = base;
                const batch = state.integrationBatches?.[input.batchId];
                if (batch === undefined) {
                    return {
                        state: base,
                        changed: false,
                        result: {
                            final: {
                                ok: false,
                                code: 'BATCH_NOT_FOUND',
                                reason: `integration batch "${input.batchId}" is not recorded`,
                            },
                        },
                    };
                }
                const ownershipDenial = rootIntegrationOwnershipDenial(state, input.ownerSessionId ?? '', batch.candidates.map((candidate) => candidate.change));
                if (ownershipDenial !== undefined) {
                    return {
                        state: base,
                        changed: false,
                        result: {
                            final: {
                                ok: false,
                                code: 'OWNERSHIP_DENIED',
                                reason: ownershipDenial,
                            },
                        },
                    };
                }
                if (batch.status === 'passed' && batch.verification !== undefined) {
                    return {
                        state: base,
                        changed: false,
                        result: { final: { ok: true, batch, ranGate: false } },
                    };
                }
                if (batch.status === 'failed') {
                    return {
                        state: base,
                        changed: false,
                        result: {
                            final: {
                                ok: false,
                                code: 'VERIFICATION_FAILED',
                                reason: batch.failure?.reason ?? 'the frozen batch verification failed',
                                batch,
                                ranGate: false,
                                ...(batch.failure?.failedChanges === undefined
                                    ? {}
                                    : { failedChanges: batch.failure.failedChanges }),
                            },
                        },
                    };
                }
                if (batch.status === 'verifying') {
                    const inFlight = this.integrationVerifications.has(verificationKey);
                    if (!inFlight && batch.gateRunId === undefined) {
                        // Recovery: the reservation persisted but no gate launch was ever
                        // recorded, so a replacement reservation may run the gate.
                        const recovered = {
                            ...batch,
                            status: 'verifying',
                            updatedAt: now,
                        };
                        return {
                            state: {
                                ...base,
                                integrationBatches: {
                                    ...(base.integrationBatches ?? {}),
                                    [batch.batchId]: recovered,
                                },
                            },
                            changed: true,
                            result: { reserved: recovered },
                        };
                    }
                    return {
                        state: base,
                        changed: false,
                        result: {
                            final: {
                                ok: false,
                                code: 'VERIFICATION_IN_PROGRESS',
                                reason: inFlight
                                    ? 'the frozen batch already has a verification request in flight'
                                    : 'a prior verification launch outcome is uncertain; reconfirm its result before retrying',
                                batch,
                                ranGate: false,
                            },
                        },
                    };
                }
                const exclusion = evaluateLiveReviewExclusion({
                    live: input.live ?? [],
                    operation: 'build',
                });
                if (!exclusion.ok) {
                    return {
                        state: base,
                        changed: false,
                        result: {
                            final: {
                                ok: false,
                                code: exclusion.code,
                                reason: exclusion.reason,
                                batch,
                                ranGate: false,
                            },
                        },
                    };
                }
                // Atomic reservation under the registry lock: only one request can
                // transition frozen to verifying and start the gate.
                const reserved = {
                    ...batch,
                    status: 'verifying',
                    updatedAt: now,
                    gateRunId: undefined,
                    gateStartedAt: undefined,
                };
                const copy = { ...reserved };
                delete copy.gateRunId;
                delete copy.gateStartedAt;
                return {
                    state: {
                        ...base,
                        integrationBatches: {
                            ...(base.integrationBatches ?? {}),
                            [reserved.batchId]: copy,
                        },
                    },
                    changed: true,
                    result: { reserved: reserved },
                };
            });
        }
        catch (error) {
            if (error instanceof ManagerStateError) {
                return { ok: false, code: 'STATE_UNAVAILABLE', reason: error.message };
            }
            throw error;
        }
        if ('final' in step)
            return step.final;
        this.integrationVerifications.add(verificationKey);
        let batch = step.reserved;
        try {
            const launchId = randomUUID();
            const launchTime = this.now();
            try {
                await this.mutateLocked(workspace, async (base) => {
                    const state = base;
                    const existing = state.integrationBatches?.[batch.batchId];
                    if (existing === undefined || existing.status !== 'verifying') {
                        return { state: base, changed: false, result: undefined };
                    }
                    return {
                        state: {
                            ...base,
                            integrationBatches: {
                                ...(state.integrationBatches ?? {}),
                                [batch.batchId]: {
                                    ...existing,
                                    gateRunId: launchId,
                                    gateStartedAt: launchTime,
                                    updatedAt: launchTime,
                                },
                            },
                        },
                        changed: true,
                        result: undefined,
                    };
                });
            }
            catch {
                // The launch marker stays best-effort; an unrecorded launch stays reserved.
            }
            batch = { ...batch, gateRunId: launchId, gateStartedAt: launchTime };
            const result = await runIntegrationBatchGate({
                batch,
                ...(input.live === undefined ? {} : { live: input.live }),
                runGate: input.runGate ?? ((request) => runFrozenIntegrationGate(workspace, request)),
                now,
                reserved: true,
            });
            try {
                await this.mutateLocked(workspace, async (base) => {
                    const state = base;
                    const existing = state.integrationBatches?.[batch.batchId];
                    if (existing === undefined || existing.status !== 'verifying') {
                        return { state: base, changed: false, result: undefined };
                    }
                    if (!result.ranGate && result.batch === batch) {
                        return {
                            state: {
                                ...base,
                                integrationBatches: {
                                    ...(state.integrationBatches ?? {}),
                                    [batch.batchId]: { ...batch, status: 'frozen', updatedAt: batch.updatedAt },
                                },
                            },
                            changed: true,
                            result: undefined,
                        };
                    }
                    const leads = { ...(state.changeLeads ?? {}) };
                    const leadReturns = { ...(state.leadObligations ?? {}) };
                    let leadsChanged = false;
                    let leadReturnsChanged = false;
                    if (!result.ok && result.ranGate) {
                        for (const recipient of batchFailureRecipients(result.batch)) {
                            const current = leads[recipient.change];
                            if (current === undefined ||
                                current.state === 'delivered' ||
                                current.state === 'replaced') {
                                continue;
                            }
                            const obligation = `verify-failed:${result.batch.batchId}:${recipient.change}:${result.batch.frozenRevision}:${result.batch.targetBaseHead}`;
                            leads[recipient.change] = withLeadObligation(current, obligation, now);
                            const leadKey = `integration:${obligation}`;
                            if (leadReturns[leadKey] === undefined) {
                                leadReturns[leadKey] = leadReturnObligationFor(state, current, workspace, 'verification_failure', leadKey, recipient.change, `${result.reason} (batch ${result.batch.batchId}, revision ${result.batch.frozenRevision}, base ${result.batch.targetBaseHead})`, now);
                                leadReturnsChanged = true;
                            }
                            leadsChanged = true;
                        }
                    }
                    return {
                        state: {
                            ...base,
                            integrationBatches: {
                                ...(state.integrationBatches ?? {}),
                                [result.batch.batchId]: result.batch,
                            },
                            ...(leadsChanged ? { changeLeads: leads } : {}),
                            ...(leadReturnsChanged ? { leadObligations: leadReturns } : {}),
                        },
                        changed: true,
                        result: undefined,
                    };
                });
            }
            catch (error) {
                if (error instanceof ManagerStateError) {
                    return { ok: false, code: 'STATE_UNAVAILABLE', reason: error.message };
                }
                throw error;
            }
            return result;
        }
        finally {
            this.integrationVerifications.delete(verificationKey);
        }
    }
    /**
     * Root integration of one queued archived Change Lead candidate. The
     * existing Workflows merge gate is called by the injected authorize callback
     * immediately before the serialized target update; success marks the logical
     * assignment delivered and merged.
     */
    async integrateQueuedChange(workspace, input) {
        const fail = (code, reason, extra = {}) => ({
            ok: false,
            code,
            reason,
            returnedToLead: true,
            ...extra,
        });
        if (this.disposed) {
            return fail('CAPABILITY_UNAVAILABLE', 'the execution service is disposed');
        }
        await this.reconcileChangeLeadInputs(workspace);
        const loaded = await this.readVerified(workspace);
        if (loaded.status === 'unavailable') {
            return fail('STATE_UNAVAILABLE', loaded.reason);
        }
        const state = loaded.state;
        const assignment = state.changeLeads?.[input.change];
        if (assignment === undefined) {
            return fail('ASSIGNMENT_NOT_FOUND', `change "${input.change}" has no Change Lead assignment`, {
                failedChange: input.change,
            });
        }
        if (input.ownerSessionId === undefined || input.ownerSessionId.trim() === '') {
            return fail('OWNERSHIP_DENIED', 'the authenticated root session is required for integration merge operations', { failedChange: input.change });
        }
        {
            const denial = rootIntegrationOwnershipDenial(state, input.ownerSessionId, [input.change]);
            if (denial !== undefined) {
                return fail('OWNERSHIP_DENIED', denial, { failedChange: input.change });
            }
        }
        if (executionCompletionBoundary(state, assignment) !== 'integrate') {
            return fail('BOUNDARY_DENIED', `change "${input.change}" is owned by an execution authorized only for "${executionCompletionBoundary(state, assignment)}"; integration merge requires the integrate boundary`, { failedChange: input.change });
        }
        if (assignment.state === 'suspended' || assignment.state === 'stopped') {
            return fail('INACTIVE_ASSIGNMENT', `Change Lead assignment is ${assignment.state}`, {
                failedChange: input.change,
            });
        }
        if (assignment.delivery.milestone !== 'ready_for_merge') {
            return fail('NOT_READY_FOR_MERGE', `change "${input.change}" is ${assignment.delivery.milestone}, not an archived ready_for_merge candidate`, { failedChange: input.change });
        }
        const batches = Object.values(state.integrationBatches ?? {})
            .filter((batch) => batch.status === 'passed')
            .sort((left, right) => right.createdAt - left.createdAt);
        const batch = input.batchId === undefined
            ? batches.find((entry) => entry.candidates.some((candidate) => candidate.change === input.change))
            : state.integrationBatches?.[input.batchId];
        if (batch === undefined) {
            return fail('BATCH_NOT_FOUND', input.batchId === undefined
                ? `no passed verification batch covers change "${input.change}"`
                : `integration batch "${input.batchId}" is not recorded`, { failedChange: input.change });
        }
        const targetWorkspace = input.targetWorkspace ?? workspace;
        const persistFailure = async (code, reason, batchId) => {
            const now = input.now ?? this.now();
            const currentBranchHead = await resolveCommit(assignment.canonicalWorkspace, assignment.branch, defaultGit);
            const currentBaseHead = await resolveCommit(targetWorkspace, input.base, defaultGit);
            const confirmedConflict = code === 'MERGE_CONFLICT';
            const kind = confirmedConflict ? 'merge_conflict' : 'authorization_blocked';
            const prefix = confirmedConflict ? 'resolve-conflict' : 'integration-blocked';
            const obligationId = `${prefix}:${batchId ?? 'unbatched'}:${code}:${currentBranchHead ?? 'unknown'}:${currentBaseHead ?? 'unknown'}`;
            const returnReason = `${code}: ${reason} (candidate ${currentBranchHead ?? 'unknown'}, base ${currentBaseHead ?? 'unknown'}, batch ${batchId ?? 'unknown'})`;
            try {
                await this.mutateLocked(workspace, async (base) => {
                    const baseState = base;
                    const current = baseState.changeLeads?.[input.change];
                    if (current === undefined ||
                        current.state === 'delivered' ||
                        current.state === 'replaced') {
                        return { state: base, changed: false, result: undefined };
                    }
                    const leadReturns = { ...(baseState.leadObligations ?? {}) };
                    const leadKey = `integration:${obligationId}`;
                    if (leadReturns[leadKey] === undefined) {
                        leadReturns[leadKey] = leadReturnObligationFor(baseState, current, workspace, kind, leadKey, input.change, returnReason, now);
                    }
                    return {
                        state: {
                            ...base,
                            changeLeads: {
                                ...(baseState.changeLeads ?? {}),
                                [input.change]: withLeadObligation(current, obligationId, now),
                            },
                            leadObligations: leadReturns,
                        },
                        changed: true,
                        result: undefined,
                    };
                });
            }
            catch {
                // The returned failure still reaches the lead; the obligation record
                // is best-effort only when the state itself is unavailable.
            }
        };
        const allDependencies = Object.values(state.changeDependencies ?? {});
        const dependencyChanges = [
            ...new Set([
                input.change,
                ...allDependencies.flatMap((dependency) => [dependency.change, dependency.predecessor]),
            ]),
        ].map((change) => ({
            change,
            dependencies: allDependencies.filter((dependency) => dependency.change === change),
        }));
        const candidate = batch.candidates.find((entry) => entry.change === input.change);
        const candidateBranchHead = await resolveCommit(assignment.canonicalWorkspace, assignment.branch, defaultGit);
        let dependenciesSatisfied = true;
        let dependencyReason;
        if (allDependencies.length > 0) {
            const facts = dependencyFactsForLeads(state);
            const commitParents = {};
            const addParent = (child, parent) => {
                commitParents[child] = [...new Set([...(commitParents[child] ?? []), parent])];
            };
            for (const dependency of allDependencies) {
                const parent = state.changeLeads?.[dependency.predecessor];
                if (parent === undefined)
                    continue;
                const actual = parentInputRevisionFor(dependency.kind, parent.delivery);
                const pinned = dependencyAppliedRevision(dependency) ?? actual;
                if (pinned === undefined)
                    continue;
                if (actual !== undefined && actual !== pinned) {
                    if ((await isAncestor(workspace, pinned, actual, defaultGit)) === true) {
                        addParent(actual, pinned);
                    }
                }
                if (dependency.change === input.change && candidateBranchHead !== undefined) {
                    if (candidateBranchHead !== pinned) {
                        if ((await isAncestor(workspace, pinned, candidateBranchHead, defaultGit)) === true) {
                            addParent(candidateBranchHead, pinned);
                        }
                    }
                }
            }
            const checkouts = {};
            if (candidateBranchHead !== undefined)
                checkouts[input.change] = candidateBranchHead;
            const report = evaluateChangeDependencies({
                changes: dependencyChanges,
                world: {
                    facts,
                    ...(Object.keys(commitParents).length === 0 ? {} : { commitParents }),
                    checkouts,
                },
            });
            const readiness = report.changes.find((entry) => entry.change === input.change);
            dependenciesSatisfied = readiness?.completionReady ?? false;
            dependencyReason = readiness?.blockers[0]?.message;
        }
        const verificationInputs = dependencyVerificationInputs(state, input.change);
        if (!dependenciesSatisfied) {
            const failure = fail('DEPENDENCY_UNSATISFIED', dependencyReason ??
                `change "${input.change}" has an unmet change dependency under current facts; the candidate is held without updating the target`, { failedChange: input.change, batchId: batch.batchId });
            await persistFailure(failure.code, failure.reason, batch.batchId);
            return failure;
        }
        let verifiedBaseTransition;
        if (typeof input.verifiedBaseTransition === 'object' &&
            (input.verifiedBaseTransition.from !== batch.targetBaseHead ||
                (await resolveCommit(targetWorkspace, input.base, defaultGit)) !==
                    input.verifiedBaseTransition.to)) {
            const failure = fail('BASE_MOVED', 'the verified base transition does not bind the current target base revision; renewed coverage is required', { failedChange: input.change, batchId: batch.batchId });
            await persistFailure(failure.code, failure.reason, batch.batchId);
            return failure;
        }
        if (batch.status === 'passed') {
            const currentBase = await resolveCommit(targetWorkspace, input.base, defaultGit);
            if (currentBase === undefined) {
                const failure = fail('BASE_MOVED', `the target base "${input.base}" cannot be resolved`, {
                    failedChange: input.change,
                    batchId: batch.batchId,
                });
                await persistFailure(failure.code, failure.reason, batch.batchId);
                return failure;
            }
            if (currentBase !== batch.targetBaseHead) {
                const cleanBase = await isAncestor(targetWorkspace, batch.targetBaseHead, currentBase, defaultGit);
                if (cleanBase !== true) {
                    const failure = fail('BASE_MOVED', 'the target base moved without a clean descendant transition from the tested base; renewed coverage is required', { failedChange: input.change, batchId: batch.batchId });
                    await persistFailure(failure.code, failure.reason, batch.batchId);
                    return failure;
                }
                const baseTransition = await verifyBaseTransitionForBatch({
                    targetWorkspace,
                    batch,
                    currentBase,
                    inputChange: input.change,
                });
                if (!baseTransition.ok) {
                    const failure = fail('INPUTS_CHANGED', `the target base moved through an unverified transition: ${baseTransition.reason}; renewed coverage is required`, { failedChange: input.change, batchId: batch.batchId });
                    await persistFailure(failure.code, failure.reason, batch.batchId);
                    return failure;
                }
                verifiedBaseTransition = { from: batch.targetBaseHead, to: currentBase };
            }
        }
        let administrativeTransition;
        if (batch.status === 'passed' &&
            candidate !== undefined &&
            candidateBranchHead !== undefined &&
            candidateBranchHead !== candidate.head) {
            const transition = await verifyAdministrativeTransition({
                workspace: assignment.canonicalWorkspace,
                change: input.change,
                reviewedHead: candidate.head,
                head: candidateBranchHead,
                runGit: defaultGit,
            });
            if (transition !== undefined) {
                administrativeTransition = {
                    ...transition,
                    reviewedHead: candidate.head,
                    head: candidateBranchHead,
                };
            }
        }
        const result = await integrateRootCandidate({
            workspace: assignment.canonicalWorkspace,
            targetWorkspace,
            change: input.change,
            branch: assignment.branch,
            base: input.base,
            batch,
            ...(verifiedBaseTransition === undefined ? {} : { verifiedBaseTransition }),
            ...(verificationInputs === undefined ? {} : { verificationInputs }),
            ...(administrativeTransition === undefined ? {} : { administrativeTransition }),
            dependenciesSatisfied,
            authorize: input.authorize,
            runGit: defaultGit,
            ...(input.signal === undefined ? {} : { signal: input.signal }),
        });
        if (!result.ok) {
            if (result.returnedToLead)
                await persistFailure(result.code, result.reason, batch.batchId);
            return result;
        }
        const now = input.now ?? this.now();
        try {
            await this.mutateLocked(workspace, async (base) => {
                const baseState = base;
                const current = baseState.changeLeads?.[input.change];
                if (current === undefined) {
                    return { state: base, changed: false, result: undefined };
                }
                const updated = {
                    ...current,
                    state: 'delivered',
                    phase: 'delivered',
                    writing: false,
                    updatedAt: now,
                    obligations: current.obligations.filter((id) => !((id.startsWith('resolve-conflict:') ||
                        id.startsWith('integration-blocked:') ||
                        id.startsWith('integration-failed:') ||
                        id.startsWith('verify-failed:')) &&
                        id.includes(`:${batch.batchId}:`))),
                    delivery: {
                        ...current.delivery,
                        milestone: 'merged',
                        mergedRevision: result.mergedHead,
                        outstanding: current.delivery.outstanding.filter((id) => !((id.startsWith('resolve-conflict:') ||
                            id.startsWith('integration-blocked:') ||
                            id.startsWith('integration-failed:') ||
                            id.startsWith('verify-failed:')) &&
                            id.includes(`:${batch.batchId}:`))),
                    },
                };
                const leadObligations = { ...(baseState.leadObligations ?? {}) };
                for (const [key, obligation] of Object.entries(leadObligations)) {
                    if (obligation.assignmentId === current.assignmentId &&
                        isIntegrationReturnKind(obligation) &&
                        obligation.obligationId.includes(`:${batch.batchId}:`)) {
                        delete leadObligations[key];
                    }
                }
                const copy = { ...updated };
                delete copy.writingCallId;
                return {
                    state: {
                        ...base,
                        changeLeads: {
                            ...(baseState.changeLeads ?? {}),
                            [input.change]: copy,
                        },
                        ...(Object.keys(baseState.leadObligations ?? {}).length ===
                            Object.keys(leadObligations).length
                            ? {}
                            : { leadObligations }),
                    },
                    changed: true,
                    result: undefined,
                };
            });
        }
        catch (error) {
            return fail('STATE_UPDATE_FAILED', `change "${input.change}" merged at ${result.mergedHead} but the delivery state could not be persisted: ${error instanceof Error ? error.message : String(error)}`, { failedChange: input.change, batchId: batch.batchId });
        }
        return result;
    }
}
function runFrozenIntegrationGate(workspace, request) {
    return (async () => {
        const temporary = await mkdtemp(join(tmpdir(), 'dsh-integration-gate-'));
        let added = false;
        try {
            await defaultGit(['worktree', 'add', '--detach', temporary, request.revision], workspace);
            added = true;
            const env = { ...process.env };
            delete env.VITEST_MAX_WORKERS;
            const windows = process.platform === 'win32';
            const command = windows ? (process.env.ComSpec ?? 'cmd.exe') : 'pnpm';
            const args = windows ? ['/d', '/s', '/c', 'pnpm check'] : ['check'];
            return await new Promise((resolveGate) => {
                let settled = false;
                const finish = (result) => {
                    if (settled)
                        return;
                    settled = true;
                    resolveGate(result);
                };
                const child = spawn(command, args, {
                    cwd: temporary,
                    env,
                    windowsHide: true,
                    ...(windows ? { windowsVerbatimArguments: true } : {}),
                    timeout: 30 * 60 * 1000,
                });
                let output = '';
                const append = (chunk) => {
                    if (output.length >= 8000)
                        return;
                    output += chunk.toString('utf8').slice(0, 8000 - output.length);
                };
                child.stdout?.on('data', append);
                child.stderr?.on('data', append);
                child.on('error', (error) => {
                    finish({ exitCode: 1, reason: error.message });
                });
                child.on('close', (code, signal) => {
                    const trimmed = output.trim();
                    if (code === 0) {
                        finish({ exitCode: 0, ...(trimmed === '' ? {} : { output: trimmed.slice(0, 2000) }) });
                        return;
                    }
                    finish({
                        exitCode: code === null || code === 0 ? 1 : code,
                        reason: trimmed.split('\n')[0]?.slice(0, 300) ??
                            `pnpm check failed (${String(signal ?? code ?? 'unknown')})`,
                        ...(trimmed === '' ? {} : { output: trimmed.slice(0, 2000) }),
                    });
                });
            });
        }
        catch (error) {
            return {
                exitCode: 1,
                reason: error instanceof Error ? error.message : String(error),
            };
        }
        finally {
            if (added) {
                await defaultGit(['worktree', 'remove', '--force', temporary], workspace).catch(() => undefined);
            }
            await rm(temporary, { recursive: true, force: true, maxRetries: 4, retryDelay: 50 }).catch(() => undefined);
        }
    })();
}
function schedulerEventKind(kind) {
    switch (kind) {
        case 'intake':
        case 'scope_revision':
        case 'goal_change':
            return 'scope_change';
        case 'checkpoint':
        case 'turn_close':
            return 'custom';
        case 'worker_end':
            return 'worker_event';
        case 'review_result':
            return 'review_result';
        case 'resource_release':
            return 'resource_change';
        case 'dependency_change':
            return 'dependency_release';
        case 'integration_transition':
            return 'integration_result';
        case 'progress_expiry':
            return 'progress_expiry';
        case 'recovery':
            return 'recovery';
    }
}
export function createContinuousExecutionManager(options) {
    return new ContinuousExecutionManager(options);
}
