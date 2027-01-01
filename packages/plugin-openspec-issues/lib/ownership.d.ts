export declare class OwnershipError extends Error {
    readonly code: 'coordinator-active' | 'stale-owner' | 'invalid-lock';
    constructor(code: 'coordinator-active' | 'stale-owner' | 'invalid-lock', message: string);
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
}
/** Acquire the one local writer lock and fence later work by a monotonic epoch. */
export declare function acquireOwner(root: string, options?: AcquireOwnerOptions): OwnerLease;
