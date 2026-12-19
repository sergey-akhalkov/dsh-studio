export interface ReviewContextInput {
    readonly changedFiles: readonly {
        path: string;
        diff: string;
        relevant?: boolean;
    }[];
    readonly evidence: readonly {
        id: string;
        text: string;
        relevant?: boolean;
    }[];
    readonly mandatoryPaths: readonly string[];
    readonly mandatoryEvidenceIds: readonly string[];
}
export interface ReviewContext {
    readonly files: Readonly<Record<string, string>>;
    readonly evidence: Readonly<Record<string, string>>;
    /** Stable prefix for provider caching, before review-specific instructions. */
    readonly prompt: string;
    readonly sizeBytes: number;
    readonly estimatedTokens: number;
}
export interface ReviewerEfficiencyMetrics {
    /** Observed elapsed time including provider wait, generation, retries and tools. */
    readonly latencyMs: number;
    readonly modelQueueMs: number;
    readonly ttftMs: number;
    readonly promptTokens: number;
    readonly completionTokens: number;
    readonly toolCalls: number;
    readonly preparedContextReused: boolean;
    readonly promptCacheHits: number;
}
export declare class ReviewContextPlanner {
    private readonly totals;
    plan(input: ReviewContextInput): ReviewContext;
    record(metrics: ReviewerEfficiencyMetrics): void;
    summary(): {
        totalTokens: number;
        reviews: number;
        latencyMs: number;
        modelQueueMs: number;
        ttftMs: number;
        promptTokens: number;
        completionTokens: number;
        toolCalls: number;
        preparedContextReuses: number;
        promptCacheHits: number;
    };
}
export declare const REVIEW_QUALITY_CASES: Readonly<{
    readonly p0: "P0";
    readonly pass: "PASS";
    readonly repair: "REPAIR";
    readonly reReview: "PASS";
    readonly falsePositive: "PASS";
    readonly falseNegative: "P0";
}>;
export interface ReviewQualitySample {
    readonly outcomes: Readonly<Record<keyof typeof REVIEW_QUALITY_CASES, 'P0' | 'PASS' | 'REPAIR' | 'ERROR'>>;
    readonly latencyMs: number;
    readonly totalTokens: number;
}
export interface ModelQualityGate {
    readonly approved: boolean;
    readonly mismatches: readonly string[];
    readonly latencySavedMs: number;
    readonly tokensSaved: number;
}
/** Matching a faulty baseline is insufficient. Neither cost may regress. */
export declare function evaluateCandidate(baseline: ReviewQualitySample, candidate: ReviewQualitySample): ModelQualityGate;
