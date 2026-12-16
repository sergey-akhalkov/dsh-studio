import type { ToolDefinition, ToolRunContext } from '@deepseek-ai/dsh-tools';
import type { CommandRunner } from './command.js';
import { type BacklogConfig } from './config.js';
import { type ApprovalRecord, type ArchiveRecord, type ClaimRecord, type IssueBinding, type MonitorRecord } from './state.js';
/**
 * The read-only owner board: one row per change, its proposal and
 * implementation pull requests, the current state, and the next expected owner
 * action. It reads GitHub and the local state; it starts no session and writes
 * nothing.
 */
export type PullRequestState = 'OPEN' | 'CLOSED' | 'MERGED';
export interface BoardCheck {
    readonly name?: string;
    readonly status?: string;
    readonly conclusion?: string;
}
export interface PullRequestInfo {
    readonly number: number;
    readonly headRefName: string;
    readonly state: PullRequestState;
    readonly headRefOid?: string;
    readonly mergedAt?: string | null;
    readonly url?: string;
    readonly author?: string;
    /** Current required checks, merge state, and review decision from GitHub. */
    readonly checks?: readonly BoardCheck[];
    readonly mergeStateStatus?: string;
    readonly mergeable?: string;
    readonly reviewDecision?: string;
}
export interface BoardRecords {
    /** The accepted owner approval by pull-request number. */
    readonly approvals?: Readonly<Record<number, ApprovalRecord>>;
    readonly claims?: readonly ClaimRecord[];
    /** Persistent participating issue bindings. */
    readonly issues?: readonly IssueBinding[];
    /** Recorded archive transitions by pull-request number. */
    readonly archives?: Readonly<Record<number, ArchiveRecord>>;
    /** Monitor records by pull-request number, for dependency check state. */
    readonly monitors?: Readonly<Record<number, MonitorRecord>>;
}
export interface BoardRow {
    readonly change: string;
    readonly issue?: number;
    readonly stage?: string;
    readonly linkedChange?: string;
    readonly proposal?: string;
    readonly implementation?: string;
    readonly state: string;
    readonly nextAction: string;
}
export interface DependencyBoardRow {
    readonly number: number;
    readonly branch: string;
    readonly state: string;
    readonly nextAction: string;
}
/** Build the dependency rows: every open dependency pull request, outside change rows. */
export declare function buildDependencyBoard(pullRequests: readonly PullRequestInfo[], records?: BoardRecords): DependencyBoardRow[];
/** Build the board rows; only automation branches appear, newest state wins. */
export declare function buildBoard(pullRequests: readonly PullRequestInfo[], records?: BoardRecords, now?: number): BoardRow[];
/** Render the board as a short text table. */
export declare function formatBoard(rows: readonly BoardRow[]): string;
export interface BoardToolDeps {
    /** The session's working directory; the registry is read from here. */
    readonly resolveRoot: (exec: ToolRunContext) => string;
    readonly gh: CommandRunner;
    /** Mint the app installation token for this read. */
    readonly token: (root: string, signal?: AbortSignal) => Promise<string>;
    /** Registry reader; the board state lives in the configured checkout. */
    readonly readConfig?: (root: string) => BacklogConfig;
}
/** The read-only board tool; it lists pull requests and reads local records only. */
export declare function buildBoardTool(deps: BoardToolDeps): ToolDefinition;
