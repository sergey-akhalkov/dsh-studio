export { legacyBackupPath, readLegacyBackup, restoreRaftStateBackup } from './state-store.js';
export declare const RESTORE_USAGE = "usage: dsh-mesh-restore --state <raft-state.json> [--backup <legacy-backup.json>]";
export interface RestoreCliOptions {
    readonly statePath: string;
    readonly backupPath?: string;
}
export declare function parseRestoreArgs(argv: readonly string[]): RestoreCliOptions | {
    readonly help: true;
};
export interface RestoreCliIO {
    readonly stdout?: (line: string) => void;
    readonly stderr?: (line: string) => void;
}
export declare function runRestoreCli(argv: readonly string[], io?: RestoreCliIO): Promise<number>;
