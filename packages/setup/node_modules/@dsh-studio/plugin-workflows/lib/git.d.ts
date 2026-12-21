/**
 * The bounded git seam shared by the trigger condition's worktree digest and
 * the review snapshot. The shell is never used: arguments are fixed and no
 * user text is interpolated.
 */
/** One fixed-argument git invocation; output is raw bytes so diffs stay lossless. */
export type GitRunner = (args: readonly string[], cwd: string, signal?: AbortSignal, 
/** Extra environment, merged over `process.env`; used for `GIT_INDEX_FILE`. */
env?: Record<string, string>, 
/** Bytes written to the child's stdin and closed; used for `--stdin` path lists. */
stdin?: string | Buffer) => Promise<Buffer>;
export declare class GitError extends Error {
    readonly exitCode?: number | null | undefined;
    constructor(message: string, exitCode?: number | null | undefined);
}
/** The production runner: spawn git with the fixed argument list. */
export declare function defaultGit(args: readonly string[], cwd: string, signal?: AbortSignal, env?: Record<string, string>, stdin?: string | Buffer): Promise<Buffer>;
/** Path entries and diff bytes, ignoring the engine's own state and scratch. */
export declare function ignoredForDigest(path: string): boolean;
export declare function repositoryRoot(cwd: string, runGit: GitRunner, signal?: AbortSignal): Promise<string>;
/** The repository root, or undefined when Git cannot prove it. */
export declare function repositoryRootStrict(cwd: string, runGit: GitRunner, signal?: AbortSignal): Promise<string | undefined>;
/**
 * The implementation-state fingerprint: every dirty implementation file's
 * status code and content plus HEAD's committed implementation tree. Unlike a
 * write observation it sees a shell edit, so a turn-start/close comparison
 * cannot miss one, whether the edit is dirty or already committed. Undefined
 * when git cannot read the tree; the caller then falls back to the write
 * observations.
 */
export declare function implementationFingerprint(cwd: string, runGit: GitRunner, signal?: AbortSignal, notBefore?: number): Promise<string | undefined>;
/** Verified content entries a caller already indexed, keyed by repository-relative path. */
export type WorktreeDigestPreloadedValue = string | {
    /** SHA-256 hex of the current bytes. */
    readonly sha256?: string;
    /** Current bytes, when the caller already holds them. */
    readonly content?: Buffer;
};
export interface WorktreeDigestOptions {
    /** Preloaded `git status --porcelain=v1 -z --untracked-files=all` output. */
    readonly preloadedStatus?: Buffer | string;
    /** Verified content entries from an indexed manifest; avoids re-reading those paths. */
    readonly preloadedEntries?: ReadonlyMap<string, WorktreeDigestPreloadedValue>;
    /** Bypass a warm cache entry and recompute the canonical digest. */
    readonly refresh?: boolean;
}
export interface WorktreeDigestMetrics {
    /** Files read or hashed by a full scan/recompute. */
    readonly filesScanned: number;
    /** Bytes passed through SHA-256 for content digests/canonical hashing. */
    readonly bytesHashed: number;
    /** Warm cache entries validated and reused. */
    readonly cacheHits: number;
    readonly cacheMisses: number;
    readonly fullRecomputes: number;
    /** Files whose content was re-read to verify a warm cache entry. */
    readonly filesVerified: number;
    readonly bytesVerified: number;
    readonly statusCalls: number;
    readonly singleFlightJoins: number;
    readonly cacheEntries: number;
    readonly cachedContentBytes: number;
}
/** Cumulative in-process counters for the incremental worktree digest cache. */
export declare function worktreeDigestMetrics(): WorktreeDigestMetrics;
/** Reset cumulative counters without discarding verified entries. */
export declare function resetWorktreeDigestMetrics(): void;
/** Drop every verified digest entry, or those under one worktree path. */
export declare function clearWorktreeDigestCache(worktree?: string): void;
/**
 * Explicit invalidation hook for tool writes/notifications. With paths, only a
 * worktree entry that actually covers one of them is dropped; the next digest
 * still verifies every remaining file and directory on disk.
 */
export declare function invalidateWorktreeDigest(worktree: string, paths?: readonly string[]): void;
/**
 * The worktree content digest: tracked diffs plus untracked files, ignoring the
 * engine's own `.dsh` and `.tmp` state. Undefined when git cannot read the tree.
 *
 * Concurrent callers share one single-flight computation per worktree. Warm
 * calls re-verify every cached file's content and directory listing instead of
 * trusting stat data, then reuse the canonical digest without another full
 * `git status`/`git diff` walk.
 */
export declare function worktreeDigest(cwd: string, runGit: GitRunner, signal?: AbortSignal, options?: WorktreeDigestOptions): Promise<string | undefined>;
/** A commit id in either the SHA-1 or the SHA-256 object format. */
export declare const COMMIT_ID: RegExp;
/** One commit's identity: its parent ids and its tree id. */
export interface CommitIdentity {
    readonly id: string;
    readonly parents: readonly string[];
    readonly tree: string;
}
/** Resolve one non-empty reference to its commit id; undefined when unreadable. */
export declare function resolveCommit(cwd: string, ref: string, runGit: GitRunner, signal?: AbortSignal): Promise<string | undefined>;
/** One commit's parents and tree; undefined when the commit cannot be read. */
export declare function commitIdentity(cwd: string, commit: string, runGit: GitRunner, signal?: AbortSignal): Promise<CommitIdentity | undefined>;
/**
 * Whether `ancestor` is contained in `descendant`'s history. False for a proven
 * non-ancestor; undefined when git cannot decide (missing objects, bad refs).
 */
export declare function isAncestor(cwd: string, ancestor: string, descendant: string, runGit: GitRunner, signal?: AbortSignal): Promise<boolean | undefined>;
/** The paths Git reports as unmerged in the index; undefined when unreadable. */
export declare function unmergedPaths(cwd: string, runGit: GitRunner, signal?: AbortSignal): Promise<string[] | undefined>;
/**
 * The tree Git produces by merging `left` and `right` automatically. Undefined
 * when the automatic merge conflicts or cannot be computed: the caller refuses
 * rather than reading a partial result.
 */
export declare function automaticMergeTree(cwd: string, left: string, right: string, runGit: GitRunner, signal?: AbortSignal): Promise<string | undefined>;
/** The automatic merge result: a tree, a confirmed conflict, or unavailability. */
export type AutomaticMergeOutcome = {
    readonly kind: 'tree';
    readonly tree: string;
} | {
    readonly kind: 'conflict';
} | {
    readonly kind: 'unavailable';
};
export declare function automaticMergeOutcome(cwd: string, left: string, right: string, runGit: GitRunner, signal?: AbortSignal): Promise<AutomaticMergeOutcome>;
/** One changed path between two commits: its status letter and path. */
export interface CommitChange {
    readonly status: string;
    readonly path: string;
}
/** The committed changes between two commits, without rename detection. */
export declare function commitChanges(cwd: string, from: string, to: string, runGit: GitRunner, signal?: AbortSignal): Promise<CommitChange[] | undefined>;
/** One path's blob id in a commit's tree. */
export interface TreeBlob {
    readonly path: string;
    readonly blob: string;
}
/** The regular blobs under an optional pathspec in one commit's tree. */
export declare function treeBlobs(cwd: string, commit: string, pathspec: readonly string[], runGit: GitRunner, signal?: AbortSignal): Promise<TreeBlob[] | undefined>;
/** The bytes of one blob; undefined when it cannot be read. */
export declare function readBlob(cwd: string, blob: string, runGit: GitRunner, signal?: AbortSignal): Promise<Buffer | undefined>;
/** The first-parent commits from `from` (exclusive) to `to` (inclusive). */
export declare function firstParentCommits(cwd: string, from: string, to: string, runGit: GitRunner, signal?: AbortSignal): Promise<string[] | undefined>;
