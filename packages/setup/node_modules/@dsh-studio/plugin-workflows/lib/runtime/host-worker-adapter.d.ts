import { type HeavyTaskName, type HeavyTaskPayload, type HeavyTaskResult } from './worker-runtime.js';
export declare const DEFAULT_MAX_WORKSPACE_QUEUE_ITEMS = 256;
export type HostTaskFallback = 'inline' | 'none';
export type HostTaskRejectionReason = 'invalid-request' | 'disposed' | 'stale-generation' | 'cancelled' | 'queue-items-overflow';
export type HostTaskSubmitResult<T = unknown> = {
    readonly ok: true;
    readonly jobId: string;
    readonly promise: Promise<T>;
} | {
    readonly ok: false;
    readonly reason: HostTaskRejectionReason;
};
export interface HostTaskOptions {
    /** Jobs are fenced per workspace; omitted jobs share the empty workspace key. */
    readonly workspaceId?: string;
    /** Expected current generation; a stale value is rejected before enqueueing. */
    readonly generation?: number;
    readonly signal?: AbortSignal;
    /** Inline fallback runs only when heavy workers fail to boot or exit. */
    readonly fallback?: HostTaskFallback;
}
export interface HostWorkerAdapterOptions {
    readonly workerEntry?: URL | string;
    readonly maxHeavyWorkers?: number;
    readonly maxQueueItems?: number;
    readonly maxWorkspaceQueueItems?: number;
    readonly fallback?: HostTaskFallback;
}
export interface HostWorkerAdapterStats {
    readonly disposed: boolean;
    readonly jobsPending: number;
    readonly heavyWorkers: number;
    readonly heavyActive: number;
    readonly heavyQueued: number;
    readonly inlineFallbacks: number;
    readonly staleRejected: number;
    readonly cancelled: number;
    readonly taskFailures: number;
    readonly workerExits: number;
}
/**
 * Host-facing route for pure serializable heavy tasks. The main thread only
 * tracks job promises and fences; execution happens in the shared bounded
 * worker pool, with an explicit inline fallback when workers cannot boot.
 */
export declare class HostWorkerAdapter {
    private readonly pool;
    private readonly maxWorkspaceQueueItems;
    private readonly fallback;
    private readonly jobs;
    private readonly workspaceGenerations;
    private globalGeneration;
    private jobSeq;
    private inlineFallbacks;
    private staleRejected;
    private cancelled;
    private taskFailures;
    private workerExits;
    private disposed;
    private disposePromise;
    constructor(options?: HostWorkerAdapterOptions);
    /** Current effective generation for a workspace. */
    generation(workspaceId?: string): number;
    /** Fence one workspace (or all workspaces), rejecting in-flight jobs as stale. */
    fence(workspaceId?: string): number;
    /** Open a fresh generation for new work; same fence semantics as `fence`. */
    beginGeneration(workspaceId?: string): number;
    submitTask<K extends HeavyTaskName>(task: K, payload: HeavyTaskPayload<K>, options?: HostTaskOptions): HostTaskSubmitResult<HeavyTaskResult<K>>;
    /** Submit a task with a caller-supplied result type (for host-domain results). */
    submitTaskAs<T>(task: string, payload: unknown, options?: HostTaskOptions): HostTaskSubmitResult<T>;
    runTask<K extends HeavyTaskName>(task: K, payload: HeavyTaskPayload<K>, options?: HostTaskOptions): Promise<HeavyTaskResult<K>>;
    /** Run a task with a caller-supplied result type (for host-domain results). */
    runTaskAs<T>(task: string, payload: unknown, options?: HostTaskOptions): Promise<T>;
    stats(): HostWorkerAdapterStats;
    dispose(): Promise<void>;
    private enqueueTask;
    private currentGeneration;
    private maxGeneration;
    private workspaceJobCount;
    private isCurrent;
    private cancelAndReject;
    private settleResolve;
    private settleReject;
    private cleanupJob;
    private handleComplete;
    private runInlineFallback;
}
