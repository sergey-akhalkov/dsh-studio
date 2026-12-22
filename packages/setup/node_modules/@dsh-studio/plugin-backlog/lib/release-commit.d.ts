import type { CommandRunner } from './command.js';
import { type IdentityRecord } from './state.js';
/**
 * The one guarded release commit and the issue-closeout preview comparison.
 *
 * Only the approved release outputs are staged, the staged diff is inspected,
 * the remaining worktree must be clean, and the created commit is read back to
 * bind its parent and tree to the validated plan. Any failed step leaves no
 * new commit behind.
 */
export interface ReleaseCommitMessageInput {
    readonly version: string;
    readonly baselineTag: string;
    readonly head: string;
    readonly occurrence?: string;
    readonly excludedIssues?: readonly number[];
}
/** The exact commit message of an automated release, with its required and optional trailers. */
export declare function releaseCommitMessage(input: ReleaseCommitMessageInput): string;
export type CloseoutPreview = {
    readonly ok: true;
    readonly issues: readonly number[];
} | {
    readonly ok: false;
    readonly reason: string;
};
/** Parse the machine-readable dry-run plan of `scripts/close-issues.ts`. */
export declare function parseCloseoutPreview(text: string): CloseoutPreview;
export interface CloseoutComparison {
    readonly ok: boolean;
    readonly issues: readonly number[];
    readonly reason?: string;
}
/** Compare the dry-run preview with the canonical issue set of the plan. */
export declare function compareCloseoutPreview(text: string, expectedIssues: readonly number[]): CloseoutComparison;
export interface StageAndCommitInput {
    readonly root: string;
    readonly git: CommandRunner;
    readonly head: string;
    readonly version: string;
    readonly baselineTag: string;
    readonly occurrence?: string;
    readonly excludedIssues?: readonly number[];
    /** The tree SHA bound by preparation and validation. */
    readonly expectedTree?: string;
    /** The installed app identity; read from the checkout when omitted. */
    readonly appIdentity?: Pick<IdentityRecord, 'appLogin' | 'appAccountId'>;
    readonly signal?: AbortSignal;
}
export type StageAndCommitResult = {
    readonly ok: true;
    readonly commit: string;
    readonly tree: string;
} | {
    readonly ok: false;
    readonly reason: string;
};
/**
 * Stage exactly the approved release outputs, verify the staged and remaining
 * tree, create the one release commit on the planned parent, and bind its
 * commit and tree SHAs. A failure at any pre-commit step creates no commit.
 */
export declare function stageAndCommitRelease(input: StageAndCommitInput): Promise<StageAndCommitResult>;
