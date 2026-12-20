import { Worker } from 'node:worker_threads';
export const DEFAULT_MAX_HEAVY_WORKERS = 2;
export const DEFAULT_MAX_HEAVY_QUEUE_ITEMS = 1024;
export const DEFAULT_MAX_ACTOR_QUEUE_ITEMS = 1024;
export const HEAVY_TASK_NAMES = [
    'echo',
    'sha256',
    'wait',
    'recovery/execution',
    'recovery/change-lead',
    'reconciliation/assessments',
    'adoption/verify',
    'trigger/evaluate',
    'trigger/classify-intent',
    'trigger/evaluate-intent',
    'prompt/active-runs',
    'retention/plan',
    'runtime/cold-start-replay',
    'verified-history/load',
    'projection/verify',
    'review/context',
    'review/prepare-inputs',
    'review/worktree-digest',
    'review/input-signature',
    'review/changed-inputs',
    'review/snapshot-key',
    'review/snapshot-verify',
    'evidence/verify',
    'evidence/spec-digest',
    'evidence/review-digest',
    'evidence/hash-spec-artifacts',
];
const HEAVY_TASK_NAME_SET = new Set(HEAVY_TASK_NAMES);
export function isHeavyTaskName(value) {
    return typeof value === 'string' && HEAVY_TASK_NAME_SET.has(value);
}
export class RuntimeWorkerError extends Error {
    name = 'RuntimeWorkerError';
    code;
    constructor(code, message) {
        super(message);
        this.code = code;
    }
}
function positiveInteger(value, fallback, name) {
    if (value === undefined)
        return fallback;
    if (!Number.isInteger(value) || value <= 0) {
        throw new RangeError(`${name} must be a positive integer`);
    }
    return value;
}
function errorMessage(error) {
    return error instanceof Error ? error.message : String(error);
}
function isRuntimeEvent(value) {
    if (typeof value !== 'object' || value === null)
        return false;
    const event = value;
    return (typeof event.eventId === 'string' &&
        event.eventId.length > 0 &&
        typeof event.sequence === 'number' &&
        Number.isInteger(event.sequence) &&
        event.sequence >= 0 &&
        typeof event.kind === 'string' &&
        event.kind.length > 0);
}
function isHeavyTask(value) {
    if (typeof value !== 'object' || value === null)
        return false;
    const task = value;
    return typeof task.task === 'string' && task.task.length > 0;
}
function isHostAction(value) {
    if (typeof value !== 'object' || value === null)
        return false;
    const action = value;
    return (typeof action.id === 'string' &&
        typeof action.workspaceId === 'string' &&
        typeof action.generation === 'number' &&
        Number.isInteger(action.generation) &&
        typeof action.name === 'string' &&
        typeof action.at === 'number');
}
export class HeavyWorkerPool {
    entry;
    maxWorkers;
    maxQueueItems;
    onComplete;
    queue = [];
    workers = new Set();
    disposed = false;
    disposePromise;
    constructor(options) {
        this.entry = options.entry;
        this.maxWorkers = options.maxWorkers;
        this.maxQueueItems = options.maxQueueItems;
        this.onComplete = options.onComplete;
    }
    submit(input) {
        if (this.disposed)
            return { ok: false, reason: 'disposed' };
        if (this.queue.length >= this.maxQueueItems)
            return { ok: false, reason: 'queue-items-overflow' };
        this.queue.push(input);
        this.pump();
        return { ok: true };
    }
    stats() {
        let active = 0;
        for (const entry of this.workers)
            if (entry.current !== undefined)
                active += 1;
        return { workers: this.workers.size, active, queued: this.queue.length };
    }
    /** Drop queued jobs and terminate workers blocked on matching jobs; caller settles the jobs. */
    cancelWhere(predicate) {
        for (let index = this.queue.length - 1; index >= 0; index -= 1) {
            const job = this.queue[index];
            if (job !== undefined && predicate(job))
                this.queue.splice(index, 1);
        }
        for (const entry of this.workers) {
            const job = entry.current;
            if (job === undefined || !predicate(job))
                continue;
            entry.current = undefined;
            entry.retired = true;
            entry.cancelled = true;
            void entry.worker.terminate().catch(() => undefined);
        }
    }
    /** Cancel one queued or running job; caller settles its promise. */
    cancelJob(jobId) {
        let cancelled = false;
        for (let index = this.queue.length - 1; index >= 0; index -= 1) {
            const job = this.queue[index];
            if (job !== undefined && job.jobId === jobId) {
                this.queue.splice(index, 1);
                cancelled = true;
            }
        }
        for (const entry of this.workers) {
            const job = entry.current;
            if (job === undefined || job.jobId !== jobId)
                continue;
            entry.current = undefined;
            entry.retired = true;
            entry.cancelled = true;
            cancelled = true;
            void entry.worker.terminate().catch(() => undefined);
        }
        return cancelled;
    }
    dispose() {
        if (this.disposePromise !== undefined)
            return this.disposePromise;
        this.disposed = true;
        this.queue.length = 0;
        const entries = [...this.workers];
        this.disposePromise = Promise.all(entries.map(async (entry) => {
            entry.retired = true;
            entry.current = undefined;
            try {
                await entry.worker.terminate();
            }
            catch {
                // An already exited worker needs no further cleanup.
            }
        })).then(() => {
            this.workers.clear();
        });
        return this.disposePromise;
    }
    pump() {
        if (this.disposed)
            return;
        while (this.queue.length > 0) {
            let entry = this.findIdleWorker();
            if (entry === undefined) {
                if (this.workers.size >= this.maxWorkers)
                    return;
                entry = this.spawnWorker();
            }
            const job = this.queue.shift();
            if (job === undefined)
                return;
            this.assign(entry, job);
        }
    }
    findIdleWorker() {
        for (const entry of this.workers) {
            if (!entry.retired && entry.current === undefined)
                return entry;
        }
        return undefined;
    }
    spawnWorker() {
        const worker = new Worker(this.entry, {
            workerData: { role: 'heavy' },
        });
        const entry = {
            worker,
            current: undefined,
            retired: false,
            cancelled: false,
            ready: false,
        };
        this.workers.add(entry);
        worker.on('message', (raw) => this.handleMessage(entry, raw));
        worker.on('error', (error) => this.handleError(entry, error));
        worker.on('exit', () => this.handleExit(entry));
        return entry;
    }
    assign(entry, job) {
        entry.current = job;
        try {
            entry.worker.postMessage({
                type: 'heavy/execute',
                jobId: job.jobId,
                task: job.task,
                payload: job.payload,
            });
        }
        catch (error) {
            entry.current = undefined;
            this.onComplete(job, {
                ok: false,
                error: { code: 'invalid-request', message: errorMessage(error) },
            });
        }
    }
    handleMessage(entry, raw) {
        if (typeof raw !== 'object' || raw === null)
            return;
        const message = raw;
        if (message.type === 'heavy/ready') {
            entry.ready = true;
            return;
        }
        if (message.type !== 'heavy/result' || entry.retired)
            return;
        const job = entry.current;
        if (job === undefined || job.jobId !== message.jobId)
            return;
        entry.current = undefined;
        this.onComplete(job, message.ok ? { ok: true, value: message.value } : { ok: false, error: message.error });
        this.pump();
    }
    handleError(entry, error) {
        entry.retired = true;
        const job = entry.current;
        entry.current = undefined;
        if (job !== undefined) {
            this.onComplete(job, {
                ok: false,
                error: { code: 'worker-exit', message: `heavy worker failed: ${errorMessage(error)}` },
            });
        }
    }
    handleExit(entry) {
        this.workers.delete(entry);
        const job = entry.current;
        entry.current = undefined;
        if (job !== undefined && !entry.retired) {
            this.onComplete(job, {
                ok: false,
                error: { code: 'worker-exit', message: 'heavy worker exited unexpectedly' },
            });
        }
        if (this.disposed)
            return;
        if (!entry.ready && !entry.cancelled) {
            // A worker that failed to boot must not respawn forever; fail queued work instead.
            const failed = this.queue.splice(0);
            for (const queued of failed) {
                this.onComplete(queued, {
                    ok: false,
                    error: { code: 'worker-exit', message: 'heavy worker failed to start' },
                });
            }
        }
        this.pump();
    }
}
export class WorkerRuntime {
    workerEntry;
    maxActorQueueItems;
    pool;
    actors = new Map();
    handles = new Map();
    jobs = new Map();
    actionQueue = [];
    actionHandler;
    actionDrainScheduled = false;
    actionChain = Promise.resolve();
    commandSeq = 0;
    jobSeq = 0;
    pingSeq = 0;
    actionsDelivered = 0;
    staleActionsRejected = 0;
    actionFailures = 0;
    disposed = false;
    disposePromise;
    constructor(options = {}) {
        this.workerEntry = options.workerEntry ?? new URL('./worker-entry.js', import.meta.url);
        const maxHeavyWorkers = positiveInteger(options.maxHeavyWorkers, DEFAULT_MAX_HEAVY_WORKERS, 'maxHeavyWorkers');
        const maxHeavyQueueItems = positiveInteger(options.maxHeavyQueueItems, DEFAULT_MAX_HEAVY_QUEUE_ITEMS, 'maxHeavyQueueItems');
        this.maxActorQueueItems = positiveInteger(options.maxActorQueueItems, DEFAULT_MAX_ACTOR_QUEUE_ITEMS, 'maxActorQueueItems');
        if (options.onHostAction !== undefined && typeof options.onHostAction !== 'function') {
            throw new TypeError('onHostAction must be a function');
        }
        this.actionHandler = options.onHostAction;
        this.pool = new HeavyWorkerPool({
            entry: this.workerEntry,
            maxWorkers: maxHeavyWorkers,
            maxQueueItems: maxHeavyQueueItems,
            onComplete: (job, outcome) => this.handlePoolComplete(job, outcome),
        });
    }
    /** Returns the lazy workspace actor with its own coordinator worker. */
    actor(workspaceId) {
        if (typeof workspaceId !== 'string' || workspaceId.length === 0) {
            throw new TypeError('workspaceId must be a non-empty string');
        }
        if (this.disposed)
            throw new RuntimeWorkerError('disposed', 'runtime is disposed');
        const existing = this.handles.get(workspaceId);
        if (existing !== undefined)
            return existing;
        const worker = new Worker(this.workerEntry, {
            workerData: { role: 'coordinator', workspaceId, generation: 1 },
        });
        let resolveExit = () => { };
        const exitPromise = new Promise((resolve) => {
            resolveExit = resolve;
        });
        const state = {
            workspaceId,
            worker,
            exitPromise,
            generation: 1,
            stopped: false,
            exited: false,
            lastError: undefined,
            pendingCommands: new Map(),
            pings: new Map(),
            jobs: new Set(),
        };
        this.actors.set(workspaceId, state);
        worker.once('exit', () => {
            this.handleCoordinatorExit(state);
            resolveExit();
        });
        worker.on('message', (raw) => this.handleCoordinatorMessage(state, raw));
        worker.on('error', (error) => {
            state.lastError = errorMessage(error);
        });
        const handle = {
            workspaceId,
            get generation() {
                return state.generation;
            },
            get stopped() {
                return state.stopped;
            },
            submit: (event) => this.submitEvent(state, event),
            runHeavy: (task) => this.runHeavy(state, task),
            stop: () => {
                this.stopActor(state);
            },
            beginGeneration: () => this.beginGeneration(state),
            ping: () => this.pingCoordinator(state),
        };
        this.handles.set(workspaceId, handle);
        return handle;
    }
    setHostActionHandler(handler) {
        if (handler !== undefined && typeof handler !== 'function') {
            throw new TypeError('host action handler must be a function');
        }
        this.actionHandler = handler;
    }
    async flushHostActions() {
        for (;;) {
            if (this.actionDrainScheduled) {
                await new Promise((resolve) => setImmediate(resolve));
            }
            const chain = this.actionChain;
            await chain;
            if (!this.actionDrainScheduled &&
                this.actionQueue.length === 0 &&
                this.actionChain === chain) {
                return;
            }
        }
    }
    stats() {
        const pool = this.pool.stats();
        let inFlightCommands = 0;
        for (const state of this.actors.values())
            inFlightCommands += state.pendingCommands.size;
        return {
            actors: this.actors.size,
            heavyWorkers: pool.workers,
            heavyActive: pool.active,
            heavyQueued: pool.queued,
            inFlightCommands,
            jobsPending: this.jobs.size,
            actionsDelivered: this.actionsDelivered,
            staleActionsRejected: this.staleActionsRejected,
            actionFailures: this.actionFailures,
            disposed: this.disposed,
        };
    }
    dispose() {
        if (this.disposePromise !== undefined)
            return this.disposePromise;
        this.disposed = true;
        this.actionQueue.length = 0;
        const error = { code: 'disposed', message: 'runtime is disposed' };
        for (const job of [...this.jobs.values()])
            this.settleJob(job, { ok: false, error });
        const states = [...this.actors.values()];
        for (const state of states) {
            state.pendingCommands.clear();
            for (const [id, pending] of state.pings) {
                state.pings.delete(id);
                pending.reject(new RuntimeWorkerError(error.code, error.message));
            }
        }
        this.disposePromise = (async () => {
            await Promise.allSettled(states.map((state) => this.shutdownActor(state)));
            await this.pool.dispose();
            this.actors.clear();
            this.handles.clear();
            // A host-action handler may be awaiting dispose, so never await its action chain here.
        })();
        return this.disposePromise;
    }
    submitEvent(state, event) {
        if (this.disposed)
            return { ok: false, reason: 'disposed' };
        if (state.exited)
            return { ok: false, reason: 'worker-exited' };
        if (state.stopped)
            return { ok: false, reason: 'stopped' };
        if (!isRuntimeEvent(event))
            return { ok: false, reason: 'invalid-event' };
        if (state.pendingCommands.size >= this.maxActorQueueItems) {
            return { ok: false, reason: 'queue-items-overflow' };
        }
        const commandId = `cmd-${++this.commandSeq}`;
        state.pendingCommands.set(commandId, undefined);
        try {
            state.worker.postMessage({
                type: 'coordinator/event',
                commandId,
                generation: state.generation,
                event,
            });
        }
        catch {
            state.pendingCommands.delete(commandId);
            return { ok: false, reason: 'invalid-event' };
        }
        return { ok: true };
    }
    runHeavy(state, task) {
        if (this.disposed)
            return { ok: false, reason: 'disposed' };
        if (state.exited)
            return { ok: false, reason: 'worker-exited' };
        if (state.stopped)
            return { ok: false, reason: 'stopped' };
        if (!isHeavyTask(task))
            return { ok: false, reason: 'invalid-request' };
        if (state.pendingCommands.size >= this.maxActorQueueItems ||
            state.jobs.size >= this.maxActorQueueItems) {
            return { ok: false, reason: 'queue-items-overflow' };
        }
        const jobId = `job-${++this.jobSeq}`;
        const commandId = `cmd-${++this.commandSeq}`;
        let resolveJob = () => { };
        let rejectJob = () => { };
        const promise = new Promise((resolve, reject) => {
            resolveJob = resolve;
            rejectJob = reject;
        });
        // Late disposal or fencing can reject before a caller attaches; keep that handled.
        void promise.catch(() => undefined);
        const job = {
            jobId,
            workspaceId: state.workspaceId,
            generation: state.generation,
            resolve: resolveJob,
            reject: rejectJob,
            settled: false,
        };
        this.jobs.set(jobId, job);
        state.jobs.add(jobId);
        state.pendingCommands.set(commandId, jobId);
        try {
            state.worker.postMessage({
                type: 'coordinator/heavy',
                commandId,
                generation: state.generation,
                jobId,
                task: task.task,
                payload: task.payload,
            });
        }
        catch (error) {
            this.jobs.delete(jobId);
            state.jobs.delete(jobId);
            state.pendingCommands.delete(commandId);
            rejectJob(new RuntimeWorkerError('invalid-request', errorMessage(error)));
            return { ok: false, reason: 'invalid-request' };
        }
        return { ok: true, jobId, promise };
    }
    stopActor(state) {
        if (this.disposed || state.stopped)
            return;
        state.stopped = true;
        this.fenceActor(state);
    }
    beginGeneration(state) {
        if (this.disposed)
            throw new RuntimeWorkerError('disposed', 'runtime is disposed');
        if (state.exited)
            throw new RuntimeWorkerError('worker-exit', 'coordinator worker exited');
        if (!state.stopped)
            this.fenceActor(state);
        state.stopped = false;
        return state.generation;
    }
    fenceActor(state) {
        const fencedGeneration = state.generation;
        state.generation = fencedGeneration + 1;
        for (const jobId of [...state.jobs]) {
            const job = this.jobs.get(jobId);
            if (job !== undefined) {
                this.settleJob(job, {
                    ok: false,
                    error: { code: 'cancelled', message: 'actor generation was fenced' },
                });
            }
        }
        state.pendingCommands.clear();
        this.sendCoordinator(state, { type: 'coordinator/fence', generation: state.generation });
        this.pool.cancelWhere((job) => job.workspaceId === state.workspaceId && job.generation <= fencedGeneration);
    }
    settleJob(job, outcome) {
        if (job.settled)
            return;
        job.settled = true;
        this.jobs.delete(job.jobId);
        this.actors.get(job.workspaceId)?.jobs.delete(job.jobId);
        if (outcome.ok)
            job.resolve(outcome.value);
        else
            job.reject(new RuntimeWorkerError(outcome.error.code, outcome.error.message));
    }
    pingCoordinator(state) {
        if (this.disposed) {
            return Promise.reject(new RuntimeWorkerError('disposed', 'runtime is disposed'));
        }
        if (state.exited) {
            return Promise.reject(new RuntimeWorkerError('worker-exit', 'coordinator worker exited'));
        }
        const id = ++this.pingSeq;
        return new Promise((resolve, reject) => {
            state.pings.set(id, { resolve, reject });
            try {
                state.worker.postMessage({
                    type: 'coordinator/ping',
                    id,
                });
            }
            catch (error) {
                state.pings.delete(id);
                reject(error instanceof Error
                    ? error
                    : new RuntimeWorkerError('worker-exit', errorMessage(error)));
            }
        });
    }
    sendCoordinator(state, message) {
        if (state.exited)
            return false;
        try {
            state.worker.postMessage(message);
            return true;
        }
        catch {
            // Worker exited; its exit handler settles pending work.
            return false;
        }
    }
    handleCoordinatorMessage(state, raw) {
        if (typeof raw !== 'object' || raw === null)
            return;
        const message = raw;
        switch (message.type) {
            case 'coordinator/ack': {
                const jobId = state.pendingCommands.get(message.commandId);
                if (!state.pendingCommands.delete(message.commandId))
                    return;
                if (message.status !== 'accepted' && jobId !== undefined) {
                    const job = this.jobs.get(jobId);
                    if (job !== undefined) {
                        this.settleJob(job, {
                            ok: false,
                            error: {
                                code: 'stale-generation',
                                message: message.reason ?? 'command was fenced before admission',
                            },
                        });
                    }
                }
                return;
            }
            case 'heavy/request': {
                this.handleHeavyRequest(state, message);
                return;
            }
            case 'host/action': {
                this.handleHostAction(state, message.action);
                return;
            }
            case 'heavy/settled': {
                const job = this.jobs.get(message.jobId);
                if (job === undefined)
                    return;
                if (this.disposed || state.stopped || state.exited || state.generation !== job.generation) {
                    this.settleJob(job, {
                        ok: false,
                        error: { code: 'cancelled', message: 'job is no longer current' },
                    });
                    return;
                }
                this.settleJob(job, message);
                return;
            }
            case 'coordinator/pong': {
                const pending = state.pings.get(message.pong.id);
                if (pending === undefined)
                    return;
                state.pings.delete(message.pong.id);
                pending.resolve(message.pong);
                return;
            }
        }
    }
    handleHeavyRequest(state, message) {
        const job = this.jobs.get(message.jobId);
        const current = job !== undefined &&
            !job.settled &&
            !this.disposed &&
            !state.exited &&
            !state.stopped &&
            state.generation === job.generation &&
            message.workspaceId === state.workspaceId &&
            message.generation === job.generation;
        if (!current || job === undefined) {
            this.sendCoordinator(state, {
                type: 'heavy/result',
                jobId: message.jobId,
                workspaceId: state.workspaceId,
                generation: message.generation,
                ok: false,
                error: { code: 'cancelled', message: 'heavy job is no longer current' },
            });
            return;
        }
        const submitted = this.pool.submit({
            jobId: message.jobId,
            workspaceId: state.workspaceId,
            generation: message.generation,
            task: message.task,
            payload: message.payload,
        });
        if (submitted.ok)
            return;
        const error = submitted.reason === 'disposed'
            ? { code: 'disposed', message: 'heavy worker pool is disposed' }
            : { code: 'queue-items-overflow', message: 'heavy worker queue is full' };
        this.settleJob(job, { ok: false, error });
        this.sendCoordinator(state, {
            type: 'heavy/result',
            jobId: message.jobId,
            workspaceId: state.workspaceId,
            generation: message.generation,
            ok: false,
            error,
        });
    }
    handlePoolComplete(job, outcome) {
        const record = this.jobs.get(job.jobId);
        if (record === undefined || record.settled)
            return;
        const state = this.actors.get(job.workspaceId);
        if (this.disposed ||
            state === undefined ||
            state.exited ||
            state.stopped ||
            state.generation !== job.generation) {
            this.settleJob(record, {
                ok: false,
                error: { code: 'cancelled', message: 'heavy job is no longer current' },
            });
            return;
        }
        if (outcome.ok) {
            const sent = this.sendCoordinator(state, {
                type: 'heavy/result',
                jobId: job.jobId,
                workspaceId: job.workspaceId,
                generation: job.generation,
                ok: true,
                value: outcome.value,
            });
            if (!sent) {
                this.settleJob(record, {
                    ok: false,
                    error: { code: 'worker-exit', message: 'coordinator worker is not available' },
                });
            }
            return;
        }
        this.settleJob(record, outcome);
        this.sendCoordinator(state, {
            type: 'heavy/result',
            jobId: job.jobId,
            workspaceId: job.workspaceId,
            generation: job.generation,
            ok: false,
            error: outcome.error,
        });
    }
    handleHostAction(state, raw) {
        if (!isHostAction(raw) ||
            this.disposed ||
            state.exited ||
            state.stopped ||
            raw.workspaceId !== state.workspaceId ||
            raw.generation !== state.generation) {
            this.staleActionsRejected += 1;
            return;
        }
        this.actionQueue.push(raw);
        this.scheduleActionDrain();
    }
    scheduleActionDrain() {
        if (this.actionDrainScheduled)
            return;
        this.actionDrainScheduled = true;
        setImmediate(() => {
            this.actionDrainScheduled = false;
            this.drainActions();
        });
    }
    drainActions() {
        while (this.actionQueue.length > 0) {
            const action = this.actionQueue.shift();
            if (action === undefined)
                continue;
            this.actionChain = this.actionChain.then(() => this.dispatchAction(action));
        }
    }
    async dispatchAction(action) {
        if (this.disposed)
            return;
        const state = this.actors.get(action.workspaceId);
        if (state === undefined ||
            state.exited ||
            state.stopped ||
            state.generation !== action.generation) {
            this.staleActionsRejected += 1;
            return;
        }
        const handler = this.actionHandler;
        if (handler === undefined)
            return;
        this.actionsDelivered += 1;
        try {
            await handler(action);
        }
        catch {
            this.actionFailures += 1;
        }
    }
    handleCoordinatorExit(state) {
        state.exited = true;
        const message = state.lastError ?? 'coordinator worker exited';
        for (const [id, pending] of state.pings) {
            state.pings.delete(id);
            pending.reject(new RuntimeWorkerError('worker-exit', message));
        }
        state.pendingCommands.clear();
        for (const jobId of [...state.jobs]) {
            const job = this.jobs.get(jobId);
            if (job !== undefined) {
                this.settleJob(job, { ok: false, error: { code: 'worker-exit', message } });
            }
        }
        if (!this.disposed) {
            this.pool.cancelWhere((job) => job.workspaceId === state.workspaceId && job.generation <= state.generation);
        }
    }
    shutdownActor(state) {
        if (state.exited)
            return Promise.resolve();
        try {
            state.worker.postMessage({ type: 'coordinator/shutdown' });
        }
        catch {
            return state.worker.terminate().then(() => undefined, () => undefined);
        }
        return new Promise((resolve) => {
            let done = false;
            let timer;
            const finish = () => {
                if (done)
                    return;
                done = true;
                if (timer !== undefined)
                    clearTimeout(timer);
                resolve();
            };
            timer = setTimeout(() => {
                void state.worker
                    .terminate()
                    .catch(() => undefined)
                    .finally(finish);
            }, 2000);
            timer.unref();
            void state.exitPromise.then(finish);
        });
    }
}
