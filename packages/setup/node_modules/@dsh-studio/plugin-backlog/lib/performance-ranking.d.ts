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
import { type Baseline, type Candidate, type CandidateEntry, type ImpactBasis, type MeasurementGap, type RankedMeasurementGap, type Ranking, type RankingMode, type SupportedRange } from './performance-contract.js';
export type { Baseline, BaselineSource, Candidate, CandidateEntry, CandidateImpact, ClaimKind, EvidenceLevel, FactorName, FactorScore, Factors, FindingType, GapCoverage, ImpactBasis, MeasurementGap, Percentiles, RankedEntry, RankedMeasurementGap, Ranking, RankingMode, ResourceImpact, SupportedRange, } from './performance-contract.js';
export { BASELINE_PRECEDENCE, FACTOR_NAMES } from './performance-contract.js';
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
/** The whole comparison's owner basis: one mode over the material contenders only. */
export declare function selectRankingMode(entries: readonly CandidateEntry[]): RankingMode;
/** Recompute the publication gates against the mode actually selected for the comparison. */
export declare function gateForMode(entry: CandidateEntry, mode: RankingMode): CandidateEntry;
/** Apply one comparison mode's gates to the whole register. */
export declare function applyModeGates(entries: readonly CandidateEntry[], mode: RankingMode): readonly CandidateEntry[];
/** Order the register: the band winner by owner impact, plus a throughput order. */
export declare function rankCandidates(entries: readonly CandidateEntry[]): Ranking;
/** A gap needs observed cost, the missing measurement, and a bounded check. */
export declare function measurementGapQualifies(gap: MeasurementGap): boolean;
/** Unobserved exposure in observed-cost units; never recoverable time. */
export declare function unmeasuredExposure(gap: MeasurementGap): RankedMeasurementGap;
/** Rank only qualifying gaps, by observed unmeasured exposure, deterministically. */
export declare function rankMeasurementGaps(gaps: readonly MeasurementGap[]): readonly RankedMeasurementGap[];
