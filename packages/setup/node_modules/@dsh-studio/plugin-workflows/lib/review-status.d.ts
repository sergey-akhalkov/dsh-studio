import { type Definition, type RecordEvidence } from './definitions.js';
import { type GitRunner } from './git.js';
import type { IntegrationReadiness } from './integration-readiness.js';
import type { MergeConflictIdentity, MergeStateStatus } from './merge-authorization.js';
import { type SnapshotFallbackCategory } from './review-snapshot.js';
import { type ReviewDurationsView, type WorkflowRun } from './runs.js';
import type { ReviewLiveness } from './tools.js';
/**
 * The review read model the change card and the session rows render: the static
 * whole-spec verdict at its digest with the portable task-review coverage the
 * archive gate counts, and the live projection of the reviews the scheduler is
 * running. One definition of "reviewed" — the gate's — so the card can never
 * disagree with an archive decision; liveness stays the executor's #7 rule and
 * is never re-derived here.
 */
export interface ChangeReviewSummary {
    /** The last local whole-spec record, or null when no local record exists. */
    readonly spec: {
        readonly verdict: 'PASS' | 'FINDINGS' | 'ERROR';
        /** The record digest equals the current change-artifact digest. */
        readonly current: boolean;
        /** The reviewed digest recorded by the record itself. */
        readonly digest?: string;
        /** The signed run identity recorded by the record, when it carries one. */
        readonly runId?: string;
        /** ISO timestamp of the record. */
        readonly at: string;
        readonly findings: number;
        readonly reviewer: string;
        readonly model?: string;
    } | null;
    /**
     * The last local integration record while the archive gate's obligation
     * exists, null when that record is missing. Absent when the obligation does
     * not exist: the plan is incomplete, or the definition is absent or unowned.
     */
    readonly integration?: {
        readonly verdict: 'PASS' | 'FINDINGS' | 'ERROR';
        /** The record binds the current scoped or full reviewed-input tree digest. */
        readonly current: boolean;
        /** The reviewed digest recorded by the record itself. */
        readonly digest?: string;
        /** The signed run identity recorded by the record, when it carries one. */
        readonly runId?: string;
        /** ISO timestamp of the record. */
        readonly at: string;
        readonly findings: number;
        readonly reviewer: string;
        readonly model?: string;
    } | null;
    /** Checked-task coverage, or null when tasks.md is missing/unreadable. */
    readonly tasks: {
        readonly checked: number;
        readonly passed: number;
        /** The missing checked tasks' numbers, bounded to 20 entries. */
        readonly missing: readonly string[];
        /** Newest matching approval time, when there is at least one. */
        readonly at?: string;
    } | null;
}
/** One live or waiting review the card and the session rows render. */
export interface ReviewLiveEntry {
    readonly session: string;
    /** The durable run id: one review instance, stable across polls. */
    readonly runId: string;
    readonly change: string;
    readonly definition: string;
    /** The record store the review publishes to; a gated producer writes it. */
    readonly store?: string;
    /** `spec` for a whole spec phase, `tasks` for task scope, `integration` for integration. */
    readonly unit: 'spec' | 'tasks' | 'integration';
    /** Stable unit identity (`task:<id>` or `section:<key>`); labels are display only. */
    readonly unitKey?: string;
    /** Bounded unit detail: a section title, a task number, or a phase. */
    readonly label?: string;
    readonly state: 'starting' | 'live' | 'waiting';
    readonly attempt: number;
    /** ISO timestamp of when the current attempt started (or began waiting). */
    readonly since: string;
    /** The checked task ids this review covers, when the run records them. */
    readonly covered?: readonly string[];
    /** The reviewed-inputs digest the run bound, when it recorded one. */
    readonly digest?: string;
    /** The scoped digest of the change's owned surface, for whole-scope coverage. */
    readonly scopeDigest?: string;
    /** The conflict resolution identity this run covers on an integration round. */
    readonly conflictAt?: MergeConflictIdentity;
    /** The engine's failure class on an ERROR settlement. */
    readonly failureClass?: string;
    /** The installed definition's display name, when the workspace has it. */
    readonly title?: string;
    /** The bounded, path-redacted assignment preview of the running attempt. */
    readonly prompt?: string;
    /** The selected input mode recorded on the authenticated review step. */
    readonly reviewMode?: 'snapshot' | 'live';
    /** The fixed fallback category recorded with a live review. */
    readonly fallbackReason?: SnapshotFallbackCategory;
    /** Measured or unknown review-cycle intervals; absent without diagnostics. */
    readonly durations?: ReviewDurationsView;
    /** Report-only age of the projected attempt at the host read, in milliseconds. */
    readonly ageMs?: number;
    /** Report-only expiry: this projection has no active executor or admission. */
    readonly expired?: boolean;
    /** Bounded reason for an expired projection. */
    readonly expiryReason?: string;
}
/** One repeated finding class and its count on a settled record. */
export interface ReviewFindingClassCount {
    readonly class: string;
    readonly count: number;
}
/** One settled review the header panel keeps until the owner clears it. */
export interface ReviewSettledEntry extends Omit<ReviewLiveEntry, 'state' | 'prompt'> {
    readonly state: 'settled';
    /** A validated canonical CYBER_POLICY refusal record (never arbitrary text). */
    readonly policyRefusal?: true;
    /** The installed definition's display name; the definition id when unknown. */
    readonly title: string;
    /** The record store the settlement was published to; a gated producer writes it. */
    readonly store?: string;
    readonly verdict: 'PASS' | 'FINDINGS' | 'ERROR';
    /** The verdict record's finding count. */
    readonly findings: number;
    /** The bounded repeated finding classes, highest count first. */
    readonly classes: readonly ReviewFindingClassCount[];
    /**
     * Severity and title of earlier FINDINGS for the same change and unit, newest
     * first, bounded. Never carries evidence text, a prompt, or a workspace path.
     */
    readonly history?: readonly ReviewHistoryFinding[];
    /** ISO timestamp of the settlement. */
    readonly settledAt: string;
}
/** One earlier finding kept for the panel's history list; no evidence text. */
export interface ReviewHistoryFinding {
    readonly severity: 'P0' | 'P1';
    readonly title: string;
}
/**
 * One due review unit with no run: no run id and no verdict, so the panel can
 * never mistake it for a live or settled review. `command` is the exact
 * explicit start the owner runs; the feed only reports the obligation.
 */
export interface ReviewDueEntry {
    readonly session: string;
    readonly change: string;
    readonly definition: string;
    readonly unit: 'spec' | 'tasks' | 'integration';
    /** Stable unit identity (`task:<id>` or `section:<key>`); labels are display only. */
    readonly unitKey?: string;
    /** Bounded unit detail: a section title, a task number, or a phase. */
    readonly label?: string;
    /** The installed definition's display name, when the workspace has it. */
    readonly title?: string;
    /** The exact explicit start, e.g. `workflows(action: "start", ...)`. */
    readonly command: string;
    /** Every session that observed this obligation; `session` stays the first. */
    readonly sessions?: readonly string[];
    /** The checked task ids this obligation covers; the identity for a task unit. */
    readonly covered?: readonly string[];
    /** The reviewed-inputs digest the obligation is due at; the identity for whole scope. */
    readonly digest?: string;
    /** The outstanding conflict obligation an integration row requires coverage of. */
    readonly conflictAt?: MergeConflictIdentity;
    /**
     * ISO time this due observation was made. A retained settlement older than
     * this observation is history: the current worktree may have invalidated it.
     */
    readonly since?: string;
}
/**
 * The review-liveness route's arrays: open reviews, retained settlements, and
 * the due units no run has picked up.
 */
export interface ReviewFeed {
    readonly live: readonly ReviewLiveEntry[];
    readonly settled: readonly ReviewSettledEntry[];
    /** Absent when the host has no due unit to report. */
    readonly due?: readonly ReviewDueEntry[];
}
/**
 * The explicit start one due unit names, in the close gate's `reviewUnitText`
 * action format so the panel and the refusal steer agree. `selector` is a
 * section or task selector; a whole-scope unit carries none.
 */
export declare function reviewStartCommand(change: string, definition: string, selector?: string): string;
/** One due unit's stable identity; labels only separate untagged units. */
export declare function dueReviewKey(entry: Pick<ReviewDueEntry, 'change' | 'definition' | 'unit' | 'unitKey' | 'label'>): string;
/** Replace one unit's due row: the last evaluation wins, the obligation stamp stays. */
export declare function retainDueReview(previous: readonly ReviewDueEntry[], entry: ReviewDueEntry): ReviewDueEntry[];
/**
 * Replace one change's rows of one definition and unit kind with a completed
 * evaluation's rows: a unit the evaluation no longer reports is dropped, and a
 * row it still reports keeps its observation and sessions.
 */
export declare function reconcileDueReviews(previous: readonly ReviewDueEntry[], change: string, definition: string, unit: ReviewDueEntry['unit'], rows: readonly ReviewDueEntry[], now?: string): ReviewDueEntry[];
/** Drop one change's due rows of one unit kind before that kind is re-evaluated. */
export declare function forgetDueReviews(previous: readonly ReviewDueEntry[], change: string, unit: ReviewDueEntry['unit']): ReviewDueEntry[];
/**
 * Whether one live review covers one due row: the same unit, and for a task unit
 * every due checked task inside its coverage. A live review of the earlier tasks
 * never hides a section that grew.
 */
export declare function liveReviewCovers(entry: ReviewLiveEntry, row: ReviewDueEntry): boolean;
/**
 * Whether one settlement covers one due row at its obligation identity: the same
 * checked-task set for a task unit (a grown or shrunk section is a new obligation)
 * and the same reviewed-inputs digest for a whole-scope unit. A verdict-less or
 * non-terminal ERROR record never covers, and time never decides.
 */
export declare function settledReviewCovers(entry: ReviewSettledEntry, row: ReviewDueEntry): boolean;
/**
 * The due rows no live or waiting review and no settlement already covers: a
 * unit that was started explicitly leaves the due list as its live row arrives,
 * and a settled verdict never lingers as `due, not started`.
 */
export declare function uncoveredDueReviews(due: readonly ReviewDueEntry[], live: readonly ReviewLiveEntry[], settled: readonly ReviewSettledEntry[]): ReviewDueEntry[];
/** The settlement facts the scheduler hands the host for the retained panel. */
export interface ReviewSettlementFacts {
    readonly run: WorkflowRun;
    readonly verdict: 'PASS' | 'FINDINGS' | 'ERROR';
    readonly findings: number;
    readonly classes: readonly ReviewFindingClassCount[];
    readonly attempt: number;
    /** The executing review step, when the scheduler observed it. */
    readonly stepId?: string;
    /** The reviewed-inputs digest the settled attempt bound, when known. */
    readonly digest?: string;
    /** The scoped worktree digest the attempt bound, when its record carries one. */
    readonly scopeDigest?: string;
    /** The conflict resolution identity an integration verdict covers. */
    readonly conflictAt?: MergeConflictIdentity;
    /** The engine's failure class on an ERROR settlement. */
    readonly failureClass?: string;
    /** Epoch milliseconds when the settlement was observed. */
    readonly settledAt: number;
}
/** One pending review the host's #7 liveness projection still reports. */
export interface ReviewLiveCandidate {
    readonly run: WorkflowRun;
    readonly liveness: ReviewLiveness;
    /** This advance's admission is in flight, before the scheduler holds it. */
    readonly starting: boolean;
}
/** The host-owned facts `live()` shapes; liveness itself is never re-derived here. */
export interface ReviewLiveSource {
    /** The pending review runs the host already tracks in memory. */
    candidatesFor(workspace: string): readonly ReviewLiveCandidate[];
    /** The installed definitions of one workspace, for the review step's scope. */
    definitionsFor(workspace: string): readonly Definition[];
    /** The current attempt's bounded assignment preview for a running review. */
    previewFor?(runId: string): string | undefined;
    /** The reviewed-inputs digest the current attempt bound, for coverage identity. */
    digestFor?(runId: string): string | undefined;
    /** The scoped worktree digest the current attempt bound, for whole-scope identity. */
    scopeDigestFor?(runId: string): string | undefined;
    /** The conflict identity an integration attempt was prepared under. */
    conflictAtFor?(runId: string): MergeConflictIdentity | undefined;
    /** Read time for the report-only expiry age; absent omits expiry fields. */
    readonly now?: number;
    /** Include overdue orphaned projections as expired report-only rows. */
    readonly includeExpired?: boolean;
}
/** The shared integration decision exposed to feature plugins and status reads. */
export interface IntegrationReviewStatus {
    readonly readiness: IntegrationReadiness;
    readonly state: MergeStateStatus;
    readonly conflictAt?: MergeConflictIdentity;
}
/** The host service a feature plugin reads as `workflowsReviewStatus`. */
export interface WorkflowsReviewStatusService {
    summaries(workspace: string, changes: readonly string[]): Promise<Record<string, ChangeReviewSummary>>;
    /** Live entries for one workspace; an orphaned run is not returned. */
    live(workspace: string): Promise<readonly ReviewLiveEntry[]>;
    /**
     * Whether the change's completed plan has a current integration-review PASS.
     * The automation monitor reads this before the archive; it writes nothing.
     */
    integrationPass(workspace: string, change: string): Promise<boolean>;
    /**
     * The read-only shared integration decision: current readiness and the durable
     * merge state (`ready` or `review-required`) for the canonical change worktree.
     */
    integrationStatus(workspace: string, change: string): Promise<IntegrationReviewStatus>;
    /**
     * The current `task-review` verdict of each requested tasks.md section, read
     * from one workspace's settled records. The automation's lane wait reads it in
     * each lane worktree, so only a unit that actually settled has a verdict.
     */
    sectionVerdicts(workspace: string, change: string, sections: readonly string[]): Promise<Record<string, 'PASS' | 'FINDINGS' | 'ERROR'>>;
    /** Assignment-aware read-only status bound to the dispatch worktree and inputs. */
    assignmentStatus?(workspace: string, request: AssignmentReviewRequest): Promise<AssignmentReviewStatus>;
}
/** Report-only age after which an executor-less projection is reported expired. */
export declare const REVIEW_LIVE_EXPIRY_MS: number;
/** The documented bound on retained settlements in the review feed. */
export declare const MAX_RETAINED_REVIEWS = 200;
/**
 * A disk-derived `runId`, `session`, or `definition` is one bounded token with no
 * path or control character: a malformed record must never carry the workspace
 * path into the feed.
 */
export declare function validReviewIdentity(value: string): boolean;
/** The host facts one summary read needs beyond the workspace itself. */
export interface ReviewSummaryOptions {
    /**
     * The installed, owned `integration-review` definition's record evidence.
     * Absent when the definition is absent, foreign, or disabled: the unit is
     * omitted because the archive gate enforces no obligation.
     */
    readonly integration?: RecordEvidence;
    /** Test seam for the reviewed-input tree digest; production uses the host. */
    readonly runGit?: GitRunner;
    /** Read the archived change directory instead of an active one. */
    readonly archived?: boolean;
}
/**
 * The record evidence of the workspace's installed, owned `integration-review`
 * definition, or undefined when the definition is absent, foreign, or
 * disabled. Ownership is the same resolution the archive gate applies.
 */
export declare function integrationReviewEvidence(definitions: readonly Definition[], legacy: {
    readonly installed: ReadonlySet<string>;
    readonly enabled: ReadonlySet<string>;
}): RecordEvidence | undefined;
/** One change's static review state; an unknown or unreadable change is undefined. */
export declare function reviewSummary(workspace: string, change: string, 
/** Test seam for the artifact digest read; production uses `currentSpecDigest`. */
digestOf?: (workspace: string, change: string) => Promise<string | undefined>, options?: ReviewSummaryOptions): Promise<ChangeReviewSummary | undefined>;
/** Per-change summaries; an unknown or unreadable row is omitted, never thrown. */
export declare function summaries(workspace: string, changes: readonly string[], options?: ReviewSummaryOptions): Promise<Record<string, ChangeReviewSummary>>;
/**
 * The current task-review verdict of every requested section that has one. The
 * section resolves through the same parser an explicit start uses, and the
 * settled tail is newest first, so the first row for the unit is its current
 * verdict; a settlement of another checked set, or one that never settled, has
 * no current verdict at all.
 */
export declare function sectionVerdicts(workspace: string, change: string, sections: readonly string[], settled: readonly ReviewSettledEntry[]): Promise<Record<string, 'PASS' | 'FINDINGS' | 'ERROR'>>;
export type AssignmentReviewKind = 'whole-spec' | 'section' | 'task' | 'integration';
export interface AssignmentReviewRequest {
    readonly change: string;
    /** The actual dispatch worktree; absent reads the given workspace. */
    readonly worktree?: string;
    readonly startingRevision?: string;
    readonly kind: AssignmentReviewKind;
    readonly sectionKey?: string;
    readonly headingOrdinal?: number;
    readonly taskId?: string;
    readonly assignedTaskIds?: readonly string[];
    readonly runId?: string;
    readonly reviewedInputsDigest?: string;
}
export interface AssignmentReviewStatus {
    readonly status: 'current-pass' | 'current-findings' | 'current-error' | 'pending' | 'missing' | 'stale';
    readonly current: boolean;
    readonly kind: AssignmentReviewKind;
    readonly change: string;
    readonly worktree: string;
    readonly revision?: string;
    readonly sectionKey?: string;
    readonly headingOrdinal?: number;
    readonly checkedTaskIds?: readonly string[];
    readonly runId?: string;
    readonly digest?: string;
    readonly reason: string;
}
/**
 * Assignment-aware read-only review status. It binds the actual dispatch
 * worktree and starting revision to the recorded review run, reviewed inputs
 * and complete current checked set. Reading never writes evidence, gates or
 * settings: every call returns a fresh observation from the filesystem.
 */
export declare function assignmentReviewStatus(workspace: string, request: AssignmentReviewRequest, options?: {
    readonly runGit?: GitRunner;
    readonly definitions?: readonly Definition[];
    readonly authenticatedRun?: AuthenticatedRunReader;
}): Promise<AssignmentReviewStatus>;
type AuthenticatedRunReader = (workspace: string, runId: string) => Promise<WorkflowRun | undefined>;
/**
 * Re-read the authenticated run for every live row at the read boundary, so a
 * modified or removed run file supplies no stale or forged diagnostics.
 */
export declare function enrichLiveReviewDiagnostics(workspace: string, entries: readonly ReviewLiveEntry[], definitions: readonly Definition[], authenticatedRun: AuthenticatedRunReader): Promise<ReviewLiveEntry[]>;
/** Re-read the authenticated run for every retained row at the read boundary. */
export declare function enrichSettledReviewDiagnostics(workspace: string, entries: readonly ReviewSettledEntry[], definitions: readonly Definition[], authenticatedRun: AuthenticatedRunReader): Promise<ReviewSettledEntry[]>;
/**
 * The bounded label the live route may return. User text never carries a machine
 * path off the host: the requesting workspace is the path the route knows, and a
 * drive or UNC path is hidden wherever it appears.
 */
export declare function redactReviewLabel(text: string, workspace: string): string | undefined;
/**
 * Workspace-aware, credential-aware redaction with a separate length cap: the
 * exact workspace is replaced first (so a path adjacent to punctuation still
 * matches), then the shared sanitizer redacts credentials and drive/UNC paths
 * before the length bound is applied.
 */
export declare function sanitizeReviewTextForWorkspace(text: string, workspace: string, maximum?: number): string;
/**
 * One entry per live or waiting review in the workspace. The #7 projection
 * decides the state and the host's admission set decides `starting`; an
 * orphaned run with no executor is never reported.
 */
export declare function live(workspace: string, source: ReviewLiveSource): ReviewLiveEntry[];
/**
 * One settled review for the retained header panel. A run without its definition
 * or review step builds no entry, and a settlement never retains the live prompt
 * preview: that window closes with the review.
 */
export declare function settled(workspace: string, facts: ReviewSettlementFacts, definitions: readonly Definition[]): ReviewSettledEntry | undefined;
/** Merge the in-memory tail with the durable records: one row per run and unit, newest settlement first. */
export declare function mergeSettledReviews(memory: readonly ReviewSettledEntry[], durable: readonly ReviewSettledEntry[], cap?: number): ReviewSettledEntry[];
/**
 * Retain one settlement in the bounded tail: one row per run id, selected by
 * settlement time, so a review that started early and settled last stays.
 */
export declare function retainSettledReview(previous: readonly ReviewSettledEntry[], entry: ReviewSettledEntry, cap?: number): ReviewSettledEntry[];
/**
 * The host's discard of one run: a fenced or discarded review keeps no stale
 * PASS, while an already published terminal ERROR stays observable.
 */
export declare function discardSettledReview(previous: readonly ReviewSettledEntry[], runId: string): ReviewSettledEntry[];
/** The disk read a settled-review cache wraps; it may throw and cache nothing. */
export interface SettledReviewCacheOptions {
    readonly read: (workspace: string, definitions: readonly Definition[]) => Promise<readonly ReviewSettledEntry[]>;
    readonly ttlMs?: number;
    readonly now?: () => number;
}
/** A briefly cached durable tail that can hide a run as soon as it is discarded. */
export interface SettledReviewCache {
    entriesFor(workspace: string, definitions: readonly Definition[]): Promise<readonly ReviewSettledEntry[]>;
    discard(runId: string): void;
}
/**
 * Cache the disk-backed tail for a few seconds, but never serve a run a fence or
 * discard removed: the suppression set is applied to cached rows, a warm cache,
 * and a scan already in flight when the discard lands.
 */
export declare function createSettledReviewCache(options: SettledReviewCacheOptions): SettledReviewCache;
/**
 * The durable settled tail: terminal review records under
 * `.dsh/workflows/records/**`, selected by settlement time, deduplicated by run
 * id plus unit and bounded to MAX_RETAINED_REVIEWS. The read is tolerant and stays inside
 * the workspace; a malformed, linked, or above-the-publisher-bound record is
 * skipped, and a disk-derived identity that looks like a path is never returned.
 */
export declare function settledFromRecords(workspace: string, definitions: readonly Definition[], authenticatedRun?: AuthenticatedRunReader): Promise<ReviewSettledEntry[]>;
export type ChangeSettledReviews = {
    readonly ok: true;
    readonly entries: readonly ReviewSettledEntry[];
} | {
    readonly ok: false;
    readonly reason: string;
};
/**
 * The current task and section settlements of one change, read from its own
 * record directories without the panel's history limit. An existing unreadable
 * or malformed record is a read failure, never a missing settlement.
 */
export declare function settledReviewsForChange(workspace: string, change: string, definitions: readonly Definition[], authenticatedRun?: AuthenticatedRunReader): Promise<ChangeSettledReviews>;
export {};
