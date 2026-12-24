/** The review text trust boundary shared by review records and conformance IDs. */

import { redactText } from './redact.js'

export const MAX_FIELD_CHARS = 2_000

// `::` is a structural ID/scope separator, not a `key: value` boundary.
const SENTINEL = '\uE000'
const DOUBLE_COLON = `${SENTINEL}S`
const RESTORE_COLONS = /\uE000(\uE000|S)/gu

/** Redact machine paths and credentials without bounding the result. */
export function redactReviewText(text: string): string {
  const protectedText = text
    .replaceAll(SENTINEL, SENTINEL + SENTINEL)
    .replaceAll('::', DOUBLE_COLON)
  const redacted = protectedText
    .replace(/\bauthorization(?:\\?["'])?\s*(?:=|:(?!:))[\s\S]*?(?=\r?\n|$)/gi, '[secret]')
    .replace(/\b(?:cookie|set-cookie)(?:\\?["'])?\s*(?:=|:(?!:))[\s\S]*?(?=\r?\n|$)/gi, '[secret]')
    .replace(/(\b[a-z][a-z0-9+.-]*:\/\/)[^/\s:@]+:[^/\s@]+@/gi, '$1[secret]@')
    .replace(/\bfile:\/\/[^\s"'`)]*/gi, '[path]')
    .replace(/\b[A-Za-z]:[\\/][^\s"'`)]*/g, '[path]')
    .replace(/\\\\[^\s"'`)]+/g, '[path]')
    .replace(/~[/\\][^\s"'`)]*/g, '[path]')
    .replace(/(^|[\s"'=([{<`])\/[^\s"'`)\]}<>]+/g, '$1[path]')
    .replace(
      /\b[A-Za-z0-9_.-]*(?:token|password|passwd|secret|passphrase|api[_-]?key|apikey|private[_-]?key|cookie|session)[A-Za-z0-9_.-]*(?:\\?["'])?\s*(?:=|:(?!:))\s*(?:"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|\\"(?:[^"\\]|\\.)*?\\"|\\'(?:[^'\\]|\\.)*?\\'|[^\s"',;}]+)/gi,
      '[secret]',
    )
    .replace(/\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g, '[secret]')
    .replace(
      /\b(?:sk-[A-Za-z0-9_-]{8,}|AKIA[0-9A-Z]{12,}|ghp_[A-Za-z0-9]{20,}|xox[bap]-[A-Za-z0-9-]{10,})\b/g,
      '[secret]',
    )
    .replace(
      /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g,
      '[secret]',
    )
  return redactText(redacted).replace(RESTORE_COLONS, (_match, token: string) =>
    token === 'S' ? '::' : SENTINEL,
  )
}

/** Redact machine paths and credentials, then bound the result. */
export function sanitizeReviewText(text: string, maximum = MAX_FIELD_CHARS): string {
  const redacted = redactReviewText(text)
  return redacted.length <= maximum ? redacted : `${redacted.slice(0, maximum - 1)}…`
}

/** Reject an over-bound field before any redaction or truncation can hide it. */
export function reviewTextTooLong(text: string, maximum = MAX_FIELD_CHARS): boolean {
  return text.length > maximum
}
