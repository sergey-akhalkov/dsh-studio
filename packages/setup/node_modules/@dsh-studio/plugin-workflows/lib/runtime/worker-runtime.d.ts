export declare const DEFAULT_MAX_HEAVY_WORKERS = 2;
export declare const DEFAULT_MAX_HEAVY_QUEUE_ITEMS = 1024;
export declare const DEFAULT_MAX_ACTOR_QUEUE_ITEMS = 1024;
export type WorkerRole = 'coordinator' | 'heavy';
export interface WorkerInitData {
    readonly role: WorkerRole;
    readonly workspaceId?: string;
    readonly generation?: number;
}
export interface RuntimeEvent {
    readonly eventId: string;
    readonly sequence: number;
    readonly kind: string;
    readonly payload?: unknown;
}
export interface HeavyTask {
    readonly task: string;
    readonly payload?: unknown;
}
export type RuntimeErrorCode = 'invalid-request' | 'disposed' | 'stale-generation' | 'cancelled' | 'queue-items-overflow' | 'unknown-task' | 'task-failed' | 'worker-exit';
export interface RuntimeErrorPayload {
    readonly code: RuntimeErrorCode;
    readonly message: string;
}
export declare class RuntimeWorkerError extends Error {
    readonly name = "RuntimeWorkerError";
    readonly code: RuntimeErrorCode;
    constructor(code: RuntimeErrorCode, message: string);
}
export interface HostAction {
    readonly id: string;
    readonly workspaceId: string;
    readonly generation: number;
    readonly name: string;
    readonly payload?: unknown;
    readonly at: number;
}
export type HostActionHandler = (action: HostAction) => void | Promise<void>;
export interface CoordinatorPong {
    readonly id: number;
    readonly workspaceId: string;
    readonly generation: number;
    readonly admittedEvents: number;
    readonly pendingHeavy: number;
}
export type HeavyOutcome = {
    readonly ok: true;
    readonly value?: unknown;
} | {
    readonly ok: false;
    readonly error: RuntimeErrorPayload;
};
export type MainToCoordinatorMessage = {
    readonly type: 'coordinator/event';
    readonly commandId: string;
    readonly generation: number;
    readonly event: RuntimeEvent;
} | {
    readonly type: 'coordinator/heavy';
    readonly commandId: string;
    readonly generation: number;
    readonly jobId: string;
    readonly task: string;
    readonly payload?: unknown;
} | {
    readonly type: 'coordinator/fence';
    readonly generation: number;
} | {
    readonly type: 'coordinator/ping';
    readonly id: number;
} | {
    readonly type: 'coordinator/shutdown';
} | ({
    readonly type: 'heavy/result';
    readonly jobId: string;
    readonly workspaceId: string;
    readonly generation: number;
} & HeavyOutcome);
export type CoordinatorToMainMessage = {
    readonly type: 'coordinator/ack';
    readonly commandId: string;
    readonly status: 'accepted' | 'stale';
    readonly reason?: string;
} | {
    readonly type: 'heavy/request';
    readonly jobId: string;
    readonly workspaceId: string;
    readonly generation: number;
    readonly task: string;
    readonly payload?: unknown;
} | {
    readonly type: 'host/action';
    readonly action: HostAction;
} | ({
    readonly type: 'heavy/settled';
    readonly jobId: string;
} & HeavyOutcome) | {
    readonly type: 'coordinator/pong';
    readonly pong: CoordinatorPong;
};
export type MainToHeavyMessage = {
    readonly type: 'heavy/execute';
    readonly jobId: string;
    readonly task: string;
    readonly payload?: unknown;
} | {
    readonly type: 'heavy/shutdown';
};
export type HeavyToMainMessage = {
    readonly type: 'heavy/ready';
} | ({
    readonly type: 'heavy/result';
    readonly jobId: string;
} & HeavyOutcome);
export type RuntimeRejectionReason = 'invalid-event' | 'invalid-request' | 'stopped' | 'disposed' | 'queue-items-overflow' | 'worker-exited';
export type RuntimeSubmitResult = {
    readonly ok: true;
} | {
    readonly ok: false;
    readonly reason: RuntimeRejectionReason;
};
export type HeavySubmitResult = {
    readonly ok: true;
    readonly jobId: string;
    readonly promise: Promise<unknown>;
} | {
    readonly ok: false;
    readonly reason: RuntimeRejectionReason;
};
export interface WorkspaceActor {
    readonly workspaceId: string;
    readonly generation: number;
    readonly stopped: boolean;
    submit(event: RuntimeEvent): RuntimeSubmitResult;
    runHeavy(task: HeavyTask): HeavySubmitResult;
    /** Fence the current generation, cancel its work, and stop accepting commands. */
    stop(): void;
    /** Open a fresh active generation (fencing the current one when still active). */
    beginGeneration(): number;
    ping(): Promise<CoordinatorPong>;
}
export interface WorkerRuntimeOptions {
    /**
     * Compiled worker entry. Defaults to `./worker-entry.js` beside this module. Tests
     * importing this source file pass the URL of the built `lib/runtime/worker-entry.js`.
     */
    readonly workerEntry?: URL | string;
    readonly maxHeavyWorkers?: number;
    readonly maxHeavyQueueItems?: number;
    readonly maxActorQueueItems?: number;
    readonly onHostAction?: HostActionHandler;
}
export interface WorkerRuntimeStats {
    readonly actors: number;
    readonly heavyWorkers: number;
    readonly heavyActive: number;
    readonly heavyQueued: number;
    readonly inFlightCommands: number;
    readonly jobsPending: number;
    readonly actionsDelivered: number;
    readonly staleActionsRejected: number;
    readonly actionFailures: number;
    readonly disposed: boolean;
}
export declare class WorkerRuntime {
    private readonly workerEntry;
    private readonly maxActorQueueItems;
    private readonly pool;
    private readonly actors;
    private readonly handles;
    private readonly jobs;
    private readonly actionQueue;
    private actionHandler;
    private actionDrainScheduled;
    private actionChain;
    private commandSeq;
    private jobSeq;
    private pingSeq;
    private actionsDelivered;
    private staleActionsRejected;
    private actionFailures;
    private disposed;
    private disposePromise;
    constructor(options?: WorkerRuntimeOptions);
    /** Returns the lazy workspace actor with its own coordinator worker. */
    actor(workspaceId: string): WorkspaceActor;
    setHostActionHandler(handler: HostActionHandler | undefined): void;
    flushHostActions(): Promise<void>;
    stats(): WorkerRuntimeStats;
    dispose(): Promise<void>;
    private submitEvent;
    private runHeavy;
    private stopActor;
    private beginGeneration;
    private fenceActor;
    private settleJob;
    private pingCoordinator;
    private sendCoordinator;
    private handleCoordinatorMessage;
    private handleHeavyRequest;
    private handlePoolComplete;
    private handleHostAction;
    private scheduleActionDrain;
    private drainActions;
    private dispatchAction;
    private handleCoordinatorExit;
    private shutdownActor;
}
