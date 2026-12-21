import type { Definition } from '../definitions.js';
import { type GitRunner } from '../git.js';
import type { HostAuth } from '../host-auth.js';
import { type IntegrationLaneDelivery } from '../integration-readiness.js';
import type { ReviewLiveEntry, ReviewSettledEntry } from '../review-status.js';
import type { CompletionBoundary, DeliveryMilestone, IntegrationBatchCandidate, IntegrationBatchRecord } from './contracts.js';
import { type SiblingHandoffRecord } from './reviews.js';
/**
 * Serialize integration work for one shared target across linked worktrees
 * and Host processes. Different targets run concurrently.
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
export interface PreparedChangeRevision extends IntegrationBatchCandidate {
    readonly milestone: DeliveryMilestone;
    readonly baseHead: string;
    readonly paths?: readonly string[];
    readonly conflictsWith?: readonly string[];
}
export interface IntegrationBatchDraft {
    readonly targetBaseRef: string;
    readonly targetBaseHead: string;
    readonly candidates: readonly IntegrationBatchCandidate[];
}
/** Deterministic digest of the tested base, participating heads and declared inputs. */
export declare function computeIntegrationBatchDigest(input: {
    readonly baseHead: string;
    readonly candidates: readonly IntegrationBatchCandidate[];
}): string;
/**
 * Group compatible prepared revisions for one shared full verification. Only
 * prepared milestones on the current target base participate, implementation
 * work still in progress never blocks a ready batch, and overlapping declared
 * write paths or explicit conflicts are split into separate batches.
 */
export declare function groupCompatiblePreparedRevisions(input: {
    readonly prepared: readonly PreparedChangeRevision[];
    readonly targetBaseRef: string;
    readonly targetBaseHead: string;
}): readonly IntegrationBatchDraft[];
export type FreezeIntegrationBatchResult = {
    readonly ok: true;
    readonly batch: IntegrationBatchRecord;
} | {
    readonly ok: false;
    readonly code: 'STALE_HEAD' | 'MERGE_CONFLICT' | 'UNVERIFIABLE';
    readonly reason: string;
    readonly failedChange?: string;
};
/**
 * Assemble the temporary integration candidate for a batch without updating
 * the target branch. The frozen revision is the resulting merge commit of the
 * verified base and participating heads; a conflict aborts and names the lead.
 */
export declare function freezeIntegrationBatch(input: {
    readonly workspace: string;
    readonly targetBaseRef: string;
    readonly targetBaseHead: string;
    readonly candidates: readonly IntegrationBatchCandidate[];
    readonly now: number;
    readonly runGit?: GitRunner;
    readonly signal?: AbortSignal;
}): Promise<FreezeIntegrationBatchResult>;
export interface IntegrationBatchGateRequest {
    readonly batchId: string;
    readonly revision: string;
    readonly baseHead: string;
    readonly heads: Readonly<Record<string, string>>;
    readonly workerPool: 'configured';
    readonly coveredInputDigest: string;
}
export interface IntegrationBatchGateResult {
    readonly exitCode: number;
    readonly output?: string;
    readonly reason?: string;
    readonly failedChanges?: readonly string[];
}
export type VerifyIntegrationBatchResult = {
    readonly ok: true;
    readonly batch: IntegrationBatchRecord;
    readonly ranGate: boolean;
} | {
    readonly ok: false;
    readonly code: 'LIVE_REVIEW_IN_PROGRESS' | 'VERIFICATION_FAILED' | 'VERIFICATION_IN_PROGRESS' | 'BATCH_NOT_FROZEN';
    readonly reason: string;
    readonly batch: IntegrationBatchRecord;
    readonly ranGate: boolean;
    readonly failedChanges?: readonly string[];
};
/**
 * Request one full configured-pool gate for a frozen integration batch. A
 * batch already verifying, passed or failed is never sent to the gate again;
 * a live review that a build could interrupt defers the request.
 */
export declare function verifyIntegrationBatch(input: {
    readonly batch: IntegrationBatchRecord;
    readonly live?: readonly ReviewLiveEntry[];
    readonly runGate: (request: IntegrationBatchGateRequest) => Promise<IntegrationBatchGateResult>;
    readonly now: number;
    /** The caller already atomically reserved this batch as verifying. */
    readonly reserved?: boolean;
}): Promise<VerifyIntegrationBatchResult>;
/** Leads that must receive a failed batch verification result. */
export declare function batchFailureRecipients(batch: IntegrationBatchRecord): readonly {
    readonly change: string;
    readonly workspace: string;
}[];
export interface BatchAdministrativeTransition {
    readonly kind: 'approval' | 'task_tick' | 'archive' | 'administrative';
    readonly verified: boolean;
    readonly changedPaths: readonly string[];
    /** The verified transition is bound to exactly these candidate revisions. */
    readonly reviewedHead?: string;
    readonly head?: string;
}
/**
 * Confirm that every commit between a verified candidate revision and the
 * current branch head is a standard administrative transition: review/task
 * updates on the active change or a verified standard archive moving the
 * change with synchronized specs. Any other changed path returns undefined so
 * coverage requires a replacement candidate.
 */
export declare function verifyAdministrativeTransition(input: {
    readonly workspace: string;
    readonly change: string;
    readonly reviewedHead: string;
    readonly head: string;
    readonly runGit?: GitRunner;
    readonly signal?: AbortSignal;
}): Promise<BatchAdministrativeTransition | undefined>;
export type BatchCoverageResult = {
    readonly ok: true;
    readonly coveredObligations: readonly string[];
    readonly preservedByAdministration: boolean;
} | {
    readonly ok: false;
    readonly code: 'BATCH_NOT_PASSED' | 'BATCH_UNVERIFIED' | 'BASE_MOVED' | 'CHANGE_NOT_COVERED' | 'BRANCH_MISMATCH' | 'INPUTS_CHANGED' | 'IMPLEMENTATION_CHANGED' | 'ADMIN_TRANSITION_UNVERIFIED';
    readonly reason: string;
};
/**
 * Confirm that a target-base descendant preserves covered batch inputs. A
 * batch merge whose exact parents are merged changes, a verified administrative
 * archive/task/approval transition, or non-shipped documentation changes may
 * preserve coverage; implementation, dependency, lockfile and generated output
 * changes require a replacement batch.
 */
export declare function verifyBaseTransitionForBatch(input: {
    readonly targetWorkspace: string;
    readonly batch: IntegrationBatchRecord;
    readonly currentBase: string;
    readonly inputChange: string;
    readonly runGit?: GitRunner;
    readonly signal?: AbortSignal;
}): Promise<{
    readonly ok: true;
} | {
    readonly ok: false;
    readonly reason: string;
}>;
/**
 * Check whether one successful frozen-batch verification still covers a
 * candidate. Tested base, heads, revision and verification inputs bind the
 * result; verified administrative transitions may preserve it, while any
 * implementation edit, changed input or failed verification needs a new batch.
 */
export declare function validateBatchCoverage(input: {
    readonly batch: IntegrationBatchRecord;
    readonly change: string;
    readonly workspace?: string;
    readonly branch: string;
    readonly head: string;
    readonly baseHead: string;
    readonly verificationInputs?: Readonly<Record<string, string>>;
    readonly verifiedBaseTransition?: boolean;
    readonly administrativeTransition?: BatchAdministrativeTransition;
}): BatchCoverageResult;
export interface RootIntegrationAuthorizeInput {
    readonly workspace: string;
    readonly change: string;
    readonly branch: string;
    readonly base: string;
    readonly signal?: AbortSignal;
}
export type RootIntegrationResult = {
    readonly ok: true;
    readonly change: string;
    readonly branchHead: string;
    readonly baseHead: string;
    readonly mergedHead: string;
    readonly batchId: string;
} | {
    readonly ok: false;
    readonly code: string;
    readonly reason: string;
    readonly returnedToLead: boolean;
    readonly failedChange?: string;
    readonly batchId?: string;
};
/**
 * Root-owned integration of one archived candidate: independently reconcile
 * canonical evidence, dependency satisfaction, archive state and batch
 * coverage, then serialize the target update and request the existing
 * Workflows merge authorization for the exact pair immediately before merging.
 * A lead completion report is never accepted as authority.
 */
export declare function integrateRootCandidate(input: {
    readonly workspace: string;
    readonly targetWorkspace: string;
    readonly change: string;
    readonly branch: string;
    readonly base: string;
    readonly batch: IntegrationBatchRecord;
    readonly report?: {
        readonly change: string;
        readonly completed?: boolean;
        readonly message?: string;
    };
    readonly dependenciesSatisfied: boolean;
    readonly verificationInputs?: Readonly<Record<string, string>>;
    readonly verifiedBaseTransition?: boolean | {
        readonly from: string;
        readonly to: string;
    };
    readonly administrativeTransition?: BatchAdministrativeTransition;
    readonly authorize: (input: RootIntegrationAuthorizeInput) => Promise<{
        readonly ok: boolean;
        readonly reason?: string;
    }>;
    readonly runGit?: GitRunner;
    readonly signal?: AbortSignal;
}): Promise<RootIntegrationResult>;
