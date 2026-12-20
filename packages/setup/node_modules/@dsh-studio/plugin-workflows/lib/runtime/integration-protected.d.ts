import { type ProtectedAuthority, type ProtectedExecuteInput, ProtectedExecutionHost, type ProtectedHostRefusal, type ProtectedRefTransition, type ProtectedRefUpdate } from '../protected-execution-host.js';
import type { DefinitionsState, ProtectedOperation } from './contracts.js';
import { LeaseManager } from './leases.js';
type ProtectedHostAuth = ConstructorParameters<typeof ProtectedExecutionHost>[0]['auth'];
type ProtectedBinding = ProtectedExecuteInput<unknown>['binding'];
/** Fresh protected store facts observed from the live workspace. */
export interface ProtectedObservation {
    readonly storeRevision: string;
    readonly changeRevision: string;
    readonly evidenceRevision: string;
    readonly ownerFrontier: number;
    readonly evaluatedThrough: number;
    readonly head: string;
    readonly inputDigest: string;
    readonly refs?: Readonly<Record<string, string>>;
}
export type ProtectedGateDecision = {
    readonly allow: true;
} | {
    readonly allow: false;
    readonly reason: string;
    readonly status?: 'PENDING' | 'DENY';
    readonly code?: ProtectedHostRefusal['code'];
    readonly retryable?: boolean;
};
export interface ProtectedActionGate {
    readonly workspace: string;
    readonly operation: ProtectedOperation;
    readonly session: string;
    readonly turn: string;
    readonly callId: string;
    readonly generation?: number;
    readonly scopeId?: string;
    readonly operationFingerprint: string;
    /** Extra worktrees whose input digests must be bound and revalidated together. */
    readonly auxiliaryWorkspaces?: readonly string[];
    /** When set, prepare refuses PENDING if the freshly observed input digest differs. */
    readonly expectedInputDigest?: string;
    readonly definitions?: DefinitionsState;
    readonly unresolved?: boolean;
    readonly canDefer?: boolean;
    readonly refUpdates?: readonly ProtectedRefUpdate[];
    readonly approvedRefs?: readonly string[];
    readonly ttlMs?: number;
    readonly expiresAt?: number;
    /** Existing synchronous/async gate evaluated before the two-phase guard. */
    readonly gate: () => ProtectedGateDecision | Promise<ProtectedGateDecision>;
    /** Background recovery invoked (never awaited) when definitions are not ready. */
    readonly recovery?: () => void | Promise<void>;
}
export type ProtectedActionRunRequest<T> = ProtectedActionGate & {
    readonly run: (binding: ProtectedBinding) => T | Promise<T>;
    readonly refTransition?: ProtectedRefTransition;
};
export interface PreparedProtectedAction {
    readonly workspace: string;
    readonly contextKey: string;
    readonly authorizationId: string;
    readonly binding: ProtectedBinding;
    readonly authority: ProtectedAuthority;
    readonly refUpdates: readonly ProtectedRefUpdate[];
    readonly lease: NonNullable<Awaited<ReturnType<LeaseManager['acquire']>>>;
    readonly expiresAt: number;
}
export type ProtectedPrepareOutcome = {
    readonly ok: true;
    readonly prepared: PreparedProtectedAction;
} | ProtectedHostRefusal;
export type ProtectedActionOutcome<T> = {
    readonly ok: true;
    readonly value: T;
} | ProtectedHostRefusal;
export interface ProtectedActionCoordinatorOptions {
    readonly observe: (workspace: string, auxiliaryWorkspaces?: readonly string[]) => Promise<ProtectedObservation | undefined>;
    readonly storeRevision: (workspace: string) => string | Promise<string>;
    readonly auth: () => Promise<ProtectedHostAuth | undefined>;
    readonly workerHealth?: () => 'ready' | 'degraded';
    readonly now?: () => number;
    readonly ownerId?: string;
    readonly leaseDirectory?: (workspace: string) => string;
    readonly ttlMs?: number;
}
/**
 * Live two-phase guard for protected Workflows side effects.
 *
 * Phase 1 (`prepareProtected`) evaluates the existing gate, takes a real
 * per-workspace lease, seeds one exact ALLOW decision in a ProjectionStore and
 * asks ProtectedExecutionHost for a one-time authorization. Phase 2
 * (`executeProtected`) re-reads and verifies freshly signed store evidence under
 * the same lease lock before invoking the side effect at most once.
 */
export declare class ProtectedActionCoordinator {
    private readonly options;
    private readonly contexts;
    private readonly managers;
    private readonly ownerId;
    private readonly now;
    private disposed;
    constructor(options: ProtectedActionCoordinatorOptions);
    dispose(reason?: string): void;
    prepareProtected(request: ProtectedActionGate): Promise<ProtectedPrepareOutcome>;
    executeProtected<T>(prepared: PreparedProtectedAction, run: (binding: ProtectedBinding) => T | Promise<T>, refTransition?: ProtectedRefTransition): Promise<ProtectedActionOutcome<T>>;
    runProtected<T>(request: ProtectedActionRunRequest<T>): Promise<ProtectedActionOutcome<T>>;
    /** Revoke an unexecuted authorization and release its lease. */
    abandonPrepared(prepared: PreparedProtectedAction, reason?: string): Promise<void>;
    private evaluateGate;
    private prepareAllowed;
    private managerFor;
    private contextFor;
    private observeSafe;
    private workerReady;
}
export {};
