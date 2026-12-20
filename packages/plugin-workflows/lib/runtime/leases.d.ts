import type { RuntimeLease } from './contracts.js';
export declare class LeaseFenceError extends Error {
    readonly name: string;
}
/** The internal lease lock is held elsewhere; retry outside the host handler path. */
export declare class LeaseBusyError extends LeaseFenceError {
    readonly name = "LeaseBusyError";
    readonly retryable = true;
}
export interface LeaseManagerOptions {
    readonly ttlMs?: number;
    readonly now?: () => number;
    /** Supplies the store revision bound into the lease; a moved revision fails the fence. */
    readonly fence?: () => string | Promise<string>;
    /** Wait for the internal lease lock on renew/release/verify/withFence; lower it for off-host retries. */
    readonly lockWaitMs?: number;
}
export declare class LeaseManager {
    readonly leaseDir: string;
    readonly ownerId: string;
    private readonly ttlMs;
    private readonly now;
    private readonly fence;
    private readonly lockWaitMs;
    constructor(leaseDir: string, ownerId: string, options?: LeaseManagerOptions);
    private get leasePath();
    private get epochPath();
    private owns;
    private readLeaseFile;
    private writeLease;
    private readEpochFile;
    private writeEpoch;
    private readRevision;
    private checkFenceLocked;
    read(): Promise<RuntimeLease | undefined>;
    acquire(expectedEpoch?: number): Promise<RuntimeLease | undefined>;
    renew(lease: RuntimeLease): Promise<RuntimeLease | undefined>;
    release(lease: RuntimeLease): Promise<boolean>;
    isCurrent(lease: RuntimeLease): Promise<boolean>;
    verifyFence(lease: RuntimeLease): Promise<boolean>;
    /** Runs fn under the exclusive lease lock; fn must not call lease mutators itself. */
    withFence<T>(lease: RuntimeLease, fn: (lease: RuntimeLease) => T | Promise<T>): Promise<T>;
}
