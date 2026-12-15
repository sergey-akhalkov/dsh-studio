import type { BottleneckRecord } from './contracts.js';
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
