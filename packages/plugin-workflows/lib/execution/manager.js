import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { managedCompletionRefusal } from '../gates.js';
import { buildCheckpointCoverage, } from '../parity.js';
import { EMPTY_EXECUTION_REGISTRY, } from './contracts.js';
import { projectExecutionStatus } from './projection.js';
import { executionCoordinationPaths } from './registry.js';
import { createInMemoryExecutionService, } from './scope.js';
const STATE_VERSION = 1;
const STATE_DOMAIN = 'workflows/execution-state/v1';
const STATE_FILE = 'workflows-state.json';
/**
 * Multi-workspace Host adapter around the execution service. Persists the
 * authenticated registry per Git common directory, exposes the
 * goal-continuity managed-checkpoint hooks and supplies the read-only
 * projection source.
 */
export class ContinuousExecutionManager {
    config;
    enabled;
    options;
    runtimes = new Map();
    disposed = false;
    onExecution;
    constructor(options) {
        this.options = options;
        this.config = options.config;
        this.enabled = options.config.enabled;
        this.onExecution = options.onAdmit;
    }
    runtimeFor(workspace) {
        const existing = this.runtimes.get(workspace);
        if (existing !== undefined)
            return existing;
        const runtime = {
            workspace,
            latest: EMPTY_EXECUTION_REGISTRY,
        };
        const inner = createInMemoryExecutionService({
            config: this.options.config,
            resolver: this.options.resolver,
            ...(this.options.now === undefined ? {} : { now: this.options.now }),
            hooks: {
                persist: async (state) => {
                    runtime.latest = state;
                    await this.enqueueWrite(runtime, state);
                },
                admit: async (summary) => {
                    await this.onExecution?.(summary);
                },
                onStop: async (result) => {
                    await this.options.onStop?.(result);
                },
            },
        });
        runtime.inner = inner;
        runtime.writeQueue = Promise.resolve();
        runtime.ready = this.loadState(runtime);
        this.runtimes.set(workspace, runtime);
        return runtime;
    }
    async coordinationFile(runtime) {
        if (runtime.stateFile !== undefined)
            return runtime.stateFile;
        let directory;
        try {
            directory = (await executionCoordinationPaths(runtime.workspace)).directory;
        }
        catch {
            directory = join(runtime.workspace, '.dsh', 'workflows', 'execution');
        }
        runtime.stateFile = join(directory, STATE_FILE);
        return runtime.stateFile;
    }
    async loadState(runtime) {
        try {
            const file = await this.coordinationFile(runtime);
            const raw = JSON.parse(await readFile(file, 'utf8'));
            if (typeof raw !== 'object' || raw === null)
                return;
            const stored = raw;
            if (stored.version !== STATE_VERSION ||
                typeof stored.state !== 'object' ||
                stored.state === null)
                return;
            const state = stored.state;
            if (state.version !== 1)
                return;
            const signer = await this.options.auth?.();
            if (signer !== undefined && !signer.verify(STATE_DOMAIN, state, stored.signature))
                return;
            runtime.inner.restoreState(state);
            runtime.latest = state;
        }
        catch {
            // Missing or unreadable state is recovered conservatively from the registry path.
        }
    }
    enqueueWrite(runtime, state) {
        const run = runtime.writeQueue.then(async () => {
            const file = await this.coordinationFile(runtime);
            const signer = await this.options.auth?.();
            const envelope = {
                version: STATE_VERSION,
                state,
                ...(signer === undefined ? {} : { signature: signer.sign(STATE_DOMAIN, state) }),
            };
            await mkdir(dirname(file), { recursive: true, mode: 0o700 });
            const temporary = `${file}.${String(process.pid)}-${String(Date.now())}.tmp`;
            await writeFile(temporary, `${JSON.stringify(envelope)}\n`, 'utf8');
            await rename(temporary, file);
        });
        runtime.writeQueue = run.catch(() => undefined);
        return run;
    }
    async instanceFor(workspace) {
        const runtime = this.runtimeFor(workspace);
        await runtime.ready;
        return runtime;
    }
    allRuntimes() {
        return [...this.runtimes.values()];
    }
    async recordOwnerEvent(event) {
        const runtime = await this.instanceFor(event.workspaceId);
        return runtime.inner.recordOwnerEvent(event);
    }
    async begin(caller, input) {
        const runtime = await this.instanceFor(caller.workspace);
        return runtime.inner.begin(caller, input);
    }
    async status(caller, input) {
        const runtime = await this.instanceFor(caller.workspace);
        return runtime.inner.status(caller, input);
    }
    async stop(caller, input) {
        const runtime = await this.instanceFor(caller.workspace);
        return runtime.inner.stop(caller, input);
    }
    async recordMilestone(executionId, kind, observedAt) {
        for (const runtime of this.allRuntimes()) {
            await runtime.ready;
            if (runtime.latest.executions[executionId] === undefined)
                continue;
            const method = runtime.inner.recordMilestone;
            if (method === undefined)
                throw new Error('execution milestone recording is unavailable');
            return method.call(runtime.inner, executionId, kind, observedAt);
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
    async dispose() {
        this.disposed = true;
        for (const runtime of this.allRuntimes()) {
            await runtime.ready;
            runtime.inner.dispose();
            await runtime.writeQueue;
        }
    }
    get isDisposed() {
        return this.disposed;
    }
    async snapshotState(workspace) {
        const runtime = await this.instanceFor(workspace);
        return runtime.latest;
    }
    async projection(workspace, now) {
        const runtime = await this.instanceFor(workspace);
        return projectExecutionStatus(runtime.latest, {
            workspaceId: workspace,
            now: now ?? this.options.now?.() ?? Date.now(),
        });
    }
    async notifyMilestone(kind) {
        for (const runtime of this.allRuntimes()) {
            await runtime.ready;
            const active = Object.values(runtime.latest.executions).filter((summary) => summary.state === 'planning' ||
                summary.state === 'running' ||
                summary.state === 'recovering' ||
                summary.state === 'blocked');
            for (const summary of active) {
                await this.recordMilestone(summary.executionId, kind);
            }
        }
    }
    summaryFor(runtime, sessionId) {
        const candidates = Object.values(runtime.latest.executions)
            .filter((summary) => summary.rootSessionId === sessionId &&
            summary.state !== 'stopped' &&
            summary.state !== 'completed' &&
            summary.state !== 'failed')
            .sort((left, right) => right.generation - left.generation);
        return candidates[0];
    }
    liveLanes(runtime, summary) {
        const laneIndex = new Map(summary.lanes.map((lane) => [lane.id, lane]));
        const attempts = Object.values(runtime.latest.assignments).filter((attempt) => attempt.executionId === summary.executionId &&
            (attempt.attemptState === 'confirmed' || attempt.attemptState === 'accepted'));
        const live = [];
        for (const attempt of attempts) {
            const lane = laneIndex.get(attempt.laneId);
            if (lane === undefined)
                continue;
            const confirmedAt = attempt.confirmedAt ?? attempt.startedAt ?? 0;
            live.push({
                laneId: lane.id,
                assignmentId: attempt.assignmentId,
                fingerprint: lane.fingerprint,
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
            });
        }
        return live;
    }
    queuedLanes(runtime, summary) {
        const laneIndex = new Map(summary.lanes.map((lane) => [lane.id, lane]));
        return Object.values(runtime.latest.waits)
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
    obligations(summary) {
        const obligations = [];
        for (const outcome of summary.outcomes) {
            const done = summary.lanes.filter((lane) => lane.state === 'completed').length;
            obligations.push({
                id: outcome.id,
                kind: 'outcome',
                state: summary.units.length > 0 && done >= summary.units.length ? 'completed' : 'pending',
                verified: done >= summary.units.length,
            });
        }
        for (const lane of summary.lanes) {
            if (lane.state === 'completed' || lane.state === 'cancelled')
                continue;
            obligations.push({
                id: lane.id,
                kind: 'assignment',
                state: lane.state,
                fingerprint: lane.fingerprint,
            });
        }
        return obligations;
    }
    snapshotFor(runtime, summary, now) {
        const live = this.liveLanes(runtime, summary);
        const queued = this.queuedLanes(runtime, summary);
        const obligations = this.obligations(summary);
        const liveIds = new Set(live.map((lane) => lane.laneId));
        const queuedIds = new Set(queued.map((lane) => lane.laneId));
        const remaining = obligations.filter((item) => !liveIds.has(item.id) && !queuedIds.has(item.id));
        return {
            executionId: summary.executionId,
            authorizationId: summary.authorizationId,
            rootSessionId: summary.rootSessionId,
            workspaceId: summary.workspaceId,
            repositoryId: summary.repositoryId,
            scopeRevision: summary.scopeRevision,
            generation: summary.generation,
            cancellationGeneration: summary.cancellationGeneration,
            snapshotGeneration: runtime.latest.generation,
            writingLimit: summary.writingLimit,
            runtimeLimit: 8,
            live,
            queued,
            remaining,
            inventory: obligations,
            state: 'current',
            now,
        };
    }
    async prepareCheckpoint(request) {
        const runtime = await this.instanceFor(request.workspace);
        const summary = this.summaryFor(runtime, request.sessionId);
        if (summary === undefined)
            return undefined;
        const snapshot = this.snapshotFor(runtime, summary, request.now);
        const { coverage } = buildCheckpointCoverage(snapshot);
        return { coverage };
    }
    async completionRefusal(request) {
        const runtime = await this.instanceFor(request.workspace);
        const summary = this.summaryFor(runtime, request.sessionId);
        if (summary === undefined)
            return undefined;
        return managedCompletionRefusal({
            linked: true,
            authorization: {
                current: true,
                generation: summary.generation,
                expectedGeneration: summary.generation,
            },
            execution: {
                state: summary.state,
                scopeRevision: summary.scopeRevision,
                scopeRevisionCurrent: summary.scopeRevision,
                canceled: summary.state === 'stopped' || summary.state === 'stopping',
            },
            completion: summary.completion,
            obligations: this.obligations(summary).map((item) => ({
                ...item,
                kind: item.kind === 'assignment' ? 'assignment' : 'outcome',
            })),
        });
    }
    async resolveLaneStart(request) {
        const runtime = await this.instanceFor(request.workspace);
        const summary = this.summaryFor(runtime, request.sessionId);
        if (summary === undefined)
            return undefined;
        const identity = request.kind === 'plan'
            ? request.change === undefined
                ? request.laneId
                : `${request.change}#${String(request.n ?? '')}`
            : request.laneId;
        const lane = summary.lanes.find((candidate) => candidate.id === identity ||
            (request.kind === 'plan' && candidate.child?.parentPlanKey === identity));
        if (lane === undefined)
            return undefined;
        const assignment = Object.values(runtime.latest.assignments).find((attempt) => attempt.executionId === summary.executionId &&
            attempt.laneId === lane.id &&
            (attempt.attemptState === 'confirmed' || attempt.attemptState === 'accepted'));
        return {
            laneKey: lane.id,
            fingerprint: lane.fingerprint,
            mode: lane.mode,
            scope: lane.paths,
            ...(lane.worktree === undefined ? {} : { root: lane.worktree }),
            ...(assignment === undefined ? {} : { assignmentId: assignment.assignmentId }),
            ...(lane.owner === undefined ? {} : { owner: lane.owner }),
        };
    }
}
export function createContinuousExecutionManager(options) {
    return new ContinuousExecutionManager(options);
}
