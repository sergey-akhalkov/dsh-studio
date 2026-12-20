import { type GitRunner } from '../git.js';
import { WorktreeIndex, type WorktreeIndexEntry, type WorktreeIndexRefreshOptions, type WorktreeSnapshotKeyInputs } from './worktree-index.js';
/**
 * Integrated review-preparation view over one incremental WorktreeIndex per
 * worktree. The canonical `worktreeDigest` in git.ts remains the digest of
 * record; this helper supplies the dirty/untracked inputs and invalidations
 * without rewalking or rehashing every file for each review.
 */
export interface PreparedReviewInputs {
    readonly root: string;
    readonly index: WorktreeIndex;
    readonly completeness: boolean;
    readonly headOid: string | undefined;
    readonly repositoryIdentity: string;
    readonly worktreeIdentity: string;
    /** Verified canonical index digest over tracked, dirty and untracked inputs. */
    readonly verifiedInputsDigest: string;
    readonly generation: number;
    /** Changed or new repository-relative paths, including rename sources. */
    readonly changedPaths: readonly string[];
    readonly changed: readonly WorktreeIndexEntry[];
    readonly snapshotKeyInputs: WorktreeSnapshotKeyInputs;
}
/** The shared incremental index for one worktree (and Git runner). */
export declare function worktreeIndexFor(worktree: string, runGit?: GitRunner): WorktreeIndex;
/**
 * Refresh the shared index and report its changed/dirty inputs. `full` forces
 * re-reading every dirty/untracked entry (periodic background reconciliation).
 */
export declare function prepareReviewInputs(worktree: string, runGit?: GitRunner, options?: WorktreeIndexRefreshOptions): Promise<PreparedReviewInputs>;
/**
 * Explicit watcher/tool invalidation: mark index entries for rehash and also
 * invalidate the canonical git.ts digest cache so both views verify the edit.
 */
export declare function invalidatePreparedReviewInputs(worktree: string, paths?: readonly string[]): void;
/** Drop cached indexes (all worktrees, or one) without touching working trees. */
export declare function clearPreparedReviewInputs(worktree?: string): void;
