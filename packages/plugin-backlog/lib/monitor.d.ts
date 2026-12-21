import type { ToolDefinition, ToolRunContext } from '@deepseek-ai/dsh-tools';
import type { CommandRunner } from './command.js';
import { type BacklogConfig } from './config.js';
import { type GithubAccount, type GithubApi } from './github.js';
import { type AutomationReceiptApi, type MergeGateApi, type OwnerReview, type ReviewStatusApi } from './implementation.js';
import { type IssueSessionApi } from './issue-delivery.js';
import type { ScheduleApi } from './schedule.js';
import { type ApprovalRecord, type MonitorRecord, type PresentationRecord } from './state.js';
/**
 * The one automation monitor. It reads every open automation pull request,
 * filters the owner's review (the app's own and foreign accounts never count),
 * presents the head, signs the owner approval's receipt through the workflows
 * Host, and merges only a proposal whose checks are green or the archived
 * implementation head the owner approved. A remark updates the branch under the
 * checkout lock, a conflict is resolved by a base merge with an ordinary push,
 * and a stall or a repeated failure escalates once.
 */
/** One pull-request review as the GitHub API reports it. */
export interface MonitorReview extends OwnerReview {
    readonly body?: string;
    readonly account?: GithubAccount;
}
/** One pull-request check as the GitHub API reports it. */
export interface MonitorCheck {
    readonly name: string;
    readonly status: string;
    readonly conclusion: string | null;
    /** The check run identity, used to group jobs of one workflow attempt. */
    readonly id?: number | string;
    readonly runId?: number | string;
    readonly runAttempt?: number;
    readonly headSha?: string;
}
/** One owner comment, the remark surface besides a review: an issue or a code review comment. */
export interface MonitorComment {
    readonly id: number;
    readonly login: string;
    readonly createdAt: string;
    readonly updatedAt?: string;
    readonly body?: string;
    readonly kind?: 'issue' | 'review';
    readonly threadId?: number;
    readonly inReplyTo?: number;
    readonly account?: GithubAccount;
}
/** One open automation pull request and the state the monitor read for it. */
export interface MonitorEntry {
    readonly pullRequest: {
        readonly number: number;
        readonly headRefName: string;
        readonly headRefOid: string;
        readonly baseRefName: string;
        /** The live target commit when the pull-request read reported it. */
        readonly baseRefOid?: string;
        /** The account that authored the pull request: only the app's own is automation. */
        readonly author: string;
        /** The owner of the head repository: a fork is not the target repository. */
        readonly headRepositoryOwner: string;
        /** The full head repository name and its account, when GitHub reported them. */
        readonly headRepository?: string;
        /** The full target repository name. */
        readonly baseRepository?: string;
        /** The complete author account, carrying its stable id when GitHub reported it. */
        readonly authorAccount?: GithubAccount;
        readonly mergeable?: string | null;
        /** The live pull-request body, used to find the covered issue backlinks. */
        readonly body?: string;
    };
    readonly reviews: readonly MonitorReview[];
    readonly comments: readonly MonitorComment[];
    readonly checks: readonly MonitorCheck[];
    readonly presentation?: PresentationRecord;
    readonly approval?: ApprovalRecord;
    readonly monitor?: MonitorRecord;
    /** Whether the workflows receipt check accepts the change's receipt. */
    readonly receipt: 'match' | 'mismatch' | 'missing';
    /** Whether the saved dependency assessments cover this pull request head and updates. */
    readonly dependencyAssessment?: {
        readonly ok: boolean;
        readonly reason?: string;
    };
    /** Whether the current integration review PASS exists for the change. */
    readonly integration: boolean;
    /** The Git-level status of the recorded conflict resolution in the change worktree. */
    readonly localConflictResolution?: 'resolved' | 'unresolved' | 'unverifiable';
    /** The local change branch head, when the dedicated worktree is readable. */
    readonly localBranchHead?: string;
    /** Why the integration readiness evidence is unavailable or incompatible. */
    readonly integrationError?: string;
    /** Why the dedicated implementation worktree could not be resolved for this change. */
    readonly workspaceError?: string;
    /** The shared readiness and merge-state decision when the workflows service exposes it. */
    readonly integrationStatus?: {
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
    };
}
export type MonitorAction = 'ignore' | 'present' | 'approve' | 'review' | 'archive' | 'merge' | 'update' | 'unarchive' | 'escalate' | 'wait';
export interface MonitorDecision {
    readonly number: number;
    readonly kind: 'proposal' | 'implementation' | 'dependency' | 'unknown';
    readonly change?: string;
    readonly head: string;
    readonly action: MonitorAction;
    readonly reasons: readonly string[];
    /** The review-filter outcomes the owner may need to see. */
    readonly ignored: readonly string[];
    /** Every outstanding owner remark, identified by event identity and revision. */
    readonly remarks?: readonly MonitorRemark[];
    /** Whether owner remarks must stay unprocessed and unconfirmed while a conflict is unresolved. */
    readonly remarksDeferred?: true;
    /** The conflict pair an escalation belongs to, when the decision escalates a conflict. */
    readonly escalation?: {
        readonly baseHead: string;
        readonly branchHead: string;
    };
    /** The non-conflict notification an escalation sends, separate from conflict evidence. */
    readonly notice?: 'checks' | 'stall';
}
export interface MonitorSnapshot {
    readonly entries: readonly MonitorEntry[];
    readonly identity: {
        readonly ownerLogin: string;
        readonly appLogin: string;
        readonly appAccountId?: number | string;
    };
    /** The target repository (`owner/repo`); a pull request from another is never automated. */
    readonly repository: string;
    readonly now: number;
    /** The inactivity window before one escalation. */
    readonly staleMs?: number;
    /** The monitor's prior decisions are not part of the decision input. */
    readonly escalationShown?: ReadonlySet<number>;
}
/** The automation branch a pull request belongs to. */
export declare function pullRequestKind(headRefName: string): {
    readonly kind: 'proposal' | 'implementation' | 'dependency';
    readonly change: string;
} | undefined;
interface ApprovalSelectionInput {
    readonly reviews: readonly (OwnerReview & {
        readonly account?: GithubAccount;
    })[];
    readonly presentation: PresentationRecord | undefined;
    readonly ownerLogin: string;
    readonly appLogin: string;
    readonly appAccountId?: number | string;
    readonly stored?: ApprovalRecord;
}
/**
 * The standing owner APPROVED review on the presented head. A saved review id
 * is matched against live history: a dismissed or missing saved review never
 * falls back to an older approval, and only a fresh review strictly later than
 * the revocation can authorize again. The submission time must be strictly
 * later than the presentation, and a changes-requested review supersedes it.
 */
export declare function acceptedMonitorApproval(input: ApprovalSelectionInput): (OwnerReview & {
    readonly body?: string;
    readonly account?: GithubAccount;
}) | undefined;
/** The ignored-review lines for one entry: app, foreign, stale-head, pre-presentation. */
export declare function ignoredReviewLines(input: {
    readonly reviews: readonly MonitorReview[];
    readonly presentation: PresentationRecord | undefined;
    readonly ownerLogin: string;
    readonly appLogin: string;
    readonly appAccountId?: number | string;
}): string[];
/** Whether every expected check is green; an absent set is still waiting for its CI, never green. */
export declare function monitorChecksGreen(checks: readonly MonitorCheck[]): boolean;
/**
 * The distinct failed check-attempt identities on one head. Repeated polls of
 * the same attempt and multiple failed jobs in that attempt produce one key;
 * a rerun or a new head produces another.
 */
export declare function failedAttemptKeys(checks: readonly MonitorCheck[], fallbackHead: string): string[];
export interface MonitorRemark {
    readonly id: string;
    readonly login: string;
    readonly at: number;
    readonly reason: string;
    readonly kind: 'review' | 'comment';
    readonly body?: string;
    readonly revision: string;
    readonly threadId?: number;
}
/**
 * The newest owner remark — a changes-requested review, a substantive commented
 * review, an owner comment, or an owner code review comment — after the
 * processing boundary. A remark the monitor already handed to the update path,
 * an approval, or the archive commit superseded never decides the next action
 * again.
 */
export declare function outstandingRemarks(entry: MonitorEntry, identity: MonitorSnapshot['identity']): MonitorRemark[];
/** The hidden marker an app reply carries to confirm one remark revision. */
export declare function replyMarker(remark: Pick<MonitorRemark, 'id' | 'revision'>): string;
/** Confirm that an app-authored reply exists for one owner remark. */
export declare function remarkReplyConfirmed(entry: MonitorEntry, remark: MonitorRemark, appLogin: string, appAccountId?: number | string): boolean;
export interface LegacyH1Evidence {
    readonly review: MonitorReview;
    readonly presentedAt: string;
    readonly commentId: number;
}
/**
 * The original live H1 approval and its own presentation evidence that permit
 * converting a legacy H2 approval wait. The H1 presentation comment on GitHub
 * supplies the presentation moment and comment id; no H2 presentation evidence
 * is ever rewritten into an H1 presentation.
 */
export declare function legacyH1Evidence(entry: MonitorEntry, identity: MonitorSnapshot['identity']): LegacyH1Evidence | undefined;
/** The original live H1 approval that permits converting a legacy H2 approval wait. */
export declare function legacyH1Approval(entry: MonitorEntry, identity: MonitorSnapshot['identity']): OwnerReview | undefined;
/** Plan the monitor decisions; pure over the read snapshot, so it can be tested. */
export declare function planMonitor(input: MonitorSnapshot): MonitorDecision[];
export interface MonitorToolDeps {
    readonly resolveRoot: (exec: ToolRunContext) => string;
    readonly gh: CommandRunner;
    readonly git: CommandRunner;
    readonly token: (root: string, signal?: AbortSignal) => Promise<string>;
    readonly api: GithubApi;
    readonly receipts: () => AutomationReceiptApi | undefined;
    readonly reviews: () => ReviewStatusApi | undefined;
    readonly mergeGate?: () => MergeGateApi | undefined;
    readonly readConfig?: (root: string) => BacklogConfig;
    readonly now?: () => number;
    readonly sessions?: () => IssueSessionApi | undefined;
    readonly schedule?: () => ScheduleApi | undefined;
}
/** The one-line refusal for a configured tracker without an adapter. */
export declare function trackerBoundaryError(config: Pick<BacklogConfig, 'tracker'>): string | undefined;
/**
 * The monitor tool: scan, present, approve, archive, merge, update, unarchive,
 * and escalate. Every GitHub read and write uses the app installation token;
 * the review facts come from the reads, never from the model arguments.
 */
export declare function buildMonitorTool(deps: MonitorToolDeps): ToolDefinition;
export {};
