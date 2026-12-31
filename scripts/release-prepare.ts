import { execFileSync } from 'node:child_process'
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { valid } from 'semver'
import { type ReleaseChannel, releaseChannel } from './lib/release-channel.ts'
import { transformLockfileText, transformManifestText } from './lib/release-version.ts'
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

function git(args: readonly string[]): string {
  return String(execFileSync('git', [...args], { cwd: rootDir, encoding: 'utf8' }))
}

function parseVersion(text: string, label: string): string {
  try {
    const parsed = JSON.parse(text) as unknown
    if (
      typeof parsed === 'object' &&
      parsed !== null &&
      !Array.isArray(parsed) &&
      typeof (parsed as { version?: unknown }).version === 'string'
    ) {
      return (parsed as { version: string }).version
    }
  } catch {
    // fall through to the named error
  }
  throw new Error(`cannot read the shared version from ${label}`)
}

function readHeadVersion(): string {
  const rootVersion = parseVersion(git(['show', 'HEAD:package.json']), 'HEAD:package.json')
  try {
    const setupVersion = parseVersion(
      git(['show', 'HEAD:packages/setup/package.json']),
      'HEAD:packages/setup/package.json',
    )
    if (setupVersion !== rootVersion) {
      throw new Error(
        `committed HEAD manifests disagree: root ${rootVersion}, setup ${setupVersion}`,
      )
    }
  } catch (error) {
    if (error instanceof Error && error.message.includes('disagree')) throw error
    // A repository without the generated setup manifest still has the root authority.
  }
  return rootVersion
}

function readWorkingVersions(packages: readonly { dir: string }[]): string[] {
  const files = [join(rootDir, 'package.json'), join(setupDir, 'package.json')]
  for (const pkg of packages) files.push(join(pkg.dir, 'package.json'))
  return files
    .filter((file) => existsSync(file))
    .map((file) => parseVersion(readFileSync(file, 'utf8'), file))
}

function baseParts(version: string): [number, number, number] {
  const match = /^(\d+)\.(\d+)\.(\d+)/u.exec(version)
  if (match?.[1] === undefined || match[2] === undefined || match[3] === undefined) {
    throw new Error(`version "${version}" has no numeric base`)
  }
  return [Number(match[1]), Number(match[2]), Number(match[3])]
}

function baseOf(version: string): string {
  return baseParts(version).join('.')
}

function compareBase(left: string, right: string): number {
  const a = baseParts(left)
  const b = baseParts(right)
  for (let index = 0; index < 3; index += 1) {
    if ((a[index] ?? 0) !== (b[index] ?? 0)) return (a[index] ?? 0) - (b[index] ?? 0)
  }
  return 0
}

function prereleaseNumber(version: string, channel: 'alpha' | 'rc'): number {
  const match = new RegExp(`-${channel}\\.([1-9]\\d*)$`, 'u').exec(version)
  if (match?.[1] === undefined) throw new Error(`version "${version}" has no ${channel} number`)
  return Number(match[1])
}

function numericTags(tags: readonly string[], base: string, channel: 'alpha' | 'rc'): number[] {
  const prefix = `v${base}-${channel}.`
  return tags
    .map((tag) => tag.trim())
    .filter((tag) => tag.startsWith(prefix))
    .map((tag) => Number(tag.slice(prefix.length)))
    .filter((value) => Number.isSafeInteger(value) && value > 0)
}

function tagExists(tag: string): boolean {
  try {
    git(['rev-parse', '--verify', '--quiet', `refs/tags/${tag}^{commit}`])
    return true
  } catch {
    return false
  }
}

function listTags(): string[] {
  return git(['tag', '--list'])
    .split(/\r?\n/u)
    .map((tag) => tag.trim())
    .filter((tag) => tag !== '')
}

function validateTransition(prevVersion: string, target: string, fromRc: string | undefined): void {
  const previous = releaseChannel(prevVersion)
  const targetChannel = releaseChannel(target)
  if (targetChannel !== 'alpha' && targetChannel !== 'rc' && targetChannel !== 'stable') {
    throw new Error(
      `target ${target} is not a new-format alpha, rc or stable release (use X.Y.Z-alpha.N, X.Y.Z-rc.N or X.Y.Z)`,
    )
  }
  if (target === prevVersion) throw new Error(`target ${target} equals the committed version`)
  if (tagExists(`v${target}`)) throw new Error(`release tag v${target} already exists`)

  const tags = listTags()
  const prevBase = baseOf(prevVersion)
  const targetBase = baseOf(target)

  if (targetChannel === 'alpha') {
    const next = prereleaseNumber(target, 'alpha')
    if (previous === 'legacy') {
      if (prevVersion !== '11.0.0-rc141' || target !== '11.1.0-alpha.1') {
        throw new Error(
          `legacy migration is allowed only from 11.0.0-rc141 to 11.1.0-alpha.1, not ${prevVersion} to ${target}`,
        )
      }
    } else if (previous === 'stable') {
      if (compareBase(targetBase, prevBase) <= 0 || next !== 1) {
        throw new Error(
          `alpha ${target} must start at .1 on a strictly higher base than ${prevVersion}`,
        )
      }
    } else if (previous === 'alpha') {
      if (targetBase !== prevBase || next !== prereleaseNumber(prevVersion, 'alpha') + 1) {
        throw new Error(`alpha after ${prevVersion} must be the next alpha on the same base`)
      }
    } else if (previous === 'rc') {
      const nextAlpha = Math.max(0, ...numericTags(tags, prevBase, 'alpha')) + 1
      if (targetBase !== prevBase || next !== nextAlpha) {
        throw new Error(`alpha after ${prevVersion} must be alpha.${nextAlpha} on the same base`)
      }
    } else {
      throw new Error(`alpha is not allowed after ${prevVersion}`)
    }
    if (fromRc !== undefined) throw new Error('--from-rc is only valid for a stable release')
    return
  }

  if (targetChannel === 'rc') {
    const targetNumber = prereleaseNumber(target, 'rc')
    if (previous === 'stable') {
      if (compareBase(targetBase, prevBase) <= 0 || targetNumber !== 1) {
        throw new Error(
          `rc ${target} must start at .1 on a strictly higher base than ${prevVersion}`,
        )
      }
    } else if (previous === 'alpha' || previous === 'rc') {
      if (targetBase !== prevBase) {
        throw new Error(`rc ${target} must stay on base ${prevBase} after ${prevVersion}`)
      }
      const previousRc = previous === 'rc' ? prereleaseNumber(prevVersion, 'rc') : 0
      const nextRc = Math.max(previousRc, ...numericTags(tags, prevBase, 'rc')) + 1
      if (targetNumber !== nextRc) {
        throw new Error(`rc after ${prevVersion} must be rc.${nextRc} on the same base`)
      }
    } else {
      throw new Error(`rc ${target} is not allowed after ${prevVersion}`)
    }
    if (fromRc !== undefined) throw new Error('--from-rc is only valid for a stable release')
    return
  }

  if (previous !== 'rc' || targetBase !== prevBase || target !== prevBase) {
    throw new Error(`stable ${target} must follow an rc of the same base, not ${prevVersion}`)
  }
  if (fromRc === undefined) throw new Error('stable preparation requires --from-rc <tag>')
  const expectedTag = `v${prevVersion}`
  if (fromRc !== expectedTag) {
    throw new Error(`stable ${target} must name --from-rc ${expectedTag}`)
  }
  if (!tagExists(fromRc))
    throw new Error(`source rc tag ${fromRc} does not exist or is not published`)
  const localCommit = git(['rev-parse', '--verify', `refs/tags/${fromRc}^{commit}`]).trim()
  let remoteCommit: string | undefined
  try {
    const lines = git(['ls-remote', '--tags', 'origin']).split(/\r?\n/u)
    const line =
      lines.find((entry) => entry.endsWith(`refs/tags/${fromRc}^{}`)) ??
      lines.find((entry) => entry.endsWith(`refs/tags/${fromRc}`))
    remoteCommit = line?.split(/\s+/u)[0]
  } catch {
    remoteCommit = undefined
  }
  if (remoteCommit === undefined) {
    throw new Error(`source rc tag ${fromRc} is not published to origin`)
  }
  if (remoteCommit !== localCommit) {
    throw new Error(`published source rc tag ${fromRc} does not match the local tag`)
  }
}

interface StableChange {
  readonly status: string
  readonly path: string
}

function stableChanges(tag: string): StableChange[] {
  return git(['diff', '--name-status', '--no-renames', tag, '--'])
    .split(/\r?\n/u)
    .map((line) => line.trim())
    .filter((line) => line !== '')
    .map((line) => {
      const [status = '', ...path] = line.split('\t')
      return { status, path: path.join('\t') }
    })
}

function archivedCounterpart(name: string, rest: string): boolean {
  const archiveRoot = join(rootDir, 'openspec', 'changes', 'archive')
  if (!existsSync(archiveRoot)) return false
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')
  const archivedName = new RegExp('^\\d{4}-\\d{2}-\\d{2}-' + escaped + '$', 'u')
  return readdirSync(archiveRoot, { withFileTypes: true }).some(
    (entry) =>
      entry.isDirectory() &&
      archivedName.test(entry.name) &&
      existsSync(join(archiveRoot, entry.name, rest)),
  )
}

function archiveOnlyChange(change: StableChange): boolean {
  if (change.path.startsWith('release-notes/')) return true
  if (change.status === 'A' || change.status === 'M') {
    return (
      change.path.startsWith('openspec/specs/') ||
      change.path.startsWith('openspec/changes/archive/')
    )
  }
  if (change.status !== 'D') return false
  const match = /^openspec\/changes\/([^/]+)\/(.+)$/u.exec(change.path)
  return match?.[1] !== undefined && match[1] !== 'archive' && match[2] !== undefined
    ? archivedCounterpart(match[1], match[2])
    : false
}

function gitShow(tag: string, path: string): string {
  try {
    return String(
      execFileSync('git', ['show', `${tag}:${path}`], { cwd: rootDir, encoding: 'utf8' }),
    )
  } catch {
    throw new Error(`cannot read ${tag}:${path} from the source rc tag`)
  }
}

function validateStablePreBump(tag: string): void {
  const foreign = stableChanges(tag).filter((change) => !archiveOnlyChange(change))
  if (foreign.length > 0) {
    throw new Error(
      `stable source tree differs from ${tag}: ${foreign.map((change) => change.path).join(', ')}`,
    )
  }
}

function validateStableContent(
  tag: string,
  target: string,
  workspaceNames: ReadonlySet<string>,
): void {
  for (const change of stableChanges(tag)) {
    if (archiveOnlyChange(change)) continue
    const path = change.path
    const workingPath = join(rootDir, path)
    if (!existsSync(workingPath)) {
      throw new Error(`stable content removes ${path} relative to ${tag}`)
    }
    const working = readFileSync(workingPath, 'utf8')
    if (path === 'pnpm-lock.yaml') {
      const expected = transformLockfileText(gitShow(tag, path), target, workspaceNames)
      if (working !== expected) {
        throw new Error(`stable content changes pnpm-lock.yaml beyond the version transforms`)
      }
    } else if (path.split('/').at(-1) === 'package.json') {
      const expected = transformManifestText(gitShow(tag, path), target, workspaceNames)
      if (working !== expected) {
        throw new Error(`stable content changes ${path} beyond the version transforms`)
      }
    } else {
      throw new Error(`stable content differs from ${tag}: ${path}`)
    }
  }
}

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
    console.error(
      'release-prepare: usage: pnpm release:prepare --version <semver> [--from <tag>] [--from-rc <tag>]',
    )
    return 1
  }
  const fromIndex = process.argv.indexOf('--from')
  const from = fromIndex === -1 ? undefined : process.argv[fromIndex + 1]
  if (fromIndex !== -1 && (from === undefined || from.trim() === '' || from.startsWith('--'))) {
    console.error('release-prepare: --from needs a release tag')
    return 1
  }
  const fromRcIndex = process.argv.indexOf('--from-rc')
  const fromRc = fromRcIndex === -1 ? undefined : process.argv[fromRcIndex + 1]
  if (
    fromRcIndex !== -1 &&
    (fromRc === undefined || fromRc.trim() === '' || fromRc.startsWith('--'))
  ) {
    console.error('release-prepare: --from-rc needs a release tag')
    return 1
  }

  const targetChannel: ReleaseChannel = releaseChannel(version)
  const headVersion = readHeadVersion()
  const packages = listPackages()
  const workingVersions = readWorkingVersions(packages)
  let attempt: 'first' | 'retry'
  if (workingVersions.every((value) => value === headVersion)) attempt = 'first'
  else if (
    workingVersions.every((value) => value === headVersion || value === version) &&
    workingVersions.some((value) => value === version)
  )
    attempt = 'retry'
  else {
    throw new Error(
      `working tree versions ${workingVersions.join(', ')} match neither committed HEAD ${headVersion} nor requested target ${version}`,
    )
  }

  validateTransition(headVersion, version, fromRc)
  if (targetChannel === 'stable' && attempt === 'first' && fromRc !== undefined) {
    validateStablePreBump(fromRc)
  }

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
  if (targetChannel === 'stable' && fromRc !== undefined) {
    validateStableContent(fromRc, version, workspaceNames)
  }
  if (existsSync(join(rootDir, 'scripts', 'validate-repo.ts'))) {
    const alpha = targetChannel === 'alpha'
    if (alpha) {
      console.log('release-prepare: alpha release; skipping affected-module tests')
    }
    const gate = alpha ? 'verify:changed:static' : 'verify:changed'
    const gateOptions: {
      cwd: string
      stdio: 'inherit'
      shell: boolean
      env?: NodeJS.ProcessEnv
    } = {
      cwd: rootDir,
      stdio: 'inherit',
      shell: process.platform === 'win32',
    }
    if (targetChannel === 'stable') {
      gateOptions.env = { ...process.env, DSH_SKIP_UPDATE: '1' }
    }
    execFileSync(process.platform === 'win32' ? 'pnpm.cmd' : 'pnpm', ['run', gate], gateOptions)
    if (targetChannel === 'stable' && fromRc !== undefined) {
      validateStableContent(fromRc, version, workspaceNames)
    }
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
