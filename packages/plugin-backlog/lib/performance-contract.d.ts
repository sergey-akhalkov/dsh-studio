/**
 * The frozen shared contracts of performance tuning. The evidence collector,
 * the ranking register, the window record, the publication decision, and the
 * synthetic fixtures all speak these shapes; the observability plugin and the
 * backlog plugin stay runtime-independent and only share this vocabulary.
 */
/** The registry id and required draft label of the performance job. */
export declare const PERFORMANCE_JOB = "performance-tuning";
export declare const PERFORMANCE_LABEL = "performance-optimization";
export declare const DAY_MS: number;
/** The four observation selectors, anchored to the scheduled occurrence. */
export declare const WINDOW_LABELS: readonly ["current", "previous", "recent", "historical"];
export type WindowLabel = (typeof WINDOW_LABELS)[number];
/** One selectable half-open window around the occurrence instant. */
export interface WindowBounds {
    readonly from: number;
    readonly to: number;
}
/** A daily UTC recurrence; the performance job's rrule is the only supported form. */
export interface Recurrence {
    readonly first: number;
    readonly intervalMs: number;
}
/** The states of one durable window record. */
export type WindowState = 'claimed' | 'pending' | 'published' | 'quiet' | 'rejected';
/** A discarded cursor mark or rejected draft advances the recurrence cursor without publishing. */
export type WindowRecordState = WindowState | 'discarded';
export type WindowOutcome = 'published' | 'quiet' | 'rejected';
/** The owner pair that claimed one window attempt. */
export interface WindowOwner {
    readonly runId: string;
    readonly attempt: string;
    /** Calling research session, excluded from later evidence windows. */
    readonly sessionId?: string;
}
/** One window record read from the automation checkout's private journal. */
export interface PerformanceWindowRecord {
    readonly instant: number;
    readonly state: WindowRecordState;
    readonly outcome?: WindowOutcome | 'pending';
    readonly report?: string;
    readonly owner?: WindowOwner;
    readonly leaseExpiresAt?: number;
    readonly selection?: FrozenPublicationIntent;
    readonly frozenAt?: string;
    readonly updatedAt?: string;
    /** Private sanitizer or draft rejection; the associated selection stays frozen. */
    readonly rejection?: string;
    /** Research sessions of every claim attempt, retained across lease handoff and completion. */
    readonly researchSessions?: readonly string[];
    /** Recurrence grid that owned this window when it was claimed or marked. */
    readonly schedule?: Recurrence;
}
/** How the run relates to its scheduled recurrence. */
export type DerivationStatus = 'first' | 'resume' | 'next' | 'replay' | 'ambiguous' | 'not-due';
export interface WindowDerivation {
    readonly status: DerivationStatus;
    readonly instant: number;
    readonly record?: PerformanceWindowRecord;
    readonly remedy?: string;
}
/** The seven read-only sources the investigation combines. */
export declare const SOURCE_NAMES: readonly ["sessions", "workflows", "reviews", "builds", "tests", "ci", "interactions"];
export type SourceName = (typeof SOURCE_NAMES)[number];
/** One project-scoped read; exclusions can only narrow the population. */
export interface EvidenceQuery {
    readonly root: string;
    readonly from: number;
    readonly to: number;
    readonly exclude: readonly string[];
}
/** One measured owner wait; `ownerDecision` waits never become owner savings. */
export interface OwnerWait {
    readonly from: number;
    readonly to: number;
    /**
     * The engineering task whose result this wait depends on. A wait without a
     * matching task in the candidate's task graph has unknown owner impact.
     */
    readonly taskId?: string;
    readonly recoverableMs: number;
    readonly lowerMs?: number;
    readonly upperMs?: number;
    readonly basis: ImpactBasis;
    readonly ownerDecision?: boolean;
    readonly refs?: readonly string[];
}
/** One step of an engineering task; a candidate step carries its attainable baseline. */
export interface TaskOperation {
    readonly id: string;
    readonly durationMs: number;
    readonly dependsOn: readonly string[];
    readonly candidateId?: string;
    readonly baselineMs?: number;
}
/** One independently identifiable engineering result. */
export interface EngineeringTask {
    readonly id: string;
    readonly operations: readonly TaskOperation[];
}
/** One source-normalized measurement group for one candidate identity. */
export interface PerformanceObservation {
    readonly id: string;
    readonly component: string;
    readonly lossClass: string;
    readonly mechanism: string;
    readonly source: SourceName;
    /** Native unit of percentiles/durations; only `ms` participates in latency ranking. */
    readonly unit?: 'ms' | 'tokens' | 'calls' | string;
    readonly durations: readonly number[];
    /** Full-distribution percentiles when the source provides aggregates only. */
    readonly percentiles?: Percentiles;
    /** Independent run identity; repeated records of one run count one sample. */
    readonly runId?: string;
    /** Source/sample limitations surfaced as coverage notes. */
    readonly limitations?: readonly string[];
    readonly occurrences?: number;
    readonly samples?: number;
    readonly baselineSamples?: number;
    readonly claim?: ClaimKind;
    readonly tasks?: readonly string[];
    readonly ownerWaits?: readonly OwnerWait[];
    readonly taskGraphs?: readonly EngineeringTask[];
    readonly baseline?: Baseline;
    readonly resources?: readonly ResourceImpact[];
    readonly factors?: Factors;
    readonly coverage?: number;
    readonly refs?: readonly string[];
    readonly verification?: string;
    readonly sharedMechanisms?: readonly string[];
    readonly interval?: string;
    readonly acceptance?: readonly string[];
    readonly ownerImpact?: {
        readonly confirmed?: SupportedRange;
        readonly estimated?: SupportedRange;
    };
    readonly gap?: MeasurementGap;
}
export type SourceRead = {
    readonly ok: true;
    readonly observations: readonly PerformanceObservation[];
    readonly limitations?: readonly string[];
    readonly diagnostics?: readonly EvidenceMissingEntry[];
} | {
    readonly ok: false;
    readonly reason: string;
    readonly remedy?: string;
};
/** One read-only adapter; `sessions` is always required by the collector. */
export interface PerformanceSource {
    readonly name: SourceName;
    readonly required: boolean;
    readonly read: (query: EvidenceQuery) => Promise<SourceRead>;
}
/** One review record as the review source reads it. */
export interface ReviewRecord {
    readonly id: string;
    readonly component: string;
    readonly mechanism: string;
    readonly requestedAt: number;
    readonly publishedAt?: number;
    readonly completedAt?: number;
    readonly runId?: string;
    readonly limitations?: readonly string[];
    readonly refs?: readonly string[];
}
export type FactorName = 'Q' | 'A' | 'S' | 'G' | 'E' | 'R' | 'F';
/** The seven ranking factors; `E`, `R`, and `F` also form the cost. */
export declare const FACTOR_NAMES: readonly FactorName[];
export type ClaimKind = 'direct' | 'comparative' | 'statistical';
export type ImpactBasis = 'confirmed' | 'estimated';
export type RankingMode = ImpactBasis | 'insufficient';
export type EvidenceLevel = 'signal' | 'measured' | 'verified';
export type FindingType = 'optimization' | 'measurement-gap';
export type BaselineSource = 'controlled' | 'comparable' | 'historical' | 'budget';
/** Higher-priority baselines first; a budget is last and must be attainable. */
export declare const BASELINE_PRECEDENCE: readonly BaselineSource[];
/** One evidence-referenced factor value: the score never travels without its source. */
export interface FactorScore {
    readonly score: 0 | 1 | 2 | 3;
    readonly evidence: string;
}
export type Factors = Partial<Record<FactorName, FactorScore>>;
/** An attainable baseline; a budget baseline needs demonstrated attainability. */
export interface Baseline {
    readonly durationMs: number;
    readonly source: BaselineSource;
    readonly attainable?: boolean;
    /** Independent samples actually supporting this baseline measure. */
    readonly samples?: number;
    readonly conditions?: readonly string[];
}
/** Supported lower and upper impact bounds. */
export interface SupportedRange {
    readonly lowerMs: number;
    readonly upperMs: number;
}
/** Observed minus supported optimized consumption, in native units. */
export interface ResourceImpact {
    readonly unit: string;
    readonly observed: number;
    readonly optimized: number;
    /** Supported observed minus optimized consumption in native units. */
    readonly saving?: number;
}
/** The three independent impacts; none is folded into a blended score. */
export interface CandidateImpact {
    readonly confirmed?: SupportedRange;
    readonly estimated?: SupportedRange;
    readonly engineeringMs?: number;
    readonly resources?: readonly ResourceImpact[];
    readonly unknown?: readonly string[];
}
/** The supported percentiles of one measured distribution. */
export interface Percentiles {
    readonly p50: number;
    readonly p90: number;
    readonly p95: number;
}
/** One candidate as the collection sources report it, before gating. */
export interface Candidate {
    readonly id: string;
    readonly type: FindingType;
    readonly component: string;
    readonly lossClass: string;
    readonly mechanism: string;
    /** Native unit of the measured distribution; only `ms` enters latency ranking. */
    readonly unit?: 'ms' | 'tokens' | 'calls' | string;
    readonly claim: ClaimKind;
    readonly occurrences: number;
    readonly samples: number;
    readonly baselineSamples?: number;
    readonly tasks: readonly string[];
    readonly sources: readonly string[];
    readonly percentiles?: Percentiles;
    readonly measuredExcessMs?: number;
    readonly baseline?: Baseline;
    readonly impact?: CandidateImpact;
    readonly factors: Factors;
    readonly coverage?: number;
    readonly refs: readonly string[];
    readonly verification?: string;
    readonly sharedMechanisms?: readonly string[];
    readonly interval?: string;
    readonly acceptance?: readonly string[];
    readonly gap?: MeasurementGap;
}
/** One register row: the candidate, its level, and why it is not higher. */
export interface CandidateEntry {
    readonly candidate: Candidate;
    readonly level: EvidenceLevel;
    readonly gate: readonly string[];
    readonly cost?: number;
    readonly representative: boolean;
    readonly sharedWith: readonly string[];
}
/** A row ordered by the selected owner basis, with its supporting ROI values. */
export interface RankedEntry extends CandidateEntry {
    readonly owner?: SupportedRange;
    readonly ownerRoi?: number;
    readonly engineeringRoi?: number;
}
/** The register's selection result for one window. */
export interface Ranking {
    readonly mode: RankingMode;
    readonly band: readonly string[];
    readonly order: readonly RankedEntry[];
    /** Full deterministic order of every measured/verified candidate beyond the contender band. */
    readonly fullOrder: readonly RankedEntry[];
    readonly throughput: readonly RankedEntry[];
    readonly winner?: RankedEntry;
    readonly throughputWinner?: RankedEntry;
}
/** Coverage of one measurement gap, by duration share or by event count. */
export interface GapCoverage {
    readonly kind: 'duration' | 'count';
    readonly value: number;
}
/** One measurement gap; its exposure is observed cost, never recoverable time. */
export interface MeasurementGap {
    readonly id: string;
    readonly exposureMs: number;
    readonly coverage?: GapCoverage;
    readonly knownDurationsMs?: number;
    readonly blockedDecision: string;
    readonly missingMeasurement: string;
    readonly checkedSources: readonly string[];
    readonly acceptance: readonly string[];
}
export interface RankedMeasurementGap {
    readonly id: string;
    readonly unmeasuredExposureMs: number;
    readonly basis: 'duration-weighted' | 'count-known-durations';
    readonly missingMeasurement?: string;
    readonly acceptance?: readonly string[];
    /** Observed exposure of the selected or merged gap, when available. */
    readonly exposureMs?: number;
    readonly knownDurationsMs?: number;
}
/** A candidate with its register level and gate reasons. */
export interface CandidateEvidence extends Candidate {
    readonly level: EvidenceLevel;
    readonly gate: readonly string[];
}
export interface SourceStatus {
    readonly source: SourceName;
    readonly status: 'read' | 'unavailable';
    readonly observations: number;
    readonly reason?: string;
}
export interface EvidenceCoverageEntry {
    readonly area: string;
    readonly covered: boolean;
    readonly note?: string;
}
export interface EvidenceMissingEntry {
    readonly area: string;
    readonly reason: string;
}
/** Observed-cost materiality floor shared by automatic and provided measurement gaps. */
export declare const SUBSTANTIVE_GAP_MS: number;
/** Structured evidence supplied by the read-only investigation for one measured candidate. */
export interface InvestigationConfirmation {
    readonly candidateId: string;
    readonly claim?: ClaimKind;
    readonly baseline?: Baseline;
    readonly baselineSamples?: number;
    readonly ownerWaits?: readonly OwnerWait[];
    readonly taskGraphs?: readonly EngineeringTask[];
    readonly factors?: Factors;
    readonly verification?: string;
    readonly coverage?: number;
    readonly tasks?: readonly string[];
    readonly interval?: string;
    readonly acceptance?: readonly string[];
    readonly resources?: readonly ResourceImpact[];
    readonly gap?: MeasurementGap;
}
export interface PerformanceEvidenceBundle {
    readonly ok: true;
    readonly window: {
        readonly from: number;
        readonly to: number;
        readonly label: WindowLabel;
    };
    readonly occurrence: {
        readonly instant: number;
        readonly status: DerivationStatus;
    };
    readonly mode: RankingMode;
    readonly candidates: readonly CandidateEvidence[];
    readonly sources: readonly SourceStatus[];
    readonly coverage: readonly EvidenceCoverageEntry[];
    readonly missing: readonly EvidenceMissingEntry[];
    readonly omitted?: {
        readonly candidates: number;
    };
}
export interface PerformanceEvidenceFailure {
    readonly ok: false;
    readonly reason: string;
    readonly remedy: string;
}
export type PerformanceEvidenceResult = PerformanceEvidenceBundle | PerformanceEvidenceFailure;
export interface PerformanceEvidenceRequest {
    readonly window?: string;
    readonly root?: string;
    readonly exclude?: readonly string[];
}
/**
 * The read-only project evidence shape observability provides through its
 * optional Cordis service; both plugins speak this structural vocabulary
 * without importing each other's runtime.
 */
export interface ProjectEvidenceQuery {
    readonly root: string;
    readonly from: number;
    readonly to: number;
    readonly exclude?: readonly string[];
}
export interface ProjectEvidenceDistribution {
    readonly n: number;
    readonly p50?: number;
    readonly p90?: number;
    readonly p95?: number;
}
export interface ProjectEvidenceEpisode {
    readonly id: string;
    readonly sessionId: string;
    readonly start: number;
    readonly end: number;
    readonly durationMs: number;
    readonly activeMs: number;
    readonly steps: number;
    readonly toolCalls: number;
    readonly tokens: number;
    readonly children: number;
    readonly outcome: string;
    readonly verified: boolean;
    readonly failures: number;
}
export interface ProjectEvidenceUsageCoverage {
    readonly steps: number;
    readonly stepsWithUsage: number;
    readonly messages: number;
    readonly messagesWithUsage: number;
    readonly stepCoverage: number;
    readonly messageCoverage: number;
    readonly coverage: number;
}
export interface ProjectEvidenceMeasurement {
    readonly root: string;
    readonly window: {
        readonly from: number;
        readonly to: number;
    };
    readonly sessions: number;
    readonly excluded: number;
    readonly unlinkedChildren: number;
    readonly episodes: readonly ProjectEvidenceEpisode[];
    readonly omittedEpisodes: number;
    /** Independent execution samples after joining child work; absent on legacy fixtures. */
    readonly executions?: number;
    /** Episodes that start inside the half-open window. */
    readonly episodeStarts?: number;
    /** Exact measured sums provided by observability; never inferred from percentiles. */
    readonly measuredDurationMs?: number;
    readonly measuredActiveMs?: number;
    readonly durationComplete?: boolean;
    readonly activeComplete?: boolean;
    /** Per-metric coverage (usage coverage gates token resources, not temporal durations). */
    readonly metricCoverage?: {
        readonly duration: number;
        readonly active: number;
        readonly resources: number;
        readonly toolCalls: number;
    };
    readonly activeMinutes: ProjectEvidenceDistribution;
    readonly durationMinutes: ProjectEvidenceDistribution;
    readonly tokensPerEpisode: ProjectEvidenceDistribution;
    readonly toolCallsPerEpisode: ProjectEvidenceDistribution;
    readonly coverage: ProjectEvidenceUsageCoverage;
}
export type ProjectEvidenceReadResult = {
    readonly ok: true;
    readonly evidence: ProjectEvidenceMeasurement;
} | {
    readonly ok: false;
    readonly reason: string;
    readonly remedy: string;
};
/** The optional Cordis service observability provides for internal integration. */
export interface ProjectEvidenceApi {
    collectProjectEvidence(query: ProjectEvidenceQuery): Promise<ProjectEvidenceReadResult>;
}
/** The Cordis service name observability provides and backlog reads optionally. */
export declare const PROJECT_EVIDENCE_SERVICE = "observabilityEvidence";
/** The publication intent a frozen window allows. */
export type PublicationIntentKind = 'create' | 'comment' | 'reopen';
/** The complete publication intent frozen atomically before the first public write. */
export interface FrozenPublicationIntent {
    readonly window: {
        readonly instant: number;
        readonly from: number;
        readonly to: number;
        readonly label: WindowLabel;
    };
    readonly mode: RankingMode;
    readonly type: FindingType;
    readonly candidateId: string;
    readonly title: string;
    readonly fingerprint: string;
    readonly occurrence: string;
    readonly runId: string;
    readonly intent: PublicationIntentKind;
    readonly bodyDigest: string;
    readonly metadataDigest: string;
    /** Safe verified draft stored atomically with freeze so a fresh session can replay it. */
    readonly body: string;
    readonly labels: readonly string[];
}
/** The `performance_window` Host tool actions. */
export declare const WINDOW_ACTIONS: readonly ["claim", "freeze", "complete", "recover", "read"];
export type WindowAction = (typeof WINDOW_ACTIONS)[number];
export interface WindowClaimRequest {
    readonly action: 'claim';
    readonly runId: string;
    readonly attempt?: string;
    readonly leaseTtlMs?: number;
    readonly report?: string;
}
export interface WindowFreezeRequest {
    readonly action: 'freeze';
    readonly runId: string;
    readonly attempt: string;
    readonly intent: FrozenPublicationIntent;
}
export interface WindowCompleteRequest {
    readonly action: 'complete';
    readonly runId: string;
    readonly attempt: string;
    readonly instant?: number;
    readonly outcome: WindowOutcome;
    readonly report?: string;
}
export interface WindowRecoverRequest {
    readonly action: 'recover';
}
export interface WindowReadRequest {
    readonly action: 'read';
}
export type PerformanceWindowRequest = WindowClaimRequest | WindowFreezeRequest | WindowCompleteRequest | WindowRecoverRequest | WindowReadRequest;
export interface WindowSuccess {
    readonly ok: true;
    readonly action: WindowAction;
    readonly record?: PerformanceWindowRecord;
    readonly records: readonly PerformanceWindowRecord[];
    /** Instants marked `discarded` by one recover action. */
    readonly discarded?: readonly number[];
    /** True when a claim, freeze, or replay resolved an existing record without changing it. */
    readonly replayed?: boolean;
}
export interface WindowFailure {
    readonly ok: false;
    readonly reason: string;
    readonly remedy: string;
}
export type WindowResult = WindowSuccess | WindowFailure;
