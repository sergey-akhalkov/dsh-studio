import type { HostAuth } from '../host-auth.js';
import { type ContinuousExecutionConfig, type ExecutionRegistryState, type ExecutionResponse, type ExecutionSummary } from './contracts.js';
import { type ExecutionProjection } from './projection.js';
import { type ExecutionBeginInput, type ExecutionBeginResult, type ExecutionCaller, type ExecutionService, type ExecutionStatusInput, type ExecutionStatusResult, type ExecutionStopInput, type ExecutionStopResult, type OwnerEventInput, type OwnerIntakeResult, type ScopeResolver } from './scope.js';
export interface ManagedCheckpointHostBinding {
    readonly coverage?: unknown;
    readonly deferral?: unknown;
    readonly remedyLineage?: unknown;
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
}
export interface ContinuousExecutionManagerOptions {
    readonly config: ContinuousExecutionConfig;
    readonly resolver: ScopeResolver;
    readonly auth?: () => Promise<HostAuth | undefined>;
    readonly now?: () => number;
    readonly onAdmit?: (summary: ExecutionSummary) => void | Promise<void>;
    readonly onStop?: (result: ExecutionStopResult) => void | Promise<void>;
}
/**
 * Multi-workspace Host adapter around the execution service. Persists the
 * authenticated registry per Git common directory, exposes the
 * goal-continuity managed-checkpoint hooks and supplies the read-only
 * projection source.
 */
export declare class ContinuousExecutionManager implements ExecutionService {
    readonly config: ContinuousExecutionConfig;
    readonly enabled: boolean;
    private readonly options;
    private readonly runtimes;
    private disposed;
    private readonly onExecution?;
    constructor(options: ContinuousExecutionManagerOptions);
    private runtimeFor;
    private coordinationFile;
    private loadState;
    private enqueueWrite;
    private instanceFor;
    private allRuntimes;
    recordOwnerEvent(event: OwnerEventInput): Promise<OwnerIntakeResult>;
    begin(caller: ExecutionCaller, input: ExecutionBeginInput): Promise<ExecutionResponse<ExecutionBeginResult>>;
    status(caller: ExecutionCaller, input: ExecutionStatusInput): Promise<ExecutionResponse<ExecutionStatusResult>>;
    stop(caller: ExecutionCaller, input: ExecutionStopInput): Promise<ExecutionResponse<ExecutionStopResult>>;
    recordMilestone(executionId: string, kind: Parameters<NonNullable<ExecutionService['recordMilestone']>>[1], observedAt?: number): Promise<ExecutionResponse<ExecutionSummary>>;
    dispose(): Promise<void>;
    get isDisposed(): boolean;
    snapshotState(workspace: string): Promise<ExecutionRegistryState>;
    projection(workspace: string, now?: number): Promise<ExecutionProjection>;
    notifyMilestone(kind: Parameters<NonNullable<ExecutionService['recordMilestone']>>[1]): Promise<void>;
    private summaryFor;
    private liveLanes;
    private queuedLanes;
    private obligations;
    private snapshotFor;
    prepareCheckpoint(request: ManagedCheckpointPrepareInput): Promise<ManagedCheckpointHostBinding | undefined>;
    completionRefusal(request: ManagedCompletionGuardInput): Promise<string | undefined>;
    resolveLaneStart(request: ManagedLaneStartInput): Promise<ManagedLaneStartResolution | undefined>;
}
export declare function createContinuousExecutionManager(options: ContinuousExecutionManagerOptions): ContinuousExecutionManager;
