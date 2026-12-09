import { afterEach, describe, expect, it, vi } from 'vitest'
import { resolveCiVersions, selectCiVersions } from '../ci-versions.ts'

const RANGE = '>=0.2.1-rc.3 <0.3.0'

afterEach(() => {
  vi.restoreAllMocks()
})

describe('selectCiVersions', () => {
  it('selects only the newest published version satisfying the range', () => {
    expect(selectCiVersions(RANGE, ['0.2.1-rc.5', '0.2.2-rc.1', '0.3.0'])).toEqual(['0.2.2-rc.1'])
  })

  it('never adds the range floor when it is also published', () => {
    expect(selectCiVersions(RANGE, ['0.2.1-rc.3', '0.2.1-rc.5'])).toEqual(['0.2.1-rc.5'])
  })

  it('prefers the newest stable release over its prereleases', () => {
    expect(selectCiVersions(RANGE, ['0.2.2-rc.1', '0.2.2-rc.4', '0.2.2'])).toEqual(['0.2.2'])
  })

  it('filters out published versions outside the range', () => {
    expect(selectCiVersions(RANGE, ['0.2.0-rc.2', '0.2.1-rc.2', '0.2.1-rc.3', '0.3.0'])).toEqual([
      '0.2.1-rc.3',
    ])
  })

  it('never selects a non-rc prerelease', () => {
    expect(selectCiVersions(RANGE, ['0.2.2-rc.4', '0.2.3-alpha.3'])).toEqual(['0.2.2-rc.4'])
    expect(selectCiVersions(RANGE, ['0.2.2-rc.2', '0.2.3-beta.1'])).toEqual(['0.2.2-rc.2'])
  })

  it('fails when the only published candidate is a non-rc prerelease', () => {
    expect(() => selectCiVersions(RANGE, ['0.2.3-beta.1'])).toThrow(
      /no published @deepseek-ai\/dsh version satisfies/,
    )
  })

  it('fails when no published version satisfies the range', () => {
    expect(() => selectCiVersions(RANGE, ['0.2.0-rc.2', '0.3.0'])).toThrow(
      /no published @deepseek-ai\/dsh version satisfies/,
    )
  })

  it('still rejects an invalid engines range', () => {
    expect(() => selectCiVersions('not-a-range', [])).toThrow(/invalid DSH engines range/)
  })
})

describe('resolveCiVersions', () => {
  it('uses the newest published version when the lookup succeeds', () => {
    expect(resolveCiVersions(RANGE, () => ['0.2.2-rc.1', '0.2.2'])).toEqual(['0.2.2'])
  })

  it('fails instead of narrowing the matrix when the lookup fails', () => {
    expect(() =>
      resolveCiVersions(RANGE, () => {
        throw new Error('registry unreachable')
      }),
    ).toThrow(/could not read published @deepseek-ai\/dsh versions/)
  })

  it('does not hide an invalid engines range behind the lookup', () => {
    expect(() => resolveCiVersions('not-a-range', () => [])).toThrow(/invalid DSH engines range/)
  })
})
