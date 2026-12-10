import { lstat, opendir } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { canonicalPath, samePath } from './git.js';
/** Defaults for one scan and the cache lifetime. */
export const DEFAULT_MAX_SIZE_FILES = 20_000;
export const DEFAULT_MAX_SIZE_ELAPSED_MS = 5_000;
export const DEFAULT_SIZES_FRESH_MS = 120_000;
function errorText(error) {
    return error instanceof Error ? error.message : String(error);
}
/** Whether `path` is one of the excluded roots. */
function excluded(path, roots) {
    return roots.some((root) => samePath(root, path));
}
/** Whether any component above `root` makes the root itself a journey through a link. */
async function ancestorsAreDirect(path) {
    // The root's own final component is checked separately; a junction above it
    // would otherwise make every traversal read another location.
    let current = resolve(path);
    for (;;) {
        const parent = resolve(current, '..');
        if (parent === current)
            return true;
        try {
            const stats = await lstat(parent, { bigint: true });
            if (stats.isSymbolicLink())
                return false;
            if (!stats.isDirectory())
                return false;
        }
        catch {
            return false;
        }
        current = parent;
    }
}
/** Measure one checkout; never follows a symlink or junction. */
export async function measureCheckout(options) {
    const now = options.now ?? Date.now;
    const started = now();
    const maxFiles = options.maxFiles ?? DEFAULT_MAX_SIZE_FILES;
    const maxElapsedMs = options.maxElapsedMs ?? DEFAULT_MAX_SIZE_ELAPSED_MS;
    const excludedRoots = await Promise.all((options.excludeRoots ?? []).map((path) => canonicalPath(path)));
    const failed = (reason) => ({
        bytes: null,
        measuredAt: now(),
        partial: true,
        reason,
    });
    let rootStats;
    try {
        rootStats = await lstat(options.root);
    }
    catch (error) {
        return failed(`the checkout root could not be inspected: ${errorText(error)}`);
    }
    // A checkout root that is itself a link is not traversed: it could point at
    // another repository (or outside every registered owner).
    if (rootStats.isSymbolicLink() || !rootStats.isDirectory()) {
        return failed('the checkout root resolves through a link or is not a directory');
    }
    if (!(await ancestorsAreDirect(options.root))) {
        return failed('the checkout root resolves through a link or junction above it');
    }
    const rootBig = await lstat(options.root, { bigint: true }).catch(() => undefined);
    if (rootBig === undefined)
        return failed('the checkout root could not be inspected');
    const pending = [
        {
            path: options.root,
            compare: await canonicalPath(options.root),
            dev: rootBig.dev,
            ino: rootBig.ino,
        },
    ];
    let files = 0;
    let bytes = 0;
    let stop;
    while (pending.length > 0 && stop === undefined) {
        if (now() - started >= maxElapsedMs) {
            stop = `the scan took longer than ${String(maxElapsedMs)} ms`;
            break;
        }
        const current = pending.pop();
        // A queued directory can be replaced between enumeration and opening; a
        // different object or a link is not the directory this scan queued.
        let currentStats;
        try {
            currentStats = await lstat(current.path, { bigint: true });
        }
        catch (error) {
            if (current.path === options.root) {
                return failed(`the checkout root disappeared: ${errorText(error)}`);
            }
            if (error.code === 'ENOENT')
                continue;
            stop = `the directory "${current.path}" could not be inspected: ${errorText(error)}`;
            continue;
        }
        if (currentStats.isSymbolicLink() ||
            !currentStats.isDirectory() ||
            currentStats.dev !== current.dev ||
            currentStats.ino !== current.ino) {
            if (current.path === options.root) {
                return failed('the checkout root changed to a link or another directory');
            }
            stop = `the directory "${current.path}" changed while the scan ran`;
            break;
        }
        let directory;
        try {
            directory = await opendir(current.path);
        }
        catch (error) {
            if (error.code !== 'ENOENT') {
                stop = `the directory "${current.path}" could not be read: ${errorText(error)}`;
            }
            continue;
        }
        try {
            for await (const entry of directory) {
                if (files >= maxFiles) {
                    stop = `more than ${String(maxFiles)} files; the scan is incomplete`;
                    break;
                }
                if (now() - started >= maxElapsedMs) {
                    stop = `the scan took longer than ${String(maxElapsedMs)} ms`;
                    break;
                }
                const absolute = join(current.path, entry.name);
                // The walk keeps the caller's path form for I/O; the exclusion decisions
                // compare canonical forms, or an alias (short 8.3, junction) misses.
                const compare = join(current.compare, entry.name);
                // Dirents for junctions may report both; the link check wins so a
                // directory link is never descended into.
                if (entry.isSymbolicLink())
                    continue;
                if (entry.isDirectory()) {
                    if (excluded(compare, excludedRoots))
                        continue;
                    const childStats = await lstat(absolute, { bigint: true }).catch(() => undefined);
                    if (childStats === undefined || childStats.isSymbolicLink())
                        continue;
                    pending.push({ path: absolute, compare, dev: childStats.dev, ino: childStats.ino });
                    continue;
                }
                if (!entry.isFile())
                    continue;
                let stats;
                try {
                    stats = await lstat(absolute);
                }
                catch (error) {
                    if (error.code === 'ENOENT')
                        continue;
                    stop = `the file "${absolute}" could not be inspected: ${errorText(error)}`;
                    break;
                }
                // A file replaced by a link between readdir and lstat is not followed.
                if (!stats.isFile())
                    continue;
                files += 1;
                bytes += stats.size;
            }
        }
        catch (error) {
            stop = `the directory "${current.path}" could not be read: ${errorText(error)}`;
        }
    }
    const measurement = {
        // A stopped scan that never established a file proves no byte count; a
        // partial scan with files keeps its measured lower bound.
        bytes: stop !== undefined && files === 0 ? null : bytes,
        measuredAt: now(),
        partial: stop !== undefined,
        ...(stop === undefined ? {} : { reason: stop }),
    };
    return measurement;
}
/** The path form a cache key compares: platform-resolved, case-folded on Windows. */
function keyPath(path) {
    const absolute = resolve(path);
    return process.platform === 'win32' ? absolute.toLowerCase() : absolute;
}
/** The measurement cache: the last scan, the last complete value, and their lifetime. */
export class SizeCache {
    now;
    freshMs;
    latest = new Map();
    complete = new Map();
    constructor(now = Date.now, freshMs = DEFAULT_SIZES_FRESH_MS) {
        this.now = now;
        this.freshMs = freshMs;
    }
    /**
     * One repository's path: the same pathname in another repository stays apart.
     * Both halves fold the platform path form, so a case-only respelling of a
     * registered root is the same measurement.
     */
    key(path, scope) {
        return `${keyPath(scope)}\u0000${keyPath(path)}`;
    }
    /**
     * The value to display: a partial rescan retains the last complete bytes and
     * adds the new failure reason. A partial value before any complete scan keeps
     * its measured lower bound; a failed root scan reports unknown (null).
     */
    get(path, scope = '') {
        const latest = this.latest.get(this.key(path, scope));
        if (latest === undefined)
            return undefined;
        const complete = this.complete.get(this.key(path, scope));
        if (latest.partial && complete !== undefined) {
            return {
                bytes: complete.bytes,
                measuredAt: latest.measuredAt,
                partial: true,
                reason: latest.reason ?? 'the latest scan stopped before it finished',
            };
        }
        return latest;
    }
    /** The stored value, without the last-complete substitution. */
    raw(path, scope = '') {
        return this.latest.get(this.key(path, scope));
    }
    /** Whether the last scan is still fresh. */
    isFresh(path, scope = '') {
        const value = this.latest.get(this.key(path, scope));
        return value !== undefined && this.now() - value.measuredAt < this.freshMs;
    }
    set(path, measurement, scope = '') {
        const key = this.key(path, scope);
        this.latest.set(key, measurement);
        if (!measurement.partial && measurement.bytes !== null) {
            this.complete.set(key, measurement);
        }
    }
    /** Forget one path's measurement; a replacement must not inherit it. */
    delete(path, scope = '') {
        const key = this.key(path, scope);
        this.latest.delete(key);
        this.complete.delete(key);
    }
    /** Forget every measurement of one repository scope, and no other repository's. */
    clearScope(scope) {
        const prefix = `${keyPath(scope)}\u0000`;
        for (const key of [...this.latest.keys()]) {
            if (key.startsWith(prefix))
                this.latest.delete(key);
        }
        for (const key of [...this.complete.keys()]) {
            if (key.startsWith(prefix))
                this.complete.delete(key);
        }
    }
    /** Forget every measurement; a replaced repository must start unmeasured. */
    clear() {
        this.latest.clear();
        this.complete.clear();
    }
}
/**
 * Measure every checkout of one workspace, reusing fresh cache entries unless
 * `rescan` is set. Registered checkouts are mutually excluded as scan roots, so
 * a parent scan stops at a nested checkout and every file has one owner.
 */
export async function measureWorkspace(checkouts, cache, options = {}) {
    const now = options.now ?? Date.now;
    const scope = options.scope ?? '';
    const roots = [...checkouts.map((checkout) => checkout.path), ...(options.extraRoots ?? [])];
    const measured = new Map();
    for (const checkout of checkouts) {
        // A registration version may have moved this root while earlier roots were
        // walked: do not start (or reuse) a walk under outdated bounds.
        if (options.shouldMeasure !== undefined && !options.shouldMeasure(checkout.path))
            continue;
        if (options.rescan !== true && cache.isFresh(checkout.path, scope)) {
            const cached = cache.get(checkout.path, scope);
            if (cached !== undefined) {
                measured.set(checkout.path, cached);
                continue;
            }
        }
        const measurement = await measureCheckout({
            root: checkout.path,
            excludeRoots: roots.filter((root) => !samePath(root, checkout.path)),
            now,
            ...(options.maxFiles === undefined ? {} : { maxFiles: options.maxFiles }),
            ...(options.maxElapsedMs === undefined ? {} : { maxElapsedMs: options.maxElapsedMs }),
        });
        // Bounds may have moved while the walk ran: such a result belongs to an
        // older registration version and is not written at all.
        if (options.accept !== undefined && !options.accept(checkout.path))
            continue;
        cache.set(checkout.path, measurement, scope);
        const display = cache.get(checkout.path, scope) ?? measurement;
        measured.set(checkout.path, display);
    }
    return measured;
}
/**
 * Sum several measurements; undefined when nothing was measured. A missing
 * measurement or a partial child makes the total partial; the bytes are a known
 * subtotal, never presented as exact.
 */
export function aggregateSizes(measurements) {
    let sawAttempt = false;
    let measured = false;
    let missing = false;
    let bytes = 0;
    let measuredAt = 0;
    const reasons = [];
    for (const measurement of measurements) {
        if (measurement === undefined) {
            missing = true;
            continue;
        }
        // A failed attempt still has a real time and reason; only a checkout that
        // was never measured leaves no timestamp. A never-measured workspace is
        // represented by undefined, never by 1970.
        sawAttempt = true;
        measuredAt = Math.max(measuredAt, measurement.measuredAt);
        if (measurement.bytes === null) {
            missing = true;
            if (measurement.reason !== undefined)
                reasons.push(measurement.reason);
            continue;
        }
        measured = true;
        bytes += measurement.bytes;
        if (measurement.partial) {
            reasons.push(measurement.reason ?? 'a scan stopped before it finished');
        }
    }
    if (!sawAttempt)
        return undefined;
    if (missing)
        reasons.push('some checkouts were not measured');
    return {
        bytes: measured ? bytes : null,
        measuredAt,
        partial: missing || reasons.length > 0,
        ...(reasons.length === 0 ? {} : { reason: reasons.join('; ') }),
    };
}
