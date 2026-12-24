import type { ToolDefinition, ToolRunContext } from '@deepseek-ai/dsh-tools';
import type { CommandRunner } from './command.js';
import { type BacklogConfig } from './config.js';
import type { ScheduleApi } from './schedule.js';
import { type IssueBinding, type IssueDeliveryRecord } from './state.js';
/**
 * Persistent issue sessions: one dedicated `new_once` task per participating
 * issue, one local binding authoritative over the public routing marker, and
 * queued deliveries serialized per issue while independent issues run in
 * parallel. Restart never silently creates a replacement conversation.
 */
export declare const ISSUE_TASK_TITLE_PREFIX = "Backlog issue #";
export declare const ISSUE_TASK_RRULE = "DTSTART:20260101T000000Z\nRRULE:FREQ=YEARLY;INTERVAL=99";
export declare function issueTaskTitle(issue: number): string;
export declare function issueTaskMarker(input: {
    readonly registry: string;
    readonly issue: number;
    readonly checkoutPath: string;
}): string;
export interface IssueTaskInput {
    readonly root: string;
    readonly registryRoot: string;
    readonly repository: string;
    readonly issue: number;
    readonly schedule: ScheduleApi;
    readonly actorSessionId?: string;
    readonly signal?: AbortSignal;
    readonly now?: () => number;
    readonly promptHeader?: string;
}
export interface IssueTaskResult {
    readonly binding: IssueBinding;
    readonly taskId: string;
    readonly created: boolean;
}
/**
 * Serialize one issue's reservation, task creation, and binding reconciliation
 * across concurrent selectors so one issue never creates two conversations.
 */
export declare function ensureIssueTask(input: IssueTaskInput): Promise<IssueTaskResult>;
/** Verify a public routing hint against the authoritative local binding. */
export declare function verifyIssueSessionMarker(input: {
    readonly body: string | undefined;
    readonly binding: IssueBinding | undefined;
    readonly repository: string;
    readonly issue: number;
    readonly checkout: string;
}): {
    readonly ok: true;
} | {
    readonly ok: false;
    readonly reason: string;
};
/** One delivery destination: the Host session controller prompt seam. */
export declare const ISSUE_SESSION_SERVICE_UNAVAILABLE = "The Host session controller service is unavailable; enable the Host session service and start a fresh session before dispatching the owner request";
export interface IssueSessionApi {
    readonly prompt: (request: {
        readonly requestId: string;
        readonly sessionId: string;
        readonly mode: 'queue';
        readonly content: readonly {
            readonly type: 'text';
            readonly text: string;
        }[];
    }, signal?: AbortSignal) => Promise<{
        readonly accepted: true;
    }>;
    readonly list?: () => Promise<{
        readonly items: readonly {
            readonly sessionId?: string;
            readonly id?: string;
            readonly status?: string;
            readonly archived?: boolean;
            readonly cwd?: string;
            readonly taskId?: string;
        }[];
    }>;
    /** Establish the first session of a new_once issue task. */
    readonly create?: (request: {
        readonly requestId: string;
        readonly cwd: string;
        readonly content: readonly {
            readonly type: 'text';
            readonly text: string;
        }[];
    }, signal?: AbortSignal) => Promise<{
        readonly sessionId: string;
    }>;
}
export interface IssueDeliveryInput {
    readonly root: string;
    readonly repository: string;
    readonly issue: number;
    readonly stage: string;
    /** The stable GitHub event or revision identity that prompted this delivery. */
    readonly event: string;
    readonly prompt: string;
    readonly runId?: string;
    readonly session: IssueSessionApi;
    /** The latest public issue description, when the marker must be checked. */
    readonly issueBody?: string;
    readonly ttlMs?: number;
    readonly waitMs?: number;
    readonly now?: () => number;
    readonly signal?: AbortSignal;
}
export interface IssueDeliveryResult {
    readonly deliveryId: string;
    readonly status: IssueDeliveryRecord['status'];
    readonly sessionId: string;
    readonly repeated: boolean;
}
/**
 * Deliver one stage request or remark to the issue's persistent session. The
 * delivery key is stable per stage and event; a replay returns the recorded
 * result, a missing or inconsistent session suspends the issue, and same-issue
 * deliveries serialize while different issues proceed independently.
 */
export declare function deliverIssueWork(input: IssueDeliveryInput): Promise<IssueDeliveryResult>;
export interface IssueStageAdvanceInput {
    readonly root: string;
    readonly issue: number;
    readonly stage: string;
    readonly event: string;
    readonly status: 'requested' | 'completed' | 'failed' | 'waiting';
    readonly change?: string;
    readonly pullRequest?: number;
    readonly report?: string;
    readonly now?: () => number;
}
/** Record one stage history fact and participation without touching the session. */
export declare function recordIssueStage(input: IssueStageAdvanceInput): Promise<IssueBinding>;
/**
 * Bind several compatible issues to one shared change while keeping their own
 * sessions and histories. One original issue session coordinates the shared
 * change; every other binding records that same coordinator.
 */
export declare function assignSharedChange(input: {
    readonly root: string;
    readonly change: string;
    readonly issues: readonly number[];
    readonly coordinatorIssue: number;
}): Promise<readonly IssueBinding[]>;
export interface ExploreCompletionInput {
    readonly root: string;
    readonly config: BacklogConfig;
    readonly issue: number;
    readonly event: string;
    readonly ownerLogin: string;
    readonly body: string;
    readonly token: string;
    readonly gh: import('./command.js').CommandRunner;
    readonly identity?: import('./state.js').IdentityRecord;
    readonly signal?: AbortSignal;
    readonly now?: () => number;
}
/**
 * Publish the sanitized exploration report, confirm its marker, and only then
 * replace the `openspec-explore` request with `openspec-explore-done`. The
 * report is reconciled idempotently, so a retry after either step never posts a
 * duplicate or charges the discovery publication budget.
 */
export declare function completeExploreRequest(input: ExploreCompletionInput): Promise<{
    readonly report: {
        readonly action: 'commented' | 'unchanged';
        readonly marker: string;
    };
    readonly labels: {
        readonly action: 'changed' | 'unchanged';
        readonly labels: readonly string[];
    };
}>;
export interface SharedDecisionInput {
    readonly root: string;
    readonly repository: string;
    readonly change: string;
    readonly stage: string;
    readonly event: string;
    readonly session: IssueSessionApi;
    readonly promptForIssue: (binding: IssueBinding) => string;
    /** Explicit covered issues; without it every issue bound to the change receives it. */
    readonly issues?: readonly number[];
    /** The session that already handled the decision, when it must not receive the outcome again. */
    readonly excludeSessionId?: string;
    readonly now?: () => number;
    readonly signal?: AbortSignal;
}
/**
 * Deliver one shared decision to every issue bound to the shared change.
 * Each issue keeps its own session and history; the coordinator recorded on
 * every binding survives a restart, and a replay of the same event is
 * idempotent per issue.
 */
export declare function deliverSharedDecision(input: SharedDecisionInput): Promise<readonly {
    readonly issue: number;
    readonly coordinator: string | undefined;
    readonly result: IssueDeliveryResult;
}[]>;
export interface PublishedChangeInput {
    readonly root: string;
    readonly repository: string;
    readonly change: string;
    readonly issues: readonly number[];
    readonly schedule?: ScheduleApi;
    readonly session: IssueSessionApi;
    readonly stage: string;
    readonly event: string;
    readonly promptForIssue: (binding: IssueBinding) => string;
    readonly excludeSessionId?: string;
    /** The completed stage recorded for every covered issue, when applicable. */
    readonly stageRecord?: {
        readonly stage: string;
        readonly pullRequest?: number;
    };
    readonly participation?: string;
    readonly now?: () => number;
    readonly signal?: AbortSignal;
}
/**
 * Record a published proposal or implementation pull request against every
 * covered issue: establish missing persistent issue tasks, deliver the result
 * into the covered issue sessions, record the change and stage history, and
 * assign the shared change's coordinator once the covered sessions exist.
 */
export declare function deliverPublishedChange(input: PublishedChangeInput): Promise<{
    readonly deliveries: readonly {
        readonly issue: number;
        readonly coordinator: string | undefined;
        readonly result: IssueDeliveryResult;
    }[];
    readonly errors: readonly string[];
}>;
export interface IssueToolDeps {
    readonly resolveRoot: (exec: ToolRunContext) => string;
    readonly gh: CommandRunner;
    readonly token: (root: string, signal?: AbortSignal) => Promise<string>;
    readonly readConfig?: (root: string) => BacklogConfig;
    readonly now?: () => number;
    /** The calling Host session, checked against the issue's authoritative binding. */
    readonly callerSessionId?: (exec: ToolRunContext) => string | undefined;
}
/**
 * The persistent issue session's Host action. Only the session recorded on the
 * issue binding may publish that issue's exploration report and complete the
 * verified `openspec-explore` label transition.
 */
export declare function buildIssueTool(deps: IssueToolDeps): ToolDefinition;
