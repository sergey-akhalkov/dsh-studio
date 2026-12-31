import { describe, expect, it } from 'vitest'
import {
  isAlphaVersion,
  isRcVersion,
  isStableVersion,
  releaseChannel,
} from '../lib/release-channel.ts'

describe('release channel classification', () => {
  it.each([
    ['11.1.0-alpha.1', 'alpha'],
    ['11.1.0-rc.1', 'rc'],
    ['11.1.0', 'stable'],
    ['11.1.0-alpha.0', 'invalid'],
    ['11.1.0-rc.0', 'invalid'],
    ['11.0.0-rc141', 'legacy'],
    ['11.0.0-rc1', 'legacy'],
    ['11.0.0-RC.1', 'legacy'],
    ['11.0.0-beta.1', 'legacy'],
    ['not-a-version', 'invalid'],
  ])('classifies %s as %s', (version, expected) => {
    expect(releaseChannel(version)).toBe(expected)
  })

  it('exposes strict channel predicates that reject legacy history', () => {
    expect(isAlphaVersion('11.1.0-alpha.1')).toBe(true)
    expect(isAlphaVersion('11.1.0-alpha.0')).toBe(false)
    expect(isAlphaVersion('11.0.0-rc141')).toBe(false)
    expect(isRcVersion('11.1.0-rc.1')).toBe(true)
    expect(isRcVersion('11.0.0-rc141')).toBe(false)
    expect(isRcVersion('11.0.0-RC.1')).toBe(false)
    expect(isStableVersion('11.1.0')).toBe(true)
    expect(isStableVersion('11.1.0-rc.1')).toBe(false)
  })
})
