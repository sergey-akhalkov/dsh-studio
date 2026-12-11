import { LEGACY_BOARD_DOMAIN_NAME } from '../../src/host/board.ts'
import type { FakeStorageDomain, LegacyBoardSeed } from '../host-harness.ts'

/**
 * The storage state build 1126eff79 left behind. That build took its identity
 * from `DSH_PROFILE` (or `default`), named the domain from the readable
 * identity alone, and had no `meta` table, so its boards carry no owner
 * marker. These helpers reproduce that state exactly for the upgrade tests.
 */

/** The identity build 1126eff79 derived from the environment. */
export function legacyBuildHostId(env: { readonly DSH_PROFILE?: string }): string {
  const profile = env.DSH_PROFILE?.trim()
  return profile === undefined || profile === '' ? 'default' : profile
}

/** The domain build 1126eff79 opened for one identity. */
export function legacyBuildDomainName(hostId: string): string {
  const safe = hostId
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64)
  return safe === '' ? LEGACY_BOARD_DOMAIN_NAME : `${LEGACY_BOARD_DOMAIN_NAME}-${safe}`
}

/** Persist records as that build left them and return the domain it used. */
export function seedLegacyBuild(
  storage: FakeStorageDomain,
  env: { readonly DSH_PROFILE?: string },
  records: LegacyBoardSeed,
): string {
  const domain = legacyBuildDomainName(legacyBuildHostId(env))
  storage.seed(domain, records)
  return domain
}
