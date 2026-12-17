/**
 * Session retrospective publication, shipped with the bundle.
 *
 * The target repository is the checkout's own repository, reported by
 * `gh repo view --json nameWithOwner`; no slug is hardcoded, so the publisher
 * runs in any repository checkout the row is enabled for.
 *
 * Inputs and outcomes
 * -------------------
 * `preflight` verifies the repository identity, `gh` authentication, the
 * OpenSpec root, and the three retro labels, then returns the frozen window
 * (`{ from, to }`) and the processed positions; it freezes that window in the
 * private progress under the publisher lock. `inventory` returns the whole
 * open-and-closed issue corpus with bodies and comments. `publish --plan <file>`
 * validates the exact outgoing content, applies the plan's creates, comments,
 * labels, and state changes with read-back, records quiet windows, and commits
 * the private progress.
 *
 * Private state lives under `.dsh/session-retro/` and holds cutoffs, the pending
 * window, processed event positions, quiet-window state, and recent successful
 * windows. The Host evidence tool writes each window's positions to its own
 * window-bound `positions-*.json` file; publication finds this window's file,
 * binds it to the exact plan it applies, records that plan's identity in the
 * window record, and deletes only that file. A plan that differs from the bound
 * one cannot commit the positions; a fresh evidence collection rebinds them.
 * The directory holds no candidate text; the plan file is deleted after a
 * successful publication.
 *
 * Recovery
 * --------
 * A failure leaves the pending window and the plan in place; fix the cause and
 * rerun `publish`. A retry of the window resumes that saved plan and reconciles
 * it with the plan a re-collection submits for the same window: the recovered
 * actions still have to land, the re-collection's new evidence and matching
 * facts join them, and a disagreement about a published field stops the window
 * with both copies intact. Inventory markers reconcile a created issue whose
 * response was lost, a comment posted before a label or state update, and a
 * label or state changed before its comment. A publisher lock means another
 * invocation is live: wait for it, or after confirming no publisher is running,
 * remove the lock file the diagnostic names and retry.
 *
 * The Host keeps a new submission separate from the last accepted plan for the
 * same window. A failed token mint preserves both; a rejected submission rolls
 * back to the last accepted plan, and a first submission is removed when
 * validation refuses it. A reconciled addition to an accepted plan becomes the
 * saved copy only after validation passes. Positions lost by a repeat evidence
 * collection are excluded from the committed map and make the window incomplete
 * when no saved plan covers them.
 *
 * Identity
 * --------
 * The Host tool mints the GitHub App installation token for the call and passes
 * it through `MainOptions.env`; every `gh` child then runs with `GH_TOKEN` and
 * `GITHUB_TOKEN` set to that token, so no automation write can fall back to the
 * owner's stored login. A direct CLI run inherits its caller's environment.
 */
/** Labels preflight requires and publication applies. */
export declare const REQUIRED_LABELS: readonly ["retro", "retro:repeat", "retro:hot"];
/** New issues allowed per window by default, including retries. */
export declare const MAX_CREATES = 3;
/** Consecutive fully observed windows that close an issue. */
export declare const QUIET_WINDOWS = 4;
/** Private state directory, relative to the repository root. */
export declare const PROGRESS_DIRECTORY: string;
export interface CommandResult {
    status: number | null;
    stdout: string;
    stderr: string;
}
export type Command = (command: string, args: readonly string[], env?: NodeJS.ProcessEnv) => CommandResult;
/** The same launcher bound to one checkout, for a Host tool that may run elsewhere. */
export declare function processCommand(cwd: string): Command;
/** One failure with the exit code the CLI reports. */
export declare class RetroError extends Error {
    readonly exitCode: number;
    constructor(message: string, exitCode?: number);
}
/** The frozen eligibility window reused by retries. */
export interface PendingWindow {
    readonly from: string | null;
    readonly to: string;
    readonly id: string;
}
/** Quiet-window state for one issue. */
export interface QuietState {
    windows: string[];
    lastRecurrenceWindow?: string;
}
/** Private operational progress; never candidate text. */
export interface Progress {
    version: 1;
    lastCutoff?: string;
    pending?: PendingWindow;
    /** The retro create cap frozen when this pending window started. */
    cap?: number;
    processed: Record<string, number>;
    quiet: Record<string, QuietState>;
    recentWindows: Array<{
        id: string;
        from: string | null;
        to: string;
        fullyObserved: boolean;
        /** The identity of the exact plan this window committed. */
        plan?: string;
        at: string;
    }>;
}
/** Empty progress for a first installation. */
export declare function emptyProgress(): Progress;
/** Absolute progress file path under one checkout. */
export declare function progressFile(root: string): string;
/**
 * The one positions file a window writes. The Host tool derives the name from
 * the same window bounds, so publication reads only this window's file and
 * another pending window's unreadable file cannot block it. Keep the scheme in
 * step with `positionsFile` in the plugin's Host module.
 */
export declare function positionsFileName(window: {
    readonly from: string | null;
    readonly to: string;
}): string;
/** One window's stored positions, with the file that carries them. */
export interface StoredPositions {
    readonly file?: string;
    readonly processed: Record<string, number>;
    /** The plan the positions were last bound to, when a publication stamped them. */
    readonly plan?: string;
    /** The last verified plan and the positions that belonged to it. */
    readonly accepted?: {
        readonly plan: string;
        readonly processed: Record<string, number>;
    };
    /** A repeat collection lost events not covered by a saved plan. */
    readonly incomplete?: boolean;
}
/** Read one stored positions file; overridable so a test can inject a read failure. */
export type PositionsReader = (file: string) => string;
/** Absolute publisher lock path under one checkout. */
export declare function lockFile(root: string): string;
/** Absolute default plan path under one checkout. */
export declare function defaultPlanFile(root: string): string;
/** Host-staged submissions that have not yet passed publisher validation. */
export declare function pendingPlanFile(root: string): string;
/** Positions recorded by the pending submission with this exact plan identity. */
export declare function pendingSubmissionSnapshotForPlan(root: string, plan: Plan): {
    readonly found: boolean;
    readonly processed?: Readonly<Record<string, number>>;
    readonly incomplete?: boolean;
};
/**
 * Persist a Host submission before the token mint or publisher checks can
 * fail. Accepted plans stay in plan.json; pending submissions never replace
 * them. A snapshot of the current window's positions keeps a later evidence
 * collection from losing the positions the pending plan observed.
 */
export declare function rememberPendingSubmission(root: string, planText: string, now?: number): boolean;
/** Legacy stash path from older builds; current publications never write it. */
export declare function recoveryStashFile(savedPlan: string): string;
/**
 * The configured retro job cap, lowered by the global ceiling of three. The
 * registry is owner state shared with the backlog automation; an unreadable or
 * invalid one refuses publication instead of guessing a cap.
 */
export declare function retroJobCap(root: string): number;
/**
 * The stable identity of the exact plan a publication applies. The plan's own
 * `processed` map is deliberately excluded: the publisher ignores it and
 * commits only the Host-written positions.
 */
export declare function planIdentity(plan: Plan): string;
/** Read private progress; malformed state is reported, never silently reset. */
export declare function loadProgress(file: string): Progress;
/** Write private progress atomically. */
export declare function saveProgress(file: string, progress: Progress): void;
/** The stable id of one eligibility window. */
export declare function windowId(from: string | null, to: string): string;
/**
 * Reuse the pending window on a retry, otherwise freeze `run time - 24 hours`
 * as the upper cutoff and the previous successful cutoff as the lower one.
 */
export declare function windowFor(progress: Progress, now: number): PendingWindow;
/**
 * Read the positions the evidence tool stored for this window. The file name is
 * derived from the window bounds, so only this window's file is read: another
 * pending window's unreadable file never blocks this publication. An absent
 * file means no sidecar was collected. Any other read error stops publication
 * before it records progress, so the plan and the positions file stay usable
 * for a retry.
 */
export declare function readStoredPositions(root: string, window: PendingWindow, read?: PositionsReader): StoredPositions;
/**
 * Wait for the durable cross-process publisher lock. A second Host or process
 * serializes its staging and publication behind the first instead of replacing
 * the shared recovery plan.
 */
export declare function acquirePublisherLock(root: string, now: number, waitMs?: number): Promise<string>;
/** Remove the publisher lock this run owns; a replaced lock belongs to another run. */
export declare function releaseLock(lock: string): void;
/** Public preflight facts. */
export interface Prerequisites {
    readonly window: PendingWindow;
    readonly firstRun: boolean;
    readonly pending: boolean;
    readonly processed: Readonly<Record<string, number>>;
    /** The checkout's own repository; every read and write targets it. */
    readonly repository: string;
}
/** One preflight failure and its one-line remedy. */
export type PreflightResult = {
    ok: true;
    prerequisites: Prerequisites;
} | {
    ok: false;
    remedy: string;
};
/** Verify the prerequisites and freeze the window under the publisher lock. */
export declare function preflight(command: Command, root: string, now: number): PreflightResult;
/** One issue with the fields publication reads. */
export interface Issue {
    readonly number: number;
    readonly title: string;
    readonly state: 'open' | 'closed';
    readonly labels: readonly string[];
    readonly body: string;
    readonly comments: readonly string[];
}
/** The whole issue corpus. */
export interface Inventory {
    readonly issues: readonly Issue[];
}
/** Read one issue with its comments; every mutation reads this snapshot. */
export declare function readIssue(command: Command, number: number): Issue;
/**
 * Read the complete open-and-closed inventory, including issues without
 * `retro`, one page at a time so a long history never crosses one process's
 * output buffer. A page that cannot be listed or an issue that cannot be
 * viewed makes the whole inventory incomplete, so no create is allowed.
 */
export declare function readInventory(command: Command, repository: string): Inventory;
/** One active change's declared ownership and scope. */
export interface ActiveChange {
    readonly name: string;
    readonly fixes: readonly number[];
    readonly scope: readonly string[];
}
/** Read active changes, their `Fixes #<n>` lines, and the paths their tasks name. */
export declare function readActiveChanges(command: Command, root: string): readonly ActiveChange[];
/** Every tracked path, used to reject an untracked reference. */
export declare function readTrackedFiles(command: Command): Set<string>;
/** Why one public content candidate is rejected; never the rejected value. */
export interface SanitizerIssue {
    readonly rule: string;
}
/** Inputs that make a path and a repository reference trackable. */
export interface SanitizeOptions {
    readonly tracked: ReadonlySet<string>;
    /** The checkout's own repository; its owner/name pair is not foreign. */
    readonly repository: string;
}
/**
 * Validate the exact public content before it reaches `gh`. The machine-path
 * and secret scanners are the repository's own; the remaining rules cover
 * session identifiers, any quote with unverified provenance, credentials in
 * JSON or prose, absolute and traversing paths (also inside inline code),
 * untracked file references, and foreign project names. Only the failing rule
 * is returned, never the value.
 */
export declare function sanitizePublic(content: string, options: SanitizeOptions): SanitizerIssue[];
/** One candidate the synthesis proposes. */
export interface PlanCandidate {
    readonly key: string;
    readonly rank: number;
    readonly title?: string;
    readonly body?: string;
    readonly comment?: string;
    readonly match?: number;
    readonly owningChange?: string;
}
/** The exact plan the synthesis writes for one window. */
export interface Plan {
    readonly window: {
        readonly from: string | null;
        readonly to: string;
    };
    readonly fullyObserved: boolean;
    readonly processed?: Readonly<Record<string, number>>;
    readonly candidates: readonly PlanCandidate[];
    readonly withheld?: readonly string[];
}
/** Validate the plan shape; malformed content never reaches a public write. */
export declare function parsePlan(text: string): Plan;
/** The hidden stable key marker. */
export declare function keyMarker(key: string): string;
/** The hidden observation-window marker. */
export declare function windowMarker(id: string): string;
/** What one publication performed. */
export interface PublishResult {
    readonly window: PendingWindow;
    readonly fullyObserved: boolean;
    readonly created: readonly number[];
    readonly commented: readonly number[];
    readonly labeled: ReadonlyArray<{
        issue: number;
        labels: readonly string[];
    }>;
    readonly reopened: readonly number[];
    readonly closed: readonly number[];
    readonly reconciled: readonly number[];
    readonly withheld: ReadonlyArray<{
        key?: string;
        reason: string;
    }>;
    readonly quiet: Readonly<Record<string, readonly string[]>>;
}
/** Inputs for one publication. */
export interface PublishOptions {
    readonly root: string;
    readonly planFile: string;
    readonly command: Command;
    readonly now: number;
    /** Overrides the stored-positions reader; tests inject a read failure. */
    readonly readPositionsFile?: PositionsReader;
    /** The caller already owns the durable publisher lock. */
    readonly lockHeld?: boolean;
}
/** The generated comment that closes a quiet issue. */
export declare function oneOffComment(): string;
/**
 * Apply one plan: validate prerequisites, exact content, dedupe, ownership,
 * cap, priority, quiet windows, and read-back, then commit private progress.
 */
export declare function publishPlan(options: PublishOptions): PublishResult;
export interface MainOptions {
    root?: string;
    command?: Command;
    now?: number;
    /**
     * The child environment for every `gh`/`openspec` call. The Host tool passes
     * the minted installation token here; the direct CLI inherits its caller.
     */
    env?: NodeJS.ProcessEnv;
    out?: (line: string) => void;
    err?: (line: string) => void;
    /** The caller already owns the durable publisher lock. */
    lockHeld?: boolean;
}
export declare function main(argv: readonly string[], options?: MainOptions): number;
