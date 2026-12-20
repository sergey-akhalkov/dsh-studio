import type { ToolDefinition, ToolRunContext } from '@deepseek-ai/dsh-tools';
import { type CommandRunner } from './command.js';
import { type BacklogConfig } from './config.js';
import { type IssueSessionApi } from './issue-delivery.js';
import type { ScheduleApi } from './schedule.js';
import { type IdentityRecord } from './state.js';
/**
 * The proposal job: approved-only issue selection, change artifact creation on
 * a proposal branch, and the app-authored plan pull request. Every selection
 * exclusion, the per-run cap, and the `Fixes`/`Refs` split live here so two
 * runs can never disagree about what the automation is allowed to propose.
 */
/**
 * shortcut: the proposal target branch is `main`; make it a registry key when a
 * repository needs another base branch.
 */
export declare const TARGET_BRANCH = "main";
/** A GitHub issue-closing keyword: a pull-request body must carry none of them. */
export declare const CLOSING_KEYWORD: RegExp;
/** One GitHub issue as the selection reads it. */
export interface ProposalIssue {
    readonly number: number;
    readonly title: string;
    readonly labels: readonly string[];
}
/** Why one approved (or waiting) issue produced no candidate. */
export type ProposalSkipReason = 'approval' | 'live proposal' | 'active change' | 'archived unreleased' | 'already proposed' | 'owner authorization' | 'explicit request' | 'label-driven wait';
export interface ProposalCandidate {
    readonly issue: number;
    readonly title: string;
    readonly request?: 'explore' | 'propose' | 'apply';
    readonly requestEventId?: string;
}
export interface ProposalSkipped {
    readonly issue: number;
    readonly title: string;
    readonly reason: ProposalSkipReason;
    readonly detail?: string;
}
export interface ProposalSelection {
    readonly targetBranch: string;
    readonly candidates: readonly ProposalCandidate[];
    readonly skipped: readonly ProposalSkipped[];
}
export interface SelectionInput {
    readonly root: string;
    readonly config: BacklogConfig;
    readonly gh: CommandRunner;
    readonly git: CommandRunner;
    readonly token: string;
    /** The run this selection belongs to; `prepare` and `open` answer to it. */
    readonly runId: string;
    /** The clock the run authority is checked against; tests pin it. */
    readonly now?: () => number;
    readonly signal?: AbortSignal;
}
/** One archived change that names an issue, with its target-branch directory. */
export interface ArchivedOwner {
    readonly name: string;
    readonly path: string;
}
export interface TargetChanges {
    readonly active: ReadonlyMap<number, string>;
    readonly archived: ReadonlyMap<number, readonly ArchivedOwner[]>;
}
/**
 * Read the change directories on the fetched target branch and the issues their
 * active and archived `Fixes #<n>` lines name. The remote tree is the authority,
 * so a local branch behind the remote cannot hide an owner. Only the proposal
 * paths count against the bound: a repository with many change files but few
 * proposals must still be selectable.
 */
export declare function readTargetChanges(git: CommandRunner, root: string, targetBranch?: string, signal?: AbortSignal): Promise<TargetChanges>;
/**
 * Select the approved issues one proposal run may propose. Every approved issue
 * that produces no candidate is reported with the exclusion that stopped it.
 */
export declare function selectProposalCandidates(input: SelectionInput): Promise<ProposalSelection>;
/** The proposal branch of one change. */
export declare function proposalBranch(name: string): string;
export interface PrepareInput {
    readonly root: string;
    readonly name: string;
    readonly git: CommandRunner;
    readonly gh: CommandRunner;
    readonly token: string;
    /** The approval label every selected issue must still carry. */
    readonly approval: string;
    readonly runId: string;
    readonly now?: () => number;
    readonly signal?: AbortSignal;
}
export interface PreparedChange {
    readonly change: string;
    readonly branch: string;
    readonly created: string;
}
/**
 * Create the proposal branch from the fetched target branch and write the plan's
 * created date. The run gate holds the checkout lock and the current approval
 * label for the whole step, so a branch switch cannot land in the middle of
 * another session's HEAD work and a revoked issue creates no branch. A change
 * that already exists on the target branch or in the working copy is refused
 * before the switch, and the metadata is created exclusively so it is never
 * overwritten.
 */
export declare function prepareChange(input: PrepareInput): Promise<PreparedChange>;
/** The optional review-status service the workflows engine provides. */
export interface ReviewStatusApi {
    summaries(workspace: string, changes: readonly string[]): Promise<Readonly<Record<string, unknown>>>;
}
export interface OpenProposalInput {
    readonly root: string;
    readonly config: BacklogConfig;
    readonly name: string;
    readonly issues: readonly number[];
    readonly title: string;
    readonly body?: string;
    readonly gh: CommandRunner;
    readonly git: CommandRunner;
    readonly openspec: CommandRunner;
    readonly token: string;
    /** The run that holds the checkout lock and recorded the selection. */
    readonly runId: string;
    readonly reviews?: ReviewStatusApi;
    readonly identity?: IdentityRecord;
    /** The clock the run authority is checked against; tests pin it. */
    readonly now?: () => number;
    readonly signal?: AbortSignal;
}
export interface OpenedProposal {
    readonly number: number;
    readonly url: string;
    readonly branch: string;
    readonly head: string;
}
/** The `git push` environment the app installation token travels in, never an argument. */
export declare function pushEnvironment(token: string, base?: NodeJS.ProcessEnv): NodeJS.ProcessEnv;
/**
 * The HTTPS URL of a GitHub origin, whatever transport the clone used. The app
 * token only rides an `https://github.com/` header, so an SSH origin must never
 * be pushed directly with the machine's SSH credentials.
 */
export declare function githubHttpsUrl(remote: string): string | undefined;
/**
 * Verify the committed plan, run the strict OpenSpec validation and the current
 * whole-spec `PASS` gate, then push the branch and open the one app-authored
 * `Refs`-only pull request for this change.
 */
export declare function openProposal(input: OpenProposalInput): Promise<OpenedProposal>;
/** One comment from an issue discussion, read across every GitHub page. */
export interface IssueDiscussionComment {
    readonly id: number | string;
    readonly author: string;
    readonly body: string;
    readonly createdAt?: string;
}
/**
 * Read the complete issue discussion, including exploration reports on later
 * pages. An unreadable page fails closed instead of preparing a plan from
 * partial context.
 */
export declare function readIssueDiscussion(input: {
    readonly root: string;
    readonly gh: CommandRunner;
    readonly token: string;
    readonly issue: number;
    readonly signal?: AbortSignal;
}): Promise<readonly IssueDiscussionComment[]>;
/**
 * Repair a proposal pull request's missing issue backlink before the issue's
 * transition records completion. The edited body is read back and must carry
 * one exact standalone `Refs #<n>` line per covered issue.
 */
export declare function repairProposalBacklink(input: {
    readonly root: string;
    readonly gh: CommandRunner;
    readonly token: string;
    readonly number: number;
    readonly issues: readonly number[];
    readonly signal?: AbortSignal;
}): Promise<{
    readonly action: 'repaired' | 'unchanged';
    readonly body: string;
}>;
export interface ProposalToolDeps {
    readonly resolveRoot: (exec: ToolRunContext) => string;
    readonly gh: CommandRunner;
    readonly git: CommandRunner;
    readonly openspec: CommandRunner;
    readonly token: (root: string, signal?: AbortSignal) => Promise<string>;
    readonly reviews: () => ReviewStatusApi | undefined;
    /** Delivers the published result to bound persistent issue sessions. */
    readonly sessions?: () => IssueSessionApi | undefined;
    /** Establishes missing persistent issue tasks for the published issues. */
    readonly schedule?: () => ScheduleApi | undefined;
    /** The calling Host session, so its own issue is not prompted twice. */
    readonly callerSessionId?: (exec: ToolRunContext) => string | undefined;
    /** Registry reader used by the tool; tests replace it. */
    readonly readConfig?: (root: string) => BacklogConfig;
    readonly now?: () => number;
}
/** The proposal job tool: select, prepare, and open. */
export declare function buildProposalTool(deps: ProposalToolDeps): ToolDefinition;
