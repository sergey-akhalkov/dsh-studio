/** Guards for complete reducer snapshots written by the mesh core. */
export declare class SnapshotError extends Error {
    readonly code: 'unsafe-snapshot';
    readonly name = "SnapshotError";
    constructor(code: 'unsafe-snapshot', message: string);
}
/** Snapshots preserve complete reducer state but never full transcripts, attachments or secrets. */
export declare function assertSnapshotSafe(state: unknown): void;
