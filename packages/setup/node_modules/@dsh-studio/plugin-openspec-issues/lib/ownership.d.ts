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
    now?: () => string;
    renameSync?: (from: string, to: string) => void;
}
/** Acquire the one local writer lease and fence later work by a monotonic epoch. */
export declare function acquireOwner(root: string, options?: AcquireOwnerOptions): Promise<OwnerLease>;
