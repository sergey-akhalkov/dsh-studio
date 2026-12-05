/**
 * The eligible prior conversation of one session: direct owner prompts and
 * assistant text, resolved from the live store or from a cold stored log. The
 * import itself lives on the session observer's queue, behind the live events.
 */
import { type SessionEventLike, type SessionQueryLike, type SessionsLike } from './surfaces.js';
/** One eligible history event, in event order. */
export interface HistoryMessage {
    readonly kind: 'prompt' | 'assistant';
    readonly seq: number;
    readonly text: string;
}
/** The eligible history before one exclusive cutoff. */
export interface SessionHistory {
    /** The latest event sequence plus one; events at or above it are not history. */
    readonly cutoff: number;
    readonly messages: readonly HistoryMessage[];
}
/** The read surface the selection and the import share. */
export interface HistorySourceLike {
    /** Eligible messages below `belowSeq`; absent `belowSeq` computes the cutoff. */
    read(sessionId: string, belowSeq?: number): Promise<SessionHistory | undefined>;
}
/** History resolver seams. */
export interface HistorySourceOptions {
    readonly sessions?: SessionsLike | undefined;
    /** Reads a cold stored log; undefined only in minimal test wiring. */
    readonly sessionQuery?: SessionQueryLike | undefined;
    readonly warn?: (message: string) => void;
}
/** Resolve one session's history from its live snapshot or its cold stored log. */
export declare class HistorySource implements HistorySourceLike {
    private readonly options;
    constructor(options: HistorySourceOptions);
    read(sessionId: string, belowSeq?: number): Promise<SessionHistory | undefined>;
}
/** The latest event sequence plus one; an empty log has cutoff zero. */
export declare function cutoffOf(events: readonly SessionEventLike[]): number;
/**
 * Read one event log into its eligible history: only direct owner prompts and
 * assistant text below the cutoff; tool calls, results, reasoning, and commands
 * are never history.
 */
export declare function historyOf(events: readonly SessionEventLike[], belowSeq?: number): SessionHistory;
