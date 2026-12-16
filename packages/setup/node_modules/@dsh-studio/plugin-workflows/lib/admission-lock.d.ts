/**
 * Cross-process advisory file lock in one workspace's `.dsh/workflows` store.
 * The lock directory is published atomically with a token-named owner file;
 * only that owner file is removed on release, so a concurrent reader cannot
 * block release on Windows and a late release cannot touch a successor.
 */
export declare class AdmissionLockError extends Error {
    readonly name = "AdmissionLockError";
}
export interface FileLockOptions {
    readonly timeoutMs?: number;
    readonly pollMs?: number;
    /** A lock older than this is reclaimed even when its owner PID is still alive. */
    readonly staleMs?: number;
    readonly signal?: AbortSignal;
    readonly stopped?: () => boolean;
}
export declare function fileLockPath(workspace: string, name: string): string;
export declare function acquireFileLock(workspace: string, name: string, options?: FileLockOptions): Promise<() => Promise<void>>;
