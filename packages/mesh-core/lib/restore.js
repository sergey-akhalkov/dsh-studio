/** Library API and argument parser for the installed restore entry point. */
import { restoreRaftStateBackup } from './state-store.js';
export { legacyBackupPath, readLegacyBackup, restoreRaftStateBackup } from './state-store.js';
export const RESTORE_USAGE = 'usage: dsh-mesh-restore --state <raft-state.json> [--backup <legacy-backup.json>]';
export function parseRestoreArgs(argv) {
    let statePath;
    let backupPath;
    for (let index = 0; index < argv.length; index += 1) {
        const argument = argv[index];
        if (argument === '--help' || argument === '-h')
            return { help: true };
        if (argument === '--state') {
            const value = argv[index + 1];
            if (value === undefined || value.startsWith('--')) {
                throw new Error('--state requires a path');
            }
            statePath = value;
            index += 1;
            continue;
        }
        if (argument === '--backup') {
            const value = argv[index + 1];
            if (value === undefined || value.startsWith('--')) {
                throw new Error('--backup requires a path');
            }
            backupPath = value;
            index += 1;
            continue;
        }
        if (argument?.startsWith('-')) {
            throw new Error(`unknown option: ${argument}`);
        }
        if (statePath !== undefined)
            throw new Error('only one state path may be provided');
        statePath = argument;
    }
    if (statePath === undefined || statePath.trim() === '') {
        throw new Error('a Raft state path is required');
    }
    return {
        statePath,
        ...(backupPath === undefined ? {} : { backupPath }),
    };
}
export async function runRestoreCli(argv, io = {}) {
    const stdout = io.stdout ?? console.log;
    const stderr = io.stderr ?? console.error;
    try {
        const parsed = parseRestoreArgs(argv);
        if ('help' in parsed) {
            stdout(RESTORE_USAGE);
            return 0;
        }
        const result = await restoreRaftStateBackup({
            statePath: parsed.statePath,
            ...(parsed.backupPath === undefined ? {} : { backupPath: parsed.backupPath }),
        });
        stdout(`restored legacy Raft state from ${result.backupPath} to ${result.statePath}`);
        return 0;
    }
    catch (error) {
        stderr(error instanceof Error ? error.message : String(error));
        return 1;
    }
}
