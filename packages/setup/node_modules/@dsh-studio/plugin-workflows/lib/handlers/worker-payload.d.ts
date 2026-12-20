/**
 * Pure payload shaping for handler-dispatched heavy work. No filesystem, Git,
 * admission, storage, verification or review modules: only serializable values.
 */
/** Structured-clone-safe values (functions, symbols and class instances are not). */
export declare function isCloneableWorkerValue(value: unknown, seen?: WeakSet<object>): boolean;
/**
 * Turn an evidence verification context into a worker payload: a `Map` of
 * pre-read records becomes `[path, record]` entries and the default Git runner
 * becomes the serializable `'default'` marker. Returns undefined when a value
 * cannot cross the thread boundary and the caller must stay in-process.
 */
export declare function evidenceContextPayload(context: unknown): Record<string, unknown> | undefined;
