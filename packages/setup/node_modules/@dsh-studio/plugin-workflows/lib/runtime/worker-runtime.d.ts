import type { AreaWatermarks, JournalCheckpoint, JournalRecord } from './contracts.js';
import type { OutboxEntry } from './journal.js';
import type { VerifiedHistoryTaskPayload, VerifiedHistoryTaskResult } from './verified-history.js';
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
export interface WaitTaskPayload {
    readonly shared: SharedArrayBuffer;
    readonly started?: SharedArrayBuffer;
    readonly index?: number;
    readonly expected?: number;
    readonly timeoutMs?: number;
}
export interface WaitTaskResult {
    readonly result: string;
    readonly value: number;
}
export interface ReviewContextInputPayload {
    readonly changedFiles: readonly {
        readonly path: string;
        readonly diff: string;
        readonly relevant?: boolean;
    }[];
    readonly evidence: readonly {
        readonly id: string;
        readonly text: string;
        readonly relevant?: boolean;
    }[];
    readonly mandatoryPaths: readonly string[];
    readonly mandatoryEvidenceIds: readonly string[];
}
export interface ReviewContextResult {
    readonly files: Readonly<Record<string, string>>;
    readonly evidence: Readonly<Record<string, string>>;
    readonly prompt: string;
    readonly sizeBytes: number;
    readonly estimatedTokens: number;
}
export interface SnapshotKeyPayload {
    readonly repositoryIdentity: string;
    readonly worktreeIdentity: string;
    readonly reviewScope: string;
    readonly headOid: string;
    readonly verifiedInputsDigest: string;
    readonly changeDigest: string;
    readonly snapshotFormatVersion: number;
}
export interface ReviewInputSignaturePayload {
    readonly root: string;
    readonly entries: readonly (readonly [string, string])[];
}
export interface ReviewInputSignatureResult extends ReviewInputSignaturePayload {
    readonly signatureHash: string;
}
export interface ReviewChangedEntry {
    readonly path: string;
    readonly mode: string;
    readonly type: string;
    readonly digest: string;
    readonly sha256?: string;
    readonly size?: number;
    readonly blobOid?: string;
    readonly status?: string;
    readonly originalPath?: string;
}
export interface PreparedReviewInputsResult {
    readonly root: string;
    readonly completeness: boolean;
    readonly headOid: string | undefined;
    readonly repositoryIdentity: string;
    readonly worktreeIdentity: string;
    readonly verifiedInputsDigest: string;
    readonly generation: number;
    readonly changedPaths: readonly string[];
    readonly changed: readonly ReviewChangedEntry[];
    readonly snapshotKeyInputs: {
        readonly repositoryIdentity: string;
        readonly worktreeIdentity: string;
        readonly headOid: string | undefined;
        readonly verifiedInputsDigest: string;
        readonly completeness: boolean;
    };
}
export interface PromptRunSummary {
    readonly id: string;
    readonly status: string;
    readonly definition: {
        readonly id: string;
    };
    readonly steps: readonly {
        readonly id: string;
        readonly state: string;
    }[];
    readonly branchPath?: readonly string[];
    readonly nextStep?: string;
}
/**
 * Serializable dedupe state for trigger evaluation. The worker rebuilds the
 * `isDuplicate(key, definition)` callback from these keys so no closure crosses
 * the thread boundary.
 */
export interface TriggerDedupeSpec {
    readonly keys: readonly string[];
    /** Change suffix for condition-bearing definitions (`key\0change`). */
    readonly currentChange?: string;
    /** Non-empty enables the task-review checked-task dedupe bypass. */
    readonly taskReviewTaskIds?: readonly string[];
}
export interface RetentionFileInfo {
    readonly name: string;
    readonly size: number;
    readonly mtimeMs: number;
}
export interface RetentionPlanInput {
    readonly files: readonly RetentionFileInfo[];
    readonly now: number;
    readonly retentionMs?: number;
    readonly maxWorkspaceBytes?: number;
}
export interface RetentionPlanResult {
    readonly remove: readonly string[];
    readonly kept: readonly RetentionFileInfo[];
    readonly keptBytes: number;
}
export interface ColdStartReplayResult {
    readonly checkpoint: JournalCheckpoint | undefined;
    readonly records: readonly JournalRecord[];
    readonly watermarks: Readonly<Record<string, AreaWatermarks>>;
    readonly outbox: readonly OutboxEntry[];
}
export declare const HEAVY_TASK_NAMES: readonly ["echo", "sha256", "wait", "recovery/execution", "recovery/change-lead", "reconciliation/assessments", "adoption/verify", "trigger/evaluate", "trigger/classify-intent", "trigger/evaluate-intent", "prompt/active-runs", "retention/plan", "runtime/cold-start-replay", "verified-history/load", "projection/verify", "review/context", "review/prepare-inputs", "review/worktree-digest", "review/input-signature", "review/changed-inputs", "review/snapshot-key", "review/snapshot-verify", "evidence/verify", "evidence/spec-digest", "evidence/review-digest", "evidence/hash-spec-artifacts"];
export type HeavyTaskName = (typeof HEAVY_TASK_NAMES)[number];
export declare function isHeavyTaskName(value: unknown): value is HeavyTaskName;
export interface HeavyTaskPayloads {
    readonly echo: unknown;
    readonly sha256: string;
    readonly wait: WaitTaskPayload;
    readonly 'recovery/execution': {
        readonly input: unknown;
    };
    readonly 'recovery/change-lead': {
        readonly input: unknown;
    };
    readonly 'reconciliation/assessments': {
        readonly input: unknown;
    };
    readonly 'adoption/verify': {
        readonly workspace: string;
        readonly change: string;
    };
    readonly 'trigger/evaluate': {
        readonly definition: unknown;
        readonly event: unknown;
        readonly context: unknown;
        /** Serializable replacement for `context.isDuplicate`. */
        readonly dedupe?: TriggerDedupeSpec;
        /** Shorthand for `dedupe.keys` when no scoping or bypass is needed. */
        readonly dedupeKeys?: readonly string[];
    };
    readonly 'trigger/classify-intent': {
        readonly text: string;
    };
    readonly 'trigger/evaluate-intent': {
        readonly definition: unknown;
        readonly classification: unknown;
        readonly context: unknown;
        readonly dedupe?: TriggerDedupeSpec;
        readonly dedupeKeys?: readonly string[];
    };
    readonly 'prompt/active-runs': {
        readonly runs: readonly PromptRunSummary[];
    };
    readonly 'retention/plan': RetentionPlanInput;
    readonly 'runtime/cold-start-replay': {
        readonly areaDir: string;
        readonly hmacKeyHex: string;
        readonly maxSegmentBytes?: number;
    };
    readonly 'verified-history/load': VerifiedHistoryTaskPayload;
    readonly 'projection/verify': {
        readonly document: unknown;
        readonly hmacKeyHex: string;
    };
    readonly 'review/context': {
        readonly input: ReviewContextInputPayload;
    };
    readonly 'review/prepare-inputs': {
        readonly worktree: string;
        readonly full?: boolean;
    };
    readonly 'review/worktree-digest': {
        readonly worktree: string;
        readonly refresh?: boolean;
    };
    readonly 'review/input-signature': {
        readonly kind: 'spec' | 'reviewed';
        readonly changeDir: string;
        readonly cwd?: string;
    };
    readonly 'review/changed-inputs': {
        readonly previous: ReviewInputSignaturePayload;
        readonly current: ReviewInputSignaturePayload;
    };
    readonly 'review/snapshot-key': {
        readonly input: SnapshotKeyPayload;
    };
    readonly 'review/snapshot-verify': {
        readonly directory: string;
        readonly manifest?: unknown;
    };
    readonly 'evidence/verify': {
        readonly evidence: unknown;
        readonly context: unknown;
        readonly item?: string;
        /** Serializable marker; the worker reconstructs `git.defaultGit` for it. */
        readonly runGit?: 'default';
    };
    readonly 'evidence/spec-digest': {
        readonly changeDir: string;
    };
    readonly 'evidence/review-digest': {
        readonly input: {
            readonly scope: 'whole' | 'task';
            readonly specDigest: string;
            readonly tree?: string;
            readonly artifactDigest?: string;
        };
    };
    readonly 'evidence/hash-spec-artifacts': {
        readonly files: readonly (readonly [string, string])[];
        readonly skipSpecs: boolean;
    };
}
export interface HeavyTaskResults {
    readonly echo: unknown;
    readonly sha256: string;
    readonly wait: WaitTaskResult;
    readonly 'recovery/execution': unknown;
    readonly 'recovery/change-lead': unknown;
    readonly 'reconciliation/assessments': unknown;
    readonly 'adoption/verify': {
        readonly ok: true;
        readonly digest: string;
    } | {
        readonly ok: false;
        readonly reason: string;
    };
    readonly 'trigger/evaluate': unknown;
    readonly 'trigger/classify-intent': unknown;
    readonly 'trigger/evaluate-intent': unknown;
    readonly 'prompt/active-runs': {
        readonly text: string;
    };
    readonly 'retention/plan': RetentionPlanResult;
    readonly 'runtime/cold-start-replay': ColdStartReplayResult;
    readonly 'verified-history/load': VerifiedHistoryTaskResult;
    readonly 'projection/verify': unknown;
    readonly 'review/context': ReviewContextResult;
    readonly 'review/prepare-inputs': PreparedReviewInputsResult;
    readonly 'review/worktree-digest': {
        readonly digest: string | undefined;
    };
    readonly 'review/input-signature': ReviewInputSignatureResult;
    readonly 'review/changed-inputs': {
        readonly paths: readonly string[];
    };
    readonly 'review/snapshot-key': {
        readonly key: string;
    };
    readonly 'review/snapshot-verify': unknown;
    readonly 'evidence/verify': unknown;
    readonly 'evidence/spec-digest': {
        readonly digest: string;
    };
    readonly 'evidence/review-digest': {
        readonly digest: string;
    };
    readonly 'evidence/hash-spec-artifacts': {
        readonly digest: string;
    };
}
export type HeavyTaskPayload<K extends HeavyTaskName> = HeavyTaskPayloads[K];
export type HeavyTaskResult<K extends HeavyTaskName> = HeavyTaskResults[K];
export type RuntimeErrorCode = 'invalid-request' | 'disposed' | 'stale-generation' | 'cancelled' | 'queue-items-overflow' | 'unknown-task' | 'task-failed' | 'worker-exit' | 'file-too-large' | 'unreadable-store' | 'corrupt-hmac' | 'invalid-run' | 'stale-revision' | 'stale-projection';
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
export interface PoolJobInput {
    readonly jobId: string;
    readonly workspaceId: string;
    readonly generation: number;
    readonly task: string;
    readonly payload: unknown;
}
export type PoolJob = PoolJobInput;
export interface PoolStats {
    readonly workers: number;
    readonly active: number;
    readonly queued: number;
}
export type PoolSubmitResult = {
    readonly ok: true;
} | {
    readonly ok: false;
    readonly reason: 'disposed' | 'queue-items-overflow';
};
export declare class HeavyWorkerPool {
    private readonly entry;
    private readonly maxWorkers;
    private readonly maxQueueItems;
    private readonly onComplete;
    private readonly queue;
    private readonly workers;
    private disposed;
    private disposePromise;
    constructor(options: {
        readonly entry: URL | string;
        readonly maxWorkers: number;
        readonly maxQueueItems: number;
        readonly onComplete: (job: PoolJob, outcome: HeavyOutcome) => void;
    });
    submit(input: PoolJobInput): PoolSubmitResult;
    stats(): PoolStats;
    /** Drop queued jobs and terminate workers blocked on matching jobs; caller settles the jobs. */
    cancelWhere(predicate: (job: PoolJob) => boolean): void;
    /** Cancel one queued or running job; caller settles its promise. */
    cancelJob(jobId: string): boolean;
    dispose(): Promise<void>;
    private pump;
    private findIdleWorker;
    private spawnWorker;
    private assign;
    private handleMessage;
    private handleError;
    private handleExit;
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
