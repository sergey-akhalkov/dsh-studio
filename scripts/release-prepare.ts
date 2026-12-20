import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { valid } from 'semver'
import { isMap, isScalar, parseDocument } from 'yaml'
import {
  archivedChanges,
  describePlan,
  planFromChanges,
  previousTag,
} from './lib/release-window.ts'
import { listPackages, type PackageManifest, rootDir, setupDir } from './lib/workspace.ts'

/**
 * Move every package to one release version.
 *
 * The repository releases a single coherent set: plugin packages and the setup
 * bundle share one version, and one git tag identifies the set. The setup
 * manifest is generated, so its version is written before regeneration.
 */

const DEPENDENCY_SECTIONS = [
  'dependencies',
  'devDependencies',
  'optionalDependencies',
  'peerDependencies',
] as const

const LOCKFILE_SECTIONS = ['dependencies', 'devDependencies', 'optionalDependencies'] as const

type VersionedManifest = PackageManifest & {
  optionalDependencies?: Record<string, string>
}

function setVersion(file: string, version: string, workspaceNames: ReadonlySet<string>): void {
  const manifest = JSON.parse(readFileSync(file, 'utf8')) as VersionedManifest
  manifest.version = version
  for (const section of DEPENDENCY_SECTIONS) {
    const dependencies = manifest[section]
    if (dependencies === undefined) continue
    for (const [name, specifier] of Object.entries(dependencies)) {
      if (workspaceNames.has(name) && valid(specifier) !== null) dependencies[name] = version
    }
  }
  writeFileSync(file, JSON.stringify(manifest, null, 2) + '\n')
}

function setLockfileVersions(version: string, workspaceNames: ReadonlySet<string>): void {
  const file = join(rootDir, 'pnpm-lock.yaml')
  if (!existsSync(file)) return
  const document = parseDocument(readFileSync(file, 'utf8'))
  if (document.errors.length > 0) {
    throw new Error(
      `pnpm-lock.yaml is not valid YAML: ${document.errors[0]?.message ?? 'parse error'}`,
    )
  }
  const importers = document.get('importers', true)
  if (!isMap(importers)) throw new Error('pnpm-lock.yaml has no importers map')
  for (const importerPair of importers.items) {
    const importer = importerPair.value
    if (!isMap(importer)) continue
    for (const section of LOCKFILE_SECTIONS) {
      const dependencies = importer.get(section, true)
      if (!isMap(dependencies)) continue
      for (const dependencyPair of dependencies.items) {
        const name = isScalar(dependencyPair.key) ? String(dependencyPair.key.value) : ''
        if (!workspaceNames.has(name)) continue
        const entry = dependencyPair.value
        if (!isMap(entry)) continue
        const specifier = entry.get('specifier', true)
        if (!isScalar(specifier) || typeof specifier.value !== 'string') continue
        if (valid(specifier.value) === null) continue
        specifier.value = version
      }
    }
  }
  writeFileSync(file, document.toString({ lineWidth: 0, flowCollectionPadding: false }))
}

function main(): number {
  const index = process.argv.indexOf('--version')
  const version = index === -1 ? undefined : process.argv[index + 1]
  if (version === undefined || valid(version) === null) {
    console.error('release-prepare: usage: pnpm release:prepare --version <semver>')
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

  execFileSync(process.execPath, [join(rootDir, 'scripts', 'generate.ts')], {
    cwd: rootDir,
    stdio: 'inherit',
  })
  if (existsSync(join(rootDir, 'scripts', 'validate-repo.ts'))) {
    execFileSync(process.platform === 'win32' ? 'pnpm.cmd' : 'pnpm', ['run', 'verify:changed'], {
      cwd: rootDir,
      stdio: 'inherit',
      shell: process.platform === 'win32',
    })
  }

  console.log(`release-prepare: all packages now at ${version}`)
  try {
    const plan = planFromChanges(archivedChanges(rootDir, previousTag(rootDir, 'HEAD'), 'HEAD'))
    console.log('release closeout plan (previous tag .. HEAD):')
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
