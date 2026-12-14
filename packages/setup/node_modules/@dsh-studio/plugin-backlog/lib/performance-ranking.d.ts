/**
 * The performance candidate register and ranking: evidence levels, the shared
 * initial thresholds, one owner-wait comparison mode, the contender band, the
 * deterministic order, cost/ROI, and measurement-gap exposure ranking. It is a
 * pure calculation over collected evidence and writes nothing.
 */
/** The tested initial policy; a calibration change edits this one constant. */
export declare const RANKING_POLICY: {
    readonly currentObservations: 1;
    readonly directSamples: 3;
    readonly comparativePerSide: 10;
    readonly statisticalPerSide: 20;
    readonly coverage: 0.8;
    readonly uncertainty: 0.25;
    readonly minimumQuality: 2;
    readonly minimumCauseConfidence: 2;
};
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
}
/** The supported owner impact in one mode, or undefined when ungrounded. */
export declare function ownerRange(candidate: Candidate, basis: ImpactBasis): SupportedRange | undefined;
/** The strongest available owner bounds, confirmed before estimated. */
export declare function primaryRange(candidate: Candidate): SupportedRange | undefined;
/** The formula's two values, or undefined when the denominator is not positive. */
export declare function estimateImpact(range: SupportedRange): {
    readonly estimateMs: number;
    readonly uncertainty: number;
} | undefined;
/** A budget baseline ranks only with demonstrated attainability. */
export declare function baselineSupported(baseline: Baseline): boolean;
/** The highest-precedence supported baseline. */
export declare function selectBaseline(baselines: readonly Baseline[]): Baseline | undefined;
/** `(E + 1) * (R + F + 1)`, or undefined when any cost factor is unsupplied. */
export declare function costOf(candidate: Candidate): number | undefined;
/** Gate one candidate into the register; the gate list explains every demotion. */
export declare function evaluateCandidate(candidate: Candidate): CandidateEntry;
/** The register: every candidate gated, with shared causes counted once. */
export declare function register(candidates: readonly Candidate[]): readonly CandidateEntry[];
/** The whole comparison's owner basis: one mode, never mixed. */
export declare function selectRankingMode(entries: readonly CandidateEntry[]): RankingMode;
/** Order the register: the band winner by owner impact, plus a throughput order. */
export declare function rankCandidates(entries: readonly CandidateEntry[]): Ranking;
/** A gap needs observed cost, the missing measurement, and a bounded check. */
export declare function measurementGapQualifies(gap: MeasurementGap): boolean;
/** Unobserved exposure in observed-cost units; never recoverable time. */
export declare function unmeasuredExposure(gap: MeasurementGap): RankedMeasurementGap;
/** Rank only qualifying gaps, by observed unmeasured exposure, deterministically. */
export declare function rankMeasurementGaps(gaps: readonly MeasurementGap[]): readonly RankedMeasurementGap[];
