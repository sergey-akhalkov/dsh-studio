import { type ClusterSetupStatus } from '@dsh-studio/mesh-core';
import { type Frequency } from './config.js';
import type { DisposalKind, LoaderEntryLike } from './lifecycle.js';
import { type LeadershipSnapshot, type PlacementObservation, type PlacementSnapshot } from './placement.js';
import { type GitRunner } from './repositories.js';
import { type Binding, type CreationIntent, type EscalationStatus, type HostInterval, type JournalState, type Occurrence } from './state.js';
export type { Frequency } from './config.js';
export type { DisposalKind, LoaderEntryLike } from './lifecycle.js';
export type { LeadershipSnapshot, PlacementObservation, PlacementSnapshot, SuppressionCause, } from './placement.js';
export type { GitResult, GitRunner, RepositoryInfo, WorkspaceLike, WorkspaceRegistryLike, } from './repositories.js';
export type { CreationIntent, HostInterval } from './state.js';
export interface ScheduleTargetRequest {
    readonly kind: 'session' | 'new_once' | 'new';
    readonly sessionId?: string;
    readonly create?: {
        readonly workspaceId?: string;
        readonly cwd?: string;
        readonly agentPreset?: string;
    };
}
export interface ScheduleCreateRequest {
    readonly title: string;
    readonly prompt: string;
    readonly timing: unknown;
    readonly target?: ScheduleTargetRequest;
}
export interface ScheduleUpdatePatch {
    readonly title?: string;
    readonly prompt?: string;
    readonly timing?: unknown;
    readonly target?: ScheduleTargetRequest;
    readonly active?: boolean;
}
export type ScheduleEditRequest = {
    readonly id: string;
    readonly action: 'update';
    readonly patch: ScheduleUpdatePatch;
    readonly expectedUpdatedAt?: string | null;
} | {
    readonly id: string;
    readonly action: 'delete';
    readonly expectedUpdatedAt?: string | null;
};
export interface ScheduleTask {
    readonly id: string;
    readonly title: string;
    readonly prompt: string;
    readonly status: 'active' | 'paused' | 'ended';
    readonly updatedAt?: string;
    readonly createdAt?: string;
    readonly timing?: unknown;
    readonly target?: ScheduleTargetRequest;
}
export interface ScheduleHistoryReceipt {
    readonly scheduledAt: string;
    readonly deliveredAt?: string;
    readonly messageId?: string;
    readonly targetSessionId?: string;
}
export interface ScheduleApi {
    create(request: ScheduleCreateRequest): Promise<ScheduleTask>;
    edit(request: ScheduleEditRequest): Promise<unknown>;
    catalog(): Promise<readonly ScheduleTask[]>;
    view?(request: {
        readonly id: string;
    }): Promise<unknown>;
    history?(request: {
        readonly id: string;
        readonly limit: number;
    }): Promise<unknown>;
}
export interface AutomationPlacementServiceLike {
    readonly stateDir?: string;
    createLeaderTask(request: ScheduleCreateRequest): Promise<ScheduleTask>;
    setLeaderOnly(taskId: string): Promise<void>;
    clear(taskId: string): Promise<void>;
    isLeaderOnly(taskId: string): boolean;
    list(): readonly string[];
    leadershipSnapshot(): LeadershipSnapshot;
    suppressionObservations?(): readonly PlacementObservation[];
    acknowledgeSuppressions?(ids: readonly string[]): Promise<void>;
}
export interface HostContextLike {
    get(name: string): unknown;
    on?(event: string, listener: (...args: any[]) => unknown): (() => unknown) | undefined;
    effect?(callback: () => (() => unknown) | void): unknown;
    inject?(names: readonly string[], callback: (scope: HostContextLike) => void): unknown;
    setInterval?(callback: () => void, delayMs: number): (() => void) | unknown;
    readonly fiber?: {
        readonly entry?: LoaderEntryLike;
    };
    readonly logger?: () => {
        warn?: (message: string) => void;
        info?: (message: string) => void;
    };
}
export type RuntimeEvidence = 'running' | 'offline' | 'unknown';
export type RuntimeEvidenceFn = (occurrenceStart: number, occurrenceEnd: number, intervals: readonly HostInterval[]) => RuntimeEvidence | Promise<RuntimeEvidence>;
export interface HostOptions {
    readonly now?: () => number;
    readonly timeZone?: string | (() => string);
    readonly git?: GitRunner;
    readonly stateDir?: string;
    readonly runtimeEvidence?: RuntimeEvidenceFn;
    readonly readSetupStatus?: (stateDir: string) => ClusterSetupStatus;
    readonly writeBindings?: (stateDir: string, bindings: readonly Binding[]) => void;
    readonly writeJournal?: (stateDir: string, journal: JournalState) => void;
    readonly writeIntents?: (stateDir: string, intents: readonly CreationIntent[]) => void;
    readonly sessionLive?: (sessionId: string) => boolean | Promise<boolean>;
    readonly reconcileIntervalMs?: number;
    readonly hostInstanceId?: string;
    readonly hostProcessId?: string;
    readonly log?: (message: string) => void;
    readonly env?: NodeJS.ProcessEnv;
    readonly home?: string;
}
export interface StatusRepository {
    readonly id: string;
    readonly workspaceId: string;
    readonly title: string;
    readonly path: string;
    readonly isGit: boolean;
    readonly selected: boolean;
}
export interface StatusEscalation {
    readonly key: string;
    readonly occurrenceAt: string;
    readonly repository: string;
    readonly cause: string;
    readonly status: EscalationStatus;
    readonly url: string | null;
}
export interface DependenciesStatusPayload {
    readonly placement: PlacementSnapshot;
    readonly frequency: Frequency;
    readonly nextRunAt: string | null;
    readonly repositories: readonly StatusRepository[];
    readonly escalations: readonly StatusEscalation[];
}
export interface FinishInput {
    readonly outcome?: unknown;
    readonly summary?: unknown;
    readonly links?: unknown;
    readonly blocker?: unknown;
}
export interface IncidentInput {
    readonly action?: unknown;
    readonly incidentKey?: unknown;
    readonly occurrenceKey?: unknown;
    readonly outcome?: unknown;
    readonly url?: unknown;
    readonly note?: unknown;
}
/**
 * Evaluate honest Host availability for one occurrence window from recorded
 * process intervals. Only a confirmed interval covering the whole window
 * proves the Host was running; only a clean stop before the window plus a
 * later launch after the window proves the Host was offline. Anything else is
 * unknown.
 */
export declare function evaluateHostAvailability(intervals: readonly HostInterval[], occurrenceStart: number, occurrenceEnd: number, nowMs: number, currentInstanceId?: string): RuntimeEvidence;
/** Deterministic goal objective owned by Dependencies for one admitted occurrence. */
export declare function occurrenceGoalObjective(occurrence: Pick<Occurrence, 'occurrenceKey' | 'repository' | 'scheduledAt'>): string;
/** Runtime state for one Host plugin instance. */
export declare class DependenciesRuntime {
    private readonly ctx;
    private readonly rawConfig;
    private readonly options;
    readonly instanceId: string;
    readonly processId: string;
    constructor(ctx: HostContextLike, rawConfig: unknown, options?: HostOptions);
    private persistBindings;
    private persistJournal;
    private persistIntents;
    private persistJournalChange;
    private get log();
    private now;
    private timeZone;
    private gitRunner;
    private config;
    private stateDirFor;
    private withLock;
    private serviceOf;
    private goalServicesAvailable;
    private liveAgent;
    private currentGoalFor;
    private persistedGoalFor;
    private occurrenceGoalState;
    private createOccurrenceGoal;
    private interruptedOccurrence;
    private shouldInterruptOccurrence;
    private scheduleService;
    private placementService;
    private workspaceRegistry;
    private sessionLiveDefault;
    private setupStatus;
    private remoteAgentsStateDirFromLoader;
    /** Follow the active placement service or the Remote agents row configuration. */
    private remoteAgentsStateDir;
    private normalizeUnavailableRepositories;
    /** Record the current Host process start and reconcile owned tasks. */
    start(): Promise<void>;
    /** Record a clean Host stop for this process interval. */
    stopHostCleanly(): Promise<void>;
    reconcile(): Promise<void>;
    private reconcileLocked;
    private reconcileJournalLocked;
    status(): Promise<DependenciesStatusPayload>;
    private refusal;
    admit(sessionId: string): Promise<Record<string, unknown>>;
    finish(sessionId: string, input: FinishInput): Promise<Record<string, unknown>>;
    sessionEnded(sessionId: string, reason?: unknown): Promise<void>;
    goalChanged(sessionId: string, operation?: string): Promise<void>;
    incidents(raw: IncidentInput): Promise<Record<string, unknown>>;
    teardown(kind: Extract<DisposalKind, 'row-disabled' | 'bundle-removed'>): Promise<void>;
}
export declare function createDependenciesHost(ctx: HostContextLike, rawConfig?: unknown, options?: HostOptions): DependenciesRuntime;
