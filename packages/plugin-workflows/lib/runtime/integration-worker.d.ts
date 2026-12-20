import { type HostTaskFallback } from './host-worker-adapter.js';
import { type HeavyTaskName, type HeavyTaskPayload, type HeavyTaskResult } from './worker-runtime.js';
export type HostWorkerHealth = 'ready' | 'degraded';
export interface HostHeavyTasksOptions {
    readonly workerEntry?: URL | string;
    readonly fallback?: HostTaskFallback;
    readonly maxHeavyWorkers?: number;
    readonly maxQueueItems?: number;
    readonly maxWorkspaceQueueItems?: number;
}
export interface HostHeavyRunOptions {
    readonly workspace?: string;
    readonly generation?: number;
    readonly signal?: AbortSignal;
    readonly fallback?: HostTaskFallback;
}
/**
 * One heavy-worker adapter per plugin. Pure serializable tasks run on the
 * bounded worker pool; a missing or failed worker falls back in-process when
 * allowed, while a Stop/dispose generation fence cancels in-flight work
 * without re-running it inline. One fence covers every workspace job of this
 * plugin instance.
 */
export declare class HostHeavyTasks {
    private readonly workerEntry;
    private readonly defaultFallback;
    private readonly maxHeavyWorkers;
    private readonly maxQueueItems;
    private readonly maxWorkspaceQueueItems;
    private readonly entryAvailable;
    private adapter;
    private readonly workspaceGenerations;
    private globalGeneration;
    private disposed;
    private degraded;
    constructor(options?: HostHeavyTasksOptions);
    health(): HostWorkerHealth;
    /** Whether the configured heavy worker entry resolves to an existing file. */
    workerEntryAvailable(): boolean;
    /** Cancel in-flight jobs for one workspace (or all) by advancing its generation. */
    fence(workspace?: string): void;
    run<K extends HeavyTaskName>(task: K, payload: HeavyTaskPayload<K>, options?: HostHeavyRunOptions): Promise<HeavyTaskResult<K>>;
    dispose(): Promise<void>;
    private workerAdapter;
    private runFallback;
    private runInlineFenced;
    private currentGeneration;
    private maxGeneration;
    private assertGenerationCurrent;
    private executeInline;
}
