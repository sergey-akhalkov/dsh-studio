import { randomUUID } from 'node:crypto';
import { access, mkdir, readdir, readFile, rename, rm, rmdir, unlink, writeFile, } from 'node:fs/promises';
import { dirname, join } from 'node:path';
/**
 * Cross-process advisory file lock in one workspace's `.dsh/workflows` store.
 * The lock directory is published atomically with a token-named owner file;
 * only that owner file is removed on release, so a concurrent reader cannot
 * block release on Windows and a late release cannot touch a successor.
 */
export class AdmissionLockError extends Error {
    name = 'AdmissionLockError';
}
const DEFAULT_TIMEOUT_MS = 5_000;
const DEFAULT_POLL_MS = 20;
const DEFAULT_STALE_MS = 120_000;
const sleep = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds));
export function fileLockPath(workspace, name) {
    if (!/^[A-Za-z0-9._-]+$/u.test(name))
        throw new AdmissionLockError('invalid lock name');
    return join(workspace, '.dsh', 'workflows', 'locks', `${name}.lock`);
}
async function ownerInfo(lock) {
    let entries;
    try {
        entries = await readdir(lock);
    }
    catch (error) {
        if (error.code === 'ENOENT')
            return null;
        return undefined;
    }
    const current = entries.filter((entry) => /^owner\..+\.json$/u.test(entry)).sort();
    if (current.length > 1)
        return undefined;
    const entry = current[0] ?? (entries.includes('owner.json') ? 'owner.json' : undefined);
    if (entry === undefined)
        return entries.length === 0 ? null : undefined;
    try {
        const parsed = JSON.parse(await readFile(join(lock, entry), 'utf8'));
        if (typeof parsed !== 'object' || parsed === null)
            return undefined;
        const record = parsed;
        const pid = record.pid;
        if (typeof pid !== 'number' || !Number.isInteger(pid) || pid <= 0)
            return undefined;
        return {
            entry,
            pid,
            ...(typeof record.at === 'number' && Number.isFinite(record.at) ? { at: record.at } : {}),
            ...(typeof record.token === 'string' && /^[A-Za-z0-9_-]+$/u.test(record.token)
                ? { token: record.token }
                : {}),
        };
    }
    catch (error) {
        if (error.code === 'ENOENT')
            return null;
        return undefined;
    }
}
async function removeEmptyLockDir(lock) {
    try {
        await rmdir(lock);
        return true;
    }
    catch (error) {
        return error.code === 'ENOENT';
    }
}
async function markerExists(marker) {
    try {
        await access(marker);
        return true;
    }
    catch {
        return false;
    }
}
/** Reclaim only the exact owner file proven dead; never a successor's file. */
async function reclaimDeadLock(lock, staleMs) {
    const owner = await ownerInfo(lock);
    if (owner === null)
        return removeEmptyLockDir(lock);
    if (owner === undefined)
        return false;
    const marker = owner.token === undefined ? undefined : `${lock}.released.${owner.token}`;
    let dead = marker !== undefined && (await markerExists(marker));
    if (!dead && owner.at !== undefined && Date.now() - owner.at >= staleMs)
        dead = true;
    if (!dead) {
        try {
            process.kill(owner.pid, 0);
        }
        catch (error) {
            dead = error.code === 'ESRCH';
        }
    }
    if (!dead)
        return false;
    try {
        await unlink(join(lock, owner.entry));
    }
    catch (error) {
        if (error.code !== 'ENOENT')
            return false;
    }
    const removed = await removeEmptyLockDir(lock);
    if (removed && marker !== undefined)
        await rm(marker, { force: true }).catch(() => undefined);
    return removed;
}
const localQueues = new Map();
function releaseLocalQueue(lock, queue) {
    const next = queue.waiters.shift();
    if (next !== undefined) {
        next();
        return;
    }
    if (localQueues.get(lock) === queue)
        localQueues.delete(lock);
}
async function enterLocalQueue(lock, deadline, cancelled, pollMs) {
    if (cancelled())
        throw new AdmissionLockError('the lock wait was stopped');
    if (Date.now() >= deadline)
        throw new AdmissionLockError('the workflow lock is held by another process');
    const existing = localQueues.get(lock);
    if (existing === undefined) {
        const queue = { waiters: [] };
        localQueues.set(lock, queue);
        return () => releaseLocalQueue(lock, queue);
    }
    const queue = existing;
    return await new Promise((resolve, reject) => {
        let settled = false;
        const waiter = () => {
            if (settled)
                return;
            settled = true;
            clearInterval(timer);
            resolve(() => releaseLocalQueue(lock, queue));
        };
        const timer = setInterval(() => {
            if (settled)
                return;
            const stopped = cancelled();
            if (stopped || Date.now() >= deadline) {
                settled = true;
                clearInterval(timer);
                const index = queue.waiters.indexOf(waiter);
                if (index !== -1)
                    queue.waiters.splice(index, 1);
                reject(new AdmissionLockError(stopped
                    ? 'the lock wait was stopped'
                    : 'the workflow lock is held by another process'));
            }
        }, Math.min(pollMs, 20));
        queue.waiters.push(waiter);
    });
}
export async function acquireFileLock(workspace, name, options = {}) {
    const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    const pollMs = options.pollMs ?? DEFAULT_POLL_MS;
    const staleMs = options.staleMs ?? DEFAULT_STALE_MS;
    const lock = fileLockPath(workspace, name);
    const token = `${String(process.pid)}-${randomUUID()}`;
    const ownerEntry = `owner.${token}.json`;
    const staged = `${lock}.${token}.tmp`;
    const deadline = Date.now() + timeoutMs;
    const cancelled = () => options.signal?.aborted === true || options.stopped?.() === true;
    await mkdir(dirname(lock), { recursive: true });
    // Serialize local callers first: one waiter per process polls the file lock,
    // and every waiter gets the workspace in FIFO order instead of starving.
    const releaseLocal = await enterLocalQueue(lock, deadline, cancelled, pollMs);
    try {
        await mkdir(staged);
        await writeFile(join(staged, ownerEntry), JSON.stringify({ token, pid: process.pid, at: Date.now() }));
        const releaseFile = async () => {
            const ownerPath = join(lock, ownerEntry);
            let owner;
            try {
                owner = JSON.parse(await readFile(ownerPath, 'utf8'));
            }
            catch {
                return;
            }
            if (typeof owner !== 'object' ||
                owner === null ||
                owner.token !== token) {
                return;
            }
            let removed = false;
            for (let attempt = 0; attempt < 20; attempt += 1) {
                try {
                    await unlink(ownerPath);
                    removed = true;
                    break;
                }
                catch (error) {
                    const code = error.code;
                    if (code === 'ENOENT')
                        return;
                    if (code === 'EPERM' || code === 'EBUSY' || code === 'EACCES' || code === 'ENOTEMPTY') {
                        // On Windows a transient handle can delay the owner-file removal.
                        await sleep(5);
                        continue;
                    }
                    return;
                }
            }
            if (!removed) {
                // A token-scoped marker outside the directory lets waiters reclaim this
                // exact owner without touching a successor that may have taken the path.
                await writeFile(`${lock}.released.${token}`, '').catch(() => undefined);
                return;
            }
            await removeEmptyLockDir(lock);
        };
        let released = false;
        const release = async () => {
            if (released)
                return;
            released = true;
            try {
                await releaseFile();
            }
            finally {
                releaseLocal();
            }
        };
        for (;;) {
            if (cancelled())
                throw new AdmissionLockError('the lock wait was stopped');
            try {
                await rename(staged, lock);
                return release;
            }
            catch (error) {
                const code = error.code;
                if (code !== 'EEXIST' && code !== 'EPERM' && code !== 'ENOTEMPTY' && code !== 'EACCES') {
                    throw new AdmissionLockError(`the workflow lock could not be taken: ${String(error)}`);
                }
                if (await reclaimDeadLock(lock, staleMs))
                    continue;
                if (Date.now() >= deadline) {
                    throw new AdmissionLockError('the workflow lock is held by another process');
                }
                await sleep(pollMs);
            }
        }
    }
    catch (error) {
        await rm(staged, { recursive: true, force: true }).catch(() => undefined);
        releaseLocal();
        if (error instanceof AdmissionLockError)
            throw error;
        throw new AdmissionLockError(`the workflow lock owner could not be written: ${String(error)}`);
    }
}
