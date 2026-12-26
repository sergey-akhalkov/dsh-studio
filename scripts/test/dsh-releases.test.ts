import { describe, expect, it } from 'vitest'
import { resolveLatestDshVersion, selectLatestDshVersion } from '../lib/dsh-releases.ts'

const RANGE = '>=0.3.0-rc.5 <0.4.0-0'

describe('selectLatestDshVersion', () => {
  it('selects the newest stable or rc release inside the range', () => {
    expect(
      selectLatestDshVersion(RANGE, [
        '0.3.0-rc.4',
        '0.3.0-rc.5',
        '0.3.0',
        '0.3.1-rc.1',
        '0.3.1-beta.1',
        '0.4.0-alpha.2',
      ]),
    ).toBe('0.3.1-rc.1')
  })

  it('prefers a stable release over its rc prereleases', () => {
    expect(
      selectLatestDshVersion('>=0.3.0-rc.5 <0.4.0-0', ['0.3.0-rc.5', '0.3.0', '0.3.0-alpha.9']),
    ).toBe('0.3.0')
  })

  it("keeps the next line's prereleases outside the -0 ceiling", () => {
    expect(selectLatestDshVersion(RANGE, ['0.3.0-rc.5', '0.4.0-0', '0.4.0-alpha.2'])).toBe(
      '0.3.0-rc.5',
    )
  })

  it('keeps following newer stable and rc releases above an open floor', () => {
    expect(
      selectLatestDshVersion('>=0.3.0-rc.5', [
        '0.3.0-rc.5',
        '0.4.0-alpha.2',
        '0.4.0-rc.1',
        '0.5.0',
        '0.6.0-beta.1',
      ]),
    ).toBe('0.5.0')
  })

  it('fails when no stable or rc candidate fits', () => {
    expect(() => selectLatestDshVersion(RANGE, ['0.3.0-rc.4', '0.3.1-beta.1'])).toThrow(
      /no published @deepseek-ai\/dsh version satisfies/,
    )
  })

  it('still rejects an invalid engines range', () => {
    expect(() => selectLatestDshVersion('not-a-range', [])).toThrow(/invalid DSH engines range/)
  })
})

describe('resolveLatestDshVersion', () => {
  it('wraps a registry lookup failure with the registry name', () => {
    expect(() =>
      resolveLatestDshVersion(RANGE, () => {
        throw new Error('offline')
      }),
    ).toThrow(/could not read published @deepseek-ai\/dsh versions \(offline\)/)
  })
})
