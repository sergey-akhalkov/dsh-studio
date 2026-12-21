/**
 * Bounded, synchronous inspection of a DSH tool result. This module is pure:
 * it imports nothing, so it stays inside the host-handler import boundary.
 */
export interface ToolResultLike {
    readonly isError?: unknown;
    readonly error?: {
        readonly message?: unknown;
    };
    readonly content?: unknown;
    readonly value?: unknown;
}
export interface ToolResultTextWindow {
    /** The first `limit` characters of the canonical result text. */
    readonly text: string;
    /** The full canonical result text length, without joining or copying it. */
    readonly totalChars: number;
    /** Whether `text` is the whole canonical result text. */
    readonly complete: boolean;
}
/** The canonical result text, bounded to `limit` characters without copying the whole payload. */
export declare function boundedToolResultText(result: ToolResultLike, limit: number): ToolResultTextWindow;
/** Exact UTF-8 byte length of the canonical result text without joining its blocks. */
export declare function toolResultByteLength(result: ToolResultLike): number;
export interface BoundedToolResultMetadata {
    /** Bounded result text window handed to synchronous metadata consumers. */
    readonly detail: string;
    /** Exact byte length when it was cheap to compute; otherwise undefined and deferred. */
    readonly bytes?: number;
    readonly totalChars: number;
    readonly truncated: boolean;
    /** Whether `bytes` still needs the background exact computation. */
    readonly needsExactBytes: boolean;
}
/**
 * Extract only bounded metadata from a tool result on the handler path. Exact
 * byte length for an oversized payload is deferred to a background task.
 */
export declare function boundedToolResultMetadata(result: ToolResultLike, options?: {
    readonly detailChars?: number;
    readonly exactBytesLimit?: number;
    readonly maxRecordBytes?: number;
}): BoundedToolResultMetadata;
/** A bounded JSON rendering that never serializes more than `limit` characters. */
export declare function boundedJsonText(value: unknown, limit?: number): string;
/** Bounded worker-receipt text: content text plus a bounded rendering of the value. */
export declare function boundedWorkerReceiptText(result: ToolResultLike, limit?: number): string;
