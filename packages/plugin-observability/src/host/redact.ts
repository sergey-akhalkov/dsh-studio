/**
 * Failure text redaction. Session logs carry user-facing error text and raw tool
 * arguments, so the Host masks the values that look like credentials before a
 * record, the report payload, or the clipboard ever holds them. The mask is
 * heuristic: it hides the shapes below, it does not prove the rest is safe.
 */

/** The marker that replaces a masked value. */
export const REDACTED = '[redacted]'

/** A name whose value is a credential: token, secret, password, key, and friends. */
const SECRET_WORD =
  /^(?:(?:[a-z0-9]+[_-])*(?:tokens?|secrets?|passwords?|passwd|credentials?|authorization|cookies?)|(?:api|access|private|secret|signing)[_-]?key|key|[a-z0-9]+[_-]key)$/i

/** camelCase credential names (`apiKey`, `accessToken`); case-sensitive on purpose. */
const SECRET_CAMEL =
  /^[a-z0-9]+(?:Token|Secret|Password|Passwd|Credential|Authorization|Cookie|Key)$/

function isSecretName(name: string): boolean {
  return SECRET_WORD.test(name) || SECRET_CAMEL.test(name)
}

/** `Authorization: Bearer <value>` and a bare bearer token. */
function maskBearer(text: string): string {
  return text.replace(/\bBearer\s+[A-Za-z0-9._~+/=-]+/gu, `Bearer ${REDACTED}`)
}

/** Well-known credential prefixes that need no key name beside them. */
function maskPrefixedTokens(text: string): string {
  return text
    .replace(/\b(?:sk|rk)-[A-Za-z0-9_-]{8,}/gu, REDACTED)
    .replace(/\bgithub_pat_[A-Za-z0-9_]{8,}/gu, REDACTED)
    .replace(/\bgh[pousr]_[A-Za-z0-9]{8,}/gu, REDACTED)
    .replace(/\bglpat-[A-Za-z0-9_-]{8,}/gu, REDACTED)
    .replace(/\bxox[abposr]-[A-Za-z0-9-]{8,}/gu, REDACTED)
    .replace(/\bAKIA[0-9A-Z]{16}\b/gu, REDACTED)
}

/** Every value of a secret-named key in JSON-like text, nested objects included. */
function maskJsonValues(text: string): string {
  return text.replace(
    /("(?:[^"\\]|\\.)*")(\s*:\s*)("[^"\\]*(?:\\.[^"\\]*)*"|-?\d+(?:\.\d+)?|true|false|null)/gu,
    (match, keyText: string, separator: string) => {
      let name: unknown
      try {
        name = JSON.parse(keyText) as unknown
      } catch {
        return match
      }
      if (typeof name !== 'string' || !isSecretName(name)) return match
      return `${keyText}${separator}"${REDACTED}"`
    },
  )
}

/** `Authorization` and cookie headers, which a key/value rule would only partly mask. */
function maskHeaders(text: string): string {
  return text.replace(
    /\b(set-cookie|cookie|proxy-authorization|authorization)\s*:\s*[^\n]+/giu,
    (_match, name: string) => `${name}: ${REDACTED}`,
  )
}

/** `name=value`, `name: value`, and quoted variants for a secret-named key. */
function maskAssignments(text: string): string {
  return text.replace(
    /(^|[^A-Za-z0-9_.-])([A-Za-z0-9_.-]+)(\s*[:=]\s*)("[^"]*"|'[^']*'|[^\s,;"'}]+)/gu,
    (match, lead: string, name: string, separator: string, value: string) => {
      if (!isSecretName(name)) return match
      const quote = value.startsWith('"') || value.startsWith("'") ? value.slice(0, 1) : ''
      return `${lead}${name}${separator}${quote}${REDACTED}${quote}`
    },
  )
}

/** Mask the values the shapes above mark as credentials; leave the rest readable. */
export function redact(value: string): string {
  let text = maskHeaders(value)
  text = maskBearer(text)
  text = maskPrefixedTokens(text)
  text = maskJsonValues(text)
  return maskAssignments(text)
}

/** Bound a string to `max` characters; a truncated value ends with an ellipsis. */
export function boundText(value: string, max: number): string {
  if (!Number.isSafeInteger(max) || max < 1)
    throw new Error('observability: bound must be positive')
  if (value.length <= max) return value
  return `${value.slice(0, max - 1)}…`
}

/** Redact, then bound: a truncation never exposes the tail of a value. */
export function redactText(value: string, max: number): string {
  return boundText(redact(value), max)
}
