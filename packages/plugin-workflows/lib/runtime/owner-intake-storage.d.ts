import type { OwnerIntakeStorage, StoredOwnerIntakeRecord } from './owner-intake.js';
export interface OwnerIntakeFileStorageOptions {
    readonly workspaceId: string;
    readonly file: string;
    /** Resolves a host-key-derived Buffer; a missing key rejects and fails closed. */
    readonly key: () => Buffer | Promise<Buffer>;
}
/** Signed retry metadata plus the owner input needed to replay a pending attempt. */
export declare function ownerIntakeStateFile(workspace: string): string;
export declare class OwnerIntakeFileStorage implements OwnerIntakeStorage {
    private readonly workspaceId;
    private readonly file;
    private readonly key;
    private readonly payloads;
    constructor(options: OwnerIntakeFileStorageOptions);
    remember(eventId: string, payload: unknown): void;
    payloadOf(eventId: string): unknown;
    forget(eventId: string): void;
    load(): Promise<readonly StoredOwnerIntakeRecord[]>;
    save(records: readonly StoredOwnerIntakeRecord[]): Promise<void>;
    private resolveKey;
    private verify;
}
