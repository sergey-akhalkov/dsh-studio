import { type AdapterCaller, type AdapterCreateRequest, type AdapterCreateResult, type AdapterLogger, type AdapterPromptRequest, type AdapterPromptResult, type AdapterResourceSlot, type AdapterSessionRow, type AdapterStopRequest, type AdapterStopResult, type InteractionAuthority, type InteractionRecord, type NodeEventQueue, type NodeEventQueueStats, type NodeEventRecord, type OwnerProof, type OwnerTrustState, type TrustConfirmation } from '@dsh-studio/mesh-core';
export type WorkerRefusalCode = 'invalid-request' | 'invalid-event' | 'invalid-interaction' | 'worker-offline' | 'worker-revoked' | 'stale-leadership' | 'attempt-conflict' | 'task-ended' | 'unknown-attempt' | 'stale-attempt' | 'stale-result' | 'already-terminal' | 'already-finished' | 'not-running' | 'not-started' | 'saturated' | 'resource-busy' | 'resource-unavailable' | 'workspace-required' | 'workspace-not-allowed' | 'workspace-missing' | 'workspace-git-unavailable' | 'workspace-preparation-failed' | 'backpressure' | 'queue-full' | 'attention-pending' | 'event-too-large' | 'task-not-active' | 'duplicate-event' | 'adapter-unavailable' | 'prompt-rejected' | 'prompt-unavailable' | 'stop-not-confirmed';
export interface WorkerRefusal {
    readonly code: WorkerRefusalCode;
    readonly message: string;
}
/** Structural subset of the shared NodeAdapter used by the worker supervisor. */
export interface WorkerNodeAdapter {
    create(caller: AdapterCaller, request: AdapterCreateRequest): Promise<AdapterCreateResult>;
    prompt(caller: AdapterCaller, request: AdapterPromptRequest): Promise<AdapterPromptResult>;
    stopRun(caller: AdapterCaller, request: AdapterStopRequest): Promise<AdapterStopResult>;
    listSessions?(caller: AdapterCaller): Promise<readonly AdapterSessionRow[]>;
}
export interface WorkerWorkspace {
    readonly id: string;
    readonly title?: string;
    readonly path: string;
}
export interface WorkerRepoRequest {
    readonly commit: string;
    readonly branch?: string;
}
export interface WorkerResultReference {
    readonly kind: 'commit' | 'branch' | 'patch' | 'artifact';
    readonly value: string;
    readonly label?: string;
}
export interface WorkspaceCheckoutRequest {
    readonly taskId: string;
    readonly attemptId: string;
    readonly workspaceId?: string;
    readonly workspacePath: string;
    readonly commit: string;
    readonly branch?: string;
}
export interface WorkspaceCheckout {
    readonly cwd: string;
    readonly commit: string;
    readonly branch?: string;
}
export interface WorkspaceResultRequest extends WorkspaceCheckoutRequest {
    readonly checkout: WorkspaceCheckout;
}
/** Worker-local workspace/git capabilities used for isolated worktrees and result references. */
export interface WorkerWorkspaceGit {
    prepare(request: WorkspaceCheckoutRequest): WorkspaceCheckout | Promise<WorkspaceCheckout>;
    collect?(request: WorkspaceResultRequest): readonly WorkerResultReference[] | Promise<readonly WorkerResultReference[]>;
    cleanup?(request: {
        readonly taskId: string;
        readonly attemptId: string;
        readonly cwd: string;
    }): void | Promise<void>;
}
export type WorkerAttemptStatus = 'starting' | 'running' | 'waiting-human' | 'stopping' | 'done' | 'stopped';
export interface WorkerTaskRequest {
    readonly taskId: string;
    readonly attemptId: string;
    readonly leaderNodeId: string;
    readonly leadSessionId?: string;
    readonly leadProfileId?: string;
    readonly leadInstanceId?: string;
    readonly term: number;
    readonly epoch: number;
    readonly workspaceId?: string;
    readonly workspacePath?: string;
    readonly repo?: WorkerRepoRequest;
    readonly agentPreset?: string;
    readonly prompt: string;
    readonly resources?: readonly string[];
    readonly timeBudgetMs?: number;
    readonly costBudget?: number;
}
export interface WorkerFollowUpRequest {
    readonly taskId: string;
    readonly attemptId: string;
    readonly leaderNodeId: string;
    readonly term: number;
    readonly epoch: number;
    readonly requestId: string;
    readonly prompt: string;
}
export interface WorkerCancelRequest {
    readonly taskId: string;
    readonly attemptId: string;
    readonly leaderNodeId: string;
    readonly term: number;
    readonly epoch: number;
    readonly requestId?: string;
}
export interface WorkerReconcileRequest {
    readonly taskId: string;
    readonly leaderNodeId: string;
    readonly term: number;
    readonly epoch: number;
}
export interface WorkerAttemptResultInput {
    readonly taskId: string;
    readonly attemptId: string;
    readonly term: number;
    readonly epoch: number;
    readonly outcome: 'done' | 'stopped';
    readonly reason?: string;
    readonly reference?: unknown;
}
export interface WorkerAttentionRequest {
    readonly interactionId: string;
    readonly taskId: string;
    readonly attemptId: string;
    readonly kind: 'question' | 'approval';
    readonly request: unknown;
    readonly requestId?: string;
    readonly toolCallId?: string;
    readonly createdAt?: number;
    readonly expiresAt: number;
}
export interface WorkerLocalDecisionRequest {
    readonly interactionId: string;
    readonly value: unknown;
    readonly now?: number;
}
export interface WorkerRemoteDecisionRequest {
    readonly interactionId: string;
    readonly value: unknown;
    readonly proof?: OwnerProof;
    readonly trustState?: OwnerTrustState;
    readonly trustConfirmation?: TrustConfirmation | null;
    readonly now?: number;
}
export interface WorkerOwnerTrustSnapshot {
    readonly trustState: OwnerTrustState;
    readonly trustConfirmation?: TrustConfirmation | null;
}
export type WorkerOwnerTrustProvider = () => WorkerOwnerTrustSnapshot | null | undefined | Promise<WorkerOwnerTrustSnapshot | null | undefined>;
export interface WorkerAttemptResult {
    readonly taskId: string;
    readonly attemptId: string;
    readonly term: number;
    readonly epoch: number;
    readonly outcome: 'done' | 'stopped';
    readonly reason?: string;
    readonly reference?: unknown;
    readonly references: readonly WorkerResultReference[];
    readonly finishedAt: number;
}
export interface WorkerAttempt {
    readonly taskId: string;
    readonly attemptId: string;
    readonly nodeId: string;
    readonly leaderNodeId: string;
    readonly leadSessionId?: string;
    readonly leadProfileId?: string;
    readonly leadInstanceId?: string;
    readonly term: number;
    readonly epoch: number;
    readonly status: WorkerAttemptStatus;
    readonly workspaceId?: string;
    readonly workspacePath: string;
    readonly cwd: string;
    readonly repo?: WorkerRepoRequest;
    readonly checkout?: WorkspaceCheckout;
    readonly resources: readonly string[];
    readonly sessionId?: string;
    readonly agentPreset?: string;
    readonly timeBudgetMs: number;
    readonly costBudget: number;
    readonly startedAt: number;
    readonly deadlineAt: number;
    readonly createdAt: number;
    readonly updatedAt: number;
    readonly attention?: {
        readonly interactionId: string;
        readonly kind: 'question' | 'approval';
        readonly eventId: string;
        readonly openedAt: number;
    };
    readonly result?: WorkerAttemptResult;
}
export type WorkerAdmissionResult = {
    readonly accepted: true;
    readonly attempt: WorkerAttempt;
} | ({
    readonly accepted: false;
} & WorkerRefusal);
export type WorkerFollowUpResult = {
    readonly ok: true;
    readonly attempt: WorkerAttempt;
} | ({
    readonly ok: false;
} & WorkerRefusal);
export type WorkerFinishResult = {
    readonly ok: true;
    readonly attempt: WorkerAttempt;
    readonly result: WorkerAttemptResult;
} | ({
    readonly ok: false;
} & WorkerRefusal);
export interface WorkerCancelResult {
    readonly acknowledged: boolean;
    readonly stopped: boolean;
    readonly code?: WorkerRefusalCode;
    readonly message?: string;
    readonly attempt?: WorkerAttempt;
    readonly result?: WorkerAttemptResult;
}
export type WorkerReconcileResult = {
    readonly ok: true;
    readonly taskId: string;
    readonly attempt?: WorkerAttempt;
    readonly result?: WorkerAttemptResult;
    readonly observedRun?: 'running' | 'idle' | 'missing' | 'unknown';
    readonly pendingEvents: readonly NodeEventRecord[];
} | ({
    readonly ok: false;
} & WorkerRefusal);
export type WorkerAttentionResult = {
    readonly accepted: true;
    readonly interaction: InteractionRecord;
    readonly event?: NodeEventRecord;
} | ({
    readonly accepted: false;
} & WorkerRefusal);
export interface WorkerBudgetEnforcement {
    readonly taskId: string;
    readonly attemptId: string;
    readonly reason: 'time-budget' | 'cost-budget';
    readonly result: WorkerAttemptResult;
    readonly stopAcknowledged?: boolean;
}
export interface WorkerSupervisorStatus {
    readonly nodeId: string;
    readonly online: boolean;
    readonly revoked: boolean;
    readonly maxConcurrentRuns: number;
    readonly activeRuns: number;
    readonly availableRuns: number;
    readonly saturated: boolean;
    readonly activeAttempts: readonly WorkerAttempt[];
    readonly resourceLocks: readonly {
        readonly resource: string;
        readonly taskId: string;
        readonly attemptId: string;
    }[];
    readonly queue: NodeEventQueueStats;
    readonly leadership: {
        readonly term: number;
        readonly epoch: number;
    };
}
export interface WorkerBudgetMeterInfo {
    readonly taskId: string;
    readonly attemptId: string;
    readonly sessionId: string;
}
export interface WorkerSupervisorOptions {
    readonly nodeId: string;
    readonly statePath: string;
    readonly adapter: WorkerNodeAdapter;
    readonly events: NodeEventQueue;
    readonly interactions: InteractionAuthority;
    readonly workspaces: readonly WorkerWorkspace[];
    readonly allowedWorkspaceRoots?: readonly string[];
    readonly workspaceGit?: WorkerWorkspaceGit;
    readonly resourceSlots?: readonly AdapterResourceSlot[];
    readonly maxConcurrentRuns: number;
    readonly defaultTimeBudgetMs: number;
    readonly defaultCostBudget: number;
    readonly maxTimeBudgetMs?: number;
    readonly maxCostBudget?: number;
    readonly clock?: () => number;
    readonly costMeter?: (info: WorkerBudgetMeterInfo) => number | Promise<number>;
    readonly budgetSweepIntervalMs?: number;
    readonly ownerTrustProvider?: WorkerOwnerTrustProvider;
    readonly logger?: AdapterLogger;
}
/**
 * Worker-side supervisor for remote-agents tasks. It owns durable task/session links,
 * worker-enforced budgets, local capacity and exclusive resources, workspace isolation,
 * event-queue backpressure and local/relayed approval authority.
 */
export declare class WorkerSupervisor {
    readonly nodeId: string;
    readonly events: NodeEventQueue;
    readonly interactions: InteractionAuthority;
    private readonly options;
    private state;
    private online;
    private lockTail;
    private readonly budgetSweepIntervalMs;
    private budgetTimer;
    private budgetSweepInFlight;
    constructor(options: WorkerSupervisorOptions);
    private clock;
    private persist;
    private withLock;
    private allowedRoots;
    private isAllowedPath;
    private checkLeadership;
    private observeLeadership;
    private activeAttempts;
    private normalizeTaskRequest;
    private fingerprintOf;
    private resolveWorkspace;
    private resourceCapacity;
    private resourceRefusal;
    private capacityRefusal;
    private queueHasRoomForNewTask;
    private cleanupCheckout;
    private resumeStartingAttempt;
    /** Admit one immutable attempt, creating or reusing its durable helper session. */
    admit(input: WorkerTaskRequest): Promise<WorkerAdmissionResult>;
    private findActiveAttempt;
    /** Deliver a follow-up prompt to the same durable helper session. */
    followUp(input: WorkerFollowUpRequest): Promise<WorkerFollowUpResult>;
    private terminalize;
    /** Record the worker-observed terminal outcome of the named attempt. */
    finishAttempt(input: WorkerAttemptResultInput): Promise<WorkerFinishResult>;
    /** Stop only the named attempt's run; acknowledge only after worker confirmation. */
    cancel(input: WorkerCancelRequest): Promise<WorkerCancelResult>;
    /** Observe the attempt on behalf of a (possibly new) leader without reassigning or retrying. */
    reconcile(input: WorkerReconcileRequest): Promise<WorkerReconcileResult>;
    private overlayEvent;
    /** Pending bounded worker events with attention records carrying their latest decision in place. */
    pendingEvents(): readonly NodeEventRecord[];
    pendingEventsForTask(taskId: string): readonly NodeEventRecord[];
    acknowledgeEvent(eventId: string): boolean;
    private expireInteractions;
    private afterDecision;
    /** Open a pending question/approval and its single unacknowledged attention record. */
    requestAttention(input: WorkerAttentionRequest): WorkerAttentionResult;
    /** Decide a local worker approval by local OS/user authority; no remote proof is required. */
    decideLocally(input: WorkerLocalDecisionRequest): InteractionRecord;
    /** Decide a relayed approval with owner-device proof and quorum-confirmed fresh trust. */
    decideRemote(input: WorkerRemoteDecisionRequest): Promise<InteractionRecord>;
    private resolveOwnerTrust;
    /** Start periodic worker-side budget enforcement; idempotent and does not pin the process. */
    start(): void;
    /** Stop periodic worker-side budget enforcement; idempotent. */
    stop(): void;
    /**
     * Enforce worker-side time and cost budgets without contacting the lead. Terminal
     * outcomes stay queued for the next leader to reconcile; attempts are never retried.
     */
    sweep(now?: number): Promise<readonly WorkerBudgetEnforcement[]>;
    private enforceBudgets;
    /** Pending questions/approvals on this worker, visible to the local owner UI. */
    pendingInteractions(): readonly InteractionRecord[];
    attempt(taskId: string): WorkerAttempt | undefined;
    result(taskId: string): WorkerAttemptResult | undefined;
    setOnline(online: boolean): void;
    /** Revoke this worker durably: no further work, follow-ups or relayed decisions. */
    revoke(): void;
    status(): WorkerSupervisorStatus;
    /** Durable helper-session links for the Host workspace catalog. */
    sessionLinks(): readonly {
        readonly sessionId: string;
        readonly taskId: string;
        readonly attemptId: string;
        readonly leadNodeId: string;
        readonly leadSessionId?: string;
        readonly leadProfileId?: string;
        readonly leadInstanceId?: string;
        readonly status: WorkerAttemptStatus;
        readonly updatedAt: number;
    }[];
}
