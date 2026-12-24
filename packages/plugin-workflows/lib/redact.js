/**
 * Redaction for the journal. Key-based redaction removes a secret-named object
 * field; a payload whose free text carries a secret key, an auth credential, or
 * a private-key block is untrusted as a whole and is replaced by one marker.
 * Replacing the whole summary is deliberate: a parser miss can lose text, never
 * leak a credential.
 */
/** Secret-named object fields and standard composite environment names. */
function isSecretKeyName(key) {
    if (/^(?:authorization|proxy-authorization|token|api[_-]?key|apikey|password|passwd|secret|cookie)$/iu.test(key)) {
        return true;
    }
    const words = key
        .replace(/([a-z0-9])([A-Z])/gu, '$1_$2')
        .toLowerCase()
        .split(/[^a-z0-9]+/u)
        .filter((word) => word !== '');
    if (words.length < 2)
        return false;
    if (words.some((word) => [
        'token',
        'secret',
        'password',
        'passwd',
        'cookie',
        'authorization',
        'credential',
        'credentials',
    ].includes(word))) {
        return true;
    }
    if (words.includes('apikey'))
        return true;
    return (words.includes('key') &&
        words.some((word) => ['api', 'access', 'private', 'auth', 'signing'].includes(word)));
}
/** A secret key followed by a value, quoted or bare, anywhere in free text. */
const SECRET_KEY_VALUE_CANDIDATE = /(?<![A-Za-z0-9_-])([A-Za-z][A-Za-z0-9_-]*)(["']?)(\s*\\?["']?\s*)[:=]/gu;
function hasSecretKeyValue(text) {
    for (const match of text.matchAll(SECRET_KEY_VALUE_CANDIDATE)) {
        const key = match[1];
        if (key !== undefined && isSecretKeyName(key))
            return true;
    }
    return false;
}
const PRIVATE_PATH_UNQUOTED = /(?<![\w.~-])(?:[A-Za-z]:[\\/][^\s"'`<>|,;]*|\\\\[^\s"'`<>|,;]*|\/(?:(?:[^\s"'`<>|,;]*[\\/])+[^\s"'`<>|,;]*|(?:Users|home|root|tmp|var|opt|etc|private|workspace|workspaces)\b[^\s"'`<>|,;]*))/gu;
const PRIVATE_PATH_QUOTED = /(["'`])((?:[A-Za-z]:[\\/]|\\\\|\/)[^"'`\r\n<>|,;]*?)\1/gu;
/**
 * Replace absolute private paths with a marker or their bounded basename.
 * Quoted paths may contain spaces; unquoted paths end at the first delimiter.
 */
export function redactPrivatePaths(text, replacement = 'basename') {
    const replace = (raw) => {
        const trimmed = raw.replace(/[).:]+$/u, '');
        const trailing = raw.slice(trimmed.length);
        if (replacement === 'marker')
            return `[private-path]${trailing}`;
        const normalized = trimmed.replaceAll('\\', '/').replace(/\/+$/u, '');
        const base = normalized
            .split('/')
            .filter((part) => part !== '')
            .at(-1) ?? '';
        return `${base === '' ? '[REDACTED PATH]' : base}${trailing}`;
    };
    return text
        .replace(PRIVATE_PATH_QUOTED, (_match, quote, path) => {
        return `${quote}${replace(path)}${quote}`;
    })
        .replace(PRIVATE_PATH_UNQUOTED, (match) => replace(match));
}
/** An auth scheme followed by a credential, outside a key-value pair. */
const AUTH_CREDENTIAL = /\b(?:Bearer|Basic|Digest|Negotiate|Token)\s+[A-Za-z0-9._~+/=-]+/iu;
/** A PEM private-key block, complete or truncated. */
const PRIVATE_KEY = /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/iu;
/** A JSON unicode escape can hide any key or value; treat it as untrusted. */
const UNICODE_ESCAPE = /\\u[0-9a-f]{4}/iu;
/** An escaped JSON document after prose still carries `\"` or `\x` escapes. */
const ESCAPED_STRUCTURE = /\\(?:["/]|u[0-9a-f]{4}|x[0-9a-f]{2})/iu;
/** Percent or HTML entity encoding can hide a key after a prose prefix. */
const WEB_ENCODING = /%[0-9a-f]{2}|&#(?:x[0-9a-f]+|\d+);|&[a-z][a-z0-9]+;/iu;
/** The marker a key-based field or a whole untrusted payload becomes. */
export const REDACTED = '[REDACTED]';
/** The marker a summary carrying any credential shape becomes. */
export const REDACTED_PAYLOAD = '[REDACTED PAYLOAD]';
/** The raw, undecoded credential shapes. */
function hasRawSecretShape(text) {
    return hasSecretKeyValue(text) || AUTH_CREDENTIAL.test(text) || PRIVATE_KEY.test(text);
}
/** Whether one decoded JSON value contains a secret key or nested JSON text. */
function scanDecoded(value, depth) {
    if (typeof value === 'string') {
        if (hasRawSecretShape(value) || UNICODE_ESCAPE.test(value))
            return true;
        const trimmed = value.trim();
        if (trimmed.startsWith('{') || trimmed.startsWith('[') || trimmed.startsWith('"')) {
            // Nested JSON text: decode it, or refuse it once the bound is reached.
            if (depth >= 8)
                return true;
            try {
                return scanDecoded(JSON.parse(trimmed), depth + 1);
            }
            catch {
                return true;
            }
        }
        return false;
    }
    if (Array.isArray(value)) {
        return value.some((entry) => scanDecoded(entry, depth + 1));
    }
    if (value !== null && typeof value === 'object') {
        for (const [key, entry] of Object.entries(value)) {
            if (isSecretKeyName(key) || scanDecoded(entry, depth + 1))
                return true;
        }
    }
    return false;
}
/**
 * Whether free text carries any credential shape at all. Raw key/value pairs,
 * auth credentials, and PEM blocks are checked directly; a line that looks like
 * JSON is decoded so an escaped key or multiply serialized document is
 * inspected, and an unparseable structured line is untrusted.
 */
export function containsSecretShape(text) {
    if (hasRawSecretShape(text) ||
        UNICODE_ESCAPE.test(text) ||
        ESCAPED_STRUCTURE.test(text) ||
        WEB_ENCODING.test(text)) {
        return true;
    }
    for (const line of text.split('\n')) {
        const trimmed = line.trim();
        if (trimmed === '')
            continue;
        if (!trimmed.startsWith('{') && !trimmed.startsWith('[') && !trimmed.startsWith('"'))
            continue;
        try {
            if (scanDecoded(JSON.parse(trimmed), 0))
                return true;
        }
        catch {
            return true;
        }
    }
    return false;
}
/**
 * Replace credential-shaped spans in free text with a readable marker. Exported
 * for direct text callers and tests; journal payloads use the whole-payload
 * marker instead.
 */
export function redactText(text) {
    return text
        .replace(/-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z0-9 ]*PRIVATE KEY-----|$)/gu, '[REDACTED PRIVATE KEY]')
        .replace(/\b(authorization|proxy-authorization|cookie)\b(\s*[:=]\s*)[^\n]*/giu, `$1$2${REDACTED}`)
        .replace(/(?<![A-Za-z0-9_-])([A-Za-z][A-Za-z0-9_-]*)(["']?)(\s*[:=]\s*)("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|(?:Basic|Bearer|Digest|Negotiate|Token)\s+[A-Za-z0-9._~+/=-]+|[^\s,;{}]+)/giu, (match, key, quote, separator) => {
        if (!isSecretKeyName(key))
            return match;
        const value = quote === '' ? REDACTED : `${quote}${REDACTED}${quote}`;
        return `${key}${quote}${separator}${value}`;
    })
        .replace(/\bBearer\s+[A-Za-z0-9._~+/=-]+/giu, `Bearer ${REDACTED}`)
        .replace(/\b(Basic|Digest|Negotiate|Token)\s+[A-Za-z0-9._~+/=-]+/giu, `$1 ${REDACTED}`);
}
/** Redact one journal payload string. */
export function redactPayload(text) {
    return containsSecretShape(text) ? REDACTED_PAYLOAD : text;
}
/**
 * Recursively redact an object or array: a secret-named key keeps its name and
 * hides its value, and a string carrying a credential shape becomes the payload
 * marker. Nesting and cycles are bounded.
 */
export function redactValue(value, depth = 0, seen = new WeakSet()) {
    if (typeof value === 'string')
        return redactPayload(value);
    if (value === null || typeof value !== 'object')
        return value;
    if (depth >= 8 || seen.has(value))
        return REDACTED;
    // Only the active ancestry is cyclic; a shared object in a sibling branch is redacted per occurrence.
    seen.add(value);
    try {
        if (Array.isArray(value)) {
            return value.map((entry) => redactValue(entry, depth + 1, seen));
        }
        const output = {};
        for (const [key, entry] of Object.entries(value)) {
            output[key] = isSecretKeyName(key) ? REDACTED : redactValue(entry, depth + 1, seen);
        }
        return output;
    }
    finally {
        seen.delete(value);
    }
}
