import { randomUUID } from 'node:crypto';
import { mkdirSync, renameSync as nodeRenameSync, readFileSync, unlinkSync, writeFileSync, } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
const require = createRequire(import.meta.url);
const { lockSync } = require('proper-lockfile');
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
/** Serialize the short ownership transition itself. The guard is never held across provider work. */
function withOwnershipGuard(root, options, run) {
    const lockfilePath = join(root, 'owner.guard');
    const timeout = options.guardTimeoutMs ?? 5000;
    const staleMs = options.guardStaleMs ?? 30_000;
    const started = Date.now();
    let release;
    while (release === undefined) {
        try {
            release = lockSync(root, { lockfilePath, stale: staleMs });
        }
        catch (error) {
            if (error.code !== 'ELOCKED')
                throw error;
            if (Date.now() - started >= timeout) {
                throw new OwnershipError('coordinator-active', 'openspec-issues: ownership transition is busy');
            }
            sleepSync(5);
        }
    }
    try {
        return run();
    }
    finally {
        release();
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
    const rename = options.renameSync ?? nodeRenameSync;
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
        writeEpochAtomic(root, epochPath, next, rename);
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
