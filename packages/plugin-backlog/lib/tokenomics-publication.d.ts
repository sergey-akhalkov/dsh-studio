import type { BacklogConfig } from './config.js';
import { type FindingIdentity, type FindingType, type MeasurementMode, type TokenomicsCandidate, type TokenomicsFollowUp, type TokenomicsFollowUpObservation, type TokenomicsFollowUpRecord, type TokenomicsFollowUpTarget, type TokenomicsFrozenIntent, type TokenomicsWindowLabel } from './tokenomics-contract.js';
import { type RankingResult } from './tokenomics-ranking.js';
export declare const TOKENOMICS_OPTIMIZE_TITLE_PREFIX = "[Tokenomics][Optimize] ";
export declare const TOKENOMICS_MEASURE_TITLE_PREFIX = "[Tokenomics][Measure] ";
export declare const TOKENOMICS_PUBLIC_SECTIONS: readonly ["1. Expected daily impact", "2. Selection rationale and anonymized comparison", "3. Measurement evidence", "4. Root cause and reproduction", "5. Proposed optimization direction", "6. Checkable acceptance criteria and independent verification", "7. Quality, speed, verification, autonomy, and privacy guardrails", "8. Related issues, pull requests, and active OpenSpec changes"];
export declare function canonicalFindingIdentity(input: {
    readonly type: FindingType;
    readonly component: string;
    readonly mechanism?: string;
    readonly missingMeasurement?: string;
}): FindingIdentity;
export declare function canonicalTitleFor(input: {
    readonly type: FindingType;
    readonly component: string;
    readonly mechanism?: string;
    readonly missingMeasurement?: string;
}): string;
export declare function tokenomicsFingerprint(title: string): string;
export interface TokenomicsExistingIssue {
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
    readonly covered?: boolean;
    readonly implemented?: boolean;
    readonly merged?: boolean;
    readonly followUp?: TokenomicsFollowUp;
    readonly coverage?: 'full' | 'partial';
    readonly remainder?: {
        readonly mechanism: string;
        readonly acceptance: readonly string[];
        readonly verified: boolean;
    };
}
export interface TokenomicsExistingChange {
    readonly name: string;
    readonly type?: FindingType;
    readonly component?: string;
    readonly mechanism?: string;
    readonly interval?: string;
    readonly coverage: 'full' | 'partial';
    readonly association?: 'certain' | 'uncertain';
    readonly acceptance?: readonly string[];
    readonly implemented?: boolean;
    readonly archived?: boolean;
    readonly remainder?: {
        readonly mechanism: string;
        readonly acceptance: readonly string[];
        readonly verified: boolean;
    };
}
export interface TokenomicsExistingPullRequest {
    readonly number: number;
    readonly title: string;
    readonly body?: string;
    readonly type?: FindingType;
    readonly component?: string;
    readonly mechanism?: string;
    readonly interval?: string;
    readonly acceptance?: readonly string[];
    readonly association?: 'certain' | 'uncertain';
    readonly merged?: boolean;
    readonly implemented?: boolean;
}
export interface TokenomicsExistingPrivateRecord {
    readonly id: string;
    readonly type?: FindingType;
    readonly component: string;
    readonly mechanism: string;
    readonly interval?: string;
    readonly acceptance?: readonly string[];
    readonly coverage?: 'full' | 'partial';
    readonly issue?: number;
    readonly association?: 'certain' | 'uncertain';
    readonly implemented?: boolean;
    readonly followUp?: TokenomicsFollowUp;
    readonly remainder?: {
        readonly mechanism: string;
        readonly acceptance: readonly string[];
        readonly verified: boolean;
    };
}
export interface TokenomicsPerformanceFinding {
    readonly id?: string;
    readonly job?: string;
    readonly title?: string;
    readonly type?: FindingType;
    readonly component: string;
    readonly mechanism: string;
    readonly interval?: string;
    readonly acceptance?: readonly string[];
    readonly coverage?: 'full' | 'partial';
    readonly association?: 'certain' | 'uncertain';
    readonly issue?: number;
    readonly remainder?: {
        readonly mechanism: string;
        readonly acceptance: readonly string[];
        readonly verified: boolean;
    };
}
export interface TokenomicsExistingWork {
    readonly issues?: readonly TokenomicsExistingIssue[];
    readonly activeChanges?: readonly TokenomicsExistingChange[];
    readonly pullRequests?: readonly TokenomicsExistingPullRequest[];
    readonly privateRecords?: readonly TokenomicsExistingPrivateRecord[];
    readonly performanceFindings?: readonly TokenomicsPerformanceFinding[];
    readonly followUps?: readonly TokenomicsFollowUpRecord[];
    readonly appLogin?: string;
}
export type ReconciliationState = 'eligible' | 'full' | 'partial' | 'foreign' | 'implemented' | 'improved' | 'uncertain';
export type ReconciliationAction = 'create' | 'comment' | 'reopen' | 'none';
export interface TokenomicsReconciliationResult {
    readonly candidateId: string;
    readonly identity: FindingIdentity;
    readonly status: ReconciliationState;
    readonly action: ReconciliationAction;
    readonly coverage: 'full' | 'partial' | 'none';
    readonly canonicalIssue?: number;
    readonly canonicalTitle?: string;
    readonly canonicalFingerprint?: string;
    readonly relatedMeasurementIssue?: number;
    readonly reason: string;
    readonly references: readonly string[];
    readonly uncoveredRemainder?: {
        readonly mechanism: string;
        readonly acceptance: readonly string[];
    };
}
/**
 * Reconcile a candidate with canonical issues, pull requests, active changes,
 * private records, and performance findings. Measurement and optimization
 * identities stay distinct and linked; full coverage suppresses a duplicate,
 * a proven uncovered remainder stays eligible, and implemented work awaits
 * private verification rather than being republished.
 */
export declare function reconcileExistingWork(candidate: TokenomicsCandidate, existing: TokenomicsExistingWork): TokenomicsReconciliationResult;
export interface NextEligibleSelection {
    readonly candidate: TokenomicsCandidate;
    readonly rank: number;
    readonly reconciliation: TokenomicsReconciliationResult;
    readonly title: string;
    readonly fingerprint: string;
}
/** Choose the highest-ranked candidate with an eligible public action, preserving its actual rank. */
export declare function selectNextEligible(ranking: RankingResult, candidates: readonly TokenomicsCandidate[], reconciliations: readonly TokenomicsReconciliationResult[]): NextEligibleSelection | undefined;
export interface DisclosureInput {
    readonly title?: string;
    readonly body?: string;
    readonly labels?: readonly string[];
    readonly mode?: MeasurementMode;
    readonly type?: FindingType;
    readonly privateValues?: readonly string[];
    readonly substitutedRates?: readonly number[];
    readonly resourceQuantities?: readonly number[];
}
export type DisclosureResult = {
    readonly ok: true;
} | {
    readonly ok: false;
    readonly rule: string;
    readonly diagnostics: readonly string[];
};
export declare function validateTokenomicsPublicStructure(input: {
    readonly title?: string;
    readonly body: string;
    readonly type?: FindingType;
}): string | undefined;
/**
 * Tokenomics disclosure boundary applied before the shared publisher sanitizer.
 * Public findings carry aggregated resource or relative values only; private
 * identifiers, machine paths, session material, secrets, hidden markers,
 * tariffs, billing records, and reconstructible commercial combinations fail closed.
 */
export declare function checkTokenomicsDisclosure(input: DisclosureInput): DisclosureResult;
export interface PublicFindingDraftInput {
    readonly type: FindingType;
    readonly mode: MeasurementMode;
    readonly unit: string;
    readonly component: string;
    readonly mechanism?: string;
    readonly missingMeasurement?: string;
    readonly selectedCandidateId?: string;
    readonly impact: {
        readonly supportedSaving?: string | number;
        readonly lowerSaving?: number;
        readonly upperSaving?: number;
        readonly observedExposure?: string | number;
        readonly affectedResults?: number;
        readonly rank?: number;
        readonly totalRanked?: number;
        readonly evidenceQuality?: string;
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
            readonly label: TokenomicsWindowLabel;
        };
        readonly occurrences?: number;
        readonly independentSamples?: number;
        readonly coverage?: string;
        readonly baseline?: string;
        readonly baselineProvenance?: string;
        readonly calculationMethod?: string;
        readonly publicSafeValues?: string;
        readonly observedExposure?: string | number;
        readonly limitations?: readonly string[];
    };
    readonly cause: string;
    readonly direction: string;
    readonly acceptance: readonly string[];
    readonly guardrails: readonly string[];
    readonly related?: {
        readonly issues?: readonly number[];
        readonly pullRequests?: readonly number[];
        readonly activeChanges?: readonly string[];
        readonly measurementIssue?: number;
    };
}
export interface PublicFindingDraft {
    readonly title: string;
    readonly body: string;
    readonly labels: readonly string[];
    readonly sections: readonly string[];
    readonly identity: FindingIdentity;
    readonly fingerprint: string;
    readonly type: FindingType;
    readonly mode: MeasurementMode;
}
/** Build the canonical public issue draft: both title forms and eight ordered sections. */
export declare function buildPublicDraft(input: PublicFindingDraftInput): PublicFindingDraft;
export interface RecurrenceMetrics {
    readonly label: string;
    readonly previous?: string | number;
    readonly current?: string | number;
    readonly delta?: string | number;
}
export interface RecurrenceCommentInput {
    readonly type: FindingType;
    readonly metrics: readonly RecurrenceMetrics[];
    readonly affectedResults: {
        readonly previous?: number;
        readonly current?: number;
        readonly delta?: number;
    };
    readonly coverageDelta?: string;
    readonly comparabilityNote?: string;
}
/** Recurrence comment preserves eight-section order and reports previous/current/delta metrics. */
export declare function buildRecurrenceComment(input: RecurrenceCommentInput): string;
export interface TokenomicsPublishGuardInput {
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
    readonly privateValues?: readonly string[];
    readonly substitutedRates?: readonly number[];
    readonly resourceQuantities?: readonly number[];
}
/**
 * Refuse any tokenomics publication that does not match one pending frozen
 * intent, and apply the tokenomics disclosure boundary before the shared
 * publisher sanitizer. A definitive pre-send commercial refusal records the
 * frozen window as withheld without any external write.
 */
export declare function tokenomicsPublishGuard(input: TokenomicsPublishGuardInput): Promise<string | undefined>;
export declare const tokenomicsPublishGuardAlias: typeof tokenomicsPublishGuard;
/** The stored draft labels of one verified pending tokenomics intent, in canonical order. */
export declare function tokenomicsFrozenLabels(input: TokenomicsPublishGuardInput): Promise<readonly string[] | undefined>;
/** Refuse a concrete publisher write that contradicts the frozen intent kind. */
export declare function tokenomicsOperationGuard(input: TokenomicsPublishGuardInput & {
    readonly operation: string;
    readonly issue?: number;
}): Promise<string | undefined>;
/** Assert the outgoing draft exactly matches one frozen tokenomics selection. */
export declare function assertFrozenSelection(input: TokenomicsPublishGuardInput): Promise<{
    readonly ok: true;
    readonly selection?: TokenomicsFrozenIntent;
} | {
    readonly ok: false;
    readonly reason: string;
}>;
export declare function tokenomicsLabelConflictRemedy(config: BacklogConfig): string | undefined;
/** Verify a completed optimization privately; never closes an issue or grants approval. */
export declare function verifyTokenomicsFollowUp(target: TokenomicsFollowUpTarget, observation: TokenomicsFollowUpObservation): TokenomicsFollowUp;
/** Re-exported helper for constructing a freeze payload without duplicating digest rules. */
export declare function buildFrozenIntent(input: {
    readonly window: {
        readonly instant: number;
        readonly from: number;
        readonly to: number;
        readonly label: TokenomicsWindowLabel;
    };
    readonly mode: MeasurementMode;
    readonly type: FindingType;
    readonly candidateId: string;
    readonly title: string;
    readonly runId: string;
    readonly intent: 'create' | 'comment' | 'reopen';
    readonly body: string;
    readonly labels?: readonly string[];
}): TokenomicsFrozenIntent;
