import { prerelease, valid } from 'semver'

export type ReleaseChannel = 'stable' | 'rc' | 'alpha' | 'legacy' | 'invalid'

const STABLE = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/u
const RC = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)-rc\.([1-9]\d*)$/u
const ALPHA = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)-alpha\.([1-9]\d*)$/u

/** Classify a shared repository version; legacy names are history, not publishable channels. */
export function releaseChannel(version: string): ReleaseChannel {
  if (valid(version) === null) return 'invalid'
  if (STABLE.test(version)) return 'stable'
  if (RC.test(version)) return 'rc'
  if (ALPHA.test(version)) return 'alpha'
  if (/-(?:alpha|rc)\.0$/iu.test(version)) return 'invalid'
  return prerelease(version) === null ? 'invalid' : 'legacy'
}

export function isAlphaVersion(version: string): boolean {
  return releaseChannel(version) === 'alpha'
}

export function isRcVersion(version: string): boolean {
  return releaseChannel(version) === 'rc'
}

export function isStableVersion(version: string): boolean {
  return releaseChannel(version) === 'stable'
}
