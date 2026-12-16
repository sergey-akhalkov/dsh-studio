import type { SessionCache } from './cache.js';
import type { EpisodeOutcome } from './episodes.js';
import type { ProjectUsageResult } from './evidence-types.js';
import type { UsageCoverage, Window } from './metrics.js';
import { type SessionQueryService } from './reader.js';
import { type ArgumentFieldMap } from './records.js';
export { activeIntervals, checkpointEvidence, outcomeOf } from './episodes.js';
export * from './evidence-types.js';
export { evaluateHypotheses, metricValue, parseHypotheses } from './hypotheses.js';
export { distribution, episodeWork, percentile, usageCoverage } from './metrics.js';
export { scorecards, toolBin, weekStart } from './scorecards.js';
/** The fixed observation windows of the performance investigation. */
export declare const EVIDENCE_WINDOWS: readonly ["current", "previous", "recent", "historical"];
/** One fixed observation window selector. */
export type EvidenceWindowLabel = (typeof EVIDENCE_WINDOWS)[number];
/** Whether a value is one of the accepted window selectors. */
export declare function isEvidenceWindow(value: unknown): value is EvidenceWindowLabel;
/** A resolved half-open observation window; `to` is exclusive. */
export interface EvidenceWindow {
    readonly label: EvidenceWindowLabel;
    readonly from: number;
    readonly to: number;
}
/**
 * The fixed window for one scheduled UTC instant: current `[T-24h, T)`,
 * previous `[T-48h, T-24h)`, recent `[T-7d, T)`, historical `[T-30d, T)`.
 */
export declare function evidenceWindow(label: EvidenceWindowLabel, instant: number): EvidenceWindow;
/** How many episode samples one response carries; aggregates stay whole-window. */
export declare const EVIDENCE_EPISODE_LIMIT = 200;
/**
 * A percentile set. An empty sample reports `n` only: a missing sample is
 * unknown, never a zero percentile.
 */
export interface EvidenceDistribution {
    readonly n: number;
    readonly p50?: number;
    readonly p90?: number;
    readonly p95?: number;
}
/** The p50/p90/p95 of a value list, or unknown percentiles when it is empty. */
export declare function evidenceDistribution(values: readonly number[]): EvidenceDistribution;
/** One episode's work clipped to the observation window. */
export interface ProjectEpisodeSample {
    readonly id: string;
    readonly sessionId: string;
    readonly start: number;
    readonly end: number;
    /** The episode's span inside the window, clipped and merged. */
    readonly durationMs: number;
    readonly activeMs: number;
    readonly steps: number;
    readonly toolCalls: number;
    readonly tokens: number;
    readonly children: number;
    readonly outcome: EpisodeOutcome;
    readonly verified: boolean;
    readonly failures: number;
}
/** The measured material one project window exposes to its internal consumer. */
export interface ProjectEvidence {
    /** The normalized root the population was validated against. */
    readonly root: string;
    /** The explicit half-open bounds the caller supplied. */
    readonly window: Window;
    /** Sessions contributing an in-window record after exclusions. */
    readonly sessions: number;
    /** Project sessions removed by the caller's research exclusion, descendants included. */
    readonly excluded: number;
    /** Descendants whose parent chain leaves the read corpus; reported, never dropped. */
    readonly unlinkedChildren: number;
    /** Newest first, bounded by {@link EVIDENCE_EPISODE_LIMIT}. */
    readonly episodes: readonly ProjectEpisodeSample[];
    readonly omittedEpisodes: number;
    readonly activeMinutes: EvidenceDistribution;
    readonly durationMinutes: EvidenceDistribution;
    readonly tokensPerEpisode: EvidenceDistribution;
    readonly toolCallsPerEpisode: EvidenceDistribution;
    /** Usage coverage of the in-window records behind the measurements. */
    readonly coverage: UsageCoverage;
    /** Independent root/episode executions after joining child work; one result with children counts once. */
    readonly executions: number;
    /** Episodes whose own start lies in the half-open window. */
    readonly episodeStarts: number;
    /** Exact sum of clipped measured episode spans; available even when the sample list is bounded. */
    readonly measuredDurationMs: number;
    /** Exact sum of clipped measured active time. */
    readonly measuredActiveMs: number;
    /** Whether every in-window episode contributed a measured duration. */
    readonly durationComplete: boolean;
    /** Whether every in-window episode contributed a measured active duration. */
    readonly activeComplete: boolean;
    /** Coverage independent of token usage: temporal durations/activity, resources, tool calls. */
    readonly metricCoverage: {
        readonly duration: number;
        readonly active: number;
        readonly resources: number;
        readonly toolCalls: number;
    };
}
/** Why a collection was refused; the reason names no session population. */
export interface ProjectEvidenceRefusal {
    readonly ok: false;
    readonly reason: 'invalid root' | 'unrelated root' | 'invalid window';
    /** One actionable remedy line. */
    readonly remedy: string;
}
/** A successful collection or a refusal; a refusal reads no session population. */
export type ProjectEvidenceResult = {
    readonly ok: true;
    readonly evidence: ProjectEvidence;
} | ProjectEvidenceRefusal;
/** The call shape of the optional read-only integration service. */
export interface ProjectEvidenceQuery {
    readonly root: string;
    readonly from: number;
    readonly to: number;
    readonly exclude?: readonly string[];
}
/** The optional Cordis service observability provides for internal consumers. */
export interface ProjectEvidenceApi {
    collectProjectEvidence(query: ProjectEvidenceQuery): Promise<ProjectEvidenceResult>;
}
/** The Cordis service name observability provides and backlog reads optionally. */
export declare const PROJECT_EVIDENCE_SERVICE = "observabilityEvidence";
/** What one collection reads; nothing here is written anywhere. */
export interface ProjectEvidenceOptions {
    readonly query: SessionQueryService;
    /** The bound main-project root; a relative or empty root is refused. */
    readonly root: string;
    readonly from: number;
    readonly to: number;
    /** Research sessions to remove, with every descendant; unknown ids are ignored. */
    readonly exclude?: readonly string[];
    readonly idleGapMinutes?: number;
    readonly cache?: SessionCache;
    readonly concurrency?: number;
    readonly argumentFields?: ArgumentFieldMap;
}
/** Collect one project window through the existing reader and episode calculations. */
export declare function collectProjectEvidence(options: ProjectEvidenceOptions): Promise<ProjectEvidenceResult>;
/** Options for the neutral presence-aware usage collector. */
export interface ProjectUsageOptions extends Omit<ProjectEvidenceOptions, 'exclude'> {
    readonly include?: readonly string[];
    readonly exclude?: readonly string[];
    readonly kind?: 'workload' | 'research';
}
/**
 * Collect presence-aware usage, route, attempt, episode, and coverage evidence
 * for one explicitly bounded project population. The reader, episode ownership,
 * and metrics are shared with the public report; nothing is written.
 */
export declare function collectProjectUsageEvidence(options: ProjectUsageOptions): Promise<ProjectUsageResult>;
