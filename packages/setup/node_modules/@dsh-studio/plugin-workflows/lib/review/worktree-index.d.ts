import { type GitRunner } from '../git.js';
export type WorktreeEntryType = 'file' | 'symlink' | 'gitlink' | 'missing';
export interface WorktreeFileDigest {
    /** Canonical Git-style mode; content hashing includes it. */
    readonly mode: string;
    readonly type: WorktreeEntryType;
    /** `git-blob:<oid>` for clean tracked entries, otherwise `sha256:<hex>`. */
    readonly digest: string;
    /** Raw content SHA-256 when the bytes were streamed from the working tree. */
    readonly sha256?: string;
    readonly size?: number;
    readonly blobOid?: string;
}
export interface WorktreeIndexEntry extends WorktreeFileDigest {
    readonly path: string;
    readonly status?: string;
    readonly originalPath?: string;
}
export interface WorktreeIndexRefreshOptions {
    /** Re-read every dirty/untracked entry even without an invalidation signal. */
    readonly full?: boolean;
    /** Bypass the warm identity fast path and reconcile Git status before publishing state. */
    readonly reconcile?: boolean;
    readonly signal?: AbortSignal;
}
export interface WorktreeSnapshotKeyInputs {
    readonly repositoryIdentity: string;
    readonly worktreeIdentity: string;
    readonly headOid: string | undefined;
    readonly verifiedInputsDigest: string;
    readonly completeness: boolean;
}
/**
 * Per-worktree incremental index. `refresh` always reconciles the Git view;
 * content hashing is cached by immutable digest entries and re-run only for
 * invalidated, newly dirty or explicitly full-refreshed entries.
 */
export declare class WorktreeIndex {
    readonly root: string;
    readonly runGit: GitRunner;
    repositoryIdentity: string;
    worktreeIdentity: string;
    headOid: string | undefined;
    indexRevision: string;
    generation: number;
    trackedEntries: ReadonlyMap<string, WorktreeIndexEntry>;
    dirtyEntries: ReadonlyMap<string, WorktreeIndexEntry>;
    untrackedEntries: ReadonlyMap<string, WorktreeIndexEntry>;
    contentDigests: ReadonlyMap<string, WorktreeFileDigest>;
    completeness: boolean;
    private readonly invalidatedPaths;
    private readonly digestCache;
    private readonly gitDigestCache;
    private readonly identityPromises;
    private refreshQueue;
    private hasState;
    private hasGitlinks;
    private lastStatus;
    private gitIdentityKey;
    private indexPath;
    private statHints;
    private canonicalCache;
    constructor(root: string, runGit?: GitRunner);
    /** Mark paths as possibly changed. Content is verified by the next refresh. */
    invalidate(paths: readonly string[]): void;
    refresh(options?: WorktreeIndexRefreshOptions): Promise<WorktreeIndex>;
    /** Inputs for the immutable snapshot key; excludes the invalidation counter. */
    snapshotKeyInputs(): WorktreeSnapshotKeyInputs;
    /** Deterministic digest over identities, HEAD/index state and verified inputs. */
    canonicalDigest(): string;
    private identity;
    private gitDigest;
    private runRefresh;
    private statHintsMatch;
    private workingDigest;
}
