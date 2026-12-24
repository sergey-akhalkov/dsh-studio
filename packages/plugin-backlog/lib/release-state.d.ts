/**
 * Durable daily-release state and bounded per-run reports.
 *
 * The state is the automation's own memory of one release attempt: its
 * baseline, planned head, intended version, prepared commit, expected issues,
 * current phase, workflow reference, and escalation reference. It lives under
 * the git-ignored `.dsh/backlog/release/` directory of the automation checkout
 * and never carries authentication material. Every update re-reads the record
 * under one state lock and replaces it atomically; a corrupted record fails
 * closed instead of being overwritten.
 */
/** Repository-relative path of the one release state record. */
export declare const RELEASE_STATE_PATH = ".dsh/backlog/release/state.json";
/** Repository-relative directory of the bounded per-run reports. */
export declare const RELEASE_REPORTS_DIR = ".dsh/backlog/release/reports";
/** The normal progression plus the terminal and interrupted outcomes. */
export declare const RELEASE_PHASES: readonly ["planned", "prepared", "push_pending", "ci_pending", "published", "closing_issues", "completed", "no_changes", "deferred", "blocked", "failed"];
export type ReleasePhase = (typeof RELEASE_PHASES)[number];
export interface ReleaseStateBaseline {
    readonly tag: string;
    readonly commit: string;
    readonly version: string;
}
export interface ReleaseWorkflowRun {
    readonly id?: number | string;
    readonly url?: string;
    readonly name?: string;
    readonly status?: string;
    readonly conclusion?: string | null;
    readonly createdAt?: string;
}
export interface ReleaseEscalation {
    readonly marker: string;
    readonly issue?: number;
    readonly url?: string;
    readonly pending?: boolean;
    /** The substantive signature the existing incident last showed. */
    readonly lastSubstantive?: string;
    readonly updatedAt?: string;
}
export interface ReleaseTimestamps {
    readonly createdAt: string;
    readonly updatedAt: string;
    /** When the current phase began; the two-hour pending threshold reads this. */
    readonly phaseChangedAt: string;
    readonly preparedAt?: string;
    readonly pushedAt?: string;
}
export interface ReleaseState {
    readonly schemaVersion: 1;
    readonly repository: string;
    /** The scheduled occurrence (the daily UTC date) this release belongs to. */
    readonly occurrence: string;
    readonly runId: string;
    readonly baseline?: ReleaseStateBaseline;
    readonly head: string;
    readonly version: string;
    readonly expectedIssues: readonly number[];
    readonly preparedCommit?: string;
    readonly preparedTree?: string;
    readonly phase: ReleasePhase;
    readonly workflowRun?: ReleaseWorkflowRun;
    readonly escalation?: ReleaseEscalation;
    readonly timestamps: ReleaseTimestamps;
    readonly lastErrorStage?: string;
    readonly lastError?: string;
}
/** Bounded, sanitized snapshot of one run, written under the reports directory. */
export type ReleaseReport = Readonly<Record<string, unknown>>;
/** The longest run id whose derived state, lock, and report names stay bounded. */
export declare const RELEASE_RUN_ID_MAX_LENGTH = 128;
/**
 * Validate a trimmed run id and the report name derived from it for one action.
 * Returns the reason it is unusable, or undefined when both are valid.
 */
export declare function releaseRunIdProblem(runId: string, action: 'prepare' | 'publish' | 'status'): string | undefined;
/** Remove authentication material from diagnostic strings before persisting them. */
export declare function redactReleaseSecrets(text: string): string;
export declare function releaseStateFile(root: string): string;
export declare function releaseReportsDirectory(root: string): string;
export declare function releaseReportFile(root: string, runId: string): string;
/**
 * Read the persisted release state. Absent is `undefined`; unreadable JSON or a
 * malformed record throws so no caller overwrites a corrupt record silently.
 */
export declare function readReleaseState(root: string): Promise<ReleaseState | undefined>;
/**
 * Apply one update under an exclusive state lock, re-reading the record first.
 * A mutator returning `undefined` leaves the record untouched; the returned
 * value is the current record after the update.
 */
export declare function updateReleaseState(root: string, mutator: (current: ReleaseState | undefined) => ReleaseState | undefined | Promise<ReleaseState | undefined>): Promise<ReleaseState | undefined>;
/** Write one bounded, sanitized report atomically under the reports directory. */
export declare function writeReleaseReport(root: string, runId: string, report: ReleaseReport): Promise<void>;
/** A fresh state for one planned release occurrence. */
export declare function initialReleaseState(input: {
    readonly repository: string;
    readonly occurrence: string;
    readonly runId: string;
    readonly baseline?: ReleaseStateBaseline;
    readonly head: string;
    readonly version: string;
    readonly expectedIssues: readonly number[];
    readonly phase: ReleasePhase;
    readonly now: number;
    readonly lastErrorStage?: string;
    readonly lastError?: string;
}): ReleaseState;
/** The UTC day of a scheduled occurrence. */
export declare function occurrenceOf(now: number): string;
/** Unused local helper guards the directory name constant from dead-code drift. */
export declare function releaseDirectoryOf(root: string): string;
