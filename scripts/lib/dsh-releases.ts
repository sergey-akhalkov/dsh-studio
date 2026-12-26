import { execSync } from 'node:child_process'
import { maxSatisfying, minVersion, prerelease } from 'semver'

/**
 * The newest published stable or rc DSH release inside `range`.
 *
 * DSH is pre-1.0, so the declared engines range — never a floating dist-tag —
 * bounds what the setup may select. Alpha and beta releases stay opt-in.
 */
export function selectLatestDshVersion(range: string, published: readonly string[]): string {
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
  return newest
}

/** Query the published DSH versions from the npm registry. */
export function readPublishedDshVersions(): readonly string[] {
  let output: string
  try {
    output = execSync('npm view @deepseek-ai/dsh versions --json', {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: 20_000,
    })
  } catch (error) {
    throw new Error(readFailure(error), { cause: error })
  }
  const parsed: unknown = JSON.parse(output)
  if (Array.isArray(parsed) && parsed.every((version) => typeof version === 'string')) {
    return parsed
  }
  throw new Error(
    'could not read published @deepseek-ai/dsh versions: response is not a JSON string array',
  )
}

/**
 * Resolve the newest published stable or rc DSH release in `range`.
 *
 * `lookup` is injectable so tests and callers that already have the registry
 * response never hit the network.
 */
export function resolveLatestDshVersion(range: string, lookup: () => readonly string[]): string {
  let published: readonly string[]
  try {
    published = lookup()
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error)
    if (detail.startsWith('could not read published @deepseek-ai/dsh versions')) throw error
    throw new Error(`could not read published @deepseek-ai/dsh versions (${detail})`, {
      cause: error,
    })
  }
  return selectLatestDshVersion(range, published)
}

function readFailure(error: unknown): string {
  if (error instanceof Error) {
    const stderr = 'stderr' in error && typeof error.stderr === 'string' ? error.stderr.trim() : ''
    return `could not read published @deepseek-ai/dsh versions (${stderr || error.message})`
  }
  return `could not read published @deepseek-ai/dsh versions (${String(error)})`
}
