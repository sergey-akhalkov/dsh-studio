import { createHash, randomUUID } from 'node:crypto';
import { closeSync, mkdirSync, openSync, readFileSync, renameSync, rmdirSync, rmSync, statSync, unlinkSync, writeFileSync, writeSync, } from 'node:fs';
import { join } from 'node:path';
export class OwnershipError extends Error {
    code;
    constructor(code, message) {
        super(message);
        this.code = code;
        this.name = 'OwnershipError';
    }
}
function defaultIsAlive(pid) {
    if (!Number.isInteger(pid) || pid <= 0)
        return false;
    try {
        process.kill(pid, 0);
        return true;
    }
    catch (error) {
        return error.code === 'EPERM';
    }
}
function sleepSync(ms) {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}
function readLock(lockPath) {
    let text;
    try {
        text = readFileSync(lockPath, 'utf8');
    }
    catch (error) {
        if (error.code === 'ENOENT')
            return undefined;
        throw new OwnershipError('invalid-lock', 'openspec-issues: owner lock cannot be read');
    }
    try {
        const value = JSON.parse(text);
        if (typeof value.ownerId !== 'string' ||
            value.ownerId === '' ||
            typeof value.pid !== 'number' ||
            !Number.isInteger(value.pid) ||
            typeof value.epoch !== 'number' ||
            !Number.isInteger(value.epoch) ||
            value.epoch < 0) {
            throw new Error('invalid');
        }
        return {
            ownerId: value.ownerId,
            pid: value.pid,
            epoch: value.epoch,
            acquiredAt: typeof value.acquiredAt === 'string' ? value.acquiredAt : '',
        };
    }
    catch {
        throw new OwnershipError('invalid-lock', 'openspec-issues: owner lock is unreadable; refusing to reset it');
    }
}
function readEpoch(epochPath) {
    let text;
    try {
        text = readFileSync(epochPath, 'utf8');
    }
    catch (error) {
        if (error.code === 'ENOENT')
            return 0;
        throw new OwnershipError('invalid-epoch', 'openspec-issues: owner epoch cannot be read');
    }
    let value;
    try {
        value = JSON.parse(text);
    }
    catch {
        throw new OwnershipError('invalid-epoch', 'openspec-issues: owner epoch is corrupt');
    }
    const epoch = typeof value === 'object' && value !== null ? value.epoch : undefined;
    if (typeof epoch !== 'number' || !Number.isInteger(epoch) || epoch < 0) {
        throw new OwnershipError('invalid-epoch', 'openspec-issues: owner epoch is invalid');
    }
    return epoch;
}
const GUARD_DIR = 'owner.guard';
const GUARD_TOKEN = 'token';
function hashIdentity(value) {
    return createHash('sha256').update(value).digest('hex');
}
function tokenIdentity(token) {
    return hashIdentity(`token\0${token}`);
}
function inodeIdentity(stat) {
    return hashIdentity(`inode\0${stat.dev}\0${stat.ino}\0${stat.birthtimeNs}`);
}
function statGuard(guardPath) {
    try {
        const stat = statSync(guardPath, { bigint: true });
        if (!stat.isDirectory()) {
            throw new OwnershipError('invalid-lock', 'openspec-issues: owner guard is not a directory');
        }
        return stat;
    }
    catch (error) {
        if (error instanceof OwnershipError)
            throw error;
        if (error.code === 'ENOENT')
            return undefined;
        throw new OwnershipError('invalid-lock', 'openspec-issues: owner guard cannot be inspected');
    }
}
function observeGuard(root) {
    const guardPath = join(root, GUARD_DIR);
    const tokenPath = join(guardPath, GUARD_TOKEN);
    for (let attempt = 0; attempt < 5; attempt += 1) {
        const before = statGuard(guardPath);
        if (before === undefined)
            return { state: 'absent' };
        let token;
        try {
            const text = readFileSync(tokenPath, 'utf8').trim();
            if (text !== '')
                token = text;
        }
        catch (error) {
            if (error.code !== 'ENOENT') {
                throw new OwnershipError('invalid-lock', 'openspec-issues: owner guard token cannot be read');
            }
        }
        const after = statGuard(guardPath);
        if (after === undefined)
            continue;
        if (after.dev !== before.dev ||
            after.ino !== before.ino ||
            after.birthtimeNs !== before.birthtimeNs) {
            continue;
        }
        const mtimeMs = Number(after.mtimeNs) / 1_000_000;
        if (token !== undefined) {
            return { state: 'complete', identity: tokenIdentity(token), token, mtimeMs };
        }
        return { state: 'incomplete', identity: inodeIdentity(after), mtimeMs };
    }
    throw new OwnershipError('coordinator-active', 'openspec-issues: owner guard is changing');
}
function isStaleGuard(guard, staleMs) {
    return guard.state !== 'absent' && Date.now() - guard.mtimeMs >= staleMs;
}
function claimPath(root, identity) {
    return join(root, `.owner.guard.claim.${identity}`);
}
function acquireGuardClaim(root, identity) {
    const path = claimPath(root, identity);
    const id = randomUUID();
    let fd;
    try {
        fd = openSync(path, 'wx');
    }
    catch (error) {
        if (error.code === 'EEXIST')
            return undefined;
        throw error;
    }
    try {
        writeSync(fd, `${JSON.stringify({ id, pid: process.pid, createdAt: Date.now() })}\n`);
    }
    catch (error) {
        closeSync(fd);
        try {
            unlinkSync(path);
        }
        catch {
            // Preserve the claim write failure.
        }
        throw error;
    }
    closeSync(fd);
    return { path, id };
}
function releaseGuardClaim(claim) {
    try {
        const current = JSON.parse(readFileSync(claim.path, 'utf8'));
        if (current.id !== claim.id)
            return;
    }
    catch {
        return;
    }
    try {
        unlinkSync(claim.path);
    }
    catch (error) {
        if (error.code !== 'ENOENT')
            throw error;
    }
}
function removeCompleteGuard(root, expected) {
    const guardPath = join(root, GUARD_DIR);
    for (let attempt = 0; attempt < 50; attempt += 1) {
        const current = observeGuard(root);
        if (current.state !== 'complete' ||
            expected.state !== 'complete' ||
            current.identity !== expected.identity ||
            current.token !== expected.token) {
            return false;
        }
        const trash = join(root, `.owner.guard.reclaimed.${randomUUID()}`);
        try {
            renameSync(guardPath, trash);
            try {
                rmSync(trash, { recursive: true, force: true });
            }
            catch {
                // The unique trash path is harmless; the guard path is already free.
            }
            return true;
        }
        catch (error) {
            const code = error.code;
            if (code === 'ENOENT')
                return false;
            if (code !== 'EPERM' && code !== 'EACCES' && code !== 'EBUSY')
                throw error;
            sleepSync(5);
        }
    }
    throw new OwnershipError('coordinator-active', 'openspec-issues: owner guard cannot be removed');
}
function removeIncompleteGuard(root, expected) {
    for (let attempt = 0; attempt < 50; attempt += 1) {
        const current = observeGuard(root);
        if (current.state !== 'incomplete' ||
            expected.state !== 'incomplete' ||
            current.identity !== expected.identity) {
            return false;
        }
        try {
            rmdirSync(join(root, GUARD_DIR));
            return true;
        }
        catch (error) {
            const code = error.code;
            if (code === 'ENOENT' || code === 'ENOTEMPTY' || code === 'EEXIST')
                return false;
            if (code !== 'EPERM' && code !== 'EACCES' && code !== 'EBUSY')
                throw error;
            sleepSync(5);
        }
    }
    throw new OwnershipError('coordinator-active', 'openspec-issues: owner guard cannot be removed');
}
function removeGuardUnderClaim(root, expected) {
    return expected.state === 'complete'
        ? removeCompleteGuard(root, expected)
        : removeIncompleteGuard(root, expected);
}
function recoverStaleGuard(root, observed, staleMs) {
    if (observed.state === 'absent')
        return false;
    const claim = acquireGuardClaim(root, observed.identity);
    if (claim === undefined)
        return false;
    try {
        const current = observeGuard(root);
        if (current.state === 'absent' ||
            current.state !== observed.state ||
            current.identity !== observed.identity ||
            !isStaleGuard(current, staleMs)) {
            return false;
        }
        return removeGuardUnderClaim(root, current);
    }
    finally {
        releaseGuardClaim(claim);
    }
}
function removeOwnGuard(root, token) {
    const observed = observeGuard(root);
    if (observed.state !== 'complete' || observed.token !== token)
        return;
    const claim = acquireGuardClaim(root, observed.identity);
    if (claim === undefined)
        return;
    try {
        removeCompleteGuard(root, observed);
    }
    finally {
        releaseGuardClaim(claim);
    }
}
function acquireGuard(root, options) {
    const guardPath = join(root, GUARD_DIR);
    const tokenPath = join(guardPath, GUARD_TOKEN);
    const timeout = options.guardTimeoutMs ?? 5000;
    const staleMs = options.guardStaleMs ?? 30_000;
    const started = Date.now();
    const token = randomUUID();
    while (true) {
        let created = false;
        try {
            mkdirSync(guardPath);
            created = true;
            writeFileSync(tokenPath, token, { encoding: 'utf8', flag: 'wx' });
            return { token };
        }
        catch (error) {
            if (created) {
                try {
                    unlinkSync(tokenPath);
                }
                catch {
                    // Best-effort cleanup of a failed guard creation.
                }
                try {
                    rmdirSync(guardPath);
                }
                catch {
                    // A later stale recovery handles the leftover incomplete guard.
                }
                throw error;
            }
            if (error.code !== 'EEXIST')
                throw error;
        }
        const observed = observeGuard(root);
        if (observed.state === 'absent')
            continue;
        if (isStaleGuard(observed, staleMs)) {
            options.onGuardStale?.({
                identity: observed.identity,
                ...(observed.state === 'complete' ? { token: observed.token } : {}),
            });
            if (recoverStaleGuard(root, observed, staleMs))
                continue;
        }
        if (Date.now() - started >= timeout) {
            throw new OwnershipError('coordinator-active', 'openspec-issues: ownership transition is busy');
        }
        sleepSync(5);
    }
}
/** Serialize the short ownership transition itself. The guard is never held across provider work. */
function withOwnershipGuard(root, options, run) {
    const guard = acquireGuard(root, options);
    try {
        return run();
    }
    finally {
        removeOwnGuard(root, guard.token);
    }
}
function writeEpochAtomic(root, epochPath, epoch, rename) {
    const temporary = join(root, `owner.epoch.${randomUUID()}.tmp`);
    writeFileSync(temporary, `${JSON.stringify({ epoch })}\n`, 'utf8');
    try {
        rename(temporary, epochPath);
    }
    catch (error) {
        try {
            unlinkSync(temporary);
        }
        catch {
            // Existing epoch remains authoritative.
        }
        throw error;
    }
}
/** Acquire the one local writer lock and fence later work by a monotonic epoch. */
export function acquireOwner(root, options = {}) {
    mkdirSync(root, { recursive: true });
    const lockPath = join(root, 'owner.lock');
    const epochPath = join(root, 'owner.epoch.json');
    const ownerId = options.ownerId ?? randomUUID();
    const pid = options.pid ?? process.pid;
    const isAlive = options.isAlive ?? defaultIsAlive;
    const now = options.now ?? (() => new Date().toISOString());
    const rename = options.renameSync ?? renameSync;
    const epoch = withOwnershipGuard(root, options, () => {
        const existing = readLock(lockPath);
        const persisted = readEpoch(epochPath);
        if (existing !== undefined) {
            if (isAlive(existing.pid)) {
                throw new OwnershipError('coordinator-active', 'openspec-issues: another live coordinator owns this state directory');
            }
            try {
                unlinkSync(lockPath);
            }
            catch (error) {
                if (error.code !== 'ENOENT')
                    throw error;
            }
        }
        const next = Math.max(persisted, existing?.epoch ?? 0) + 1;
        const lock = { ownerId, pid, epoch: next, acquiredAt: now() };
        try {
            writeFileSync(lockPath, `${JSON.stringify(lock)}\n`, { flag: 'wx', encoding: 'utf8' });
        }
        catch (error) {
            if (error.code === 'EEXIST') {
                throw new OwnershipError('coordinator-active', 'openspec-issues: another live coordinator owns this state directory');
            }
            throw error;
        }
        try {
            writeEpochAtomic(root, epochPath, next, rename);
        }
        catch (error) {
            try {
                const current = readLock(lockPath);
                if (current?.ownerId === ownerId && current.pid === pid && current.epoch === next) {
                    unlinkSync(lockPath);
                }
            }
            catch {
                // Preserve the epoch write failure; the owned lock already fences this lease.
            }
            throw error;
        }
        return next;
    });
    let active = true;
    const assertCurrent = () => {
        if (!active) {
            throw new OwnershipError('stale-owner', 'openspec-issues: this owner lease was released or superseded');
        }
        const current = readLock(lockPath);
        if (current === undefined ||
            current.ownerId !== ownerId ||
            current.pid !== pid ||
            current.epoch !== epoch) {
            active = false;
            throw new OwnershipError('stale-owner', 'openspec-issues: this owner lease was superseded');
        }
    };
    return {
        ownerId,
        epoch,
        assertCurrent,
        async guard(run) {
            assertCurrent();
            return await run();
        },
        release() {
            if (!active)
                return;
            active = false;
            withOwnershipGuard(root, options, () => {
                const current = readLock(lockPath);
                if (current?.ownerId === ownerId && current.pid === pid && current.epoch === epoch) {
                    unlinkSync(lockPath);
                }
            });
        },
        get released() {
            return !active;
        },
    };
}
