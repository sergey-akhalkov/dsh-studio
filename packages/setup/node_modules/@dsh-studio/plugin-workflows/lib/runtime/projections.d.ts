import { type DefinitionsState, type GateRequest, type HostProjectionDelta, type PreparedDecision, type RunPhase, type RuntimeLease } from './contracts.js';
export declare const DEFAULT_MAX_PROJECTION_DECISIONS = 512;
export declare const DEFAULT_MAX_POISONED_EVENTS = 1024;
export declare const DEFAULT_MAX_PROJECTION_LEASES = 64;
export declare const DEFAULT_MAX_PROJECTION_DEFINITIONS = 256;
export declare const DEFAULT_MAX_PROJECTION_RUNS = 1024;
export declare const DEFAULT_MAX_PROJECTION_REVIEWS = 1024;
export declare const DEFAULT_MAX_PROJECTION_UNITS = 1024;
export declare const DEFAULT_MAX_PROJECTION_EVIDENCE = 1024;
export declare const DEFAULT_MAX_PROJECTION_DUE_ROWS = 512;
export declare const DEFAULT_MAX_PROJECTION_TURNS = 256;
export declare const DEFAULT_SNAPSHOT_LIMITS: Required<ProjectionSnapshotLimits>;
export type RunSummaryStatus = RunPhase | 'blocked' | 'interrupted';
export type TurnSummaryState = 'idle' | 'active' | 'stopping' | 'stopped' | 'completed' | 'failed';
/** Compact compiled-definition summary; full compiled plans never enter the host projection. */
export interface CompiledDefinitionSummary {
    readonly id: string;
    readonly revision: string;
    readonly trigger?: string;
    readonly triggers?: readonly string[];
    readonly name?: string;
    readonly version?: number;
    readonly stepIds?: readonly string[];
    readonly gate?: string;
}
/** Compact run summary with active/due flags and explicit lookup dimensions. */
export interface RunSummary {
    readonly runId: string;
    readonly sessionId?: string;
    readonly changeId?: string;
    readonly trigger: string;
    readonly definitionId?: string;
    readonly status: RunSummaryStatus;
    readonly phase?: RunPhase;
    readonly active: boolean;
    readonly due: boolean;
    readonly createdAt?: number;
    readonly updatedAt: number;
    readonly dueAt?: number;
    readonly evaluatedThrough?: number;
    readonly changeRevision?: string;
    readonly evidenceRevision?: string;
    readonly nextStep?: string;
    readonly reason?: string;
}
export interface ReviewSummary {
    readonly reviewId: string;
    readonly runId?: string;
    readonly sessionId?: string;
    readonly changeId?: string;
    readonly unitId?: string;
    readonly definitionId?: string;
    readonly verdict: string;
    readonly current: boolean;
    readonly updatedAt: number;
    readonly digest?: string;
    readonly revision?: string;
    readonly findings?: number;
}
export interface ReviewUnitSummary {
    readonly unitId: string;
    readonly unitKey?: string;
    readonly changeId?: string;
    readonly definitionId?: string;
    readonly label?: string;
    readonly title?: string;
    readonly covered?: readonly string[];
    readonly missing?: readonly string[];
    readonly due: boolean;
    readonly settled: boolean;
    readonly updatedAt: number;
    readonly reviewId?: string;
}
export interface EvidenceSummary {
    readonly evidenceId: string;
    readonly runId?: string;
    readonly reviewId?: string;
    readonly changeId?: string;
    readonly unitId?: string;
    readonly kind?: string;
    readonly verdict?: string;
    readonly revision?: string;
    readonly digest?: string;
    readonly current: boolean;
    readonly at: number;
    readonly path?: string;
}
export interface DueRowSummary {
    readonly id: string;
    readonly runId?: string;
    readonly sessionId?: string;
    readonly changeId?: string;
    readonly unitId?: string;
    readonly unitKey?: string;
    readonly definitionId?: string;
    readonly label?: string;
    readonly title?: string;
    readonly command?: string;
    readonly covered?: readonly string[];
    readonly dueAt?: number;
}
export interface TurnSummary {
    readonly sessionId: string;
    readonly turnId?: string;
    readonly stepId?: string;
    readonly state: TurnSummaryState;
    readonly generation: number;
    readonly evaluatedThrough: number;
    readonly updatedAt: number;
    readonly activeRunId?: string;
    readonly pendingDueCount?: number;
    readonly reason?: string;
}
/** Bounded, indexed host read model. History itself stays off the host. */
export interface PreparedReadModel {
    readonly definitions: ReadonlyMap<string, CompiledDefinitionSummary>;
    readonly definitionIdsByTrigger: ReadonlyMap<string, ReadonlySet<string>>;
    readonly runs: ReadonlyMap<string, RunSummary>;
    readonly runIdsBySession: ReadonlyMap<string, ReadonlySet<string>>;
    readonly runIdsByChange: ReadonlyMap<string, ReadonlySet<string>>;
    readonly runIdsByTrigger: ReadonlyMap<string, ReadonlySet<string>>;
    readonly runIdsByStatus: ReadonlyMap<string, ReadonlySet<string>>;
    readonly activeRunIds: ReadonlySet<string>;
    readonly dueRunIds: ReadonlySet<string>;
    readonly reviews: ReadonlyMap<string, ReviewSummary>;
    readonly reviewIdsByUnit: ReadonlyMap<string, ReadonlySet<string>>;
    readonly reviewIdsByChange: ReadonlyMap<string, ReadonlySet<string>>;
    readonly units: ReadonlyMap<string, ReviewUnitSummary>;
    readonly unitIdsByChange: ReadonlyMap<string, ReadonlySet<string>>;
    readonly evidence: ReadonlyMap<string, EvidenceSummary>;
    readonly evidenceIdsByUnit: ReadonlyMap<string, ReadonlySet<string>>;
    readonly evidenceIdsByChange: ReadonlyMap<string, ReadonlySet<string>>;
    readonly dueRows: ReadonlyMap<string, DueRowSummary>;
    readonly turns: ReadonlyMap<string, TurnSummary>;
}
/** Delta envelope extending the original HostProjectionDelta without changing its shape. */
export interface PreparedProjectionDelta extends HostProjectionDelta {
    readonly generation?: number;
    readonly evaluatedThrough?: number;
    readonly definitions?: readonly CompiledDefinitionSummary[];
    readonly removedDefinitionIds?: readonly string[];
    readonly runs?: readonly RunSummary[];
    readonly removedRunIds?: readonly string[];
    readonly reviews?: readonly ReviewSummary[];
    readonly removedReviewIds?: readonly string[];
    readonly units?: readonly ReviewUnitSummary[];
    readonly removedUnitIds?: readonly string[];
    readonly evidence?: readonly EvidenceSummary[];
    readonly removedEvidenceIds?: readonly string[];
    readonly dueRows?: readonly DueRowSummary[];
    readonly removedDueRowIds?: readonly string[];
    readonly turns?: readonly TurnSummary[];
    readonly removedTurnSessions?: readonly string[];
}
export interface WorkspaceProjection {
    readonly workspaceId: string;
    readonly runtimeEpoch: number;
    readonly generation: number;
    readonly definitionsRevision: string;
    readonly storeRevision: string;
    readonly definitionsState: DefinitionsState;
    readonly decisions: ReadonlyMap<string, PreparedDecision>;
    readonly poisonedEventIds: ReadonlySet<string>;
    readonly unresolvedEventIds: ReadonlySet<string>;
    readonly leases: ReadonlyMap<string, RuntimeLease>;
    readonly invalidatedScopes: ReadonlySet<string>;
    readonly unresolvedOverflow: boolean;
    readonly evaluatedThrough: number;
    readonly readModel: PreparedReadModel;
}
export interface ProjectionSnapshotLimits {
    readonly decisions?: number;
    readonly poisonedEventIds?: number;
    readonly leases?: number;
    readonly invalidatedScopes?: number;
    readonly workspaces?: number;
}
export interface WorkspaceProjectionSnapshot {
    readonly workspaceId: string;
    readonly runtimeEpoch: number;
    readonly generation: number;
    readonly definitionsRevision: string;
    readonly storeRevision: string;
    readonly definitionsState: DefinitionsState;
    readonly decisions: readonly PreparedDecision[];
    readonly poisonedEventIds: readonly string[];
    readonly unresolvedEventIds: readonly string[];
    readonly leases: readonly RuntimeLease[];
    readonly invalidatedScopes: readonly string[];
    readonly unresolvedOverflow: boolean;
    readonly truncated: boolean;
}
export interface ProjectionSnapshot {
    readonly workspaces: readonly WorkspaceProjectionSnapshot[];
    readonly truncated: boolean;
}
export type ProjectionChangeKind = 'delta' | 'decision' | 'invalidation' | 'definitions' | 'poison' | 'resolve-poison';
export interface ProjectionChange {
    readonly workspaceId: string;
    readonly kind: ProjectionChangeKind;
    readonly generation: number;
    readonly state: WorkspaceProjection;
}
export interface ProjectionStoreOptions {
    readonly maxDecisionsPerWorkspace?: number;
    readonly maxPoisonedEventIdsPerWorkspace?: number;
    readonly maxLeasesPerWorkspace?: number;
    readonly maxDefinitionsPerWorkspace?: number;
    readonly maxRunsPerWorkspace?: number;
    readonly maxReviewsPerWorkspace?: number;
    readonly maxUnitsPerWorkspace?: number;
    readonly maxEvidencePerWorkspace?: number;
    readonly maxDueRowsPerWorkspace?: number;
    readonly maxTurnsPerWorkspace?: number;
    readonly snapshotLimits?: ProjectionSnapshotLimits;
}
/** Projection map key: scope + operation + operation fingerprint. */
export declare function preparedDecisionKey(decision: Pick<PreparedDecision, 'scopeId' | 'operation' | 'operationFingerprint'>): string;
/** Bounded in-memory host read model; every mutation replaces immutable state. */
export declare class ProjectionStore {
    private readonly states;
    private readonly listeners;
    private readonly maxDecisions;
    private readonly maxPoisonedEventIds;
    private readonly maxLeases;
    private readonly maxDefinitions;
    private readonly maxRuns;
    private readonly maxReviews;
    private readonly maxUnits;
    private readonly maxEvidence;
    private readonly maxDueRows;
    private readonly maxTurns;
    private readonly defaultSnapshotLimits;
    constructor(options?: ProjectionStoreOptions);
    applyDelta(delta: PreparedProjectionDelta): boolean;
    publishDecision(workspaceId: string, decision: PreparedDecision): WorkspaceProjection;
    invalidateScope(workspaceId: string, scopeId: string): number;
    setDefinitionsState(workspaceId: string, state: DefinitionsState): WorkspaceProjection;
    poisonEvent(workspaceId: string, eventId: string): boolean;
    resolvePoisonEvent(workspaceId: string, eventId: string): boolean;
    isPoisoned(workspaceId: string, eventId: string): boolean;
    poisonCount(workspaceId: string): number;
    lookupDecision(workspaceId: string, request: GateRequest): PreparedDecision | undefined;
    definitionsRevision(workspaceId: string): string;
    definitionSummary(workspaceId: string, definitionId: string): CompiledDefinitionSummary | undefined;
    definitionsByTrigger(workspaceId: string, trigger: string): readonly CompiledDefinitionSummary[];
    runSummary(workspaceId: string, runId: string): RunSummary | undefined;
    runsBySession(workspaceId: string, sessionId: string): readonly RunSummary[];
    runsByChange(workspaceId: string, changeId: string): readonly RunSummary[];
    runsByTrigger(workspaceId: string, trigger: string): readonly RunSummary[];
    runsByStatus(workspaceId: string, status: RunSummaryStatus): readonly RunSummary[];
    activeRuns(workspaceId: string): readonly RunSummary[];
    dueRuns(workspaceId: string): readonly RunSummary[];
    dueRow(workspaceId: string, rowId: string): DueRowSummary | undefined;
    dueRows(workspaceId: string): readonly DueRowSummary[];
    reviewSummary(workspaceId: string, reviewId: string): ReviewSummary | undefined;
    reviewForUnit(workspaceId: string, unitId: string): readonly ReviewSummary[];
    reviewsByChange(workspaceId: string, changeId: string): readonly ReviewSummary[];
    reviewUnit(workspaceId: string, unitId: string): ReviewUnitSummary | undefined;
    unitsByChange(workspaceId: string, changeId: string): readonly ReviewUnitSummary[];
    evidenceSummary(workspaceId: string, evidenceId: string): EvidenceSummary | undefined;
    evidenceForUnit(workspaceId: string, unitId: string): readonly EvidenceSummary[];
    evidenceByChange(workspaceId: string, changeId: string): readonly EvidenceSummary[];
    turnSummary(workspaceId: string, sessionId: string): TurnSummary | undefined;
    snapshot(workspaceId: string, limits?: ProjectionSnapshotLimits): WorkspaceProjectionSnapshot;
    snapshot(limits?: ProjectionSnapshotLimits): ProjectionSnapshot;
    subscribe(listener: (change: ProjectionChange) => void): () => void;
    private commit;
}
