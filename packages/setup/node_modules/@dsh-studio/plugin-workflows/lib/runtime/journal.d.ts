import { type AreaWatermarks, type CompactPayload, type JournalCheckpoint, type JournalRecord, type WorkflowEvent } from './contracts.js';
/** Directories owned below one runtime area directory. */
export declare const RUNTIME_DIRECTORIES: readonly ["inbox", "journal", "checkpoints", "leases", "outbox", "indexes", "snapshots"];
export declare const DEFAULT_MAX_SEGMENT_BYTES: number;
export type WatermarkStage = 'observed' | 'persisted' | 'applied' | 'settled';
export type JournalAppendResult = {
    readonly status: 'accepted';
    readonly record: JournalRecord;
} | {
    readonly status: 'duplicate';
    readonly record: JournalRecord;
} | {
    readonly status: 'gap';
    readonly producerId: string;
    readonly expectedSequence: number;
    readonly receivedSequence: number;
};
export interface OutboxEntryInput {
    readonly id: string;
    readonly kind: string;
    readonly payload?: CompactPayload;
    readonly createdAt?: number;
    readonly attempts?: number;
    readonly notBefore?: number;
    readonly lastError?: string;
}
export interface OutboxEntry {
    readonly id: string;
    readonly kind: string;
    readonly payload: CompactPayload;
    readonly createdAt: number;
    readonly attempts: number;
    readonly notBefore?: number;
    readonly lastError?: string;
}
/** Integrity failure in a journal segment, checkpoint, watermark file, or outbox item. */
export declare class JournalCorruptionError extends Error {
    readonly name = "JournalCorruptionError";
}
/** Caller violated per-producer ordering, epoch, or event identity. */
export declare class JournalSequenceError extends Error {
    readonly name = "JournalSequenceError";
}
/**
 * Durable, HMAC-protected runtime storage for one runtime area. A single runtime owner writes
 * each area; every file is fsynced before its write is reported as durable.
 */
export declare class RuntimeJournal {
    private readonly areaDir;
    private readonly journalDir;
    private readonly checkpointsDir;
    private readonly outboxDir;
    private readonly hmacKey;
    private readonly maxSegmentBytes;
    private readonly eventIndex;
    private readonly producers;
    private watermarkState;
    private nextPosition;
    private nextSegmentNumber;
    private writableSegment;
    private opened;
    private latestCheckpoint;
    private mutationTail;
    constructor(areaDir: string, hmacKey: Buffer, options?: {
        readonly maxSegmentBytes?: number;
    });
    /** Creates the area layout, verifies existing segments, and loads the latest checkpoint. */
    open(): Promise<JournalCheckpoint | undefined>;
    /** Validates and persists one event; a gap is reported without writing anything. */
    append(input: WorkflowEvent): Promise<JournalAppendResult>;
    private appendLocked;
    /** Seals the active segment so the next accepted append starts a new one. */
    rotateSegment(): Promise<void>;
    /** Re-verifies every segment and returns records in persisted position order. */
    records(): Promise<JournalRecord[]>;
    readAll(): Promise<JournalRecord[]>;
    /** Atomically and durably replaces one area's signed checkpoint. */
    saveCheckpoint(input: JournalCheckpoint): Promise<void>;
    private saveCheckpointLocked;
    /** Loads one area's checkpoint, or the latest verified checkpoint across all areas. */
    loadCheckpoint(area?: string): Promise<JournalCheckpoint | undefined>;
    /** Returns a snapshot of all persisted area watermarks. */
    watermarks(): Readonly<Record<string, AreaWatermarks>>;
    /** Advances one area stage monotonically and persists the signed watermark state. */
    advanceWatermark(area: string, stage: WatermarkStage, sequence: number): Promise<AreaWatermarks>;
    private advanceWatermarkLocked;
    /** Durably enqueues an idempotent action; re-enqueueing the same content returns the existing item. */
    enqueueOutbox(input: OutboxEntryInput): Promise<OutboxEntry>;
    private enqueueOutboxLocked;
    /** Verifies and returns every unacknowledged outbox item in deterministic order. */
    pendingOutbox(): Promise<OutboxEntry[]>;
    /** Verifies then removes one outbox item; false means it was already acknowledged. */
    ackOutbox(id: string): Promise<boolean>;
    private ackOutboxLocked;
    private assertOpen;
    private serialize;
    private sign;
    private verifySignature;
    private resetState;
    private journalSegments;
    private readJournal;
    private parseRecord;
    private listCheckpointFiles;
    private readCheckpointFile;
    private persistWatermarks;
    private readWatermarks;
    private readOutboxFile;
}
