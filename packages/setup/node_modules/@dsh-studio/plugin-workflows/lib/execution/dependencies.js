/**
 * Dependency and write-conflict facts for continuous execution planning.
 * Prerequisites release at the earliest verified revision: a committed
 * contract can release interface consumers before producer behavior is done.
 */
import { execFileSync } from 'node:child_process';
import { newCapabilityMatches, syncedSpec } from '../merge-authorization.js';
import { normalizeBlock } from '../spec-conformance.js';
/** Whether `checkoutRevision` is `requiredRevision` or one of its descendants. */
export function revisionContains(commitParents, checkoutRevision, requiredRevision) {
    if (checkoutRevision === requiredRevision)
        return true;
    if (checkoutRevision === '' || requiredRevision === '')
        return false;
    const seen = new Set();
    const pending = [checkoutRevision];
    while (pending.length > 0) {
        const commit = pending.pop();
        if (commit === undefined || seen.has(commit))
            continue;
        seen.add(commit);
        for (const parent of commitParents?.[commit] ?? []) {
            if (parent === requiredRevision)
                return true;
            if (!seen.has(parent))
                pending.push(parent);
        }
    }
    return false;
}
function releaseConditionFor(prerequisite) {
    const revision = prerequisite.requiredRevision === undefined ? '' : `@${prerequisite.requiredRevision}`;
    return `${prerequisite.kind}:${prerequisite.targetId}${revision}`;
}
function matchingFact(facts, prerequisite) {
    return facts.find((fact) => fact.kind === prerequisite.kind && fact.targetId === prerequisite.targetId);
}
function checkoutContains(world, laneId, revision, prerequisite) {
    const checkout = world.checkouts?.[laneId];
    if (checkout === undefined) {
        return {
            code: 'CHECKOUT_UNVERIFIED',
            prerequisite,
            message: `${prerequisite.kind} for ${prerequisite.targetId} requires a verified checkout revision for ${laneId}`,
            releaseCondition: `verify checkout revision of ${laneId} contains ${revision}`,
        };
    }
    if (!revisionContains(world.commitParents, checkout, revision)) {
        return {
            code: 'REVISION_UNAVAILABLE',
            prerequisite,
            message: `${prerequisite.kind} ${prerequisite.targetId}@${revision} is not available in ${laneId} checkout ${checkout}`,
            releaseCondition: `checkout ${laneId} contains ${revision}`,
        };
    }
    return null;
}
/** Check one prerequisite against Host facts and the actual worker checkout. */
export function evaluatePrerequisite(prerequisite, world, laneId) {
    const fact = matchingFact(world.facts, prerequisite);
    if (fact === undefined) {
        return {
            code: 'PREREQUISITE_UNSATISFIED',
            prerequisite,
            message: `waiting for ${prerequisite.kind}:${prerequisite.targetId}`,
            releaseCondition: releaseConditionFor(prerequisite),
        };
    }
    if (prerequisite.kind === 'owner_decision_received') {
        if (fact.authenticated !== true) {
            return {
                code: 'OWNER_DECISION_UNAUTHENTICATED',
                prerequisite,
                message: `owner decision ${prerequisite.targetId} lacks authenticated provenance`,
                releaseCondition: `authenticated owner_decision_received:${prerequisite.targetId}`,
            };
        }
        return null;
    }
    if (prerequisite.kind === 'resource_released')
        return null;
    if (prerequisite.kind === 'change_archived' || prerequisite.kind === 'main_spec_accepted') {
        if (prerequisite.requiredRevision !== undefined &&
            fact.revision !== prerequisite.requiredRevision) {
            return {
                code: 'PREREQUISITE_REVISION_MISMATCH',
                prerequisite,
                message: `${prerequisite.kind}:${prerequisite.targetId} is at ${fact.revision ?? 'no revision'}, required ${prerequisite.requiredRevision}`,
                releaseCondition: releaseConditionFor(prerequisite),
            };
        }
        return null;
    }
    if (prerequisite.kind === 'integrated') {
        if (prerequisite.requiredRevision !== undefined &&
            fact.revision !== prerequisite.requiredRevision) {
            return {
                code: 'PREREQUISITE_REVISION_MISMATCH',
                prerequisite,
                message: `integrated ${prerequisite.targetId} at ${fact.revision ?? 'unknown revision'} does not match required ${prerequisite.requiredRevision}`,
                releaseCondition: releaseConditionFor(prerequisite),
            };
        }
        return null;
    }
    if (fact.revision === undefined) {
        return {
            code: 'PREREQUISITE_UNSATISFIED',
            prerequisite,
            message: `${prerequisite.kind}:${prerequisite.targetId} has no verified revision`,
            releaseCondition: releaseConditionFor(prerequisite),
        };
    }
    if (prerequisite.requiredRevision !== undefined &&
        fact.revision !== prerequisite.requiredRevision) {
        // Contract and implementation inputs may advance past the pinned revision;
        // the pinned revision stays available only through verified Git ancestry.
        const ancestryKinds = prerequisite.kind === 'contract_committed' || prerequisite.kind === 'implementation_ready';
        const contains = ancestryKinds &&
            world.commitParents !== undefined &&
            revisionContains(world.commitParents, fact.revision, prerequisite.requiredRevision);
        if (!contains) {
            return {
                code: 'PREREQUISITE_REVISION_MISMATCH',
                prerequisite,
                message: `${prerequisite.kind}:${prerequisite.targetId} is at ${fact.revision}, required ${prerequisite.requiredRevision}`,
                releaseCondition: releaseConditionFor(prerequisite),
            };
        }
    }
    if (prerequisite.kind === 'review_passed') {
        if (prerequisite.requiredRevision !== undefined)
            return null;
        return checkoutContains(world, laneId, fact.revision, prerequisite);
    }
    return checkoutContains(world, laneId, prerequisite.requiredRevision ?? fact.revision, prerequisite);
}
/**
 * Strongly connected lane groups, including self-loops. Only lanes that wait
 * on one another are returned; unrelated lanes stay schedulable.
 */
export function findDependencyCycles(edges) {
    const nodes = Object.keys(edges).sort();
    let index = 0;
    const indices = new Map();
    const low = new Map();
    const stack = [];
    const onStack = new Set();
    const cycles = [];
    const visit = (node) => {
        indices.set(node, index);
        low.set(node, index);
        index += 1;
        stack.push(node);
        onStack.add(node);
        for (const next of edges[node] ?? []) {
            if (!Object.hasOwn(edges, next))
                continue;
            if (!indices.has(next)) {
                visit(next);
                low.set(node, Math.min(low.get(node) ?? 0, low.get(next) ?? 0));
            }
            else if (onStack.has(next)) {
                low.set(node, Math.min(low.get(node) ?? 0, indices.get(next) ?? 0));
            }
        }
        if (low.get(node) !== indices.get(node))
            return;
        const component = [];
        while (stack.length > 0) {
            const member = stack.pop();
            if (member === undefined)
                break;
            onStack.delete(member);
            component.push(member);
            if (member === node)
                break;
        }
        component.sort();
        if (component.length > 1) {
            cycles.push(component);
        }
        else {
            const only = component[0];
            if (only !== undefined && (edges[only] ?? []).includes(only))
                cycles.push(component);
        }
    };
    for (const node of nodes) {
        if (!indices.has(node))
            visit(node);
    }
    cycles.sort((left, right) => left.join('\0').localeCompare(right.join('\0')));
    return cycles;
}
/** Evaluate a set of lanes, flagging cycles while releasing unrelated ready lanes. */
export function evaluateReadiness(lanes, world) {
    const known = new Set(lanes.map((lane) => lane.laneId));
    const edges = {};
    const evaluated = new Map();
    for (const lane of lanes) {
        edges[lane.laneId] = [];
        const satisfied = [];
        const blockers = [];
        for (const prerequisite of lane.prerequisites ?? []) {
            const blocker = evaluatePrerequisite(prerequisite, world, lane.laneId);
            if (blocker === null) {
                satisfied.push(prerequisite);
            }
            else {
                blockers.push(blocker);
                // Only an unsatisfied prerequisite keeps a dependency waiting edge;
                // an already satisfied contract cannot manufacture a false cycle.
                if (known.has(prerequisite.targetId)) {
                    edges[lane.laneId]?.push(prerequisite.targetId);
                }
            }
        }
        evaluated.set(lane.laneId, { satisfied, blockers });
    }
    const cycles = findDependencyCycles(edges);
    const cycleByLane = new Map();
    for (const cycle of cycles) {
        for (const laneId of cycle)
            cycleByLane.set(laneId, cycle);
    }
    const results = lanes.map((lane) => {
        const cycle = cycleByLane.get(lane.laneId);
        if (cycle !== undefined) {
            return {
                laneId: lane.laneId,
                ready: false,
                satisfied: [],
                blockers: [
                    {
                        code: 'DEPENDENCY_CYCLE',
                        message: `dependency cycle among ${cycle.join(', ')}`,
                        releaseCondition: `remove or satisfy one prerequisite in cycle ${cycle.join(' -> ')}`,
                    },
                ],
            };
        }
        const { satisfied, blockers } = evaluated.get(lane.laneId) ?? {
            satisfied: [],
            blockers: [],
        };
        return { laneId: lane.laneId, ready: blockers.length === 0, satisfied, blockers };
    });
    return {
        lanes: results,
        cycles,
        readyLaneIds: results.filter((result) => result.ready).map((result) => result.laneId),
    };
}
/** Normalize a repository-relative path for containment and conflict checks. */
export function normalizeRepoPath(path) {
    return path.replaceAll('\\', '/').replace(/^\.\//u, '').replace(/\/+$/u, '');
}
/** Canonical repo-relative forwardslash path, optionally naming a directory. */
export function isCanonicalRepoPath(path) {
    if (typeof path !== 'string' || path.length === 0 || path.length > 512)
        return false;
    if (path.includes('\\') || path.startsWith('/') || /^[A-Za-z]:/u.test(path))
        return false;
    if (path.includes('//'))
        return false;
    const body = path.endsWith('/') ? path.slice(0, -1) : path;
    if (body.length === 0)
        return false;
    return body.split('/').every((segment) => segment !== '' && segment !== '.' && segment !== '..');
}
/** Whether a child path is equal to or below a permitted parent path. */
export function isPathWithin(child, parent) {
    const normalizedChild = normalizeRepoPath(child);
    const normalizedParent = normalizeRepoPath(parent);
    if (normalizedChild === '' || normalizedParent === '')
        return false;
    return normalizedChild === normalizedParent || normalizedChild.startsWith(`${normalizedParent}/`);
}
export function pathsOverlap(left, right) {
    return isPathWithin(left, right) || isPathWithin(right, left);
}
/** Transitive prerequisite closure of each lane (cycle-safe). */
export function dependencyClosure(dependenciesByLane) {
    const closure = new Map();
    const visit = (laneId, path) => {
        const cached = closure.get(laneId);
        if (cached !== undefined)
            return cached;
        const result = new Set();
        for (const target of dependenciesByLane[laneId] ?? []) {
            result.add(target);
            if (path.has(target))
                continue;
            path.add(target);
            for (const nested of visit(target, path))
                result.add(nested);
            path.delete(target);
        }
        closure.set(laneId, result);
        return result;
    };
    for (const laneId of Object.keys(dependenciesByLane))
        visit(laneId, new Set());
    return closure;
}
/** Write claims that overlap either need an ordering edge or a split by ownership. */
export function analyzeWriteConflicts(claims, dependenciesByLane = {}) {
    const writers = claims.filter((claim) => claim.mode === 'write');
    const closure = dependencyClosure(dependenciesByLane);
    const ordered = [];
    const conflicts = [];
    for (let leftIndex = 0; leftIndex < writers.length; leftIndex += 1) {
        const left = writers[leftIndex];
        if (left === undefined)
            continue;
        for (let rightIndex = leftIndex + 1; rightIndex < writers.length; rightIndex += 1) {
            const right = writers[rightIndex];
            if (right === undefined)
                continue;
            const overlapping = left.paths.filter((path) => right.paths.some((other) => pathsOverlap(path, other)));
            if (overlapping.length === 0)
                continue;
            const leftDependsOnRight = closure.get(left.laneId)?.has(right.laneId) === true;
            const rightDependsOnLeft = closure.get(right.laneId)?.has(left.laneId) === true;
            if (leftDependsOnRight === rightDependsOnLeft) {
                for (const path of [...new Set(overlapping)].sort()) {
                    conflicts.push({ path, lanes: [left.laneId, right.laneId].sort() });
                }
            }
            else {
                for (const path of [...new Set(overlapping)].sort()) {
                    ordered.push({
                        before: leftDependsOnRight ? right.laneId : left.laneId,
                        after: leftDependsOnRight ? left.laneId : right.laneId,
                        path,
                    });
                }
            }
        }
    }
    return { ordered, conflicts };
}
export function findWriteConflicts(claims) {
    return analyzeWriteConflicts(claims).conflicts;
}
/** Translate an explicit change dependency into lane prerequisite facts. */
export function changePrerequisitesFor(dependency) {
    const requiredRevision = dependency.requiredRevision ?? dependency.appliedRevision;
    switch (dependency.kind) {
        case 'contract':
            return [
                {
                    kind: 'contract_committed',
                    targetId: dependency.predecessor,
                    ...(requiredRevision === undefined ? {} : { requiredRevision }),
                },
            ];
        case 'implementation':
            return [
                {
                    kind: 'implementation_ready',
                    targetId: dependency.predecessor,
                    ...(requiredRevision === undefined ? {} : { requiredRevision }),
                },
            ];
        case 'completion':
            return [
                {
                    kind: 'change_archived',
                    targetId: dependency.predecessor,
                    ...(requiredRevision === undefined ? {} : { requiredRevision }),
                },
                {
                    kind: 'main_spec_accepted',
                    targetId: dependency.predecessor,
                    ...(requiredRevision === undefined ? {} : { requiredRevision }),
                },
            ];
    }
}
function evaluateChangeSubset(changes, world, include) {
    const known = new Set(changes.map((entry) => entry.change));
    const edges = {};
    const blockers = new Map();
    const satisfied = new Map();
    for (const change of changes) {
        edges[change.change] = [];
        const changeBlockers = [];
        const changeSatisfied = [];
        for (const dependency of change.dependencies ?? []) {
            if (!include(dependency.kind))
                continue;
            for (const prerequisite of changePrerequisitesFor(dependency)) {
                const blocker = evaluatePrerequisite(prerequisite, world, change.change);
                if (blocker === null) {
                    changeSatisfied.push(prerequisite);
                }
                else {
                    changeBlockers.push(blocker);
                    if (known.has(dependency.predecessor)) {
                        edges[change.change]?.push(dependency.predecessor);
                    }
                }
            }
        }
        blockers.set(change.change, changeBlockers);
        satisfied.set(change.change, changeSatisfied);
    }
    const cycles = findDependencyCycles(edges);
    const cycleMembers = new Set();
    for (const cycle of cycles)
        for (const member of cycle)
            cycleMembers.add(member);
    return { blockers, satisfied, cycles, cycleMembers };
}
/**
 * Evaluate change-level contract, implementation and completion prerequisites.
 * Implementation waits only for contract/implementation inputs; completion
 * additionally waits for the predecessor's verified archive and accepted main
 * specification. Missing predecessors and cycles affect only their consumers.
 */
export function evaluateChangeDependencies(input) {
    const implementation = evaluateChangeSubset(input.changes, input.world, (kind) => kind === 'contract' || kind === 'implementation');
    const completion = evaluateChangeSubset(input.changes, input.world, () => true);
    const known = new Set(input.changes.map((entry) => entry.change));
    const missing = [];
    const seenMissing = new Set();
    for (const change of input.changes) {
        for (const dependency of change.dependencies ?? []) {
            if (known.has(dependency.predecessor))
                continue;
            const key = `${change.change}\u0000${dependency.predecessor}\u0000${dependency.kind}`;
            if (seenMissing.has(key))
                continue;
            seenMissing.add(key);
            missing.push({
                change: change.change,
                predecessor: dependency.predecessor,
                kind: dependency.kind,
            });
        }
    }
    const changes = input.changes
        .map((entry) => {
        const implementationBlockers = implementation.blockers.get(entry.change) ?? [];
        const completionBlockers = completion.blockers.get(entry.change) ?? [];
        const implementationCycle = implementation.cycleMembers.has(entry.change);
        const completionCycle = completion.cycleMembers.has(entry.change);
        const implementationReady = !implementationCycle && implementationBlockers.length === 0;
        const completionReady = !completionCycle && completionBlockers.length === 0;
        const deferredOperations = [];
        if (!implementationReady)
            deferredOperations.push('implementation');
        if (!completionReady)
            deferredOperations.push('completion');
        return {
            change: entry.change,
            ready: implementationReady,
            implementationReady,
            completionReady,
            satisfied: [...new Set(completion.satisfied.get(entry.change) ?? [])],
            blockers: [...implementationBlockers, ...completionBlockers],
            deferredOperations,
        };
    })
        .sort((left, right) => left.change.localeCompare(right.change));
    const cycleKeys = new Set();
    const cycles = [];
    for (const cycle of [...implementation.cycles, ...completion.cycles]) {
        const key = cycle.join('\u0000');
        if (cycleKeys.has(key))
            continue;
        cycleKeys.add(key);
        cycles.push(cycle);
    }
    return {
        changes,
        cycles,
        readyChangeIds: changes
            .filter((entry) => entry.implementationReady)
            .map((entry) => entry.change),
        completionReadyChangeIds: changes
            .filter((entry) => entry.completionReady)
            .map((entry) => entry.change),
        missingPredecessors: missing,
    };
}
/**
 * Reconsider tracked consumers when a parent revision moves. A changed parent
 * input affects only consumers pinned to the prior revision; independent work
 * and consumers already pinned to the new revision retain their evidence.
 */
export function reconcileDependentInputs(input) {
    const updatesByChange = new Map();
    for (const update of input.updates) {
        if (update.previousRevision === update.newRevision)
            continue;
        const list = updatesByChange.get(update.change) ?? [];
        list.push(update);
        updatesByChange.set(update.change, list);
    }
    const follow = (updates, start) => {
        const byPrevious = new Map();
        for (const update of updates) {
            const list = byPrevious.get(update.previousRevision) ?? [];
            list.push(update);
            byPrevious.set(update.previousRevision, list);
        }
        if (!byPrevious.has(start))
            return undefined;
        const visited = new Set([start]);
        const used = new Set();
        const pending = [start];
        while (pending.length > 0) {
            const current = pending.pop();
            if (current === undefined)
                continue;
            for (const update of byPrevious.get(current) ?? []) {
                if (used.has(update))
                    continue;
                used.add(update);
                if (!visited.has(update.newRevision)) {
                    visited.add(update.newRevision);
                    pending.push(update.newRevision);
                }
            }
        }
        return used.size > 0 ? updates.filter((update) => used.has(update)) : undefined;
    };
    const affectedPathsOf = (updates, inputPaths, filter) => {
        const known = updates.every((update) => update.changedPaths !== undefined);
        const changed = updates.flatMap((update) => update.changedPaths ?? []);
        if (filter && known && inputPaths !== undefined) {
            return {
                known,
                paths: changed
                    .filter((path) => inputPaths.some((inputPath) => pathsOverlap(path, inputPath)))
                    .sort(),
            };
        }
        return { known, paths: [...new Set(changed)].sort() };
    };
    const affected = [];
    const unaffected = [];
    const alreadyReconciled = [];
    for (const tracked of input.tracked) {
        const updates = updatesByChange.get(tracked.predecessor);
        if (updates === undefined || updates.length === 0) {
            unaffected.push(tracked.consumer);
            continue;
        }
        const tips = updates.filter((update) => !updates.some((other) => other.previousRevision === update.newRevision &&
            other.newRevision !== update.newRevision));
        const currentRevision = (tips.at(-1) ?? updates.at(-1))?.newRevision;
        if (currentRevision === undefined) {
            unaffected.push(tracked.consumer);
            continue;
        }
        if (tracked.pinnedRevision === currentRevision) {
            alreadyReconciled.push(tracked.consumer);
            continue;
        }
        const chain = tracked.pinnedRevision === undefined ? updates : follow(updates, tracked.pinnedRevision);
        const complete = chain !== undefined &&
            (tracked.pinnedRevision === undefined ||
                chain.some((update) => update.newRevision === currentRevision));
        if (!complete) {
            const observed = affectedPathsOf(updates, tracked.inputPaths, false);
            affected.push({
                consumer: tracked.consumer,
                predecessor: tracked.predecessor,
                kind: tracked.kind,
                previousRevision: tracked.pinnedRevision ?? updates[0]?.previousRevision ?? '',
                newRevision: currentRevision,
                affectedPaths: observed.paths,
                requiresReconciliation: true,
                requiresFreshVerification: true,
            });
            continue;
        }
        const aggregated = affectedPathsOf(chain, tracked.inputPaths, true);
        if (aggregated.known && tracked.inputPaths !== undefined && aggregated.paths.length === 0) {
            unaffected.push(tracked.consumer);
            continue;
        }
        affected.push({
            consumer: tracked.consumer,
            predecessor: tracked.predecessor,
            kind: tracked.kind,
            previousRevision: tracked.pinnedRevision ?? updates[0]?.previousRevision ?? '',
            newRevision: currentRevision,
            affectedPaths: aggregated.paths,
            requiresReconciliation: true,
            requiresFreshVerification: true,
        });
    }
    const affectedConsumers = new Set(affected.map((entry) => entry.consumer));
    return {
        affected: affected.sort((left, right) => left.consumer.localeCompare(right.consumer) ||
            left.predecessor.localeCompare(right.predecessor)),
        unaffected: [...new Set(unaffected)]
            .filter((consumer) => !affectedConsumers.has(consumer))
            .sort(),
        alreadyReconciled: [...new Set(alreadyReconciled)]
            .filter((consumer) => !affectedConsumers.has(consumer))
            .sort(),
    };
}
function gitText(cwd, args) {
    try {
        return execFileSync('git', [...args], {
            cwd,
            encoding: 'utf8',
            stdio: ['ignore', 'pipe', 'ignore'],
            windowsHide: true,
            timeout: 5_000,
        }).trim();
    }
    catch {
        return undefined;
    }
}
function gitOutput(cwd, args) {
    try {
        return execFileSync('git', [...args], {
            cwd,
            encoding: 'utf8',
            stdio: ['ignore', 'pipe', 'ignore'],
            windowsHide: true,
            timeout: 5_000,
            maxBuffer: 16 * 1024 * 1024,
        });
    }
    catch {
        return undefined;
    }
}
function gitIsAncestor(cwd, ancestor, descendant) {
    if (ancestor === descendant)
        return true;
    if (cwd === '' || ancestor === '' || descendant === '')
        return false;
    try {
        execFileSync('git', ['merge-base', '--is-ancestor', ancestor, descendant], {
            cwd,
            stdio: 'ignore',
            windowsHide: true,
            timeout: 5_000,
        });
        return true;
    }
    catch {
        return false;
    }
}
function parentFactRevision(kind, delivery) {
    if (kind === 'contract')
        return delivery.contractRevision;
    if (kind === 'completion')
        return delivery.archivedRevision;
    return delivery.implementationRevision ?? delivery.mergedRevision;
}
/** Verified Git ancestry edges for dependency facts and observed checkouts. */
export function verifiedDependencyCommitParents(state, checkouts) {
    const parents = {};
    const add = (child, parent) => {
        if (child === parent)
            return;
        parents[child] = [...new Set([...(parents[child] ?? []), parent])];
    };
    for (const dependency of Object.values(state.changeDependencies ?? {})) {
        const parent = state.changeLeads?.[dependency.predecessor];
        if (parent === undefined)
            continue;
        const actual = parentFactRevision(dependency.kind, parent.delivery);
        const pinned = dependency.requiredRevision ?? dependency.appliedRevision ?? actual;
        if (actual === undefined || pinned === undefined)
            continue;
        const cwd = parent.canonicalWorkspace;
        if (actual !== pinned && gitIsAncestor(cwd, pinned, actual))
            add(actual, pinned);
        const checkout = checkouts[dependency.change];
        if (checkout !== undefined && checkout !== pinned && gitIsAncestor(cwd, pinned, checkout)) {
            add(checkout, pinned);
        }
    }
    return parents;
}
/**
 * The accepted main-spec revision of one parent change, derived from the
 * actual Git archive transition and synchronized main specs, never from a
 * declared delivery milestone or prepared batch result.
 */
export function acceptedMainSpecRevision(state, lead) {
    void state;
    const archivedRevision = lead.delivery.archivedRevision;
    if (archivedRevision === undefined)
        return undefined;
    const workspace = lead.canonicalWorkspace;
    if (workspace === '')
        return undefined;
    const revision = gitText(workspace, [
        'rev-parse',
        '--verify',
        '--quiet',
        `${archivedRevision}^{commit}`,
    ]);
    if (revision === undefined || revision === '')
        return undefined;
    const lineage = gitText(workspace, ['rev-list', '--parents', '-n', '1', revision]);
    if (lineage === undefined)
        return undefined;
    const parts = lineage.split(/\s+/u);
    if (parts.length !== 2)
        return undefined;
    const reviewed = parts[1];
    if (reviewed === undefined || reviewed === '')
        return undefined;
    const diffRaw = gitOutput(workspace, [
        'diff',
        '--name-status',
        '-z',
        '--no-renames',
        reviewed,
        revision,
    ]);
    if (diffRaw === undefined)
        return undefined;
    const tokens = diffRaw.split('\0');
    const changes = [];
    for (let index = 0; index < tokens.length; index += 1) {
        const status = tokens[index] ?? '';
        if (status === '')
            continue;
        const path = tokens[index + 1] ?? '';
        if (path === '')
            return undefined;
        changes.push({ status: status[0] ?? '', path });
        index += 1;
    }
    const active = `openspec/changes/${lead.change}/`;
    const archivedPattern = new RegExp(`^openspec/changes/archive/(\\d{4}-\\d{2}-\\d{2}-${lead.change})/`, 'u');
    let archiveRoot;
    const changedSpecs = new Set();
    for (const change of changes) {
        if (change.status === 'R' || change.status === 'C')
            return undefined;
        if (change.path.startsWith(active)) {
            if (change.status !== 'D')
                return undefined;
            continue;
        }
        const archived = change.path.match(archivedPattern);
        if (archived !== null) {
            const root = `openspec/changes/archive/${archived[1] ?? ''}`;
            if (archiveRoot !== undefined && archiveRoot !== root)
                return undefined;
            archiveRoot = root;
            if (change.status !== 'A')
                return undefined;
            continue;
        }
        if (change.path.startsWith('openspec/specs/')) {
            changedSpecs.add(change.path);
            continue;
        }
        return undefined;
    }
    if (archiveRoot === undefined)
        return undefined;
    const remainingActive = gitText(workspace, [
        'ls-tree',
        '-r',
        '--name-only',
        revision,
        '--',
        active,
    ]);
    if (remainingActive === undefined || remainingActive !== '')
        return undefined;
    const archivedDir = gitText(workspace, [
        'ls-tree',
        '-r',
        '--name-only',
        revision,
        '--',
        archiveRoot,
    ]);
    if (archivedDir === undefined || archivedDir === '')
        return undefined;
    // The archived tree must be the reviewed active change, path for path and
    // blob for blob; an extra unsynchronized file makes the archive unverified.
    const reviewedTree = gitOutput(workspace, [
        'ls-tree',
        '-r',
        '-z',
        '--format=%(objectname) %(path)',
        reviewed,
        '--',
        active,
    ]);
    const archivedTree = gitOutput(workspace, [
        'ls-tree',
        '-r',
        '-z',
        '--format=%(objectname) %(path)',
        revision,
        '--',
        archiveRoot,
    ]);
    if (reviewedTree === undefined || archivedTree === undefined)
        return undefined;
    const reviewedBlobs = new Map();
    for (const entry of reviewedTree.split('\0').filter((line) => line !== '')) {
        const separator = entry.indexOf(' ');
        if (separator <= 0)
            return undefined;
        reviewedBlobs.set(entry.slice(separator + 1), entry.slice(0, separator));
    }
    const archivedBlobs = new Map();
    for (const entry of archivedTree.split('\0').filter((line) => line !== '')) {
        const separator = entry.indexOf(' ');
        if (separator <= 0)
            return undefined;
        const path = entry.slice(separator + 1);
        if (!path.startsWith(`${archiveRoot}/`))
            return undefined;
        const relative = path.slice(`${archiveRoot}/`.length);
        if (archivedBlobs.has(relative))
            return undefined;
        archivedBlobs.set(relative, entry.slice(0, separator));
    }
    if (reviewedBlobs.size !== archivedBlobs.size)
        return undefined;
    for (const [path, blob] of reviewedBlobs) {
        const relative = path.slice(active.length);
        if (archivedBlobs.get(relative) !== blob)
            return undefined;
    }
    const deltaRaw = gitOutput(workspace, [
        'ls-tree',
        '-r',
        '-z',
        '--name-only',
        reviewed,
        '--',
        `${active}specs`,
    ]);
    if (deltaRaw === undefined)
        return undefined;
    const expectedSpecs = new Set();
    for (const path of deltaRaw.split('\0').filter((entry) => entry !== '')) {
        const match = /^specs\/([a-z0-9][a-z0-9-]*)\/spec\.md$/u.exec(path.slice(active.length));
        if (match === null)
            continue;
        const capability = match[1] ?? '';
        const delta = gitOutput(workspace, ['show', `${reviewed}:${path}`]);
        if (delta === undefined)
            return undefined;
        const target = `openspec/specs/${capability}/spec.md`;
        const before = gitOutput(workspace, ['show', `${reviewed}:${target}`]);
        const after = gitOutput(workspace, ['show', `${revision}:${target}`]);
        if (before !== undefined) {
            const expected = syncedSpec(before, delta);
            if (expected === undefined || after === undefined)
                return undefined;
            const expectedNormalized = normalizeBlock(expected);
            const actualNormalized = normalizeBlock(after);
            if (actualNormalized !== expectedNormalized)
                return undefined;
            if (actualNormalized !== normalizeBlock(before))
                expectedSpecs.add(target);
        }
        else {
            if (after === undefined || !newCapabilityMatches(delta, after))
                return undefined;
            expectedSpecs.add(target);
        }
    }
    for (const path of changedSpecs) {
        if (!expectedSpecs.has(path))
            return undefined;
    }
    return revision;
}
/**
 * Completion blockers for every change with explicit dependencies, computed
 * from the persisted delivery facts and observed checkouts.
 */
export function changeDependencyBlockers(state) {
    const dependencies = Object.values(state.changeDependencies ?? {});
    if (dependencies.length === 0)
        return {};
    const facts = [];
    for (const lead of Object.values(state.changeLeads ?? {})) {
        const delivery = lead.delivery;
        const contractRevision = delivery.contractRevision;
        if (contractRevision !== undefined) {
            facts.push({ kind: 'contract_committed', targetId: lead.change, revision: contractRevision });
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
            facts.push({ kind: 'integrated', targetId: lead.change, revision: delivery.mergedRevision });
        }
        if (delivery.verificationRevision !== undefined) {
            facts.push({
                kind: 'review_passed',
                targetId: lead.change,
                revision: delivery.verificationRevision,
            });
        }
    }
    const checkouts = {};
    for (const lead of Object.values(state.changeLeads ?? {})) {
        const observed = gitText(lead.canonicalWorkspace, ['rev-parse', 'HEAD']);
        if (observed !== undefined && observed !== '')
            checkouts[lead.change] = observed;
    }
    const names = [...new Set(dependencies.flatMap((entry) => [entry.change, entry.predecessor]))];
    const commitParents = verifiedDependencyCommitParents(state, checkouts);
    const report = evaluateChangeDependencies({
        changes: names.map((change) => ({
            change,
            dependencies: dependencies.filter((entry) => entry.change === change),
        })),
        world: {
            facts,
            checkouts,
            ...(Object.keys(commitParents).length === 0 ? {} : { commitParents }),
        },
    });
    const blockers = {};
    for (const entry of report.changes) {
        if (entry.completionReady)
            continue;
        blockers[entry.change] =
            entry.blockers[0]?.message ?? 'completion dependency prerequisite unsatisfied';
    }
    return blockers;
}
