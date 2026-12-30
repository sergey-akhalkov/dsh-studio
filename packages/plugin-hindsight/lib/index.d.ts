import type { Context } from '@deepseek-ai/cordis';
import { type HindsightHostConfig, HindsightHostController } from './host-controller.js';
export * from './activation.js';
export * from './activation-runtime.js';
export * from './backup-cycle.js';
export * from './backup-sanitizer.js';
export * from './bootstrap.js';
export * from './cluster-settings.js';
export * from './conflict-merge.js';
export * from './credentials.js';
export * from './diagnostics.js';
export * from './effective-config.js';
export type { ArchiveCounts, ArchiveScopeOptions, BankExportMetadata, RepositoryIndex, RepositoryIndexEntry, } from './export-archive.js';
export { applyArchiveScope, BANK_METADATA_FILE, BANKS_DIR, bankFolderName, buildBankFiles, buildRepositoryIndex, INDEX_FILE, METADATA_SCHEMA_VERSION, parseBankMetadata, parseRepositoryIndex, sanitizeBankId, sha256Hex, TRANSFER_SCHEMA_VERSION, unsanitizeBankId, } from './export-archive.js';
export type { BankTransferResult, CompletedExportOperation, OperationMetadata, TransferClientOptions, } from './export-client.js';
export { TransferClient } from './export-client.js';
export type { ExportConfig, MachineExportConfig, ResolvedExportConfig } from './export-config.js';
export { DEFAULT_EXPORT_CONFIG, EXPORT_CONFIG_FILE, isForbiddenExportDir, machineExportConfigPath, readMachineExportConfig, resolveExportConfig, } from './export-config.js';
export type { ExportCycleOptions, ExportCycleResult } from './export-cycle.js';
export { runExportCycle } from './export-cycle.js';
export type { ExportErrorCode } from './export-errors.js';
export { ExportError, messageOf } from './export-errors.js';
export * from './export-generations.js';
export type { CommitOptions, GitBootstrapOptions, GitBootstrapResult, GitRunOptions, GitRunResult, PackOptions, PushOptions, PushResult, } from './export-git.js';
export { bootstrapRepository, clearStaleIndexLock, commitSnapshot, currentBranch, EXPORT_GIT_IDENTITY, EXPORT_GITIGNORE, gitOutput, hasCommits, hasUnpushedCommits, LOOSE_OBJECT_LIMIT, MAX_PUSHABLE_BLOB_BYTES, packLooseObjects, pushSnapshot, rememberedExportRemote, STALE_INDEX_LOCK_MS, } from './export-git.js';
export type { ExportScheduler, SchedulerOptions } from './export-scheduler.js';
export { createExportScheduler } from './export-scheduler.js';
export type { BankSnapshotInput, LockOptions, SnapshotLock, SnapshotOptions, SnapshotResult, } from './export-snapshot.js';
export { acquireSnapshotLock, DEFAULT_LOCK_STALE_MS, LOCK_FILE, normalizedContentHash, PENDING_FILE, recoverPendingSnapshot, STAGING_DIR, writeSnapshot, } from './export-snapshot.js';
export type { ArchiveEntries } from './export-zip.js';
export { packArchive, unpackArchive } from './export-zip.js';
export * from './gateway.js';
export * from './host-controller.js';
export * from './runtime-manager.js';
export * from './settings-routes.js';
export * from './settings-schema.js';
export * from './settings-workflow.js';
export * from './snapshot-version.js';
export * from './supervisor.js';
export * from './webhook-delivery-sidecar.js';
/** Cordis plugin name, equal to the package name. */
export declare const name = "@dsh-studio/plugin-hindsight";
/** The official plugin binds the agent lifecycle events when dynamically loaded. */
export declare const inject: readonly string[];
export type HindsightConfig = HindsightHostConfig;
export { HindsightHostController };
/**
 * Generate the effective loopback-gateway config before dynamically importing
 * the official Hindsight client. The Host owns the managed runtime, gateway,
 * replicated settings/readiness, routes and status-first Settings surface.
 */
export declare function apply(rawCtx: Context, config?: HindsightConfig): Promise<void>;
