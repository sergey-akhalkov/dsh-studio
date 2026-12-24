import type { ToolDefinition, ToolRunContext } from '@deepseek-ai/dsh-tools';
import { type CommandRunner } from './command.js';
import { type BacklogConfig } from './config.js';
import { type IssueSessionApi } from './issue-delivery.js';
import { type IssueDiscussionComment } from './proposal.js';
import { type ReleaseBaseline, type ReleaseBump, type ReleaseClassification } from './release.js';
import type { ScheduleApi } from './schedule.js';
import { type ArchiveRecord, type MonitorRecord, type PresentationRecord } from './state.js';
/**
 * The implementation job and the archive path it shares with the monitor. The
 * selection reads the fetched remote target branch's exact tree, composes the
 * capped batch, dispatches the lane worktrees and review starts, opens the one
 * app-authored implementation pull request, and runs the release planning. The
 * archive commit is made here after the agent session ran the standard
 * `openspec archive` shell command through the workflows gate.
 */
/** The implementation target branch. The proposal job uses the same base. */
export declare const TARGET_BRANCH = "main";
/** The implementation branch prefix. */
export declare const IMPLEMENTATION_PREFIX = "automation/impl/";
/** The release pull-request branch prefix. */
export declare const RELEASE_PREFIX = "automation/release/";
/**
 * shortcut: one configured cap covers changes, and the lane cap is fixed here;
 * add a `lanes` registry key when a repository needs another lane bound.
 */
export declare const LANE_CAP = 4;
/** The assignment-aware status request the workflows engine accepts. */
export interface AssignmentReviewRequest {
    readonly change: string;
    readonly worktree?: string;
    readonly startingRevision?: string;
    readonly kind: 'whole-spec' | 'section' | 'task' | 'integration';
    readonly sectionKey?: string;
    readonly headingOrdinal?: number;
    readonly taskId?: string;
    readonly assignedTaskIds?: readonly string[];
    readonly runId?: string;
    readonly reviewedInputsDigest?: string;
}
/** The read-only assignment status returned by the workflows engine. */
export interface AssignmentReviewStatus {
    readonly status: 'current-pass' | 'current-findings' | 'current-error' | 'pending' | 'missing' | 'stale';
    readonly current: boolean;
    readonly checkedTaskIds?: readonly string[];
    readonly runId?: string;
    readonly reason: string;
}
/** The review-status service the workflows engine provides. */
export interface ReviewStatusApi {
    summaries(workspace: string, changes: readonly string[]): Promise<Readonly<Record<string, unknown>>>;
    /** The current integration-review PASS the archive needs; read-only. */
    integrationPass?(workspace: string, change: string): Promise<boolean>;
    /** The shared readiness and durable merge state from the workflows service. */
    integrationStatus?(workspace: string, change: string): Promise<{
        readonly readiness: {
            readonly ready: boolean;
            readonly state: string;
            readonly detail: string;
            readonly remedy: string;
        };
        readonly state: 'ready' | 'review-required';
        readonly conflictAt?: {
            readonly baseHead: string;
            readonly branchHead: string;
        };
    }>;
    /**
     * The current task-review verdict of the requested tasks.md sections in one
     * workspace. A unit that never settled has no entry.
     */
    sectionVerdicts?(workspace: string, change: string, sections: readonly string[]): Promise<Readonly<Record<string, 'PASS' | 'FINDINGS' | 'ERROR'>>>;
    /** Assignment-aware status bound to the dispatch worktree, revision, section and tasks. */
    assignmentStatus?(workspace: string, request: AssignmentReviewRequest): Promise<AssignmentReviewStatus>;
}
/** The workflows merge gate service consumed without importing its runtime. */
export interface MergeGateApi {
    authorize(input: {
        readonly workspace: string;
        readonly change: string;
        readonly branch: string;
        readonly base: string;
    }): Promise<{
        readonly ok: true;
    } | {
        readonly ok: false;
        readonly reason: string;
    }>;
    baseUpdate(input: {
        readonly workspace: string;
        readonly change: string;
        readonly branch: string;
        readonly base: string;
        readonly signal?: AbortSignal;
    }): Promise<{
        readonly ok: true;
        readonly head: string;
        readonly transition: 'no-op' | 'updated';
    } | {
        readonly ok: false;
        readonly reason: string;
        readonly conflict?: {
            readonly baseHead: string;
            readonly branchHead: string;
        };
    }>;
}
/** The read-only receipt check and the signing action the workflows Host provides. */
export interface AutomationReceiptApi {
    verify(input: {
        readonly workspace: string;
        readonly change: string;
        readonly digest?: string;
        readonly commit: string;
        readonly signal?: AbortSignal;
    }): Promise<{
        readonly ok: true;
        readonly digest: string;
        readonly kind: string;
    } | {
        readonly ok: false;
        readonly reason: string;
    }>;
    planDigest(input: {
        readonly workspace: string;
        readonly change: string;
        readonly commit: string;
        readonly signal?: AbortSignal;
    }): Promise<string | undefined>;
    /** The owner-review signing action; the monitor never supplies review facts. */
    issue(input: {
        readonly workspace: string;
        readonly change: string;
        readonly presentation: {
            readonly headSha: string;
            readonly presentedAt: string;
        };
        readonly reviews: readonly {
            readonly id: number | string;
            readonly login: string;
            readonly state: string;
            readonly commitId: string;
            readonly submittedAt: string;
        }[];
        readonly checks: readonly {
            readonly name: string;
            readonly status: string;
            readonly conclusion: string | null;
        }[];
        readonly ownerLogin: string;
        readonly appLogin: string;
        readonly signal?: AbortSignal;
    }): Promise<{
        readonly ok: true;
        readonly digest: string;
        readonly kind: string;
    } | {
        readonly ok: false;
        readonly reason: string;
    }>;
}
/** The live time source every safe-point check reads; never a pinned number. */
type Clock = () => number;
/** The incompatible integrationPass response, or undefined when it is a boolean. */
export declare function integrationPassContractError(value: unknown): string | undefined;
/** The incompatible integrationStatus response shape, or undefined when it is coherent. */
export declare function integrationStatusContractError(value: unknown): string | undefined;
/** The incompatible merge-authorization response shape, or undefined when coherent. */
export declare function mergeAuthorizationContractError(value: unknown): string | undefined;
/** The incompatible merge-gate base-update response shape, or undefined when coherent. */
export declare function mergeBaseUpdateContractError(value: unknown): string | undefined;
/** One pull-request review as GitHub reports it: the CLI may report a string id. */
export interface OwnerReview {
    readonly id: number | string;
    /** The GraphQL review node id when GitHub reports the REST numeric id as `id`. */
    readonly nodeId?: string;
    readonly login: string;
    readonly state: string;
    readonly commitId: string;
    readonly submittedAt: string;
    readonly body?: string;
}
/**
 * The standing owner APPROVED review on the presented head: the owner (never
 * the app) approved the presented commit after its presentation. The monitor
 * decision and the archive authority share this one filter; the archive stage
 * additionally refuses a later changes-requested review.
 */
export declare function ownerApprovalOnHead(input: {
    readonly reviews: readonly OwnerReview[];
    readonly presentation: PresentationRecord | undefined;
    readonly ownerLogin: string;
    readonly appLogin: string;
}): OwnerReview | undefined;
/** One file of a change read from the target tree. */
export interface TreeChange {
    readonly change: string;
    /** Change-relative slash paths to their text. */
    readonly files: ReadonlyMap<string, string>;
    readonly created?: string;
    readonly capabilities: readonly string[];
    readonly packages: readonly string[];
    /** tasks.md level-2 sections with at least one unchecked task. */
    readonly lanes: readonly string[];
    readonly complete: boolean;
    readonly unchecked: boolean;
}
/** Read one commit's change directories without touching the working copy. */
export declare function readTargetTree(input: {
    readonly root: string;
    readonly git: CommandRunner;
    readonly branch?: string;
    readonly signal?: AbortSignal;
}): Promise<{
    readonly sha: string;
    readonly changes: ReadonlyMap<string, TreeChange>;
}>;
/** One change eligible for implementation this tick. */
export interface ImplementationCandidate {
    readonly change: string;
    readonly created: string;
    readonly digest: string;
    readonly capabilities: readonly string[];
    readonly packages: readonly string[];
    readonly lanes: readonly string[];
}
export type ImplementationSkipReason = 'incomplete plan' | 'no unchecked tasks' | 'strict validation' | 'receipt' | 'open implementation pull request' | 'pending publication' | 'live claim' | 'label-driven wait';
export interface ImplementationSkipped {
    readonly change: string;
    readonly reason: ImplementationSkipReason;
    readonly detail?: string;
}
export interface ImplementationSelection {
    readonly targetBranch: string;
    readonly sha: string;
    readonly candidates: readonly ImplementationCandidate[];
    readonly skipped: readonly ImplementationSkipped[];
}
export interface SelectionInput {
    readonly root: string;
    readonly config: BacklogConfig;
    readonly git: CommandRunner;
    readonly gh: CommandRunner;
    readonly openspec: CommandRunner;
    readonly token: string;
    readonly receipts: AutomationReceiptApi;
    /** The run that holds the checkout lock; selection switches the checkout. */
    readonly runId: string;
    readonly now?: number;
    /** The live clock the lock re-verification reads; never the pinned `now`. */
    readonly clock?: Clock;
    readonly signal?: AbortSignal;
}
/**
 * Select the changes one implementation tick may start. Selection is made from
 * the fetched remote target branch's exact tree, so a local branch behind the
 * remote cannot hide a merged plan; every skipped change is reported.
 */
export declare function selectEligibleChanges(input: SelectionInput): Promise<ImplementationSelection>;
export interface BatchPlan {
    /** The batch this tick starts: the oldest capped slot. */
    readonly batch: readonly ImplementationCandidate[];
    /** Eligible changes that wait for a later tick. */
    readonly waiting: readonly ImplementationCandidate[];
}
/**
 * Compose the one batch this tick may start. Candidates are already oldest
 * first; a change sharing a package or a capability never joins a batch, the
 * change cap bounds the batch, and the lane cap counts the tasks.md sections
 * with unchecked work. The rest of the candidates wait for a later tick.
 */
export declare function composeBatches(candidates: readonly ImplementationCandidate[], options: {
    readonly changeCap?: number;
    readonly laneCap?: number;
}): BatchPlan;
export interface DirectImplementationInput {
    readonly root: string;
    readonly config: BacklogConfig;
    readonly git: CommandRunner;
    readonly gh: CommandRunner;
    readonly token: string;
    readonly runId: string;
    readonly change: string;
    readonly issues: readonly number[];
    readonly now?: () => number;
    readonly clock?: Clock;
    readonly signal?: AbortSignal;
}
/**
 * Record an authenticated owner `openspec-apply` request for an issue without
 * an adopted proposal. The authorization is bound to the event, issues, change,
 * and fetched target revision; it requires no prior receipt and grants no
 * archive or merge authority.
 */
export declare function startDirectImplementation(input: DirectImplementationInput): Promise<{
    readonly ok: boolean;
    readonly reason?: string;
    readonly sha?: string;
    readonly change?: string;
    readonly issues?: readonly number[];
    readonly events?: Readonly<Record<string, string>>;
    readonly branch?: string;
    readonly discussions?: Readonly<Record<string, readonly IssueDiscussionComment[]>>;
}>;
/** The successive groups of at most `cap` lanes one wide change dispatches. */
export declare function laneGroups(lanes: readonly string[], cap?: number): string[][];
/** The lane worktree branch of one change lane. */
export declare function laneBranch(change: string, lane: number): string;
/** The implementation branch of one change. */
export declare function implementationBranch(change: string): string;
/** The workflows lane-handoff record stored in a change worktree. */
export declare function laneHandoffFile(workspace: string, change: string): string;
/**
 * Carry the automation checkout's current whole-spec PASS into a dedicated
 * change worktree, rebound to its canonical path. Integration records and merge
 * state are never carried; a worktree-local record is never overwritten.
 */
export declare function seedChangeSpecPass(input: {
    readonly root: string;
    readonly workspace: string;
    readonly change: string;
    readonly commit: string;
    readonly receipts: AutomationReceiptApi;
    readonly signal?: AbortSignal;
}): Promise<boolean>;
export declare function resolveChangeWorkspace(input: {
    readonly root: string;
    readonly change: string;
    readonly git: CommandRunner;
    readonly signal?: AbortSignal;
}): Promise<string>;
/** Record the dispatched lanes and, when readable, their delivered lane heads. */
export declare function writeLaneHandoff(input: {
    readonly workspace: string;
    readonly change: string;
    readonly git: CommandRunner;
    readonly lanes: readonly {
        readonly tag: string;
        readonly worktree?: string;
    }[];
    readonly signal?: AbortSignal;
}): Promise<void>;
export interface LaneDispatch {
    readonly change: string;
    readonly lane: number;
    readonly title: string;
    readonly branch: string;
    readonly worktree: string;
    /** The tagged worker name and its `lane-tag: <change>#<n>` description. */
    readonly worker: string;
    readonly tag: string;
    /** A task outside every section is its own individual review unit. */
    readonly kind?: 'section' | 'task';
    readonly taskId?: string;
}
export interface DispatchInput {
    readonly root: string;
    readonly change: string;
    readonly git: CommandRunner;
    /** The target commit the selection verified: the branch base and the claim must both name it. */
    readonly sha: string;
    /** The lane titles the tasks.md sections name; one lane each. */
    readonly lanes: readonly string[];
    /** The run that owns the claim; only its live, confirmed claim may dispatch. */
    readonly runId: string;
    /** The workflows receipt check: dispatch re-verifies the selected revision. */
    readonly receipts: AutomationReceiptApi;
    /** The workflows review status: direct plans need a current whole-spec PASS. */
    readonly reviews?: ReviewStatusApi;
    /** The OpenSpec validator for a direct plan's committed strict validation. */
    readonly openspec?: CommandRunner;
    readonly signal?: AbortSignal;
    readonly now?: number;
    /** The live clock every pre-write lock check reads; never the pinned `now`. */
    readonly clock?: Clock;
}
/**
 * Create the implementation branch and one worktree per lane. The lane workers
 * stay outside the checkout lock; only the integration of their branches later
 * touches the implementation branch.
 */
export declare function dispatchLanes(input: DispatchInput): Promise<LaneDispatch[]>;
/** One explicit `workflows start` the skill must issue for a due unit. */
export interface LaneReviewStart {
    readonly change: string;
    readonly definition: 'task-review';
    readonly section?: string;
    readonly task?: string;
}
/** The explicit review starts for a dispatched set of lanes. */
export declare function laneReviewStarts(change: string, lanes: readonly string[]): LaneReviewStart[];
/** Explicit review starts matching what dispatch actually assigned. */
export declare function laneReviewStartsFor(change: string, dispatches: readonly LaneDispatch[]): LaneReviewStart[];
export type LaneVerdict = 'PASS' | 'FINDINGS' | 'ERROR' | 'PENDING';
export interface LaneReview {
    readonly change: string;
    readonly unit: string;
    readonly verdict: LaneVerdict;
}
export interface LaneAdvance {
    readonly done: boolean;
    /** The first non-PASS verdict; the run stops and writes no verdict of its own. */
    readonly stop?: LaneReview;
    readonly pending: readonly LaneReview[];
}
/**
 * Advance the lane wait. Only a current `PASS` completes a lane; a `FINDINGS`
 * or `ERROR` stops the run with the engine's verdict, and a pending unit keeps
 * the wait. The job never writes a verdict.
 */
export declare function advanceLanes(reviews: readonly LaneReview[]): LaneAdvance;
/**
 * The verdict of each lane that was actually started, read from that lane's own
 * worktree: only a settled task review has a verdict, and a lane whose unit never
 * settled stays pending. A lane whose worktree the dispatch never created never
 * settles either, so it can never complete the wait.
 */
export declare function laneReviews(input: {
    readonly root: string;
    readonly change: string;
    readonly reviews: ReviewStatusApi;
}): Promise<LaneReview[]>;
/** The `git push` environment the app installation token travels in, never an argument. */
export declare function pushEnvironment(token: string, base?: NodeJS.ProcessEnv): NodeJS.ProcessEnv;
/**
 * The HTTPS GitHub URL every app push uses: the installation token only rides an
 * `https://github.com/` header, so an SSH or foreign origin is never pushed with
 * the machine's own credentials.
 */
export declare function appPushUrl(input: {
    readonly root: string;
    readonly git: CommandRunner;
    readonly signal?: AbortSignal;
}): Promise<string>;
/**
 * The change name an archive directory carries: the creation date prefix is
 * removed exactly once, and the rest must match the change name in full, so
 * `2026-07-03-add-auth` is never the archive of `auth`.
 */
export declare function archivedChangeName(directory: string): string;
export interface ImplementationPullRequestInput {
    readonly root: string;
    readonly config: BacklogConfig;
    readonly change: string;
    readonly git: CommandRunner;
    readonly gh: CommandRunner;
    readonly token: string;
    readonly title: string;
    readonly body?: string;
    /** The workflows task-review coverage every checked task must pass. */
    readonly reviews: ReviewStatusApi;
    /** The run that holds the checkout lock; a lost lock publishes nothing. */
    readonly runId: string;
    readonly now?: number;
    /** The live clock every pre-write lock check reads; never the pinned `now`. */
    readonly clock?: Clock;
    readonly signal?: AbortSignal;
}
export interface OpenedPullRequest {
    readonly number: number;
    readonly url: string;
    readonly branch: string;
    readonly head: string;
    readonly issues: readonly number[];
}
export declare function openImplementationPullRequest(input: ImplementationPullRequestInput): Promise<OpenedPullRequest>;
export interface ArchiveIo {
    readonly root: string;
    readonly change: string;
    readonly pullRequest: number;
    readonly git: CommandRunner;
    /** The GitHub seam: the archive stages read the pull request's live head. */
    readonly gh: CommandRunner;
    readonly receipts: AutomationReceiptApi;
    /**
     * The workflows integration-review status. The implementation tool always
     * supplies it; a caller that omits it has already gated the archive in its own
     * plan (the monitor reads `integrationPass` before it plans the archive).
     */
    readonly reviews?: ReviewStatusApi;
    /** The shared managed merge/base-update service, when the host provides it. */
    readonly mergeGate?: MergeGateApi;
    readonly runId: string;
    /** The app installation token for the ordinary push. */
    readonly token: string;
    /**
     * The job that acquired the checkout lock. The implementation tool names it;
     * the monitor's shared path leaves it to the run id alone.
     */
    readonly job?: string;
    readonly now?: number;
    /** The live clock every pre-write lock check reads; never the pinned `now`. */
    readonly clock?: Clock;
    /** Required checks on H1 for an adoption issuance when verification is missing. */
    readonly checks?: readonly {
        readonly name: string;
        readonly status: string;
        readonly conclusion: string | null;
    }[];
    readonly signal?: AbortSignal;
}
/** The preparation record that ties an H2 commit to this pull request's H1. */
export interface ArchivePreparation {
    readonly change: string;
    readonly pullRequest: number;
    readonly h1: string;
    readonly reviewId: number | string;
    readonly digest: string;
    readonly preparedAt: string;
}
/** The saved archive preparation binding for one pull request, when readable. */
export declare function readArchivePreparation(root: string, pullRequest: number): Promise<ArchivePreparation | undefined>;
/** Verify one committed archive H2 relative to H1 using its Git tree. */
export declare function verifyArchiveCommit(input: {
    readonly git: CommandRunner;
    readonly workspace: string;
    readonly h1: string;
    readonly h2: string;
    readonly change: string;
    readonly signal?: AbortSignal;
}): Promise<{
    readonly ok: true;
} | {
    readonly ok: false;
    readonly reason: string;
}>;
/**
 * Verify the H1 approval, the live GitHub head, the local head, and the
 * archive-time receipt digest, then leave the standard archive command to the
 * agent session so the workflows pre-execute gate applies. Nothing is committed
 * here.
 */
export declare function prepareArchive(input: ArchiveIo): Promise<{
    readonly ok: boolean;
    readonly reason?: string;
    readonly h1?: string;
    readonly branch?: string;
    readonly command?: string;
}>;
export interface ArchiveCommitInput extends ArchiveIo {
    /** The owner-approved pre-archive head; the archive is made on it. */
    readonly h1: string;
}
/**
 * Commit and push the archive the agent session produced with the standard
 * `openspec archive` command. The change directory must have moved under
 * `openspec/changes/archive/` and the working tree must contain no other staged
 * change; the archive commit is the H2 the owner reviews before the merge.
 */
export declare function commitArchive(input: ArchiveCommitInput): Promise<{
    readonly ok: boolean;
    readonly reason?: string;
    readonly h2?: string;
    readonly record?: ArchiveRecord;
}>;
/**
 * The unarchive path: a remark after the archive commit cancels the pending
 * merge, restores the change under `openspec/changes/<name>/`, and pushes a new
 * head. The affected reviews re-run and a new approval is required.
 */
export declare function unarchiveChange(input: ArchiveIo): Promise<{
    readonly ok: boolean;
    readonly reason?: string;
    readonly head?: string;
    readonly resumed?: boolean;
}>;
/** The durable issue closeout plan required before an archive is published. */
export declare function closeoutPlanFile(root: string, change: string): string;
/** Record the closeout plan naming every issue an archived change resolves. */
export declare function writeCloseoutPlan(root: string, change: string, issues: readonly number[]): Promise<void>;
export type { ReleaseBump } from './release.js';
export { nextVersion } from './release.js';
export interface ReleasePlan {
    readonly action: 'none' | 'open' | 'update' | 'stop';
    readonly reason: string;
    readonly merged: readonly number[];
    readonly head?: string;
    readonly baseline?: ReleaseBaseline;
    readonly classification?: ReleaseClassification;
    readonly issues?: readonly number[];
    readonly excludedIssues?: readonly number[];
    readonly bump?: ReleaseBump;
    readonly version?: string;
    readonly major?: string;
    readonly deferred?: boolean;
    readonly competingReleasePullRequest?: number;
}
export interface ReleaseInput {
    readonly root: string;
    readonly git: CommandRunner;
    readonly gh: CommandRunner;
    readonly token: string;
    readonly runner?: CommandRunner;
    readonly now?: number;
    readonly signal?: AbortSignal;
}
/**
 * Recompute the batched release plan through the shared daily release planner:
 * the same published window, classification, issue attribution, and version
 * decision the daily job uses. A major change stops for the owner; an open
 * release pull request is updated in place by the owner-controlled path.
 */
export declare function planRelease(input: ReleaseInput): Promise<ReleasePlan>;
export interface ReleasePullRequestInput extends ReleaseInput {
    readonly config: BacklogConfig;
    readonly version: string;
    readonly body: string;
    /** The run that holds the checkout lock; a lost lock publishes nothing. */
    readonly runId: string;
    /** The live clock every pre-write lock check reads; never the pinned `now`. */
    readonly clock?: Clock;
    /** Fresh token provider; every external write asks it again. */
    readonly tokenProvider?: () => Promise<string>;
}
/** Open or update the one app-authored release pull request; the owner merges it. */
export declare function openReleasePullRequest(input: ReleasePullRequestInput): Promise<{
    readonly ok: boolean;
    readonly reason?: string;
    readonly number?: number;
}>;
export interface ImplementationToolDeps {
    readonly resolveRoot: (exec: ToolRunContext) => string;
    readonly gh: CommandRunner;
    readonly git: CommandRunner;
    readonly openspec: CommandRunner;
    readonly token: (root: string, signal?: AbortSignal) => Promise<string>;
    readonly reviews: () => ReviewStatusApi | undefined;
    readonly mergeGate?: () => MergeGateApi | undefined;
    readonly receipts: () => AutomationReceiptApi | undefined;
    /** Delivers the published result to bound persistent issue sessions. */
    readonly sessions?: () => IssueSessionApi | undefined;
    /** Establishes missing persistent issue tasks for the published issues. */
    readonly schedule?: () => ScheduleApi | undefined;
    /** The calling Host session, so its own issue is not prompted twice. */
    readonly callerSessionId?: (exec: ToolRunContext) => string | undefined;
    readonly readConfig?: (root: string) => BacklogConfig;
    readonly now?: () => number;
}
/**
 * The implementation job tool: select, plan, dispatch, status, open, release,
 * and the archive path shared with the monitor. Every GitHub and command call
 * goes through a seam, and the Host never writes a review verdict.
 */
export declare function buildImplementationTool(deps: ImplementationToolDeps): ToolDefinition;
/** Re-exported for the monitor; the archive record is written by `commitArchive`. */
export type { ArchiveRecord, MonitorRecord };
