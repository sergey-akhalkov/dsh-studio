import { describe, expect, it } from 'vitest'
import {
  DEFAULT_MAX_OUTPUT_BYTES,
  DEFAULT_REFRESH_HOURS,
  DEFAULT_TIMEOUT_MS,
  HARD_CAPTURE_BYTES,
  MAX_TIMEOUT_MS,
  resolveGhConfig,
} from '../src/host/config.js'

describe('github-cli configuration', () => {
  it('fills the documented defaults and setup write policy', () => {
    const config = resolveGhConfig()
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
    const config = resolveGhConfig({
      autoInstall: false,
      autoUpdate: false,
      refreshHours: 0.5,
      executable: '/opt/gh',
      cacheDir: '/tmp/gh-cache',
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
    expect(() => resolveGhConfig(input)).toThrow(message)
  })
})
