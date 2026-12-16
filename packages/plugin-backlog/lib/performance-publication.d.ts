import type { BacklogConfig } from './config.js';
import { type Baseline, type Candidate, type CandidateEntry, type FindingType, type Ranking, type ResourceImpact, type SupportedRange } from './performance-contract.js';
import { type RankedMeasurementGap } from './performance-ranking.js';
/**
 * Performance publication decisions: canonical identity and titles, the frozen
 * intent guard, existing-work reconciliation, optimization-first selection,
 * the ordered public body contract, recurrence comments, and private follow-up
 * verification. The shared publisher remains free of performance ranking logic.
 */
export declare const OPTIMIZE_TITLE_PREFIX = "[Performance][Optimize] ";
export declare const MEASURE_TITLE_PREFIX = "[Performance][Measure] ";
/** Collapse whitespace and lowercase one identity part. */
export declare function normalizeIdentityPart(value: string): string;
/** Collapse display whitespace without changing its case. */
export declare function collapseWhitespace(value: string): string;
/** Stable identity from finding type, component, and normalized mechanism or missing measurement. */
export declare function canonicalFindingIdentity(input: {
    readonly type: FindingType;
    readonly component: string;
    readonly mechanism?: string;
    readonly missingMeasurement?: string;
}): string;
/** Canonical title of both finding types; dates, counts, ranks, and versions never enter it. */
export declare function canonicalTitleFor(input: {
    readonly type: FindingType;
    readonly component: string;
    readonly mechanism?: string;
    readonly missingMeasurement?: string;
}): string;
/** The shared publisher fingerprint of one performance title. */
export declare function performanceFingerprint(title: string): string;
/** SHA-256 hex digest of one text. */
export declare function digestText(value: string): string;
/** Digest of the exact body text passed to the publisher (before its hidden marker). */
export declare function publicationBodyDigest(body: string): string;
/** Canonical metadata string of one publication intent (session run ids stay outside it). */
export declare function publicationMetadata(input: {
    readonly jobId?: string;
    readonly title: string;
    readonly labels?: readonly string[];
    readonly occurrence: string;
}): string;
/** Digest of the frozen metadata: job, canonical title, draft labels, occurrence. */
export declare function publicationMetadataDigest(input: {
    readonly jobId?: string;
    readonly title: string;
    readonly labels?: readonly string[];
    readonly occurrence: string;
}): string;
export declare function publicationDigests(input: {
    readonly title: string;
    readonly body: string;
    readonly labels?: readonly string[];
    readonly occurrence: string;
    readonly jobId?: string;
}): {
    readonly bodyDigest: string;
    readonly metadataDigest: string;
};
export interface PerformancePublishGuardInput {
    readonly root: string;
    readonly config: BacklogConfig;
    readonly jobId: string;
    readonly title: string;
    readonly body: string;
    readonly labels?: readonly string[];
    readonly occurrence?: string;
    readonly runId?: string;
    readonly logicalRunId?: string;
    readonly callerSessionId?: string;
    readonly now?: number;
}
/** The stored label order of the unique matching pending intent, when present. */
export declare function performanceFrozenLabels(input: PerformancePublishGuardInput): Promise<readonly string[] | undefined>;
/** The shared approval-label collision remedy for the enabled performance job. */
export declare function performanceLabelConflict(config: BacklogConfig): string | undefined;
/**
 * Refuse a performance publication that does not match a pending frozen intent.
 * Other jobs pass through untouched. The check reads only the private journal,
 * before any token or GitHub call, and returns one reason string on refusal.
 */
/** Whether draft labels can be published by the enabled performance job under this config. */
export declare function performanceDraftLabelsConflict(config: BacklogConfig, rawLabels: readonly string[]): string | undefined;
export declare function performancePublishGuard(input: PerformancePublishGuardInput): Promise<string | undefined>;
/** Refuse an actual publisher operation that contradicts the frozen intent kind. */
export declare function performanceOperationGuard(input: PerformancePublishGuardInput & {
    readonly operation: string;
    readonly issue?: number;
}): Promise<string | undefined>;
export interface ExistingIssue {
    readonly number: number;
    readonly title: string;
    readonly body?: string;
    readonly author?: string;
    readonly appAuthor?: boolean;
    readonly state?: 'OPEN' | 'CLOSED';
    readonly labels?: readonly string[];
    readonly type?: FindingType;
    readonly interval?: string;
    readonly acceptance?: readonly string[];
    readonly association?: 'certain' | 'uncertain';
    readonly url?: string;
}
export interface ExistingChange {
    readonly name: string;
    readonly type?: FindingType;
    readonly component?: string;
    readonly mechanism?: string;
    readonly interval?: string;
    readonly coverage: 'full' | 'partial';
    readonly association?: 'certain' | 'uncertain';
    readonly acceptance?: readonly string[];
    readonly remainder?: {
        readonly mechanism: string;
        readonly acceptance: readonly string[];
        readonly verified: boolean;
        /** Confirmed observed cost of the remainder measurement itself. */
        readonly exposureMs?: number;
        readonly knownDurationsMs?: number;
        readonly blockedDecision?: string;
        readonly checkedSources?: readonly string[];
    };
}
export interface ExistingPullRequest {
    readonly number: number;
    readonly title: string;
    readonly body?: string;
    readonly type?: FindingType;
    readonly component?: string;
    readonly mechanism?: string;
    readonly interval?: string;
    readonly acceptance?: readonly string[];
    readonly association?: 'certain' | 'uncertain';
}
export interface ExistingPrivateRecord {
    readonly id: string;
    readonly type?: FindingType;
    readonly component: string;
    readonly mechanism: string;
    readonly interval?: string;
    readonly acceptance?: readonly string[];
    readonly coverage?: 'full' | 'partial';
    readonly issue?: number;
    readonly association?: 'certain' | 'uncertain';
    readonly remainder?: {
        readonly mechanism: string;
        readonly acceptance: readonly string[];
        readonly verified: boolean;
        /** Confirmed observed cost of the remainder measurement itself. */
        readonly exposureMs?: number;
        readonly knownDurationsMs?: number;
        readonly blockedDecision?: string;
        readonly checkedSources?: readonly string[];
    };
}
export interface ExistingWork {
    readonly issues?: readonly ExistingIssue[];
    readonly activeChanges?: readonly ExistingChange[];
    readonly pullRequests?: readonly ExistingPullRequest[];
    readonly privateRecords?: readonly ExistingPrivateRecord[];
    readonly appLogin?: string;
}
export type ReconciliationStatus = 'eligible' | 'covered' | 'uncovered-remainder' | 'foreign-equivalent' | 'uncertain';
export interface ReconciliationResult {
    readonly candidateId: string;
    readonly identity: string;
    readonly status: ReconciliationStatus;
    readonly action: 'create' | 'comment' | 'reopen' | 'none';
    readonly canonicalIssue?: number;
    readonly canonicalTitle?: string;
    readonly canonicalFingerprint?: string;
    readonly relatedMeasurementIssue?: number;
    readonly coverage: 'full' | 'partial' | 'none';
    readonly reason: string;
    readonly references: readonly string[];
    readonly uncoveredRemainder?: {
        readonly mechanism: string;
        readonly acceptance: readonly string[];
        readonly exposureMs?: number;
        readonly knownDurationsMs?: number;
        readonly blockedDecision?: string;
        readonly checkedSources?: readonly string[];
    };
}
/**
 * Reconcile one candidate with existing issues, active changes, pull requests,
 * and private records by type, component, interval, mechanism, and acceptance
 * criteria. Full coverage suppresses a duplicate; a proven uncovered remainder
 * stays eligible.
 */
export declare function reconcilePerformanceCandidate(candidate: Candidate, existing: ExistingWork): ReconciliationResult;
export interface PublicationSelection {
    readonly outcome: 'optimization' | 'measurement-gap' | 'quiet';
    readonly type?: FindingType;
    readonly candidateId?: string;
    readonly title?: string;
    readonly fingerprint?: string;
    readonly identity?: string;
    readonly action?: 'create' | 'comment' | 'reopen';
    readonly canonicalIssue?: number;
    readonly relatedMeasurementIssue?: number;
    readonly rank?: number;
    readonly totalRanked?: number;
    readonly gapRank?: number;
    readonly reason: string;
    readonly references: readonly string[];
    readonly candidate?: Candidate;
    readonly gap?: RankedMeasurementGap;
    readonly missingMeasurement?: string;
    readonly mechanism?: string;
    readonly acceptance?: readonly string[];
    readonly exposureMs?: number;
}
/**
 * Select the highest-ranked eligible verified optimization, otherwise the
 * highest-exposure qualifying measurement gap, otherwise quiet. Actual ranks
 * are preserved when an earlier candidate has no eligible public action.
 */
export declare function selectPerformanceFinding(input: {
    readonly ranking: Ranking;
    readonly entries: readonly CandidateEntry[];
    readonly reconciliations: readonly ReconciliationResult[];
}): PublicationSelection;
export interface PerformanceFindingBodyInput {
    readonly type: FindingType;
    readonly impact: {
        readonly ownerConfirmed?: SupportedRange;
        readonly ownerEstimated?: SupportedRange;
        readonly engineeringMsPerDay?: number;
        readonly resources?: readonly {
            readonly unit: string;
            readonly saving: string | number;
        }[];
        readonly rank?: number;
        readonly totalRanked?: number;
        readonly quality?: string;
        readonly causeConfidence?: string;
    };
    readonly selection: {
        readonly rationale: string;
        readonly candidates: readonly {
            readonly label: string;
            readonly summary: string;
            readonly impact: string;
        }[];
    };
    readonly evidence: {
        readonly window: {
            readonly from: string;
            readonly to: string;
            readonly label: string;
        };
        readonly mode: string;
        readonly occurrences?: number;
        readonly independentSamples?: number;
        readonly coverage?: string;
        readonly baseline?: string;
        readonly baselineSource?: string;
        readonly formula?: string;
        readonly substitution?: string;
        readonly observedExposure?: string;
        readonly limitations?: readonly string[];
    };
    readonly cause: string;
    readonly direction: string;
    readonly acceptance: readonly string[];
    readonly guardrails: readonly string[];
    readonly related?: {
        readonly issues?: readonly number[];
        readonly activeChanges?: readonly string[];
        readonly measurementIssue?: number;
    };
}
/** Format the ordered eight-section public body contract for either finding type. */
export declare function formatPerformanceBody(input: PerformanceFindingBodyInput): string;
export interface RecurrenceCommentInput {
    readonly type: FindingType;
    readonly metrics: readonly {
        readonly label: string;
        readonly previous?: string | number;
        readonly current?: string | number;
        readonly delta?: string | number;
    }[];
    readonly affectedTasks: {
        readonly previous?: number;
        readonly current?: number;
        readonly delta?: number;
    };
    readonly note?: string;
}
/** Format a recurrence comment preserving the public section order with deltas. */
export declare function formatRecurrenceComment(input: RecurrenceCommentInput): string;
export interface FollowUpTarget {
    readonly candidateId: string;
    readonly baselineMs: number;
    readonly targetMs: number;
    readonly resources?: readonly ResourceImpact[];
    readonly acceptance?: readonly string[];
}
export interface FollowUpObservation {
    readonly windowFrom?: number;
    readonly windowTo?: number;
    readonly comparable: boolean;
    readonly inactive?: boolean;
    readonly observedMs?: number;
    readonly samples: number;
    readonly resources?: readonly ResourceImpact[];
}
export interface FollowUpVerification {
    readonly status: 'improved' | 'missed-target' | 'pending' | 'regressed';
    readonly improvementMs?: number;
    readonly remainingLossMs?: number;
    readonly reason: string;
    readonly stopRecurrence: boolean;
    readonly autoClose: false;
    readonly ownerApproval: false;
}
export declare function verifyFollowUp(target: FollowUpTarget, observation: FollowUpObservation): FollowUpVerification;
/** Acceptance criteria derived from a measurement gap; bounded, checkable statements. */
export declare function gapAcceptance(gap: {
    readonly acceptance: readonly string[];
    readonly missingMeasurement: string;
}): readonly string[];
/** Baseline duration in one comparable observation; undefined when no baseline exists. */
export declare function baselineDurationOf(baseline: Baseline | undefined): number | undefined;
