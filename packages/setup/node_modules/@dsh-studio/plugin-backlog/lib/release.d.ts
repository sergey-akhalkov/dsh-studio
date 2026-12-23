import { type CommandRunner } from './command.js';
import { type ReleaseObservation } from './release-status.js';
export type ReleaseBump = 'patch' | 'minor';
export type ReleaseClassification = 'empty' | 'breaking' | 'feature' | 'maintenance';
export type ReleaseDecision = 'no_changes' | 'planned' | 'blocked';
export type ContributionPath = 'direct' | 'pull-request' | 'automation';
/** The verified lower boundary of the release window. */
export interface ReleaseBaseline {
    readonly tag: string;
    readonly commit: string;
    readonly version: string;
}
export interface ReleaseCommit {
    readonly sha: string;
    readonly subject: string;
    readonly path: ContributionPath;
}
export interface ReleasePullRequest {
    readonly number: number;
    readonly title: string;
    /** The change an automation implementation pull request carries. */
    readonly change?: string;
    readonly automation: boolean;
}
/** One archived change the window adds, with the issues its proposal fixes. */
export interface ReleaseChange {
    readonly name: string;
    readonly directory: string;
    readonly issues: readonly number[];
    /** A bounded summary of the archived proposal for the release-note skill. */
    readonly summary: string;
}
export interface ReleaseWindowPlan {
    readonly decision: ReleaseDecision;
    readonly reason: string;
    readonly classification: ReleaseClassification;
    readonly head: string;
    readonly baseline?: ReleaseBaseline;
    readonly commits: readonly ReleaseCommit[];
    readonly pullRequests: readonly ReleasePullRequest[];
    readonly changes: readonly ReleaseChange[];
    readonly changedFiles: readonly string[];
    readonly filesTruncated: boolean;
    readonly issues: readonly number[];
    readonly excludedIssues: readonly number[];
    readonly blockers: readonly string[];
    /** A competing open release pull request defers publication, never the plan. */
    readonly deferred: boolean;
    /** The window carries only merged dependency maintenance. */
    readonly dependencyOnly?: boolean;
    readonly competingReleasePullRequest?: number;
    readonly bump?: ReleaseBump;
    readonly version?: string;
    /** An unfinished previous release that blocks a new release. */
    readonly recovery?: ReleaseRecovery;
}
/** The read-only recovery state of the previous release, without persisting or escalating. */
export interface ReleaseRecovery {
    readonly phase: ReleaseObservation['phase'];
    readonly reason: string;
    readonly recoveryStage?: ReleaseObservation['recoveryStage'];
    readonly incident?: string;
    readonly version?: string;
    readonly tag?: string;
}
export interface ReleasePlannerInput {
    readonly root: string;
    readonly git: CommandRunner;
    /** The GitHub CLI seam for published releases, pull requests, and issue labels. */
    readonly gh?: CommandRunner;
    readonly token?: string;
    /** The GitHub App identity whose authored merges are confirmed implementation merges. */
    readonly appLogin?: string;
    readonly appAccountId?: number | string;
    /** The repository script seam; the real command runner by default. */
    readonly runner?: CommandRunner;
    /** Compatibility concerns the Host recorded for this window; each one blocks the release. */
    readonly concerns?: readonly string[];
    readonly signal?: AbortSignal;
}
interface PaginatedGhInput {
    readonly gh: CommandRunner;
    readonly root: string;
    readonly tokenOptions: {
        readonly cwd: string;
        readonly env?: NodeJS.ProcessEnv;
        readonly signal?: AbortSignal;
    };
    readonly endpoint: string;
    readonly what: string;
}
/** A complete GitHub Release record as the Releases list prints it. */
export interface GitHubReleaseEntry {
    readonly tag_name: string;
    readonly draft: boolean;
    readonly prerelease: boolean;
    readonly published_at: string | null;
}
export declare function paginatedGhApi(input: PaginatedGhInput): Promise<unknown[]>;
export declare function paginatedReleases(input: PaginatedGhInput): Promise<GitHubReleaseEntry[]>;
/** The next version for a bump; a prerelease releases its own core version on a patch batch. */
export declare function nextVersion(current: string, bump: ReleaseBump): string;
/** A bounded plain-text summary of one archived proposal for release notes. */
export declare function proposalSummary(text: string): string;
export interface ChangeClassification {
    readonly addsCapability: boolean;
    /** An explicit substantive breaking declaration, when the text carries one. */
    readonly breaking?: boolean;
    /** The removed capability or requirement, when the change removes one. */
    readonly removal?: string;
}
/**
 * Classify one completed change from its proposal and delta specs. An empty
 * template section or negated declaration is not evidence; a removed
 * capability, removed requirement, or explicit BREAKING declaration is a major
 * decision the owner makes.
 */
export declare function classifyChangeText(text: string): ChangeClassification;
/**
 * An explicit classification a commit message declares outside OpenSpec:
 * conventional `feat:` describes a feature, and any `!` or substantive
 * BREAKING declaration describes a breaking change.
 */
export declare function declaredClassification(subject: string, body: string): 'breaking' | 'feature' | undefined;
export declare function competingReleasePullRequest(input: {
    readonly gh: CommandRunner;
    readonly root: string;
    readonly tokenOptions: {
        readonly cwd: string;
        readonly env?: NodeJS.ProcessEnv;
        readonly signal?: AbortSignal;
    };
}): Promise<number | undefined>;
/** The issues one pull request body names with a standalone `Refs` line in Markdown prose. */
export declare function attributedIssues(body: string): number[];
/**
 * The release plan for the pinned `origin/main` head.
 *
 * A command that cannot read its input fails loudly; a history that cannot
 * establish a consistent baseline, a breaking change, and a missing attribution
 * return a blocked plan, which preparation refuses.
 */
export declare function planReleaseWindow(input: ReleasePlannerInput): Promise<ReleaseWindowPlan>;
export {};
