export interface RepositoryWorktreeContext {
    /** Canonical main worktree root, used as the repository identity. */
    readonly repositoryRoot: string;
    /** Canonical root of the worktree the starting session is running in. */
    readonly callerRoot: string;
    readonly commonDir: string;
    /** Canonical parent directory holding the repository and its siblings. */
    readonly parent: string;
    readonly repositoryId: string;
}
export interface ExecutionWorktreeRequest {
    readonly workspace: string;
    readonly executionId: string;
    readonly laneId: string;
    readonly baseRevision: string;
}
export interface ExecutionWorktreeSpec {
    readonly context: RepositoryWorktreeContext;
    /** Folded canonical root identity used by the lane-root guard and assignments. */
    readonly root: string;
    /** Native canonical filesystem path used for Git and child setup. */
    readonly path: string;
    readonly branch: string;
    /** Resolved full commit identity of the authorized base revision. */
    readonly baseRevision: string;
}
export type WorktreeFailureCode = 'INVALID_IDENTIFIER' | 'INVALID_BASE_REVISION' | 'PATH_CONFLICT' | 'FOREIGN_WORKTREE' | 'DIRTY_WORKTREE' | 'BRANCH_CONFLICT' | 'BASE_REVISION_MISMATCH' | 'ROOT_RESERVED' | 'PREPARATION_FAILED';
export interface WorktreeFailure {
    readonly ok: false;
    readonly code: WorktreeFailureCode;
    readonly reason: string;
    readonly root?: string;
    readonly branch?: string;
    readonly baseRevision?: string;
    readonly preserved?: boolean;
}
export type WorktreeSpecResult = {
    readonly ok: true;
    readonly spec: ExecutionWorktreeSpec;
} | WorktreeFailure;
export type WorktreeVerification = {
    readonly ok: true;
    readonly root: string;
    readonly path: string;
    readonly branch: string;
    readonly baseRevision: string;
    readonly reused: true;
} | WorktreeFailure;
export interface PrepareExecutionWorktreeRequest extends ExecutionWorktreeRequest {
    readonly callId: string;
    readonly laneKey: string;
    readonly session: string;
}
export type WorktreePreparation = {
    readonly ok: true;
    readonly root: string;
    readonly path: string;
    readonly branch: string;
    readonly baseRevision: string;
    readonly created: boolean;
    readonly reused: boolean;
    readonly callId: string;
    readonly laneKey: string;
    readonly session: string;
    readonly laneRootStatus: 'pending';
} | WorktreeFailure;
/**
 * Resolve the canonical destination, branch and full base commit without
 * creating anything. Path containment is checked against the canonical parent.
 */
export declare function planExecutionWorktree(request: ExecutionWorktreeRequest): Promise<WorktreeSpecResult>;
/** Verify that an existing sibling is clean, on its branch and at the authorized base. */
export declare function verifyExecutionWorktree(request: ExecutionWorktreeRequest): Promise<WorktreeVerification>;
/**
 * Prepare or reuse the authorized sibling and obtain the existing lane-root
 * reservation. Failure never reserves the root and never removes contents.
 */
export declare function prepareExecutionWorktree(request: PrepareExecutionWorktreeRequest): Promise<WorktreePreparation>;
export interface ChangeLeadWorktreeRequest {
    /** Any worktree of the repository; used only to resolve its shared context. */
    readonly workspace: string;
    readonly change: string;
    readonly baseRevision?: string;
    readonly branch?: string;
    /** Optional explicit canonical worktree destination. */
    readonly path?: string;
}
export interface ChangeLeadWorktreeVerified {
    readonly ok: true;
    /** Native canonical filesystem path of the canonical change workspace. */
    readonly path: string;
    /** Folded canonical root identity used for ownership equality. */
    readonly root: string;
    readonly branch: string;
    readonly baseRevision: string;
    readonly head: string;
    readonly created: boolean;
    readonly reused: boolean;
    readonly dirty: boolean;
}
export type ChangeLeadWorktreeResult = ChangeLeadWorktreeVerified | WorktreeFailure;
/**
 * Resolve or create the one canonical workspace of a change. Existing progress
 * on the canonical branch is preserved and reported; foreign paths, other
 * branches and branch conflicts are refused without resetting anything.
 */
export declare function prepareChangeLeadWorkspace(request: ChangeLeadWorktreeRequest): Promise<ChangeLeadWorktreeResult>;
