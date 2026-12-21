/**
 * Pure execution metrics for the low-latency Workflows engine (D10/D12).
 * No I/O and no ambient clock: callers inject `now`, so reports stay deterministic.
 * Retries, recovery and re-queues advance the injected clock; they are never
 * subtracted from or reset by the trigger-to-actionable-result timer.
 */
export declare const EXECUTION_PHASE_NAMES: readonly ["request", "admission", "inputsPrepared", "snapshotPrepared", "activation", "reviewerQueued", "reviewerTTFT", "reviewerTokens", "reviewerToolCalls", "reviewerCompleted", "evidencePublished", "gateReady", "nextStep"];
export type ExecutionPhase = (typeof EXECUTION_PHASE_NAMES)[number];
export declare const TIMELINE_PHASES: readonly ["admission", "inputsPrepared", "snapshotPrepared", "activation", "reviewerQueued", "reviewerTTFT", "reviewerCompleted", "evidencePublished", "gateReady", "nextStep"];
export type TimelinePhase = (typeof TIMELINE_PHASES)[number];
export declare const USAGE_PHASES: readonly ["reviewerTokens", "reviewerToolCalls"];
export type UsagePhase = (typeof USAGE_PHASES)[number];
/** Every phase duration is the gap to its fixed predecessor; missing predecessors omit the sample. */
export declare const PHASE_PREDECESSOR: Readonly<Record<TimelinePhase, 'request' | TimelinePhase>>;
export declare const WORKLOAD_KINDS: readonly ["warm", "cold"];
export type WorkloadKind = (typeof WORKLOAD_KINDS)[number];
export declare const WORKFLOW_TYPES: readonly ["task-review", "lane-review", "section-review", "spec-review", "integration", "verify", "retro", "intent", "due", "retry", "recovery"];
export type WorkflowType = (typeof WORKFLOW_TYPES)[number];
export type InterruptionKind = 'retry' | 'recovery' | 'requeue';
export interface SloBudget {
    readonly p95Ms?: number;
    readonly p99Ms?: number;
    readonly maxMs?: number;
}
export interface PercentileSummary {
    readonly count: number;
    readonly p50Ms: number;
    readonly p95Ms: number;
    readonly p99Ms: number;
    readonly maxMs: number;
}
export declare const EMPTY_PERCENTILE_SUMMARY: PercentileSummary;
/** Nearest-rank percentiles (matching scripts/manual/bench-session-responsiveness.mjs). */
export declare function percentileSummary(values: readonly number[]): PercentileSummary;
export declare const FULL_RUN_BUDGETS: Readonly<Record<WorkflowType, SloBudget>>;
/** Unknown workflow types are admitted under the generic warm-engine-overhead budget. */
export declare const GENERIC_FULL_RUN_BUDGET: SloBudget;
export declare function isKnownWorkflowType(workflowType: string): workflowType is WorkflowType;
export declare function fullRunBudget(workflowType: string): SloBudget;
export interface EngineSloRule {
    readonly id: string;
    readonly label: string;
    readonly metric: TimelinePhase | 'engineOverheadMs';
    readonly workload: WorkloadKind;
    readonly budget: SloBudget;
}
export declare const ENGINE_SLO_RULES: readonly EngineSloRule[];
export interface ExecutionRunStart {
    readonly runId: string;
    readonly workflowType: string;
    readonly workload?: WorkloadKind;
    readonly requestId?: string;
    readonly sessionId?: string;
    readonly processId?: number;
    /** Explicit request timestamp; defaults to the injected clock. */
    readonly at?: number;
    /** Count the whole request→nextStep interval as SDLC blocked time. */
    readonly blocksSdlc?: boolean;
}
export interface ProviderSample {
    readonly queueMs?: number;
    readonly ttftMs?: number;
    readonly generationMs?: number;
    readonly tokens?: number;
    readonly toolCalls?: number;
}
export interface BlockedInterval {
    readonly fromMs: number;
    readonly toMs: number;
}
export interface InterruptionMetrics {
    readonly retries: number;
    readonly recoveries: number;
    readonly requeues: number;
    readonly retryMs: number;
    readonly recoveryMs: number;
    readonly requeueMs: number;
    readonly totalMs: number;
}
export interface RunMetricsSnapshot {
    readonly runId: string;
    readonly workflowType: string;
    readonly workload: WorkloadKind;
    readonly requestId?: string;
    readonly sessionId?: string;
    readonly processId?: number;
    readonly requestAt: number;
    readonly milestones: Readonly<Partial<Record<TimelinePhase, number>>>;
    readonly attempts: Readonly<Partial<Record<TimelinePhase, number>>>;
    readonly phaseDurationsMs: Readonly<Partial<Record<TimelinePhase, number>>>;
    readonly completed: boolean;
    readonly triggerToActionableResultMs?: number;
    readonly blockedIntervals: readonly BlockedInterval[];
    readonly providerQueueMs: number;
    readonly providerTtftMs: number;
    readonly providerGenerationMs: number;
    readonly providerMs: number;
    readonly engineMs?: number;
    readonly tokens: number;
    readonly toolCalls: number;
    readonly interruptions: InterruptionMetrics;
    readonly cacheHits: number;
    readonly cacheMisses: number;
    readonly singleFlightJoins: number;
}
export interface ProviderMetricsSummary {
    readonly queueMs: PercentileSummary;
    readonly ttftMs: PercentileSummary;
    readonly generationMs: PercentileSummary;
    readonly totalMs: PercentileSummary;
    readonly tokens: {
        readonly total: number;
        readonly average: number;
        readonly max: number;
    };
    readonly toolCalls: {
        readonly total: number;
        readonly average: number;
        readonly max: number;
    };
}
export interface CacheMetricsSummary {
    readonly hits: number;
    readonly misses: number;
    readonly hitRatio: number;
    readonly singleFlightJoins: number;
}
export interface WorkloadMetricsSummary {
    readonly runCount: number;
    readonly completedRuns: number;
    readonly phases: Readonly<Record<TimelinePhase, PercentileSummary>>;
    readonly triggerToActionableResult: PercentileSummary;
    readonly engineOverheadMs: PercentileSummary;
    readonly providerMs: PercentileSummary;
}
export interface WorkflowTypeMetricsSummary {
    readonly runCount: number;
    readonly completedRuns: number;
    readonly triggerToActionableResult: PercentileSummary;
}
export interface ExecutionMetricsReport {
    readonly runCount: number;
    readonly completedRuns: number;
    readonly runs: readonly RunMetricsSnapshot[];
    readonly phases: Readonly<Record<TimelinePhase, PercentileSummary>>;
    readonly triggerToActionableResult: PercentileSummary;
    readonly engineOverheadMs: PercentileSummary;
    readonly sdlcBlockedMs: number;
    readonly provider: ProviderMetricsSummary;
    readonly interruptions: InterruptionMetrics;
    readonly cache: CacheMetricsSummary;
    readonly byWorkflowType: Readonly<Record<string, WorkflowTypeMetricsSummary>>;
    readonly byWorkload: Readonly<Record<WorkloadKind, WorkloadMetricsSummary>>;
}
export interface SloAttribution {
    readonly metric: string;
    readonly phase?: TimelinePhase;
    readonly engineMs?: number;
    readonly providerMs?: number;
    readonly queueMs?: number;
    readonly ttftMs?: number;
    readonly generationMs?: number;
    readonly dominantPhase?: TimelinePhase;
    readonly dominantPhaseMs?: number;
}
export interface SloCheck {
    readonly id: string;
    readonly group: 'engine' | 'full-run';
    readonly label: string;
    readonly metric: string;
    readonly workload?: WorkloadKind;
    readonly workflowType?: string;
    readonly budgetSource?: 'workflow' | 'generic';
    readonly observed: PercentileSummary;
    readonly budget: SloBudget;
    readonly pass: boolean;
    readonly excessMs: number;
    readonly attribution: SloAttribution;
    readonly message: string;
}
export interface SloEvaluation {
    readonly pass: boolean;
    readonly checks: readonly SloCheck[];
    readonly failures: readonly SloCheck[];
    readonly failureMessages: readonly string[];
}
export declare function unionDurationMs(intervals: readonly BlockedInterval[]): number;
export declare function summarizeRuns(runs: readonly RunMetricsSnapshot[]): ExecutionMetricsReport;
/** Bounded in-memory execution metrics recorder. It never performs I/O. */
export declare class ExecutionMetrics {
    private readonly now;
    private readonly runMap;
    private cacheHits;
    private cacheMisses;
    private singleFlightJoins;
    constructor(options?: {
        readonly now?: () => number;
    });
    beginRun(start: ExecutionRunStart): void;
    /**
     * Marks a milestone. Re-marking a phase (re-preparation/retry) advances it
     * monotonically and counts an attempt; `requestAt` is never moved.
     */
    mark(runId: string, phase: TimelinePhase, at?: number): void;
    recordProvider(runId: string, sample?: ProviderSample): void;
    recordInterruption(runId: string, kind: InterruptionKind, durationMs?: number): void;
    recordCacheHit(runId?: string): void;
    recordCacheMiss(runId?: string): void;
    recordSingleFlightJoin(runId?: string): void;
    recordBlockedSpan(runId: string, fromMs: number, toMs: number): void;
    runs(): readonly RunMetricsSnapshot[];
    runMetrics(runId: string): RunMetricsSnapshot | undefined;
    triggerToActionableResult(runId: string): number | undefined;
    sdlcBlockedMs(runId?: string): number;
    report(): ExecutionMetricsReport;
    clear(): void;
    private requireRun;
}
export declare function evaluateSlo(report: ExecutionMetricsReport): SloEvaluation;
export interface PerformanceBaselineReport {
    readonly schemaVersion?: number;
    readonly intervals?: Readonly<Record<string, Readonly<Record<string, unknown>>>>;
    readonly integrity?: Readonly<Record<string, number>>;
    readonly slo?: {
        readonly pass?: boolean;
        readonly failures?: readonly string[];
    };
}
export type PerformanceReportInput = PerformanceBaselineReport | string;
export interface RegressionOptions {
    /** Allowed relative growth over the baseline percentile (default 5%). */
    readonly relativeTolerance?: number;
    /** Small absolute-noise allowance on top of the relative tolerance (default 1 ms). */
    readonly absoluteToleranceMs?: number;
}
export interface RegressionFinding {
    readonly path: string;
    readonly metric: string;
    readonly baselineMs?: number;
    readonly candidateMs?: number;
    readonly deltaMs?: number;
    readonly deltaPct?: number;
    readonly reason: string;
    readonly message: string;
}
export interface RegressionComparison {
    readonly pass: boolean;
    readonly comparedMetrics: number;
    readonly regressions: readonly RegressionFinding[];
    readonly failureMessages: readonly string[];
    readonly failMessage: string;
}
export declare const PERFORMANCE_INTEGRITY_COUNTERS: readonly ["missingTriggers", "duplicateTriggers", "partialSnapshots", "lostEvidence", "weakenedReviews"];
export type PerformanceIntegrityCounter = (typeof PERFORMANCE_INTEGRITY_COUNTERS)[number];
export declare function comparePerformanceReports(baselineInput: PerformanceReportInput, candidateInput: PerformanceReportInput, options?: RegressionOptions): RegressionComparison;
