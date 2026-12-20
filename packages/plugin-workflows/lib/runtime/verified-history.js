import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { open, readdir, realpath, stat } from 'node:fs/promises';
import { isAbsolute, join, relative, sep } from 'node:path';
/**
 * Single-flight verified run history for the background runtime.
 *
 * One read-only workspace load is shared by every concurrent consumer (sessions,
 * recovery, due, gates, retention). Run files are parsed and HMAC-verified with
 * bounded I/O; the signed cross-process snapshot is accepted only at its exact
 * listing revision and authority. Corrupt run HMACs and unreadable stores fail
 * closed and are never cached. No file is written here.
 */
export const VERIFIED_HISTORY_TASK = 'verified-history/load';
export const VERIFIED_HISTORY_OPERATIONS = [
    'definitions',
    'history',
    'full-hmac',
    'recovery',
    'trigger-seeds',
    'due',
    'git-fingerprint',
    'snapshot',
    'retention',
];
const RUN_VERSION = 1;
const RUN_DOMAIN = 'workflows/run/v1';
const SNAPSHOT_VERSION = 1;
const SNAPSHOT_DOMAIN = 'workflows/run-snapshot/v1';
const AUTHORITY_DOMAIN = 'workflows/authority/v1';
const RUN_STATUSES = new Set([
    'running',
    'blocked',
    'completed',
    'failed',
    'cancelled',
    'interrupted',
]);
const REVIEW_PHASE_KEYS = [
    'requestedAt',
    'admittedAt',
    'snapshotPreparedAt',
    'activationAt',
    'verdictAt',
    'coverageAt',
    'settledAt',
];
const HEX_SIGNATURE = /^[a-f0-9]{64}$/u;
const DEFAULT_MAX_RUN_FILE_BYTES = 4 * 1024 * 1024;
const DEFAULT_MAX_SNAPSHOT_BYTES = 32 * 1024 * 1024;
const DEFAULT_IO_CONCURRENCY = 16;
const DEFAULT_MAX_PROJECTIONS = 16;
const DEFAULT_MAX_OPERATIONS = 256;
const DEFAULT_MAX_IN_FLIGHT = 64;
const DEFAULT_MAX_STALE_RETRIES = 3;
const SCAN_PROOF_ATTEMPTS = 4;
const READ_CHUNK_BYTES = 64 * 1024;
const MAX_WORKER_LOADERS = 4;
export class VerifiedHistoryError extends Error {
    name = 'VerifiedHistoryError';
    code;
    constructor(code, message, options) {
        super(message, options);
        this.code = code;
    }
}
/** The canonical workspace key shared with the existing run store. */
export function normalizeVerifiedWorkspace(value) {
    const raw = requireNonEmpty(value, 'workspace');
    const normalized = raw.replaceAll('\\', '/').replace(/\/+$/u, '');
    if (normalized.length === 0) {
        throw new VerifiedHistoryError('invalid-request', 'workspace must name a directory');
    }
    return process.platform === 'win32' ? normalized.toLowerCase() : normalized;
}
/** Same revision formula as the existing run store's listingRevision. */
export function verifiedListingRevision(entries) {
    const sorted = [...entries].sort((left, right) => left.mtimeMs - right.mtimeMs || left.id.localeCompare(right.id));
    const text = sorted
        .map((entry) => `${entry.id}:${entry.size}:${entry.mtimeMs}:${entry.ctimeMs}:${entry.ino}`)
        .join('\n');
    return createHash('sha256').update(text).digest('hex');
}
/** Stable operation keys: scoped by workspace and every factor that can change each result. */
export function verifiedHistoryOperationKey(request) {
    if (!isPlainRecord(request)) {
        throw new VerifiedHistoryError('invalid-request', 'operation request must be an object');
    }
    const raw = request;
    const operation = raw.operation;
    if (typeof operation !== 'string' ||
        !VERIFIED_HISTORY_OPERATIONS.includes(operation)) {
        throw new VerifiedHistoryError('invalid-request', 'unknown verified-history operation');
    }
    const workspace = () => normalizeVerifiedWorkspace(requireNonEmpty(raw.workspace, 'workspace'));
    switch (operation) {
        case 'definitions':
            return JSON.stringify([
                'definitions',
                workspace(),
                requireNonEmpty(raw.definitionsRevision, 'definitionsRevision'),
            ]);
        case 'history':
            return JSON.stringify([
                'history',
                workspace(),
                requireNonEmpty(raw.listingRevision, 'listingRevision'),
            ]);
        case 'full-hmac':
            return JSON.stringify([
                'full-hmac',
                workspace(),
                requireNonEmpty(raw.storeRevision, 'storeRevision'),
            ]);
        case 'recovery':
            return JSON.stringify([
                'recovery',
                workspace(),
                requireNonEmpty(raw.scope, 'scope'),
                requireNonNegativeInteger(raw.runtimeEpoch, 'runtimeEpoch'),
            ]);
        case 'trigger-seeds':
            return JSON.stringify([
                'trigger-seeds',
                workspace(),
                requireNonEmpty(raw.scope, 'scope'),
                requireNonEmpty(raw.definitionsRevision, 'definitionsRevision'),
                requireNonEmpty(raw.historyRevision, 'historyRevision'),
            ]);
        case 'due':
            return JSON.stringify([
                'due',
                workspace(),
                requireNonEmpty(raw.scope, 'scope'),
                requireNonEmpty(raw.stateRevision, 'stateRevision'),
            ]);
        case 'git-fingerprint':
            return JSON.stringify([
                'git-fingerprint',
                normalizeVerifiedWorkspace(requireNonEmpty(raw.worktree, 'worktree')),
                requireNonNegativeInteger(raw.generation, 'generation'),
            ]);
        case 'snapshot':
            return JSON.stringify([
                'snapshot',
                workspace(),
                requireNonEmpty(raw.snapshotKey, 'snapshotKey'),
            ]);
        case 'retention':
            return JSON.stringify([
                'retention',
                workspace(),
                requireNonEmpty(raw.retentionRevision, 'retentionRevision'),
            ]);
    }
    throw new VerifiedHistoryError('invalid-request', 'unknown verified-history operation');
}
export function createNodeVerifiedHistoryReader() {
    const scanWorkspace = async (workspace, signal, ioConcurrency) => {
        const root = await realpathWorkspace(workspace, signal);
        const dir = runsDirectoryOf(root);
        for (let attempt = 0; attempt < SCAN_PROOF_ATTEMPTS; attempt += 1) {
            const before = await probeDirectory(workspace, signal);
            let names;
            try {
                names = (await readdir(dir)).filter((name) => name.endsWith('.json'));
            }
            catch (error) {
                if (codeOf(error) === 'ENOENT')
                    names = [];
                else {
                    if (signal.aborted)
                        throw abortReason(signal);
                    throw unreadableStore('the run directory is unreadable', error);
                }
            }
            throwIfAborted(signal);
            if (names.length > 0) {
                let contained;
                try {
                    contained = await realpath(dir);
                }
                catch (error) {
                    if (signal.aborted)
                        throw abortReason(signal);
                    throw unreadableStore('the run directory is unreadable', error);
                }
                if (!isInsidePath(root, contained)) {
                    throw new VerifiedHistoryError('unreadable-store', 'the run directory escapes the workspace');
                }
            }
            const entries = [];
            let next = 0;
            const worker = async () => {
                for (;;) {
                    const name = names[next];
                    next += 1;
                    if (name === undefined)
                        return;
                    throwIfAborted(signal);
                    try {
                        const info = await stat(join(dir, name));
                        entries.push({
                            id: name.slice(0, -'.json'.length),
                            size: info.size,
                            mtimeMs: info.mtimeMs,
                            ctimeMs: info.ctimeMs,
                            ino: info.ino ?? 0,
                        });
                    }
                    catch (error) {
                        if (codeOf(error) === 'ENOENT')
                            continue;
                        if (signal.aborted)
                            throw abortReason(signal);
                        throw unreadableStore('run file metadata is unreadable', error);
                    }
                }
            };
            await Promise.all(Array.from({ length: Math.min(ioConcurrency, Math.max(names.length, 1)) }, () => worker()));
            entries.sort((left, right) => left.mtimeMs - right.mtimeMs || left.id.localeCompare(right.id));
            const after = await probeDirectory(workspace, signal);
            if (before !== after)
                continue;
            return { entries, marker: verifiedListingRevision(entries) };
        }
        throw new VerifiedHistoryError('stale-revision', 'the run store kept moving while its listing was read');
    };
    return {
        async scan(workspace, { signal, ioConcurrency }) {
            return scanWorkspace(workspace, signal, ioConcurrency);
        },
        async probe(workspace, signal) {
            const scan = await scanWorkspace(workspace, signal, DEFAULT_IO_CONCURRENCY);
            return scan.marker;
        },
        async readSnapshot(workspace, { signal, maxBytes }) {
            throwIfAborted(signal);
            let root;
            try {
                root = await realpathWorkspace(workspace, signal);
            }
            catch {
                return undefined;
            }
            const target = join(root, '.dsh', 'workflows', 'runs.verified.json');
            let resolved;
            try {
                resolved = await realpath(target);
            }
            catch {
                return undefined;
            }
            if (!isInsidePath(root, resolved))
                return undefined;
            try {
                const bytes = await readBoundedBytes(resolved, maxBytes, signal);
                if (bytes === undefined)
                    return undefined;
                return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
            }
            catch {
                if (signal.aborted)
                    throw abortReason(signal);
                // A corrupt or oversized snapshot is an untrusted cache miss; runs verify it.
                return undefined;
            }
        },
        async readRun(workspace, entry, { signal, maxBytes }) {
            const root = await realpathWorkspace(workspace, signal);
            assertSafeRunId(entry.id);
            const target = join(runsDirectoryOf(root), `${entry.id}.json`);
            let resolved;
            try {
                resolved = await realpath(target);
            }
            catch (error) {
                if (codeOf(error) === 'ENOENT')
                    return undefined;
                if (signal.aborted)
                    throw abortReason(signal);
                throw unreadableStore('a run file is unreadable', error);
            }
            if (!isInsidePath(root, resolved)) {
                throw new VerifiedHistoryError('unreadable-store', 'a run file escapes the workspace');
            }
            const bytes = await readBoundedBytes(resolved, maxBytes, signal);
            if (bytes === undefined)
                return undefined;
            try {
                return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
            }
            catch (error) {
                throw new VerifiedHistoryError('invalid-run', `run file ${entry.id} is not valid UTF-8`, {
                    cause: error,
                });
            }
        },
        async statRun(workspace, id, signal) {
            const root = await realpathWorkspace(workspace, signal);
            assertSafeRunId(id);
            try {
                const info = await stat(join(runsDirectoryOf(root), `${id}.json`));
                throwIfAborted(signal);
                return {
                    id,
                    size: info.size,
                    mtimeMs: info.mtimeMs,
                    ctimeMs: info.ctimeMs,
                    ino: info.ino ?? 0,
                };
            }
            catch (error) {
                if (error instanceof VerifiedHistoryError)
                    throw error;
                if (codeOf(error) === 'ENOENT')
                    return undefined;
                if (signal.aborted)
                    throw abortReason(signal);
                throw unreadableStore('a run file could not be rechecked', error);
            }
        },
    };
}
export class VerifiedHistoryLoader {
    hmacKey;
    authority;
    reader;
    now;
    maxRunFileBytes;
    maxSnapshotBytes;
    ioConcurrency;
    maxProjections;
    maxOperations;
    maxInFlight;
    maxStaleRetries;
    projections = new Map();
    workspaceFlights = new Map();
    operations = new Map();
    operationFlights = new Map();
    activeWork = 0;
    counters = {
        loads: 0,
        joins: 0,
        scans: 0,
        fullVerifications: 0,
        snapshotReuses: 0,
        cacheHits: 0,
        staleRetries: 0,
        operationCacheHits: 0,
        operationJoins: 0,
        evictions: 0,
        invalidations: 0,
        queueOverflows: 0,
    };
    constructor(options) {
        if (!isPlainRecord(options)) {
            throw new TypeError('verified history loader options must be an object');
        }
        const key = typeof options.hmacKey === 'string'
            ? Buffer.from(options.hmacKey, 'utf8')
            : Buffer.from(options.hmacKey);
        if (key.length < 16) {
            throw new TypeError('verified history HMAC key must be at least 16 bytes');
        }
        this.hmacKey = key;
        this.authority = signHmac(this.hmacKey, AUTHORITY_DOMAIN, 'host');
        this.reader = options.reader ?? createNodeVerifiedHistoryReader();
        if (typeof options.now !== 'undefined' && typeof options.now !== 'function') {
            throw new TypeError('now must be a function');
        }
        this.now = options.now ?? Date.now;
        this.maxRunFileBytes = positiveInteger(options.maxRunFileBytes, DEFAULT_MAX_RUN_FILE_BYTES, 'maxRunFileBytes');
        this.maxSnapshotBytes = positiveInteger(options.maxSnapshotBytes, DEFAULT_MAX_SNAPSHOT_BYTES, 'maxSnapshotBytes');
        this.ioConcurrency = positiveInteger(options.ioConcurrency, DEFAULT_IO_CONCURRENCY, 'ioConcurrency');
        this.maxProjections = positiveInteger(options.maxProjections, DEFAULT_MAX_PROJECTIONS, 'maxProjections');
        this.maxOperations = positiveInteger(options.maxOperations, DEFAULT_MAX_OPERATIONS, 'maxOperations');
        this.maxInFlight = positiveInteger(options.maxInFlight, DEFAULT_MAX_IN_FLIGHT, 'maxInFlight');
        this.maxStaleRetries = positiveInteger(options.maxStaleRetries, DEFAULT_MAX_STALE_RETRIES, 'maxStaleRetries');
    }
    /** Load (or join) the one verified projection for the workspace's current revision. */
    async load(workspace, options = {}) {
        const workspaceKey = normalizeVerifiedWorkspace(workspace);
        if (options.expectedRevision !== undefined) {
            requireNonEmpty(options.expectedRevision, 'expectedRevision');
        }
        throwIfAborted(options.signal);
        this.counters.loads += 1;
        const existing = this.workspaceFlights.get(workspaceKey);
        if (existing !== undefined) {
            this.counters.joins += 1;
            const projection = await withCallerSignal(existing.promise, options.signal);
            return this.validateLoadedProjection(projection, options.expectedRevision);
        }
        if (this.activeWork >= this.maxInFlight) {
            this.counters.queueOverflows += 1;
            throw new VerifiedHistoryError('queue-overflow', 'verified history work queue is at its bound');
        }
        const controller = new AbortController();
        const work = Promise.resolve()
            .then(() => this.refreshWorkspace(workspaceKey, controller.signal))
            .finally(() => {
            this.activeWork -= 1;
        });
        const promise = raceWithAbort(work, controller.signal);
        const flight = { workspaceKey, controller, promise };
        this.workspaceFlights.set(workspaceKey, flight);
        this.activeWork += 1;
        const cleanup = () => {
            if (this.workspaceFlights.get(workspaceKey) === flight) {
                this.workspaceFlights.delete(workspaceKey);
            }
        };
        void promise.then(cleanup, cleanup);
        const projection = await withCallerSignal(promise, options.signal);
        return this.validateLoadedProjection(projection, options.expectedRevision);
    }
    /** Derive one session's slice from the shared projection without another scan. */
    async loadSession(workspace, sessionId, options = {}) {
        const id = requireNonEmpty(sessionId, 'sessionId');
        const projection = await this.load(workspace, options);
        this.acceptProjection(projection, options.expectedRevision);
        const runs = projection.bySession.get(id) ?? EMPTY_RUN_LIST;
        return Object.freeze({
            workspace: projection.workspace,
            workspaceKey: projection.workspaceKey,
            revision: projection.revision,
            authority: projection.authority,
            loadedAt: projection.loadedAt,
            source: projection.source,
            sessionId: id,
            runs,
            activeRuns: Object.freeze(runs.filter(isActiveRun)),
        });
    }
    /** True only while this exact projection is still the cached current result. */
    isProjectionCurrent(projection) {
        if (typeof projection !== 'object' || projection === null)
            return false;
        let workspaceKey;
        try {
            workspaceKey = normalizeVerifiedWorkspace(projection.workspaceKey);
        }
        catch {
            return false;
        }
        const cached = this.projections.get(workspaceKey);
        return (cached !== undefined &&
            cached.projection === projection &&
            cached.revision === projection.revision &&
            projection.authority === this.authority);
    }
    /** Refuse a projection that was invalidated, evicted, or superseded. */
    acceptProjection(projection, expectedRevision) {
        if (expectedRevision !== undefined) {
            requireNonEmpty(expectedRevision, 'expectedRevision');
        }
        if (!this.isProjectionCurrent(projection)) {
            throw new VerifiedHistoryError('stale-projection', 'the verified history projection is not current for its workspace');
        }
        if (expectedRevision !== undefined && projection.revision !== expectedRevision) {
            throw new VerifiedHistoryError('stale-revision', 'the verified history revision does not match the expected revision');
        }
        return projection;
    }
    /**
     * Keyed single-flight with a bounded LRU result cache for derived operations.
     * Rejects new keys once the in-flight bound is reached; joins stay allowed.
     */
    async operation(request, work, options = {}) {
        if (typeof work !== 'function') {
            throw new VerifiedHistoryError('invalid-request', 'operation work must be a function');
        }
        const key = verifiedHistoryOperationKey(request);
        const workspaceKey = operationWorkspaceKey(request);
        throwIfAborted(options.signal);
        const cached = this.operations.get(key);
        if (cached !== undefined) {
            this.operations.delete(key);
            this.operations.set(key, cached);
            this.counters.operationCacheHits += 1;
            return cached.value;
        }
        const existing = this.operationFlights.get(key);
        if (existing !== undefined) {
            this.counters.joins += 1;
            this.counters.operationJoins += 1;
            return (await withCallerSignal(existing.promise, options.signal));
        }
        if (this.activeWork >= this.maxInFlight) {
            this.counters.queueOverflows += 1;
            throw new VerifiedHistoryError('queue-overflow', 'verified history work queue is at its bound');
        }
        const controller = new AbortController();
        const workPromise = Promise.resolve()
            .then(() => work({ signal: controller.signal }))
            .then((value) => {
            if (controller.signal.aborted)
                throw abortReason(controller.signal);
            this.cacheOperation(key, workspaceKey, value);
            return value;
        })
            .finally(() => {
            this.activeWork -= 1;
        });
        const promise = raceWithAbort(workPromise, controller.signal);
        const flight = { workspaceKey, controller, promise };
        this.operationFlights.set(key, flight);
        this.activeWork += 1;
        const cleanup = () => {
            if (this.operationFlights.get(key) === flight)
                this.operationFlights.delete(key);
        };
        void promise.then(cleanup, cleanup);
        return (await withCallerSignal(promise, options.signal));
    }
    /** Drop cache and abort in-flight work for one workspace after a mutation. */
    invalidate(workspace) {
        const workspaceKey = normalizeVerifiedWorkspace(workspace);
        const reason = new VerifiedHistoryError('stale-revision', 'the workspace revision was invalidated');
        let removed = false;
        if (this.projections.delete(workspaceKey))
            removed = true;
        const flight = this.workspaceFlights.get(workspaceKey);
        if (flight !== undefined) {
            this.workspaceFlights.delete(workspaceKey);
            flight.controller.abort(reason);
            removed = true;
        }
        for (const [key, pending] of [...this.operationFlights]) {
            if (pending.workspaceKey !== workspaceKey)
                continue;
            this.operationFlights.delete(key);
            pending.controller.abort(reason);
            removed = true;
        }
        for (const [key, entry] of [...this.operations]) {
            if (entry.workspaceKey !== workspaceKey)
                continue;
            this.operations.delete(key);
            removed = true;
        }
        if (removed)
            this.counters.invalidations += 1;
        return removed;
    }
    stats() {
        return Object.freeze({
            ...this.counters,
            activeFlights: this.activeWork,
            cachedProjections: this.projections.size,
            cachedOperations: this.operations.size,
        });
    }
    validateLoadedProjection(projection, expectedRevision) {
        if (expectedRevision !== undefined && projection.revision !== expectedRevision) {
            throw new VerifiedHistoryError('stale-revision', 'the verified history revision does not match the expected revision');
        }
        return this.acceptProjection(projection);
    }
    async refreshWorkspace(workspaceKey, signal) {
        let lastStale;
        for (let attempt = 0; attempt < this.maxStaleRetries; attempt += 1) {
            throwIfAborted(signal);
            const cached = this.projections.get(workspaceKey);
            if (cached !== undefined) {
                const marker = await this.reader.probe(workspaceKey, signal);
                throwIfAborted(signal);
                if (marker === cached.marker) {
                    this.touchProjection(workspaceKey, cached);
                    this.counters.cacheHits += 1;
                    return cached.projection;
                }
            }
            this.counters.scans += 1;
            const scan = await this.reader.scan(workspaceKey, {
                signal,
                ioConcurrency: this.ioConcurrency,
            });
            throwIfAborted(signal);
            const revision = verifiedListingRevision(scan.entries);
            const known = this.projections.get(workspaceKey);
            if (known !== undefined && known.revision === revision) {
                known.marker = scan.marker;
                this.touchProjection(workspaceKey, known);
                this.counters.cacheHits += 1;
                return known.projection;
            }
            const snapshotText = await this.reader.readSnapshot(workspaceKey, {
                signal,
                maxBytes: this.maxSnapshotBytes,
            });
            throwIfAborted(signal);
            const snapshotRuns = snapshotText === undefined
                ? undefined
                : this.verifySnapshot(workspaceKey, revision, snapshotText);
            let projection;
            if (snapshotRuns !== undefined) {
                this.counters.snapshotReuses += 1;
                projection = this.buildProjection(workspaceKey, revision, snapshotRuns, 'snapshot');
            }
            else {
                this.counters.fullVerifications += 1;
                let runs;
                try {
                    runs = await this.verifyRuns(workspaceKey, scan.entries, signal);
                }
                catch (error) {
                    if (signal.aborted)
                        throw abortReason(signal);
                    if (error instanceof VerifiedHistoryError && error.code === 'stale-revision') {
                        this.counters.staleRetries += 1;
                        lastStale = error;
                        continue;
                    }
                    throw error;
                }
                projection = this.buildProjection(workspaceKey, revision, runs, 'full');
            }
            throwIfAborted(signal);
            const marker = await this.reader.probe(workspaceKey, signal);
            throwIfAborted(signal);
            if (marker !== scan.marker) {
                this.counters.staleRetries += 1;
                lastStale = new VerifiedHistoryError('stale-revision', 'the run store changed while its history was verified');
                continue;
            }
            this.commitProjection(workspaceKey, {
                projection,
                revision: projection.revision,
                marker,
            });
            return projection;
        }
        throw (lastStale ??
            new VerifiedHistoryError('stale-revision', 'the run store kept moving while it was verified'));
    }
    async verifyRuns(workspaceKey, entries, signal) {
        if (entries.length === 0)
            return EMPTY_RUN_LIST;
        const local = new AbortController();
        const onAbort = () => {
            local.abort(abortReason(signal));
        };
        if (signal.aborted)
            throw abortReason(signal);
        signal.addEventListener('abort', onAbort, { once: true });
        try {
            const results = new Array(entries.length);
            let failure;
            let next = 0;
            const worker = async () => {
                for (;;) {
                    if (failure !== undefined || local.signal.aborted)
                        return;
                    const index = next;
                    next += 1;
                    const entry = entries[index];
                    if (entry === undefined)
                        return;
                    try {
                        throwIfAborted(local.signal);
                        assertSafeRunId(entry.id);
                        const text = await this.reader.readRun(workspaceKey, entry, {
                            signal: local.signal,
                            maxBytes: this.maxRunFileBytes,
                        });
                        throwIfAborted(local.signal);
                        if (text === undefined) {
                            throw new VerifiedHistoryError('stale-revision', `run ${entry.id} disappeared during verification`);
                        }
                        const after = await this.reader.statRun(workspaceKey, entry.id, local.signal);
                        throwIfAborted(local.signal);
                        if (after === undefined || !sameRunIdentity(entry, after)) {
                            throw new VerifiedHistoryError('stale-revision', `run ${entry.id} changed during verification`);
                        }
                        results[index] = this.verifyRun(workspaceKey, entry.id, text);
                    }
                    catch (error) {
                        if (failure === undefined) {
                            failure = error;
                            local.abort(error);
                        }
                        return;
                    }
                }
            };
            await Promise.all(Array.from({ length: Math.min(this.ioConcurrency, entries.length) }, () => worker()));
            if (failure !== undefined) {
                if (failure instanceof VerifiedHistoryError)
                    throw failure;
                throw new VerifiedHistoryError('unreadable-store', errorMessage(failure), {
                    cause: failure,
                });
            }
            throwIfAborted(local.signal);
            const runs = results.filter((run) => run !== undefined);
            runs.sort((left, right) => (typeof left.createdAt === 'number' ? left.createdAt : 0) -
                (typeof right.createdAt === 'number' ? right.createdAt : 0) ||
                left.id.localeCompare(right.id));
            return Object.freeze(runs);
        }
        finally {
            signal.removeEventListener('abort', onAbort);
        }
    }
    verifyRun(workspaceKey, entryId, text) {
        let parsed;
        try {
            parsed = JSON.parse(text);
        }
        catch (error) {
            throw new VerifiedHistoryError('invalid-run', `run ${entryId} is not valid JSON`, {
                cause: error,
            });
        }
        if (!isPlainRecord(parsed)) {
            throw new VerifiedHistoryError('invalid-run', `run ${entryId} is not an object`);
        }
        const { signature, ...rest } = parsed;
        if (!verifyHmac(this.hmacKey, RUN_DOMAIN, rest, signature)) {
            throw new VerifiedHistoryError('corrupt-hmac', `run ${entryId} does not carry a valid host signature`);
        }
        if (rest.v !== RUN_VERSION || rest.id !== entryId) {
            throw new VerifiedHistoryError('invalid-run', `run ${entryId} has an invalid identity`);
        }
        if (typeof rest.workspaceKey !== 'string' ||
            !sameWorkspaceBinding(rest.workspaceKey, workspaceKey)) {
            throw new VerifiedHistoryError('invalid-run', `run ${entryId} belongs to a different workspace`);
        }
        return normalizeVerifiedRun(rest, entryId);
    }
    verifySnapshot(workspaceKey, revision, text) {
        let parsed;
        try {
            parsed = JSON.parse(text);
        }
        catch {
            return undefined;
        }
        if (!isPlainRecord(parsed))
            return undefined;
        const { signature, ...rest } = parsed;
        if (!verifyHmac(this.hmacKey, SNAPSHOT_DOMAIN, rest, signature))
            return undefined;
        if (rest.v !== SNAPSHOT_VERSION ||
            rest.authority !== this.authority ||
            typeof rest.workspaceKey !== 'string' ||
            typeof rest.revision !== 'string' ||
            rest.revision !== revision ||
            rest.complete !== true ||
            !Array.isArray(rest.runs) ||
            !sameWorkspaceBinding(rest.workspaceKey, workspaceKey)) {
            return undefined;
        }
        const runs = [];
        const seen = new Set();
        for (const value of rest.runs) {
            if (!isPlainRecord(value))
                return undefined;
            if (typeof value.workspaceKey !== 'string' ||
                !sameWorkspaceBinding(value.workspaceKey, workspaceKey)) {
                return undefined;
            }
            let run;
            try {
                run = normalizeVerifiedRun(value, typeof value.id === 'string' ? value.id : 'snapshot');
            }
            catch {
                return undefined;
            }
            if (seen.has(run.id))
                return undefined;
            seen.add(run.id);
            runs.push(run);
        }
        runs.sort((left, right) => (typeof left.createdAt === 'number' ? left.createdAt : 0) -
            (typeof right.createdAt === 'number' ? right.createdAt : 0) ||
            left.id.localeCompare(right.id));
        return Object.freeze(runs);
    }
    buildProjection(workspaceKey, revision, runs, source) {
        const loadedAt = this.now();
        if (typeof loadedAt !== 'number' || !Number.isFinite(loadedAt)) {
            throw new TypeError('now() must return a finite number');
        }
        const byId = new Map();
        const sessions = new Map();
        const activeRuns = [];
        const terminalRuns = [];
        const triggerKeys = new Set();
        const definitions = new Map();
        for (const run of runs) {
            byId.set(run.id, run);
            if (typeof run.session === 'string' && run.session !== '') {
                const bucket = sessions.get(run.session);
                if (bucket === undefined)
                    sessions.set(run.session, [run]);
                else
                    bucket.push(run);
            }
            if (isActiveRun(run))
                activeRuns.push(run);
            else
                terminalRuns.push(run);
            if (typeof run.dedupeKey === 'string' && run.dedupeKey !== '') {
                triggerKeys.add(run.dedupeKey);
            }
            if (Array.isArray(run.triggerKeys)) {
                for (const key of run.triggerKeys) {
                    if (typeof key === 'string' && key !== '')
                        triggerKeys.add(key);
                }
            }
            definitions.set(run.definition.id, run.definition);
        }
        const bySession = new Map();
        for (const [sessionId, bucket] of sessions) {
            bySession.set(sessionId, Object.freeze(bucket));
        }
        return Object.freeze({
            workspace: workspaceKey,
            workspaceKey,
            revision,
            authority: this.authority,
            loadedAt,
            source,
            complete: true,
            runs,
            byId,
            bySession,
            activeRuns: Object.freeze(activeRuns),
            terminalRuns: Object.freeze(terminalRuns),
            triggerKeys,
            definitions,
        });
    }
    cacheOperation(key, workspaceKey, value) {
        if (this.operations.has(key))
            this.operations.delete(key);
        this.operations.set(key, { workspaceKey, value });
        while (this.operations.size > this.maxOperations) {
            const oldest = this.operations.keys().next().value;
            if (oldest === undefined)
                break;
            this.operations.delete(oldest);
            this.counters.evictions += 1;
        }
    }
    commitProjection(workspaceKey, cached) {
        if (this.projections.has(workspaceKey))
            this.projections.delete(workspaceKey);
        this.projections.set(workspaceKey, cached);
        while (this.projections.size > this.maxProjections) {
            const oldest = this.projections.keys().next().value;
            if (oldest === undefined)
                break;
            this.projections.delete(oldest);
            this.counters.evictions += 1;
        }
    }
    touchProjection(workspaceKey, cached) {
        this.projections.delete(workspaceKey);
        this.projections.set(workspaceKey, cached);
    }
}
const workerLoaders = new Map();
/**
 * Serializable worker-task adapter for `executeHeavyTask`/`worker-entry`.
 * The worker-local loader registry coalesces repeated tasks for the same key
 * and limits; one loader instance per coordinator is still required to share a
 * flight across different workers/threads.
 */
export async function executeVerifiedHistoryTask(payload, signal) {
    if (!isPlainRecord(payload)) {
        throw new TypeError(`${VERIFIED_HISTORY_TASK} payload must be an object`);
    }
    const workspace = requireTaskString(payload.workspace, 'workspace');
    const keyHex = requireTaskHmacKeyHex(payload.hmacKeyHex);
    const sessionId = payload.sessionId === undefined ? undefined : requireTaskString(payload.sessionId, 'sessionId');
    const expectedRevision = payload.expectedRevision === undefined
        ? undefined
        : requireTaskString(payload.expectedRevision, 'expectedRevision');
    const maxRunFileBytes = optionalTaskPositiveInteger(payload.maxRunFileBytes, 'maxRunFileBytes');
    const maxSnapshotBytes = optionalTaskPositiveInteger(payload.maxSnapshotBytes, 'maxSnapshotBytes');
    const ioConcurrency = optionalTaskPositiveInteger(payload.ioConcurrency, 'ioConcurrency');
    const maxProjections = optionalTaskPositiveInteger(payload.maxProjections, 'maxProjections');
    const maxOperations = optionalTaskPositiveInteger(payload.maxOperations, 'maxOperations');
    const maxInFlight = optionalTaskPositiveInteger(payload.maxInFlight, 'maxInFlight');
    const maxStaleRetries = optionalTaskPositiveInteger(payload.maxStaleRetries, 'maxStaleRetries');
    const limits = {
        ...(maxRunFileBytes === undefined ? {} : { maxRunFileBytes }),
        ...(maxSnapshotBytes === undefined ? {} : { maxSnapshotBytes }),
        ...(ioConcurrency === undefined ? {} : { ioConcurrency }),
        ...(maxProjections === undefined ? {} : { maxProjections }),
        ...(maxOperations === undefined ? {} : { maxOperations }),
        ...(maxInFlight === undefined ? {} : { maxInFlight }),
        ...(maxStaleRetries === undefined ? {} : { maxStaleRetries }),
    };
    const fingerprint = createHash('sha256')
        .update(JSON.stringify([keyHex.toLowerCase(), limits]))
        .digest('hex');
    let loader = workerLoaders.get(fingerprint);
    if (loader === undefined) {
        loader = new VerifiedHistoryLoader({
            hmacKey: Buffer.from(keyHex, 'hex'),
            ...limits,
        });
        workerLoaders.set(fingerprint, loader);
        while (workerLoaders.size > MAX_WORKER_LOADERS) {
            const oldest = workerLoaders.keys().next().value;
            if (oldest === undefined)
                break;
            workerLoaders.delete(oldest);
        }
    }
    else {
        workerLoaders.delete(fingerprint);
        workerLoaders.set(fingerprint, loader);
    }
    const loadOptions = {
        ...(expectedRevision === undefined ? {} : { expectedRevision }),
        ...(signal === undefined ? {} : { signal }),
    };
    if (sessionId !== undefined) {
        const session = await loader.loadSession(workspace, sessionId, loadOptions);
        return {
            workspace: session.workspace,
            workspaceKey: session.workspaceKey,
            revision: session.revision,
            authority: session.authority,
            loadedAt: session.loadedAt,
            source: session.source,
            complete: true,
            sessionId: session.sessionId,
            runs: session.runs,
            activeRuns: session.activeRuns,
        };
    }
    const projection = await loader.load(workspace, loadOptions);
    return {
        workspace: projection.workspace,
        workspaceKey: projection.workspaceKey,
        revision: projection.revision,
        authority: projection.authority,
        loadedAt: projection.loadedAt,
        source: projection.source,
        complete: true,
        runs: projection.runs,
        activeRuns: projection.activeRuns,
    };
}
const EMPTY_RUN_LIST = Object.freeze([]);
function isActiveRun(run) {
    return run.status === 'running' || run.status === 'blocked' || run.status === 'interrupted';
}
function operationWorkspaceKey(request) {
    const raw = request;
    if (raw.operation === 'git-fingerprint') {
        return normalizeVerifiedWorkspace(requireNonEmpty(raw.worktree, 'worktree'));
    }
    return normalizeVerifiedWorkspace(requireNonEmpty(raw.workspace, 'workspace'));
}
function normalizeVerifiedRun(record, entryId) {
    const rawSteps = record.steps;
    if (record.v !== RUN_VERSION ||
        typeof record.id !== 'string' ||
        record.id !== entryId ||
        typeof record.status !== 'string' ||
        !RUN_STATUSES.has(record.status) ||
        !Array.isArray(rawSteps)) {
        throw new VerifiedHistoryError('invalid-run', `run ${entryId} has an invalid shape`);
    }
    const definition = record.definition;
    if (typeof definition !== 'string' &&
        !(isPlainRecord(definition) && typeof definition.id === 'string')) {
        throw new VerifiedHistoryError('invalid-run', `run ${entryId} has an invalid definition`);
    }
    const definitionName = record.definitionName;
    const definitionVersion = record.definitionVersion;
    const { definitionName: _name, definitionVersion: _version, ...rest } = record;
    const normalizedDefinition = typeof definition === 'string'
        ? {
            id: definition,
            name: typeof definitionName === 'string' && definitionName !== ''
                ? definitionName
                : definition,
            version: typeof definitionVersion === 'number' ? definitionVersion : 0,
        }
        : {
            id: definition.id,
            name: typeof definition.name === 'string' && definition.name !== ''
                ? definition.name
                : definition.id,
            version: typeof definition.version === 'number' ? definition.version : 0,
        };
    const steps = rawSteps.map((step) => {
        if (!isPlainRecord(step))
            return step;
        const { phases, ...base } = step;
        const cleanPhases = sanitizePhases(phases);
        return cleanPhases === undefined ? base : { ...base, phases: cleanPhases };
    });
    return Object.freeze({
        ...rest,
        steps,
        definition: normalizedDefinition,
    });
}
function sanitizePhases(value) {
    if (!isPlainRecord(value))
        return undefined;
    const clean = {};
    for (const key of REVIEW_PHASE_KEYS) {
        const at = value[key];
        if (typeof at === 'number' && Number.isFinite(at) && at >= 0)
            clean[key] = at;
    }
    return Object.keys(clean).length === 0 ? undefined : clean;
}
function sameRunIdentity(left, right) {
    return (left.id === right.id &&
        left.size === right.size &&
        left.mtimeMs === right.mtimeMs &&
        left.ctimeMs === right.ctimeMs &&
        left.ino === right.ino);
}
function sameWorkspaceBinding(left, right) {
    const normalize = (value) => {
        const normalized = value.replaceAll('\\', '/').replace(/\/+$/u, '');
        return process.platform === 'win32' ? normalized.toLowerCase() : normalized;
    };
    return normalize(left) === normalize(right);
}
function runsDirectoryOf(root) {
    return join(root, '.dsh', 'workflows', 'runs');
}
function isInsidePath(root, target) {
    const rel = relative(root, target);
    if (rel === '')
        return true;
    const comparable = process.platform === 'win32' ? rel.toLowerCase() : rel;
    return comparable !== '..' && !comparable.startsWith(`..${sep}`) && !isAbsolute(rel);
}
function assertSafeRunId(id) {
    if (typeof id !== 'string' ||
        id.length === 0 ||
        id === '.' ||
        id === '..' ||
        id.includes('/') ||
        id.includes('\\') ||
        id.includes('\0')) {
        throw new VerifiedHistoryError('invalid-request', 'run file id is unsafe');
    }
}
async function realpathWorkspace(workspace, signal) {
    throwIfAborted(signal);
    try {
        const root = await realpath(workspace);
        throwIfAborted(signal);
        return root;
    }
    catch (error) {
        if (signal.aborted)
            throw abortReason(signal);
        throw unreadableStore(`workspace "${workspace}" is unreadable`, error);
    }
}
async function probeDirectory(workspace, signal) {
    throwIfAborted(signal);
    try {
        const info = await stat(join(workspace, '.dsh', 'workflows', 'runs'));
        throwIfAborted(signal);
        return `${info.ino ?? 0}:${info.mtimeMs}`;
    }
    catch (error) {
        if (error instanceof VerifiedHistoryError)
            throw error;
        if (signal.aborted)
            throw abortReason(signal);
        if (codeOf(error) === 'ENOENT')
            return 'absent';
        throw unreadableStore('the run directory is unreadable', error);
    }
}
async function readBoundedBytes(path, maxBytes, signal) {
    throwIfAborted(signal);
    let handle;
    try {
        handle = await open(path, 'r');
    }
    catch (error) {
        if (codeOf(error) === 'ENOENT')
            return undefined;
        if (signal.aborted)
            throw abortReason(signal);
        throw unreadableStore('a store file is unreadable', error);
    }
    try {
        throwIfAborted(signal);
        const info = await handle.stat();
        if (info.size > maxBytes) {
            throw new VerifiedHistoryError('file-too-large', `store file exceeds the ${maxBytes}-byte read bound`);
        }
        const chunks = [];
        let total = 0;
        while (total <= maxBytes) {
            throwIfAborted(signal);
            const remaining = maxBytes + 1 - total;
            const chunk = Buffer.allocUnsafe(Math.min(READ_CHUNK_BYTES, remaining));
            const { bytesRead } = await handle.read(chunk, 0, chunk.length, null);
            if (bytesRead === 0)
                break;
            total += bytesRead;
            if (total > maxBytes) {
                throw new VerifiedHistoryError('file-too-large', `store file exceeds the ${maxBytes}-byte read bound`);
            }
            chunks.push(chunk.subarray(0, bytesRead));
        }
        return Buffer.concat(chunks, total);
    }
    catch (error) {
        if (error instanceof VerifiedHistoryError)
            throw error;
        if (signal.aborted)
            throw abortReason(signal);
        throw unreadableStore('a store file is unreadable', error);
    }
    finally {
        await handle.close().catch(() => undefined);
    }
}
function unreadableStore(message, cause) {
    if (cause instanceof VerifiedHistoryError)
        return cause;
    return new VerifiedHistoryError('unreadable-store', `${message}: ${errorMessage(cause)}`, {
        cause,
    });
}
function codeOf(error) {
    return error?.code;
}
function errorMessage(error) {
    return error instanceof Error ? error.message : String(error);
}
function abortReason(signal) {
    const reason = signal.reason;
    if (reason instanceof Error)
        return reason;
    const error = new Error('The operation was aborted');
    error.name = 'AbortError';
    return error;
}
function throwIfAborted(signal) {
    if (signal?.aborted === true)
        throw abortReason(signal);
}
function raceWithAbort(promise, signal) {
    if (signal.aborted)
        return Promise.reject(abortReason(signal));
    return new Promise((resolve, reject) => {
        let done = false;
        const onAbort = () => {
            if (done)
                return;
            done = true;
            reject(abortReason(signal));
        };
        signal.addEventListener('abort', onAbort, { once: true });
        promise.then((value) => {
            if (done)
                return;
            done = true;
            signal.removeEventListener('abort', onAbort);
            resolve(value);
        }, (error) => {
            if (done)
                return;
            done = true;
            signal.removeEventListener('abort', onAbort);
            reject(error);
        });
    });
}
function withCallerSignal(promise, signal) {
    if (signal === undefined)
        return promise;
    if (signal.aborted)
        return Promise.reject(abortReason(signal));
    return new Promise((resolve, reject) => {
        let done = false;
        const onAbort = () => {
            if (done)
                return;
            done = true;
            reject(abortReason(signal));
        };
        signal.addEventListener('abort', onAbort, { once: true });
        promise.then((value) => {
            if (done)
                return;
            done = true;
            signal.removeEventListener('abort', onAbort);
            resolve(value);
        }, (error) => {
            if (done)
                return;
            done = true;
            signal.removeEventListener('abort', onAbort);
            reject(error);
        });
    });
}
function isPlainRecord(value) {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}
function requireNonEmpty(value, name) {
    if (typeof value !== 'string' || value.trim().length === 0) {
        throw new VerifiedHistoryError('invalid-request', `${name} must be a non-empty string`);
    }
    return value;
}
function requireNonNegativeInteger(value, name) {
    if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
        throw new VerifiedHistoryError('invalid-request', `${name} must be a non-negative safe integer`);
    }
    return value;
}
function positiveInteger(value, fallback, name) {
    if (value === undefined)
        return fallback;
    if (!Number.isSafeInteger(value) || value <= 0) {
        throw new RangeError(`${name} must be a positive integer`);
    }
    return value;
}
function canonicalJson(value) {
    if (value === null || typeof value === 'number' || typeof value === 'boolean') {
        return JSON.stringify(value);
    }
    if (typeof value === 'string')
        return JSON.stringify(value);
    if (Array.isArray(value)) {
        return `[${value.map((entry) => canonicalJson(entry)).join(',')}]`;
    }
    if (typeof value === 'object') {
        const record = value;
        const keys = Object.keys(record).sort();
        return `{${keys.map((key) => `${JSON.stringify(key)}:${canonicalJson(record[key])}`).join(',')}}`;
    }
    throw new TypeError('the signature payload must be JSON data');
}
function signHmac(key, domain, payload) {
    return createHmac('sha256', key)
        .update(`${domain}\n${canonicalJson(payload)}`)
        .digest('hex');
}
function verifyHmac(key, domain, payload, signature) {
    if (typeof signature !== 'string' || !HEX_SIGNATURE.test(signature))
        return false;
    let expected;
    try {
        expected = signHmac(key, domain, payload);
    }
    catch {
        return false;
    }
    const left = Buffer.from(expected, 'hex');
    const right = Buffer.from(signature, 'hex');
    return left.length === right.length && timingSafeEqual(left, right);
}
function requireTaskString(value, name) {
    if (typeof value !== 'string' || value.trim().length === 0) {
        throw new TypeError(`${VERIFIED_HISTORY_TASK}.${name} must be a non-empty string`);
    }
    return value;
}
function requireTaskHmacKeyHex(value) {
    if (typeof value !== 'string' || !/^[a-fA-F0-9]+$/u.test(value) || value.length % 2 !== 0) {
        throw new TypeError(`${VERIFIED_HISTORY_TASK}.hmacKeyHex must be a hex string`);
    }
    if (Buffer.from(value, 'hex').length < 32) {
        throw new TypeError(`${VERIFIED_HISTORY_TASK}.hmacKeyHex must encode at least 32 bytes`);
    }
    return value;
}
function optionalTaskPositiveInteger(value, name) {
    if (value === undefined)
        return undefined;
    if (typeof value !== 'number' || !Number.isSafeInteger(value) || value <= 0) {
        throw new TypeError(`${VERIFIED_HISTORY_TASK}.${name} must be a positive integer`);
    }
    return value;
}
