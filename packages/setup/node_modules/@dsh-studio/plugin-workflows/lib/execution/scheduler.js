import { PLAN_LANE_ID } from '../lanes.js';
import { EMPTY_EXECUTION_REGISTRY } from './contracts.js';
import { acceptedMainSpecRevision, evaluateChangeDependencies, } from './dependencies.js';
import { ACTIVE_ATTEMPT_STATES, activeAttemptForLane, applyRuntimeObservation, assignmentTagFor, checkpointIdFor, createStandaloneBinding, matchRuntimeObservationAttempt, resolveManagedStart, updateBindingAttempt, } from './dispatch.js';
/**
 * Event-driven admission and five-second reconciliation for managed writing
 * lanes. Repository writing capacity and per-tree DSH child capacity are
 * accounted separately; capacity waits are accepted only when the current
 * occupants still exhaust the compatible resource.
 */
export const RECONCILIATION_INTERVAL_MS = 5_000;
export const DEFAULT_RUNTIME_CHILD_LIMIT = 8;
export const ASSESSMENT_HEADROOM = 1;
export const REVIEW_HEADROOM = 1;
/** A controlled clock for deterministic reconciliation and deadline tests. */
export class ManualSchedulerClock {
    nowMs;
    nextSequence = 1;
    timers = [];
    constructor(start = 0) {
        this.nowMs = start;
    }
    now() {
        return this.nowMs;
    }
    setTimeout(callback, delayMs) {
        const timer = {
            at: this.nowMs + Math.max(0, delayMs),
            sequence: this.nextSequence++,
            callback,
            cancelled: false,
        };
        this.timers.push(timer);
        return () => {
            timer.cancelled = true;
        };
    }
    /** Fire every due timer in order, including timers created by the fired callback. */
    advance(milliseconds) {
        const target = this.nowMs + Math.max(0, milliseconds);
        for (;;) {
            let next;
            for (const timer of this.timers) {
                if (timer.cancelled || timer.at > target)
                    continue;
                if (next === undefined ||
                    timer.at < next.at ||
                    (timer.at === next.at && timer.sequence < next.sequence)) {
                    next = timer;
                }
            }
            if (next === undefined)
                break;
            next.cancelled = true;
            this.nowMs = next.at;
            next.callback();
        }
        this.nowMs = target;
    }
}
export function createSystemSchedulerClock() {
    return {
        now: () => Date.now(),
        setTimeout: (callback, delayMs) => {
            const timer = setTimeout(callback, delayMs);
            return () => clearTimeout(timer);
        },
    };
}
/**
 * Free runtime slots for one role. Assessment and semantic planning may use
 * the protected opportunity but must leave the review opportunity; optional
 * auxiliary work leaves both. Review admission itself stays with the engine.
 */
export function runtimeSlotsForRole(tree, role) {
    const remaining = Math.max(0, tree.limit - tree.occupied);
    if (role === 'review')
        return remaining;
    if (role === 'assessment' || role === 'planning') {
        return Math.max(0, remaining - tree.reviewReserved);
    }
    return tree.newSlots;
}
function cloneRegistry(state) {
    return {
        version: 1,
        generation: state.generation,
        executions: { ...state.executions },
        authorizations: state.authorizations,
        lanes: { ...state.lanes },
        assignments: { ...state.assignments },
        triggers: state.triggers,
        assessments: state.assessments,
        bottlenecks: state.bottlenecks,
        waits: { ...state.waits },
        stopped: state.stopped,
        ...(state.changeLeads === undefined ? {} : { changeLeads: state.changeLeads }),
        ...(state.changeDependencies === undefined
            ? {}
            : { changeDependencies: state.changeDependencies }),
        ...(state.integrationBatches === undefined
            ? {}
            : { integrationBatches: state.integrationBatches }),
    };
}
export function executionLaneKey(executionId, laneId) {
    return `${executionId}\u0000${laneId}`;
}
export const capacityWaitKey = executionLaneKey;
function withoutWait(lane) {
    if (lane.capacityWait === undefined)
        return lane;
    const copy = { ...lane };
    delete copy.capacityWait;
    return copy;
}
function setLane(draft, executionId, lane) {
    const execution = draft.executions[executionId];
    if (execution === undefined)
        return;
    draft.executions[executionId] = {
        ...execution,
        lanes: execution.lanes.map((entry) => (entry.id === lane.id ? lane : entry)),
    };
    draft.lanes[executionLaneKey(executionId, lane.id)] = lane;
}
function foldPath(value) {
    const unified = value.replaceAll('\\', '/').replace(/\/+$/u, '');
    return process.platform === 'win32' ? unified.toLowerCase() : unified;
}
function sameRoot(left, right) {
    return foldPath(left) === foldPath(right);
}
function normalizePath(value) {
    return foldPath(value.replace(/^\.\//u, ''));
}
function isResourceScope(value) {
    const name = value.slice('resource:'.length).trim();
    return (value.startsWith('resource:') &&
        name !== '' &&
        !name.includes('[path]') &&
        !name.includes('[workspace]') &&
        !/^[A-Za-z]:[\\/]|^[/\\]/u.test(name));
}
function providerOf(lane) {
    const value = lane.provider;
    return typeof value === 'string' && value !== '' ? value : 'spawn';
}
function resourceClaimsOf(lane) {
    const claims = new Set();
    for (const path of lane.paths) {
        if (isResourceScope(path))
            claims.add(path.slice('resource:'.length).trim());
    }
    const direct = lane.resources;
    if (Array.isArray(direct)) {
        for (const value of direct) {
            if (typeof value === 'string' && value.trim() !== '')
                claims.add(value.trim());
        }
    }
    return [...claims].sort();
}
function pathComponents(value) {
    return normalizePath(value)
        .split('/')
        .filter((part) => part !== '' && part !== '.');
}
function pathScopesOverlap(left, right) {
    for (const rawLeft of left) {
        if (isResourceScope(rawLeft))
            continue;
        const a = pathComponents(rawLeft);
        if (a.length === 0)
            continue;
        for (const rawRight of right) {
            if (isResourceScope(rawRight))
                continue;
            const b = pathComponents(rawRight);
            if (b.length === 0)
                continue;
            let overlap = true;
            for (let index = 0; index < Math.min(a.length, b.length); index += 1) {
                const x = a[index];
                const y = b[index];
                if (x === '**' || y === '**')
                    continue;
                if (x !== y) {
                    overlap = false;
                    break;
                }
            }
            if (overlap)
                return true;
        }
    }
    return false;
}
function dependenciesSatisfied(lane, execution) {
    for (const dependency of lane.dependencies) {
        if (dependency.startsWith('resource:'))
            continue;
        const target = execution.lanes.find((entry) => entry.id === dependency || entry.child?.childId === dependency);
        if (target === undefined || target.state !== 'completed')
            return false;
    }
    return true;
}
function changeOfLane(lane, execution) {
    return execution.units.find((unit) => unit.id === lane.unitId)?.change;
}
function dependencyWorldFor(state, environment) {
    const explicit = environment.dependencyWorld;
    const facts = [...(explicit?.facts ?? [])];
    for (const assignment of Object.values(state.changeLeads ?? {})) {
        const delivery = assignment.delivery;
        const implementationRevision = delivery.implementationRevision ?? delivery.mergedRevision;
        if (implementationRevision !== undefined) {
            facts.push({
                kind: 'implementation_ready',
                targetId: assignment.change,
                revision: implementationRevision,
            });
        }
        const contractRevision = delivery.contractRevision;
        if (contractRevision !== undefined) {
            facts.push({
                kind: 'contract_committed',
                targetId: assignment.change,
                revision: contractRevision,
            });
        }
        if (delivery.archivedRevision !== undefined) {
            facts.push({
                kind: 'change_archived',
                targetId: assignment.change,
                revision: delivery.archivedRevision,
            });
            const accepted = acceptedMainSpecRevision(state, assignment);
            if (accepted !== undefined) {
                facts.push({
                    kind: 'main_spec_accepted',
                    targetId: assignment.change,
                    revision: accepted,
                });
            }
        }
        if (delivery.mergedRevision !== undefined) {
            facts.push({
                kind: 'integrated',
                targetId: assignment.change,
                revision: delivery.mergedRevision,
            });
        }
        if (delivery.verificationRevision !== undefined) {
            facts.push({
                kind: 'review_passed',
                targetId: assignment.change,
                revision: delivery.verificationRevision,
            });
        }
    }
    const checkouts = {};
    for (const [change, checkout] of Object.entries(explicit?.checkouts ?? {})) {
        checkouts[change] = checkout;
    }
    return {
        facts,
        ...(explicit?.commitParents === undefined ? {} : { commitParents: explicit.commitParents }),
        checkouts,
    };
}
function lanesForChange(state, change) {
    const lanes = [];
    for (const execution of Object.values(state.executions)) {
        for (const lane of execution.lanes) {
            if (changeOfLane(lane, execution) === change)
                lanes.push({ execution, lane });
        }
    }
    return lanes;
}
function normalizedCheckoutKey(value) {
    return value.replaceAll('\\', '/').replace(/\/+$/u, '').toLowerCase();
}
function explicitLaneCheckout(checkouts, executionId, lane) {
    for (const key of [`${executionId}:${lane.id}`, lane.id]) {
        const value = checkouts[key];
        if (typeof value === 'string' && value !== '')
            return value;
    }
    if (lane.worktree === undefined || lane.worktree === '')
        return undefined;
    const direct = checkouts[lane.worktree];
    if (typeof direct === 'string' && direct !== '')
        return direct;
    const folded = normalizedCheckoutKey(lane.worktree);
    for (const [key, value] of Object.entries(checkouts)) {
        if (normalizedCheckoutKey(key) === folded && typeof value === 'string' && value !== '') {
            return value;
        }
    }
    return undefined;
}
function changeDependencyBlocker(lane, execution, state, environment) {
    const dependencies = Object.values(state.changeDependencies ?? {});
    if (dependencies.length === 0)
        return undefined;
    const change = changeOfLane(lane, execution);
    if (change === undefined)
        return undefined;
    if (!dependencies.some((dependency) => dependency.change === change))
        return undefined;
    const byChange = new Map();
    for (const dependency of dependencies) {
        if (!byChange.has(dependency.change))
            byChange.set(dependency.change, []);
        if (!byChange.has(dependency.predecessor))
            byChange.set(dependency.predecessor, []);
        byChange.get(dependency.change)?.push(dependency);
    }
    const report = evaluateChangeDependencies({
        changes: [...byChange.entries()].map(([name, list]) => ({
            change: name,
            dependencies: list,
        })),
        world: (() => {
            const baseWorld = dependencyWorldFor(state, environment);
            const explicitCheckouts = environment.dependencyWorld?.checkouts ?? {};
            const candidates = lanesForChange(state, change);
            const specific = explicitLaneCheckout(explicitCheckouts, execution.executionId, lane);
            const generic = candidates.length <= 1 && typeof explicitCheckouts[change] === 'string'
                ? explicitCheckouts[change]
                : undefined;
            // Each candidate lane is checked against its own observed checkout; there
            // is no substitution of a pinned revision for a missing observation.
            const observed = specific ??
                generic ??
                (environment.dependencyCheckoutsAuthoritative !== true &&
                    lane.baseRevision !== undefined &&
                    lane.baseRevision !== ''
                    ? lane.baseRevision
                    : undefined);
            const checkouts = { ...(baseWorld.checkouts ?? {}) };
            if (observed === undefined)
                delete checkouts[change];
            else
                checkouts[change] = observed;
            return { ...baseWorld, checkouts };
        })(),
    });
    const readiness = report.changes.find((entry) => entry.change === change);
    if (readiness === undefined)
        return undefined;
    // Lane admission covers implementation against contract and implementation
    // inputs only; completion prerequisites gate the final completion operation.
    if (readiness.implementationReady)
        return undefined;
    return (readiness.blockers[0]?.message ??
        `change "${change}" has unmet implementation dependency prerequisites`);
}
function repositoryOf(execution) {
    return execution.repositoryId;
}
function findLane(execution, laneId) {
    return execution.lanes.find((lane) => lane.id === laneId);
}
function writeAttemptsInRepository(state, repositoryId) {
    const byLane = new Map();
    for (const raw of Object.values(state.assignments)) {
        if (!ACTIVE_ATTEMPT_STATES.has(raw.attemptState))
            continue;
        const execution = state.executions[raw.executionId];
        if (execution === undefined || repositoryOf(execution) !== repositoryId)
            continue;
        const lane = findLane(execution, raw.laneId);
        if (lane === undefined || lane.mode !== 'write')
            continue;
        const key = executionLaneKey(execution.executionId, lane.id);
        if (!byLane.has(key))
            byLane.set(key, { attempt: raw, execution, lane });
    }
    return [...byLane.values()];
}
function activeAttemptsForTree(state, treeId) {
    const byLane = new Map();
    for (const raw of Object.values(state.assignments)) {
        if (!ACTIVE_ATTEMPT_STATES.has(raw.attemptState))
            continue;
        const execution = state.executions[raw.executionId];
        if (execution === undefined || execution.rootSessionId !== treeId)
            continue;
        const lane = findLane(execution, raw.laneId);
        if (lane === undefined)
            continue;
        const key = executionLaneKey(execution.executionId, lane.id);
        if (!byLane.has(key))
            byLane.set(key, { attempt: raw, execution, lane });
    }
    return [...byLane.values()];
}
/** Current repository and runtime capacity, including pending scheduler reservations. */
export function computeSchedulingCapacity(state, environment, options = {}) {
    const defaultRuntimeLimit = typeof environment.defaultRuntimeLimit === 'number' &&
        Number.isFinite(environment.defaultRuntimeLimit) &&
        environment.defaultRuntimeLimit >= 0
        ? Math.floor(environment.defaultRuntimeLimit)
        : DEFAULT_RUNTIME_CHILD_LIMIT;
    const runtimeSnapshots = new Map();
    for (const snapshot of environment.runtime ?? []) {
        runtimeSnapshots.set(snapshot.treeId, snapshot);
    }
    const relevantExecutions = Object.values(state.executions).filter((execution) => options.repositoryId === undefined || execution.repositoryId === options.repositoryId);
    const repositoryIds = new Set();
    for (const execution of relevantExecutions)
        repositoryIds.add(execution.repositoryId);
    for (const assignment of Object.values(state.changeLeads ?? {})) {
        if (options.repositoryId === undefined || assignment.repositoryId === options.repositoryId) {
            repositoryIds.add(assignment.repositoryId);
        }
    }
    for (const reservation of environment.repositoryReservations ?? []) {
        if (options.repositoryId === undefined || reservation.repositoryId === options.repositoryId) {
            repositoryIds.add(reservation.repositoryId);
        }
    }
    const repositories = {};
    for (const repositoryId of repositoryIds) {
        const executionsInRepository = relevantExecutions.filter((execution) => execution.repositoryId === repositoryId);
        let limit = environment.repositoryWritingLimit ?? Number.POSITIVE_INFINITY;
        for (const execution of executionsInRepository) {
            const effective = Math.min(execution.maxWriteLanes > 0 ? execution.maxWriteLanes : Number.POSITIVE_INFINITY, execution.writingLimit > 0 ? execution.writingLimit : Number.POSITIVE_INFINITY);
            if (Number.isFinite(effective) && effective > 0) {
                limit = Math.min(limit, effective);
            }
        }
        if (!Number.isFinite(limit))
            limit = 8;
        const active = writeAttemptsInRepository(state, repositoryId);
        const occupying = new Map();
        for (const entry of active) {
            occupying.set(entry.attempt.assignmentId, entry.attempt.assignmentId);
        }
        for (const assignment of Object.values(state.changeLeads ?? {})) {
            if (assignment.state === 'active' &&
                assignment.writing &&
                assignment.repositoryId === repositoryId) {
                const id = `change-lead:${assignment.assignmentId}`;
                occupying.set(id, id);
            }
        }
        for (const reservation of environment.repositoryReservations ?? []) {
            if (reservation.repositoryId !== repositoryId)
                continue;
            if ((reservation.mode ?? 'write') !== 'write')
                continue;
            const matchesActive = active.some((entry) => entry.attempt.assignmentId === reservation.reservationId ||
                (reservation.executionId !== undefined &&
                    reservation.laneId !== undefined &&
                    entry.attempt.executionId === reservation.executionId &&
                    entry.attempt.laneId === reservation.laneId));
            if (!matchesActive)
                occupying.set(reservation.reservationId, reservation.reservationId);
        }
        const occupyingIds = [...occupying.values()].sort();
        const occupied = occupyingIds.length;
        repositories[repositoryId] = {
            repositoryId,
            limit,
            occupied,
            available: Math.max(0, limit - occupied),
            occupyingIds,
        };
    }
    const treeIds = new Set();
    for (const execution of Object.values(state.executions))
        treeIds.add(execution.rootSessionId);
    for (const assignment of Object.values(state.changeLeads ?? {})) {
        if (assignment.state === 'active')
            treeIds.add(assignment.rootSessionId);
    }
    for (const snapshot of environment.runtime ?? [])
        treeIds.add(snapshot.treeId);
    const trees = {};
    for (const treeId of treeIds) {
        const snapshot = runtimeSnapshots.get(treeId);
        const limit = snapshot !== undefined && Number.isFinite(snapshot.limit) && snapshot.limit >= 0
            ? Math.floor(snapshot.limit)
            : defaultRuntimeLimit;
        const occupants = new Map();
        for (const occupant of snapshot?.occupants ?? []) {
            if (occupyKeyExists(occupants, occupant.occupantId))
                continue;
            occupants.set(occupant.occupantId, occupant);
        }
        for (const entry of activeAttemptsForTree(state, treeId)) {
            const attempt = entry.attempt;
            let matchedKey;
            for (const [key, occupant] of occupants) {
                if (occupant.assignmentId === attempt.assignmentId) {
                    matchedKey = key;
                    break;
                }
                if (attempt.childId !== undefined &&
                    occupant.childId === attempt.childId &&
                    (attempt.runId === undefined ||
                        occupant.runId === undefined ||
                        occupant.runId === attempt.runId)) {
                    matchedKey = key;
                    break;
                }
            }
            if (matchedKey !== undefined) {
                const current = occupants.get(matchedKey);
                occupants.set(matchedKey, {
                    ...current,
                    role: 'writing',
                    assignmentId: attempt.assignmentId,
                    ...(attempt.childId === undefined ? {} : { childId: attempt.childId }),
                    ...(attempt.runId === undefined ? {} : { runId: attempt.runId }),
                });
            }
            else {
                const occupantId = attempt.assignmentId;
                occupants.set(occupantId, {
                    occupantId,
                    treeId,
                    role: 'writing',
                    kind: 'unknown',
                    phase: attempt.attemptState === 'confirmed' ? 'resident' : 'pending',
                    assignmentId: attempt.assignmentId,
                    ...(attempt.childId === undefined ? {} : { childId: attempt.childId }),
                    ...(attempt.runId === undefined ? {} : { runId: attempt.runId }),
                    parentSessionId: attempt.parentSessionId,
                    ...(attempt.root === undefined ? {} : { cwd: attempt.root }),
                });
            }
        }
        for (const assignment of Object.values(state.changeLeads ?? {})) {
            if (assignment.state !== 'active' || assignment.leadSessionId === undefined)
                continue;
            const owner = state.executions[assignment.rootExecutionId];
            const owningTree = owner?.rootSessionId ?? assignment.rootSessionId;
            if (owningTree !== treeId)
                continue;
            const matched = [...occupants.values()].some((occupant) => occupant.occupantId === `change-lead:${assignment.assignmentId}` ||
                occupant.assignmentId === assignment.assignmentId ||
                occupant.childId === assignment.leadSessionId);
            if (matched)
                continue;
            const occupantId = `change-lead:${assignment.assignmentId}`;
            occupants.set(occupantId, {
                occupantId,
                treeId,
                role: 'change_lead',
                kind: 'local',
                phase: 'resident',
                assignmentId: assignment.assignmentId,
                childId: assignment.leadSessionId,
                parentSessionId: assignment.rootSessionId,
                cwd: assignment.canonicalWorkspace,
            });
        }
        const list = [...occupants.values()];
        const assessmentReserved = list.some((occupant) => occupant.role === 'assessment')
            ? 0
            : ASSESSMENT_HEADROOM;
        const reviewReserved = list.some((occupant) => occupant.role === 'review') ? 0 : REVIEW_HEADROOM;
        const occupied = list.length;
        trees[treeId] = {
            treeId,
            limit,
            occupied,
            assessmentReserved,
            reviewReserved,
            newSlots: Math.max(0, limit - occupied - assessmentReserved - reviewReserved),
            occupyingIds: [
                ...list.map((occupant) => occupant.occupantId),
                ...(assessmentReserved > 0 ? [`reserve:assessment:${treeId}`] : []),
                ...(reviewReserved > 0 ? [`reserve:review:${treeId}`] : []),
            ].sort(),
            occupants: list,
        };
    }
    return { repositories, trees };
}
function occupyKeyExists(occupants, key) {
    return occupants.has(key);
}
function rootForLane(lane, execution, environment) {
    if (lane.worktree !== undefined && lane.worktree !== '')
        return lane.worktree;
    if (lane.mode === 'read') {
        const root = environment.leadRoots?.[execution.workspaceId];
        if (root !== undefined && root !== '')
            return root;
    }
    return undefined;
}
function workerForLane(lane, execution, root, state, environment) {
    const activeChildren = new Set();
    for (const raw of Object.values(state.assignments)) {
        if (!ACTIVE_ATTEMPT_STATES.has(raw.attemptState))
            continue;
        if (raw.childId !== undefined)
            activeChildren.add(raw.childId);
    }
    const compatible = (environment.workers ?? []).filter((worker) => {
        if (!worker.continuable || !worker.available)
            return false;
        if (worker.treeId !== execution.rootSessionId)
            return false;
        if (worker.parentSessionId !== execution.rootSessionId)
            return false;
        if (!sameRoot(worker.cwd, root))
            return false;
        if (worker.executionId !== undefined && worker.executionId !== execution.executionId)
            return false;
        if (activeChildren.has(worker.childId))
            return false;
        if (lane.mode === 'write' &&
            worker.capabilities !== undefined &&
            !worker.capabilities.includes('write'))
            return false;
        return true;
    });
    const resident = compatible
        .filter((worker) => worker.resident && worker.runId !== '')
        .sort((left, right) => left.childId.localeCompare(right.childId));
    if (resident[0] !== undefined)
        return resident[0];
    const cold = compatible
        .filter((worker) => !worker.resident)
        .sort((left, right) => left.childId.localeCompare(right.childId));
    return cold[0];
}
function evaluateCandidate(laneInput, execution, state, environment, capacity) {
    const lane = laneInput;
    if (lane.kind === 'lead') {
        return { admissible: false, blocker: { reason: 'lead_lane' } };
    }
    if (activeAttemptForLane(state, execution.executionId, lane.id) !== undefined) {
        return { admissible: false, blocker: { reason: 'already_active' } };
    }
    if (!dependenciesSatisfied(lane, execution)) {
        return { admissible: false, blocker: { reason: 'dependency_unsatisfied' } };
    }
    const changeBlocker = changeDependencyBlocker(lane, execution, state, environment);
    if (changeBlocker !== undefined) {
        return {
            admissible: false,
            blocker: { reason: 'dependency_unsatisfied', detail: changeBlocker },
        };
    }
    const root = rootForLane(lane, execution, environment);
    if (root === undefined) {
        return { admissible: false, blocker: { reason: 'root_unprepared' } };
    }
    const repositoryId = repositoryOf(execution);
    const activeWrites = writeAttemptsInRepository(state, repositoryId);
    if (lane.mode === 'write') {
        for (const assignment of Object.values(state.changeLeads ?? {})) {
            if (assignment.state !== 'active' || !assignment.writing)
                continue;
            if (assignment.repositoryId !== repositoryId)
                continue;
            if (sameRoot(root, assignment.canonicalWorkspace)) {
                return {
                    admissible: false,
                    blocker: {
                        reason: 'path_conflict',
                        detail: `root ${root} is owned by Change Lead ${assignment.assignmentId}`,
                    },
                };
            }
        }
        for (const other of activeWrites) {
            if (other.attempt.executionId === execution.executionId && other.attempt.laneId === lane.id)
                continue;
            const otherRoot = rootForLane(other.lane, other.execution, environment);
            const otherAttemptRoot = other.attempt.root ?? otherRoot;
            if ((otherAttemptRoot !== undefined && sameRoot(otherAttemptRoot, root)) ||
                (otherRoot !== undefined && sameRoot(otherRoot, root))) {
                return {
                    admissible: false,
                    blocker: {
                        reason: 'path_conflict',
                        detail: `root ${root} is owned by ${other.attempt.assignmentId}`,
                    },
                };
            }
            if (pathScopesOverlap(lane.paths, other.lane.paths)) {
                return {
                    admissible: false,
                    blocker: {
                        reason: 'path_conflict',
                        detail: `write scope overlaps ${other.attempt.assignmentId}`,
                    },
                };
            }
        }
    }
    const provider = providerOf(lane);
    const resources = resourceClaimsOf(lane);
    const jobSpecs = [];
    const executionLimit = environment.jobLimits?.byExecution?.[execution.executionId];
    if (executionLimit !== undefined) {
        jobSpecs.push({
            limit: executionLimit,
            matching: activeWrites.filter((entry) => entry.attempt.executionId === execution.executionId),
            label: `execution ${execution.executionId}`,
        });
    }
    const providerLimit = environment.jobLimits?.byProvider?.[provider];
    if (providerLimit !== undefined) {
        jobSpecs.push({
            limit: providerLimit,
            matching: activeWrites.filter((entry) => providerOf(entry.lane) === provider),
            label: `provider ${provider}`,
        });
    }
    for (const resource of resources) {
        const limit = environment.jobLimits?.byResource?.[resource] ?? 1;
        jobSpecs.push({
            limit,
            matching: activeWrites.filter((entry) => resourceClaimsOf(entry.lane).includes(resource)),
            label: `resource ${resource}`,
        });
    }
    for (const spec of jobSpecs) {
        if (spec.matching.length >= spec.limit) {
            return {
                admissible: false,
                blocker: {
                    reason: 'resource',
                    effectiveLimit: spec.limit,
                    occupyingIds: spec.matching.map((entry) => entry.attempt.assignmentId).sort(),
                    releaseCondition: `a writing assignment under ${spec.label} is released below ${String(spec.limit)}`,
                },
            };
        }
    }
    const worker = workerForLane(lane, execution, root, state, environment);
    let kind = 'activation';
    if (worker !== undefined)
        kind = worker.resident ? 'continuation' : 'cold_resume';
    if (lane.mode === 'write') {
        const repository = capacity.repositories[repositoryId];
        if (repository === undefined) {
            return {
                admissible: false,
                blocker: { reason: 'root_unprepared', detail: 'repository capacity is unavailable' },
            };
        }
        if (repository.available <= 0) {
            return {
                admissible: false,
                blocker: {
                    reason: 'writing',
                    effectiveLimit: repository.limit,
                    occupyingIds: repository.occupyingIds,
                    releaseCondition: `a writing reservation is released below the repository limit ${String(repository.limit)}`,
                },
            };
        }
    }
    if (kind !== 'continuation') {
        const tree = capacity.trees[execution.rootSessionId];
        if (tree !== undefined && tree.newSlots <= 0) {
            return {
                admissible: false,
                blocker: {
                    reason: 'runtime_child',
                    effectiveLimit: tree.limit,
                    occupyingIds: tree.occupyingIds,
                    releaseCondition: `a child slot is released below runtime limit ${String(tree.limit)} while assessment and review headroom stay reserved`,
                },
            };
        }
    }
    return {
        admissible: true,
        root,
        kind,
        ...(worker === undefined ? {} : { worker }),
        provider,
    };
}
function blockerResource(blocker) {
    if (blocker.reason === 'writing')
        return 'writing';
    if (blocker.reason === 'runtime_child')
        return 'runtime_child';
    if (blocker.reason === 'resource')
        return 'resource';
    return undefined;
}
/**
 * Whether the scheduler could admit or queue a specific lane for a review
 * corrective action under the current authorization and dependencies.
 */
export function evaluateReviewLaneAction(state, executionId, laneId, environment, options = {}) {
    const execution = state.executions[executionId];
    if (execution === undefined)
        return { eligible: false, reason: 'execution does not exist' };
    if (state.stopped[executionId] !== undefined) {
        return { eligible: false, reason: 'execution is stopped' };
    }
    if (execution.state === 'stopping' ||
        execution.state === 'stopped' ||
        execution.state === 'completed' ||
        execution.state === 'failed') {
        return { eligible: false, reason: 'execution is terminal' };
    }
    const authorization = state.authorizations[execution.authorizationId];
    if (authorization === undefined ||
        authorization.scopeRevision !== execution.scopeRevision ||
        authorization.rootSessionId !== execution.rootSessionId ||
        authorization.generation !== execution.generation) {
        return { eligible: false, reason: 'no valid execution authorization exists' };
    }
    const lane = execution.lanes.find((entry) => entry.id === laneId);
    if (lane === undefined)
        return { eligible: false, reason: `lane "${laneId}" does not exist` };
    if (lane.kind === 'lead')
        return { eligible: false, reason: 'lead lanes are not dispatched' };
    if (lane.state !== 'planned' && lane.state !== 'ready' && lane.state !== 'capacity_wait') {
        return { eligible: false, reason: `lane "${laneId}" is not ready or waiting` };
    }
    if (activeAttemptForLane(state, executionId, laneId) !== undefined) {
        return { eligible: false, reason: `lane "${laneId}" already has an active assignment` };
    }
    if (authorization.childDelegation === 'forbidden') {
        return { eligible: false, reason: 'the owner forbids child delegation' };
    }
    if ((authorization.parallel ?? execution.parallel) === false && lane.mode === 'write') {
        return { eligible: false, reason: 'the owner forbids parallel implementation delegation' };
    }
    if (!dependenciesSatisfied(lane, execution)) {
        return { eligible: false, reason: `lane "${laneId}" has an unsatisfied dependency` };
    }
    const changeBlocker = changeDependencyBlocker(lane, execution, state, environment);
    if (changeBlocker !== undefined) {
        return {
            eligible: false,
            reason: `lane "${laneId}" dependency is unsatisfied: ${changeBlocker}`,
        };
    }
    const capacity = computeSchedulingCapacity(state, environment, options);
    const decision = evaluateCandidate(lane, execution, state, environment, capacity);
    if (decision.admissible)
        return { eligible: true, disposition: 'launch' };
    const blocker = decision.blocker;
    if (blocker.reason === 'root_unprepared') {
        // Worktree preparation runs before scheduler admission in the Host pass.
        return { eligible: true, disposition: 'launch', reason: 'worktree preparation is pending' };
    }
    const resource = blockerResource(blocker);
    if (resource !== undefined) {
        return {
            eligible: true,
            disposition: 'queue',
            ...(blocker.reason === 'writing' ||
                blocker.reason === 'runtime_child' ||
                blocker.reason === 'resource'
                ? { reason: blocker.releaseCondition }
                : {}),
        };
    }
    const detail = 'detail' in blocker && blocker.detail !== undefined ? `: ${blocker.detail}` : '';
    return {
        eligible: false,
        reason: `scheduler admission rejected lane "${laneId}" (${blocker.reason}${detail})`,
    };
}
function blockerMatchesWait(wait, blocker) {
    const resource = blockerResource(blocker);
    if (resource === undefined || resource !== wait.requiredResource)
        return false;
    if (blocker.reason !== 'writing' &&
        blocker.reason !== 'runtime_child' &&
        blocker.reason !== 'resource') {
        return false;
    }
    const limit = blocker.effectiveLimit;
    if (limit !== wait.effectiveLimit)
        return false;
    const current = [...blocker.occupyingIds].sort();
    const recorded = [...wait.occupyingReservationIds].sort();
    if (current.length !== recorded.length)
        return false;
    return current.every((value, index) => value === recorded[index]);
}
/** Verify that a recorded capacity wait still names the current saturated resource. */
export function verifyCapacityWait(wait, state, environment, options = {}) {
    const capacity = computeSchedulingCapacity(state, environment, options);
    return verifyCapacityWaitWithCapacity(wait, state, environment, capacity);
}
function verifyCapacityWaitWithCapacity(wait, state, environment, capacity) {
    const execution = state.executions[wait.executionId];
    if (execution === undefined)
        return { ok: false, reason: 'unknown_execution' };
    if (state.stopped[wait.executionId] !== undefined)
        return { ok: false, reason: 'execution_stopped' };
    if (execution.state === 'stopping' ||
        execution.state === 'stopped' ||
        execution.state === 'completed' ||
        execution.state === 'failed') {
        return { ok: false, reason: 'execution_terminal' };
    }
    if (wait.ownerSessionId !== execution.rootSessionId)
        return { ok: false, reason: 'owner_mismatch' };
    if (wait.workspaceId !== execution.workspaceId)
        return { ok: false, reason: 'workspace_mismatch' };
    if (wait.scopeRevision !== execution.scopeRevision)
        return { ok: false, reason: 'revision_mismatch' };
    const lane = findLane(execution, wait.laneId);
    if (lane === undefined)
        return { ok: false, reason: 'missing_lane' };
    if (lane.state !== 'capacity_wait')
        return { ok: false, reason: 'lane_not_waiting' };
    if (lane.fingerprint !== wait.fingerprint)
        return { ok: false, reason: 'fingerprint_mismatch' };
    if (lane.mode !== wait.mode)
        return { ok: false, reason: 'mode_mismatch' };
    if (!dependenciesSatisfied(lane, execution))
        return { ok: false, reason: 'prerequisites_unmet' };
    if (activeAttemptForLane(state, execution.executionId, lane.id) !== undefined) {
        return { ok: false, reason: 'active_attempt' };
    }
    const decision = evaluateCandidate(lane, execution, state, environment, capacity);
    if (decision.admissible)
        return { ok: false, reason: 'capacity_available' };
    if (!blockerMatchesWait(wait, decision.blocker)) {
        return { ok: false, reason: 'occupants_or_limit_changed' };
    }
    return { ok: true };
}
function defaultPrompt(context) {
    const { lane, execution, attempt, tag, root, ownerSessionId } = context;
    const lines = [
        `Managed execution assignment ${attempt.assignmentId}.`,
        `Tag: ${tag}`,
        `Lane: ${lane.id} (${lane.kind}) in execution ${execution.executionId}.`,
        `Owner: ${ownerSessionId}. Root: ${root}. Branch: ${lane.branch ?? '(detached)'}.`,
        `Fingerprint: ${lane.fingerprint}. Mode: ${lane.mode}. Scope: ${lane.paths.join(', ') || '(read only)'}.`,
    ];
    if (lane.taskCoverage.length > 0)
        lines.push(`Task coverage: ${lane.taskCoverage.join(', ')}.`);
    return lines.join('\n');
}
function errorDetails(error) {
    const record = typeof error === 'object' && error !== null ? error : undefined;
    const code = typeof record?.code === 'string' ? record.code : undefined;
    const message = error instanceof Error ? error.message : String(error);
    const uncertain = record?.uncertain === true ||
        code === 'ACK_LOST' ||
        code === 'ACK_TIMEOUT' ||
        code === 'UNCERTAIN_DELIVERY';
    const retryable = !uncertain &&
        (record?.retryable === true ||
            code === 'ACTIVATION_LIMIT_REACHED' ||
            code === 'ACTIVATION_REJECTED' ||
            code === 'TRANSIENT_FAILURE');
    return {
        ...(code === undefined ? {} : { code }),
        message,
        retryable,
        uncertain,
    };
}
function isPromiseLike(value) {
    return ((typeof value === 'object' || typeof value === 'function') &&
        value !== null &&
        typeof value.then === 'function');
}
export class ExecutionScheduler {
    clock;
    observeEnvironment;
    submitAssignment;
    buildPrompt;
    onStateChange;
    repositoryId;
    current;
    started = false;
    disposed = false;
    cancelTimer;
    dirty = false;
    running = null;
    passId = 0;
    lastPassResult;
    pendingEventIds = [];
    pendingObservationOutcomes = [];
    seenEventIds = new Map();
    bindings = new Map();
    bindingByAssignment = new Map();
    lastServed = new Map();
    fairnessSequence = 0;
    waitStartedAt = new Map();
    retryAfter = new Map();
    constructor(options) {
        this.clock = options.clock ?? createSystemSchedulerClock();
        this.current = options.state ?? EMPTY_EXECUTION_REGISTRY;
        this.repositoryId = options.repositoryId;
        this.observeEnvironment = options.observe;
        this.submitAssignment = options.submit;
        this.buildPrompt = options.buildPrompt ?? defaultPrompt;
        this.onStateChange = options.onStateChange;
        for (const binding of options.bindings ?? []) {
            this.bindings.set(binding.bindingId, binding);
            this.bindingByAssignment.set(binding.assignmentId, binding.bindingId);
        }
    }
    snapshot() {
        return this.current;
    }
    bindingsSnapshot() {
        return [...this.bindings.values()];
    }
    bindingForAssignment(assignmentId) {
        const key = this.bindingByAssignment.get(assignmentId);
        return key === undefined ? undefined : this.bindings.get(key);
    }
    lastPass() {
        return this.lastPassResult;
    }
    resolveStartTarget(args, context) {
        return resolveManagedStartTarget({
            args,
            rootSessionId: context.rootSessionId,
            ...(context.turn === undefined ? {} : { turn: context.turn }),
            state: this.current,
            bindings: [...this.bindings.values()],
            ...(context.ordinaryLane === undefined ? {} : { ordinaryLane: context.ordinaryLane }),
            ...(context.assignmentId === undefined ? {} : { assignmentId: context.assignmentId }),
            ...(context.checkpointId === undefined ? {} : { checkpointId: context.checkpointId }),
        });
    }
    /** Process one host event immediately; duplicate ids cannot repeat settled effects. */
    notify(event) {
        if (this.disposed)
            return Promise.resolve();
        if (event.id !== '') {
            if (this.seenEventIds.has(event.id))
                return Promise.resolve();
            this.seenEventIds.set(event.id, true);
            if (this.seenEventIds.size > 4096) {
                const oldest = this.seenEventIds.keys().next().value;
                if (oldest !== undefined)
                    this.seenEventIds.delete(oldest);
            }
        }
        this.pendingEventIds.push(event.id);
        return this.requestPass();
    }
    /** Trigger reconciliation now without a host event. */
    async reconcile() {
        if (this.disposed)
            return undefined;
        await this.requestPass();
        return this.lastPassResult;
    }
    /** Wait for any queued reconciliation pass to finish. */
    async flush() {
        if (this.running !== null) {
            await this.running;
            if (this.dirty)
                await this.requestPass();
        }
        else if (this.dirty) {
            await this.requestPass();
        }
    }
    /** Apply runtime observations, then immediately refill released capacity. */
    async observe(observations) {
        if (this.disposed)
            return undefined;
        const outcomes = this.applyObservationsInternal(observations, this.clock.now());
        if (outcomes.some((outcome) => outcome.action === 'confirmed' || outcome.action === 'exited')) {
            this.pendingObservationOutcomes.push(...outcomes);
            await this.requestPass();
            return this.lastPassResult;
        }
        return undefined;
    }
    applyObservations(observations) {
        return this.applyObservationsInternal(observations, this.clock.now());
    }
    start() {
        if (this.started || this.disposed)
            return;
        this.started = true;
        this.armTimer();
        void this.requestPass();
    }
    dispose() {
        this.disposed = true;
        this.cancelTimer?.();
        this.cancelTimer = undefined;
    }
    armTimer() {
        if (!this.started || this.disposed)
            return;
        this.cancelTimer = this.clock.setTimeout(() => {
            this.cancelTimer = undefined;
            if (this.disposed)
                return;
            void this.requestPass();
            this.armTimer();
        }, RECONCILIATION_INTERVAL_MS);
    }
    requestPass() {
        if (this.disposed)
            return Promise.resolve();
        this.dirty = true;
        if (this.running === null)
            this.running = this.drainPasses();
        return this.running;
    }
    async drainPasses() {
        try {
            while (this.dirty && !this.disposed) {
                this.dirty = false;
                await this.runPass();
            }
        }
        finally {
            this.running = null;
        }
    }
    commit(next, change) {
        next.generation = this.current.generation + 1;
        this.current = next;
        this.onStateChange?.(this.current, change);
    }
    async runPass() {
        const at = this.clock.now();
        const passId = ++this.passId;
        const events = this.pendingEventIds.splice(0);
        const observations = this.pendingObservationOutcomes.splice(0);
        const admissions = [];
        const waits = [];
        const invalidatedWaits = [];
        const failures = [];
        const skippedInPass = new Set();
        let environment;
        try {
            environment = await this.observeEnvironment();
        }
        catch (error) {
            // An unreadable observation never authorizes admission; keep existing state and waits.
            const failed = {
                passId,
                at,
                events,
                observations,
                admissions,
                waits,
                invalidatedWaits,
                failures: [
                    {
                        assignmentId: '',
                        code: 'OBSERVATION_UNAVAILABLE',
                        message: error instanceof Error ? error.message : String(error),
                        retryable: true,
                        uncertain: false,
                    },
                ],
                capacity: { repositories: {}, trees: {} },
            };
            this.lastPassResult = failed;
            return failed;
        }
        if (this.disposed) {
            return {
                passId,
                at,
                events,
                observations,
                admissions,
                waits,
                invalidatedWaits,
                failures,
                capacity: computeSchedulingCapacity(this.current, environment, this.capacityOptions()),
            };
        }
        if (environment.observations !== undefined && environment.observations.length > 0) {
            observations.push(...this.applyObservationsInternal(environment.observations, at));
        }
        for (;;) {
            const capacity = computeSchedulingCapacity(this.current, environment, this.capacityOptions());
            const invalid = this.reconcileWaits(environment, capacity);
            if (invalid.length > 0) {
                invalidatedWaits.push(...invalid);
                continue;
            }
            const candidates = this.orderedCandidates(at).filter((candidate) => !skippedInPass.has(executionLaneKey(candidate.execution.executionId, candidate.lane.id)));
            let selected;
            for (const candidate of candidates) {
                const decision = evaluateCandidate(candidate.lane, candidate.execution, this.current, environment, capacity);
                if (decision.admissible) {
                    selected = { execution: candidate.execution, lane: candidate.lane, decision };
                    break;
                }
            }
            if (selected === undefined)
                break;
            this.lastServed.set(selected.execution.executionId, ++this.fairnessSequence);
            const attempt = this.beginAssignment(selected.execution, selected.lane, selected.decision, at, failures);
            if (attempt === undefined) {
                skippedInPass.add(executionLaneKey(selected.execution.executionId, selected.lane.id));
                continue;
            }
            admissions.push(attempt);
        }
        // A wait may have become stale while selections consumed remaining capacity.
        const finalCapacity = computeSchedulingCapacity(this.current, environment, this.capacityOptions());
        const lateInvalid = this.reconcileWaits(environment, finalCapacity);
        invalidatedWaits.push(...lateInvalid);
        waits.push(...this.updateWaits(environment, this.clock.now(), this.capacityOptions()));
        const capacity = computeSchedulingCapacity(this.current, environment, this.capacityOptions());
        const result = {
            passId,
            at,
            events,
            observations,
            admissions,
            waits,
            invalidatedWaits,
            failures,
            capacity,
        };
        this.lastPassResult = result;
        return result;
    }
    capacityOptions() {
        return this.repositoryId === undefined ? {} : { repositoryId: this.repositoryId };
    }
    executionActive(execution) {
        if (this.repositoryId !== undefined && repositoryOf(execution) !== this.repositoryId)
            return false;
        if (this.current.stopped[execution.executionId] !== undefined)
            return false;
        if (execution.state === 'stopping' ||
            execution.state === 'stopped' ||
            execution.state === 'completed' ||
            execution.state === 'failed') {
            return false;
        }
        const authorization = this.current.authorizations[execution.authorizationId];
        if (authorization === undefined)
            return false;
        if (authorization.scopeRevision !== execution.scopeRevision)
            return false;
        if (authorization.rootSessionId !== execution.rootSessionId)
            return false;
        if (authorization.generation !== execution.generation)
            return false;
        return true;
    }
    orderedCandidates(now) {
        const byExecution = new Map();
        for (const execution of Object.values(this.current.executions)) {
            if (!this.executionActive(execution))
                continue;
            const entries = [];
            execution.lanes.forEach((lane, order) => {
                if (lane.state !== 'planned' && lane.state !== 'ready' && lane.state !== 'capacity_wait')
                    return;
                if (lane.kind === 'lead')
                    return;
                if (activeAttemptForLane(this.current, execution.executionId, lane.id) !== undefined)
                    return;
                const backoff = this.retryAfter.get(executionLaneKey(execution.executionId, lane.id));
                if (backoff !== undefined && backoff > now)
                    return;
                entries.push({ execution, lane, order });
            });
            if (entries.length === 0)
                continue;
            const unlocks = this.downstreamCounts(execution);
            const waitingSince = (lane) => lane.capacityWait?.firstWaitingAt ??
                this.current.waits[capacityWaitKey(execution.executionId, lane.id)]?.firstWaitingAt ??
                Number.POSITIVE_INFINITY;
            entries.sort((left, right) => {
                const leftLane = left.lane;
                const rightLane = right.lane;
                const priority = (rightLane.priority ?? 0) - (leftLane.priority ?? 0);
                if (priority !== 0)
                    return priority;
                const leftUnlocks = leftLane.unlocks ?? unlocks.get(left.lane.id) ?? 0;
                const rightUnlocks = rightLane.unlocks ?? unlocks.get(right.lane.id) ?? 0;
                if (leftUnlocks !== rightUnlocks)
                    return rightUnlocks - leftUnlocks;
                const wait = waitingSince(left.lane) - waitingSince(right.lane);
                if (Number.isFinite(wait) && wait !== 0)
                    return wait;
                if (Number.isFinite(waitingSince(left.lane)) !== Number.isFinite(waitingSince(right.lane))) {
                    return Number.isFinite(waitingSince(left.lane)) ? -1 : 1;
                }
                return left.order - right.order;
            });
            byExecution.set(execution.executionId, entries);
        }
        const executionOrder = [...byExecution.keys()].sort((left, right) => {
            const compare = (this.lastServed.get(left) ?? 0) - (this.lastServed.get(right) ?? 0);
            return compare !== 0 ? compare : left.localeCompare(right);
        });
        const ordered = [];
        // Interleave executions by fairness, keeping each execution's lane priority.
        const queues = executionOrder.map((executionId) => [...(byExecution.get(executionId) ?? [])]);
        while (queues.some((queue) => queue.length > 0)) {
            for (const queue of queues) {
                const next = queue.shift();
                if (next !== undefined)
                    ordered.push({ execution: next.execution, lane: next.lane });
            }
        }
        return ordered;
    }
    downstreamCounts(execution) {
        const counts = new Map();
        const idsOf = (lane) => lane.child === undefined ? [lane.id] : [lane.id, lane.child.childId];
        for (const lane of execution.lanes) {
            const seen = new Set();
            const queue = idsOf(lane);
            while (queue.length > 0) {
                const currentId = queue.shift();
                if (currentId === undefined || seen.has(currentId))
                    continue;
                seen.add(currentId);
                for (const other of execution.lanes) {
                    if (other.id === lane.id)
                        continue;
                    if (other.dependencies.includes(currentId) && other.state !== 'completed') {
                        counts.set(lane.id, (counts.get(lane.id) ?? 0) + 1);
                        for (const id of idsOf(other))
                            queue.push(id);
                    }
                }
            }
        }
        return counts;
    }
    reconcileWaits(environment, capacity) {
        const invalidated = [];
        const entries = Object.entries(this.current.waits);
        if (entries.length === 0)
            return invalidated;
        let draft;
        for (const [key, wait] of entries) {
            const execution = this.current.executions[wait.executionId];
            if (this.repositoryId !== undefined &&
                execution !== undefined &&
                repositoryOf(execution) !== this.repositoryId) {
                continue;
            }
            const verified = verifyCapacityWaitWithCapacity(wait, this.current, environment, capacity);
            if (verified.ok)
                continue;
            draft ??= cloneRegistry(this.current);
            delete draft.waits[key];
            invalidated.push(wait);
            if (execution !== undefined) {
                const lane = findLane(execution, wait.laneId);
                if (lane !== undefined && lane.state === 'capacity_wait') {
                    setLane(draft, wait.executionId, withoutWait({ ...lane, state: 'ready' }));
                }
            }
        }
        if (draft !== undefined) {
            this.commit(draft, { reason: 'capacity_wait_invalidated' });
        }
        return invalidated;
    }
    beginAssignment(execution, lane, decision, at, failures) {
        const authorization = this.current.authorizations[execution.authorizationId];
        if (authorization === undefined)
            return undefined;
        const originTurn = authorization.originTurn;
        const checkpointId = checkpointIdFor(execution.rootSessionId, originTurn);
        const parentPlanKey = lane.child?.parentPlanKey ?? (PLAN_LANE_ID.test(lane.id) ? lane.id : undefined);
        let tagInfo;
        try {
            tagInfo = assignmentTagFor({
                laneId: lane.id,
                ...(parentPlanKey === undefined ? {} : { parentPlanKey }),
                checkpointId,
            });
        }
        catch (error) {
            failures.push({
                assignmentId: `pending:${execution.executionId}:${lane.id}`,
                message: error instanceof Error ? error.message : String(error),
                retryable: false,
                uncertain: false,
            });
            return undefined;
        }
        const owner = lane.owner ?? execution.rootSessionId;
        const scope = [...lane.paths];
        let counter = 1;
        let assignmentId = `assignment:${execution.executionId}:${lane.id}:${counter}`;
        while (this.current.assignments[assignmentId] !== undefined) {
            counter += 1;
            assignmentId = `assignment:${execution.executionId}:${lane.id}:${counter}`;
        }
        const kind = decision.kind;
        const worker = decision.worker;
        const runtimeChildId = kind === 'activation' ? undefined : worker?.childId;
        const runId = kind === 'continuation' ? worker?.runId : undefined;
        const metadata = {
            assignmentId,
            executionId: execution.executionId,
            laneId: lane.id,
            tag: tagInfo.tag,
            fingerprint: lane.fingerprint,
            parentSessionId: execution.rootSessionId,
            root: decision.root,
            generation: execution.generation,
            owner,
            mode: lane.mode,
            scope,
            checkpointId,
            originTurn,
            ...(parentPlanKey === undefined ? {} : { parentPlanKey }),
            ...(runtimeChildId === undefined ? {} : { childId: runtimeChildId }),
            ...(runId === undefined ? {} : { runId }),
            ...(worker === undefined
                ? {}
                : { existingChildId: worker.childId, existingRunId: worker.runId }),
            ...(lane.child === undefined ? {} : { partitionFingerprint: lane.child.fingerprint }),
            provider: decision.provider,
        };
        const attempt = {
            assignmentId,
            executionId: execution.executionId,
            laneId: lane.id,
            kind,
            attemptState: 'intent',
            parentSessionId: execution.rootSessionId,
            ...(runtimeChildId === undefined ? {} : { childId: runtimeChildId }),
            ...(runId === undefined ? {} : { runId }),
            root: decision.root,
            fingerprint: lane.fingerprint,
            tag: tagInfo.tag,
            generation: execution.generation,
            metadata,
            owner,
            scope,
            checkpointId,
            originTurn,
            ...(parentPlanKey === undefined ? {} : { parentPlanKey }),
            ...(lane.child === undefined ? {} : { childFingerprint: lane.child.fingerprint }),
        };
        let binding;
        try {
            binding = createStandaloneBinding({
                executionId: execution.executionId,
                assignmentId,
                scopeRevision: execution.scopeRevision,
                rootSessionId: execution.rootSessionId,
                originTurn,
                checkpointId,
                laneId: lane.id,
                ...(parentPlanKey === undefined ? {} : { parentPlanKey }),
                ...(lane.child === undefined ? {} : { child: lane.child }),
                owner,
                scope,
                mode: lane.mode,
                fingerprint: lane.fingerprint,
                root: decision.root,
                generation: execution.generation,
                attemptState: 'intent',
                ...(runtimeChildId === undefined ? {} : { runtimeChildId }),
                ...(runId === undefined ? {} : { runId }),
            });
        }
        catch (error) {
            failures.push({
                assignmentId,
                message: error instanceof Error ? error.message : String(error),
                retryable: false,
                uncertain: false,
            });
            return undefined;
        }
        const draft = cloneRegistry(this.current);
        draft.assignments[assignmentId] = attempt;
        const key = capacityWaitKey(execution.executionId, lane.id);
        delete draft.waits[key];
        this.waitStartedAt.delete(key);
        this.retryAfter.delete(executionLaneKey(execution.executionId, lane.id));
        setLane(draft, execution.executionId, {
            ...withoutWait(lane),
            state: 'reserved',
        });
        this.bindings.set(binding.bindingId, binding);
        this.bindingByAssignment.set(assignmentId, binding.bindingId);
        this.commit(draft, {
            reason: 'assignment_intent',
            assignmentId,
            laneId: lane.id,
            executionId: execution.executionId,
        });
        const currentLane = findLane(this.current.executions[execution.executionId], lane.id);
        const submission = {
            attempt,
            metadata,
            binding,
            executionId: execution.executionId,
            laneId: lane.id,
            ownerSessionId: execution.rootSessionId,
            checkpointId,
            originTurn,
            kind,
            tag: tagInfo.tag,
            prompt: this.buildPrompt({
                execution,
                lane: currentLane,
                attempt,
                binding,
                kind,
                tag: tagInfo.tag,
                root: decision.root,
                ownerSessionId: execution.rootSessionId,
            }),
            root: decision.root,
            mode: lane.mode,
            scope,
            fingerprint: lane.fingerprint,
            ...(runtimeChildId === undefined ? {} : { childId: runtimeChildId }),
            ...(runId === undefined ? {} : { runId }),
            provider: decision.provider,
            ...(lane.child === undefined ? {} : { child: lane.child }),
            ...(parentPlanKey === undefined ? {} : { parentPlanKey }),
        };
        let returned;
        try {
            returned = this.submitAssignment(submission);
        }
        catch (error) {
            this.handleSubmitError(assignmentId, error, failures);
            return attempt;
        }
        if (isPromiseLike(returned)) {
            this.markSubmitted(assignmentId, at);
            Promise.resolve(returned).then((ack) => {
                this.handleSubmitAck(assignmentId, ack, failures);
            }, (error) => {
                this.handleSubmitError(assignmentId, error, failures);
            });
        }
        else {
            this.markSubmitted(assignmentId, at);
            this.handleSubmitAck(assignmentId, returned, failures);
        }
        return attempt;
    }
    markSubmitted(assignmentId, at) {
        const attempt = this.current.assignments[assignmentId];
        if (attempt === undefined)
            return;
        if (attempt.attemptState !== 'intent')
            return;
        const updated = {
            ...attempt,
            attemptState: 'submitted',
            startedAt: at,
        };
        const draft = cloneRegistry(this.current);
        draft.assignments[assignmentId] = updated;
        this.updateBindingRecord(updated);
        this.commit(draft, {
            reason: 'assignment_submitted',
            assignmentId,
            laneId: updated.laneId,
            executionId: updated.executionId,
        });
    }
    handleSubmitAck(assignmentId, ack, failures) {
        const attempt = this.current.assignments[assignmentId];
        if (attempt === undefined)
            return;
        if (attempt.attemptState !== 'intent' &&
            attempt.attemptState !== 'submitted' &&
            attempt.attemptState !== 'accepted') {
            return;
        }
        if (ack.assignmentId !== assignmentId || ack.childId === '') {
            this.handleSubmitError(assignmentId, Object.assign(new Error('the runtime acknowledgment did not match the assignment'), {
                code: 'INVALID_ACKNOWLEDGMENT',
            }), failures);
            return;
        }
        if (!ack.accepted) {
            this.handleSubmitError(assignmentId, Object.assign(new Error('the runtime did not accept the assignment'), {
                code: 'ACTIVATION_REJECTED',
                retryable: true,
            }), failures);
            return;
        }
        const now = this.clock.now();
        const childId = ack.childId;
        const runId = ack.runId ?? attempt.runId;
        const metadata = attempt.metadata === undefined
            ? undefined
            : {
                ...attempt.metadata,
                childId,
                ...(runId === undefined ? {} : { runId }),
            };
        const updated = {
            ...attempt,
            attemptState: 'accepted',
            childId,
            ...(runId === undefined ? {} : { runId }),
            ...(ack.messageId === undefined ? {} : { messageId: ack.messageId }),
            ...(ack.deliveryId === undefined ? {} : { deliveryId: ack.deliveryId }),
            acceptedAt: now,
            ...(metadata === undefined ? {} : { metadata }),
        };
        const draft = cloneRegistry(this.current);
        draft.assignments[assignmentId] = updated;
        this.updateBindingRecord(updated);
        this.commit(draft, {
            reason: 'assignment_accepted',
            assignmentId,
            laneId: updated.laneId,
            executionId: updated.executionId,
        });
    }
    handleSubmitError(assignmentId, error, failures) {
        const attempt = this.current.assignments[assignmentId];
        if (attempt === undefined)
            return;
        if (attempt.attemptState === 'failed' ||
            attempt.attemptState === 'exited' ||
            attempt.attemptState === 'confirmed') {
            return;
        }
        const detail = errorDetails(error);
        failures.push({
            assignmentId,
            ...(detail.code === undefined ? {} : { code: detail.code }),
            message: detail.message,
            retryable: detail.retryable,
            uncertain: detail.uncertain,
        });
        const now = this.clock.now();
        const updated = {
            ...attempt,
            attemptState: detail.uncertain ? 'submitted' : 'failed',
            failure: detail.message,
            ...(detail.uncertain ? {} : { endedAt: now }),
        };
        const draft = cloneRegistry(this.current);
        draft.assignments[assignmentId] = updated;
        this.updateBindingRecord(updated);
        const execution = draft.executions[updated.executionId];
        const lane = execution === undefined ? undefined : findLane(execution, updated.laneId);
        if (execution !== undefined && lane !== undefined && !detail.uncertain) {
            const key = executionLaneKey(updated.executionId, updated.laneId);
            if (detail.retryable) {
                this.retryAfter.set(key, now + RECONCILIATION_INTERVAL_MS);
                if (lane.state === 'reserved' || lane.state === 'starting' || lane.state === 'preparing') {
                    setLane(draft, updated.executionId, withoutWait({ ...lane, state: 'ready' }));
                }
            }
            else if (lane.state === 'reserved' ||
                lane.state === 'starting' ||
                lane.state === 'preparing') {
                setLane(draft, updated.executionId, withoutWait({ ...lane, state: 'failed' }));
            }
        }
        this.commit(draft, {
            reason: detail.uncertain ? 'assignment_uncertain' : 'assignment_failed',
            assignmentId,
            laneId: updated.laneId,
            executionId: updated.executionId,
        });
    }
    updateBindingRecord(attempt) {
        const key = this.bindingByAssignment.get(attempt.assignmentId);
        if (key === undefined)
            return;
        const binding = this.bindings.get(key);
        if (binding === undefined)
            return;
        this.bindings.set(key, updateBindingAttempt(binding, attempt));
    }
    applyObservationsInternal(observations, now) {
        const outcomes = [];
        for (const observation of observations) {
            const preview = matchRuntimeObservationAttempt(this.current.assignments, observation);
            const previewExecution = preview === undefined ? undefined : this.current.executions[preview.executionId];
            const previewLane = previewExecution === undefined || preview === undefined
                ? undefined
                : findLane(previewExecution, preview.laneId);
            const observed = applyRuntimeObservation(this.current.assignments, observation, {
                now,
                ...(previewLane === undefined
                    ? { laneFingerprint: '__missing_lane__' }
                    : {
                        laneFingerprint: previewLane.fingerprint,
                        ...(previewLane.worktree === undefined ? {} : { root: previewLane.worktree }),
                    }),
            });
            outcomes.push(observed.outcome);
            if (observed.updated === undefined ||
                observed.outcome.action === 'ignored' ||
                observed.outcome.action === 'rejected') {
                continue;
            }
            const updated = observed.updated;
            const draft = cloneRegistry(this.current);
            draft.assignments[updated.assignmentId] = updated;
            this.updateBindingRecord(updated);
            const execution = draft.executions[updated.executionId];
            const lane = execution === undefined ? undefined : findLane(execution, updated.laneId);
            if (execution !== undefined && lane !== undefined) {
                if (observed.outcome.action === 'confirmed') {
                    if (lane.state === 'reserved' ||
                        lane.state === 'preparing' ||
                        lane.state === 'starting') {
                        setLane(draft, updated.executionId, { ...withoutWait(lane), state: 'running' });
                    }
                }
                else if (observed.outcome.action === 'exited') {
                    if (lane.state === 'reserved' ||
                        lane.state === 'preparing' ||
                        lane.state === 'starting') {
                        setLane(draft, updated.executionId, withoutWait({ ...lane, state: 'ready' }));
                    }
                }
            }
            this.commit(draft, {
                reason: `assignment_${observed.outcome.action}`,
                assignmentId: updated.assignmentId,
                laneId: updated.laneId,
                executionId: updated.executionId,
            });
        }
        return outcomes;
    }
    updateWaits(environment, now, options) {
        const capacity = computeSchedulingCapacity(this.current, environment, options);
        const createdOrUpdated = [];
        const desired = new Set();
        for (const execution of Object.values(this.current.executions)) {
            if (!this.executionActive(execution))
                continue;
            for (const lane of execution.lanes) {
                if (lane.state !== 'planned' && lane.state !== 'ready' && lane.state !== 'capacity_wait')
                    continue;
                if (lane.kind === 'lead')
                    continue;
                if (activeAttemptForLane(this.current, execution.executionId, lane.id) !== undefined)
                    continue;
                const key = capacityWaitKey(execution.executionId, lane.id);
                const backoff = this.retryAfter.get(executionLaneKey(execution.executionId, lane.id));
                if (backoff !== undefined && backoff > now)
                    continue;
                const decision = evaluateCandidate(lane, execution, this.current, environment, capacity);
                if (decision.admissible)
                    continue;
                const blocker = decision.blocker;
                const resource = blockerResource(blocker);
                if (resource === undefined)
                    continue;
                if (blocker.reason !== 'writing' &&
                    blocker.reason !== 'runtime_child' &&
                    blocker.reason !== 'resource') {
                    continue;
                }
                const existing = this.current.waits[key];
                const firstWaitingAt = existing?.firstWaitingAt ?? this.waitStartedAt.get(key) ?? now;
                this.waitStartedAt.set(key, firstWaitingAt);
                const wait = {
                    laneId: lane.id,
                    executionId: execution.executionId,
                    scopeRevision: execution.scopeRevision,
                    ownerSessionId: execution.rootSessionId,
                    workspaceId: execution.workspaceId,
                    fingerprint: lane.fingerprint,
                    mode: lane.mode,
                    requiredResource: resource,
                    effectiveLimit: blocker.effectiveLimit,
                    occupyingReservationIds: [...blocker.occupyingIds].sort(),
                    firstWaitingAt,
                    releaseCondition: blocker.releaseCondition,
                };
                desired.add(key);
                const same = existing !== undefined &&
                    existing.laneId === wait.laneId &&
                    existing.executionId === wait.executionId &&
                    existing.scopeRevision === wait.scopeRevision &&
                    existing.ownerSessionId === wait.ownerSessionId &&
                    existing.workspaceId === wait.workspaceId &&
                    existing.fingerprint === wait.fingerprint &&
                    existing.mode === wait.mode &&
                    existing.requiredResource === wait.requiredResource &&
                    existing.effectiveLimit === wait.effectiveLimit &&
                    existing.firstWaitingAt === wait.firstWaitingAt &&
                    existing.releaseCondition === wait.releaseCondition &&
                    existing.occupyingReservationIds.length === wait.occupyingReservationIds.length &&
                    existing.occupyingReservationIds.every((id, index) => id === wait.occupyingReservationIds[index]);
                if (same &&
                    lane.state === 'capacity_wait' &&
                    lane.capacityWait?.firstWaitingAt === firstWaitingAt) {
                    continue;
                }
                const draft = cloneRegistry(this.current);
                draft.waits[key] = wait;
                setLane(draft, execution.executionId, {
                    ...lane,
                    state: 'capacity_wait',
                    capacityWait: wait,
                });
                this.commit(draft, {
                    reason: existing === undefined ? 'capacity_wait_recorded' : 'capacity_wait_refreshed',
                    laneId: lane.id,
                    executionId: execution.executionId,
                });
                createdOrUpdated.push(wait);
            }
        }
        // A lane that left the waiting set without being admitted loses its stale queue time.
        for (const key of [...this.waitStartedAt.keys()]) {
            if (desired.has(key))
                continue;
            const [executionId] = key.split('\u0000');
            if (executionId === undefined)
                continue;
            const execution = this.current.executions[executionId];
            const laneId = key.slice(executionId.length + 1);
            const lane = execution === undefined ? undefined : findLane(execution, laneId);
            if (lane === undefined || lane.state !== 'capacity_wait') {
                this.waitStartedAt.delete(key);
            }
        }
        return createdOrUpdated;
    }
}
export function resolveManagedStartTarget(query) {
    return resolveManagedStart(query);
}
/**
 * Release confirmed inactive physical lead sessions while keeping the logical
 * assignment and its obligations recoverable. A session without a confirmed
 * inactivity observation never releases a slot.
 */
export function releaseInactiveChangeLeads(input) {
    const assignments = input.state.changeLeads;
    if (assignments === undefined) {
        return { state: input.state, released: [], refused: [] };
    }
    const inactive = new Set(input.confirmedInactiveSessions);
    const inactiveAssignments = new Set(input.confirmedInactiveAssignmentIds ?? []);
    const released = [];
    const refused = [];
    const next = { ...assignments };
    for (const [change, assignment] of Object.entries(assignments)) {
        if (assignment.state !== 'active')
            continue;
        const confirmedInactive = assignment.leadSessionId !== undefined
            ? inactive.has(assignment.leadSessionId)
            : inactive.has(assignment.assignmentId) || inactiveAssignments.has(assignment.assignmentId);
        if (!confirmedInactive) {
            refused.push({
                assignmentId: assignment.assignmentId,
                reason: assignment.leadSessionId !== undefined
                    ? `lead session "${assignment.leadSessionId}" is not confirmed inactive`
                    : `assignment "${assignment.assignmentId}" has no runtime-confirmed inactive owner`,
            });
            continue;
        }
        const preserved = input.preservedObligations[assignment.assignmentId] ??
            input.preservedObligations[assignment.change];
        if (preserved === undefined) {
            refused.push({
                assignmentId: assignment.assignmentId,
                reason: 'outstanding obligations are not durably preserved',
            });
            continue;
        }
        const obligations = [...new Set([...assignment.obligations, ...preserved])];
        const updated = {
            ...assignment,
            state: 'parked',
            writing: false,
            sessionReleasedAt: input.now,
            updatedAt: input.now,
            obligations,
        };
        const copy = { ...updated };
        delete copy.leadSessionId;
        delete copy.writingCallId;
        next[change] = copy;
        released.push(next[change]);
    }
    if (released.length === 0) {
        return { state: input.state, released, refused };
    }
    return {
        state: {
            ...input.state,
            generation: input.state.generation + 1,
            changeLeads: next,
        },
        released,
        refused,
    };
}
/**
 * Single physical-owner replacement mechanism shared by Change Lead resume and
 * replacement. Same-session continuation keeps its generation; every new
 * physical owner requires an inactive predecessor, a unique session and a free
 * shared runtime slot without consuming review or assessment reserves.
 */
export function replaceChangeLeadOwner(input) {
    const assignment = input.state.changeLeads?.[input.change];
    if (assignment === undefined) {
        return {
            ok: false,
            code: 'ASSIGNMENT_NOT_FOUND',
            reason: `change "${input.change}" has no Change Lead assignment`,
        };
    }
    if (assignment.state === 'delivered' || assignment.state === 'replaced') {
        return {
            ok: false,
            code: 'ASSIGNMENT_TERMINAL',
            reason: `Change Lead assignment "${assignment.assignmentId}" is ${assignment.state}`,
            existingAssignment: assignment,
        };
    }
    if (assignment.state === 'suspended' || assignment.state === 'stopped') {
        return {
            ok: false,
            code: 'AUTHORIZATION_REQUIRED',
            reason: `Change Lead assignment "${assignment.assignmentId}" requires renewed owner authorization`,
            existingAssignment: assignment,
        };
    }
    if (input.leadSessionId.trim() === '') {
        return {
            ok: false,
            code: 'INVALID_INPUT',
            reason: 'a resumed or replacement Change Lead needs a physical lead session',
            existingAssignment: assignment,
        };
    }
    if (assignment.state === 'active' && assignment.leadSessionId === input.leadSessionId) {
        return { ok: true, state: input.state, assignment, repeated: true };
    }
    if (assignment.state === 'active') {
        const inactive = new Set(input.confirmedInactiveSessions ?? []);
        const inactiveAssignments = new Set(input.confirmedInactiveAssignmentIds ?? []);
        const confirmedInactive = assignment.leadSessionId !== undefined
            ? inactive.has(assignment.leadSessionId)
            : inactive.has(assignment.assignmentId) || inactiveAssignments.has(assignment.assignmentId);
        if (!confirmedInactive) {
            return {
                ok: false,
                code: 'SESSION_STILL_ACTIVE',
                reason: assignment.leadSessionId !== undefined
                    ? `prior lead session "${assignment.leadSessionId}" is not confirmed inactive`
                    : `assignment "${assignment.assignmentId}" has no runtime-confirmed inactive owner`,
                existingAssignment: assignment,
            };
        }
    }
    for (const other of Object.values(input.state.changeLeads ?? {})) {
        if (other.change === input.change)
            continue;
        if (other.leadSessionId === input.leadSessionId &&
            (other.state === 'active' || other.state === 'parked' || other.state === 'suspended')) {
            return {
                ok: false,
                code: 'ASSIGNMENT_CONFLICT',
                reason: `lead session "${input.leadSessionId}" already owns change "${other.change}"`,
                existingAssignment: other,
            };
        }
    }
    const writing = input.writing === true;
    const updated = {
        ...assignment,
        state: 'active',
        leadSessionId: input.leadSessionId,
        generation: assignment.generation + 1,
        writing,
        updatedAt: input.now,
    };
    const copy = { ...updated };
    delete copy.sessionReleasedAt;
    delete copy.writingCallId;
    delete copy.releasedLeadSessionId;
    const nextAssignment = copy;
    const nextState = {
        ...input.state,
        generation: input.state.generation + 1,
        changeLeads: { ...(input.state.changeLeads ?? {}), [input.change]: nextAssignment },
    };
    const capacity = computeSchedulingCapacity(nextState, input.environment ?? {});
    const owner = nextState.executions[nextAssignment.rootExecutionId];
    const treeId = owner?.rootSessionId ?? nextAssignment.rootSessionId;
    const tree = capacity.trees[treeId];
    if (input.requireRuntimeObservation === true) {
        const snapshot = input.environment?.runtime?.find((entry) => entry.treeId === treeId);
        if (snapshot === undefined ||
            typeof snapshot.limit !== 'number' ||
            !Number.isFinite(snapshot.limit) ||
            snapshot.limit < 0) {
            return {
                ok: false,
                code: 'CAPACITY_WAIT',
                reason: `managed resumption for change "${input.change}" requires an observable runtime capacity snapshot; no slot was consumed`,
                existingAssignment: assignment,
            };
        }
    }
    if (tree === undefined) {
        return {
            ok: false,
            code: 'CAPACITY_WAIT',
            reason: `managed resumption for change "${input.change}" has no observable runtime capacity tree; no slot was consumed`,
            existingAssignment: assignment,
        };
    }
    if (tree.occupied + tree.assessmentReserved + tree.reviewReserved > tree.limit) {
        return {
            ok: false,
            code: 'CAPACITY_WAIT',
            reason: `resuming change "${input.change}" needs a runtime child slot under limit ${String(tree.limit)} while preserving assessment and review reserves`,
            existingAssignment: assignment,
        };
    }
    if (writing) {
        const repository = capacity.repositories[nextAssignment.repositoryId];
        if (repository === undefined) {
            return {
                ok: false,
                code: 'CAPACITY_WAIT',
                reason: `managed resumption for change "${input.change}" has no observable repository capacity; no writing permit was granted`,
                existingAssignment: assignment,
            };
        }
        if (repository.occupied > repository.limit) {
            return {
                ok: false,
                code: 'CAPACITY_WAIT',
                reason: `reacquiring the writing permit for change "${input.change}" exceeds repository limit ${String(repository.limit)}`,
                existingAssignment: assignment,
            };
        }
    }
    return {
        ok: true,
        state: nextState,
        assignment: nextAssignment,
        repeated: false,
        previousGeneration: assignment.generation,
    };
}
/**
 * Resume a parked lead under a new physical session. Recovery never allows the
 * new session to overlap a predecessor that is not confirmed inactive.
 */
export function resumeChangeLeadSession(input) {
    const result = replaceChangeLeadOwner({
        state: input.state,
        change: input.change,
        leadSessionId: input.leadSessionId,
        ...(input.confirmedInactiveSessions === undefined
            ? {}
            : { confirmedInactiveSessions: input.confirmedInactiveSessions }),
        ...(input.confirmedInactiveAssignmentIds === undefined
            ? {}
            : { confirmedInactiveAssignmentIds: input.confirmedInactiveAssignmentIds }),
        ...(input.environment === undefined ? {} : { environment: input.environment }),
        ...(input.requireRuntimeObservation === undefined
            ? {}
            : { requireRuntimeObservation: input.requireRuntimeObservation }),
        now: input.now,
    });
    if (!result.ok)
        return result;
    return {
        ok: true,
        state: result.state,
        assignment: result.assignment,
        repeated: result.repeated,
    };
}
