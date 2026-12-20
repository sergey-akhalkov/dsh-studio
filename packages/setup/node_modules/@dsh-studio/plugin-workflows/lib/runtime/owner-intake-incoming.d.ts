import { type OwnerIntakeGateDecision } from './owner-intake.js';
export declare const DEFAULT_OWNER_INTAKE_INCOMING_MAX_ENTRIES = 1024;
export declare const DEFAULT_OWNER_INTAKE_INCOMING_MAX_BYTES: number;
export declare const DEFAULT_OWNER_INTAKE_INCOMING_LOCK_TIMEOUT_MS = 5000;
export declare class OwnerIntakeIncomingCorruptionError extends Error {
    readonly name = "OwnerIntakeIncomingCorruptionError";
    readonly code = "owner_intake_incoming_corrupt";
}
export declare class OwnerIntakeIncomingBusyError extends Error {
    readonly name = "OwnerIntakeIncomingBusyError";
    readonly code = "owner_intake_incoming_busy";
    readonly retryable = true;
}
export declare class OwnerIntakeIncomingFullError extends Error {
    readonly name = "OwnerIntakeIncomingFullError";
    readonly code = "owner_intake_incoming_full";
}
export declare class OwnerIntakeIncomingConflictError extends Error {
    readonly name = "OwnerIntakeIncomingConflictError";
    readonly code = "owner_intake_incoming_conflict";
    constructor(eventId: string);
}
export interface OwnerIntakeIncomingEntry {
    readonly eventId: string;
    readonly scopeId: string;
    readonly payload: unknown;
    readonly enqueuedAt: number;
}
export interface OwnerIntakeIncomingJournalOptions {
    readonly workspaceId: string;
    readonly file: string;
    readonly key: () => Buffer | Promise<Buffer>;
    readonly maxEntries?: number;
    readonly maxBytes?: number;
    readonly lockTimeoutMs?: number;
}
/** Signed outbox shared by every host process, independent of main queue ownership. */
export declare function ownerIntakeIncomingFile(workspace: string): string;
export declare class OwnerIntakeIncomingJournal {
    private readonly workspaceId;
    private readonly file;
    private readonly key;
    private readonly maxEntries;
    private readonly maxBytes;
    private readonly lockTimeoutMs;
    private tail;
    constructor(options: OwnerIntakeIncomingJournalOptions);
    /** Atomically persists one unconfirmed observation and payload; identical duplicates are idempotent. */
    enqueue(observation: {
        readonly eventId: string;
        readonly scopeId: string;
    }, payload: unknown): Promise<OwnerIntakeIncomingEntry>;
    /** Verifies and returns every unconfirmed incoming entry in insertion order. */
    pending(): Promise<readonly OwnerIntakeIncomingEntry[]>;
    /** Removes confirmed entries atomically; unknown ids are ignored. */
    acknowledge(eventIds: readonly string[]): Promise<void>;
    private serialize;
    private readEntries;
    private writeDocument;
    private readFileWithRetry;
    private withLock;
    private releaseLock;
    private resolveKey;
}
export type ReadOnlyOwnerIntakeIncomingState = {
    readonly kind: 'missing';
} | {
    readonly kind: 'invalid';
} | {
    readonly kind: 'ok';
    readonly entries: readonly OwnerIntakeIncomingEntry[];
};
/** Sync cross-process read of the signed incoming journal without taking queue or journal locks. */
export declare function readOwnerIntakeIncomingStateReadOnlySync(file: string, workspaceId: string, key: Buffer, options?: {
    readonly maxEntries?: number;
    readonly maxBytes?: number;
}): ReadOnlyOwnerIntakeIncomingState;
/** Fail-closed gate decision for pending incoming observations of one scope. */
export declare function ownerIntakeIncomingReadOnlyDecision(state: ReadOnlyOwnerIntakeIncomingState, scopeId: string): OwnerIntakeGateDecision;
/** One-call sync read + decision helper for cross-process protected gates. */
export declare function ownerIntakeIncomingDecisionSync(file: string, workspaceId: string, key: Buffer, scopeId: string, options?: {
    readonly maxEntries?: number;
    readonly maxBytes?: number;
}): OwnerIntakeGateDecision;
