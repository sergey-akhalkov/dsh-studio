import { type ArchiveEntries } from './export-zip.js';
export type ConflictMergeStatus = 'merged' | 'nothing-to-merge' | 'failed';
export interface ConflictMergeSkipCounts {
    readonly inCommonAncestor: number;
    readonly inWinner: number;
    readonly deleted: number;
    readonly invalid: number;
}
export interface ConflictMergeResult {
    readonly status: ConflictMergeStatus;
    readonly documentIds: readonly string[];
    readonly skipped: ConflictMergeSkipCounts;
    readonly importedDocuments: number;
    readonly archiveBytes?: Uint8Array;
    readonly retainedLoserArchive?: string;
    readonly error?: string;
    readonly manualQueueRequired: false;
}
export interface HindsightDocumentMergeApi {
    importDocuments(input: {
        readonly bankId: string;
        readonly archive: Uint8Array;
        readonly documentConflict: 'skip';
    }): Promise<{
        readonly documentsImported?: number;
    } & Record<string, unknown>>;
}
export interface ConflictMergeOptions {
    readonly bankId: string;
    readonly loser: ArchiveEntries;
    readonly winner: ArchiveEntries;
    readonly commonAncestor?: ArchiveEntries;
    readonly api?: HindsightDocumentMergeApi;
    readonly quarantineDir?: string;
    readonly generationId?: string | number;
    readonly now?: () => Date;
    readonly log?: (line: string) => void;
}
/** Retain only an already-sanitized losing archive in quarantine. */
export declare function retainSanitizedLosingArchive(quarantineDir: string, bankId: string, sanitizedLoserEntries: ArchiveEntries, generationId?: string | number): string;
/**
 * Import only provably new, non-deleted documents from a sanitized loser
 * archive with `document_conflict=skip`. Serving is never blocked by a merge
 * failure and no manual resolution queue is created.
 */
export declare function reconcileConflictMerge(options: ConflictMergeOptions): Promise<ConflictMergeResult>;
/** HTTP adapter for document-only merge import with `document_conflict=skip`. */
export declare function createHttpDocumentMergeApi(apiUrl: string, fetchImpl?: typeof fetch): HindsightDocumentMergeApi;
