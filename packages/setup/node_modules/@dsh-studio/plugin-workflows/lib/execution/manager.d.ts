import type { Agent } from '@deepseek-ai/dsh-agent';
import type { SubagentRuntime } from '@deepseek-ai/dsh-subagent';
import { type ManagedLaneGateContext } from '../gates.js';
import type { HostAuth } from '../host-auth.js';
import type { ReviewerMap } from '../review.js';
import type { ReviewLiveEntry } from '../review-status.js';
import { type ChangeLeadAssignment, type ChangeLeadPhase, type ContinuousExecutionConfig, type DeliveryMilestone, type ExecutionRegistryState, type ExecutionResponse, type ExecutionSummary, type IntegrationBatchRecord, type SessionReviewConfig, type SessionReviewObservationInput } from './contracts.js';
import type { RuntimeAssignmentObservation } from './dispatch.js';
import { type IntegrationBatchGateRequest, type IntegrationBatchGateResult, type RootIntegrationAuthorizeInput, type RootIntegrationResult, type VerifyIntegrationBatchResult } from './integration.js';
import type { AssessmentMetricInput } from './metrics.js';
import { type AssessmentRouteObservation, type ExecutionObservations, type ExecutionProjection } from './projection.js';
import { type SessionReviewRedFlagInput } from './redflags.js';
import { type ExecutionBeginInput, type ExecutionBeginResult, type ExecutionCaller, type ExecutionService, type ExecutionStatusInput, type ExecutionStatusResult, type ExecutionStopInput, type ExecutionStopResult, type OwnerEventInput, type OwnerIntakeResult, type ScopeResolver } from './scope.js';
export interface LeadReturnObligation {
    readonly obligationId: string;
    readonly executionId: string;
    readonly rootSessionId: string;
    readonly workspace: string;
    readonly laneId?: string;
    readonly assignmentId?: string;
    readonly kind: 'worker_completion' | 'recovery' | 'verification_failure' | 'merge_conflict' | 'authorization_blocked';
    readonly change?: string;
    readonly state: 'pending' | 'delivering' | 'delivered' | 'blocked';
    readonly attempts: number;
    readonly maxAttempts: number;
    readonly generation: number;
    readonly createdAt: number;
    readonly updatedAt: number;
    readonly deliveredAt?: number;
    readonly messageId?: string;
    readonly reason?: string;
}
type SessionReviewSignals = Omit<SessionReviewRedFlagInput, 'now' | 'previousFlags' | 'agents' | 'obligations' | 'ownerDecisions'>;
export interface WorkerStartDeclaration {
    readonly sessionId: string;
    readonly callId: string;
    readonly sequence: number;
    readonly tag?: string;
    readonly at: number;
}
export interface RemedyDeclaration {
    readonly callId: string;
    readonly bottleneckId: string;
    readonly laneId: string;
    readonly fingerprint: string;
    readonly sequence?: number;
}
export interface ManagedCheckpointHostBinding {
    readonly coverage?: unknown;
    readonly deferral?: unknown;
    readonly remedyLineage?: unknown;
    readonly pending?: {
        readonly queuedLaneIds: readonly string[];
        readonly overflowLaneIds: readonly string[];
        readonly obligationIds: readonly string[];
    };
}
export interface ManagedCheckpointPrepareInput {
    readonly workspace: string;
    readonly sessionId: string;
    readonly turn: number;
    readonly checkpointId: string;
    readonly callId: string;
    readonly sequence?: number;
    readonly outcome: 'done' | 'continue';
    readonly arguments: Readonly<Record<string, unknown>>;
    readonly previousRecord?: Readonly<Record<string, unknown>>;
    readonly legacyAutomation: boolean;
    readonly now: number;
}
export interface ManagedCompletionGuardInput {
    readonly workspace: string;
    readonly sessionId: string;
    readonly turn: number;
    readonly checkpointId: string;
    readonly callId: string;
    readonly sequence?: number;
    readonly outcome: 'done';
    readonly arguments: Readonly<Record<string, unknown>>;
    readonly legacyAutomation: boolean;
    readonly goalEpoch?: string;
}
export interface ManagedLaneStartInput {
    readonly workspace: string;
    readonly sessionId: string;
    readonly turn?: number;
    readonly checkpointId: string;
    readonly laneId: string;
    readonly kind: 'plan' | 'checkpoint';
    readonly change?: string;
    readonly n?: number;
    readonly arguments: Readonly<Record<string, unknown>>;
    readonly cwd?: string;
}
export interface ManagedLaneStartResolution {
    readonly laneKey: string;
    readonly fingerprint: string;
    readonly mode: 'read' | 'write';
    readonly scope?: readonly string[];
    readonly root?: string;
    readonly cwd?: string;
    readonly owner?: string;
    readonly assignmentId?: string;
    readonly checkpointId?: string;
    readonly confirmed?: boolean;
    readonly exited?: boolean;
    readonly childId?: string;
    readonly planKey?: string;
}
/** Live Host seams used to observe runtime capacity and submit real assignments. */
export interface ContinuousExecutionHostAdapter {
    runtime(): SubagentRuntime | undefined;
    agent(sessionId: string): Agent | undefined;
    observations?: (workspace: string, state: ExecutionRegistryState) => Promise<ExecutionObservations | undefined> | ExecutionObservations | undefined;
    deliverSessionReview?: (input: {
        readonly sessionId: string;
        readonly rootSessionId: string;
        readonly text: string;
        readonly reviewId: string;
        readonly kind: 'agent_steer';
    }) => Promise<{
        readonly delivered: boolean;
        readonly messageId?: string;
        readonly reason?: string;
    }> | {
        readonly delivered: boolean;
        readonly messageId?: string;
        readonly reason?: string;
    };
}
export interface SessionReviewModelRequest {
    readonly reviewId: string;
    readonly rootSessionId: string;
    readonly route: 'flash_subagent' | 'lead_read_only';
    readonly provider?: string;
    readonly model?: string;
    readonly reasoningEffort?: string;
    readonly prompt: string;
    readonly maxOutputTokens: number;
    readonly maxInputCharacters: number;
    readonly timeoutMs: number;
    readonly readOnly: true;
    readonly reviewAuthority: false;
    readonly delegation: 'none';
}
export interface SessionReviewModelResult {
    readonly completed: boolean;
    readonly result?: unknown;
    readonly text?: string;
    readonly error?: string;
    readonly usage?: {
        readonly inputTokens?: number;
        readonly outputTokens?: number;
        readonly unknown?: boolean;
    };
}
export interface SessionReviewModelRunner {
    run(request: SessionReviewModelRequest, signal?: AbortSignal): Promise<SessionReviewModelResult>;
}
export interface MetricsObservationSource {
    recordAssessment?(input: AssessmentMetricInput): boolean;
    usageFor?(executionId: string): {
        readonly timer: {
            readonly runs: number;
            readonly inputTokens: number;
            readonly outputTokens: number;
            readonly unknown: boolean;
        };
        readonly events: {
            readonly runs: number;
            readonly inputTokens: number;
            readonly outputTokens: number;
            readonly unknown: boolean;
        };
        readonly unknown: boolean;
    } | undefined;
    snapshot(): {
        readonly assessments: {
            readonly buckets: {
                readonly timer: {
                    readonly assessments: number;
                    readonly inputTokens: number;
                    readonly outputTokens: number;
                    readonly unknownUsageAssessments: number;
                };
                readonly events: {
                    readonly assessments: number;
                    readonly inputTokens: number;
                    readonly outputTokens: number;
                    readonly unknownUsageAssessments: number;
                };
            };
        };
    };
}
export interface ContinuousExecutionManagerOptions {
    readonly config: ContinuousExecutionConfig;
    readonly sessionReview?: Partial<SessionReviewConfig>;
    readonly reviewers?: ReviewerMap;
    readonly sessionReviewRunner?: SessionReviewModelRunner;
    readonly sessionReviewLeadRunner?: SessionReviewModelRunner;
    readonly resolver: ScopeResolver;
    readonly auth?: () => Promise<HostAuth | undefined>;
    readonly now?: () => number;
    readonly onAdmit?: (summary: ExecutionSummary) => void | Promise<void>;
    readonly onStop?: (result: ExecutionStopResult) => void | Promise<void>;
    readonly runtime?: ContinuousExecutionHostAdapter;
    readonly observations?: (workspace: string, state: ExecutionRegistryState) => Promise<ExecutionObservations | undefined> | ExecutionObservations | undefined;
    readonly metrics?: MetricsObservationSource;
    readonly assessmentRoute?: AssessmentRouteObservation;
    readonly continuationAllowed?: (workspace: string, rootSessionId: string) => Promise<boolean> | boolean;
    readonly goalController?: (sessionId: string) => {
        suppress?: boolean;
        attemptId?: string;
        notify?: (sessionId: string, event: Record<string, unknown>) => Promise<void>;
    } | undefined;
}
export declare class ContinuousExecutionManager implements ExecutionService {
    readonly config: ContinuousExecutionConfig;
    readonly enabled: boolean;
    readonly sessionReviewConfig: SessionReviewConfig;
    readonly sessionReviewEnabled: boolean;
    private readonly options;
    private readonly sessionReviewConfigured;
    private readonly sessionReviewHydrated;
    private readonly sessionReviewRunning;
    private readonly reviewProcessSessions;
    private readonly stateFiles;
    private readonly repositoryKeys;
    private readonly observationQueues;
    private readonly deferredObservations;
    private readonly flushingObservations;
    private readonly writeQueues;
    private readonly knownWorkspaces;
    private readonly reconcileQueues;
    private readonly activationControllers;
    private readonly integrationVerifications;
    private disposed;
    private readonly onExecution?;
    private timer;
    constructor(options: ContinuousExecutionManagerOptions);
    private now;
    private sessionReviewIntervalMs;
    private stripReviewProcessSessions;
    private mutateSessionReview;
    private redFlagInputFor;
    private mergeSessionReviewSignals;
    private refreshSessionReviewFlags;
    private stateFile;
    private repositoryKey;
    private matchesRepository;
    private signer;
    /** Pure verified read: no lock directory, no mkdir, no cache creation. */
    private readVerified;
    private mutateLocked;
    private stateFailure;
    private runScope;
    private runtimeAvailability;
    private observedLeadSessionState;
    private executionManagedPortfolio;
    private freezeChangeLeadMode;
    private changeLeadCapability;
    /**
     * Advance the durable assessment schedule from the persisted planning
     * primitives. Coverage is never cleared without a validated semantic result.
     */
    private cycleAssessments;
    private runAssessmentCycle;
    private assessMilestones;
    /**
     * Observe an ordinary root prompt or subagent independently of authorization,
     * goal presence, OpenSpec scope, or execution_begin.
     */
    recordSessionReviewSignals(workspace: string, sessionId: string, signals: SessionReviewSignals): Promise<void>;
    observeSessionPrompt(input: SessionReviewObservationInput): Promise<{
        readonly ok: boolean;
        readonly sessionId?: string;
        readonly reason?: string;
    }>;
    /** Record active work, progress evidence, token usage, or a verified owner wait. */
    recordSessionActivity(input: {
        readonly workspaceId: string;
        readonly sessionId: string;
        readonly kind?: string;
        readonly observedAt?: number;
        readonly tokens?: {
            readonly input: number;
            readonly output: number;
            readonly unknown?: boolean;
        };
        readonly progress?: boolean;
        readonly waitingForOwner?: boolean;
    }): Promise<void>;
    /** Pause or resume a tree only for a verified authenticated owner decision wait. */
    recordSessionOwnerWait(workspaceId: string, rootSessionId: string, waiting: boolean): Promise<void>;
    /** A subagent exit pauses its own clock while the lead may still have work. */
    pauseExitedSubagentSession(workspaceId: string, sessionId: string): Promise<void>;
    /** Disarm review automation on stop, completion, or disabled rollout. */
    closeSessionReview(workspaceId: string, sessionId: string, status: 'stopped' | 'completed', reason?: 'completion' | 'stop' | 'disabled'): Promise<void>;
    private nextSessionReviewAt;
    isReviewProcessSession(sessionId: string): boolean;
    private runSessionReviewModel;
    private deliverSessionReviewActions;
    private confirmSessionReviewMechanicalActions;
    private reconcileSessionReviews;
    recordOwnerEvent(event: OwnerEventInput): Promise<OwnerIntakeResult>;
    private resumeStoppedChangeLeadForExecution;
    private activateChangeLeadSession;
    begin(caller: ExecutionCaller, input: ExecutionBeginInput): Promise<ExecutionResponse<ExecutionBeginResult>>;
    status(caller: ExecutionCaller, input: ExecutionStatusInput): Promise<ExecutionResponse<ExecutionStatusResult>>;
    stop(caller: ExecutionCaller, input: ExecutionStopInput): Promise<ExecutionResponse<ExecutionStopResult>>;
    private applyStopEffects;
    /** Stop every active managed execution owned by a root session. */
    stopSession(workspace: string, sessionId: string, reason?: string): Promise<void>;
    private ensureLeadObligations;
    private executionClosed;
    /** Deliver at most one confirmed lead return per persisted obligation. */
    deliverLeadReturns(workspace: string): Promise<void>;
    private updateLeadObligation;
    recordMilestone(executionId: string, kind: Parameters<NonNullable<ExecutionService['recordMilestone']>>[1], observedAt?: number, attemptKey?: string): Promise<ExecutionResponse<ExecutionSummary>>;
    /** Record one Host milestone for every active execution owned by a session. */
    recordSessionMilestone(workspace: string, sessionId: string, kind: Parameters<NonNullable<ExecutionService['recordMilestone']>>[1], observedAt?: number, attemptKey?: string): Promise<void>;
    /** Record one Host milestone for every active execution in a workspace. */
    recordWorkspaceMilestone(workspace: string, kind: Parameters<NonNullable<ExecutionService['recordMilestone']>>[1], observedAt?: number, attemptKey?: string, sessionId?: string): Promise<void>;
    /** Register a workspace for recovery only from a Host lifecycle event. */
    registerWorkspace(workspace: string): void;
    /** Drive one reconciliation pass for a workspace (event or timer path). */
    reconcileNow(workspace: string): Promise<void>;
    /** Persist reconciliation obligations for consumers pinned to a moved parent input. */
    reconcileChangeLeadInputs(workspace: string): Promise<void>;
    /** Record a recovery milestone for restored active executions of a session. */
    recordRecovery(workspace: string, sessionId: string): Promise<void>;
    dispose(): Promise<void>;
    get isDisposed(): boolean;
    snapshotState(workspace: string): Promise<ExecutionRegistryState>;
    projection(workspace: string, now?: number, sessionId?: string): Promise<ExecutionProjection>;
    private runtimeLimit;
    private runtimeEnvironment;
    private observationsFor;
    private prepareWorktrees;
    private notifyScheduler;
    private reconcileAll;
    private requestReconcile;
    private reconcileOnce;
    private recordSessionAdmissionMilestone;
    private enqueueSchedulerStateWrite;
    /** Feed one actual runtime observation (start/end/confirmation) into scheduling. */
    observeRuntime(workspace: string, observation: RuntimeAssignmentObservation): Promise<void>;
    private deferObservation;
    private flushDeferredObservations;
    private applyRuntimeObservation;
    /**
     * Record the Host observation sequence of a checkpoint or worker-start tool
     * call in the same sequence space the checkpoint gates compare. This is
     * bookkeeping only: it never confirms an assignment or starts work.
     */
    recordHostObservation(workspace: string, sessionId: string, callId: string, sequence: number, input?: {
        readonly kind?: 'checkpoint' | 'worker_start';
        readonly arguments?: Readonly<Record<string, unknown>>;
    }): Promise<void>;
    notifyMilestone(kind: Parameters<NonNullable<ExecutionService['recordMilestone']>>[1]): Promise<void>;
    private summaryFor;
    private authorizationFor;
    private liveLanes;
    private queuedLanes;
    private unitsForOutcome;
    private completionObligations;
    private changeCompletionBlocker;
    private snapshotFor;
    prepareCheckpoint(request: ManagedCheckpointPrepareInput): Promise<ManagedCheckpointHostBinding | undefined>;
    completionRefusal(request: ManagedCompletionGuardInput): Promise<string | undefined>;
    resolveLaneStart(request: ManagedLaneStartInput): Promise<ManagedLaneStartResolution | undefined>;
    /** Shared current snapshot and authority context for every managed close path. */
    checkpointContext(workspace: string, sessionId: string, now?: number): Promise<ManagedLaneGateContext | undefined>;
    /** Read one logical Change Lead assignment without mutating registry state. */
    getChangeLead(workspace: string, change: string): Promise<ChangeLeadAssignment | undefined>;
    /** Bounded read of all logical Change Lead assignments in this registry. */
    listChangeLeads(workspace: string): Promise<readonly ChangeLeadAssignment[]>;
    /**
     * Establish or reuse the single authenticated Change Lead assignment for a
     * change, preparing its canonical branch/worktree before persisting it.
     */
    assignChangeLead(workspace: string, input: AssignChangeLeadInput): Promise<AssignChangeLeadResult>;
    /**
     * Replace the physical lead session under a new generation after confirming
     * the previous writing owner is inactive. The logical assignment survives.
     */
    replaceChangeLead(workspace: string, input: ReplaceChangeLeadInput): Promise<ReplaceChangeLeadResult>;
    /** Release a confirmed inactive physical lead session; obligations stay logical. */
    releaseChangeLead(workspace: string, input: ReleaseChangeLeadInput): Promise<ReleaseChangeLeadResult>;
    /** Persist one authenticated Change Lead delivery milestone or evidence update. */
    updateChangeLeadDelivery(workspace: string, input: UpdateChangeLeadDeliveryInput): Promise<UpdateChangeLeadDeliveryResult>;
    /** Resolve the current active Change Lead assignment bound to one session. */
    /** Completion-dependency refusal for a dependent synchronization, archive or confirmation. */
    changeCompletionRefusal(workspace: string, change: string): Promise<string | undefined>;
    resolveChangeLeadBySession(workspace: string, sessionId: string): Promise<ChangeLeadAssignment | undefined>;
    /**
     * Admit a model-originated write only inside the session's current owner
     * authorization and confirmed assignment. Opaque shell/code channels stay
     * withheld until verified confinement exists.
     */
    authorizeSessionWrite(workspace: string, input: {
        readonly sessionId: string;
        readonly paths: readonly string[];
        readonly opaqueChannel?: string;
    }): Promise<{
        readonly ok: true;
    } | {
        readonly ok: false;
        readonly code: string;
        readonly reason: string;
    }>;
    /**
     * Admit one direct Change Lead write through the shared repository writing
     * reservation. The slot is held durably on the logical assignment until the
     * matching call releases it.
     */
    admitChangeLeadWrite(workspace: string, input: AdmitChangeLeadWriteInput): Promise<AdmitChangeLeadWriteResult>;
    /** Release the direct-write reservation held by one completed Change Lead call. */
    releaseChangeLeadWrite(workspace: string, input: ReleaseChangeLeadWriteInput): Promise<ReleaseChangeLeadWriteResult>;
    /** Freeze and persist compatible prepared change revisions into integration batches. */
    enqueueIntegrationBatches(workspace: string, input: EnqueueIntegrationBatchesInput): Promise<EnqueueIntegrationBatchesResult>;
    /** Bounded read of persisted integration batches. */
    listIntegrationBatches(workspace: string): Promise<readonly IntegrationBatchRecord[]>;
    /** Queue status read for Host tools and status surfaces. */
    integrationQueueStatus(workspace: string, input?: {
        readonly batchId?: string;
        readonly ownerSessionId?: string;
    }): Promise<IntegrationQueueStatusResult>;
    /** Run one gate request for a persisted frozen batch and persist its outcome. */
    verifyQueuedIntegrationBatch(workspace: string, input: VerifyQueuedIntegrationBatchInput): Promise<VerifyQueuedIntegrationBatchResult>;
    /**
     * Root integration of one queued archived Change Lead candidate. The
     * existing Workflows merge gate is called by the injected authorize callback
     * immediately before the serialized target update; success marks the logical
     * assignment delivered and merged.
     */
    integrateQueuedChange(workspace: string, input: IntegrateQueuedChangeInput): Promise<RootIntegrationResult>;
}
export interface UpdateChangeLeadDeliveryInput {
    readonly change: string;
    readonly generation: number;
    readonly leadSessionId?: string;
    readonly phase?: ChangeLeadPhase;
    readonly milestone?: DeliveryMilestone;
    readonly baseRevision?: string;
    readonly contractRevision?: string;
    readonly implementationRevision?: string;
    readonly archivedRevision?: string;
    readonly archivedPath?: string;
    readonly mergedRevision?: string;
    readonly verificationBatchId?: string;
    readonly verificationRevision?: string;
    readonly verificationInputDigest?: string;
    readonly obligations?: readonly string[];
    readonly completedOperations?: readonly string[];
    readonly outstanding?: readonly string[];
    readonly now?: number;
}
export type UpdateChangeLeadDeliveryResult = {
    readonly ok: true;
    readonly assignment: ChangeLeadAssignment;
} | {
    readonly ok: false;
    readonly code: string;
    readonly reason: string;
};
export interface EnqueueIntegrationBatchesInput {
    readonly targetBaseRef: string;
    readonly changes?: readonly string[];
    readonly ownerSessionId?: string;
    readonly now?: number;
}
export type EnqueueIntegrationBatchesResult = {
    readonly ok: true;
    readonly batches: readonly IntegrationBatchRecord[];
} | {
    readonly ok: false;
    readonly code: string;
    readonly reason: string;
    readonly failedChange?: string;
};
export interface AdmitChangeLeadWriteInput {
    readonly change: string;
    readonly leadSessionId: string;
    readonly callId: string;
    readonly paths?: readonly string[];
    readonly now?: number;
}
export type AdmitChangeLeadWriteResult = {
    readonly ok: true;
    readonly assignment: ChangeLeadAssignment;
} | {
    readonly ok: false;
    readonly code: string;
    readonly reason: string;
};
export interface ReleaseChangeLeadWriteInput {
    readonly change?: string;
    readonly leadSessionId?: string;
    readonly callId?: string;
    readonly now?: number;
}
export type ReleaseChangeLeadWriteResult = {
    readonly ok: true;
    readonly released: boolean;
} | {
    readonly ok: false;
    readonly code: string;
    readonly reason: string;
};
export type IntegrationQueueStatusResult = {
    readonly ok: true;
    readonly batches: readonly IntegrationBatchRecord[];
    readonly batch?: IntegrationBatchRecord;
} | {
    readonly ok: false;
    readonly code: string;
    readonly reason: string;
};
export interface VerifyQueuedIntegrationBatchInput {
    readonly batchId: string;
    readonly ownerSessionId?: string;
    readonly live?: readonly ReviewLiveEntry[];
    readonly runGate?: (request: IntegrationBatchGateRequest) => Promise<IntegrationBatchGateResult>;
    readonly now?: number;
}
export type VerifyQueuedIntegrationBatchResult = VerifyIntegrationBatchResult | {
    readonly ok: false;
    readonly code: 'STATE_UNAVAILABLE' | 'BATCH_NOT_FOUND' | 'OWNERSHIP_DENIED';
    readonly reason: string;
};
export interface IntegrateQueuedChangeInput {
    readonly change: string;
    readonly base: string;
    readonly batchId?: string;
    readonly targetWorkspace?: string;
    readonly ownerSessionId?: string;
    readonly verifiedBaseTransition?: boolean | {
        readonly from: string;
        readonly to: string;
    };
    readonly authorize: (input: RootIntegrationAuthorizeInput) => Promise<{
        readonly ok: boolean;
        readonly reason?: string;
    }>;
    readonly signal?: AbortSignal;
    readonly now?: number;
}
export interface AssignChangeLeadInput {
    readonly rootSessionId: string;
    readonly rootExecutionId?: string;
    readonly change: string;
    readonly baseRevision?: string;
    readonly branch?: string;
    readonly worktree?: string;
    readonly leadSessionId?: string;
    readonly writing?: boolean;
    readonly repositoryId?: string;
}
export type AssignChangeLeadResult = {
    readonly ok: true;
    readonly assignment: ChangeLeadAssignment;
    readonly created: boolean;
    readonly reused: boolean;
} | {
    readonly ok: false;
    readonly code: string;
    readonly reason: string;
    readonly existingAssignment?: ChangeLeadAssignment;
};
export interface ReplaceChangeLeadInput {
    readonly change: string;
    readonly expectedGeneration: number;
    readonly leadSessionId: string;
    readonly confirmedInactiveSessions?: readonly string[];
    readonly confirmedInactiveAssignmentIds?: readonly string[];
    readonly writing?: boolean;
    readonly now?: number;
}
export type ReplaceChangeLeadResult = {
    readonly ok: true;
    readonly assignment: ChangeLeadAssignment;
    readonly previousGeneration: number;
} | {
    readonly ok: false;
    readonly code: string;
    readonly reason: string;
    readonly existingAssignment?: ChangeLeadAssignment;
};
export interface ReleaseChangeLeadInput {
    readonly change: string;
    readonly generation: number;
    readonly confirmedInactiveSessions: readonly string[];
    readonly confirmedInactiveAssignmentIds?: readonly string[];
    readonly preservedObligations: readonly string[];
    readonly now?: number;
}
export type ReleaseChangeLeadResult = {
    readonly ok: true;
    readonly assignment: ChangeLeadAssignment;
} | {
    readonly ok: false;
    readonly code: string;
    readonly reason: string;
};
export declare function createContinuousExecutionManager(options: ContinuousExecutionManagerOptions): ContinuousExecutionManager;
export {};
