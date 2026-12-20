import { resolve } from 'node:path';
import { defaultGit } from '../git.js';
import { RuntimeScheduler } from '../runtime/scheduler.js';
import { ReviewPreparationOrchestrator, } from './dependency-preparation.js';
import { startWorktreeReconciliation, WORKTREE_RECONCILIATION_INTERVAL_MS } from './preparation.js';
export class HostReviewPreparation {
    orchestrator = new ReviewPreparationOrchestrator(new RuntimeScheduler());
    scopes = new Map();
    generations = new Map();
    reconcileIntervalMs;
    reconcilers = new Map();
    constructor(options = {}) {
        this.reconcileIntervalMs = options.reconcileIntervalMs ?? WORKTREE_RECONCILIATION_INTERVAL_MS;
    }
    generationOf(workspace) {
        return this.generations.get(keyOf(workspace)) ?? 0;
    }
    async prepare(input, signal) {
        const request = this.requestFor(input);
        this.track(input);
        return this.orchestrator.prepare(request, signal);
    }
    async prewarm(input) {
        const request = this.requestFor(input);
        this.track(input);
        await this.orchestrator.prewarm(request);
    }
    invalidate(workspace, _paths) {
        const key = keyOf(workspace);
        this.generations.set(key, (this.generations.get(key) ?? 0) + 1);
        const scopeIds = this.scopes.get(key);
        this.scopes.delete(key);
        if (scopeIds === undefined)
            return false;
        let invalidated = false;
        for (const scopeId of scopeIds) {
            if (this.orchestrator.invalidate({ workspaceId: key, scopeId }))
                invalidated = true;
        }
        return invalidated;
    }
    dispose() {
        for (const stop of this.reconcilers.values())
            stop();
        this.reconcilers.clear();
        for (const workspace of [...this.scopes.keys()])
            this.invalidate(workspace);
    }
    track(input) {
        const workspace = input.workspace;
        const scopeId = input.scopeId;
        const key = keyOf(workspace);
        const scopeIds = this.scopes.get(key) ?? new Set();
        scopeIds.add(scopeId);
        this.scopes.set(key, scopeIds);
        this.startReconciliation(input);
    }
    startReconciliation(input) {
        if (!(this.reconcileIntervalMs > 0))
            return;
        const worktree = resolve(input.worktree ?? input.workspace);
        const runGit = input.runGit ?? defaultGit;
        const key = `${keyOf(input.workspace)}\u0000${worktree}\u0000${String(this.reconcileIntervalMs)}`;
        if (this.reconcilers.has(key))
            return;
        const stop = startWorktreeReconciliation(worktree, runGit, {
            intervalMs: this.reconcileIntervalMs,
        });
        this.reconcilers.set(key, stop);
    }
    requestFor(input) {
        const workspaceId = keyOf(input.workspace);
        const identity = {
            workspaceId,
            scopeId: input.scopeId,
            generation: this.generationOf(input.workspace),
            inputDigest: input.inputDigest,
        };
        return {
            identity,
            worktree: input.worktree ?? input.workspace,
            runGit: input.runGit ?? defaultGit,
            reviewScope: input.reviewScope,
            changeDigest: input.changeDigest,
            ...(input.blocks === undefined ? {} : { blocks: input.blocks }),
            ...(input.mandatoryPaths === undefined ? {} : { mandatoryPaths: input.mandatoryPaths }),
            ...(input.mandatoryEvidenceIds === undefined
                ? {}
                : { mandatoryEvidenceIds: input.mandatoryEvidenceIds }),
            verifyHistory: input.verifyHistory,
            prepareSnapshotInputs: input.prepareSnapshotInputs,
            ...(input.lookupEvidence === undefined ? {} : { lookupEvidence: input.lookupEvidence }),
            ...(input.lookupChangedFiles === undefined
                ? {}
                : { lookupChangedFiles: input.lookupChangedFiles }),
            verifyFreshness: input.verifyFreshness,
        };
    }
}
function keyOf(workspace) {
    return resolve(workspace);
}
const activeInvalidators = new Set();
export function registerHostPreparationInvalidator(invalidator) {
    activeInvalidators.add(invalidator);
    return () => {
        activeInvalidators.delete(invalidator);
    };
}
/** Mirror host watcher/tool input invalidation into every active preparation graph. */
export function invalidateHostReviewPreparation(workspace, paths) {
    for (const invalidator of activeInvalidators)
        invalidator.invalidate(workspace, paths);
}
