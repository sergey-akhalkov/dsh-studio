/** Guards for complete reducer snapshots written by the mesh core. */

export class SnapshotError extends Error {
  override readonly name = 'SnapshotError'

  constructor(
    readonly code: 'unsafe-snapshot',
    message: string,
  ) {
    super(message)
  }
}

const FORBIDDEN_KEY =
  /^(?:transcript|transcripts|sessionTranscript|helperTranscripts?|sessionMessages|sessionLog|conversationHistory|chatHistory|messages|attachments?|privateKey|privateKeys|signingKey|signingKeys|credentials?|apiKey|apiKeys|accessToken|refreshToken|idToken|authToken|bearerToken|sessionToken|ownerToken|token|tokens|clientSecret|secret|secrets|password|passwords|passphrase|passphrases|authorization|cookie|cookies)$/i
const PRIVATE_KEY_PATTERN = /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/
const BEARER_PATTERN = /\bBearer\s+[A-Za-z0-9._~+/=-]{12,}/i

function scan(value: unknown, path: string, seen: WeakSet<object>): void {
  if (typeof value === 'string') {
    if (PRIVATE_KEY_PATTERN.test(value) || BEARER_PATTERN.test(value)) {
      throw new SnapshotError('unsafe-snapshot', `snapshot contains credential material at ${path}`)
    }
    return
  }
  if (value === null || typeof value !== 'object') return
  if (seen.has(value)) {
    throw new SnapshotError('unsafe-snapshot', `snapshot state is cyclic at ${path}`)
  }
  seen.add(value)
  if (Array.isArray(value)) {
    for (const [index, item] of value.entries()) scan(item, `${path}[${index}]`, seen)
    seen.delete(value)
    return
  }
  for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
    if (FORBIDDEN_KEY.test(key)) {
      throw new SnapshotError('unsafe-snapshot', `snapshot contains forbidden field ${key}`)
    }
    scan(item, `${path}.${key}`, seen)
  }
  seen.delete(value)
}

/** Snapshots preserve complete reducer state but never full transcripts, attachments or secrets. */
export function assertSnapshotSafe(state: unknown): void {
  scan(state, 'state', new WeakSet<object>())
}
