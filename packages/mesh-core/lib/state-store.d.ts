import { type RaftLegacyPersistedState, type RaftPersistedState, type RaftStorage } from './raft.js';
export declare const LEGACY_BACKUP_FORMAT = "dsh-mesh-raft-legacy-backup";
export declare const LEGACY_BACKUP_VERSION = 1;
export interface LegacyRaftBackupEnvelope {
    readonly format: typeof LEGACY_BACKUP_FORMAT;
    readonly version: typeof LEGACY_BACKUP_VERSION;
    readonly sha256: string;
    readonly state: RaftLegacyPersistedState;
}
export declare function legacyBackupPath(statePath: string): string;
export declare function isLegacyRaftState(value: unknown): value is RaftLegacyPersistedState;
export declare function verifyLegacyBackup(value: unknown): RaftLegacyPersistedState;
export declare function readLegacyBackup(backupPath: string): RaftLegacyPersistedState;
export declare function writeLegacyBackup(backupPath: string, state: RaftLegacyPersistedState): Promise<void>;
export interface RestoreRaftStateOptions {
    readonly statePath: string;
    readonly backupPath?: string;
}
/** Verify the preserved legacy state and atomically restore it over the new format. */
export declare function restoreRaftStateBackup(options: RestoreRaftStateOptions): Promise<{
    readonly statePath: string;
    readonly backupPath: string;
}>;
export interface FileRaftStorageOptions {
    readonly path: string;
    readonly backupPath?: string;
}
/** File-backed storage that backs up a legacy state before its first v2 rewrite. */
export declare class FileRaftStorage<TState = unknown> implements RaftStorage<TState> {
    readonly path: string;
    readonly backupPath: string;
    constructor(options: FileRaftStorageOptions);
    load(): RaftPersistedState<TState> | null;
    save(state: RaftPersistedState<TState>): Promise<void>;
}
