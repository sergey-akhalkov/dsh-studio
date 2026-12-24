import { type GitRunner } from './git.js';
import { type IntegrationLaneDelivery } from './integration-readiness.js';
import type { ReviewLiveEntry, ReviewSettledEntry } from './review-status.js';
/**
 * The durable merge state and the managed change-merge decision. The state is a
 * workspace-local companion record beside the integration review record: it
 * names the last attempted branch/base pair, keeps an outstanding conflict
 * obligation across restart, and never grants merge permission by itself. The
 * authorization is fail-closed and is valid only for the immediately following
 * managed operation against the checked pair.
 */
export declare const MERGE_STATE_VERSION = 1;
export type MergeStateStatus = 'ready' | 'review-required';
/** The identity of one conflict: the attempted branch head and base head. */
export interface MergeConflictIdentity {
    readonly baseHead: string;
    readonly branchHead: string;
}
/** The version-one merge state a managed integration attempt persists. */
export interface MergeState {
    readonly version: 1;
    readonly baseRef: string;
    readonly baseHead: string;
    readonly branchHead: string;
    readonly state: MergeStateStatus;
    readonly conflictAt?: MergeConflictIdentity;
}
/** The review record's binding of one covering verdict to a conflict resolution. */
export interface MergeResolutionRevision {
    readonly head: string;
    readonly conflictAt: MergeConflictIdentity;
}
export type MergeStateRead = {
    readonly ok: true;
    readonly state?: MergeState;
} | {
    readonly ok: false;
    readonly reason: string;
};
export type MergeStateWrite = {
    readonly ok: true;
} | {
    readonly ok: false;
    readonly reason: string;
};
export type MergeStateUpdate = {
    readonly ok: true;
    readonly changed: boolean;
} | {
    readonly ok: false;
    readonly reason: string;
};
/** The workspace-relative merge state path for one change. */
export declare function mergeStatePath(change: string): string;
/** The durable witness that a merge attempt was established for this change. */
export declare function mergeAttemptPath(change: string): string;
/** Read the merge state; a missing record is the valid initial condition. */
export declare function readMergeState(workspace: string, change: string): Promise<MergeStateRead>;
/** Write one merge state atomically: a temp file beside it, then a rename. */
export declare function writeMergeState(workspace: string, change: string, state: MergeState): Promise<MergeStateWrite>;
/**
 * Read, update, and write one change's merge state under the per-change lock.
 * Returning undefined writes nothing.
 */
export declare function updateMergeState(workspace: string, change: string, update: (current: MergeState | undefined) => MergeState | undefined): Promise<MergeStateUpdate>;
/**
 * Read-only conflict coverage: whether the outstanding obligation still exists
 * and whether the current integration PASS covers it. Never writes the state.
 */
export declare function conflictObligationStatus(input: {
    readonly workspace: string;
    readonly change: string;
    readonly runGit?: GitRunner;
    readonly signal?: AbortSignal;
}): Promise<{
    readonly conflict: boolean;
    readonly covered: boolean;
    readonly reason?: string;
}>;
/** A conflict obligation proven current by preparation, ready for the locked write. */
export interface PreparedConflictObligation {
    readonly workspace: string;
    readonly change: string;
    readonly conflictAt: MergeConflictIdentity;
}
/**
 * Read-only conflict coverage check: computes the plan to clear the obligation
 * without writing the merge state. The caller commits under `commitConflictObligation`.
 */
export declare function prepareConflictObligation(input: {
    readonly workspace: string;
    readonly change: string;
    readonly runGit?: GitRunner;
    readonly signal?: AbortSignal;
}): Promise<{
    readonly plan?: PreparedConflictObligation;
    readonly reason?: string;
}>;
/**
 * Commit one prepared conflict clear under the serialized merge-state primitive.
 * A moved conflict identity or a state no longer awaiting review refuses the write.
 */
export declare function commitConflictObligation(plan: PreparedConflictObligation): Promise<{
    readonly cleared: boolean;
    readonly reason?: string;
}>;
/**
 * Reconcile an outstanding conflict obligation against the authoritative
 * integration PASS. The state is cleared only when the PASS binds the exact
 * recorded conflict and resolved revision, covers the attempted pair, and the
 * reviewed inputs are still current; the check and write are serialized with
 * competing merge-state updates. Never clear on restart alone.
 */
export declare function reconcileConflictObligation(input: {
    readonly workspace: string;
    readonly change: string;
    readonly runGit?: GitRunner;
    readonly signal?: AbortSignal;
}): Promise<{
    readonly cleared: boolean;
    readonly reason?: string;
}>;
export interface ChangeDirectory {
    /** The workspace-relative active change directory, when it exists. */
    readonly active?: string;
    /** The workspace-relative archived change directory, when exactly one matches. */
    readonly archived?: string;
    /** The archived candidates when more than one matched. */
    readonly candidates?: readonly string[];
}
/** Resolve the change's active or archived directory in the workspace. */
export declare function resolveChangeDirectory(workspace: string, change: string): Promise<ChangeDirectory>;
/**
 * Apply one capability delta to its main spec the way the standard archive
 * synchronizes it: MODIFIED replaces the named requirement, REMOVED deletes it,
 * ADDED appends it, and the rest of the file is untouched. Undefined when the
 * main spec did not exist before the archive (a new capability).
 */
export declare function syncedSpec(main: string | undefined, delta: string): string | undefined;
/** Compare a delta's requirements against a main spec created by the archive. */
export declare function newCapabilityMatches(delta: string, main: string): boolean;
export interface ArchiveTransitionInput {
    readonly workspace: string;
    readonly change: string;
    /** The reviewed active change commit. */
    readonly reviewedHead: string;
    /** The commit that performed the standard archive. */
    readonly archivedHead: string;
    readonly runGit?: GitRunner;
    readonly signal?: AbortSignal;
}
export interface ArchiveTransition {
    readonly ok: true;
    /** The workspace-relative archived change directory at `archivedHead`. */
    readonly archivedPath: string;
}
export type ArchiveTransitionCheck = ArchiveTransition | {
    readonly ok: false;
    readonly reason: string;
};
/**
 * Verify that `archivedHead` is exactly the standard archive of `reviewedHead`:
 * the active change directory moved to `openspec/changes/archive/<date>-<change>`
 * with identical content, the delta specs synchronized into their main specs,
 * and nothing else changed.
 */
export declare function verifyArchiveTransition(input: ArchiveTransitionInput): Promise<ArchiveTransitionCheck>;
/** The outcome of one managed base update, with the resulting branch head. */
export type ManagedUpdateResult = {
    readonly ok: true;
    readonly head: string;
    readonly transition: 'no-op' | 'updated';
} | {
    readonly ok: false;
    readonly reason: string;
    /** Whether the failed attempt recorded a conflict obligation. */
    readonly conflict?: MergeConflictIdentity;
};
/**
 * Whether a recorded conflict has a completed resolution at `head`: the branch
 * contains both the attempted head and the attempted base and has moved past
 * the attempt. An abort that restores the attempt is not a resolution.
 */
export declare function mergeResolutionError(input: {
    readonly workspace: string;
    readonly state: MergeState;
    readonly head: string;
}, runGit: GitRunner, signal?: AbortSignal): Promise<string | undefined>;
/** Whether `commit` has exactly the pinned parents and the automatic merge tree. */
export declare function verifyMergeCommit(input: {
    readonly workspace: string;
    readonly previousHead: string;
    readonly baseHead: string;
    readonly commit: string;
}, runGit: GitRunner, signal?: AbortSignal): Promise<string | undefined>;
/**
 * Perform one managed base update on the change branch. The attempted pair is
 * persisted before the merge runs; a conflict is recorded as `review-required`
 * before the attempt is aborted, and the original head is verified after the
 * abort. A failed automatic attempt never advances the branch.
 */
export declare function runManagedBaseUpdate(input: {
    readonly workspace: string;
    readonly change: string;
    readonly branch: string;
    readonly base: string;
    readonly runGit?: GitRunner;
    readonly signal?: AbortSignal;
}): Promise<ManagedUpdateResult>;
/** The narrow service backlog automation consumes for managed integration. */
export interface WorkflowsMergeGateService {
    authorize(input: MergeAuthorizationInput): Promise<MergeAuthorization>;
    baseUpdate(input: {
        readonly workspace: string;
        readonly change: string;
        readonly branch: string;
        readonly base: string;
        readonly runGit?: GitRunner;
        readonly signal?: AbortSignal;
    }): Promise<ManagedUpdateResult>;
}
export interface MergeAuthorizationInput {
    /** The canonical change worktree. */
    readonly workspace: string;
    readonly change: string;
    /** The source branch proposed for the merge. */
    readonly branch: string;
    /** The target reference proposed for the merge. */
    readonly base: string;
    /** Dispatched lane deliveries, when the readiness evaluation still needs them. */
    readonly lanes?: readonly IntegrationLaneDelivery[];
    /** The workspace's live and waiting reviews. */
    readonly live?: readonly ReviewLiveEntry[];
    /** The current settled task reviews. */
    readonly settled?: readonly ReviewSettledEntry[];
    readonly runGit?: GitRunner;
    readonly signal?: AbortSignal;
}
export type MergeAuthorization = {
    readonly ok: true;
} | {
    readonly ok: false;
    readonly reason: string;
};
export interface IntegrationCoverageResult {
    readonly ok: boolean;
    readonly cleanTransition: boolean;
    readonly detail?: string;
    readonly record?: Record<string, unknown>;
}
/** One conversion rule for every merge-state status surface. */
export declare function mergeStateStatusOf(merge: MergeStateRead | undefined): {
    readonly state: MergeStateStatus;
    readonly conflictAt?: MergeConflictIdentity;
    readonly detail?: string;
    readonly remedy?: string;
};
export declare function verifyCleanIntegrationCoverage(input: {
    readonly workspace: string;
    readonly change: string;
    readonly record: Readonly<Record<string, unknown>>;
    readonly branchHead?: string;
    readonly baseHead?: string;
    readonly baseRef?: string;
    readonly runGit?: GitRunner;
    readonly signal?: AbortSignal;
}): Promise<{
    readonly ok: boolean;
    readonly detail?: string;
}>;
/**
 * Read the standard integration record and decide whether its PASS covers the
 * current branch either at the live worktree or across a verified clean base
 * update. This is the shared coverage check for archive, status, and start
 * suppression, matching managed merge authorization.
 */
export declare function verifyIntegrationCoverage(input: {
    readonly workspace: string;
    readonly change: string;
    readonly branchHead?: string;
    readonly baseHead?: string;
    readonly baseRef?: string;
    /** Allow a matching scoped PASS across commits outside the owned surface. */
    readonly allowScopedHeadAdvance?: boolean;
    readonly runGit?: GitRunner;
    readonly signal?: AbortSignal;
}): Promise<IntegrationCoverageResult>;
/**
 * Whether a scoped integration PASS still covers the current reviewed inputs
 * after HEAD moved only outside the change's owned surface. Status and start
 * suppression use this narrower currency rule; final merge authorization keeps
 * the strict clean-transition check.
 */
export declare function verifyScopedIntegrationCurrent(input: {
    readonly workspace: string;
    readonly change: string;
    readonly record: Readonly<Record<string, unknown>>;
    readonly branchHead?: string;
    readonly runGit?: GitRunner;
    readonly signal?: AbortSignal;
}): Promise<{
    readonly ok: boolean;
    readonly detail?: string;
}>;
/**
 * The fail-closed decision an agent or automation obtains immediately before a
 * managed change merge. It re-reads the branch and base, the authoritative
 * integration evidence, the task and lane prerequisites, the conflict
 * obligation, and the automatic mergeability of the pair. The successful
 * response is valid only for the immediately following operation on that pair.
 */
export declare function authorizeMerge(input: MergeAuthorizationInput): Promise<MergeAuthorization>;
