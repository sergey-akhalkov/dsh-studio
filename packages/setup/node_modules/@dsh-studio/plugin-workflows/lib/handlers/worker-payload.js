/**
 * Pure payload shaping for handler-dispatched heavy work. No filesystem, Git,
 * admission, storage, verification or review modules: only serializable values.
 */
function isPlainRecord(value) {
    if (typeof value !== 'object' || value === null || Array.isArray(value))
        return false;
    const prototype = Object.getPrototypeOf(value);
    return prototype === Object.prototype || prototype === null;
}
/** Structured-clone-safe values (functions, symbols and class instances are not). */
export function isCloneableWorkerValue(value, seen = new WeakSet()) {
    if (value === null)
        return true;
    const type = typeof value;
    if (type === 'string' || type === 'number' || type === 'boolean' || type === 'undefined') {
        return true;
    }
    if (type === 'bigint')
        return true;
    if (type !== 'object')
        return false;
    const object = value;
    if (seen.has(object))
        return true;
    seen.add(object);
    if (Array.isArray(value)) {
        return value.every((entry) => isCloneableWorkerValue(entry, seen));
    }
    if (value instanceof Date || value instanceof RegExp)
        return true;
    if (value instanceof ArrayBuffer ||
        (typeof SharedArrayBuffer !== 'undefined' && value instanceof SharedArrayBuffer) ||
        ArrayBuffer.isView(value)) {
        return true;
    }
    if (value instanceof Map) {
        for (const [key, entry] of value) {
            if (!isCloneableWorkerValue(key, seen) || !isCloneableWorkerValue(entry, seen))
                return false;
        }
        return true;
    }
    if (value instanceof Set) {
        for (const entry of value) {
            if (!isCloneableWorkerValue(entry, seen))
                return false;
        }
        return true;
    }
    if (!isPlainRecord(value))
        return false;
    return Object.values(value).every((entry) => isCloneableWorkerValue(entry, seen));
}
/**
 * Turn an evidence verification context into a worker payload: a `Map` of
 * pre-read records becomes `[path, record]` entries and the default Git runner
 * becomes the serializable `'default'` marker. Returns undefined when a value
 * cannot cross the thread boundary and the caller must stay in-process.
 */
export function evidenceContextPayload(context) {
    if (!isPlainRecord(context))
        return undefined;
    const { runGit, records, ...rest } = context;
    if (runGit !== undefined && typeof runGit !== 'function')
        return undefined;
    const payload = { ...rest };
    if (!isCloneableWorkerValue(payload))
        return undefined;
    if (records !== undefined) {
        if (!(records instanceof Map))
            return undefined;
        const entries = [];
        for (const [key, value] of records) {
            if (typeof key !== 'string' || !isCloneableWorkerValue(value))
                return undefined;
            entries.push([key, value]);
        }
        payload.records = entries;
    }
    if (runGit !== undefined)
        payload.runGit = 'default';
    return payload;
}
