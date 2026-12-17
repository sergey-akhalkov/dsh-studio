/**
 * Delivery measurements (D15). Every duration is recorded by phase, every
 * assessment is charged once to timer or event work, missing usage stays
 * visible as unknown, and avoidable idle capacity is counted only while
 * compatible authorized work is ready and capacity is usable.
 */
export type MetricPhase = 'decision' | 'preparation' | 'provider_startup' | 'assessment' | 'review_admission' | 'review_startup' | 'lead_return' | 'integration_wait' | 'discovery' | 'delivery';
export interface DurationSummary {
    readonly count: number;
    readonly minMs: number | null;
    readonly maxMs: number | null;
    readonly meanMs: number | null;
    readonly p95Ms: number | null;
    readonly totalMs: number;
}
export interface DurationSampleInput {
    /** Optional stable id; a repeated id is not charged twice. */
    readonly id?: string;
    readonly from: number;
    readonly to: number;
}
export interface AssessmentTriggerSample {
    readonly triggerId: string;
    /** The execution trigger kind; `progress_expiry` is the quiet timer. */
    readonly kind: string;
    readonly observedAt: number;
}
export interface AssessmentUsageAttempt {
    readonly attempt?: number;
    readonly inputTokens?: number | null;
    readonly outputTokens?: number | null;
    readonly retry?: boolean;
}
export interface AssessmentSplitOutcome {
    readonly id: string;
    readonly validated: boolean;
    /** Only a validated split that reaches overlapping execution is useful. */
    readonly reachedOverlappingExecution: boolean;
    readonly cause?: string;
}
export interface AssessmentMetricInput {
    readonly assessmentId: string;
    readonly executionId?: string;
    readonly workspace?: string;
    readonly triggers: readonly AssessmentTriggerSample[];
    readonly validatedAt: number;
    readonly route: string;
    readonly cause?: string;
    readonly validated?: boolean;
    readonly attempts?: number;
    readonly retries?: number;
    readonly usage?: readonly AssessmentUsageAttempt[];
    readonly inputTokens?: number | null;
    readonly outputTokens?: number | null;
    readonly examined: number;
    readonly outstanding: number;
    readonly splits?: readonly AssessmentSplitOutcome[];
}
export interface IdleCapacityInput {
    readonly id: string;
    readonly from: number;
    readonly to: number;
    /** Compatible writing slots available and usable for additional authorized work. */
    readonly unusedCompatibleSlots: number;
    /** Additional authorized lanes that are ready and compatible with those slots. */
    readonly additionalAuthorizedReadyWork: number;
}
export interface DriftSample {
    readonly at: number;
    readonly activeWriters: number;
    /** Independent authorized work remains runnable at this observation. */
    readonly independentRunnable: number;
}
export interface DriftMeasurement {
    readonly overlapped: boolean;
    readonly driftDetected: boolean;
    /** First writer overlap to the first drop to at most one writer with runnable work. */
    readonly driftMs: number | null;
    /** Time from the drop to restored writer overlap; null when not restored. */
    readonly restoredOverlapMs: number | null;
    readonly overlapStartedAt: number | null;
    readonly driftStartedAt: number | null;
    readonly restoredAt: number | null;
    readonly activeOverlapMs: number;
}
export interface BucketCost {
    readonly assessments: number;
    readonly attempts: number;
    readonly retries: number;
    readonly inputTokens: number;
    readonly outputTokens: number;
    readonly totalTokens: number;
    readonly unknownUsageAssessments: number;
    readonly routes: Readonly<Record<string, number>>;
}
export interface AssessmentMetrics {
    readonly triggerCounts: {
        readonly timer: number;
        readonly event: number;
    };
    readonly mixedCaptures: number;
    readonly latency: DurationSummary;
    readonly coverage: {
        readonly examined: number;
        readonly outstanding: number;
        readonly ratio: number | null;
    };
    readonly buckets: {
        readonly timer: BucketCost;
        readonly events: BucketCost;
    };
    readonly byCause: Readonly<Record<string, BucketCost>>;
    readonly routes: Readonly<Record<string, number>>;
    readonly attempts: number;
    readonly retries: number;
    readonly inputTokens: number;
    readonly outputTokens: number;
    readonly totalTokens: number;
    readonly unknownUsageAssessments: number;
    readonly proposedSplits: number;
    readonly usefulSplits: number;
    readonly yieldPer1000Tokens: number | null;
    readonly yieldByCause: Readonly<Record<string, number | null>>;
}
export interface IdleCapacityMetrics {
    readonly avoidableSlotSeconds: number;
    readonly intervals: number;
}
export interface DriftMetrics {
    readonly runs: number;
    readonly overlappedRuns: number;
    readonly driftedRuns: number;
    readonly runsWithoutDrift: number;
    readonly totalDriftMs: number;
    readonly totalRestoredOverlapMs: number;
    readonly measurements: readonly (DriftMeasurement & {
        readonly runId: string;
    })[];
}
export interface MetricsSnapshot {
    readonly durations: Readonly<Partial<Record<MetricPhase, DurationSummary>>>;
    readonly assessments: AssessmentMetrics;
    readonly idle: IdleCapacityMetrics;
    readonly drift: DriftMetrics;
    readonly deliveryMs: number | null;
    readonly overhead: Readonly<Record<string, number>>;
}
/**
 * Avoidable slot-seconds: compatible unused writing slots multiplied by time
 * while additional authorized ready work can use them. A genuine dependency
 * wait has no ready work and a verified capacity wait has no usable slot, so
 * both contribute zero.
 */
export declare function avoidableSlotSeconds(durationMs: number, unusedCompatibleSlots: number, additionalAuthorizedReadyWork: number): number;
/**
 * Measure a run's overlap drift: active time from the first writer overlap to
 * the first drop to at most one writer while independent work remains runnable,
 * then the time until overlap is restored. Runs that never drift are reported
 * separately.
 */
export declare function measureDrift(samples: readonly DriftSample[]): DriftMeasurement;
/** Accumulates delivery measurements without double-charging repeated ids. */
export declare class ExecutionMetrics {
    private readonly usageByExecution;
    private readonly durationSamples;
    private readonly seenAssessments;
    private readonly seenTriggerIds;
    private readonly seenIdleIds;
    private readonly seenSplits;
    private readonly seenDriftRuns;
    private readonly buckets;
    private readonly byCause;
    private readonly routes;
    private readonly usefulSplitsByCause;
    private readonly tokensByCause;
    private readonly unknownUsageByCause;
    private triggerCounts;
    private mixedCaptures;
    private assessmentLatencies;
    private examined;
    private outstanding;
    private attempts;
    private retries;
    private inputTokens;
    private outputTokens;
    private unknownUsageAssessments;
    private proposedSplits;
    private usefulSplits;
    private avoidableSlotSecondsTotal;
    private idleIntervals;
    private readonly overhead;
    private delivery;
    recordDuration(phase: MetricPhase, input: DurationSampleInput): boolean;
    recordIdleInterval(input: IdleCapacityInput): number;
    recordAssessment(input: AssessmentMetricInput): boolean;
    recordDrift(runId: string, samples: readonly DriftSample[]): DriftMeasurement;
    usageFor(executionId: string): {
        readonly timer: {
            readonly runs: number;
            readonly inputTokens: number;
            readonly outputTokens: number;
            readonly unknown: boolean;
        };
        readonly events: {
            readonly runs: number;
            readonly inputTokens: number;
            readonly outputTokens: number;
            readonly unknown: boolean;
        };
        readonly unknown: boolean;
    } | undefined;
    recordOverhead(kind: string, amount: number): void;
    recordDelivery(intakeAt: number, completedAt: number): void;
    snapshot(): MetricsSnapshot;
}
