/**
 * Bounded, synchronous inspection of a DSH tool result. This module is pure:
 * it imports nothing, so it stays inside the host-handler import boundary.
 */
function errorMessageOf(result) {
    const message = result.error?.message;
    return typeof message === 'string' ? message : '';
}
/** The canonical result text, bounded to `limit` characters without copying the whole payload. */
export function boundedToolResultText(result, limit) {
    if (result.isError === true) {
        const message = errorMessageOf(result);
        return {
            text: message.slice(0, limit),
            totalChars: message.length,
            complete: message.length <= limit,
        };
    }
    const content = Array.isArray(result.content) ? result.content : [];
    let totalChars = 0;
    let blocks = 0;
    for (const block of content) {
        if (typeof block !== 'object' || block === null)
            continue;
        const text = block.text;
        if (block.type !== 'text' || typeof text !== 'string')
            continue;
        totalChars += (blocks === 0 ? 0 : 1) + text.length;
        blocks += 1;
    }
    let remaining = Math.max(0, limit);
    const parts = [];
    for (const block of content) {
        if (remaining <= 0)
            break;
        if (typeof block !== 'object' || block === null)
            continue;
        const text = block.text;
        if (block.type !== 'text' || typeof text !== 'string')
            continue;
        if (parts.length > 0) {
            parts.push('\n');
            remaining -= 1;
            if (remaining <= 0)
                break;
        }
        const slice = text.slice(0, remaining);
        parts.push(slice);
        remaining -= slice.length;
    }
    const text = parts.join('');
    return { text, totalChars, complete: totalChars <= limit };
}
/** Exact UTF-8 byte length of the canonical result text without joining its blocks. */
export function toolResultByteLength(result) {
    if (result.isError === true)
        return Buffer.byteLength(errorMessageOf(result), 'utf8');
    const content = Array.isArray(result.content) ? result.content : [];
    let bytes = 0;
    let blocks = 0;
    for (const block of content) {
        if (typeof block !== 'object' || block === null)
            continue;
        const text = block.text;
        if (block.type !== 'text' || typeof text !== 'string')
            continue;
        bytes += (blocks === 0 ? 0 : 1) + Buffer.byteLength(text, 'utf8');
        blocks += 1;
    }
    return bytes;
}
/**
 * Extract only bounded metadata from a tool result on the handler path. Exact
 * byte length for an oversized payload is deferred to a background task.
 */
export function boundedToolResultMetadata(result, options = {}) {
    const detailChars = options.detailChars ?? 500;
    const exactBytesLimit = options.exactBytesLimit ?? 16_384;
    const maxRecordBytes = options.maxRecordBytes ?? 4096;
    const window = boundedToolResultText(result, detailChars);
    if (window.totalChars <= exactBytesLimit) {
        const bytes = toolResultByteLength(result);
        return {
            detail: window.text,
            bytes,
            totalChars: window.totalChars,
            truncated: bytes > maxRecordBytes,
            needsExactBytes: false,
        };
    }
    return {
        detail: window.text,
        totalChars: window.totalChars,
        truncated: true,
        needsExactBytes: true,
    };
}
/** A bounded JSON rendering that never serializes more than `limit` characters. */
export function boundedJsonText(value, limit = 4096) {
    if (limit <= 0)
        return '';
    const seen = new Set();
    const out = [];
    let remaining = limit;
    const emit = (text) => {
        if (remaining <= 0)
            return false;
        const piece = text.slice(0, Math.max(0, remaining));
        if (piece.length === 0)
            return false;
        out.push(piece);
        remaining -= piece.length;
        return remaining > 0;
    };
    const render = (entry, depth) => {
        if (remaining <= 0)
            return;
        if (entry === null) {
            emit('null');
            return;
        }
        if (typeof entry === 'string') {
            emit(JSON.stringify(entry.slice(0, remaining)));
            return;
        }
        if (typeof entry === 'number' || typeof entry === 'boolean') {
            emit(String(entry));
            return;
        }
        if (typeof entry !== 'object') {
            emit('""');
            return;
        }
        if (depth > 6 || seen.has(entry)) {
            emit('"…"');
            return;
        }
        seen.add(entry);
        if (Array.isArray(entry)) {
            emit('[');
            let first = true;
            for (const item of entry) {
                if (remaining <= 0)
                    break;
                if (!first)
                    emit(',');
                first = false;
                render(item, depth + 1);
            }
            emit(']');
            seen.delete(entry);
            return;
        }
        emit('{');
        let first = true;
        for (const key in entry) {
            if (remaining <= 0)
                break;
            if (!Object.hasOwn(entry, key))
                continue;
            if (!first)
                emit(',');
            first = false;
            if (!emit(`${JSON.stringify(key)}:`))
                break;
            render(entry[key], depth + 1);
        }
        emit('}');
        seen.delete(entry);
    };
    render(value, 0);
    return out.join('');
}
/** Bounded worker-receipt text: content text plus a bounded rendering of the value. */
export function boundedWorkerReceiptText(result, limit = 20_000) {
    const window = boundedToolResultText(result, limit);
    const remaining = limit - window.text.length - 1;
    if (remaining <= 0)
        return window.text.slice(0, limit);
    const suffix = boundedJsonText(result.value ?? '', remaining);
    return `${window.text}\n${suffix}`.slice(0, limit);
}
