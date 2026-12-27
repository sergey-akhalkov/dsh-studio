import { describe, expect, it } from 'vitest'
import {
  Config,
  credentialSettingsOf,
  DEFAULT_MAX_OUTPUT_BYTES,
  DEFAULT_REFRESH_HOURS,
  DEFAULT_TIMEOUT_MS,
  HARD_CAPTURE_BYTES,
  MAX_TIMEOUT_MS,
  resolveTodConfig,
  sameCredentialSettings,
  unwrapTodConfig,
} from '../src/host/config.js'

describe('onedev-cli configuration', () => {
  it('fills the documented defaults and setup write policy', () => {
    const config = resolveTodConfig()
    expect(config).toEqual({
      autoInstall: true,
      autoUpdate: true,
      refreshHours: DEFAULT_REFRESH_HOURS,
      pathMode: 'process',
      writePolicy: 'allow',
      timeoutMs: DEFAULT_TIMEOUT_MS,
      maxOutputBytes: DEFAULT_MAX_OUTPUT_BYTES,
    })
  })

  it('accepts explicit overrides within the hard limits', () => {
    const config = resolveTodConfig({
      autoInstall: false,
      autoUpdate: false,
      refreshHours: 0.5,
      executable: '/opt/tod',
      cacheDir: '/tmp/tod-cache',
      pathMode: 'none',
      writePolicy: 'ask',
      timeoutMs: MAX_TIMEOUT_MS,
      maxOutputBytes: HARD_CAPTURE_BYTES,
    })
    expect(config.writePolicy).toBe('ask')
    expect(config.pathMode).toBe('none')
    expect(config.timeoutMs).toBe(MAX_TIMEOUT_MS)
    expect(config.maxOutputBytes).toBe(HARD_CAPTURE_BYTES)
  })

  it.each([
    [{ refreshHours: 0 }, 'refreshHours'],
    [{ refreshHours: Number.POSITIVE_INFINITY }, 'refreshHours'],
    [{ timeoutMs: MAX_TIMEOUT_MS + 1 }, 'timeoutMs'],
    [{ maxOutputBytes: HARD_CAPTURE_BYTES + 1 }, 'maxOutputBytes'],
    [{ timeoutMs: 1.5 }, 'timeoutMs'],
    [{ writePolicy: 'read-only' }, 'writePolicy'],
    [{ pathMode: 'user' }, 'pathMode'],
    [{ executable: '' }, 'executable'],
    [{ unknown: true }, 'unknown option'],
  ])('rejects invalid input %j', (input, message) => {
    expect(() => resolveTodConfig(input)).toThrow(message)
  })

  it('validates owner authentication overrides without echoing secret input', () => {
    expect(
      resolveTodConfig({
        serverUrl: ' https://onedev.example.com/ ',
        accessToken: 'opaque-token-value',
        trustCertsFile: ' /certs/ca.pem ',
      }),
    ).toMatchObject({
      serverUrl: 'https://onedev.example.com',
      accessToken: 'opaque-token-value',
      trustCertsFile: '/certs/ca.pem',
    })
    expect(resolveTodConfig({ accessToken: '' })).not.toHaveProperty('accessToken')
    expect(resolveTodConfig({ serverUrl: '   ' })).not.toHaveProperty('serverUrl')
    for (const serverUrl of [
      'ftp://onedev.example.com',
      'https://user:password@onedev.example.com',
      'https://onedev.example.com/some/path',
      'https://onedev.example.com/?q=1',
      'not a url',
    ]) {
      expect(() => resolveTodConfig({ serverUrl })).toThrow('serverUrl')
    }
    for (const accessToken of ['bad token', '   ', 'line\nbreak', 'nul\0byte']) {
      let message = ''
      try {
        resolveTodConfig({ accessToken })
      } catch (error) {
        message = error instanceof Error ? error.message : String(error)
      }
      expect(message).toContain('accessToken')
      if (accessToken.trim() !== '') expect(message).not.toContain(accessToken.trim())
    }
    expect(() => resolveTodConfig({ trustCertsFile: 'line\nbreak' })).toThrow('trustCertsFile')
  })

  it('unwraps volatile settings and extracts live nonblank overrides', () => {
    const ref = <T>(get: () => T) => ({ get })
    let token = 'first-token'
    const raw = {
      autoInstall: false,
      serverUrl: ref(() => 'https://onedev.example.com'),
      accessToken: ref(() => token) as unknown as string,
      trustCertsFile: ref(() => ''),
    }
    const unwrapped = unwrapTodConfig(raw)
    expect(unwrapped).toMatchObject({
      autoInstall: false,
      serverUrl: 'https://onedev.example.com',
      accessToken: 'first-token',
    })
    expect(credentialSettingsOf(unwrapped)).toEqual({
      serverUrl: 'https://onedev.example.com',
      accessToken: 'first-token',
      accessTokenSource: 'plugin-settings',
    })
    token = 'second-token'
    expect(credentialSettingsOf(unwrapTodConfig(raw)).accessToken).toBe('second-token')
    expect(sameCredentialSettings({ accessToken: 'a' }, { accessToken: 'a' })).toBe(true)
    expect(sameCredentialSettings({ accessToken: 'a' }, { accessToken: 'b' })).toBe(false)
    expect(
      sameCredentialSettings(
        { accessToken: 'a', accessTokenSource: 'plugin-settings' },
        { accessToken: 'a', accessTokenSource: 'dsh-credentials' },
      ),
    ).toBe(false)
  })

  it('exports a complete schema with volatile secret settings', () => {
    const schema = Config as unknown as {
      readonly type?: string
      readonly dict?: Record<
        string,
        { readonly meta?: { readonly role?: string; readonly volatile?: boolean } }
      >
    }
    expect(schema.type).toBe('object')
    expect(Object.keys(schema.dict ?? {})).toEqual(
      expect.arrayContaining([
        'autoInstall',
        'autoUpdate',
        'refreshHours',
        'executable',
        'cacheDir',
        'pathMode',
        'writePolicy',
        'timeoutMs',
        'maxOutputBytes',
        'serverUrl',
        'accessToken',
        'trustCertsFile',
      ]),
    )
    expect(schema.dict?.accessToken?.meta).toMatchObject({ role: 'secret', volatile: true })
    expect(schema.dict?.serverUrl?.meta?.volatile).toBe(true)
    expect(schema.dict?.trustCertsFile?.meta?.volatile).toBe(true)
    expect(schema.dict?.autoInstall?.meta?.volatile).not.toBe(true)
    expect(schema.dict?.writePolicy?.meta?.volatile).not.toBe(true)

    const parsed = Config({}) as Record<string, unknown>
    expect(parsed).toMatchObject({
      autoInstall: true,
      autoUpdate: true,
      refreshHours: DEFAULT_REFRESH_HOURS,
      pathMode: 'process',
      writePolicy: 'allow',
      timeoutMs: DEFAULT_TIMEOUT_MS,
      maxOutputBytes: DEFAULT_MAX_OUTPUT_BYTES,
    })
    let message = ''
    try {
      Config({ serverUrl: 'https://user:password@onedev.example.com/path' })
    } catch (error) {
      message = error instanceof Error ? error.message : String(error)
    }
    expect(message).toContain('serverUrl')
    expect(message).not.toContain('password')
    message = ''
    try {
      Config({ accessToken: 'invalid token value' })
    } catch (error) {
      message = error instanceof Error ? error.message : String(error)
    }
    expect(message).toContain('accessToken')
    expect(message).not.toContain('invalid token value')
    expect(() => Config({ trustCertsFile: 'line\nbreak' })).toThrow(/trustCertsFile/)
    expect(() => Config({ timeoutMs: MAX_TIMEOUT_MS + 1 })).toThrow(/timeoutMs/)
  })
})
