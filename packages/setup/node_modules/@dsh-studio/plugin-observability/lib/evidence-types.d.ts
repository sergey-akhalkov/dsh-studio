/**
 * Neutral, read-only evidence contracts shared by internal consumers.
 * Nothing in this file carries message text, tool arguments, machine paths in
 * responses, credentials, or commercial terms.
 */
import type { Row } from './rows.js';
import type { DetailedScorecard } from './scorecards.js';
/** A value preserved as absent, invalid, or explicitly measured. */
export type Observed<T> = {
    readonly status: 'absent';
} | {
    readonly status: 'invalid';
    readonly reason: string;
} | {
    readonly status: 'value';
    readonly value: T;
};
export declare function observedAbsent<T>(): Observed<T>;
export declare function observedInvalid<T>(reason: string): Observed<T>;
export declare function observedValue<T>(value: T): Observed<T>;
/** Whether an observation carries a usable value. */
export declare function isObserved<T>(value: Observed<T>): value is {
    readonly status: 'value';
    readonly value: T;
};
export declare const USAGE_COMPONENTS: readonly ["inputTokens", "cacheReadTokens", "cacheWriteTokens", "outputTokens"];
export type UsageComponent = (typeof USAGE_COMPONENTS)[number];
/** Original usage presence and validity before the report's zero normalization. */
export interface RecordedUsage {
    readonly present: boolean;
    readonly inputTokens: Observed<number>;
    readonly cacheReadTokens: Observed<number>;
    readonly cacheWriteTokens: Observed<number>;
    readonly outputTokens: Observed<number>;
    readonly totalTokens: Observed<number>;
    /** True when all four component values are present and the total agrees with their sum. */
    readonly totalConsistent?: boolean;
}
/** The assistant message's own execution route, never the title-generation route. */
export interface ExecutionRoute {
    readonly provider: Observed<string>;
    readonly model: Observed<string>;
    /** A configured sentinel such as `codex-default` is not an effective model. */
    readonly sentinel: boolean;
    readonly resolved: boolean;
}
export type AttemptUsageKind = 'independent-delta' | 'cumulative' | 'already-represented' | 'ambiguous';
/** One structured attempt-usage observation without any stream content. */
export interface AttemptUsageObservation {
    readonly id: string;
    readonly sessionId: string;
    readonly seq: number;
    readonly time: number;
    readonly kind: AttemptUsageKind;
    /** Producer attempt identity when the event records one; never message content. */
    readonly attemptId?: string;
    readonly usage?: RecordedUsage;
    /** For a represented observation, the committed assistant record it duplicates. */
    readonly representedBySeq?: number;
    readonly reason?: string;
}
/** One checkpoint observed at a cutoff, preserving done/continue and verification count. */
export interface EvidenceCheckpoint {
    readonly at: number;
    readonly outcome: 'done' | 'continue';
    readonly verifiedCount: number;
}
/** One episode's work and outcome at an explicit observation cutoff. */
export interface EvidenceEpisode {
    readonly id: string;
    readonly sessionId: string;
    readonly start: number;
    readonly end: number;
    readonly activeMs: number;
    readonly steps: number;
    readonly toolCalls: number;
    readonly outcome: string;
    readonly verified: boolean;
    readonly verifiedResult: boolean;
    readonly checkpoints: readonly EvidenceCheckpoint[];
    readonly humanMessages: number;
    readonly failures: number;
    readonly children: readonly string[];
    readonly usage: RecordedUsageTotals;
}
/** Presence-aware totals of the four recorded usage components. */
export interface RecordedUsageTotals {
    readonly inputTokens: number;
    readonly cacheReadTokens: number;
    readonly cacheWriteTokens: number;
    readonly outputTokens: number;
    readonly totalTokens: number;
    readonly messages: number;
    readonly messagesWithUsage: number;
    readonly completeMessages: number;
}
/** One assistant message's recorded usage at its own event time. */
export interface RouteConsumption {
    readonly time: number;
    readonly usage: RecordedUsage;
}
export interface RouteUsage {
    readonly provider?: string;
    readonly model?: string;
    readonly resolved: boolean;
    readonly usage: RecordedUsageTotals;
    readonly attempts: number;
    /** Per-message consumption, so tariffs resolve at each message's own time. */
    readonly consumption?: readonly RouteConsumption[];
}
export interface AttemptUsageSummary {
    readonly attributed: RecordedUsageTotals;
    readonly unresolved: RecordedUsageTotals;
    readonly independentDeltas: number;
    readonly cumulativeSnapshots: number;
    readonly alreadyRepresented: number;
    readonly ambiguous: number;
}
export interface EvidenceCoverage {
    readonly steps: number;
    readonly stepsWithUsage: number;
    readonly messages: number;
    readonly messagesWithUsage: number;
    readonly stepCoverage: number;
    readonly messageCoverage: number;
    readonly componentCoverage: number;
    readonly routeCoverage: number;
    readonly attemptCoverage: number;
    readonly outcomeCoverage: number;
    readonly coverage: number;
}
export interface ProjectPopulation {
    /** Normalized absolute project root. */
    readonly root: string;
    readonly from: number;
    readonly to: number;
    /** Only a confirmed research binding may supply an include set. */
    readonly include?: readonly string[];
    /** Exclusions can only narrow the authorized population. */
    readonly exclude?: readonly string[];
    readonly kind?: 'workload' | 'research';
}
export interface ProjectUsageEpisode extends EvidenceEpisode {
    readonly durationMs: number;
    readonly finalOutcome: string;
    readonly finalVerified: boolean;
    readonly finalVerifiedResult: boolean;
}
export interface UnlinkedChildEvidence {
    readonly sessionId: string;
    readonly parentSession: string;
    readonly usage: RecordedUsageTotals;
    readonly attempts: readonly AttemptUsageObservation[];
}
/** A bounded percentile set; an empty sample reports only `n`. */
export interface EvidenceDistribution {
    readonly n: number;
    readonly p50?: number;
    readonly p90?: number;
    readonly p95?: number;
}
/** Full-cohort outcome aggregates computed before the episode detail cap. */
export interface EvidenceOutcomeSummary {
    readonly completed: number;
    readonly verified: number;
    readonly verifiedResult: number;
    readonly unverifiedCompleted: number;
    readonly failed: number;
    readonly cut: number;
    readonly blocked: number;
    readonly other: number;
    readonly open: number;
    readonly total: number;
    /** Episodes contributing in-window work but starting outside the window. */
    readonly outsideWindow: number;
    readonly activeMinutes: EvidenceDistribution;
    readonly durationMinutes: EvidenceDistribution;
    readonly tokensPerEpisode: EvidenceDistribution;
}
/** Attributed in-window consumption of episodes whose start lies in the window. */
export interface EvidenceCohortUsage {
    readonly usage: RecordedUsageTotals;
    readonly routes: readonly RouteUsage[];
    readonly attempts: AttemptUsageSummary;
    /** Complete component usage over start-time eligible assistant messages. */
    readonly componentCoverage: number;
}
/** The aggregate project-scoped usage evidence consumed by internal tools. */
export interface ProjectUsageEvidence {
    readonly root: string;
    readonly window: {
        readonly from: number;
        readonly to: number;
    };
    readonly population: ProjectPopulation;
    readonly sessions: number;
    readonly excluded: number;
    readonly unlinkedChildren: number;
    readonly episodes: readonly ProjectUsageEpisode[];
    readonly omittedEpisodes: number;
    readonly usage: {
        readonly attributed: RecordedUsageTotals;
        readonly own: RecordedUsageTotals;
        readonly children: RecordedUsageTotals;
        readonly outsideEpisodes: RecordedUsageTotals;
        readonly unlinked: RecordedUsageTotals;
        readonly attempts: AttemptUsageSummary;
    };
    readonly routes: readonly RouteUsage[];
    /** Bounded matched scorecard comparisons computed over the full window cohort. */
    readonly comparisons?: readonly DetailedScorecard[];
    readonly omittedComparisons?: number;
    /** Full-cohort outcome aggregates independent of the bounded episode detail list. */
    readonly outcomes?: EvidenceOutcomeSummary;
    /** Start-time eligible cohort consumption, separated from event-time window totals. */
    readonly cohort?: EvidenceCohortUsage;
    readonly attempts: readonly AttemptUsageObservation[];
    readonly unlinked: readonly UnlinkedChildEvidence[];
    readonly outsideEpisodes: readonly {
        readonly sessionId: string;
        readonly usage: RecordedUsageTotals;
    }[];
    readonly coverage: EvidenceCoverage;
    readonly sessionsWithUsage: number;
}
/** Query for the neutral project-scoped usage evidence. */
export interface ProjectUsageQuery extends ProjectPopulation {
    readonly idleGapMinutes?: number;
    readonly cache?: unknown;
    readonly concurrency?: number;
    /** Optional configured signal rows; the Host service supplies its own config. */
    readonly rows?: readonly Row[];
    readonly minEpisodes?: number;
}
export type ProjectUsageResult = {
    readonly ok: true;
    readonly evidence: ProjectUsageEvidence;
} | {
    readonly ok: false;
    readonly reason: 'invalid root' | 'unrelated root' | 'invalid window' | 'invalid population' | 'unreadable source';
    readonly remedy: string;
};
/** The optional read-only observability service shared by independent jobs. */
export interface ObservabilityEvidenceService {
    collectProjectEvidence(query: {
        readonly root: string;
        readonly from: number;
        readonly to: number;
        readonly exclude?: readonly string[];
    }): Promise<{
        readonly ok: true;
        readonly evidence: unknown;
    } | {
        readonly ok: false;
        readonly reason: string;
        readonly remedy: string;
    }>;
    collectProjectUsageEvidence(query: ProjectUsageQuery): Promise<ProjectUsageResult>;
}
