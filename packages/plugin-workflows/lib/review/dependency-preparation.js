import { PRIORITY } from '../runtime/contracts.js';
import { PreventiveCache, resolveCriticalPath, runDependencyGraph, } from '../runtime/run-acceleration.js';
import { RuntimeScheduler } from '../runtime/scheduler.js';
import { prepareReviewInputs } from './preparation.js';
import { ReviewContextPlanner, } from './reviewer-efficiency.js';
import { SNAPSHOT_FORMAT_VERSION, snapshotKey } from './snapshot-cache.js';
function validateRequest(request) {
    const { identity } = request;
    if (typeof identity.workspaceId !== 'string' ||
        identity.workspaceId.length === 0 ||
        typeof identity.scopeId !== 'string' ||
        identity.scopeId.length === 0 ||
        typeof identity.inputDigest !== 'string' ||
        identity.inputDigest.length === 0 ||
        !Number.isSafeInteger(identity.generation) ||
        identity.generation < 0) {
        throw new Error('Invalid preparation identity');
    }
    if (typeof request.worktree !== 'string' ||
        request.worktree.length === 0 ||
        typeof request.reviewScope !== 'string' ||
        request.reviewScope.length === 0 ||
        typeof request.changeDigest !== 'string' ||
        request.changeDigest.length === 0) {
        throw new Error('Missing mandatory review preparation input');
    }
    if (typeof request.verifyHistory !== 'function' ||
        typeof request.prepareSnapshotInputs !== 'function' ||
        typeof request.verifyFreshness !== 'function') {
        throw new Error('Missing mandatory review preparation operation');
    }
}
function samePreparation(left, right) {
    return (left.workspaceId === right.workspaceId &&
        left.scopeId === right.scopeId &&
        left.generation === right.generation &&
        left.inputDigest === right.inputDigest);
}
function preparationPriority(blocks) {
    const priorities = resolveCriticalPath({
        prepare: blocks === undefined ? {} : { blocks },
    });
    return priorities.get('prepare') ?? PRIORITY.snapshotOrDigest;
}
function stagePriority(resolved, job) {
    if (job === PRIORITY.reconciliationOrRetention)
        return job;
    return resolved < job ? resolved : job;
}
function assertMandatoryInputs(request, prepared) {
    const missing = new Set();
    for (const path of request.mandatoryPaths ?? []) {
        if (!Object.hasOwn(prepared.context.files, path))
            missing.add(path);
    }
    for (const id of request.mandatoryEvidenceIds ?? []) {
        if (!Object.hasOwn(prepared.context.evidence, id))
            missing.add(id);
    }
    if (missing.size > 0) {
        throw new Error(`Missing mandatory review input: ${[...missing].join(', ')}`);
    }
}
export class ReviewPreparationOrchestrator {
    cache;
    constructor(scheduler = new RuntimeScheduler()) {
        this.cache = new PreventiveCache(scheduler);
    }
    /** Discard shared preparation, including predictive work, for one scope. */
    invalidate(scope) {
        return this.cache.invalidate(scope);
    }
    /**
     * Low-priority predictive preparation. Never verifies freshness for a
     * consumer and never exposes prepared data, so it cannot authorize a review.
     * shortcut: an already-running prewarm cannot be preempted (only queued work
     * is promoted), upgrade if active predictive I/O must yield to close work.
     */
    async prewarm(request) {
        validateRequest(request);
        await this.cache.prewarm(request.identity, (context) => this.run(request, context));
    }
    /**
     * Ensure shared preparation at the critical-path priority and return it only
     * after captured worktree inputs and caller-provided freshness verify.
     */
    async prepare(request, signal) {
        validateRequest(request);
        signal?.throwIfAborted();
        const ready = this.cache.prepare(request.identity, (context) => this.run(request, context), preparationPriority(request.blocks));
        // consume awaits the same shared result and surfaces its failure.
        void ready.catch(() => undefined);
        return this.cache.consume(request.identity, async (captured, prepared) => {
            if (!samePreparation(captured, prepared.identity))
                return false;
            assertMandatoryInputs(request, prepared);
            if (!(await this.isFresh(request, captured, prepared, signal)))
                return false;
            return samePreparation(captured, prepared.identity);
        }, signal);
    }
    prepareInputsFor(request) {
        if (request.prepareInputs !== undefined)
            return request.prepareInputs;
        const { worktree, runGit } = request;
        return (context) => prepareReviewInputs(worktree, runGit, { signal: context.signal });
    }
    async isFresh(request, captured, prepared, signal) {
        const live = await this.prepareInputsFor(request)({
            identity: captured,
            signal: signal ?? new AbortController().signal,
            priority: PRIORITY.admissionOrPublish,
        });
        if (live.completeness !== true ||
            live.generation !== prepared.inputs.generation ||
            live.verifiedInputsDigest !== prepared.inputs.verifiedInputsDigest) {
            return false;
        }
        return (await request.verifyFreshness(captured, prepared)) === true;
    }
    async run(request, job) {
        const prepareInputs = this.prepareInputsFor(request);
        const stage = (context) => ({
            identity: request.identity,
            signal: context.signal,
            priority: stagePriority(context.priority, job.priority),
        });
        const graph = {
            history: {
                run: async (context) => {
                    const verification = await request.verifyHistory(stage(context));
                    if (verification?.verified !== true ||
                        typeof verification.revision !== 'string' ||
                        verification.revision.length === 0) {
                        throw new Error('Missing mandatory review input: history verification');
                    }
                    return verification;
                },
            },
            gitDigest: {
                run: (context) => prepareInputs(stage(context)),
            },
            evidence: {
                run: async (context) => (await request.lookupEvidence?.(stage(context))) ?? [],
            },
            changedFiles: {
                run: async (context) => (await request.lookupChangedFiles?.(stage(context))) ?? [],
            },
            snapshot: {
                run: async (context) => {
                    const snapshot = await request.prepareSnapshotInputs(stage(context));
                    if (snapshot === undefined || snapshot === null) {
                        throw new Error('Missing mandatory review input: snapshot inputs');
                    }
                    return snapshot;
                },
            },
            context: {
                dependsOn: ['evidence', 'changedFiles'],
                run: ({ inputs }) => {
                    const evidence = inputs.evidence;
                    const changedFiles = inputs.changedFiles;
                    if (evidence === undefined || changedFiles === undefined) {
                        throw new Error('Missing mandatory review input: evidence/context lookup');
                    }
                    return new ReviewContextPlanner().plan({
                        changedFiles,
                        evidence,
                        mandatoryPaths: request.mandatoryPaths ?? [],
                        mandatoryEvidenceIds: request.mandatoryEvidenceIds ?? [],
                    });
                },
            },
            prepared: {
                dependsOn: ['history', 'gitDigest', 'snapshot', 'context'],
                ...(request.blocks === undefined ? {} : { blocks: request.blocks }),
                run: ({ inputs }) => {
                    const history = inputs.history;
                    const gitDigest = inputs.gitDigest;
                    const snapshot = inputs.snapshot;
                    const context = inputs.context;
                    if (history?.verified !== true) {
                        throw new Error('Missing mandatory review input: history verification');
                    }
                    if (gitDigest === undefined || gitDigest.completeness !== true || !gitDigest.headOid) {
                        throw new Error('Missing mandatory review input: complete Git inputs');
                    }
                    if (snapshot === undefined || snapshot === null) {
                        throw new Error('Missing mandatory review input: snapshot inputs');
                    }
                    if (context === undefined) {
                        throw new Error('Missing mandatory review input: review context');
                    }
                    const snapshotKeyInput = {
                        repositoryIdentity: gitDigest.repositoryIdentity,
                        worktreeIdentity: gitDigest.worktreeIdentity,
                        reviewScope: request.reviewScope,
                        headOid: gitDigest.headOid,
                        verifiedInputsDigest: gitDigest.verifiedInputsDigest,
                        changeDigest: request.changeDigest,
                        snapshotFormatVersion: SNAPSHOT_FORMAT_VERSION,
                    };
                    return {
                        identity: request.identity,
                        history,
                        inputs: gitDigest,
                        snapshot,
                        context,
                        snapshotKeyInput,
                        snapshotKey: snapshotKey(snapshotKeyInput),
                    };
                },
            },
        };
        const results = await runDependencyGraph(graph, job.signal);
        return results.prepared;
    }
}
