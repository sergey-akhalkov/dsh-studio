/**
 * Failure text redaction. Session logs carry user-facing error text and raw tool
 * arguments, so the Host masks the values that look like credentials before a
 * record, the report payload, or the clipboard ever holds them. The mask is
 * heuristic: it hides the shapes below, it does not prove the rest is safe.
 */
/** The marker that replaces a masked value. */
export const REDACTED = '[redacted]';
/**
 * The snake-form secret names. This one source feeds both the whole-name test
 * and the assignment scan, so a name such as `ssh_key` is a credential in JSON
 * keys and in free text alike. `(?:[a-z0-9]+[_-])+key` keeps `monkey` out.
 */
const WORD_NAME_SOURCE = '(?:(?:[a-z0-9]+[_-])*(?:tokens?|secrets?|passwords?|passwd|credentials?|authorization|cookies?)|(?:[a-z0-9]+[_-])+key|(?:api|access|private|secret|signing)[_-]?key|key)';
/** camelCase credential names (`apiKey`, `clientAccessToken`); case-sensitive on purpose. */
const CAMEL_NAME_SOURCE = '[A-Za-z0-9]+(?:Token|Secret|Password|Passwd|Credential|Authorization|Cookie|Key)s?';
const SECRET_WORD = new RegExp(`^${WORD_NAME_SOURCE}$`, 'i');
const SECRET_CAMEL = new RegExp(`^${CAMEL_NAME_SOURCE}$`);
/** One unquoted value: stops at whitespace, a separator, or a closing bracket. */
const ASSIGNED_VALUE = '("[^"]*"|\'[^\']*\'|[^\\s,;"\'}]+)';
function isSecretName(name) {
    return SECRET_WORD.test(name) || SECRET_CAMEL.test(name);
}
/** `Authorization: Bearer <value>` and a bare bearer token, whatever its case. */
function maskBearer(text) {
    return text.replace(/\bBearer\s+[A-Za-z0-9._~+/=-]+/giu, `Bearer ${REDACTED}`);
}
/** Well-known credential prefixes that need no key name beside them. */
function maskPrefixedTokens(text) {
    return text
        .replace(/\b(?:sk|rk)-[A-Za-z0-9_-]{8,}/gu, REDACTED)
        .replace(/\bgithub_pat_[A-Za-z0-9_]{8,}/gu, REDACTED)
        .replace(/\bgh[pousr]_[A-Za-z0-9]{8,}/gu, REDACTED)
        .replace(/\bglpat-[A-Za-z0-9_-]{8,}/gu, REDACTED)
        .replace(/\bxox[abposr]-[A-Za-z0-9-]{8,}/gu, REDACTED)
        .replace(/\bAKIA[0-9A-Z]{16}\b/gu, REDACTED);
}
/** The end of one JSON value starting at `start`, or -1 when it is malformed. */
function scanJsonValue(text, start) {
    let index = start;
    while (index < text.length && /\s/u.test(text[index] ?? ''))
        index += 1;
    const first = text[index];
    if (first === '"')
        return scanJsonString(text, index);
    if (first === '{' || first === '[')
        return scanJsonContainer(text, index, first);
    let end = index;
    while (end < text.length && !/[,}\]\s]/u.test(text[end] ?? ''))
        end += 1;
    return end === index ? -1 : end;
}
/** The end of one JSON string starting at its opening quote, escapes included. */
function scanJsonString(text, start) {
    let index = start + 1;
    while (index < text.length) {
        const char = text[index];
        if (char === '\\') {
            index += 2;
            continue;
        }
        if (char === '"')
            return index + 1;
        index += 1;
    }
    return -1;
}
/** The end of one JSON object or array, strings and nesting included. */
function scanJsonContainer(text, start, open) {
    const close = open === '{' ? '}' : ']';
    let depth = 0;
    let index = start;
    while (index < text.length) {
        const char = text[index];
        if (char === '"') {
            const end = scanJsonString(text, index);
            if (end === -1)
                return -1;
            index = end;
            continue;
        }
        if (char === open)
            depth += 1;
        else if (char === close) {
            depth -= 1;
            if (depth === 0)
                return index + 1;
        }
        index += 1;
    }
    return -1;
}
/**
 * Mask the whole value of every secret-named JSON key, whatever its type: a
 * nested object or array is replaced as one unit, so no leaf survives.
 */
function maskJsonValues(text) {
    const key = /("(?:[^"\\]|\\.)*")\s*:\s*/gu;
    let result = '';
    let cursor = 0;
    for (let match = key.exec(text); match !== null; match = key.exec(text)) {
        let name;
        try {
            name = JSON.parse(match[1] ?? '');
        }
        catch {
            continue;
        }
        if (typeof name !== 'string' || !isSecretName(name))
            continue;
        const valueStart = key.lastIndex;
        const valueEnd = scanJsonValue(text, valueStart);
        if (valueEnd === -1)
            continue;
        result += `${text.slice(cursor, valueStart)}"${REDACTED}"`;
        cursor = valueEnd;
        key.lastIndex = valueEnd;
    }
    return cursor === 0 ? text : result + text.slice(cursor);
}
/** `Authorization` and cookie headers, which a key/value rule would only partly mask. */
function maskHeaders(text) {
    return text.replace(/\b(set-cookie|cookie|proxy-authorization|authorization)\s*:\s*[^\n]+/giu, (_match, name) => `${name}: ${REDACTED}`);
}
/** One assignment scan: the secret name itself, never a preceding label. */
function maskAssignmentsWith(text, nameSource, flags) {
    const pattern = new RegExp(`(?<![A-Za-z0-9_.-])(${nameSource})(\\s*[:=]\\s*)${ASSIGNED_VALUE}`, flags);
    return text.replace(pattern, (_match, name, separator, value) => {
        const quote = value.startsWith('"') || value.startsWith("'") ? value.slice(0, 1) : '';
        return `${name}${separator}${quote}${REDACTED}${quote}`;
    });
}
/** `name=value`, `name: value`, and quoted variants, anywhere in the text. */
function maskAssignments(text) {
    const words = maskAssignmentsWith(text, WORD_NAME_SOURCE, 'giu');
    return maskAssignmentsWith(words, CAMEL_NAME_SOURCE, 'gu');
}
/**
 * Mask the values the shapes above mark as credentials; leave the rest readable.
 * JSON keys are masked first: a header-shaped value inside a secret object must
 * not let a line-based header rule cut the object into an unmaskable fragment.
 */
export function redact(value) {
    let text = maskJsonValues(value);
    text = maskHeaders(text);
    text = maskBearer(text);
    text = maskPrefixedTokens(text);
    return maskAssignments(text);
}
/** Bound a string to `max` characters; a truncated value ends with an ellipsis. */
export function boundText(value, max) {
    if (!Number.isSafeInteger(max) || max < 1)
        throw new Error('observability: bound must be positive');
    if (value.length <= max)
        return value;
    return `${value.slice(0, max - 1)}…`;
}
/** Redact, then bound: a truncation never exposes the tail of a value. */
export function redactText(value, max) {
    return boundText(redact(value), max);
}
