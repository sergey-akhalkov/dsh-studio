import type { AuthorizationRecord, BottleneckRecord, SessionReviewAction, SessionReviewActionKind, SessionReviewBottleneck, SessionReviewDelivery, SessionReviewFinding, SessionReviewRemedyOutcome } from './contracts.js';
/**
 * Outcome-based bottleneck assessment (D11). The scheduler calls
 * `assessBottlenecks` for every mandatory milestone with the current findings
 * and remedy outcomes. The function is stateless: cause identity and age come
 * from the previous records, and an auxiliary investigation is deduplicated
 * only inside the assessment that requested it.
 */
export type BottleneckKind = 'under_decomposition' | 'unnecessary_dependency' | 'idle_capacity' | 'stalled_assignment' | 'shared_resource_contention' | 'missing_lead_participation' | 'delayed_review' | 'integration_congestion' | 'capacity_saturation' | 'owner_decision' | 'other';
export type BottleneckStatus = 'open' | 'productive' | 'stalled' | 'owner_decision';
export interface BottleneckProgress {
    readonly at: number;
    /** Verified progress evidence, e.g. committed work, ticks, progress note or report. */
    readonly evidence: string;
}
export interface BottleneckFinding {
    /** Stable cause identity within the execution; repeated findings keep its age. */
    readonly cause: string;
    readonly kind?: BottleneckKind;
    readonly affectedLanes: readonly string[];
    readonly owner: string;
    readonly expectedReleaseCondition: string;
    /** The expected release condition has been observed; the cause closes. */
    readonly releaseObserved?: boolean;
    /** Newly confirmed progress. Elapsed time or unchanged headings are not progress. */
    readonly progress?: BottleneckProgress;
    /** Explicit verified stall evidence; time alone never establishes a stall. */
    readonly stalled?: boolean;
    /** Remedy the Host is about to initiate for this cause. */
    readonly proposedRemedy?: string;
    readonly nextReviewAt?: number;
    /** Owner decision waits stay open without an automatic remedy route. */
    readonly requiresOwnerDecision?: boolean;
}
export interface BottleneckRemedyOutcome {
    readonly bottleneckId: string;
    readonly remedy: string;
    readonly outcome: 'effective' | 'ineffective' | 'pending';
    readonly observedAt: number;
    readonly evidence?: string;
}
export interface BottleneckInvestigation {
    /** Deduplication key, bounded to one assessment. */
    readonly key: string;
    readonly kind?: string;
    readonly target?: string;
}
export interface BottleneckAssessmentInput {
    readonly assessmentId: string;
    readonly executionId: string;
    readonly now: number;
    /** Default next reconsideration delay. */
    readonly reviewIntervalMs?: number;
    readonly findings: readonly BottleneckFinding[];
    readonly previous?: readonly BottleneckRecord[];
    readonly remedyOutcomes?: readonly BottleneckRemedyOutcome[];
    readonly investigations?: readonly BottleneckInvestigation[];
    /** Upper bound on auxiliary investigations per assessment. */
    readonly maxInvestigations?: number;
}
/** A bottleneck record plus its derived assessment state. */
export interface AssessedBottleneck extends BottleneckRecord {
    readonly kind: BottleneckKind;
    readonly status: BottleneckStatus;
    readonly ageMs: number;
    readonly progressConfirmed: boolean;
    readonly stalled: boolean;
    readonly ownerDecision: boolean;
    readonly routeChangeRequired: boolean;
    readonly remedyOutcomes: readonly BottleneckRemedyOutcome[];
}
export interface BottleneckRouteChange {
    readonly bottleneckId: string;
    readonly cause: string;
    readonly previousRemedy: string;
    readonly requirement: 'alternative_route_or_constraint';
}
export interface BottleneckAssessmentResult {
    readonly assessmentId: string;
    readonly executionId: string;
    readonly bottlenecks: readonly AssessedBottleneck[];
    readonly released: readonly BottleneckRecord[];
    readonly resolved: readonly BottleneckRecord[];
    readonly investigations: readonly BottleneckInvestigation[];
    readonly suppressedInvestigations: number;
    readonly routeChanges: readonly BottleneckRouteChange[];
}
/** Stable bottleneck identity from the execution and its cause identity. */
export declare function bottleneckIdFor(executionId: string, cause: string): string;
/**
 * Assess every unfinished unit's bottlenecks for one mandatory assessment.
 * A released cause closes; an ineffective remedy keeps original age and asks
 * for another route; progress keeps a long operation productive.
 */
export declare function assessBottlenecks(input: BottleneckAssessmentInput): BottleneckAssessmentResult;
/**
 * Corrective action planning for Session Execution Review (D7). Planning is
 * pure: it classifies validated findings against existing authority and never
 * executes, steers or persists by itself.
 */
export interface SessionReviewActionProposal {
    readonly id?: string;
    readonly kind: SessionReviewActionKind;
    readonly description: string;
    readonly owner?: string;
    readonly obligationId?: string;
    readonly bottleneckId?: string;
    readonly laneId?: string;
    readonly expectedEffect?: string;
    readonly verificationCriterion?: string;
    /** Optional link to the finding that motivated this proposal. */
    readonly findingId?: string;
    readonly requiresOwnerDecision?: boolean;
}
export interface SessionReviewActionAuthority {
    /** Authenticated managed execution authorization; omitted for observation-only sessions. */
    readonly authorization?: AuthorizationRecord;
    /** Lanes already planned as ready and independent inside the authorization. */
    readonly readyLaneIds?: readonly string[];
    /** Concrete scheduler reason a proposed lane is unavailable, when known. */
    readonly unavailableLaneReasons?: Readonly<Record<string, string>>;
    /** Compatible free capacity for mechanical admission; omitted means none. */
    readonly availableCapacity?: number;
    /** True when the finding is raised by a subagent and must roll up to its lead. */
    readonly subagent?: boolean;
    /** Owner receiving subagent roll-up; defaults to "lead". */
    readonly leadOwner?: string;
}
export interface SessionReviewActionInput {
    readonly reviewId: string;
    readonly createdAt: number;
    readonly findings: readonly SessionReviewFinding[];
    readonly proposals?: readonly SessionReviewActionProposal[];
    readonly ownerDecisionObligationIds?: readonly string[];
    readonly authority?: SessionReviewActionAuthority;
}
export interface SessionReviewFindingDisposition {
    readonly findingId: string;
    readonly owner: string;
    readonly actionIds: readonly string[];
    readonly delivery: SessionReviewDelivery;
    readonly status: SessionReviewAction['status'];
    readonly blockedReason?: string;
}
export interface SessionReviewActionPlan {
    /** Every persisted action record, including explicit no_action classifications. */
    readonly actions: readonly SessionReviewAction[];
    /** Authorized direct mechanical actions to execute now. */
    readonly executable: readonly SessionReviewAction[];
    /** Actions delivered as one bounded non-owner Host steer. */
    readonly steers: readonly SessionReviewAction[];
    /** Owner decisions routed through clarification. */
    readonly ownerClarifications: readonly SessionReviewAction[];
    /** Actions refused or blocked with a concrete reason. */
    readonly refused: readonly SessionReviewAction[];
    /** One entry per input finding: every finding has an owner, an action, or a blocked reason. */
    readonly findings: readonly SessionReviewFindingDisposition[];
}
/**
 * Turn validated findings and proposed actions into classified, bounded
 * SessionReviewAction records. Authorized independent lane dispatch executes
 * directly; out-of-authority actions are refused; owner decisions become
 * clarification; no-action findings produce a record with no execution or steer.
 */
export declare function planSessionReviewActions(input: SessionReviewActionInput): SessionReviewActionPlan;
/**
 * Stable Session Review bottleneck signature from cause and optional subject.
 */
export declare function sessionReviewBottleneckSignature(cause: string, subject?: string): string;
export interface SessionReviewBottleneckObservation {
    readonly id?: string;
    readonly cause: string;
    readonly description?: string;
    readonly owner?: string;
    readonly subject?: string;
    /** Authenticated/verified evidence that the expected release condition now holds. */
    readonly releaseObserved?: boolean;
    /** Verified evidence that the bottleneck changed shape instead of releasing. */
    readonly changedObserved?: boolean;
    readonly evidence?: string;
    readonly remedyActionId?: string;
    readonly expectedEffect?: string;
    readonly verificationCriterion?: string;
}
export interface SessionReviewBottleneckInput {
    readonly now: number;
    readonly rootSessionId?: string;
    readonly observations: readonly SessionReviewBottleneckObservation[];
    readonly previous?: readonly SessionReviewBottleneck[];
    /** Actions planned in this review; a pending action linked by bottleneckId becomes the remedy. */
    readonly actions?: readonly SessionReviewAction[];
}
export interface SessionReviewBottleneckAssessment {
    /** Persisted next state for every observed or previously unresolved bottleneck. */
    readonly bottlenecks: readonly SessionReviewBottleneck[];
    /** Bottlenecks not yet verified as released. */
    readonly active: readonly SessionReviewBottleneck[];
    /** Previous remedies verified in this review as released, persisted or changed. */
    readonly outcomes: readonly SessionReviewRemedyOutcome[];
}
/**
 * Reconcile Session Review bottlenecks across reviews. Identity is derived from
 * the stable signature (or retained from a matching prior id); firstSeenAt is
 * never reset while the bottleneck remains unresolved. Observed outcomes of
 * previous remedies are emitted as released, persisted or changed.
 */
export declare function assessSessionReviewBottlenecks(input: SessionReviewBottleneckInput): SessionReviewBottleneckAssessment;
export interface SessionReviewCoverageInput {
    readonly reviewId: string;
    readonly coveredSessionIds: readonly string[];
    readonly coveredObligations: readonly string[];
    readonly uncoveredObligations?: readonly string[];
    readonly findingIds?: readonly string[];
    readonly actionIds?: readonly string[];
}
/**
 * Concise coverage fact persisted even when a review finds nothing: a review
 * with zero findings still records what it examined instead of only prose.
 */
export declare function sessionReviewCoverageFact(input: SessionReviewCoverageInput): string;
