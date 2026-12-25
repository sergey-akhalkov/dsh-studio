import type { Definition, Step } from './definitions.js';
import { type EvidenceContext } from './evidence.js';
import type { CompletionBoundary, ScopeInput } from './execution/contracts.js';
import { type ExecutionCaller, type ExecutionService } from './execution/scope.js';
import type { HumanQuestionService } from './executors.js';
import type { HostAuth } from './host-auth.js';
import type { WorkflowsMutationEnqueueResult, WorkflowsQueuedMutation } from './mutation-receipts.js';
import { type NoteInput, type ProgressStatus } from './notes.js';
import { type WorkflowRun } from './runs.js';
/**
 * The model-facing `workflows` tool. It is a bounded control surface: list,
 * start an allowed definition, resume, status, host-verified evidence, cancel,
 * a progress note, and a user-confirmed adoption of an existing change. It never
 * accepts a script, a definition body, an install, a receipt write outside the
 * adoption path, or a text claim.
 */
export declare const WORKFLOWS_TOOL_ACTIONS: readonly ["list", "start", "resume", "status", "evidence", "cancel", "adopt", "note", "execution_begin", "execution_status", "execution_stop", "integration_enqueue", "integration_status", "integration_verify", "integration_integrate"];
export type WorkflowsToolAction = (typeof WORKFLOWS_TOOL_ACTIONS)[number];
export interface WorkflowsToolRequest {
    readonly action: WorkflowsToolAction;
    /** Idempotency identity for a start/resume/cancel retry; omitted allocates a fresh one. */
    readonly requestId?: string;
    /** The batch form of `start`: every due review unit of the calling workspace. */
    readonly all?: boolean;
    readonly definitionId?: string;
    readonly runId?: string;
    readonly stepId?: string;
    /** The existing change whose adoption the user must confirm, or the note's change. */
    readonly change?: string;
    /** The host resolves and verifies the declared evidence; text is never it. */
    readonly evidence?: {
        readonly kind: string;
        readonly ref: string;
    };
    /** The note action's task text or stable task id, or a review start's selector. */
    readonly task?: string;
    /** A task-scoped review start's section selector (the tasks.md level-2 key). */
    readonly section?: string;
    /**
     * Review start only: ask the owner directly for one exceptional unchanged
     * round when a current FINDINGS or terminal ERROR settlement would suppress it.
     */
    readonly requestOwnerOverride?: boolean;
    readonly status?: ProgressStatus;
    readonly reason?: string;
    /** execution_begin only: the scope proposed for reconciliation with owner intake. */
    readonly scope?: ScopeInput;
    /** execution_begin only: the requested completion boundary. */
    readonly completion?: CompletionBoundary;
    /** execution_begin only: a stricter delegation choice; never relaxes owner limits. */
    readonly parallel?: boolean;
    /** execution_status and execution_stop only: the execution to inspect or stop. */
    readonly executionId?: string;
    /** integration_enqueue only: the prepared changes to freeze; omitted selects every prepared change. */
    readonly changes?: readonly string[];
    /** integration_enqueue and integration_integrate: the target base reference. */
    readonly base?: string;
    /** integration_status, integration_verify and integration_integrate: one recorded batch. */
    readonly batchId?: string;
    /** execution_status only: bounded portfolio pagination offset. */
    readonly offset?: number;
}
export interface WorkflowsOrchestrationHost {
    enqueueIntegrationBatches(input: {
        readonly base: string;
        readonly changes?: readonly string[];
    }): Promise<unknown>;
    integrationQueueStatus(input: {
        readonly batchId?: string;
    }): Promise<unknown>;
    verifyIntegrationBatch(input: {
        readonly batchId: string;
    }): Promise<unknown>;
    integrateChange(input: {
        readonly change: string;
        readonly base: string;
        readonly batchId?: string;
    }): Promise<unknown>;
}
/** The read-time liveness of one review step: the executor, its unit, or nothing. */
export interface ReviewLiveness {
    readonly state: 'live' | 'waiting' | 'orphaned';
    /** The current attempt count for a live review. */
    readonly attempt?: number;
    /** The live covering review a waiting run waits on. */
    readonly waitingOn?: string;
    /** The bounded reason a pending review step has no executor. */
    readonly reason?: string;
}
/**
 * One due review unit the batch form selects: how its explicit start is
 * addressed and how the bounded report names it.
 */
export interface DueReviewStart {
    /** The installed definition whose explicit start reviews the unit. */
    readonly definition: string;
    /** The change the unit belongs to. */
    readonly change: string;
    /** The unit within the change: a section title, a numbered task, or the scope. */
    readonly unit: string;
    /** The explicit start's selector. */
    readonly selection: {
        readonly change: string;
        readonly task?: string;
        readonly section?: string;
    };
    /** A live or waiting review already covers the unit: report it, never start it. */
    readonly live?: boolean;
    /**
     * A current blocking settlement suppresses ordinary dispatch: the batch
     * reports it with its stored disposition and never starts a reviewer.
     */
    readonly disposition?: 'needs_repair' | 'review_error';
    /** Bounded stored-verdict detail (verdict, digest, finding count). */
    readonly detail?: string;
    /** The applicable recovery path for a terminal review_error settlement. */
    readonly recovery?: 'owner_exception' | 'operator_policy';
}
export interface WorkflowsToolHost {
    readonly workspace: string;
    readonly session: string;
    readonly definitions: readonly Definition[];
    readonly auth: HostAuth;
    readonly questions?: HumanQuestionService;
    readonly maxRuns?: number;
    readonly now?: () => number;
    /** Whether a session is executing a turn; absent means "treat it as executing". */
    readonly sessionExecuting?: (session: string) => boolean;
    /** The host's review-step liveness; absent means the status line has no token. */
    readonly reviewLiveness?: (run: WorkflowRun) => ReviewLiveness | undefined;
    /** The due review units of the calling workspace; absent means no batch form. */
    dueReviewStarts?(): Promise<readonly DueReviewStart[]>;
    /** The host-owned starter; it persists the run before returning. */
    /** The durable integration merge state for an integration-review run. */
    integrationState?(run: WorkflowRun): Promise<string | undefined>;
    /** The host-owned starter; it persists the run before returning. */
    startRun(definition: Definition, at: number, selection?: {
        readonly change?: string;
        readonly task?: string;
        readonly section?: string;
    }, options?: WorkflowsToolRunOptions): Promise<{
        readonly run: WorkflowRun;
        readonly firstStep: string;
        readonly reused?: boolean;
    }>;
    resumeRun(runId: string, at: number, options?: WorkflowsToolRunOptions): Promise<{
        readonly run: WorkflowRun;
        readonly stepId: string;
    }>;
    cancelRun(runId: string, at: number, options?: WorkflowsToolRunOptions): Promise<WorkflowRun>;
    /**
     * Optional queued mutation admission. Present means start/resume/cancel return
     * the immediate submitted receipt and admit in the background; absent keeps
     * synchronous admission.
     */
    enqueueWorkflowsMutation?(mutation: WorkflowsQueuedMutation): WorkflowsMutationEnqueueResult;
    /** Whether the originating turn/session was stopped before this call mutates. */
    mutationStopped?(): boolean;
    /** Every authenticated run in the workspace. */
    listRuns(): Promise<readonly WorkflowRun[]>;
    /** One authenticated run in the workspace, or undefined. */
    readRun(runId: string): Promise<WorkflowRun | undefined>;
    /**
     * One authenticated run read without initiating or retrying recovery, for
     * the observational `status` action.
     */
    readRunForStatus?(runId: string): Promise<WorkflowRun | undefined>;
    /** Trusted session observations the evidence verifier may consume. */
    evidenceContext?(run: WorkflowRun, step: Step): Partial<EvidenceContext>;
    /** Write the owned progress note; absent means this host cannot record one. */
    note?(input: NoteInput): Promise<string>;
    /** The continuous execution facade; absent means the capability is unavailable. */
    readonly execution?: ExecutionService;
    /** Host-bound Change Lead orchestration and root integration queue facade. */
    readonly orchestration?: WorkflowsOrchestrationHost;
    /** Host-verified caller identity for execution actions. */
    readonly executionCaller?: ExecutionCaller;
}
/** Admission binding passed to a host run mutation from the queued request. */
export interface WorkflowsToolRunOptions {
    readonly signal?: AbortSignal;
    readonly requestId?: string;
    readonly requestOwnerOverride?: boolean;
}
/** Parse and validate the tool arguments; an unknown field is refused. */
export declare function parseWorkflowsToolArgs(value: unknown): WorkflowsToolRequest;
/** Execute one tool action. */
export declare function executeWorkflowsTool(value: unknown, host: WorkflowsToolHost, requestedAt?: number): Promise<string>;
