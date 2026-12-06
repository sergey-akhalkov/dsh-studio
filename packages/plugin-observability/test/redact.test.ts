import { describe, expect, it } from 'vitest'
import { boundText, REDACTED, redact, redactText } from '../src/host/redact.ts'

describe('redaction', () => {
  it('masks the value of every secret-named key', () => {
    const text = redact(
      JSON.stringify({
        token: 'token-value-123',
        api_key: 'key-value-456',
        password: 'password-value-789',
        Authorization: 'Custom auth-value',
        nested: { credentials: { secret: 'nested-secret' } },
      }),
    )
    expect(text).not.toContain('token-value-123')
    expect(text).not.toContain('key-value-456')
    expect(text).not.toContain('password-value-789')
    expect(text).not.toContain('auth-value')
    expect(text).not.toContain('nested-secret')
    expect(text.match(/\[redacted\]/gu)?.length).toBe(5)
  })

  it('masks bearer values, key-prefix tokens, cookies, and assignments', () => {
    const bearer = redact('authorization: Bearer eyJhbGciOiJIUzI1NiJ9.payload.sig')
    expect(bearer).not.toContain('eyJhbGciOiJIUzI1NiJ9')
    const plain = redact('the header carried Bearer abcdef123456 and the call failed')
    expect(plain).not.toContain('abcdef123456')
    for (const token of [
      'sk-proj-abcdefgh12345678',
      'ghp_abcdefgh12345678',
      'github_pat_ABCDEFGH12345678',
      'glpat-abcdefgh12345678',
      'xoxb-123456789012-abcdefghijkl',
      'AKIAABCDEFGHIJKLMNOP',
    ]) {
      const masked = redact(`failed with ${token} here`)
      expect(masked).not.toContain(token)
      expect(masked).toContain(REDACTED)
    }
    expect(redact('Cookie: sid=abc; theme=dark')).not.toContain('sid=abc')
    expect(redact('TOKEN=abc123; retry')).not.toContain('abc123')
  })

  it('masks a whole object or array value under a secret key', () => {
    const text = redact(
      JSON.stringify({
        credentials: { value: 'deep-secret', nested: { more: 'deeper-secret' } },
        tokens: [{ value: 'array-secret' }, { value: 'array-secret-2' }],
        clientAccessToken: 'camel-secret',
        data: { note: 'keep me' },
      }),
    )
    expect(text).not.toContain('deep-secret')
    expect(text).not.toContain('deeper-secret')
    expect(text).not.toContain('array-secret')
    expect(text).not.toContain('camel-secret')
    expect(text).toContain('keep me')
    expect(text).toContain(`"credentials":"${REDACTED}"`)
    expect(text).toContain(`"tokens":"${REDACTED}"`)
    expect(text).toContain(`"clientAccessToken":"${REDACTED}"`)
  })

  it('masks a secret JSON field before a header-shaped value can fragment it', () => {
    const text = redact(
      JSON.stringify({
        credentials: {
          value: 'DEMO_CREDENTIAL',
          headers: ['Authorization: Bearer DEMO_TOKEN'],
        },
        path: 'notes.md',
      }),
    )
    expect(text).not.toContain('DEMO_CREDENTIAL')
    expect(text).not.toContain('DEMO_TOKEN')
    // The object is replaced whole, so the normal field after it survives.
    expect(text).toContain('notes.md')
  })

  it('masks a secret assignment after any label, whatever its case', () => {
    expect(redact('Error: password=hunter2')).not.toContain('hunter2')
    expect(redact('failure: token=abc123')).not.toContain('abc123')
    expect(redact('clientAccessToken=abcdef123456')).not.toContain('abcdef123456')
    // A prefixed `_key` name is a credential in text exactly as in JSON.
    expect(redact('ssh_key=DEMO_KEY')).not.toContain('DEMO_KEY')
    expect(redact('SSH_KEY=DEMO_KEY')).not.toContain('DEMO_KEY')
    expect(redact('encryption_key=SYNTHETIC_KEY_MARKER')).not.toContain('SYNTHETIC_KEY_MARKER')
    expect(redact('encryption-key=SYNTHETIC_KEY_MARKER')).not.toContain('SYNTHETIC_KEY_MARKER')
    expect(redact('BEARER abcdef123456')).not.toContain('abcdef123456')
    expect(redact('Authorization: Bearer XYZ987')).not.toContain('XYZ987')
    // A non-secret label keeps its ordinary value readable.
    expect(redact('note: keep this')).toBe('note: keep this')
    // A word that merely ends in `key` stays readable.
    expect(redact('monkey=banana')).toBe('monkey=banana')
  })

  it('leaves an ordinary path, message, and non-secret key readable', () => {
    const path = 'packages/plugin-observability/src/host/records.ts'
    const message = 'old_string was not found in the file'
    expect(redact(path)).toBe(path)
    expect(redact(message)).toBe(message)
    expect(redact(JSON.stringify({ file_path: path, count: 3 }))).toBe(
      JSON.stringify({ file_path: path, count: 3 }),
    )
    // A name that merely ends in `key` is not a credential name.
    expect(redact('monkey=banana')).toBe('monkey=banana')
  })

  it('bounds a string with an ellipsis and never truncates before masking', () => {
    expect(boundText('abcdefghij', 5)).toBe('abcd…')
    expect(boundText('abc', 5)).toBe('abc')
    expect(boundText('abc', 3)).toBe('abc')
    const masked = redactText(`${'x'.repeat(40)} token=abcdef123456`, 20)
    expect(masked.length).toBe(20)
    expect(masked.endsWith('…')).toBe(true)
    expect(masked).not.toContain('abcdef123456')
  })
})
