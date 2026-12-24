import { renameSync } from 'node:fs';
import { rename } from 'node:fs/promises';
import type { HostAuth } from './host-auth.js';
import type { PolicyRefusalEvidence } from './review-policy.js';
/**
 * Durable workflow obligation runs. A run is one JSON file under
 * `.dsh/workflows/runs/`; every transition replaces the file atomically so a
 * crash leaves the previous readable state, never a torn one. An authoritative
 * run carries a host HMAC signature over its persisted state; an unsigned or
 * modified file is refused for resume, gate admission, and receipt issuance.
 */
export declare const RUN_VERSION = 1;
export declare const RUN_STATUSES: readonly ["running", "blocked", "completed", "failed", "cancelled", "interrupted"];
export type RunStatus = (typeof RUN_STATUSES)[number];
export declare const STEP_STATES: readonly ["open", "done", "blocked", "failed", "cancelled"];
export type StepState = (typeof STEP_STATES)[number];
/** The review input modes; preparation records the one it selected. */
export declare const REVIEW_MODES: readonly ["snapshot", "live"];
export type ReviewMode = (typeof REVIEW_MODES)[number];
/**
 * The bounded review-cycle boundaries. Each value is the epoch millisecond at
 * the named event; an event the engine never observed stays absent.
 */
export declare const REVIEW_PHASE_KEYS: readonly ["requestedAt", "admittedAt", "snapshotPreparedAt", "activationAt", "verdictAt", "coverageAt", "settledAt"];
export type ReviewPhaseKey = (typeof REVIEW_PHASE_KEYS)[number];
export type ReviewPhases = {
    readonly [key in ReviewPhaseKey]?: number;
};
/** Keep only finite, non-negative phase timestamps; drop an unusable object. */
export declare function reviewPhasesOf(value: unknown): ReviewPhases | undefined;
/**
 * Merge one observed boundary into a review step. A cycle-level event that was
 * already observed keeps its time, so a repeated settlement, a recovery, or a
 * stale write cannot replace it; a replacement attempt clears its own facts.
 */
export declare function stampReviewPhase(run: WorkflowRun, stepId: string, patch: ReviewPhases): WorkflowRun;
/**
 * Merge a run write's phase facts with the durable ones. A cycle-level or
 * settlement event keeps its established time; the attempt-scoped preparation
 * and activation belong to the later preparation, so an older snapshot's
 * activation never attaches to a replacement attempt.
 */
export declare function mergeReviewPhases(stored: ReviewPhases | undefined, incoming: ReviewPhases | undefined): ReviewPhases | undefined;
/** The review-cycle intervals the read boundary derives from the boundaries. */
export declare const REVIEW_INTERVALS: readonly ["admission", "snapshotPreparation", "providerActivation", "reviewerExecution", "verdictToCoverage", "coverageToSettlement", "postVerdictCompletion", "totalCycle"];
export type ReviewInterval = (typeof REVIEW_INTERVALS)[number];
export type ReviewDurations = {
    readonly [key in ReviewInterval]?: number;
};
/**
 * Derive measured intervals from the recorded boundaries. Only present, finite,
 * ordered endpoints produce an interval; equal timestamps are a measured zero,
 * and anything missing or out of order stays unknown.
 */
export declare function reviewDurations(phases: ReviewPhases | undefined): ReviewDurations;
/** A read-only interval value: a measured millisecond count or unknown. */
export type ReviewDurationValue = number | 'unknown';
export type ReviewDurationsView = {
    readonly [key in ReviewInterval]?: ReviewDurationValue;
};
/**
 * The bounded read-boundary projection of every applicable interval. Missing,
 * non-finite, or out-of-order endpoints stay `unknown`; equal observed
 * endpoints are a measured zero. A review without a coverage obligation has no
 * coverage measurements.
 */
export declare function reviewDurationsView(phases: ReviewPhases | undefined, coverageObligation: boolean): ReviewDurationsView;
/**
 * Drop a replaced attempt's own facts. The cycle-level request and admission
 * stay, and a later confirmed activation stamps the replacement attempt.
 */
export declare function resetReviewAttemptPhases(run: WorkflowRun, stepId: string): WorkflowRun;
/** Drop a superseded attempt's confirmed activation, keeping its preparation. */
export declare function resetReviewActivation(run: WorkflowRun, stepId: string): WorkflowRun;
/** Drop the terminal review outcomes that a reopened step no longer proves. */
export declare function clearReviewOutcomePhases(phases: ReviewPhases | undefined): ReviewPhases | undefined;
/** Clear terminal review outcome phases on one reopened review step. */
export declare function resetReviewOutcomePhases(run: WorkflowRun, stepId: string): WorkflowRun;
/** What satisfied one step. */
export interface RunEvidence {
    readonly kind: string;
    /** The workspace-relative path, call id, or record the evidence names. */
    readonly ref?: string;
    readonly path?: string;
    readonly detail?: string;
    readonly digest?: string;
    readonly answer?: string;
    readonly callId?: string;
    readonly bytes?: number;
    readonly at?: number;
    /** The plain non-zero shell exit the host confirmed for a failed dispatch. */
    readonly exitCode?: number;
    /** The schema-validated child result a subagent step settled on. */
    readonly result?: unknown;
}
export interface RunStep {
    readonly id: string;
    readonly state: StepState;
    readonly requestedAt?: number;
    readonly at?: number;
    /** Dispatch refusals before start; the engine's own retry bound reads it. */
    readonly attempts?: number;
    /** Turn-close steers for this step, the close gate's own per-turn count. */
    readonly steers?: number;
    /** The turn in which this step was last steered, so one turn steers once. */
    readonly lastTurn?: number;
    readonly evidence?: RunEvidence;
    readonly reason?: string;
    /** The review input mode the attempt's preparation selected; absent until then. */
    readonly reviewMode?: ReviewMode;
    /**
     * A bounded snapshot-fallback cause kept across settlement: one of
     * `SNAPSHOT_FALLBACK_CATEGORIES` for new writes, while an older signed run
     * may still carry its legacy free-form text.
     */
    readonly fallbackReason?: string;
    /** The bounded review-cycle boundaries observed for this review step. */
    readonly phases?: ReviewPhases;
    /** The producer-owned failure class of a blocked or failed step. */
    readonly failureClass?: string;
    /** Confirmed CYBER_POLICY refusal kept on a failed exceptional round. */
    readonly policyRefusal?: PolicyRefusalEvidence;
    /** The structured review settlement this step was last written from. */
    readonly settlement?: StepSettlement;
    /** The per-run frozen review evidence, preserved when a later review replaces the record. */
    readonly reviewEvidence?: {
        readonly workspace?: string;
        readonly reviewedWorktree?: string;
        readonly reviewedRevision?: string;
        readonly headingOrdinal?: number;
        readonly reviewedTasks?: readonly {
            readonly id: string;
            readonly number: string;
            readonly text: string;
        }[];
        readonly reviewedHead?: string;
        readonly scopeDigest?: string;
        readonly worktreeDigest?: string;
    };
}
/** The review verdict/findings identity of a settlement, free of rendered text. */
export interface StepSettlement {
    readonly verdict: 'PASS' | 'FINDINGS' | 'ERROR';
    readonly findings: number;
    /** The normalized repeated-class line, or the empty string when none repeat. */
    readonly classes: string;
}
export declare function classifyFailure(reason: string | undefined): string;
/** A visible refusal or bypass; never a pass. */
export interface RunViolation {
    readonly stepId?: string;
    readonly at: number;
    readonly reason: string;
}
/** The definition identity a run records at creation; copied, never looked up. */
export interface RunDefinitionRef {
    readonly id: string;
    readonly name: string;
    readonly version: number;
}
export interface WorkflowRun {
    /** The branch or loop successor selected by the last executed edge. */
    readonly nextStep?: string;
    /** The ordered selected path from the last executed edge. */
    readonly branchPath?: readonly string[];
    readonly v: typeof RUN_VERSION;
    readonly id: string;
    /** The definition identity in effect when the run started. */
    readonly definition: RunDefinitionRef;
    readonly trigger: string;
    readonly session: string;
    readonly workspaceKey: string;
    readonly status: RunStatus;
    readonly createdAt: number;
    readonly updatedAt: number;
    /** A bounded explanation for an interrupted or blocked run. */
    readonly reason?: string;
    /** Turn-close refusals since the last visible violation. */
    readonly turnBlocks?: number;
    readonly context: Readonly<Record<string, unknown>>;
    readonly steps: readonly RunStep[];
    readonly violations: readonly RunViolation[];
    /** The trigger identity that produced this run, for dedupe after reload. */
    readonly dedupeKey?: string;
    /**
     * Every trigger identity a resumed run has accepted: the scalar `dedupeKey`
     * plus each later resume's key. Seeded and released as one set.
     */
    readonly triggerKeys?: readonly string[];
    /**
     * The stable review key captured at start, outside the bounded context whose
     * truncation could drop it. A resume only matches this captured key.
     */
    readonly reviewKey?: string;
    /** The review rule and store captured at start, outside the bounded context. */
    readonly reviewRule?: string;
    readonly reviewStore?: string;
    /** The turn whose maxBlocks budget the current turnBlocks count belongs to. */
    readonly turnBlocksTurn?: number;
}
/** The run directory for one workspace. */
export declare function runsDirectory(workspace: string): string;
/** The run file for one id. */
export declare function runPath(workspace: string, id: string): string;
/** The producer's durable run id: `run-<base36 time>-<8 hex>`. */
export declare const RUN_ID: RegExp;
/** A fresh stable run id. */
export declare function newRunId(now?: number): string;
export interface CreateRunInput {
    readonly definition: string | RunDefinitionRef;
    /** Legacy input fields, normalized into `definition` before persistence. */
    readonly definitionName?: string;
    readonly definitionVersion?: number;
    readonly trigger: string;
    readonly session: string;
    readonly workspace: string;
    readonly context?: Readonly<Record<string, unknown>>;
    readonly steps: readonly string[];
    readonly now?: number;
    readonly id?: string;
    readonly dedupeKey?: string;
    readonly triggerKeys?: readonly string[];
    readonly reviewKey?: string;
    readonly reviewRule?: string;
    readonly reviewStore?: string;
}
/** Normalize an input or stored definition identity to the persisted object. */
export declare function definitionRefOf(definition: unknown, legacyName?: unknown, legacyVersion?: unknown): RunDefinitionRef;
/** Build a new running run with every step open. */
export declare function createRun(input: CreateRunInput): WorkflowRun;
/**
 * The workspace's run-store revision. A snapshot read at one revision stays
 * exact until the next write there, so a caller may reuse it across events
 * instead of re-reading and re-verifying every stored run.
 */
export declare function runStoreRevision(workspace: string): number;
/** Persist one run atomically and sign its authoritative state. */
export interface WriteRunOptions {
    readonly renameSync?: typeof renameSync;
}
export declare function writeRunSync(workspace: string, run: WorkflowRun, auth: HostAuth, options?: WriteRunOptions & {
    cancelled?: () => boolean;
}): void;
export interface WriteRunAsyncOptions {
    readonly rename?: typeof rename;
    /** Checked immediately before the run file is published. */
    readonly cancelled?: () => boolean;
}
export declare function writeRun(workspace: string, run: WorkflowRun, auth: HostAuth, options?: WriteRunAsyncOptions): Promise<boolean>;
/**
 * Read and authenticate one run. An unsigned, modified, or forged file reads as
 * absent: no caller may resume, admit, or issue a receipt from it.
 */
/** The one key two spellings of one workspace share. */
export declare function workspaceStoreKey(value: string): string;
/** Compare the run's bound workspace with the workspace asking for it. */
export declare function sameWorkspace(left: string, right: string): boolean;
export declare function readAuthenticatedRun(workspace: string, id: string, auth: HostAuth): Promise<WorkflowRun | undefined>;
/** Read one run for display only; never use this for authority. */
export declare function readRunUnverified(workspace: string, id: string): Promise<WorkflowRun | undefined>;
export interface StoredRunEntry {
    readonly id: string;
    readonly size: number;
    readonly mtimeMs: number;
    /** The change time; any write moves it, and `utimes` cannot restore it. */
    readonly ctimeMs: number;
    /** The filesystem identity, so a rename-replacement is not the same file. */
    readonly ino: number;
}
/**
 * Every run file on disk, oldest first, as retention sees it. Only `ENOENT`
 * means absent history; any other listing or stat failure propagates so a gate
 * cannot read an unreadable store as an empty one.
 */
export declare function storedRuns(workspace: string): Promise<StoredRunEntry[]>;
/**
 * The store revision of one listing: a digest over every run file's identity.
 * Size and modification time alone can be restored after a replacement, so the
 * change time (which `utimes` cannot set) and the filesystem identity are part of
 * the proof. This is a freshness proof, never authentication: the runs bound to
 * the revision are what the host key signs.
 * shortcut: freshness rides on the OS change time, which user-mode writers
 * cannot restore; upgrade to a content digest if an actor able to forge file
 * times is inside the threat model.
 */
export declare function listingRevision(entries: readonly StoredRunEntry[]): string;
/** The run-store revision and whether it proves a store this workspace owns. */
export interface RunStoreProof {
    readonly revision: string;
    readonly complete: boolean;
}
/**
 * The current run-store revision, from file metadata only. A warm cache compares
 * this string instead of reading every record: any in-place replacement moves a
 * file's change time, and any addition, deletion, or rename moves the listing.
 */
export declare function readRunStoreProof(workspace: string, stopped?: () => boolean): Promise<RunStoreProof>;
/**
 * A cheap cross-process change probe for the run store: its own directory's
 * identity. Every durable write renames a fresh file into the directory, so any
 * legitimate addition, replacement, or deletion moves this value.
 */
export declare function runsDirectoryProbe(workspace: string): Promise<string>;
/** The snapshot file of one workspace; outside the run directory it describes. */
export declare function verifiedSnapshotPath(workspace: string): string;
/**
 * The whole-history verification result another process already obtained at
 * one revision, or undefined when this process must verify the history itself:
 * another workspace, another revision, another signing authority, or a record
 * that does not verify as this key's own.
 */
export declare function readVerifiedSnapshot(workspace: string, auth: HostAuth, revision: string, options?: {
    readonly stopped?: () => boolean;
    readonly signal?: AbortSignal;
}): Promise<{
    readonly runs: readonly WorkflowRun[];
    readonly complete: boolean;
} | undefined>;
/** Publish one verified listing for the other processes of this workspace. */ export declare function writeVerifiedSnapshot(workspace: string, auth: HostAuth, revision: string, runs: readonly WorkflowRun[], complete: boolean): Promise<void>;
/** Every readable run in one workspace, oldest first (display only). */
export declare function listRuns(workspace: string): Promise<WorkflowRun[]>;
/** Every run that authenticates against the host key, with its read completeness. */
export interface ListReportingOptions {
    /** Test seam: called when the history is verified instead of reused. */
    readonly onFullVerification?: () => void | Promise<void>;
    /** Cancellation of the owning turn while the history is read. */
    readonly stopped?: () => boolean;
    /** Abort signal for an in-flight snapshot read. */
    readonly signal?: AbortSignal;
}
/**
 * Every run that authenticates against the host key. The returned revision is
 * present only when every listed file's verified bytes proved it, so a caller
 * may bind a cached value to that exact revision and drop it when the store's
 * metadata proof moves.
 */
export declare function listAuthenticatedRunsReporting(workspace: string, auth: HostAuth, options?: ListReportingOptions): Promise<{
    readonly runs: WorkflowRun[];
    readonly complete: boolean;
    readonly revision?: string;
}>;
/** Every run that authenticates against the host key. */
export declare function listAuthenticatedRuns(workspace: string, auth: HostAuth): Promise<WorkflowRun[]>;
/** Replace one step's state and stamp the run. Pure. */
export declare function settleStep(run: WorkflowRun, stepId: string, state: StepState, patch?: {
    readonly at?: number;
    readonly evidence?: RunEvidence;
    readonly reason?: string;
    readonly failureClass?: string;
    readonly attempts?: number;
    readonly settlement?: StepSettlement;
    readonly policyRefusal?: PolicyRefusalEvidence;
}): WorkflowRun;
/** Move a run to a terminal or blocked status and stamp it. Pure. */
export declare function setRunStatus(run: WorkflowRun, status: RunStatus, now?: number, reason?: string): WorkflowRun;
/**
 * The interrupted replacement for a run whose session ended, or undefined when
 * the run is unaffected or already interrupted. A stale advance must use this
 * instead of persisting a non-interrupted state.
 */
export declare function interruptEndedRun(run: WorkflowRun, ended: boolean, now?: number): WorkflowRun | undefined;
/** Restore a step's close-gate steer budget; a dispatch count is never reset here. */
export declare function resetStepSteers(run: WorkflowRun, stepId: string): WorkflowRun;
export declare function addViolation(run: WorkflowRun, detail: string, options?: {
    readonly kind?: string;
    readonly step?: string;
    readonly at?: number;
}): WorkflowRun;
/** Count one turn-close refusal on the run. Pure. */
export declare function incrementTurnBlocks(run: WorkflowRun, now?: number): WorkflowRun;
/** Reset the refusal count after the visible violation allows one close. Pure. */
export declare function resetTurnBlocks(run: WorkflowRun, now?: number): WorkflowRun;
/**
 * Terminally classify a run whose trigger later evaluates as not applicable.
 * The unexecuted required steps are released so retention can prune it; it is
 * never a pass.
 */
export declare function completeNotApplicable(run: WorkflowRun, now?: number): WorkflowRun;
/** Retention defaults: 30 days and 20 MB of run files. */
export declare const RUN_RETENTION_DAYS = 30;
export declare const RUN_RETENTION_BYTES: number;
export declare const DAY_MS: number;
export interface PruneOptions {
    readonly auth: HostAuth;
    readonly now?: number;
    readonly retentionMs?: number;
    readonly maxBytes?: number;
    /** Test seam: a deletion that throws never counts as removed. */
    readonly unlink?: (path: string) => Promise<void>;
}
export interface PruneResult {
    readonly removed: readonly string[];
    readonly retained: readonly string[];
}
/**
 * Prune terminal runs first: expired (30 days) then, while the workspace is over
 * its byte cap, the oldest terminal run. A running or blocked run is retained.
 * Receipts live outside this directory and are never touched.
 */
export declare function hasTamperedRuns(workspace: string, auth: HostAuth): Promise<boolean>;
export declare function pruneRuns(workspace: string, options: PruneOptions): Promise<PruneResult>;
/** A run id's content identity for diagnostics; never a secret. */
export declare function runDigest(run: WorkflowRun): string;
/** A bounded one-line failure reason for a run record. */
export declare function runFailure(error: unknown): string;
/** Run limits: concurrent open runs and the serialized context cap. */
export declare const DEFAULT_MAX_RUNS = 20;
export declare const MAX_CONTEXT_BYTES = 4096;
/** Failed tool dispatches retried before a task-review run becomes terminal. */
export declare const MAX_TOOL_STEP_ATTEMPTS = 3;
/** A run is open while it can still be resumed or steered. */
export declare function isOpenRun(run: WorkflowRun): boolean;
/**
 * Whether a run consumes one of the shared admission slots. Only a run that is
 * still advancing does: an interrupted run is resumable history kept for
 * `workflows resume`, and a dead session's leftovers must never fill the limit
 * and refuse every new run.
 */
export declare function isLiveSlot(run: WorkflowRun): boolean;
/** The number of runs that consume an admission slot. */
export declare function liveSlotCount(runs: readonly WorkflowRun[]): number;
/** The number of open runs, including resumable interrupted history. */
export declare function openRunCount(runs: readonly WorkflowRun[]): number;
/** Whether one more run would exceed the configured limit. */
export declare function runLimitExceeded(runs: readonly WorkflowRun[], maxRuns: number): boolean;
/** The open runs of one session; a different session cannot satisfy them. */
export declare function sessionRunsFor(runs: readonly WorkflowRun[], session: string): WorkflowRun[];
/**
 * A step belongs to the run's session. Another session may see the run in the
 * view but cannot satisfy its step.
 */
export declare function assertRunSession(run: WorkflowRun, session: string): void;
/** The step currently requested and still open, if any. */
export declare function activeStep(run: WorkflowRun): RunStep | undefined;
/**
 * Request one step. A run executes one main step at a time: requesting a second
 * step while another request is still open is refused. Re-requesting the same
 * step increments its bounded steer count instead; a dispatch refusal count is
 * a different fact and is only written by the tool executor.
 */
export declare function requestStep(run: WorkflowRun, stepId: string, now?: number): WorkflowRun;
/** A bounded copy of a run context: an oversized value keeps its keys and a marker. */
export declare function boundContext(context: Readonly<Record<string, unknown>>, maxBytes?: number): Readonly<Record<string, unknown>>;
/**
 * Whether a context fits the signed bound once its published verdict appends the
 * consumed flag. Admission checks the final shape, so consuming a valid request
 * can never grow the signed context over the limit.
 */
export declare function reviewContextWithinBound(context: Readonly<Record<string, unknown>>, maxBytes?: number): boolean;
