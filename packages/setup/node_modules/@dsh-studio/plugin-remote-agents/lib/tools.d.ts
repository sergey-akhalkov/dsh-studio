import { type NodeEventRecord } from '@dsh-studio/mesh-core';
import { type BoardCommand, type BoardCommandResult, type BoardState, type TaskAssignment, type TaskAttempt, type TaskAttention, type TaskDispatch, type TaskReservation, type TaskResult, type TaskStatus } from './board.js';
import type { WorkerAdmissionResult, WorkerCancelRequest, WorkerCancelResult, WorkerFollowUpRequest, WorkerFollowUpResult, WorkerReconcileRequest, WorkerReconcileResult, WorkerSupervisorStatus, WorkerTaskRequest } from './worker.js';
/** The four fields that identify the authenticated bound lead session. */
export interface LeadCaller {
    readonly nodeId: string;
    readonly sessionId: string;
    readonly term: number;
    readonly epoch: number;
}
/** Active leader lease as reported by the lead authority service. */
export interface LeaderLeaseStatus {
    readonly active: boolean;
    readonly quorum: boolean;
    readonly term: number;
    readonly epoch: number | null;
    readonly leaderNodeId: string | null;
    /** Optional transport/offline signal; false refuses orchestration calls. */
    readonly online?: boolean;
}
/**
 * Structural subset of the lead service the orchestration tools need. The
 * Host `RemoteAgentsLeadService` satisfies this interface directly; admin and
 * human-only methods are never referenced here.
 */
export interface OrchestrationLeadService {
    leaseStatus(): LeaderLeaseStatus | Promise<LeaderLeaseStatus>;
    resolveLeadCaller(input: {
        readonly sessionId: string;
        readonly nodeId?: string;
    }): LeadCaller | Promise<LeadCaller>;
    assertLeadAuthority?(caller: LeadCaller): LeadCaller | Promise<LeadCaller>;
    boardState(): BoardState;
    applyBoardCommand(caller: LeadCaller, command: BoardCommand): Promise<BoardCommandResult> | BoardCommandResult;
}
/** Worker-local dispatch surface backed by a WorkerSupervisor or remote client. */
export interface OrchestrationWorker {
    admit(request: WorkerTaskRequest): Promise<WorkerAdmissionResult>;
    followUp(request: WorkerFollowUpRequest): Promise<WorkerFollowUpResult>;
    cancel(request: WorkerCancelRequest): Promise<WorkerCancelResult>;
    reconcile(request: WorkerReconcileRequest): Promise<WorkerReconcileResult>;
    status?(): WorkerSupervisorStatus | Promise<WorkerSupervisorStatus>;
    pendingEvents?(): readonly NodeEventRecord[] | Promise<readonly NodeEventRecord[]>;
    acknowledgeEvent?(eventId: string): boolean | Promise<boolean>;
}
/** Live capacity and advertised placement data for one worker. */
export interface WorkerResourceCapacity {
    readonly id: string;
    readonly capacity?: number;
    readonly available?: number;
    readonly labels?: readonly string[];
}
export interface WorkerPlacementInfo {
    readonly nodeId: string;
    readonly online: boolean;
    readonly revoked?: boolean;
    readonly os?: string;
    readonly labels?: readonly string[];
    readonly workspaces?: readonly string[];
    readonly presets?: readonly string[];
    readonly resources?: readonly WorkerResourceCapacity[];
    readonly maxConcurrentRuns?: number;
    readonly activeRuns?: number;
    readonly availableRuns?: number;
    readonly saturated?: boolean;
    readonly queueBackpressured?: boolean;
    readonly resourceLocks?: readonly {
        readonly resource: string;
        readonly taskId: string;
        readonly attemptId: string;
    }[];
}
/** Placement constraints over advertised worker capabilities. */
export interface PlacementConstraints {
    readonly os?: string;
    readonly workspace?: string;
    readonly resources?: readonly string[];
    readonly labels?: readonly string[];
    readonly preset?: string;
    readonly minFreeSlots?: number;
}
/** Worker directory used for placement queries and dispatch. */
export interface OrchestrationWorkers {
    list(): readonly WorkerPlacementInfo[] | Promise<readonly WorkerPlacementInfo[]>;
    get(nodeId: string): OrchestrationWorker | undefined;
}
/** Result of evaluating one worker against optional placement constraints. */
export interface WorkerPlacementEvaluation {
    readonly nodeId: string;
    readonly eligible: boolean;
    readonly reasons: readonly string[];
    readonly online: boolean;
    readonly revoked: boolean;
    readonly os: string | null;
    readonly labels: readonly string[];
    readonly workspaces: readonly string[];
    readonly presets: readonly string[];
    readonly resources: readonly {
        readonly id: string;
        readonly capacity: number;
        readonly available: number;
        readonly labels?: readonly string[];
    }[];
    readonly maxConcurrentRuns: number | null;
    readonly activeRuns: number | null;
    readonly availableRuns: number | null;
    readonly saturated: boolean;
    readonly queueBackpressured: boolean;
}
export interface OrchestrationToolsDeps {
    readonly lead: OrchestrationLeadService;
    readonly workers: OrchestrationWorkers;
    readonly leadIdentity?: {
        readonly profileId: string;
        readonly instanceId: string;
    };
    readonly now?: () => number;
    readonly newId?: () => string;
    readonly sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
    readonly defaultWaitMs?: number;
    readonly maxWaitMs?: number;
    readonly defaultPollMs?: number;
    readonly logger?: {
        warn?(message: string): void;
    };
}
/** Minimal execution context shape accepted from the DSH tools service. */
export interface RemoteAgentToolExec {
    readonly agent?: unknown;
    readonly sessionId?: string;
    readonly signal?: AbortSignal;
}
export interface RemoteAgentToolDefinition {
    readonly name: string;
    readonly description: string;
    readonly parameters: Record<string, unknown>;
    readonly output: {
        readonly schema: Record<string, unknown>;
        render(args: unknown, value: unknown): readonly unknown[];
    };
    execute(args: unknown, exec: RemoteAgentToolExec): Promise<unknown>;
}
export interface RemoteAgentToolRegistry {
    register(definition: RemoteAgentToolDefinition): unknown;
}
export declare class OrchestrationToolError extends Error {
    readonly name = "OrchestrationToolError";
    readonly code: string;
    readonly revision?: number;
    constructor(code: string, message: string, options?: {
        readonly cause?: unknown;
        readonly revision?: number;
    });
}
export declare const REMOTE_AGENT_TOOL_NAMES: readonly ['remote_agents_create_task', 'remote_agents_add_dependency', 'remote_agents_remove_dependency', 'remote_agents_assign_task', 'remote_agents_prompt', 'remote_agents_stop', 'remote_agents_status', 'remote_agents_wait', 'remote_agents_reconcile', 'remote_agents_placement', 'remote_agents_summary'];
export type RemoteAgentToolName = (typeof REMOTE_AGENT_TOOL_NAMES)[number];
export interface BlockedDependencyReason {
    readonly dependency: string;
    readonly status: TaskStatus | 'missing';
}
export interface TaskStatusView {
    readonly id: string;
    readonly title: string;
    readonly description?: string;
    readonly status: TaskStatus;
    readonly dependencies: readonly string[];
    readonly unsatisfiedPrerequisites: readonly string[];
    readonly blockedReasons: readonly BlockedDependencyReason[];
    readonly assignment?: TaskAssignment;
    readonly dispatch?: TaskDispatch;
    readonly reservation?: TaskReservation;
    readonly attempts: readonly TaskAttempt[];
    readonly attention?: TaskAttention;
    readonly result?: TaskResult;
    readonly createdAt: number;
    readonly updatedAt: number;
}
export interface AttentionStatusItem {
    readonly taskId: string;
    readonly attentionId: string | null;
    readonly openedAt: number | null;
    readonly status: 'waiting-human';
    readonly kind?: 'question' | 'approval';
    readonly attemptId?: string;
    readonly expiresAt?: number;
    readonly decisionState?: string;
}
export interface WorkerEventSummary {
    readonly workerId: string;
    readonly eventId: string;
    readonly taskId: string;
    readonly kind: string;
    readonly action: string;
    readonly detail?: string;
}
/**
 * Runtime for the model-facing orchestration tools. All handlers resolve and
 * validate the bound lead caller, serialize state mutations, fence external
 * worker calls, and route board changes through the existing reducer via the
 * replicated lead service.
 */
export declare class OrchestrationTools {
    private readonly deps;
    private readonly toolList;
    private lockTail;
    constructor(deps: OrchestrationToolsDeps);
    /** All model-facing orchestration tool definitions. */
    get definitions(): readonly RemoteAgentToolDefinition[];
    /** Register all tools against a DSH tools registry; returns a disposer. */
    register(registry: RemoteAgentToolRegistry): () => void;
    private now;
    private newId;
    private withLock;
    private resolveCaller;
    private assertAuthorized;
    private withAuthorizedMutation;
    private withAuthorizedRead;
    private applyCommand;
    private applyCommandResult;
    private callWorker;
    private evaluateWorkers;
    private buildTaskRequest;
    private cancelUnconfirmedAttempt;
    private createTask;
    private addDependency;
    private removeDependency;
    private assignTask;
    private prompt;
    private stop;
    private acknowledgeEvent;
    private eventCommandId;
    private syncWorkerEvents;
    private ingestEvent;
    private ingestAttentionEvent;
    private ingestTerminalEvent;
    private collectAttention;
    private countsOf;
    private status;
    private summary;
    private placement;
    private reconcile;
    private waitForEvents;
    private buildTools;
}
/** Build the orchestration tool runtime. */
export declare function createOrchestrationTools(deps: OrchestrationToolsDeps): OrchestrationTools;
/** Register all model-facing orchestration tools against a DSH tools registry. */
export declare function registerOrchestrationTools(registry: RemoteAgentToolRegistry, deps: OrchestrationToolsDeps): OrchestrationTools;
