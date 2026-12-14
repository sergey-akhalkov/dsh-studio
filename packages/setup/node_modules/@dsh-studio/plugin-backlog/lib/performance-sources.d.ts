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
/** The read-only APIs the production adapters receive; absent means unavailable. */
export interface PerformanceSourceApis {
    readonly projectEvidence?: ProjectEvidenceApi;
    readonly workflowPhases?: (query: EvidenceQuery) => Promise<readonly WorkflowPhaseRecord[] | undefined>;
    readonly reviewRecords?: (query: EvidenceQuery) => Promise<readonly ReviewRecord[] | undefined>;
    readonly buildMeasurements?: (query: EvidenceQuery) => Promise<readonly MeasurementRecord[] | undefined>;
    readonly testMeasurements?: (query: EvidenceQuery) => Promise<readonly MeasurementRecord[] | undefined>;
    readonly ciTimings?: (query: EvidenceQuery) => Promise<readonly MeasurementRecord[] | undefined>;
    readonly interactionEvidence?: (query: EvidenceQuery) => Promise<readonly MeasurementRecord[] | undefined>;
}
/** Build the seven read-only adapters from injected production APIs. */
export declare function createPerformanceSources(apis: PerformanceSourceApis): readonly PerformanceSource[];
/**
 * Read measured workflow phases from the project's read-only Workflows journal
 * (`.dsh/workflows/events/*.jsonl`). Only paired phase spans are used; no
 * transcript or event payload enters the observation.
 */
export declare function readWorkflowPhaseRecords(query: EvidenceQuery): Promise<readonly WorkflowPhaseRecord[]>;
/**
 * Read review records from the project's read-only Workflows records
 * (`.dsh/workflows/records/**`). Completion uses the recorded settle time, not
 * a publication time; an unfinished record contributes no duration.
 */
export declare function readProjectReviewRecords(query: EvidenceQuery): Promise<readonly ReviewRecord[]>;
