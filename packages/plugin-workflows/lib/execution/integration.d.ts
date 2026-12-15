import type { Definition } from '../definitions.js';
import { type GitRunner } from '../git.js';
import type { HostAuth } from '../host-auth.js';
import { type IntegrationLaneDelivery } from '../integration-readiness.js';
import type { ReviewLiveEntry, ReviewSettledEntry } from '../review-status.js';
import type { CompletionBoundary } from './contracts.js';
import { type SiblingHandoffRecord } from './reviews.js';
/**
 * Serialize integration work for one shared target. Different targets run
 * concurrently.
 * shortcut: this mutex is per Host process; cross-Host mutation is serialized by the shared execution registry reservation once wired.
 */
export declare function withSerializedIntegrationTarget<T>(input: {
    readonly workspace: string;
    readonly target: string;
}, action: () => Promise<T>): Promise<T>;
export type LiveReviewOperation = 'write' | 'integration' | 'build';
export type LiveReviewExclusion = {
    readonly ok: true;
} | {
    readonly ok: false;
    readonly code: 'LIVE_REVIEW_IN_PROGRESS';
    readonly reason: string;
    readonly runIds: readonly string[];
};
/**
 * A frozen snapshot review is independent of later worktree writes. A live
 * fallback review blocks mutation of its reviewed inputs, and a build waits for
 * any live review to settle because it can interrupt the review executor.
 */
export declare function evaluateLiveReviewExclusion(input: {
    readonly live: readonly ReviewLiveEntry[];
    readonly change?: string;
    readonly operation: LiveReviewOperation;
}): LiveReviewExclusion;
export type CombinedHandoffCheck = {
    readonly ok: true;
} | {
    readonly ok: false;
    readonly code: 'PLAN_CONFLICT' | 'MISSING_EVIDENCE' | 'UNVERIFIABLE' | 'REVISION_CHANGED';
    readonly reason: string;
};
/**
 * Reconcile persisted sibling handoffs against one assembled checkout: plan
 * text must agree, every completed child task must be ticked in the combined
 * plan, and every delivered implementation revision must be included.
 */
export declare function verifyCombinedHandoffs(input: {
    readonly workspace: string;
    readonly change: string;
    readonly branch?: string;
    readonly handoffs?: readonly SiblingHandoffRecord[];
    readonly runGit?: GitRunner;
    readonly signal?: AbortSignal;
}): Promise<CombinedHandoffCheck>;
export interface BoundaryEvidenceInput {
    readonly workspace: string;
    readonly change: string;
    readonly boundary: CompletionBoundary;
    /** The assembled branch ref; defaults to HEAD. */
    readonly branch?: string;
    /** The target base ref; required for the integrate boundary. */
    readonly base?: string;
    readonly lanes?: readonly IntegrationLaneDelivery[];
    readonly live?: readonly ReviewLiveEntry[];
    readonly settled?: readonly ReviewSettledEntry[];
    readonly definitions?: readonly Definition[];
    readonly auth?: HostAuth;
    readonly handoffs?: readonly SiblingHandoffRecord[];
    readonly runGit?: GitRunner;
    readonly signal?: AbortSignal;
}
export interface PinnedBoundaryEvidence {
    readonly change: string;
    readonly boundary: CompletionBoundary;
    readonly branch: string;
    readonly base?: string;
    readonly head: string;
    readonly baseHead?: string;
    readonly authorizedAt: number;
}
export type BoundaryEvidenceResult = {
    readonly ok: true;
    readonly boundary: CompletionBoundary;
    readonly head: string;
    readonly baseHead?: string;
    readonly archiveAuthorized: boolean;
    readonly mergeAuthorized: boolean;
    readonly pinned: PinnedBoundaryEvidence;
} | {
    readonly ok: false;
    readonly boundary: CompletionBoundary;
    readonly code: string;
    readonly reason: string;
    readonly detail?: string;
    readonly remedy?: string;
    readonly head?: string;
};
/**
 * Verify all evidence for one completion boundary at the exact current target
 * revision. `implement` proves combined implementation/review evidence without
 * archive or merge authority; `archive` adds the integration PASS and existing
 * archive authorization; `integrate` adds the exact-pair managed merge
 * authorization. A moved branch or base invalidates the result.
 */
export declare function verifyBoundaryEvidence(input: BoundaryEvidenceInput): Promise<BoundaryEvidenceResult>;
/**
 * Revalidate earlier boundary evidence against the current branch/base. Any
 * revision movement after the gate invalidates its applicability.
 */
export declare function validatePinnedBoundaryEvidence(input: {
    readonly workspace: string;
    readonly pinned: PinnedBoundaryEvidence;
    readonly branch?: string;
    readonly base?: string;
    readonly runGit?: GitRunner;
    readonly signal?: AbortSignal;
}): Promise<{
    readonly ok: true;
    readonly head: string;
} | {
    readonly ok: false;
    readonly code: 'REVISION_CHANGED';
    readonly reason: string;
}>;
