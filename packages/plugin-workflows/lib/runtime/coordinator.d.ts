import { type RuntimeLease, type WorkflowEvent } from './contracts.js';
import { type EventInput, EventIntake, type EventSubmitResult } from './event-intake.js';
import { RuntimeJournal } from './journal.js';
import { LeaseManager, type LeaseManagerOptions } from './leases.js';
import { type PreparedProjectionDelta, ProjectionStore, type ProjectionStoreOptions } from './projections.js';
import { type RuntimeJob, RuntimeScheduler } from './scheduler.js';
export interface CoordinatorOptions {
    readonly areaDir: string;
    readonly workspaceId: string;
    readonly ownerId: string;
    readonly hmacKey: Buffer;
    readonly lease?: LeaseManagerOptions;
    readonly projections?: ProjectionStoreOptions;
    readonly scheduler?: {
        readonly maxHeavy?: number;
        readonly maxIo?: number;
        readonly maxQueueItems?: number;
        readonly maxQueueBytes?: number;
        readonly now?: () => number;
    };
    readonly intake?: {
        readonly producerId?: string;
        readonly producerEpoch?: number;
        readonly maxItems?: number;
        readonly maxBytes?: number;
        readonly now?: () => number;
    };
    /** Runs in the scheduler after durable persistence; rules/decisions live here. */
    readonly onEvent: (event: WorkflowEvent, queuedAt: number) => void | Promise<void>;
}
export interface CoordinatorMetrics {
    readonly queued: number;
    readonly active: number;
    readonly activeHeavy: number;
    readonly persistedEvents: number;
    readonly failedEvents: number;
    readonly pendingOutbox: number;
    readonly projection: ReturnType<ProjectionStore['snapshot']>;
}
/**
 * Runtime coordinator: the host submits compact events synchronously and never awaits this class's I/O.
 * Heavy work is bounded by RuntimeScheduler; durable acknowledgement comes only from RuntimeJournal.
 */
export declare class RuntimeCoordinator {
    readonly workspaceId: string;
    readonly intake: EventIntake;
    readonly projections: ProjectionStore;
    readonly scheduler: RuntimeScheduler;
    readonly journal: RuntimeJournal;
    readonly leases: LeaseManager;
    readonly areaDir: string;
    private startPromise;
    private disposed;
    private drainChain;
    private drainTail;
    private drainScheduled;
    private retryTimer;
    private retryAttempt;
    private persistedEvents;
    private failedEvents;
    private unresolvedEvents;
    private readonly applyQueues;
    private readonly applyQueued;
    private readonly appliedEvents;
    private readonly applyActive;
    private readonly retryBlocked;
    private applyJobSequence;
    private readonly onEvent;
    private readonly startedAt;
    constructor(options: CoordinatorOptions);
    start(): Promise<void>;
    /** Reconcile durable journal records that are not settled yet, in order per producer/area. */
    private reconcilePersisted;
    submit(input: EventInput): EventSubmitResult;
    /** Queue arbitrary background work; the caller never awaits it from a handler. */
    enqueue<T>(job: RuntimeJob<T>): import("./scheduler.js").SchedulerSubmitResult<T>;
    /** Nonblocking persistence kick; background failures stay durable/retryable in the intake. */
    private scheduleDrain;
    /** Retry failed persistence independently of future handler activity. */
    private scheduleRetry;
    /** Persist queued events in order, then apply/emit deltas. Safe to call in tests. */
    drainIntake(): Promise<number>;
    private serializeDrain;
    private enqueueApply;
    private requestApply;
    private drainApplyQueue;
    private ensurePersistedMarks;
    private applyPersisted;
    publishDelta(delta: PreparedProjectionDelta): boolean;
    acquireLease(expectedEpoch?: number): Promise<RuntimeLease | undefined>;
    renewLease(lease: RuntimeLease): Promise<RuntimeLease | undefined>;
    releaseLease(lease: RuntimeLease): Promise<boolean>;
    metrics(): CoordinatorMetrics;
    flush(): Promise<void>;
    dispose(): Promise<void>;
    /** Compact event helper for host handlers; no I/O. */
    submitObservation(kind: EventInput['kind'], payload: EventInput['payload'], context?: {
        readonly sessionId?: string;
        readonly turnId?: string;
        readonly stepId?: string;
        readonly mandatory?: boolean;
        readonly dedupeKey?: string;
    }): EventSubmitResult;
}
