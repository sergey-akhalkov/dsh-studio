/** The review text trust boundary shared by review records and conformance IDs. */
export declare const MAX_FIELD_CHARS = 2000;
/** Redact machine paths and credentials without bounding the result. */
export declare function redactReviewText(text: string): string;
/** Redact machine paths and credentials, then bound the result. */
export declare function sanitizeReviewText(text: string, maximum?: number): string;
/** Reject an over-bound field before any redaction or truncation can hide it. */
export declare function reviewTextTooLong(text: string, maximum?: number): boolean;
