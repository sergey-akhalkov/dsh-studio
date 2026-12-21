import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { lstat, readdir, readFile, readlink, realpath } from 'node:fs/promises';
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path';
import { defaultGit, ignoredForDigest } from '../git.js';
/**
 * A rebuildable, incremental view of one worktree. Git proves the tracked
 * baseline; dirty, untracked and symlink entries are hashed from the bytes on
 * disk. Invalidations only schedule re-reads; they never prove content stayed
 * the same or changed.
 */
const INDEX_DIGEST_DOMAIN = 'workflows-worktree-index-v1';
const OID_RE = /^[0-9a-f]{40,64}$/u;
const TRACKED_MODES = new Set(['100644', '100755', '120000', '160000']);
const UNMERGED_CODES = new Set(['DD', 'AU', 'UD', 'UA', 'DU', 'AA', 'UU']);
const STAT_HINT_CONCURRENCY = 32;
function statHintOf(info) {
    // A mismatch is a change signal that forces a Git/content recheck; a match is
    // never proof of unchanged content (invalidation and full reconciliation own that).
    return `${String(info.mode)}:${String(info.size)}:${String(info.mtimeNs)}:${String(info.ctimeNs)}:${String(info.ino)}:${String(info.dev)}`;
}
function hintFromStats(info) {
    const type = info.isDirectory()
        ? 'dir'
        : info.isSymbolicLink()
            ? 'symlink'
            : info.isFile()
                ? 'file'
                : 'other';
    return `${type}:${statHintOf(info)}`;
}
async function absoluteStatHint(absolute) {
    try {
        return hintFromStats(await lstat(absolute, { bigint: true }));
    }
    catch (error) {
        return isMissingPathError(error) ? 'missing' : 'unreadable';
    }
}
async function fileDigestOf(path) {
    try {
        return sha256Hex(await readFile(path));
    }
    catch (error) {
        return isMissingPathError(error) ? 'missing' : undefined;
    }
}
async function collectStatHints(paths) {
    const hints = new Map();
    let cursor = 0;
    const worker = async () => {
        for (;;) {
            const index = cursor;
            cursor += 1;
            const path = paths[index];
            if (path === undefined)
                return;
            hints.set(path, await absoluteStatHint(path));
        }
    };
    await Promise.all(Array.from({ length: Math.min(STAT_HINT_CONCURRENCY, Math.max(1, paths.length)) }, () => worker()));
    return hints;
}
/**
 * Git's blob object id for the current working-tree bytes. Used only when a
 * clean tracked file's stat hint changed: equality of mtime/size is never proof,
 * so the content must still match the index blob identity before it stays clean.
 */
async function gitBlobOidOf(absolute, expectedOid, signal) {
    const algorithm = expectedOid.length === 40 ? 'sha1' : expectedOid.length === 64 ? 'sha256' : undefined;
    if (algorithm === undefined)
        return undefined;
    let info;
    try {
        info = await lstat(absolute, { bigint: true });
    }
    catch (error) {
        throwIfAborted(signal, error);
        return undefined;
    }
    const hash = createHash(algorithm);
    if (info.isSymbolicLink()) {
        let target;
        try {
            target = await readlink(absolute);
        }
        catch (error) {
            throwIfAborted(signal, error);
            return undefined;
        }
        const bytes = Buffer.from(target, 'utf8');
        hash.update(`blob ${String(bytes.length)}\0`);
        hash.update(bytes);
        return hash.digest('hex');
    }
    if (!info.isFile())
        return undefined;
    const expectedSize = Number(info.size);
    hash.update(`blob ${String(expectedSize)}\0`);
    let size = 0;
    try {
        const stream = createReadStream(absolute, signal === undefined ? undefined : { signal });
        for await (const chunk of stream) {
            throwIfAborted(signal);
            const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
            hash.update(bytes);
            size += bytes.length;
        }
    }
    catch (error) {
        throwIfAborted(signal, error);
        return undefined;
    }
    if (size !== expectedSize)
        return undefined;
    return hash.digest('hex');
}
function ignoredForIndexWatch(path) {
    return path.split('/').some((segment) => {
        const lowered = segment.toLowerCase();
        return lowered === '.dsh' || lowered === '.tmp' || lowered === '.tmp-workspace';
    });
}
/** Non-ignored directories, including empty/hidden ones, watched by hint only. */
async function extraDirectoriesForIndex(root, runGit, signal) {
    const ignoredDirectories = new Set();
    try {
        const ignored = await runGit(['ls-files', '--others', '--ignored', '--exclude-standard', '--directory', '-z'], root, signal);
        for (const entry of ignored.toString('utf8').split('\u0000')) {
            if (entry === '')
                continue;
            ignoredDirectories.add(entry.replace(/\/+$/u, ''));
        }
    }
    catch (error) {
        throwIfAborted(signal, error);
        // Without Git's ignore listing, walk all non-engine directories.
    }
    const extras = [];
    let pending = [''];
    while (pending.length > 0) {
        const next = [];
        for (const relativeDir of pending) {
            throwIfAborted(signal);
            const absoluteDir = relativeDir === '' ? root : resolve(root, relativeDir);
            let entries;
            try {
                entries = await readdir(absoluteDir, { withFileTypes: true, encoding: 'utf8' });
            }
            catch (error) {
                throwIfAborted(signal, error);
                continue;
            }
            for (const entry of entries) {
                if (!entry.isDirectory())
                    continue;
                if (entry.name === '.git')
                    continue;
                const path = relativeDir === '' ? entry.name : `${relativeDir}/${entry.name}`;
                if (ignoredForIndexWatch(path))
                    continue;
                if (ignoredDirectories.has(path) ||
                    [...ignoredDirectories].some((ignoredPath) => path.startsWith(`${ignoredPath}/`))) {
                    continue;
                }
                extras.push(resolve(root, path));
                next.push(path);
            }
        }
        pending = next;
    }
    return extras;
}
function isMissingPathError(error) {
    const code = error?.code;
    return code === 'ENOENT' || code === 'ENOTDIR';
}
function throwIfAborted(signal, error) {
    if (signal?.aborted !== true)
        return;
    if (signal.reason !== undefined)
        throw signal.reason;
    if (error !== undefined)
        throw error;
    throw new Error('the worktree index refresh was aborted');
}
function compareText(left, right) {
    return left < right ? -1 : left > right ? 1 : 0;
}
function sha256Hex(data) {
    return createHash('sha256').update(data).digest('hex');
}
function freezeDigest(digest) {
    return Object.freeze({ ...digest });
}
function freezeEntry(entry) {
    return Object.freeze({ ...entry });
}
function missingDigest() {
    return freezeDigest({ mode: '000000', type: 'missing', digest: 'missing' });
}
function fileModeFromStat(executable, indexMode) {
    if (indexMode === '100755' || indexMode === '100644') {
        if (process.platform === 'win32')
            return indexMode;
    }
    return executable ? '100755' : '100644';
}
function typeFromMode(mode) {
    if (mode === '120000')
        return 'symlink';
    if (mode === '160000')
        return 'gitlink';
    return 'file';
}
function resolveInside(root, path) {
    if (path === '' || path.includes('\0') || isAbsolute(path))
        return undefined;
    const target = resolve(root, ...path.split('/'));
    const rel = relative(root, target);
    if (rel === '' || rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)) {
        return undefined;
    }
    return target;
}
function normalizeInvalidationPath(root, raw) {
    if (raw === '' || raw.includes('\0'))
        return undefined;
    if (isAbsolute(raw)) {
        const rel = relative(root, resolve(raw)).split(sep).join('/');
        if (rel === '')
            return '.';
        if (rel === '..' || rel.startsWith('../') || isAbsolute(rel))
            return undefined;
        return rel;
    }
    const normalized = raw.split(sep).join('/').replace(/^\.\//u, '').replace(/\/+$/u, '');
    if (normalized === '' || normalized === '.')
        return '.';
    return normalized;
}
function invalidatedPathMatches(invalidated, path) {
    if (invalidated === '.' || invalidated === '*')
        return true;
    return path === invalidated || path.startsWith(`${invalidated}/`);
}
function parseStatus(raw) {
    const tokens = raw.toString('utf8').split('\0');
    const records = [];
    let complete = true;
    for (let index = 0; index < tokens.length; index += 1) {
        const token = tokens[index] ?? '';
        if (token === '')
            continue;
        if (token.length < 4 || token[2] !== ' ') {
            complete = false;
            continue;
        }
        const code = token.slice(0, 2);
        const path = token.slice(3);
        if (path === '') {
            complete = false;
            continue;
        }
        let originalPath;
        if (code.includes('R') || code.includes('C')) {
            originalPath = tokens[index + 1];
            index += 1;
            if (originalPath === undefined || originalPath === '') {
                complete = false;
                originalPath = undefined;
            }
        }
        if (ignoredForDigest(path) || (originalPath !== undefined && ignoredForDigest(originalPath))) {
            continue;
        }
        records.push({
            code,
            path,
            ...(originalPath === undefined ? {} : { originalPath }),
        });
    }
    return { records, complete };
}
function parseIndex(raw) {
    const records = [];
    let complete = true;
    const seen = new Set();
    for (const token of raw.toString('utf8').split('\0')) {
        if (token === '')
            continue;
        const tab = token.indexOf('\t');
        if (tab < 0) {
            complete = false;
            continue;
        }
        const meta = token.slice(0, tab).split(' ');
        if (meta.length !== 3) {
            complete = false;
            continue;
        }
        const [mode, oid, stage] = meta;
        const path = token.slice(tab + 1);
        if (mode === undefined ||
            oid === undefined ||
            stage === undefined ||
            !TRACKED_MODES.has(mode) ||
            !OID_RE.test(oid) ||
            !/^[0-3]$/u.test(stage) ||
            path === '') {
            complete = false;
            continue;
        }
        if (stage !== '0' || seen.has(path)) {
            complete = false;
            if (stage !== '0')
                continue;
        }
        if (ignoredForDigest(path))
            continue;
        seen.add(path);
        records.push({ path, mode, oid, stage });
    }
    return { records, complete };
}
function statusKey(raw) {
    const parsed = parseStatus(raw);
    return JSON.stringify([
        parsed.complete,
        parsed.records.map((record) => [record.code, record.path, record.originalPath ?? null]),
    ]);
}
/**
 * Per-worktree incremental index. `refresh` always reconciles the Git view;
 * content hashing is cached by immutable digest entries and re-run only for
 * invalidated, newly dirty or explicitly full-refreshed entries.
 */
export class WorktreeIndex {
    root;
    runGit;
    repositoryIdentity;
    worktreeIdentity;
    headOid;
    indexRevision = '';
    generation = 0;
    trackedEntries = new Map();
    dirtyEntries = new Map();
    untrackedEntries = new Map();
    contentDigests = new Map();
    completeness = false;
    invalidatedPaths = new Set();
    digestCache = new Map();
    gitDigestCache = new Map();
    identityPromises = new Map();
    refreshQueue = Promise.resolve();
    hasState = false;
    hasGitlinks = false;
    lastStatus;
    gitIdentityKey = '';
    indexPath = '';
    statHints = new Map();
    canonicalCache;
    constructor(root, runGit = defaultGit) {
        this.root = resolve(root);
        this.runGit = runGit;
        this.repositoryIdentity = this.root;
        this.worktreeIdentity = this.root;
    }
    /** Mark paths as possibly changed. Content is verified by the next refresh. */
    invalidate(paths) {
        const normalized = [];
        for (const raw of paths) {
            const path = normalizeInvalidationPath(this.root, raw);
            if (path === undefined)
                continue;
            normalized.push(path);
            for (const cachedPath of [...this.digestCache.keys()]) {
                if (invalidatedPathMatches(path, cachedPath))
                    this.digestCache.delete(cachedPath);
            }
        }
        if (normalized.length === 0)
            return;
        for (const path of normalized)
            this.invalidatedPaths.add(path);
        this.generation += 1;
    }
    async refresh(options = {}) {
        const run = this.refreshQueue.then(() => this.runRefresh(options), () => this.runRefresh(options));
        this.refreshQueue = run.then(() => undefined, () => undefined);
        return run;
    }
    /** Inputs for the immutable snapshot key; excludes the invalidation counter. */
    snapshotKeyInputs() {
        return {
            repositoryIdentity: this.repositoryIdentity,
            worktreeIdentity: this.worktreeIdentity,
            headOid: this.headOid,
            verifiedInputsDigest: this.canonicalDigest(),
            completeness: this.completeness,
        };
    }
    /** Deterministic digest over identities, HEAD/index state and verified inputs. */
    canonicalDigest() {
        if (this.canonicalCache !== undefined)
            return this.canonicalCache;
        const files = [...this.contentDigests.entries()]
            .sort(([left], [right]) => compareText(left, right))
            .map(([path, entry]) => [
            path,
            entry.mode,
            entry.type,
            entry.digest,
            entry.sha256 ?? null,
            entry.size ?? null,
            entry.blobOid ?? null,
        ]);
        const dirty = [...this.dirtyEntries.values()]
            .sort((left, right) => compareText(left.path, right.path))
            .map((entry) => [entry.path, entry.status ?? '', entry.originalPath ?? null]);
        const untracked = [...this.untrackedEntries.keys()].sort(compareText);
        const canonical = JSON.stringify([
            INDEX_DIGEST_DOMAIN,
            this.repositoryIdentity,
            this.worktreeIdentity,
            this.headOid ?? null,
            this.indexRevision,
            this.completeness,
            files,
            dirty,
            untracked,
        ]);
        const digest = sha256Hex(canonical);
        this.canonicalCache = digest;
        return digest;
    }
    identity() {
        const existing = this.identityPromises.get(this.root);
        if (existing !== undefined)
            return existing;
        const pending = (async () => {
            const worktreeIdentity = await realpath(this.root).catch(() => this.root);
            try {
                const raw = (await this.runGit(['rev-parse', '--git-common-dir'], this.root))
                    .toString('utf8')
                    .trim();
                if (raw === '') {
                    return { repositoryIdentity: worktreeIdentity, worktreeIdentity, proven: false };
                }
                const common = isAbsolute(raw) ? raw : resolve(this.root, raw);
                const repositoryIdentity = await realpath(common).catch(() => common);
                return { repositoryIdentity, worktreeIdentity, proven: true };
            }
            catch {
                return { repositoryIdentity: worktreeIdentity, worktreeIdentity, proven: false };
            }
        })();
        this.identityPromises.set(this.root, pending);
        return pending;
    }
    gitDigest(mode, oid) {
        const key = `${mode}:${oid}`;
        const cached = this.gitDigestCache.get(key);
        if (cached !== undefined)
            return cached;
        const digest = freezeDigest({
            mode,
            type: typeFromMode(mode),
            digest: `git-blob:${oid}`,
            blobOid: oid,
        });
        this.gitDigestCache.set(key, digest);
        return digest;
    }
    async runRefresh(options) {
        const { full = false, reconcile = false, signal } = options;
        signal?.throwIfAborted();
        const pendingInvalidations = new Set(this.invalidatedPaths);
        this.invalidatedPaths.clear();
        try {
            const identity = await this.identity();
            throwIfAborted(signal);
            if (!identity.proven)
                this.identityPromises.delete(this.root);
            this.worktreeIdentity = identity.worktreeIdentity;
            this.repositoryIdentity = identity.repositoryIdentity;
            let complete = identity.proven;
            let headOid;
            let treeOid;
            let refIdentity = '';
            let identityProbeOk = false;
            try {
                const raw = await this.runGit(['rev-parse', 'HEAD', 'HEAD^{tree}'], this.root, signal);
                const lines = raw
                    .toString('utf8')
                    .trim()
                    .split(/\r?\n/u)
                    .map((line) => line.trim())
                    .filter((line) => line !== '');
                if (lines.length >= 2 && OID_RE.test(lines[0] ?? '') && OID_RE.test(lines[1] ?? '')) {
                    headOid = lines[0];
                    treeOid = lines[1];
                    identityProbeOk = true;
                }
            }
            catch (error) {
                throwIfAborted(signal, error);
            }
            throwIfAborted(signal);
            try {
                const symbolic = (await this.runGit(['symbolic-ref', '-q', 'HEAD'], this.root, signal))
                    .toString('utf8')
                    .trim();
                refIdentity = symbolic === '' ? (headOid === undefined ? 'unborn' : 'detached') : symbolic;
            }
            catch (error) {
                throwIfAborted(signal, error);
                refIdentity = headOid === undefined ? 'unborn' : `detached:${headOid}`;
            }
            throwIfAborted(signal);
            let indexFileDigest;
            try {
                if (this.indexPath === '') {
                    const raw = (await this.runGit(['rev-parse', '--git-path', 'index'], this.root, signal))
                        .toString('utf8')
                        .trim();
                    if (raw === '')
                        throw new Error('index path unavailable');
                    this.indexPath = isAbsolute(raw) ? raw : resolve(this.root, raw);
                }
                indexFileDigest = await fileDigestOf(this.indexPath);
                if (indexFileDigest === undefined)
                    identityProbeOk = false;
            }
            catch (error) {
                throwIfAborted(signal, error);
                identityProbeOk = false;
            }
            const identityKey = identityProbeOk &&
                headOid !== undefined &&
                treeOid !== undefined &&
                indexFileDigest !== undefined
                ? `${headOid}:${treeOid}:${refIdentity}:${indexFileDigest}`
                : '';
            if (!full &&
                !this.hasGitlinks &&
                this.completeness &&
                pendingInvalidations.size === 0 &&
                this.hasState &&
                identityKey !== '' &&
                identityKey === this.gitIdentityKey &&
                (await this.statHintsMatch(signal))) {
                if (!reconcile)
                    return this;
                if (this.lastStatus !== undefined) {
                    let reconciledStatus;
                    try {
                        reconciledStatus = await this.runGit(['status', '--porcelain=v1', '-z', '--untracked-files=all'], this.root, signal);
                    }
                    catch (error) {
                        throwIfAborted(signal, error);
                    }
                    throwIfAborted(signal);
                    if (reconciledStatus !== undefined && statusKey(reconciledStatus) === this.lastStatus) {
                        return this;
                    }
                }
            }
            const specificInvalidations = [...pendingInvalidations].filter((path) => path !== '.' && path !== '*' && path !== '..');
            for (let attempt = 0; attempt < 3; attempt += 1) {
                complete = identity.proven;
                const walkFull = full || attempt > 0;
                let statusRaw;
                let indexRaw;
                if (headOid === undefined)
                    complete = false;
                signal?.throwIfAborted();
                try {
                    statusRaw = await this.runGit(['status', '--porcelain=v1', '-z', '--untracked-files=all'], this.root, signal);
                }
                catch (error) {
                    throwIfAborted(signal, error);
                    complete = false;
                }
                signal?.throwIfAborted();
                try {
                    indexRaw = await this.runGit(['ls-files', '-s', '-z'], this.root, signal);
                }
                catch (error) {
                    throwIfAborted(signal, error);
                    complete = false;
                }
                signal?.throwIfAborted();
                const parsedIndex = indexRaw === undefined ? { records: [], complete: false } : parseIndex(indexRaw);
                if (!parsedIndex.complete)
                    complete = false;
                const hasGitlinks = parsedIndex.records.some((record) => record.mode === '160000');
                const parsedStatus = statusRaw === undefined ? { records: [], complete: false } : parseStatus(statusRaw);
                if (!parsedStatus.complete)
                    complete = false;
                const indexByPath = new Map();
                for (const record of parsedIndex.records)
                    indexByPath.set(record.path, record);
                const dirtyByPath = new Map();
                for (const record of parsedStatus.records) {
                    if (record.code === '??' || record.code === '!!')
                        continue;
                    if (UNMERGED_CODES.has(record.code))
                        complete = false;
                    dirtyByPath.set(record.path, record);
                }
                const tracked = new Map();
                const dirty = new Map();
                const untracked = new Map();
                const digests = new Map();
                const state = {
                    complete,
                    unstable: false,
                    observedHints: new Map(),
                };
                const addDigest = (path, digest) => {
                    const entry = freezeEntry({ path, ...digest });
                    digests.set(path, digest);
                    return entry;
                };
                for (const record of parsedIndex.records) {
                    if (dirtyByPath.has(record.path))
                        continue;
                    const absolute = resolveInside(this.root, record.path);
                    if (this.hasState && absolute !== undefined && record.mode !== '160000') {
                        const explicitlyInvalidated = specificInvalidations.some((path) => invalidatedPathMatches(path, record.path));
                        const previouslySyntheticDirty = this.dirtyEntries.has(record.path);
                        const oldHint = this.statHints.get(absolute);
                        if (explicitlyInvalidated ||
                            previouslySyntheticDirty ||
                            oldHint !== (await absoluteStatHint(absolute))) {
                            const currentOid = await gitBlobOidOf(absolute, record.oid, signal);
                            if (currentOid !== record.oid) {
                                signal?.throwIfAborted();
                                const digest = await this.workingDigest(record.path, { full: true, invalidated: true, signal, indexRecord: record, state }, this.digestCache);
                                const entry = addDigest(record.path, digest);
                                dirty.set(record.path, freezeEntry({ ...entry, status: digest.type === 'missing' ? ' D' : ' M' }));
                                if (digest.type !== 'missing')
                                    tracked.set(record.path, entry);
                                continue;
                            }
                        }
                    }
                    const entry = addDigest(record.path, this.gitDigest(record.mode, record.oid));
                    tracked.set(record.path, entry);
                }
                for (const record of parsedStatus.records) {
                    if (record.code === '!!')
                        continue;
                    signal?.throwIfAborted();
                    if (record.code === '??') {
                        const digest = await this.workingDigest(record.path, {
                            full: walkFull,
                            invalidated: [...pendingInvalidations].some((path) => invalidatedPathMatches(path, record.path)),
                            signal,
                            indexRecord: undefined,
                            state,
                        }, this.digestCache);
                        const entry = addDigest(record.path, digest);
                        untracked.set(record.path, entry);
                        continue;
                    }
                    const indexRecord = indexByPath.get(record.path);
                    tracked.delete(record.path);
                    const digest = await this.workingDigest(record.path, {
                        full: walkFull,
                        invalidated: [...pendingInvalidations].some((path) => invalidatedPathMatches(path, record.path)),
                        signal,
                        indexRecord,
                        state,
                    }, this.digestCache);
                    const entry = addDigest(record.path, digest);
                    dirty.set(record.path, freezeEntry({
                        ...entry,
                        status: record.code,
                        ...(record.originalPath === undefined ? {} : { originalPath: record.originalPath }),
                    }));
                    if (indexRecord !== undefined && digest.type !== 'missing') {
                        tracked.set(record.path, entry);
                    }
                }
                const watchedPaths = new Set();
                for (const path of indexByPath.keys())
                    watchedPaths.add(path);
                for (const path of tracked.keys())
                    watchedPaths.add(path);
                for (const path of dirty.keys())
                    watchedPaths.add(path);
                for (const path of untracked.keys())
                    watchedPaths.add(path);
                for (const record of parsedStatus.records) {
                    watchedPaths.add(record.path);
                    if (record.originalPath !== undefined)
                        watchedPaths.add(record.originalPath);
                }
                const watchedDirectories = new Set([this.root]);
                for (const path of watchedPaths) {
                    const absolute = resolveInside(this.root, path);
                    if (absolute === undefined)
                        continue;
                    let current = dirname(absolute);
                    for (;;) {
                        if (current === this.root) {
                            watchedDirectories.add(this.root);
                            break;
                        }
                        const rel = relative(this.root, current);
                        if (rel === '' || rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel))
                            break;
                        watchedDirectories.add(current);
                        const next = dirname(current);
                        if (next === current)
                            break;
                        current = next;
                    }
                }
                const hintTargets = new Set(watchedDirectories);
                for (const path of watchedPaths) {
                    const absolute = resolveInside(this.root, path);
                    if (absolute !== undefined)
                        hintTargets.add(absolute);
                }
                for (const directory of await extraDirectoriesForIndex(this.root, this.runGit, signal)) {
                    hintTargets.add(directory);
                }
                const statHints = await collectStatHints([...hintTargets]);
                let unstable = state.unstable;
                if (!unstable) {
                    for (const [absolute, expectedHint] of state.observedHints) {
                        if (statHints.get(absolute) !== expectedHint) {
                            unstable = true;
                            break;
                        }
                    }
                }
                if (unstable) {
                    if (attempt < 2)
                        continue;
                    throw new Error('the worktree index could not be stabilized while reading working files');
                }
                // Reconcile Git status after the stat-hint snapshot. A file created
                // between the first status and the hints would otherwise be stored with
                // hints that already include its directory mutation, letting every
                // later warm refresh accept a missing entry.
                if (statusRaw !== undefined) {
                    let reconciledStatus;
                    try {
                        reconciledStatus = await this.runGit(['status', '--porcelain=v1', '-z', '--untracked-files=all'], this.root, signal);
                    }
                    catch (error) {
                        throwIfAborted(signal, error);
                    }
                    throwIfAborted(signal);
                    if (reconciledStatus === undefined ||
                        statusKey(reconciledStatus) !== statusKey(statusRaw)) {
                        if (attempt < 2)
                            continue;
                        throw new Error('the worktree index could not be reconciled with Git status');
                    }
                }
                complete = complete && state.complete;
                this.headOid = headOid;
                this.indexRevision = indexRaw === undefined ? '' : sha256Hex(indexRaw);
                this.trackedEntries = tracked;
                this.dirtyEntries = dirty;
                this.untrackedEntries = untracked;
                this.contentDigests = digests;
                this.completeness = complete;
                this.gitIdentityKey = identityKey;
                this.hasGitlinks = hasGitlinks;
                this.statHints = statHints;
                this.lastStatus = statusRaw === undefined ? undefined : statusKey(statusRaw);
                this.hasState = true;
                this.canonicalCache = undefined;
                return this;
            }
            throw new Error('the worktree index refresh did not stabilize');
        }
        catch (error) {
            for (const path of pendingInvalidations)
                this.invalidatedPaths.add(path);
            if (signal?.aborted === true)
                throw signal.reason ?? error;
            throw error;
        }
    }
    async statHintsMatch(signal) {
        const entries = [...this.statHints.entries()];
        let cursor = 0;
        let match = true;
        const worker = async () => {
            for (;;) {
                if (!match)
                    return;
                throwIfAborted(signal);
                const index = cursor;
                cursor += 1;
                const entry = entries[index];
                if (entry === undefined)
                    return;
                if ((await absoluteStatHint(entry[0])) !== entry[1]) {
                    match = false;
                    return;
                }
            }
        };
        await Promise.all(Array.from({ length: Math.min(STAT_HINT_CONCURRENCY, Math.max(1, entries.length)) }, () => worker()));
        return match;
    }
    async workingDigest(path, options, cache) {
        const { full, invalidated, signal, indexRecord, state } = options;
        const absolute = resolveInside(this.root, path);
        if (absolute === undefined) {
            state.complete = false;
            return missingDigest();
        }
        let info;
        try {
            info = await lstat(absolute, { bigint: true });
        }
        catch (error) {
            throwIfAborted(signal, error);
            if (isMissingPathError(error)) {
                state.observedHints.set(absolute, 'missing');
                const signature = 'missing';
                const cached = cache.get(path);
                if (!full && !invalidated && cached?.signature === signature)
                    return cached.digest;
                const digest = missingDigest();
                cache.set(path, { signature, digest });
                return digest;
            }
            state.complete = false;
            return missingDigest();
        }
        throwIfAborted(signal);
        const beforeHint = hintFromStats(info);
        let type;
        let mode;
        if (info.isSymbolicLink()) {
            type = 'symlink';
            mode = '120000';
        }
        else if (info.isFile()) {
            type = 'file';
            mode = fileModeFromStat((info.mode & 73n) !== 0n, indexRecord?.mode);
        }
        else if (info.isDirectory() && indexRecord?.mode === '160000') {
            state.complete = false;
            const signature = `gitlink-dir:${statHintOf(info)}`;
            const cached = cache.get(path);
            if (!full && !invalidated && cached?.signature === signature) {
                state.observedHints.set(absolute, beforeHint);
                return cached.digest;
            }
            const digest = freezeDigest({
                mode: '160000',
                type: 'gitlink',
                digest: `gitlink-dirty:${indexRecord.oid}`,
                blobOid: indexRecord.oid,
            });
            cache.set(path, { signature, digest });
            state.observedHints.set(absolute, beforeHint);
            return digest;
        }
        else {
            state.complete = false;
            return missingDigest();
        }
        const signature = `worktree:${type}:${mode}:${statHintOf(info)}`;
        const cached = cache.get(path);
        if (!full && !invalidated && cached?.signature === signature) {
            state.observedHints.set(absolute, beforeHint);
            return cached.digest;
        }
        let digest;
        if (type === 'symlink') {
            digest = await hashSymlink(absolute, mode, state, signal);
        }
        else {
            digest = await hashRegularFile(absolute, mode, state, signal);
        }
        if (digest.digest === 'unreadable')
            return digest;
        let afterInfo;
        try {
            afterInfo = await lstat(absolute, { bigint: true });
        }
        catch (error) {
            throwIfAborted(signal, error);
            afterInfo = undefined;
        }
        throwIfAborted(signal);
        const statChanged = afterInfo === undefined ||
            hintFromStats(afterInfo) !== beforeHint ||
            (type === 'file' && digest.size !== Number(afterInfo.size));
        if (statChanged) {
            state.unstable = true;
            return digest;
        }
        state.observedHints.set(absolute, beforeHint);
        cache.set(path, { signature, digest });
        return digest;
    }
}
async function hashRegularFile(absolute, mode, state, signal) {
    const contentHash = createHash('sha256');
    const digestHash = createHash('sha256');
    digestHash.update(`${INDEX_DIGEST_DOMAIN}\0${mode}\0file\0`);
    let size = 0;
    try {
        const stream = createReadStream(absolute, signal === undefined ? undefined : { signal });
        for await (const chunk of stream) {
            throwIfAborted(signal);
            const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
            contentHash.update(bytes);
            digestHash.update(bytes);
            size += bytes.length;
        }
    }
    catch (error) {
        throwIfAborted(signal, error);
        state.complete = false;
        return freezeDigest({
            mode,
            type: 'file',
            digest: 'unreadable',
            size: 0,
        });
    }
    return freezeDigest({
        mode,
        type: 'file',
        digest: `sha256:${digestHash.digest('hex')}`,
        sha256: contentHash.digest('hex'),
        size,
    });
}
async function hashSymlink(absolute, mode, state, signal) {
    let target;
    try {
        target = await readlink(absolute);
    }
    catch (error) {
        throwIfAborted(signal, error);
        state.complete = false;
        return freezeDigest({
            mode,
            type: 'symlink',
            digest: 'unreadable',
        });
    }
    throwIfAborted(signal);
    const bytes = Buffer.from(target, 'utf8');
    const digestHash = createHash('sha256');
    digestHash.update(`${INDEX_DIGEST_DOMAIN}\0${mode}\0symlink\0`);
    digestHash.update(bytes);
    return freezeDigest({
        mode,
        type: 'symlink',
        digest: `sha256:${digestHash.digest('hex')}`,
        sha256: sha256Hex(bytes),
        size: bytes.length,
    });
}
