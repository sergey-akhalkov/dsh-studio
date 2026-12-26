import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { valid } from 'semver'
import {
  transformLockfileText,
  transformManifestText,
} from '../packages/plugin-backlog/src/host/release-version.ts'
import { isRcVersion } from './lib/release-test-policy.ts'
import {
  archivedChanges,
  describePlan,
  planFromChanges,
  previousTag,
} from './lib/release-window.ts'
import { listPackages, rootDir, setupDir } from './lib/workspace.ts'

/**
 * Move every package to one release version.
 *
 * The repository releases a single coherent set: plugin packages and the setup
 * bundle share one version, and one git tag identifies the set. The setup
 * manifest is generated, so its version is written before regeneration.
 */

function setVersion(file: string, version: string, workspaceNames: ReadonlySet<string>): void {
  writeFileSync(file, transformManifestText(readFileSync(file, 'utf8'), version, workspaceNames))
}

function setLockfileVersions(version: string, workspaceNames: ReadonlySet<string>): void {
  const file = join(rootDir, 'pnpm-lock.yaml')
  if (!existsSync(file)) return
  writeFileSync(file, transformLockfileText(readFileSync(file, 'utf8'), version, workspaceNames))
}
function main(): number {
  const index = process.argv.indexOf('--version')
  const version = index === -1 ? undefined : process.argv[index + 1]
  if (version === undefined || valid(version) === null) {
    console.error('release-prepare: usage: pnpm release:prepare --version <semver> [--from <tag>]')
    return 1
  }
  const fromIndex = process.argv.indexOf('--from')
  const from = fromIndex === -1 ? undefined : process.argv[fromIndex + 1]
  if (fromIndex !== -1 && (from === undefined || from.trim() === '' || from.startsWith('--'))) {
    console.error('release-prepare: --from needs a release tag')
    return 1
  }

  const packages = listPackages()
  const workspaceNames = new Set(
    packages.filter((pkg) => pkg.dir !== setupDir).map((pkg) => pkg.manifest.name),
  )
  setVersion(join(rootDir, 'package.json'), version, workspaceNames)
  for (const pkg of packages) {
    if (pkg.dir === setupDir) continue
    setVersion(join(pkg.dir, 'package.json'), version, workspaceNames)
  }
  const setupManifest = join(setupDir, 'package.json')
  if (existsSync(setupManifest)) setVersion(setupManifest, version, workspaceNames)
  setLockfileVersions(version, workspaceNames)

  execFileSync(process.execPath, [join(rootDir, 'scripts', 'generate.ts'), '--guard'], {
    cwd: rootDir,
    stdio: 'inherit',
  })
  if (existsSync(join(rootDir, 'scripts', 'validate-repo.ts'))) {
    const rc = isRcVersion(version)
    if (rc) {
      console.log('release-prepare: rc release; skipping affected-module tests')
    }
    const gate = rc ? 'verify:changed:static' : 'verify:changed'
    execFileSync(process.platform === 'win32' ? 'pnpm.cmd' : 'pnpm', ['run', gate], {
      cwd: rootDir,
      stdio: 'inherit',
      shell: process.platform === 'win32',
    })
  }

  console.log(`release-prepare: all packages now at ${version}`)
  try {
    const baseline = from ?? previousTag(rootDir, 'HEAD')
    const plan = planFromChanges(archivedChanges(rootDir, baseline, 'HEAD'))
    console.log(`release closeout plan (${baseline} .. HEAD):`)
    for (const line of describePlan(plan)) console.log(line)
  } catch (error) {
    console.warn(
      `release-prepare: the release closeout plan could not be computed (${error instanceof Error ? error.message : String(error)}); run pnpm issues:close`,
    )
  }
  console.log(`next: stage the prepared tree; commit and push main (CI tags v${version})`)
  return 0
}

try {
  process.exitCode = main()
} catch (error) {
  console.error(`release-prepare: ${error instanceof Error ? error.message : String(error)}`)
  process.exitCode = 1
}
