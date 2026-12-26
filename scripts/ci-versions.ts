import { pathToFileURL } from 'node:url'
import {
  readPublishedDshVersions,
  resolveLatestDshVersion,
  selectLatestDshVersion,
} from './lib/dsh-releases.ts'
import { readDshVersions } from './lib/workspace.ts'

/**
 * The DSH matrix: only the newest published version inside the range. The
 * owner targets stable releases and rc prereleases; alpha, beta, and every
 * other prerelease identifier never enter. The range floor and the repository
 * runtime add no entries.
 */
export function selectCiVersions(range: string, published: readonly string[]): string[] {
  return [selectLatestDshVersion(range, published)]
}

/**
 * Resolve the matrix from one published-version lookup. A failed lookup fails
 * the versions job: without the newest version the run would silently test no
 * supported release at all.
 */
export function resolveCiVersions(range: string, lookup: () => readonly string[]): string[] {
  try {
    return [resolveLatestDshVersion(range, lookup)]
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error)
    if (!detail.startsWith('could not read published')) throw error
    throw new Error(`ci-versions: ${detail}; the newest-version matrix cannot be skipped`, {
      cause: error,
    })
  }
}

function main(): void {
  const versions = readDshVersions()
  console.log(JSON.stringify(resolveCiVersions(versions.enginesDsh, readPublishedDshVersions)))
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main()
}
