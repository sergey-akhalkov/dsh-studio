import { type OwnerIntakeObservation, type OwnerIntakeStorage, type StoredOwnerIntakeRecord } from './owner-intake.js';
import { type OwnerIntakeIncomingEntry } from './owner-intake-incoming.js';
/** Another live host owns this workspace queue, or its marker raced with release. */
export declare class OwnerIntakeOwnershipBusyError extends Error {
    readonly name = "OwnerIntakeOwnershipBusyError";
    readonly retryable = true;
    constructor(message?: string);
}
export interface OwnerIntakeFileStorageOptions {
    readonly workspaceId: string;
    readonly file: string;
    /** Resolves a host-key-derived Buffer; a missing key rejects and fails closed. */
    readonly key: () => Buffer | Promise<Buffer>;
    /** Optional signed incoming outbox path; defaults beside the main state file. */
    readonly incomingFile?: string;
}
/** Signed retry metadata plus the owner input needed to replay a pending attempt. */
export declare function ownerIntakeStateFile(workspace: string): string;
export declare class OwnerIntakeFileStorage implements OwnerIntakeStorage {
    private readonly workspaceId;
    private readonly file;
    private readonly ownerDir;
    private readonly key;
    private readonly incoming;
    private payloads;
    private ownerToken;
    private tail;
    constructor(options: OwnerIntakeFileStorageOptions);
    remember(eventId: string, payload: unknown): void;
    payloadOf(eventId: string): unknown;
    forget(eventId: string): void;
    enqueueIncoming(observation: OwnerIntakeObservation, payload: unknown): Promise<OwnerIntakeIncomingEntry>;
    pendingIncoming(): Promise<readonly OwnerIntakeIncomingEntry[]>;
    ackIncoming(eventIds: readonly string[]): Promise<void>;
    load(): Promise<readonly StoredOwnerIntakeRecord[]>;
    private loadLocked;
    save(records: readonly StoredOwnerIntakeRecord[]): Promise<void>;
    private saveLocked;
    /** Releases the workspace queue ownership; safe to call more than once. */
    release(): Promise<void>;
    private serialize;
    private ensureOwnership;
    private markerStatus;
    private requireOwnedMarker;
    private inspectOwner;
    private renameWithOwnershipCheck;
    private resolveKey;
    private verify;
}
