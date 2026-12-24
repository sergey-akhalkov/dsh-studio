import { type BaselineSource, type EvidenceLevel, type FindingType, type GuardrailCheck, type MeasurementGap, type QualifiedCandidate, type TokenomicsBaseline, type TokenomicsCandidate, type TokenomicsFollowUp, type TokenomicsFollowUpObservation, type TokenomicsFollowUpTarget, type TokenomicsWindowLabel } from './tokenomics-contract.js';
export type { GuardrailCheck, MeasurementGap, QualifiedCandidate, TokenomicsBaseline, TokenomicsCandidate, TokenomicsFollowUp, TokenomicsFollowUpObservation, TokenomicsFollowUpTarget, } from './tokenomics-contract.js';
/** Higher-precedence baselines first; a budget needs demonstrated attainability. */
export declare const BASELINE_PRECEDENCE: readonly BaselineSource[];
export declare function evaluateBaseline(baselines: readonly TokenomicsBaseline[]): {
    readonly baseline: TokenomicsBaseline;
    readonly precedence: number;
} | undefined;
export interface ExposureObservation {
    readonly id?: string;
    readonly observedCost: number;
    readonly baselineCost: number;
    readonly unit: string;
    readonly occurrences?: number;
    readonly overlappingMechanism?: string;
}
export interface DailySavingResult {
    readonly saving?: number;
    readonly unit?: string;
    readonly byUnit: Readonly<Record<string, number>>;
    readonly negative: boolean;
    readonly incompatibleUnits: boolean;
    readonly preservedSign: true;
    readonly entries: readonly {
        readonly id?: string;
        readonly unit: string;
        readonly saving: number;
    }[];
}
/** `Sum(ObservedCost - AttainableBaselineCost)` preserving sign and native unit. */
export declare function dailySaving(input: ExposureObservation | readonly ExposureObservation[]): DailySavingResult;
export interface GuardrailEvaluation {
    readonly checks: readonly GuardrailCheck[];
    readonly preserved: boolean;
    readonly regressed: boolean;
    readonly materialUnknown: boolean;
    readonly associationOnly: true;
    readonly causeEstablished: boolean;
    readonly reason: string;
}
export interface ScorecardInput {
    readonly rowId: string;
    readonly label: string;
    readonly matched: boolean;
    readonly weekRelaxed?: boolean;
    readonly insufficient?: boolean;
    readonly deltas?: {
        readonly verifiedShare?: number;
        readonly tokensP50?: number;
        readonly activeMinutesP50?: number;
        readonly activeMinutesP90?: number;
        readonly stepsPerHumanMessageP50?: number;
    };
    readonly treated?: {
        readonly n?: number;
        readonly verifiedShare?: number;
        readonly activeMinutes?: {
            readonly n?: number;
            readonly p50?: number;
            readonly p90?: number;
        };
    };
    readonly control?: {
        readonly n?: number;
        readonly verifiedShare?: number;
        readonly activeMinutes?: {
            readonly n?: number;
            readonly p50?: number;
            readonly p90?: number;
        };
    };
    readonly cohorts?: {
        readonly treated?: {
            readonly completed?: number;
            readonly verifiedResults?: number;
            readonly verifiedShare?: number;
            readonly overallCompletion?: number;
            readonly failureRate?: number;
            readonly cutRate?: number;
            readonly humanMessagesPerEpisode?: number;
            readonly tokensTotal?: number;
            readonly tokensPerVerifiedResult?: number;
        };
        readonly control?: {
            readonly completed?: number;
            readonly verifiedResults?: number;
            readonly verifiedShare?: number;
            readonly overallCompletion?: number;
            readonly failureRate?: number;
            readonly cutRate?: number;
            readonly humanMessagesPerEpisode?: number;
            readonly tokensTotal?: number;
            readonly tokensPerVerifiedResult?: number;
        };
    };
    readonly association?: string;
}
export interface HypothesisGuardrailInput {
    readonly metric: string;
    readonly direction?: 'increase' | 'decrease';
    readonly threshold?: number;
    readonly status: 'collecting' | 'supported' | 'refuted' | 'inconclusive';
    readonly samples?: number;
    readonly minSamples?: number;
    readonly baseline?: number;
    readonly current?: number;
    readonly guardrail?: {
        readonly metric?: string;
        readonly regressed?: boolean;
        readonly baseline?: number;
        readonly current?: number;
    };
}
export interface GuardrailInput {
    readonly guardrails?: readonly GuardrailCheck[];
    readonly scorecards?: readonly ScorecardInput[];
    readonly hypotheses?: readonly HypothesisGuardrailInput[];
    readonly workloadComparable?: boolean;
    readonly routeComparable?: boolean;
    readonly tariffComparable?: boolean;
    readonly cacheComparable?: boolean;
    readonly verificationPreserved?: boolean;
    readonly ownerIntervention?: {
        readonly before?: number;
        readonly after?: number;
    };
    readonly processEffort?: {
        readonly before?: number;
        readonly after?: number;
    };
    readonly activeTime?: {
        readonly beforeP50?: number;
        readonly afterP50?: number;
        readonly beforeP90?: number;
        readonly afterP90?: number;
    };
    readonly completion?: {
        readonly verifiedBefore?: number;
        readonly verifiedAfter?: number;
        readonly overallBefore?: number;
        readonly overallAfter?: number;
        readonly failedBefore?: number;
        readonly failedAfter?: number;
        readonly cutBefore?: number;
        readonly cutAfter?: number;
    };
    readonly costPerVerifiedResult?: {
        readonly before?: number;
        readonly after?: number;
    };
    readonly mechanismDemonstrated?: boolean;
    readonly relaxedWeekMatching?: boolean;
}
/**
 * Combine observable scorecards, hypotheses, and explicit comparison evidence.
 * Associations never establish causation; unavailable or regressed material
 * guardrails block a verified optimization claim.
 */
export declare function evaluateGuardrails(input: GuardrailInput): GuardrailEvaluation;
/** Gate one candidate into signal, measured, or verified with explicit reasons. */
export declare function qualifyCandidate(candidate: TokenomicsCandidate): QualifiedCandidate;
export interface RankedCandidate extends QualifiedCandidate {
    readonly rank: number;
    readonly conservativeSaving?: number;
}
export interface ComparableRankingGroup {
    readonly key: string;
    readonly mode: TokenomicsCandidate['mode'];
    readonly unit: string;
    readonly currency?: string;
    readonly population?: string;
    readonly order: readonly RankedCandidate[];
    readonly signals: readonly QualifiedCandidate[];
    readonly winner?: RankedCandidate;
}
export interface RankingResult {
    readonly groups: readonly ComparableRankingGroup[];
    readonly order: readonly RankedCandidate[];
    readonly signals: readonly QualifiedCandidate[];
    readonly winner?: RankedCandidate;
    readonly globalWinner?: RankedCandidate;
    readonly withheldGlobalWinner: boolean;
    readonly reason: string;
}
/**
 * Deterministic ranking by conservative daily saving (lower bound), evidence
 * level, persistence, then stable id, strictly inside comparable populations.
 * Covered candidates keep their actual rank; incompatible material contenders
 * withhold a global winner.
 */
export declare function rankCandidates(candidates: readonly TokenomicsCandidate[], options?: {
    readonly eligible?: readonly string[];
}): RankingResult;
export interface RankedMeasurementGap extends MeasurementGap {
    readonly rank: number;
    readonly comparableUnit: string;
}
export declare function measurementGapQualifies(gap: MeasurementGap): boolean;
/** Rank qualifying gaps by measured exposure inside each comparable unit. */
export declare function rankMeasurementGaps(gaps: readonly MeasurementGap[]): readonly RankedMeasurementGap[];
export interface FindingSelection {
    readonly outcome: 'optimization' | 'measurement-gap' | 'quiet';
    readonly type?: FindingType;
    readonly candidate?: QualifiedCandidate;
    readonly rank?: number;
    readonly reason: string;
    readonly gap?: RankedMeasurementGap;
    readonly gapsByUnit?: Readonly<Record<string, readonly RankedMeasurementGap[]>>;
}
/** Optimization-first selection, then one qualifying measurement gap, else quiet. */
export declare function selectFinding(input: {
    readonly ranking: RankingResult;
    readonly gaps?: readonly MeasurementGap[];
    readonly eligibleIds?: readonly string[];
}): FindingSelection;
/** Private follow-up verification: never closes an issue or grants approval. */
export declare function followUp(target: TokenomicsFollowUpTarget, observation: TokenomicsFollowUpObservation): TokenomicsFollowUp;
/** Alias used by publication integration. */
export declare const verifyTokenomicsFollowUp: typeof followUp;
/** A labelled occurrence frequency used to keep current exposure separate from history. */
export interface ExposureFrequency {
    readonly currentOccurrences: number;
    readonly historicalOccurrences: number;
    readonly unit: string;
    readonly windowLabel?: TokenomicsWindowLabel;
}
export declare function currentExposureOf(frequency: ExposureFrequency): number;
export declare function evidenceQuality(level: EvidenceLevel): number;
