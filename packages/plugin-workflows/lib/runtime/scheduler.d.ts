import type { RuntimePriority } from './contracts.js';
export declare const DEFAULT_MAX_HEAVY_TASKS = 2;
export declare const DEFAULT_MAX_IO = 16;
export declare const DEFAULT_MAX_QUEUE_ITEMS = 1024;
export declare const DEFAULT_MAX_QUEUE_BYTES: number;
export declare const DEFAULT_STARVATION_LIMIT = 32;
export declare const DEFAULT_CHUNK_SIZE = 16;
export interface RuntimeJobContext {
    readonly jobId: string;
    readonly priority: RuntimePriority;
    readonly workspaceId: string;
    readonly signal: AbortSignal;
}
export interface RuntimeJob<T = unknown> {
    readonly id: string;
    readonly priority: RuntimePriority;
    readonly workspaceId: string;
    readonly resources?: readonly string[];
    readonly signal?: AbortSignal;
    /** Defaults to true; set false for coordinator work that bypasses the heavy-worker bound. */
    readonly heavy?: boolean;
    /** Caller-supplied queue byte estimate so the scheduler stays bounded without inspecting closures. */
    readonly sizeBytes?: number;
    readonly run: (context: RuntimeJobContext) => T | Promise<T>;
}
export type SchedulerSubmitRejectionReason = 'invalid-job' | 'duplicate-id' | 'aborted' | 'queue-items-overflow' | 'queue-bytes-overflow' | 'disposed';
export type SchedulerSubmitResult<T> = {
    readonly ok: true;
    readonly id: string;
    readonly promise: Promise<T>;
} | {
    readonly ok: false;
    readonly reason: SchedulerSubmitRejectionReason;
};
export interface RuntimeSchedulerOptions {
    readonly maxHeavy?: number;
    readonly maxIo?: number;
    readonly maxQueueItems?: number;
    readonly maxQueueBytes?: number;
    readonly starvationLimit?: number;
    readonly now?: () => number;
}
export interface SchedulerWaitMetrics {
    readonly count: number;
    readonly totalMs: number;
    readonly maxMs: number;
    readonly lastMs: number;
}
export interface RuntimeSchedulerStats {
    readonly queued: number;
    readonly active: number;
    readonly activeHeavy: number;
    readonly queuedBytes: number;
    readonly queuedByPriority: Readonly<Record<RuntimePriority, number>>;
    readonly waitByPriority: Readonly<Record<RuntimePriority, SchedulerWaitMetrics>>;
    readonly queueWait: SchedulerWaitMetrics;
    readonly dispatched: number;
    readonly completed: number;
    readonly failed: number;
    readonly cancelled: number;
    readonly rejected: number;
    readonly overflow: number;
}
export interface RunChunkedOptions {
    readonly chunkSize?: number;
    readonly signal?: AbortSignal;
    readonly yieldTo?: () => void | Promise<void>;
}
/**
 * Bounded in-memory scheduler for Workflows background work. Resource locks are
 * acquired all-or-nothing for active jobs and released in finally; queued jobs
 * never hold a lock. Strict P0–P4 priority is used within each dispatch choice,
 * with round-robin across workspaces at the same priority and a bounded
 * anti-starvation promotion after `starvationLimit` intervening dispatches.
 */
export declare class RuntimeScheduler {
    private readonly maxHeavy;
    private readonly maxIo;
    private readonly maxQueueItems;
    private readonly maxQueueBytes;
    private readonly starvationLimit;
    private readonly now;
    private readonly buckets;
    private readonly queuedByPriority;
    private readonly waitByPriority;
    private readonly queueWait;
    private readonly locks;
    private readonly jobsById;
    private readonly activeJobs;
    private readonly idleWaiters;
    private pendingCount;
    private queuedBytes;
    private activeCount;
    private activeHeavyCount;
    private dispatchedTotal;
    private sequence;
    private completed;
    private failed;
    private cancelled;
    private rejected;
    private overflow;
    private disposed;
    private disposePromise;
    private scheduling;
    private scheduleRequested;
    constructor(options?: RuntimeSchedulerOptions);
    submit<T>(job: RuntimeJob<T>): SchedulerSubmitResult<T>;
    enqueue<T>(job: RuntimeJob<T>): SchedulerSubmitResult<T>;
    stats(): RuntimeSchedulerStats;
    drain(): Promise<void>;
    dispose(): Promise<void>;
    private schedule;
    private dispatchOne;
    private selectNext;
    private canStart;
    private removeFromPending;
    private cancelQueued;
    private runEntry;
    private recordWait;
    private updateWaitMetrics;
    private isIdle;
    private notifyIdle;
}
/**
 * Runs `work` over items in bounded chunks and yields between chunks. Call it
 * inside a scheduled job to keep that job's resource locks held until every
 * chunk completes; aborting rejects with the signal reason.
 */
export declare function runChunked<T>(items: Iterable<T> | AsyncIterable<T>, work: (item: T, index: number) => void | Promise<void>, options?: RunChunkedOptions): Promise<void>;
