import type { ToolDefinition, ToolRunContext } from '@deepseek-ai/dsh-tools';
import type { BacklogConfig } from './config.js';
import { type Baseline, type Candidate, type ClaimKind, type Factors, type ImpactBasis, type MeasurementGap, type Percentiles, type ResourceImpact, type SupportedRange, selectRankingMode } from './performance-ranking.js';
/**
 * The read-only `performance_evidence` boundary: window derivation, the
 * four fixed selectors, project-scoped source adapters, critical-path
 * counterfactuals, the three separate impacts, and one bounded bundle. It
 * reads no owner profile, never writes a file, and never invents a zero for a
 * missing sample.
 */
/** The registry id and the required draft label of the performance job. */
export declare const PERFORMANCE_JOB = "performance-tuning";
export declare const DAY_MS: number;
/** The four observation selectors, anchored to the scheduled occurrence. */
export declare const WINDOW_LABELS: readonly ["current", "previous", "recent", "historical"];
export type WindowLabel = (typeof WINDOW_LABELS)[number];
/** One selectable half-open window around the occurrence instant. */
export declare function windowBounds(instant: number, label: WindowLabel): {
    readonly from: number;
    readonly to: number;
};
/** A daily UTC recurrence; the performance job's rrule is the only supported form. */
export interface Recurrence {
    readonly first: number;
    readonly intervalMs: number;
}
/** Parse the registry rrule into its first instant and fixed daily step. */
export declare function recurrenceOf(rrule: string): Recurrence | undefined;
/** The states of one durable window record; `published` and `quiet` are terminal. */
export type WindowState = 'claimed' | 'pending' | 'published' | 'quiet';
/** One window record read from the automation checkout's private journal. */
export interface PerformanceWindowRecord {
    readonly instant: number;
    readonly state: WindowState;
    readonly outcome?: 'published' | 'quiet' | 'pending';
    readonly report?: string;
}
/** How the run relates to its scheduled recurrence. */
export type DerivationStatus = 'first' | 'resume' | 'next' | 'replay' | 'ambiguous' | 'not-due';
export interface WindowDerivation {
    readonly status: DerivationStatus;
    readonly instant: number;
    readonly record?: PerformanceWindowRecord;
    readonly remedy?: string;
}
/**
 * Resolve `T` in the one deterministic order: resume an unfinished window,
 * then the next recurrence after the last completed one, then the first run,
 * then a replay; a missed period is refused instead of shifted.
 */
export declare function resolveWindowInstant(input: {
    readonly runStart: number;
    readonly recurrence: Recurrence;
    readonly records: readonly PerformanceWindowRecord[];
}): WindowDerivation;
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
    readonly durations: readonly number[];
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
    readonly ownerImpact?: {
        readonly confirmed?: SupportedRange;
        readonly estimated?: SupportedRange;
    };
    readonly gap?: MeasurementGap;
}
export type SourceRead = {
    readonly ok: true;
    readonly observations: readonly PerformanceObservation[];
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
    readonly refs?: readonly string[];
}
/**
 * Adapt one review record; the publication time is not completion, so an
 * unpublished or unfinished review contributes occurrences and no duration.
 */
export declare function reviewCompletionObservation(record: ReviewRecord): PerformanceObservation;
/** The observed critical-path duration of one engineering task. */
export declare function criticalPathMs(task: EngineeringTask): number | undefined;
/** The counterfactual result for one candidate against one task. */
export interface TaskRecovery {
    readonly supported: boolean;
    readonly recoverableMs?: number;
    readonly reason?: string;
}
/**
 * Replace only the candidate's demonstrated work with its attainable baseline
 * and recompute dependent boundaries. An unsupported dependency or baseline
 * yields no saving instead of a guess.
 */
export declare function taskRecoverableMs(task: EngineeringTask, candidateId: string): TaskRecovery;
/** Total duration of the merged union of half-open intervals. */
export declare function unionDuration(intervals: readonly {
    readonly from: number;
    readonly to: number;
}[]): number;
/**
 * The owner-wait savings over the merged unions: the lower bound trims the
 * least supported recoverable part, the upper bound the most.
 */
export declare function ownerImpactRange(waits: readonly OwnerWait[]): SupportedRange | undefined;
/** Native-unit resource savings; a measured increase stays negative. */
export declare function resourceSavings(resources: readonly ResourceImpact[]): readonly {
    readonly unit: string;
    readonly saving: number;
}[];
/** The supported lower and upper bounds of one duration distribution. */
export declare function percentilesOf(durations: readonly number[]): Percentiles | undefined;
/** A candidate with its register level and gate reasons. */
export interface CandidateEvidence extends Candidate {
    readonly level: 'signal' | 'measured' | 'verified';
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
    readonly mode: ReturnType<typeof selectRankingMode>;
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
/** Everything the collector needs; the tool wrapper supplies it from the Host seams. */
export interface PerformanceEvidenceDeps {
    readonly boundRoot: string;
    readonly automationCheckout: string;
    readonly config: BacklogConfig;
    readonly callerPrompt: string;
    readonly callerSessionId?: string;
    readonly now: number;
    readonly records: readonly PerformanceWindowRecord[];
    readonly sources: readonly PerformanceSource[];
    readonly researchExclusions?: readonly string[];
    readonly maxBytes?: number;
    readonly isDirectory?: (path: string) => boolean;
}
/**
 * Collect one bounded evidence bundle for one derived window. Validation runs
 * before any source read; a failed required source returns one remedy and no
 * partial measurements.
 */
export declare function collectPerformanceEvidence(request: PerformanceEvidenceRequest, deps: PerformanceEvidenceDeps): Promise<PerformanceEvidenceResult>;
/** The Host seams the registered tool is wired to; tests replace them. */
export interface PerformanceEvidenceSeams {
    readonly resolveRoot: (exec: ToolRunContext) => string;
    readonly readConfig: (root: string) => BacklogConfig;
    readonly mainRoot: (exec: ToolRunContext) => string | undefined;
    readonly callerPrompt: (exec: ToolRunContext) => string | undefined;
    readonly callerSessionId?: (exec: ToolRunContext) => string | undefined;
    readonly readWindows: (checkoutPath: string) => Promise<readonly PerformanceWindowRecord[]>;
    readonly sources: readonly PerformanceSource[];
    readonly researchExclusions?: () => Promise<readonly string[]>;
    readonly now: () => number;
    readonly maxBytes?: number;
    readonly isDirectory?: (path: string) => boolean;
}
/**
 * The read-only `performance_evidence` Host tool: one bounded aggregate bundle
 * for the derived window of the bound main project, or a failure with one
 * remedy. Registration starts nothing.
 */
export declare function buildPerformanceEvidenceTool(seams: PerformanceEvidenceSeams): ToolDefinition;
