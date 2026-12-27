import type { Context } from '@deepseek-ai/cordis';
import type { OpenSpecRuntimeManager } from './runtime.js';
export type ContextSyncState = 'not-checked' | 'updated' | 'unchanged' | 'skipped' | 'error' | 'unavailable';
export interface ContextSyncStatus {
    readonly state: ContextSyncState;
    readonly message?: string;
    readonly configPath?: string;
    readonly backupPath?: string;
    readonly policyRevision?: number;
    readonly updatedAt?: string;
}
export interface ContextSyncMonitor {
    status(workspaceKey?: string): ContextSyncStatus;
    latest(): ContextSyncStatus;
}
/**
 * Keep the user's OpenSpec config context tuned for the official Explore
 * workflow before a session reaches its next model step. The manager coalesces
 * per-agent attempts, re-resolves the workspace on every step, and never lets
 * failures block model execution.
 */
export declare function registerExploreContextSync(ctx: Context, runtime: OpenSpecRuntimeManager, guidance: string): ContextSyncMonitor;
