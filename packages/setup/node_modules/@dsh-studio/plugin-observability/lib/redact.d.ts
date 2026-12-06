/**
 * Failure text redaction. Session logs carry user-facing error text and raw tool
 * arguments, so the Host masks the values that look like credentials before a
 * record, the report payload, or the clipboard ever holds them. The mask is
 * heuristic: it hides the shapes below, it does not prove the rest is safe.
 */
/** The marker that replaces a masked value. */
export declare const REDACTED = "[redacted]";
/**
 * Mask the values the shapes above mark as credentials; leave the rest readable.
 * JSON keys are masked first: a header-shaped value inside a secret object must
 * not let a line-based header rule cut the object into an unmaskable fragment.
 */
export declare function redact(value: string): string;
/** Bound a string to `max` characters; a truncated value ends with an ellipsis. */
export declare function boundText(value: string, max: number): string;
/** Redact, then bound: a truncation never exposes the tail of a value. */
export declare function redactText(value: string, max: number): string;
