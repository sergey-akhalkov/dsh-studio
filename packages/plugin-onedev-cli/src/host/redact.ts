const TOKEN_PATTERNS: readonly RegExp[] = [
  /\bgh[pousr]_[A-Za-z0-9]{20,}\b/gu,
  /\bgithub_pat_[A-Za-z0-9_]{20,}\b/gu,
  /\b(?:Bearer|token)\s+[A-Za-z0-9._~+/=-]{12,}\b/giu,
  /\b(authorization|proxy-authorization|private-token|x-access-token)\s*[:=]\s*[^\s,;]+/giu,
  /\bONEDEV_ACCESS_TOKEN\b\s*[:=]\s*[^\s,;]+/gu,
]

/** Remove known secret values and common credential shapes from diagnostic text. */
export function redactSecrets(text: string, secrets: readonly string[] = []): string {
  let result = text
  for (const secret of secrets) {
    if (secret !== '') result = result.split(secret).join('[redacted]')
  }
  for (const pattern of TOKEN_PATTERNS)
    result = result.replace(pattern, (_match, key: string | undefined) =>
      key === undefined ? '[redacted]' : `${key}: [redacted]`,
    )
  return result
}
