import { type GitRunner } from './git.js';
import type { ReviewLiveEntry, ReviewSettledEntry } from './review-status.js';
/**
 * The one integration-readiness decision: an integration review starts only in
 * the change worktree with a non-empty fully checked plan, committed portable
 * approval for every checked task, settled task reviews, a current whole-spec
 * PASS, every dispatched lane included in the branch, and no unresolved conflict.
 * The archive gate, the explicit start, automatic admission, restart recovery,
 * and backlog automation share this result.
 */
/** One dispatched lane and the branch head it delivered; absent while unresolved. */
export interface IntegrationLaneDelivery {
    readonly lane: string;
    readonly head?: string;
}
export type IntegrationReadinessState = 'ready' | 'incomplete' | 'unverifiable';
export interface IntegrationReadiness {
    readonly ready: boolean;
    /** `incomplete` for a known unmet prerequisite, `unverifiable` for missing evidence. */
    readonly state: IntegrationReadinessState;
    /** A bounded diagnostic naming the unmet prerequisite; empty when ready. */
    readonly detail: string;
    /** The next applicable action; empty when ready. */
    readonly remedy: string;
    /** The current whole-spec digest proven by a ready readiness decision. */
    readonly specDigest?: string;
}
export interface IntegrationReadinessInput {
    readonly workspace: string;
    readonly change: string;
    /** The assembled branch commit or ref; defaults to `HEAD`. */
    readonly branch?: string;
    /** Every dispatched lane whose delivered head must be included in the branch. */
    readonly lanes?: readonly IntegrationLaneDelivery[];
    /** The workspace's live and waiting reviews, from the scheduler's projection. */
    readonly live?: readonly ReviewLiveEntry[];
    /** The current settled task reviews, when the host already projected them. */
    readonly settled?: readonly ReviewSettledEntry[];
    readonly runGit?: GitRunner;
    readonly signal?: AbortSignal;
}
/** The settled result identity shared by readiness and the host feed. */
export declare function settledTaskUnitKey(entry: Pick<ReviewSettledEntry, 'unitKey' | 'covered'>): string;
/** Refuse an integration review's live fallback while the index is conflicted or unreadable. */
export declare function integrationLiveFallbackRefusal(input: {
    readonly workspace: string;
    readonly fallbackCategory?: string;
    readonly runGit: GitRunner;
    readonly signal?: AbortSignal;
}): Promise<string | undefined>;
/**
 * The readiness prerequisites an archived candidate still owes at its reviewed
 * active commit: the committed checked plan, its portable task approvals, and a
 * whole-spec PASS for the same committed change artifacts.
 */
export declare function archivedChangeReadiness(input: {
    readonly workspace: string;
    readonly change: string;
    readonly reviewedHead: string;
    readonly runGit: GitRunner;
    readonly signal?: AbortSignal;
}): Promise<IntegrationReadiness>;
/**
 * Whether a recorded conflict has a completed resolution on the branch: the
 * branch contains both the attempted head and the attempted base, the index has
 * no unmerged entries, and the head moved past the attempt.
 */
export declare function conflictResolution(input: {
    readonly workspace: string;
    readonly branchHead: string;
    readonly state: {
        readonly branchHead: string;
        readonly conflictAt?: {
            readonly baseHead: string;
            readonly branchHead: string;
        };
    };
}, runGit: GitRunner, signal?: AbortSignal): Promise<'resolved' | 'unresolved' | 'unverifiable'>;
/**
 * Evaluate every integration prerequisite against one assembled revision. The
 * result is fail-closed: unreadable evidence is `unverifiable`, never ready.
 */
export declare function evaluateIntegrationReadiness(input: IntegrationReadinessInput): Promise<IntegrationReadiness>;
