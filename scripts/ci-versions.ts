import { execSync } from 'node:child_process'
import { pathToFileURL } from 'node:url'
import { maxSatisfying, minVersion, prerelease } from 'semver'
import { readDshVersions } from './lib/workspace.ts'

/**
 * The DSH matrix: only the newest published version inside the range. The
 * owner targets stable releases and rc prereleases; alpha, beta, and every
 * other prerelease identifier never enter. The range floor and the repository
 * runtime add no entries.
 */
export function selectCiVersions(range: string, published: readonly string[]): string[] {
  let floor: ReturnType<typeof minVersion>
  try {
    floor = minVersion(range)
  } catch {
    floor = null
  }
  if (floor === null) throw new Error(`invalid DSH engines range: ${range}`)
  const options = { includePrerelease: true }
  const eligible = published.filter((version) => {
    const parts = prerelease(version)
    return parts === null || parts[0] === 'rc'
  })
  const newest = maxSatisfying(eligible, range, options)
  if (newest === null) {
    throw new Error(`no published @deepseek-ai/dsh version satisfies the engines range: ${range}`)
  }
  return [newest]
}

/**
 * Resolve the matrix from one published-version lookup. A failed lookup fails
 * the versions job: without the newest version the run would silently test no
 * supported release at all.
 */
export function resolveCiVersions(range: string, lookup: () => readonly string[]): string[] {
  let published: readonly string[]
  try {
    published = lookup()
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error)
    throw new Error(
      `ci-versions: could not read published @deepseek-ai/dsh versions (${detail}); the newest-version matrix cannot be skipped`,
      { cause: error },
    )
  }
  return selectCiVersions(range, published)
}

/** Query the registry; any failure is reported by the caller. */
function readPublishedVersions(): string[] {
  const output = execSync('npm view @deepseek-ai/dsh versions --json', {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    timeout: 20_000,
  })
  const parsed: unknown = JSON.parse(output)
  if (Array.isArray(parsed) && parsed.every((version) => typeof version === 'string')) {
    return parsed
  }
  throw new Error('the registry response is not a JSON array of versions')
}

function main(): void {
  const versions = readDshVersions()
  console.log(JSON.stringify(resolveCiVersions(versions.enginesDsh, readPublishedVersions)))
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main()
}
