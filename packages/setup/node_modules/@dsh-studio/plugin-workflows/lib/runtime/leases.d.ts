import type { RuntimeLease } from './contracts.js';
export declare class LeaseFenceError extends Error {
    readonly name = "LeaseFenceError";
}
export interface LeaseManagerOptions {
    readonly ttlMs?: number;
    readonly now?: () => number;
    /** Supplies the store revision bound into the lease; a moved revision fails the fence. */
    readonly fence?: () => string | Promise<string>;
}
export declare class LeaseManager {
    readonly leaseDir: string;
    readonly ownerId: string;
    private readonly ttlMs;
    private readonly now;
    private readonly fence;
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
