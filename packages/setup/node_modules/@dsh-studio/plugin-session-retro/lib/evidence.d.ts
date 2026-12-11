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
 * - `coverage` — per source: examined, empty, missing, unreadable, omitted, plus
 *   unbound checkpoints and undated review records;
 * - `sessions` — selection counters, skipped inherited/processed events, usage;
 * - `ownerFeedback` — bounded direct-owner excerpts with an opaque session ref;
 * - `injectedMessages` — non-owner user messages, counted but never quoted;
 * - `toolErrors` — failed tool calls linked by call id, summarized per tool;
 * - `findings` — review-finding classes with counts and bounded distinct examples
 *   that carry the change and review phase;
 * - `checkpoints` — session ref, outcome, bottleneck action, remedy targets, turn;
 * - `changes` — active/archived changes with fixes, scope, review completeness;
 * - `omitted` — examples dropped by the 32 KiB bound, per list;
 * - `gaps` — concrete reasons the window cannot prove a quiet absence.
 *
 * The result also carries `processed`, the event positions the next run needs.
 * It is returned beside the digest and never counted inside its 32 KiB bound,
 * which is measured on the exact indented JSON string the tool returns.
 *
 * Every read is sized before it is opened and every snapshot is reduced inside
 * the read handler, so no full transcript is retained.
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
    /** Checkpoint records that cannot be bound to a session, turn, and window. */
    readonly unbound?: number;
    /** Review records without a usable time; a session-bound one is attributed to its window. */
    readonly undated?: number;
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
/** One bounded review-finding example with its evidence, fix, and origin. */
export interface FindingExample {
    readonly change: string;
    readonly phase?: string;
    readonly title?: string;
    readonly evidence?: string;
    readonly fix?: string;
}
/** One review-finding class and its occurrence count. */
export interface FindingClass {
    readonly class: string;
    readonly count: number;
    /** Bounded, distinct examples; never a full finding body. */
    readonly examples: readonly FindingExample[];
}
/** Failed tool calls, linked by call id and summarized per tool. */
export interface ToolErrorSummary {
    readonly total: number;
    /** Bounded per-tool counts, sorted by count then name. */
    readonly byTool: ReadonlyArray<{
        readonly tool: string;
        readonly count: number;
    }>;
    /** Failures whose call id names no observed call. */
    readonly unattributed: number;
}
/** One checkpoint's attributable facts. */
export interface CheckpointEvidence {
    /** Opaque per-run session reference, matching `ownerFeedback.session`. */
    readonly session: string;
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
    readonly toolErrors: ToolErrorSummary;
    readonly findings: readonly FindingClass[];
    readonly checkpoints: readonly CheckpointEvidence[];
    readonly changes: readonly ChangeEvidence[];
    readonly omitted: {
        readonly ownerFeedback: number;
        readonly findings: number;
        readonly checkpoints: number;
        readonly changes: number;
    };
    readonly gaps: readonly string[];
}
/** One collection result: the bounded digest and the positions outside it. */
export interface Evidence {
    readonly digest: EvidenceDigest;
    /** Session id to highest examined seq, for the plan; never part of the bound. */
    readonly processed: Readonly<Record<string, number>>;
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
/** The exact string the evidence tool returns; the 32 KiB bound measures it. */
export declare function serializeDigest(digest: EvidenceDigest): string;
/**
 * Collect one bounded evidence digest and the event positions for the plan. The
 * window is `[since, until)` over a session's last activity; a complete session
 * has no open turn, and an explicit foreign cwd outranks its parent's workspace.
 */
export declare function collectEvidence(query: SessionQuery, options: EvidenceOptions): Promise<Evidence>;
