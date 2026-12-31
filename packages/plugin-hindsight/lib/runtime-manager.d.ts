/** Private, checksummed Hindsight runtime generations with staging and rollback. */
import { spawn } from 'node:child_process';
export type RuntimeErrorCode = 'invalid-config' | 'uv-unavailable' | 'catalog-unavailable' | 'no-compatible-release' | 'install-failed' | 'checksum-mismatch' | 'candidate-failed' | 'not-staged' | 'backup-unavailable' | 'rollback-failed';
export declare class RuntimeError extends Error {
    readonly code: RuntimeErrorCode;
    constructor(code: RuntimeErrorCode, message: string, options?: {
        cause?: unknown;
    });
}
export interface RuntimeCommandResult {
    readonly code: number;
    readonly stdout: string;
    readonly stderr: string;
}
export interface RuntimeCommandOptions {
    readonly cwd?: string;
    readonly env?: NodeJS.ProcessEnv;
    readonly timeoutMs?: number;
}
export interface RuntimeCommandRunner {
    run(command: string, args: readonly string[], options?: RuntimeCommandOptions): Promise<RuntimeCommandResult>;
}
/** Default process runner; output is bounded and failures are reported by exit code. */
export declare function createRuntimeCommandRunner(spawnImpl?: typeof spawn, defaultTimeoutMs?: number): RuntimeCommandRunner;
export interface RuntimeReleaseCandidate {
    readonly embed: string;
    readonly api: string;
    readonly stable: boolean;
    readonly compatible: boolean;
    readonly python?: string;
    readonly uv?: string;
}
export interface RuntimeManifest {
    readonly schemaVersion: 1;
    readonly generation: string;
    readonly embed: string;
    readonly api: string;
    readonly python: string;
    readonly uv: string;
    readonly createdAt: string;
    readonly checksums: Record<string, string>;
}
export interface StagedRuntime {
    readonly id: string;
    readonly directory: string;
    readonly manifest: RuntimeManifest;
}
export interface RuntimeCandidateContext {
    readonly generation: string;
    readonly directory: string;
    readonly venvDirectory: string;
    readonly pythonExecutable: string;
    readonly tempDatabaseDirectory: string;
    readonly manifest: RuntimeManifest;
    /** Machine-local environment for the verified candidate (for example the configured LLM key). */
    readonly env?: NodeJS.ProcessEnv;
    readonly run: (command: string, args: readonly string[], options?: RuntimeCommandOptions) => Promise<RuntimeCommandResult>;
}
export type RuntimeCandidateVerifier = (context: RuntimeCandidateContext) => Promise<void>;
export interface RuntimeBackupRecord {
    readonly schemaVersion: 1;
    readonly backupId: string;
    readonly runtimeGeneration: string | null;
    readonly dataDir: string;
    readonly createdAt: string;
    readonly dataChecksum: string;
}
export interface RuntimeActivationResult {
    readonly generation: StagedRuntime;
    readonly previousGeneration: string | null;
    readonly backup?: RuntimeBackupRecord;
}
export interface RuntimeRollbackResult {
    readonly backup: RuntimeBackupRecord;
    readonly generation: string;
}
export interface RuntimeManagerOptions {
    readonly rootDir: string;
    readonly platform?: NodeJS.Platform;
    readonly arch?: string;
    readonly runner?: RuntimeCommandRunner;
    readonly uvPath?: string;
    readonly fetchImpl?: typeof fetch;
    readonly catalog?: () => Promise<readonly RuntimeReleaseCandidate[]>;
    readonly verifyCandidate?: RuntimeCandidateVerifier;
    readonly now?: () => Date;
}
/**
 * Stop the detached cmd/postgres processes pg0 leaves behind when a Hindsight
 * API is terminated. Their command lines name the store's data directory, so
 * only processes started for that exact store match (pg0 uses forward slashes).
 */
export declare function terminateProcessesReferencingDirectory(directory: string): Promise<void>;
/**
 * Owns plugin-private runtime generations, the latest-stable selection, staging
 * verification, activation pointers and schema-safe data backups.
 */
export declare class RuntimeManager {
    private readonly rootDir;
    private readonly platform;
    private readonly arch;
    private readonly runner;
    private readonly uvPath;
    private readonly fetchImpl;
    private readonly catalog;
    private readonly verifyCandidate;
    private readonly now;
    constructor(options: RuntimeManagerOptions);
    private get runtimesDir();
    private get stagingDir();
    private get pointerPath();
    private get backupsDir();
    /** Select the newest stable compatible release, never a prerelease or incompatible pair. */
    selectLatestStable(): Promise<RuntimeReleaseCandidate>;
    private ensureUv;
    private downloadWindowsUv;
    private installInto;
    private verifyDirectory;
    /** Install and verify a candidate in staging without changing the active runtime. */
    stageCandidate(requested?: RuntimeReleaseCandidate, options?: {
        readonly env?: NodeJS.ProcessEnv;
    }): Promise<StagedRuntime>;
    private readManifest;
    /** List complete staged generations, verifying each manifest on demand. */
    listGenerations(): Promise<StagedRuntime[]>;
    /** Re-verify every file of one staged generation before activation. */
    verifyGeneration(generationId: string): Promise<StagedRuntime>;
    private readCurrent;
    currentGeneration(): string | null;
    /** Activate a verified generation, backing up data first when schema may migrate. */
    activateGeneration(generationId: string, options: {
        dataDir: string;
        mayMigrateSchema?: boolean;
    }): Promise<RuntimeActivationResult>;
    private backupData;
    listBackups(): RuntimeBackupRecord[];
    /** Restore both the previous runtime pointer and its database backup. */
    rollback(backupId?: string): Promise<RuntimeRollbackResult>;
}
/** Relative path helper kept local to avoid leaking machine-local paths into reports. */
export declare function relativeRuntimePath(root: string, target: string): string;
/** Checksum every file in a directory, exported for backup integrity tests. */
export declare function runtimeTreeChecksum(directory: string): string;
/** Read a runtime manifest using the same strict validator as the manager. */
export declare function readRuntimeManifest(directory: string): RuntimeManifest;
export declare function runtimeDirectorySize(directory: string): number;
