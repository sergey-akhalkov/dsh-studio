/**
 * Durable pending exceptional-publication rollback data. An entry names the
 * portable approvals one unfinished publication may create or replace; until
 * the new local verdict commits or rollback completes, those approvals are not
 * accepted evidence. A missing file means no pending publication; an unreadable
 * or malformed file fails closed.
 */
export declare const PENDING_PUBLICATION_FILE = ".dsh/workflows/pending-publications.json";
export declare const PENDING_PUBLICATION_VERSION = 1;
export interface PendingPublicationPath {
    /** Workspace-relative portable approval path. */
    readonly path: string;
    /** Original bytes when the attempt replaced an existing approval. */
    readonly prior?: string;
}
export interface PendingPublication {
    readonly change: string;
    readonly runId: string;
    readonly paths: readonly PendingPublicationPath[];
    /** Local verdict record whose commit is the publication's commit point. */
    readonly recordPath?: string;
    /** Portable approval `time` stamp owned by the attempt, for safe rollback. */
    readonly approvalTime?: string;
}
export type PendingPublicationsRead = {
    readonly kind: 'none';
} | {
    readonly kind: 'ok';
    readonly publications: readonly PendingPublication[];
} | {
    readonly kind: 'malformed';
    readonly error: string;
};
/** The change name one portable approval path belongs to, active or archived. */
export declare function portableApprovalChangeOf(path: string): string | undefined;
/** Parse the durable publication journal text; any shape fault is malformed. */
export declare function parsePendingPublications(raw: string): PendingPublicationsRead;
/** Read the pending publication journal of a workspace root. */
export declare function readPendingPublications(workspace: string): PendingPublicationsRead;
/** The portable approval paths a pending publication withholds for one change. */
export declare function pendingApprovalPathsOf(read: PendingPublicationsRead, change: string): ReadonlySet<string>;
/**
 * Whether pending exceptional-publication rollback data blocks an approval
 * boundary (completion, readiness, managed merge, archive). A missing journal
 * never blocks; a malformed/unreadable journal fails closed; a publication
 * entry blocks its change (or every change when no change is named).
 */
export declare function pendingRollbackBlocks(workspace: string, change?: string): {
    readonly ok: true;
} | {
    readonly ok: false;
    readonly reason: string;
};
/**
 * Whether a staged approval path is covered by a pending publication of its
 * change. An archived staged path maps to the undated change name, because the
 * pending journal was written before the archive move.
 */
export declare function stagedApprovalPending(read: PendingPublicationsRead, stagedPath: string): boolean;
/** Serialize journal read-modify-write mutations for one workspace. */
export declare function withPendingPublicationJournalLock<T>(workspace: string, action: () => Promise<T>): Promise<T>;
/**
 * Persist durable rollback data for one unfinished exceptional publication
 * before its first portable approval write. A malformed existing journal is
 * never overwritten: the caller fails closed and keeps the prior verdict.
 */
export declare function beginPendingPublication(workspace: string, publication: PendingPublication): Promise<void>;
/** Clear one publication's journal entry after its local verdict commit or rollback. */
export declare function settlePendingPublication(workspace: string, change: string, runId: string): Promise<void>;
/** Replace the journal atomically; callers hold the publication journal lock. */
export declare function replacePendingPublications(workspace: string, publications: readonly PendingPublication[]): Promise<void>;
/** Drop one approval path from pending rollback data after its rollback settles. */
export declare function completePendingPublicationPath(workspace: string, path: string, identity?: {
    readonly change: string;
    readonly runId: string;
}): Promise<void>;
/**
 * Roll back one unfinished publication's approvals: restore prior bytes for
 * replaced approvals still owned by the attempt, remove created approvals still
 * owned by it, and leave newer successor approvals untouched. Returns false
 * when a destination is unreadable, ownership cannot be proven (fail closed),
 * or the Git index still stages an approval from this unfinished publication.
 */
export declare function rollbackPendingPublication(workspace: string, publication: PendingPublication): Promise<boolean>;
/** Read the prior portable approval bytes for rollback, failing closed on unreadable files. */
export declare function priorApprovalBytes(workspace: string, path: string): string | undefined;
