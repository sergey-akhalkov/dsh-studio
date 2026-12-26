import { prerelease, valid } from 'semver'

/** Whether the shared version is an rc release (`-rc`, `-rc1`, `-rc.1`, and case variants). */
export function isRcVersion(version: string): boolean {
  if (valid(version) === null) return false
  const first = prerelease(version)?.[0]
  return first !== undefined && /^rc(?:[.-]?\d+)?$/iu.test(String(first))
}
