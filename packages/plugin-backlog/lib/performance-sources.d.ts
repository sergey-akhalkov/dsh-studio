import type { EvidenceQuery, Percentiles, PerformanceObservation, PerformanceSource, ProjectEvidenceApi, ReviewRecord } from './performance-contract.js';
/**
 * The seven production read-only source adapters of performance evidence.
 * Each adapter reads through an injected API and never writes, never reads a
 * transcript, and never invents a zero for an unavailable measurement.
 */
/** One workflow phase record as the workflow evidence API exposes it. */
export interface WorkflowPhaseRecord {
    readonly id: string;
    readonly component: string;
    readonly mechanism: string;
    readonly lossClass?: string;
    readonly startedAt?: number;
    readonly completedAt?: number;
    readonly runId?: string;
    readonly percentiles?: Percentiles;
    readonly limitations?: readonly string[];
    readonly occurrences?: number;
    readonly samples?: number;
    readonly baselineSamples?: number;
    readonly claim?: PerformanceObservation['claim'];
    readonly tasks?: readonly string[];
    readonly ownerWaits?: PerformanceObservation['ownerWaits'];
    readonly taskGraphs?: PerformanceObservation['taskGraphs'];
    readonly baseline?: PerformanceObservation['baseline'];
    readonly resources?: PerformanceObservation['resources'];
    readonly factors?: PerformanceObservation['factors'];
    readonly coverage?: number;
    readonly refs?: readonly string[];
    readonly verification?: string;
    readonly sharedMechanisms?: readonly string[];
    readonly ownerImpact?: PerformanceObservation['ownerImpact'];
    readonly gap?: PerformanceObservation['gap'];
}
/** One normalized measurement record from a build, test, CI, or interaction API. */
export type MeasurementRecord = Omit<PerformanceObservation, 'source' | 'durations' | 'lossClass'> & {
    readonly lossClass?: string;
    readonly durations?: readonly number[];
};
/** A read model that distinguishes an empty success from skipped unreadable entries. */
export interface SourceEvidence<T> {
    readonly records: readonly T[];
    readonly limitations?: readonly string[];
}
export type EvidenceResult<T> = readonly T[] | SourceEvidence<T> | undefined;
/** The read-only APIs the production adapters receive; absent means unavailable. */
export interface PerformanceSourceApis {
    readonly projectEvidence?: ProjectEvidenceApi;
    readonly workflowPhases?: (query: EvidenceQuery) => Promise<EvidenceResult<WorkflowPhaseRecord>>;
    readonly reviewRecords?: (query: EvidenceQuery) => Promise<EvidenceResult<ReviewRecord>>;
    readonly buildMeasurements?: (query: EvidenceQuery) => Promise<EvidenceResult<MeasurementRecord>>;
    readonly testMeasurements?: (query: EvidenceQuery) => Promise<EvidenceResult<MeasurementRecord>>;
    readonly ciTimings?: (query: EvidenceQuery) => Promise<EvidenceResult<MeasurementRecord>>;
    readonly interactionEvidence?: (query: EvidenceQuery) => Promise<EvidenceResult<MeasurementRecord>>;
}
/** Build the seven read-only adapters from injected production APIs. */
export declare function createPerformanceSources(apis: PerformanceSourceApis): readonly PerformanceSource[];
/**
 * Read measured workflow phases from the project's read-only Workflows journal
 * (`.dsh/workflows/events/*.jsonl`). Only paired phase spans are used; no
 * transcript or event payload enters the observation. Excluded sessions are
 * dropped, and read failures stay distinct from a genuinely empty journal.
 */
export declare function readWorkflowPhaseEvidence(query: EvidenceQuery): Promise<SourceEvidence<WorkflowPhaseRecord>>;
/** Compatibility wrapper returning only the readable workflow phase records. */
export declare function readWorkflowPhaseRecords(query: EvidenceQuery): Promise<readonly WorkflowPhaseRecord[]>;
/**
 * Read review records from the project's read-only Workflows records and runs.
 * The record's own `settledAt` is the publication time; final completion comes
 * only from the matching run step's `phases.settledAt`.
 */
export declare function readProjectReviewEvidence(query: EvidenceQuery): Promise<SourceEvidence<ReviewRecord>>;
/** Compatibility wrapper returning only the readable review records. */
export declare function readProjectReviewRecords(query: EvidenceQuery): Promise<readonly ReviewRecord[]>;
/**
 * Read suite durations from the project's local Vitest JSON report
 * (`.vitest/json/output.json`). Durations are clipped to the window, while the
 * occurrence belongs only to the window containing the suite start.
 */
export declare function readVitestMeasurements(query: EvidenceQuery): Promise<EvidenceResult<MeasurementRecord>>;
