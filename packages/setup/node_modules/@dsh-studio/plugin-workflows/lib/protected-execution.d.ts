import type { ProtectedOperation } from './runtime/contracts.js';
/**
 * In-memory two-phase guard for protected Workflows side effects.
 *
 * Phase 1 (`authorize`) binds an exact operation and actor context to a one-time
 * authorization. Phase 2 (`execute`) revalidates freshly read evidence immediately
 * before invoking the protected operation; missing, stale, changed or revoked
 * evidence refuses execution and burns the authorization. The module performs no
 * I/O and never turns a cached ALLOW into permission to execute.
 */
export interface ProtectedBinding {
    readonly workspace: string;
    readonly session: string;
    readonly turn: string;
    readonly generation: number;
    readonly callId: string;
    readonly owner: string;
    readonly head: string;
    readonly inputDigest: string;
    readonly operation: ProtectedOperation;
    readonly operationFingerprint: string;
}
export type ProtectedRefusalStatus = 'PENDING' | 'DENY';
export type ProtectedEvidence = {
    readonly ok: true;
    readonly binding: ProtectedBinding;
} | {
    readonly ok: false;
    readonly status?: ProtectedRefusalStatus;
    readonly reason: string;
};
export interface ProtectedAuthorizeInput {
    readonly binding: ProtectedBinding;
    /** Absolute deadline (for example the prepared decision expiry); clamped by ttlMs. */
    readonly expiresAt?: number;
}
export interface ProtectedExecuteInput<T> {
    readonly authorizationId: string;
    readonly binding: ProtectedBinding;
    /**
     * Must freshly read current revision, ownership, producer frontiers and exact
     * inputs under the caller's lock and return the observed binding. Throwing or
     * returning anything other than exact `ok: true` evidence refuses commit.
     */
    readonly revalidate: (binding: ProtectedBinding) => ProtectedEvidence | Promise<ProtectedEvidence>;
    /** Invoked synchronously only after exact revalidation and final rechecks. */
    readonly operation: (binding: ProtectedBinding) => T | Promise<T>;
}
export type ProtectedAuthorizationResult = {
    readonly ok: true;
    readonly status: 'queued';
    readonly authorizationId: string;
    readonly expiresAt: number;
} | {
    readonly ok: false;
    readonly status: 'DENY';
    readonly reason: string;
};
export type ProtectedExecutionResult<T> = {
    readonly ok: true;
    readonly value: T;
} | {
    readonly ok: false;
    readonly status: ProtectedRefusalStatus;
    readonly reason: string;
};
export interface ProtectedExecutorOptions {
    /** Deterministic clock for tests; defaults to Date.now. */
    readonly now?: () => number;
    /** Deterministic authorization token source for tests. */
    readonly idFactory?: () => string;
    /** Maximum authorization lifetime in milliseconds. */
    readonly ttlMs?: number;
}
export type ProtectedRevocation = Partial<ProtectedBinding>;
export declare class ProtectedExecutor {
    private readonly entries;
    private readonly now;
    private readonly idFactory;
    private readonly ttlMs;
    private disposed;
    private disposedReason;
    constructor(options?: ProtectedExecutorOptions);
    private time;
    private pruneExpired;
    private invalidate;
    private finish;
    authorize(input: ProtectedAuthorizeInput): ProtectedAuthorizationResult;
    execute<T>(input: ProtectedExecuteInput<T>): Promise<ProtectedExecutionResult<T>>;
    /** Revokes every pending or in-flight authorization matching the partial binding. */
    revoke(match?: ProtectedRevocation, reason?: string): number;
    /** Revokes everything and refuses all future authorizations and executions. */
    dispose(reason?: string): void;
}
