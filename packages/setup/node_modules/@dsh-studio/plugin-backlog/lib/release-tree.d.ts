import { type CommandRunner } from './command.js';
/** Cleanup Git reads and restores stay bounded without inheriting a cancelled signal. */
export declare const RELEASE_CLEANUP_TIMEOUT_MS = 30000;
/** Hash one prepared content version; cleanup restores only content still matching its hash. */
export declare function releaseContentDigest(content: string | Uint8Array): string;
export interface ReleasePreparationInput {
    readonly root: string;
    readonly git: CommandRunner;
    readonly runner: CommandRunner;
    /** The planned remote head; preparation refuses any other checkout state. */
    readonly head: string;
    readonly version: string;
    /** The planner-confirmed lower boundary; omitted only by standalone callers. */
    readonly baselineTag?: string;
    /** The notes text the Host rendered from verified evidence. */
    readonly notes: string;
    readonly signal?: AbortSignal;
}
export interface PreparedReleaseTree {
    readonly ok: boolean;
    readonly reason?: string;
    readonly version: string;
    readonly head: string;
    readonly notesPath: string;
    readonly notesFile: string;
    readonly tree?: string;
    readonly unexpected: readonly string[];
    /** Digests of approved paths whose content was confirmed as this preparation's own. */
    readonly owned: Readonly<Record<string, string>>;
}
/** One `git status --porcelain -z` entry. */
export interface ReleaseOutputEntry {
    readonly status: string;
    readonly path: string;
}
/** Parse a null-terminated status list, keeping the new path of a rename. */
export declare function parseStatus(text: string): ReleaseOutputEntry[];
export declare function approvedReleaseOutputs(version: string, root?: string): (path: string) => boolean;
/** Every path the prepared tree may not contain, with the change it would carry. */
export declare function releaseOutputProblems(entries: readonly ReleaseOutputEntry[], version: string, root?: string): string[];
/** Compute the exact tree of the prepared worktree against `head` without touching the real index. */
export declare function preparedTreeSha(input: {
    readonly root: string;
    readonly git: CommandRunner;
    readonly head: string;
    readonly paths: readonly string[];
    readonly signal?: AbortSignal;
}): Promise<string | undefined>;
/**
 * Prepare the release tree on the pinned automation checkout.
 *
 * The caller holds the checkout lock: this function mutates HEAD's working
 * tree, never the owner's checkout.
 */
export declare function prepareReleaseTree(input: ReleasePreparationInput): Promise<PreparedReleaseTree>;
