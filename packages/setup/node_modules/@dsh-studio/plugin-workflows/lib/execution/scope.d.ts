import { type AssessmentTrigger, type AssessmentTriggerKind, type AssignmentAttempt, type AuthorizationRecord, type AuthorizationSourceKind, type AuthorizedOutcome, type BottleneckRecord, type ChangeDependency, type ChangeLeadRuntimeCapability, type CompletionBoundary, type ContinuousExecutionConfig, type ContinuousExecutionConfigIssue, type ContinuousExecutionQualification, type ExecutableUnit, type ExecutionError, type ExecutionFailureCode, type ExecutionLane, type ExecutionRegistryState, type ExecutionResponse, type ExecutionState, type ExecutionSummary, type ScopeInput } from './contracts.js';
import type { ChangePortfolioView } from './projection.js';
/** Persisted intake facts kept alongside the execution registry state. */
export interface ProcessedOwnerEvent {
    readonly scopeRevision: number;
    readonly authorizationId: string;
}
export interface PendingIntakeObligation {
    readonly message: string;
    readonly rootSessionId: string;
    readonly workspaceId: string;
    readonly repositoryId: string;
    readonly observedAt: number;
    readonly eventId?: string;
    readonly goalEpoch?: string;
    readonly details?: Readonly<Record<string, unknown>>;
}
export type ScopeRegistryState = ExecutionRegistryState & {
    readonly processedOwnerEvents?: Readonly<Record<string, ProcessedOwnerEvent>>;
    readonly pendingIntakes?: Readonly<Record<string, PendingIntakeObligation>>;
    readonly eventSequence?: number;
};
export type ChildDelegationPolicy = 'allowed' | 'forbidden';
export type ScopeAuthorizationRecord = AuthorizationRecord & {
    readonly childDelegation?: ChildDelegationPolicy;
    /** Standalone task unit ids mixed into an authorization that also has change units. */
    readonly taskUnits?: readonly string[];
};
/**
 * Resolve continuousExecution settings. The base contract treats an explicit
 * null field as omitted through `??`; Host validation must refuse it instead.
 */
export declare function resolveContinuousExecutionSettings(value: unknown, qualification?: ContinuousExecutionQualification): {
    readonly ok: true;
    readonly config: ContinuousExecutionConfig;
} | {
    readonly ok: false;
    readonly issue: ContinuousExecutionConfigIssue;
};
export interface ChangePlanFact {
    readonly tasks: readonly {
        readonly id: string;
        readonly text: string;
    }[];
    readonly paths: readonly string[];
    readonly dependencies?: readonly ChangeDependency[];
    /** Set when the declared prerequisite file exists but cannot be trusted. */
    readonly dependenciesBlocked?: string;
}
/** Host-owned read of accepted plan facts; tests pass an in-memory copy. */
export interface ScopeResolver {
    activeChanges(workspace: string): Promise<readonly string[]> | readonly string[];
    readChange(workspace: string, change: string): Promise<ChangePlanFact | undefined> | ChangePlanFact | undefined;
}
export type OwnerProvenance = AuthorizationSourceKind | 'user_role' | 'delegated_message' | 'settlement_notice' | 'injected_context' | 'model_output';
export interface OwnerEventInput {
    readonly eventId: string;
    readonly sourceKind: OwnerProvenance;
    readonly rootSessionId: string;
    readonly originTurn: number;
    readonly workspaceId: string;
    readonly repositoryId: string;
    readonly goalEpoch?: string;
    readonly text?: string;
    readonly scope?: ScopeInput;
    readonly completion?: CompletionBoundary;
    readonly parallel?: boolean;
    readonly childDelegation?: ChildDelegationPolicy;
    readonly boundaryRevision?: boolean;
}
export type OwnerIntakeResult = {
    readonly status: 'authorized';
    readonly authorization: AuthorizationRecord;
    readonly executionId: string;
    readonly scopeRevision: number;
    readonly created: boolean;
} | {
    readonly status: 'ignored';
    readonly reason: string;
    readonly retryable?: boolean;
} | {
    readonly status: 'unresolved';
    readonly code: 'OWNER_DECISION_REQUIRED' | 'SCOPE_REVISION_STALE' | 'SCOPE_NOT_AUTHORIZED';
    readonly message: string;
    readonly details: Readonly<Record<string, unknown>>;
};
export interface ExecutionCaller {
    readonly sessionId: string;
    readonly workspace: string;
    readonly repositoryId?: string;
    readonly originTurn?: number;
    readonly goalEpoch?: string;
    /** Host-pinned authorization identity and revision, when supplied. */
    readonly authorizationId?: string;
    readonly authorizationRevision?: number;
}
export interface ExecutionBeginInput {
    readonly scope: ScopeInput;
    readonly completion: CompletionBoundary;
    readonly parallel?: boolean;
}
export interface ExecutionStatusInput {
    readonly executionId: string;
    /** Bounded portfolio pagination offset. */
    readonly offset?: number;
}
export interface ExecutionStopInput {
    readonly executionId: string;
}
export interface ExecutionBeginResult {
    readonly executionId: string;
    readonly authorizationId: string;
    readonly scopeRevision: number;
    readonly state: ExecutionState;
    readonly scope: ScopeInput;
    readonly completion: CompletionBoundary;
    readonly parallel: boolean;
    readonly writingLimit: number;
    readonly maxWriteLanes: number;
    readonly assessmentIntervalSeconds: number;
    readonly outcomes: readonly AuthorizedOutcome[];
    readonly units: readonly ExecutableUnit[];
    readonly lanes: readonly ExecutionLane[];
    readonly changeLeadCapability?: ChangeLeadRuntimeCapability;
}
export interface ExecutionCoverage {
    readonly total: number;
    readonly completed: number;
    readonly active: number;
    readonly planned: number;
    readonly remaining: number;
}
export interface ExecutionCapacity {
    readonly writingLimit: number;
    readonly maxWriteLanes: number;
    readonly activeWriters: number;
    readonly reservedWriters: number;
    readonly availableWriters: number;
}
export interface ExecutionStatusResult {
    readonly executionId: string;
    readonly authorizationId: string;
    readonly rootSessionId: string;
    readonly workspaceId: string;
    readonly repositoryId: string;
    readonly scopeRevision: number;
    readonly state: ExecutionState;
    readonly completion: CompletionBoundary;
    readonly parallel: boolean;
    readonly writingLimit: number;
    readonly maxWriteLanes: number;
    readonly assessmentIntervalSeconds: number;
    readonly outcomes: readonly AuthorizedOutcome[];
    readonly units: readonly ExecutableUnit[];
    readonly lanes: readonly ExecutionLane[];
    readonly assessmentsDue: readonly AssessmentTrigger[];
    readonly lastAssessmentAt?: number;
    readonly nextAssessmentAt?: number | null;
    readonly bottleneckIds: readonly string[];
    readonly generation: number;
    readonly cancellationGeneration: number;
    readonly coverage: ExecutionCoverage;
    readonly capacity: ExecutionCapacity;
    readonly unitCounts: {
        readonly total: number;
        readonly completed: number;
        readonly active: number;
        readonly remaining: number;
    };
    readonly assignments: readonly AssignmentAttempt[];
    readonly blockers: readonly BottleneckRecord[];
    readonly remedies: readonly string[];
    readonly idleReasons: readonly string[];
    readonly decisionNeeds: readonly string[];
    readonly changePortfolio?: ChangePortfolioView;
    readonly changeLeadCapability?: ChangeLeadRuntimeCapability;
}
export interface ExecutionStopResult {
    readonly executionId: string;
    readonly state: ExecutionState;
    readonly admissionEnabled: false;
    readonly cancellationRequested: boolean;
    readonly preservedWorktrees: readonly string[];
    readonly releasedLeadSessionIds?: readonly string[];
}
/** Persistence and manager seams for the execution facade. */
export interface ExecutionHooks {
    readonly now?: () => number;
    /** Persist the registry after every committed mutation. */
    readonly persist?: (state: ExecutionRegistryState) => void | Promise<void>;
    /** Dispatch/manager hook, called only after an authorized begin reconciles. */
    readonly admit?: (summary: ExecutionSummary, authorization: AuthorizationRecord) => void | Promise<void>;
    /** Direct stop path, called once on the first accepted stop. */
    readonly onStop?: (result: ExecutionStopResult) => void | Promise<void>;
}
export interface ExecutionService {
    readonly config: ContinuousExecutionConfig;
    readonly enabled: boolean;
    recordOwnerEvent(event: OwnerEventInput): Promise<OwnerIntakeResult>;
    begin(caller: ExecutionCaller, input: ExecutionBeginInput): Promise<ExecutionResponse<ExecutionBeginResult>>;
    status(caller: ExecutionCaller, input: ExecutionStatusInput): Promise<ExecutionResponse<ExecutionStatusResult>>;
    stop(caller: ExecutionCaller, input: ExecutionStopInput): Promise<ExecutionResponse<ExecutionStopResult>>;
    recordMilestone?(executionId: string, kind: AssessmentTriggerKind, observedAt?: number, attemptKey?: string): Promise<ExecutionResponse<ExecutionSummary>>;
    dispose?(): void | Promise<void>;
}
export interface ExecutionServiceOptions {
    readonly config: ContinuousExecutionConfig;
    readonly resolver: ScopeResolver;
    readonly now?: () => number;
    readonly hooks?: ExecutionHooks;
    /** Restore a persisted registry, for restart/disabled-read checks. */
    readonly state?: ExecutionRegistryState;
}
export declare function executionError(code: ExecutionFailureCode, message: string, options?: {
    readonly executionId?: string | null;
    readonly laneId?: string | null;
    readonly retryable?: boolean;
    readonly requiresOwner?: boolean;
    readonly details?: Readonly<Record<string, unknown>>;
}): ExecutionError;
export declare function executionFailure<T = never>(code: ExecutionFailureCode, message: string, options?: Parameters<typeof executionError>[2]): ExecutionResponse<T>;
export declare class InMemoryExecutionService implements ExecutionService {
    readonly config: ContinuousExecutionConfig;
    readonly enabled: boolean;
    private readonly resolver;
    private readonly hooks;
    private registry;
    private readonly latestByRoot;
    private readonly admittedBegins;
    private disposed;
    constructor(options: ExecutionServiceOptions);
    private now;
    private commit;
    private authForRoot;
    private revalidatePlan;
    private makeAuthorization;
    private recordUnresolvedIntake;
    private withoutPending;
    recordOwnerEvent(event: OwnerEventInput): Promise<OwnerIntakeResult>;
    begin(caller: ExecutionCaller, input: ExecutionBeginInput): Promise<ExecutionResponse<ExecutionBeginResult>>;
    status(caller: ExecutionCaller, input: ExecutionStatusInput): Promise<ExecutionResponse<ExecutionStatusResult>>;
    stop(caller: ExecutionCaller, input: ExecutionStopInput): Promise<ExecutionResponse<ExecutionStopResult>>;
    recordMilestone(executionId: string, kind: AssessmentTriggerKind, observedAt?: number, attemptKey?: string): Promise<ExecutionResponse<ExecutionSummary>>;
    dispose(): void;
    /** Current authenticated execution state, for Host projection and adapters. */
    snapshotState(): ScopeRegistryState;
    /** Restore a verified persisted state before any operation is admitted. */
    restoreState(state: ExecutionRegistryState): void;
}
export declare function createInMemoryExecutionService(options: ExecutionServiceOptions): InMemoryExecutionService;
