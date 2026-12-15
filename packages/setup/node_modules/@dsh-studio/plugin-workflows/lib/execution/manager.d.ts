import type { Agent } from '@deepseek-ai/dsh-agent';
import type { SubagentRuntime } from '@deepseek-ai/dsh-subagent';
import type { HostAuth } from '../host-auth.js';
import { type ManagedCheckpointGateContext } from '../parity.js';
import { type ContinuousExecutionConfig, type ExecutionRegistryState, type ExecutionResponse, type ExecutionSummary } from './contracts.js';
import type { RuntimeAssignmentObservation } from './dispatch.js';
import type { AssessmentMetricInput } from './metrics.js';
import { type AssessmentRouteObservation, type ExecutionObservations, type ExecutionProjection } from './projection.js';
import { type ExecutionBeginInput, type ExecutionBeginResult, type ExecutionCaller, type ExecutionService, type ExecutionStatusInput, type ExecutionStatusResult, type ExecutionStopInput, type ExecutionStopResult, type OwnerEventInput, type OwnerIntakeResult, type ScopeResolver } from './scope.js';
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
}
export interface MetricsObservationSource {
    recordAssessment?(input: AssessmentMetricInput): boolean;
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
    readonly resolver: ScopeResolver;
    readonly auth?: () => Promise<HostAuth | undefined>;
    readonly now?: () => number;
    readonly onAdmit?: (summary: ExecutionSummary) => void | Promise<void>;
    readonly onStop?: (result: ExecutionStopResult) => void | Promise<void>;
    readonly runtime?: ContinuousExecutionHostAdapter;
    readonly observations?: (workspace: string, state: ExecutionRegistryState) => Promise<ExecutionObservations | undefined> | ExecutionObservations | undefined;
    readonly metrics?: MetricsObservationSource;
    readonly assessmentRoute?: AssessmentRouteObservation;
}
export declare class ContinuousExecutionManager implements ExecutionService {
    readonly config: ContinuousExecutionConfig;
    readonly enabled: boolean;
    private readonly options;
    private readonly stateFiles;
    private readonly writeQueues;
    private readonly knownWorkspaces;
    private readonly reconcileQueues;
    private disposed;
    private readonly onExecution?;
    private timer;
    constructor(options: ContinuousExecutionManagerOptions);
    private now;
    private stateFile;
    private signer;
    /** Pure verified read: no lock directory, no mkdir, no cache creation. */
    private readVerified;
    private mutateLocked;
    private stateFailure;
    private runScope;
    private assessMilestones;
    recordOwnerEvent(event: OwnerEventInput): Promise<OwnerIntakeResult>;
    begin(caller: ExecutionCaller, input: ExecutionBeginInput): Promise<ExecutionResponse<ExecutionBeginResult>>;
    status(caller: ExecutionCaller, input: ExecutionStatusInput): Promise<ExecutionResponse<ExecutionStatusResult>>;
    stop(caller: ExecutionCaller, input: ExecutionStopInput): Promise<ExecutionResponse<ExecutionStopResult>>;
    recordMilestone(executionId: string, kind: Parameters<NonNullable<ExecutionService['recordMilestone']>>[1], observedAt?: number): Promise<ExecutionResponse<ExecutionSummary>>;
    /** Record one Host milestone for every active execution owned by a session. */
    recordSessionMilestone(workspace: string, sessionId: string, kind: Parameters<NonNullable<ExecutionService['recordMilestone']>>[1], observedAt?: number): Promise<void>;
    dispose(): Promise<void>;
    get isDisposed(): boolean;
    snapshotState(workspace: string): Promise<ExecutionRegistryState>;
    projection(workspace: string, now?: number): Promise<ExecutionProjection>;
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
    private snapshotFor;
    prepareCheckpoint(request: ManagedCheckpointPrepareInput): Promise<ManagedCheckpointHostBinding | undefined>;
    completionRefusal(request: ManagedCompletionGuardInput): Promise<string | undefined>;
    resolveLaneStart(request: ManagedLaneStartInput): Promise<ManagedLaneStartResolution | undefined>;
    /** Shared current snapshot and authority context for every managed close path. */
    checkpointContext(workspace: string, sessionId: string, now?: number): Promise<ManagedCheckpointGateContext | undefined>;
}
export declare function createContinuousExecutionManager(options: ContinuousExecutionManagerOptions): ContinuousExecutionManager;
