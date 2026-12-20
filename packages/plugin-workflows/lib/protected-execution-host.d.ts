import type { HostAuth } from './host-auth.js';
import { type ProtectedBinding, ProtectedExecutor, type ProtectedRevocation } from './protected-execution.js';
import type { DecisionBoundaries, ProtectedOperation, RuntimeLease } from './runtime/contracts.js';
import { type LeaseManager } from './runtime/leases.js';
import { type ProducerFrontier, type RequiredProducerFrontier } from './runtime/projection-exchange.js';
import type { ProjectionStore } from './runtime/projections.js';
/** Domain for host-signed fresh store evidence checked immediately before a protected commit. */
export declare const PROTECTED_STORE_DOMAIN = "workflows/protected-execution/store/v1";
/** Exact handler refusal when this host cannot safely defer a protected action. */
export declare const PREPARED_RETRY_REASON = "workflows state is being prepared; retry the call";
export declare const PREPARED_RETRY_FALLBACK: Readonly<{
    ok: false;
    status: "PENDING";
    code: "defer-unavailable";
    retryable: true;
    reason: "workflows state is being prepared; retry the call";
    fallback: "prepared-retry";
}>;
export type ProtectedHostRefusalCode = 'invalid-request' | 'defer-unavailable' | 'definitions-pending' | 'definitions-failed' | 'unresolved-authority' | 'decision-unavailable' | 'decision-pending' | 'decision-denied' | 'decision-expired' | 'decision-stale' | 'revision-changed' | 'frontier-changed' | 'lease-invalid' | 'lease-busy' | 'lease-fenced' | 'lease-expired' | 'authorization-invalid' | 'authorization-expired' | 'authorization-revoked' | 'binding-changed' | 'head-changed' | 'input-changed' | 'store-unreadable' | 'integrity-failed' | 'worker-degraded' | 'frontier-unconfirmed' | 'ref-unauthorized' | 'stale-sha' | 'ref-transition-failed' | 'operation-failed' | 'revalidation-failed' | 'disposed';
export interface ProtectedHostRefusal {
    readonly ok: false;
    readonly status: 'PENDING' | 'DENY';
    readonly code: ProtectedHostRefusalCode;
    readonly retryable: boolean;
    readonly reason: string;
    readonly fallback?: 'prepared-retry';
}
export interface PreparedRetryFallback extends ProtectedHostRefusal {
    readonly status: 'PENDING';
    readonly code: 'defer-unavailable';
    readonly retryable: true;
    readonly reason: typeof PREPARED_RETRY_REASON;
    readonly fallback: 'prepared-retry';
}
/** Fresh authoritative store state, signed with HostAuth and re-read under the lease fence. */
export interface ProtectedStoreBody {
    readonly workspace: string;
    readonly storeRevision: string;
    readonly changeRevision: string;
    readonly evidenceRevision: string;
    readonly ownerFrontier: number;
    readonly evaluatedThrough: number;
    readonly head: string;
    readonly inputDigest: string;
    readonly frontiers: readonly ProducerFrontier[];
    readonly refs?: Readonly<Record<string, string>>;
}
export interface SignedProtectedStore {
    readonly body: ProtectedStoreBody;
    readonly signature: string;
}
export type ProtectedStoreReader = () => SignedProtectedStore | undefined | Promise<SignedProtectedStore | undefined>;
/** Sign one fresh store snapshot with the host key; callers pass only the verified body. */
export declare function signProtectedStore(body: ProtectedStoreBody, auth: HostAuth): SignedProtectedStore;
export interface ProtectedAuthority {
    readonly scopeId: string;
    readonly boundaries: DecisionBoundaries;
    readonly requiredFrontiers?: readonly RequiredProducerFrontier[];
    /** Exact branch refs this prepared operation is allowed to transition. */
    readonly approvedRefs?: readonly string[];
}
export interface ProtectedPrepareInput {
    readonly binding: ProtectedBinding;
    readonly lease: RuntimeLease;
    readonly authority: ProtectedAuthority;
    readonly refUpdates?: readonly ProtectedRefUpdate[];
    readonly expiresAt?: number;
    readonly canDefer?: boolean;
}
export type ProtectedPrepareResult = {
    readonly ok: true;
    readonly status: 'queued';
    readonly authorizationId: string;
    readonly expiresAt: number;
} | ProtectedHostRefusal;
export interface ProtectedRefUpdate {
    readonly ref: string;
    readonly expectedOldSha: string;
    readonly newSha: string;
}
export type ProtectedRefTransitionOutcome = {
    readonly ok: true;
} | {
    readonly ok: false;
    readonly reason: 'stale-sha' | 'unavailable' | 'denied';
    readonly message?: string;
};
/** Injected atomic transition; the adapter itself never runs Git commands. */
export type ProtectedRefTransition = (updates: readonly ProtectedRefUpdate[], binding: ProtectedBinding) => ProtectedRefTransitionOutcome | Promise<ProtectedRefTransitionOutcome>;
export interface ProtectedExecuteInput<T> {
    readonly authorizationId: string;
    readonly binding: ProtectedBinding;
    readonly lease: RuntimeLease;
    readonly refUpdates?: readonly ProtectedRefUpdate[];
    readonly refTransition?: ProtectedRefTransition;
    readonly operation: (binding: ProtectedBinding) => T | Promise<T>;
}
export type ProtectedHostExecutionResult<T> = {
    readonly ok: true;
    readonly value: T;
} | ProtectedHostRefusal;
export type ProtectedWorkerHealth = 'ready' | 'degraded';
export interface ProtectedExecutionHostOptions {
    readonly projections: ProjectionStore;
    readonly leases: LeaseManager;
    readonly auth: HostAuth;
    readonly readStore: ProtectedStoreReader;
    readonly executor?: ProtectedExecutor;
    readonly now?: () => number;
    readonly idFactory?: () => string;
    readonly ttlMs?: number;
    readonly workerHealth?: () => ProtectedWorkerHealth;
    /** Host capability probe: false means the protected action must be refused for prepared retry. */
    readonly canDefer?: (operation: ProtectedOperation) => boolean;
}
/**
 * Host-side guard for protected Workflows, archive, managed-merge and goal-completion actions.
 *
 * `prepare` is synchronous: it only checks the in-memory projection, current lease handle and
 * worker health, then issues a one-time authorization without awaiting a lock, worker or store.
 * `execute` runs its fresh store read and all authority checks under the same
 * `LeaseManager.withFence` lock that spans the protected operation, so a stale owner/epoch,
 * revision, frontier, HEAD, input digest, HMAC, authorization or ref SHA commits nothing.
 */
export declare class ProtectedExecutionHost {
    readonly executor: ProtectedExecutor;
    private readonly projections;
    private readonly leases;
    private readonly auth;
    private readonly readStore;
    private readonly now;
    private readonly workerHealth;
    private readonly canDefer;
    private readonly prepared;
    private readonly active;
    private disposed;
    private disposedReason;
    constructor(options: ProtectedExecutionHostOptions);
    /** Phase 1: issue one exact authorization without waiting for a lock, store read or Git. */
    prepare(input: ProtectedPrepareInput): ProtectedPrepareResult;
    /** Phase 2: revalidate fresh evidence under the lease fence and execute at most once. */
    execute<T>(input: ProtectedExecuteInput<T>): Promise<ProtectedHostExecutionResult<T>>;
    /** Revoke pending or in-flight authorizations, for example on Stop, cancel or external write. */
    revoke(match?: ProtectedRevocation, reason?: string): number;
    dispose(reason?: string): void;
    private safeNow;
    private workerReady;
    private prunePrepared;
    private checkStateAndDecision;
    private verifyStore;
    private checkFreshStore;
    private checkExpectedRefs;
    private liveCommitGuard;
    private validateExecuteInput;
    private burnAuthorization;
    private mapAuthorizeRefusal;
    private mapExecutorRefusal;
}
