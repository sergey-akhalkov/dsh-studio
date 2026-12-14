import type { ToolDefinition, ToolRunContext } from '@deepseek-ai/dsh-tools';
import { type BacklogConfig } from './config.js';
import { type EngineeringTask, type InvestigationConfirmation, type OwnerWait, type Percentiles, type PerformanceEvidenceRequest, type PerformanceEvidenceResult, type PerformanceObservation, type PerformanceSource, type PerformanceWindowRecord, type Recurrence, type ResourceImpact, type ReviewRecord, type SupportedRange, type WindowBounds, type WindowDerivation, type WindowLabel } from './performance-contract.js';
export * from './performance-contract.js';
/** One selectable half-open window around the occurrence instant. */
export declare function windowBounds(instant: number, label: WindowLabel): WindowBounds;
/** Parse the registry rrule into its first instant and supported DAILY step. */
export declare function recurrenceOf(rrule: string): Recurrence | undefined;
/**
 * Resolve `T` in the one deterministic order: resume an unfinished window,
 * then the next recurrence after the last completed or discarded one, then the
 * first run, then a replay; a missed period is refused instead of shifted.
 */
export declare function resolveWindowInstant(input: {
    readonly runStart: number;
    readonly recurrence: Recurrence;
    readonly records: readonly PerformanceWindowRecord[];
}): WindowDerivation;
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
/** Everything the collector needs; the tool wrapper supplies it from the Host seams. */
export interface PerformanceEvidenceDeps {
    readonly boundRoot: string;
    readonly automationCheckout: string;
    readonly config: BacklogConfig;
    readonly callerPrompt: string;
    readonly callerSessionId?: string;
    readonly now: number;
    /** Session start time for window derivation; defaults to now. */
    readonly runStart?: number;
    readonly records?: readonly PerformanceWindowRecord[];
    readonly loadRecords?: () => Promise<readonly PerformanceWindowRecord[]>;
    readonly sources: readonly PerformanceSource[];
    /** Confirmed investigation evidence for measured candidates (never a prebuilt candidate). */
    readonly confirmations?: readonly InvestigationConfirmation[];
    readonly researchExclusions?: readonly string[];
    readonly loadResearchExclusions?: () => Promise<readonly string[]>;
    readonly maxBytes?: number;
    readonly isDirectory?: (path: string) => boolean;
}
/** Minimum observed cost before a raw observation may become a measurement-gap candidate. */
export declare const MIN_SUBSTANTIVE_GAP_MS: number;
/** The one serialization used for both the response size check and the model-facing text. */
export declare function renderPerformanceEvidence(value: unknown): string;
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
    readonly researchExclusions?: (exec: ToolRunContext) => Promise<readonly string[]>;
    readonly now: () => number;
    /** Session start time for window derivation; defaults to now(). */
    readonly runStart?: (exec: ToolRunContext) => number;
    readonly maxBytes?: number;
    readonly isDirectory?: (path: string) => boolean;
}
/**
 * The read-only `performance_evidence` Host tool: one bounded aggregate bundle
 * for the derived window of the bound main project, or a failure with one
 * remedy. Registration starts nothing.
 */
export declare function buildPerformanceEvidenceTool(seams: PerformanceEvidenceSeams): ToolDefinition;
