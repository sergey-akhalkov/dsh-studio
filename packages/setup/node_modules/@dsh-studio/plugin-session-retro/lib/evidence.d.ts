/**
 * Deterministic evidence collection for the session retrospective.
 *
 * The tool reduces completed repository sessions, review records, checkpoints,
 * and change artifacts into one JSON digest. It never returns a transcript: a
 * session contributes only bounded, redacted owner-message excerpts, counts, and
 * usage totals. The digest fields are:
 *
 * - `window` — frozen eligibility window (`from` absent on the first run);
 * - `complete` — whether every input source was fully readable and joinable;
 * - `coverage` — per source: examined, empty, missing, unreadable, omitted;
 * - `sessions` — selection counters, skipped inherited/processed events, usage;
 * - `ownerFeedback` — bounded direct-owner excerpts with an opaque session ref;
 * - `injectedMessages` — non-owner user messages, counted but never quoted;
 * - `findings` — review-finding classes with counts and one bounded example;
 * - `checkpoints` — outcome, bottleneck action, remedy targets, and turn;
 * - `changes` — active/archived changes with fixes, scope, review completeness;
 * - `processed` — session id to highest examined seq, for the next window;
 * - `omitted` — examples dropped by the 32 KiB bound, per list;
 * - `gaps` — concrete reasons the window cannot prove a quiet absence.
 *
 * Every read is sized before it is opened and every snapshot is reduced before
 * the next one starts, so no full transcript is retained.
 */
import type { SessionId } from '@deepseek-ai/dsh-session';
import type { SessionEventRecord, SessionLogSnapshot, SessionRecord } from '@deepseek-ai/dsh-session-query';
/** The narrow part of `ctx.sessionQuery` the collector drives; tests fake it. */
export interface SessionQuery {
    listSessions(signal?: AbortSignal): Promise<SessionRecord[]>;
    listEvents(sessionId: SessionId): Promise<SessionEventRecord[]>;
    readSession(sessionId: SessionId): Promise<SessionLogSnapshot>;
}
/** One digest source's explicit coverage. */
export interface SourceCoverage {
    readonly source: 'sessions' | 'reviews' | 'checkpoints' | 'changes';
    /** Items found and opened. */
    readonly examined: number;
    /** No item existed at all. */
    readonly empty: boolean;
    /** Expected items that are absent (a checked task with no review record). */
    readonly missing: number;
    /** Present items that could not be read or parsed. */
    readonly unreadable: number;
    /** Items withheld to keep the digest inside its bound. */
    readonly omitted: number;
}
/** Selection counters for the session corpus. */
export interface SessionCoverage {
    readonly examined: number;
    readonly sameWorkspace: number;
    readonly eligible: number;
    readonly read: number;
    readonly excludedForeignCwd: number;
    readonly excludedUnresolvedScope: number;
    readonly excludedTooRecent: number;
    readonly excludedBeforeWindow: number;
    readonly excludedOpenTurn: number;
    readonly unreadable: number;
    readonly empty: number;
    readonly inheritedEventsSkipped: number;
    readonly processedEventsSkipped: number;
    readonly usage?: {
        readonly sessions: number;
        readonly totalTokens: number;
    };
}
/** One bounded direct-owner excerpt. */
export interface OwnerFeedback {
    readonly at: string;
    /** Opaque per-run reference; the session id never rides an example. */
    readonly session: string;
    readonly text: string;
    readonly truncated?: true;
}
/** One review-finding class and its occurrence count. */
export interface FindingClass {
    readonly class: string;
    readonly count: number;
    /** One bounded example title, never a full finding body. */
    readonly example?: string;
}
/** One checkpoint's attributable facts. */
export interface CheckpointEvidence {
    readonly outcome: 'done' | 'continue';
    readonly turn: number;
    readonly bottleneck?: string;
    readonly remedy?: string;
}
/** One change's context and review completeness. */
export interface ChangeEvidence {
    readonly name: string;
    readonly state: 'active' | 'archived';
    readonly checkedTasks: number;
    readonly reviewRecords: number;
    readonly missingReviewRecords: number;
    readonly fixes: readonly number[];
    /** Repository-relative paths the tasks name; active changes only. */
    readonly scope: readonly string[];
}
/** The complete bounded digest returned to the synthesizing agent. */
export interface EvidenceDigest {
    readonly window: {
        readonly from: string | null;
        readonly to: string;
        readonly firstRun: boolean;
    };
    readonly complete: boolean;
    readonly coverage: readonly SourceCoverage[];
    readonly sessions: SessionCoverage;
    readonly ownerFeedback: readonly OwnerFeedback[];
    readonly injectedMessages: number;
    readonly findings: readonly FindingClass[];
    readonly checkpoints: readonly CheckpointEvidence[];
    readonly changes: readonly ChangeEvidence[];
    readonly processed: Readonly<Record<string, number>>;
    readonly omitted: {
        readonly ownerFeedback: number;
        readonly findings: number;
        readonly checkpoints: number;
        readonly changes: number;
    };
    readonly gaps: readonly string[];
}
/** Inputs that define one collection run. */
export interface EvidenceOptions {
    /** Absolute repository checkout the records are read from. */
    readonly repoRoot: string;
    /** Exclusive upper cutoff in epoch milliseconds. */
    readonly until: number;
    /** Inclusive lower cutoff; absent covers retained history (first run). */
    readonly since?: number;
    /** Highest already-examined seq per session id. */
    readonly processed?: Readonly<Record<string, number>>;
    readonly maxDigestBytes?: number;
}
/** Default combined serialized bound, in bytes. */
export declare const DIGEST_MAX_BYTES: number;
/**
 * Collect one bounded evidence digest. The window is `[since, until)` over a
 * session's last activity; a complete session has no open turn, and an explicit
 * foreign cwd outranks its parent's workspace.
 */
export declare function collectEvidence(query: SessionQuery, options: EvidenceOptions): Promise<EvidenceDigest>;
