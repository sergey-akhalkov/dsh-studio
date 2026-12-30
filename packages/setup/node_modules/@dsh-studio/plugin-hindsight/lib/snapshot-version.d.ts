export declare const SNAPSHOT_METADATA_SCHEMA_VERSION = 1;
export interface BankExportTime {
    readonly bankId: string;
    readonly exportedAt: string;
}
export interface SnapshotWriter {
    readonly nodeId: string;
    readonly generation: number;
}
export interface SnapshotMetadata {
    readonly schemaVersion: 1;
    readonly generationId: string;
    readonly parentId: string | null;
    readonly ancestorIds: readonly string[];
    readonly contentHash: string;
    readonly checksums: Readonly<Record<string, string>>;
    readonly banks: readonly BankExportTime[];
    readonly writer: SnapshotWriter;
    readonly logicalClock: number;
    readonly createdAt: string;
}
export interface LogicalClockState {
    readonly clock: number;
    readonly mutationCount: number;
    readonly contentHash: string;
}
export interface LogicalClockInput {
    /** Absolute count of included memory mutations observed in the database. */
    readonly mutationCount: number;
    readonly contentHash: string;
    /** Heartbeat or no-content-change exports never advance the clock. */
    readonly heartbeat?: boolean;
}
/**
 * Advance the logical mutation clock only for included memory mutations or
 * content changes. Re-exporting unchanged/older data later never looks newer.
 */
export declare function advanceLogicalClock(previous: LogicalClockState | undefined, input: LogicalClockInput): LogicalClockState;
/** SHA-256 of every file carried by a snapshot archive. */
export declare function snapshotChecksums(files: ReadonlyMap<string, Uint8Array>): Record<string, string>;
export interface CreateSnapshotMetadataInput {
    readonly contentHash: string;
    readonly checksums: Readonly<Record<string, string>>;
    readonly banks: readonly BankExportTime[];
    readonly writerNodeId: string;
    readonly writerGeneration: number;
    readonly mutationCount: number;
    readonly parent?: SnapshotMetadata | null;
    readonly previousClock?: LogicalClockState;
    readonly heartbeat?: boolean;
    readonly createdAt?: string;
    readonly generationId?: string;
}
/** Build complete snapshot metadata with lineage, checksums and a monotonic data version. */
export declare function createSnapshotMetadata(input: CreateSnapshotMetadataInput): {
    metadata: SnapshotMetadata;
    clock: LogicalClockState;
};
export type SnapshotWinner = 'left' | 'right' | 'equal';
export type SnapshotComparisonReason = 'causal-continuation' | 'data-version' | 'tie-break' | 'equal';
export interface SnapshotComparison {
    readonly winner: SnapshotWinner;
    readonly reason: SnapshotComparisonReason;
    readonly clockTrust: {
        readonly limited: boolean;
        readonly message?: string;
    };
}
export interface SnapshotCompareOptions {
    /** Difference between the two writer wall clocks, when measured. */
    readonly clockSkewMs?: number;
    /** Configured tolerance; exceeding it reports the clock-trust limitation. */
    readonly clockSkewToleranceMs?: number;
}
/**
 * Compare two complete snapshots. Lineage wins first, then the logical data
 * version; equal versions use a deterministic node/generation/hash tie-break.
 * Export and Git times are never consulted for freshness.
 */
export declare function compareSnapshotFreshness(left: SnapshotMetadata, right: SnapshotMetadata, options?: SnapshotCompareOptions): SnapshotComparison;
export interface SnapshotSelection {
    readonly winner: SnapshotMetadata;
    readonly loser: SnapshotMetadata;
    readonly comparison: SnapshotComparison;
}
/** Choose the winning whole memory and identify the losing snapshot to retain. */
export declare function selectFresherSnapshot(left: SnapshotMetadata, right: SnapshotMetadata, options?: SnapshotCompareOptions): SnapshotSelection;
/** Fold a set of candidate snapshots into one winner deterministically. */
export declare function selectFreshestSnapshot(snapshots: readonly SnapshotMetadata[], options?: SnapshotCompareOptions): SnapshotMetadata | undefined;
export interface QuarantineRecord {
    readonly schemaVersion: 1;
    readonly retainedAt: string;
    readonly winner: SnapshotMetadata;
    readonly loser: SnapshotMetadata;
    readonly comparison: SnapshotComparison;
    readonly archiveFile?: string;
}
export interface RetainLoserResult {
    readonly directory: string;
    readonly recordPath: string;
    readonly archivePath?: string;
}
/**
 * Durably retain a losing snapshot in quarantine with the comparison record.
 * The active runtime never reads quarantine as active memory.
 */
export declare function retainLosingSnapshot(quarantineRoot: string, selection: SnapshotSelection, archiveBytes?: Uint8Array, options?: {
    readonly retainedAt?: string;
    readonly archiveFileName?: string;
}): RetainLoserResult;
