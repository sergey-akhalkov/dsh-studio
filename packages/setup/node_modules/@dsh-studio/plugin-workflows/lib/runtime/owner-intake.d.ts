import type { ProjectionStore } from './projections.js';
export declare const DEFAULT_OWNER_INTAKE_MAX_ENTRIES = 1024;
export declare const DEFAULT_OWNER_INTAKE_BASE_DELAY_MS = 100;
export declare const DEFAULT_OWNER_INTAKE_MAX_DELAY_MS = 30000;
/** execution/scope.ts returns this exact reason for unsupported owner prose. */
export declare const UNSUPPORTED_OWNER_TEXT_MESSAGE = "the owner request is not a supported explicit scope or OpenSpec command; provide a structured scope, /openspec-apply-change <change>, or /openspec-archive-change <change>";
/** Canonical key for one workspace queue; Windows paths differ only by case or separators. */
export declare function ownerIntakeWorkspaceKey(value: string): string;
export interface OwnerIntakeObservation {
    readonly eventId: string;
    readonly scopeId: string;
}
export type OwnerIntakeStatus = 'pending' | 'applying' | 'applied' | 'unresolved';
export interface OwnerIntakeRecord {
    readonly eventId: string;
    readonly scopeId: string;
    readonly status: OwnerIntakeStatus;
    readonly attempts: number;
    readonly nextAttemptAt: number;
    readonly durable: boolean;
    readonly lastError?: string;
    readonly conflictScopes?: readonly string[];
}
/** Durable retry metadata; the observation payload is resolved by the caller from its journal. */
export interface StoredOwnerIntakeRecord {
    readonly eventId: string;
    readonly scopeId: string;
    readonly status: 'pending' | 'unresolved';
    readonly attempts: number;
    readonly nextAttemptAt: number;
    readonly lastError?: string;
    readonly conflictScopes?: readonly string[];
}
export interface OwnerIntakeIncomingRecord {
    readonly eventId: string;
    readonly scopeId: string;
    readonly payload: unknown;
    readonly enqueuedAt: number;
}
export interface OwnerIntakeStorage {
    load(): Promise<readonly StoredOwnerIntakeRecord[]> | readonly StoredOwnerIntakeRecord[];
    save(records: readonly StoredOwnerIntakeRecord[]): Promise<void> | void;
    remember?(eventId: string, payload: unknown): void;
    payloadOf?(eventId: string): unknown;
    /** Drop the replay payload of a settled or rejected observation. */
    forget?(eventId: string): void;
    /** Release workspace queue ownership held by this storage instance. */
    release?(): Promise<void> | void;
    /** Durably journal an incoming observation before main queue ownership is available. */
    enqueueIncoming?(observation: OwnerIntakeObservation, payload: unknown): Promise<OwnerIntakeIncomingRecord> | OwnerIntakeIncomingRecord;
    /** Verified unconfirmed incoming observations from the shared outbox. */
    pendingIncoming?(): Promise<readonly OwnerIntakeIncomingRecord[]> | readonly OwnerIntakeIncomingRecord[];
    /** Confirm incoming observations once durably represented in the main queue. */
    ackIncoming?(eventIds: readonly string[]): Promise<void> | void;
}
export type OwnerIntakeAttempt = {
    readonly status: 'applied';
} | {
    readonly status: 'retry';
    readonly reason?: string;
} | {
    readonly status: 'unresolved';
    readonly reason: string;
};
export type OwnerIntakeApply = (observation: OwnerIntakeObservation) => OwnerIntakeAttempt | Promise<OwnerIntakeAttempt>;
export interface OwnerIntakeTimers {
    setTimeout(callback: () => void, delayMs: number): unknown;
    clearTimeout(handle: unknown): void;
}
export type OwnerIntakeSubmitResult = {
    readonly ok: true;
    readonly duplicate: boolean;
    readonly status: OwnerIntakeStatus;
    readonly durable: boolean;
} | {
    readonly ok: false;
    readonly reason: 'invalid_observation' | 'retry_queue_full' | 'owner_intake_unavailable';
    readonly retryable: boolean;
};
export type OwnerIntakeBlockReason = 'owner_intake_pending' | 'owner_intake_unresolved' | 'owner_intake_unavailable';
export type OwnerIntakeGateDecision = {
    readonly allowed: true;
} | {
    readonly allowed: false;
    readonly reason: OwnerIntakeBlockReason;
    readonly eventIds: readonly string[];
    readonly retryable: boolean;
};
export interface OwnerIntakeOptions {
    readonly workspaceId: string;
    readonly projections: ProjectionStore;
    readonly apply: OwnerIntakeApply;
    readonly storage?: OwnerIntakeStorage;
    readonly now?: () => number;
    readonly random?: () => number;
    readonly timers?: OwnerIntakeTimers;
    readonly baseDelayMs?: number;
    readonly maxDelayMs?: number;
    readonly maxEntries?: number;
}
/**
 * Per-workspace owner-intake retry queue. It never blocks a handler: state changes are
 * synchronous, attempts run on injected timers, and durable retry metadata goes through
 * injected storage. Poisoned/unresolved events block only their own scope in projections.
 */
export declare class OwnerIntakeRetry {
    private readonly workspaceId;
    private readonly projections;
    private readonly apply;
    private readonly storage;
    private readonly now;
    private readonly random;
    private readonly timers;
    private readonly baseDelayMs;
    private readonly maxDelayMs;
    private readonly maxEntries;
    private readonly entries;
    private readonly settled;
    private readonly journaled;
    private readonly mainEventIds;
    private readonly pendingIncoming;
    private readonly reservations;
    private readonly deferredIncoming;
    private loadInFlight;
    private loadRetryTimer;
    private loadRetryAttempt;
    private incomingPollTimer;
    private incomingRefresh;
    private incomingRetryTimer;
    private incomingRetryAttempt;
    private loaded;
    private unavailable;
    private overflowBlocked;
    private disposed;
    private attemptTimer;
    private timerDueAt;
    private persistRetryTimer;
    private persistRetryAttempt;
    private persistDirty;
    private persistChain;
    constructor(options: OwnerIntakeOptions);
    /** Loads durable retry metadata, re-poisons its events, and arms due retries without a host event. */
    start(): Promise<void>;
    /** Registers one owner observation; duplicate ids never reset attempts or reapply settled work. */
    submit(observation: OwnerIntakeObservation): Promise<OwnerIntakeSubmitResult>;
    private submitAfterLoad;
    private admitObservation;
    /** Remembers an owner input and durably journals it before queue admission. */
    rememberAndSubmit(observation: OwnerIntakeObservation, payload: unknown): Promise<OwnerIntakeSubmitResult>;
    /**
     * Fail-closed projection gate for protected operations (archive, merge, update_goal, close).
     * Pending/unresolved entries refuse only their own scope; unknown/overflow poisoning refuses all.
     */
    checkProtected(scopeId: string): OwnerIntakeGateDecision;
    private pendingScopeEventIds;
    records(): readonly OwnerIntakeRecord[];
    /** Whether a local overflow currently forbids every protected operation. */
    get overflowed(): boolean;
    inspect(eventId: string): OwnerIntakeRecord | undefined;
    flush(): Promise<void>;
    dispose(): Promise<void>;
    private beginLoad;
    private attemptLoad;
    private ingestIncoming;
    private deferEvictedEntry;
    private rememberIncomingPayload;
    private armIncomingPoll;
    private refreshIncoming;
    private refreshIncomingLocked;
    private scheduleIncomingRetry;
    private flushPendingIncoming;
    private scheduleLoadRetry;
    private markUnavailable;
    private armTimer;
    private runDue;
    private runAttempt;
    private forgetPayload;
    private markSettled;
    private delayFor;
    private touch;
    private publicRecord;
    private storedSnapshot;
    private persist;
    private ackConfirmedIncoming;
    private schedulePersistRetry;
}
