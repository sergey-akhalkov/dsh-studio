import { mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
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
function readLock(lockPath) {
    let text;
    try {
        text = readFileSync(lockPath, 'utf8');
    }
    catch (error) {
        if (error.code === 'ENOENT')
            return undefined;
        throw error;
    }
    try {
        const value = JSON.parse(text);
        if (typeof value.ownerId !== 'string' ||
            typeof value.pid !== 'number' ||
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
    try {
        const value = JSON.parse(readFileSync(epochPath, 'utf8'));
        return typeof value.epoch === 'number' && Number.isInteger(value.epoch) && value.epoch >= 0
            ? value.epoch
            : 0;
    }
    catch (error) {
        if (error.code === 'ENOENT')
            return 0;
        return 0;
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
    let existing = readLock(lockPath);
    let persisted = readEpoch(epochPath);
    if (existing !== undefined) {
        if (isAlive(existing.pid)) {
            throw new OwnershipError('coordinator-active', 'openspec-issues: another live coordinator owns this state directory');
        }
        unlinkSync(lockPath);
        persisted = Math.max(persisted, existing.epoch);
        existing = undefined;
    }
    const epoch = persisted + 1;
    const lock = { ownerId, pid, epoch, acquiredAt: now() };
    try {
        writeFileSync(lockPath, `${JSON.stringify(lock)}\n`, { flag: 'wx', encoding: 'utf8' });
    }
    catch (error) {
        if (error.code === 'EEXIST') {
            throw new OwnershipError('coordinator-active', 'openspec-issues: another coordinator acquired this state directory');
        }
        throw error;
    }
    writeFileSync(epochPath, `${JSON.stringify({ epoch })}\n`, 'utf8');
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
            try {
                const current = readLock(lockPath);
                if (current?.ownerId === ownerId && current.epoch === epoch)
                    unlinkSync(lockPath);
            }
            catch (error) {
                if (error.code !== 'ENOENT')
                    throw error;
            }
            writeFileSync(epochPath, `${JSON.stringify({ epoch })}\n`, 'utf8');
        },
        get released() {
            return !active;
        },
    };
}
