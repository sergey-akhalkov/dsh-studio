/**
 * Durable session involvement: the changes a session edited or created, kept
 * outside the run store so a restarted host can still evaluate an involvement
 * condition for the same session. A session may touch more than one change
 * before a turn closes, so the record is a set.
 */
export declare const SESSION_ID: RegExp;
export declare function involvementPath(workspace: string, session: string): string;
export declare function readInvolvement(workspace: string, session: string): Promise<readonly string[]>;
/**
 * The session's involved changes; undefined when the record exists but could not
 * be read, so a caller can retry instead of treating it as an empty record.
 */
export declare function readInvolvementResult(workspace: string, session: string): Promise<readonly string[] | undefined>;
export declare function writeInvolvement(workspace: string, session: string, changes: readonly string[]): Promise<void>;
/** A session's known involved changes plus whether every source could be read. */
export interface InvolvementSnapshot {
    /** Every active change known from the in-memory set, the record, or a write. */
    readonly changes: Set<string>;
    /**
     * Whether the persisted record and the active-change set were both readable.
     * The goal guard refuses an incomplete snapshot; the turn-close gates keep the
     * known changes so a failed read cannot skip them.
     */
    readonly complete: boolean;
}
/** Merge the involvement sources, distinguishing a failed read from an empty set. */
export declare function involvementSnapshot(tracked: readonly string[], stored: readonly string[] | undefined, active: ReadonlySet<string> | undefined): InvolvementSnapshot;
/** The merged set and whether the persisted record could be read. */
export interface InvolvementMerge {
    readonly changes: readonly string[];
    /** The persisted record could not be read; nothing was written. */
    readonly unreadable: boolean;
}
/**
 * Merge changes into a session's persisted involvement record as one queued
 * read-merge-write. The batch start and the tool-result handler both write this
 * record; a writer that merged a stale read would otherwise replace a change
 * the other just persisted.
 */
export declare function mergeInvolvement(workspace: string, session: string, changes: readonly string[], known?: readonly string[]): Promise<InvolvementMerge>;
