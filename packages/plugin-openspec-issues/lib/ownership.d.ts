export declare class OwnershipError extends Error {
    readonly code: 'coordinator-active' | 'stale-owner' | 'invalid-lock' | 'invalid-epoch';
    constructor(code: 'coordinator-active' | 'stale-owner' | 'invalid-lock' | 'invalid-epoch', message: string);
}
export interface OwnerLease {
    readonly ownerId: string;
    readonly epoch: number;
    assertCurrent(): void;
    guard<T>(run: () => Promise<T> | T): Promise<T>;
    release(): void;
    readonly released: boolean;
}
export interface AcquireOwnerOptions {
    ownerId?: string;
    pid?: number;
    isAlive?: (pid: number) => boolean;
    now?: () => string;
    renameSync?: (from: string, to: string) => void;
    guardTimeoutMs?: number;
    guardStaleMs?: number;
    claimStaleMs?: number;
    /** Test seam: runs after observing a stale guard and before creating its recovery claim. */
    onGuardStale?: (guard: {
        identity: string;
        token?: string;
    }) => void;
    /** Test seam: runs after creating the guard directory and before publishing its token. */
    afterGuardCreated?: (guard: {
        identity: string;
        path: string;
    }) => void;
}
/** Acquire the one local writer lock and fence later work by a monotonic epoch. */
export declare function acquireOwner(root: string, options?: AcquireOwnerOptions): OwnerLease;
