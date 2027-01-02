import { execFileSync } from 'node:child_process'
import { appendFileSync, existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { rootDir } from './lib/workspace.ts'

/**
 * Select the workspace modules whose code changed between a base revision and
 * a head (or the working tree), then run only their Vitest suites. Version-only
 * manifest and lockfile edits are ignored so a release bump does not retest
 * every plugin. Shared root configuration still selects the full suite.
 */

const SETUP_TESTS = [
  'scripts/test/dogfood.test.ts',
  'scripts/test/fragments.test.ts',
  'scripts/test/generate.test.ts',
  'scripts/test/install-bundles.test.ts',
  'scripts/test/installer-codex-effort.test.ts',
  'scripts/test/manifest.test.ts',
  'scripts/test/setup-release.test.ts',
  'scripts/test/setup-vendored-import.test.ts',
  'scripts/test/validate-composition-defaults.test.ts',
  'scripts/test/validate-installer.test.ts',
] as const

const DOC_PATHS = /^(?:release-notes\/|openspec\/|\.dsh\/design\/|README\.md$|AGENTS\.md$|LICENSE$)/
/** Tracked profile selections are runtime data written by plugin-selection-sync, never executable inputs. */
const PROFILE_SNAPSHOT = /^profiles\/[^/]+\.plugins\.json$/u
const PLUGIN_PACKAGE = /^packages\/(plugin-[^/]+)\/(.+)$/u
const SHARED_ROOT =
  /^(?:pnpm-workspace\.yaml|biome\.json|tsconfig[^/]*\.json|vitest\.config\.[^/]+|\.githooks\/|\.github\/(?!workflows\/))/

export interface AffectedSelection {
  readonly full: boolean
  readonly setup: boolean
  readonly packages: readonly string[]
  readonly tests: readonly string[]
  readonly changed: readonly string[]
  readonly ignored: readonly string[]
}

export type FileReader = (path: string) => string | undefined

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function parseManifest(text: string | undefined): Record<string, unknown> | undefined {
  if (text === undefined) return undefined
  try {
    const parsed: unknown = JSON.parse(text)
    return isRecord(parsed) ? parsed : undefined
  } catch {
    return undefined
  }
}

function normalizeVersion(value: unknown, oldVersion: string, newVersion: string): unknown {
  if (Array.isArray(value)) {
    return value.map((entry) => normalizeVersion(entry, oldVersion, newVersion))
  }
  if (isRecord(value)) {
    const normalized: Record<string, unknown> = {}
    for (const key of Object.keys(value).sort()) {
      const entry = value[key]
      normalized[key] =
        key === 'version' && typeof entry === 'string'
          ? '$VERSION'
          : normalizeVersion(entry, oldVersion, newVersion)
    }
    return normalized
  }
  if (typeof value === 'string') {
    if (
      (oldVersion !== '' && value === oldVersion) ||
      (newVersion !== '' && value === newVersion)
    ) {
      return '$VERSION'
    }
  }
  return value
}

/** Whether a manifest or lockfile change is only the shared release version bump. */
export function isVersionOnlyChange(
  path: string,
  oldText: string | undefined,
  newText: string | undefined,
  oldVersion: string,
  newVersion: string,
): boolean {
  if (oldText === undefined || newText === undefined) return false
  if (path === 'pnpm-lock.yaml') {
    const normalizeLockVersion = (text: string, version: string): string => {
      if (version === '') return text
      const escaped = version.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')
      return text.replace(new RegExp(`(^|[\\s:])${escaped}(?=$|[\\s'"])`, 'gmu'), '$1$VERSION')
    }
    const oldNormalized = normalizeLockVersion(oldText, oldVersion)
    const newNormalized = normalizeLockVersion(newText, newVersion)
    return oldNormalized === newNormalized
  }
  if (!path.endsWith('package.json')) return false
  const oldManifest = parseManifest(oldText)
  const newManifest = parseManifest(newText)
  if (oldManifest === undefined || newManifest === undefined) return false
  return (
    JSON.stringify(normalizeVersion(oldManifest, oldVersion, newVersion)) ===
    JSON.stringify(normalizeVersion(newManifest, oldVersion, newVersion))
  )
}

function reverseDependents(root: string): Map<string, Set<string>> {
  const directoryNames = readdirSync(join(root, 'packages'), { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && entry.name !== 'setup')
    .map((entry) => entry.name)
  const byName = new Map<string, string>()
  const manifests = new Map<string, Record<string, unknown>>()
  for (const name of directoryNames) {
    const manifest = parseManifest(readFile10(join(root, 'packages', name, 'package.json')))
    if (manifest === undefined || typeof manifest.name !== 'string') continue
    byName.set(manifest.name, `packages/${name}`)
    manifests.set(`packages/${name}`, manifest)
  }
  const dependents = new Map<string, Set<string>>()
  for (const [directory, manifest] of manifests) {
    for (const section of [
      'dependencies',
      'devDependencies',
      'peerDependencies',
      'optionalDependencies',
    ]) {
      const deps = manifest[section]
      if (!isRecord(deps)) continue
      for (const dependency of Object.keys(deps)) {
        const target = byName.get(dependency)
        if (target === undefined) continue
        const list = dependents.get(target) ?? new Set<string>()
        list.add(directory)
        dependents.set(target, list)
      }
    }
  }
  return dependents
}

function readFile10(path: string): string | undefined {
  try {
    return readFileSync(path, 'utf8')
  } catch {
    return undefined
  }
}

/** Classify changed paths into affected packages and their runnable test paths. */
export function selectAffected(
  root: string,
  changedPaths: readonly string[],
  readOld: FileReader,
  readNew: FileReader,
): AffectedSelection {
  const oldVersion = parseManifest(readOld('package.json'))?.version
  const newVersion = parseManifest(readNew('package.json'))?.version
  const oldRootVersion = typeof oldVersion === 'string' ? oldVersion : ''
  const newRootVersion = typeof newVersion === 'string' ? newVersion : ''
  const changed = changedPaths.map((path) => path.replaceAll('\\', '/'))
  const packages = new Set<string>()
  const scriptTests = new Set<string>()
  const ignored: string[] = []
  let full = false
  let setup = false

  for (const path of changed) {
    const oldText = readOld(path)
    const newText = readNew(path)
    if (path.startsWith('packages/setup/node_modules/')) {
      ignored.push(path)
      continue
    }
    if (
      (path === 'package.json' ||
        path === 'pnpm-lock.yaml' ||
        /^packages\/[^/]+\/package\.json$/u.test(path)) &&
      isVersionOnlyChange(path, oldText, newText, oldRootVersion, newRootVersion)
    ) {
      ignored.push(path)
      continue
    }
    if (path === 'package.json') {
      const oldManifest = parseManifest(oldText)
      const newManifest = parseManifest(newText)
      if (oldManifest !== undefined && newManifest !== undefined) {
        const oldNormalized = normalizeVersion(
          oldManifest,
          oldRootVersion,
          newRootVersion,
        ) as Record<string, unknown>
        const newNormalized = normalizeVersion(
          newManifest,
          oldRootVersion,
          newRootVersion,
        ) as Record<string, unknown>
        delete oldNormalized.scripts
        delete newNormalized.scripts
        if (JSON.stringify(oldNormalized) === JSON.stringify(newNormalized)) {
          scriptTests.add('scripts/test')
          continue
        }
      }
      full = true
      continue
    }
    if (path === 'pnpm-lock.yaml') {
      full = true
      continue
    }
    if (DOC_PATHS.test(path) || PROFILE_SNAPSHOT.test(path)) continue
    if (path.startsWith('packages/')) {
      const plugin = PLUGIN_PACKAGE.exec(path)
      if (plugin !== null) {
        const packageDir = `packages/${plugin[1]}`
        const relative = plugin[2] ?? ''
        packages.add(packageDir)
        if (
          relative === 'package.json' ||
          relative === 'cordis.fragment.yml' ||
          relative === 'cordis.patch.yml' ||
          relative === 'icon.svg' ||
          relative.startsWith('locale/')
        ) {
          setup = true
        }
        continue
      }
      if (path.startsWith('packages/setup/')) {
        setup = true
        continue
      }
      const other = /^packages\/([^/]+)\//u.exec(path)
      if (other?.[1] !== undefined) {
        packages.add(`packages/${other[1]}`)
        continue
      }
      full = true
      continue
    }
    if (path.startsWith('scripts/')) {
      if (path.startsWith('scripts/test/') && path.endsWith('.test.ts')) {
        scriptTests.add(path)
      } else {
        scriptTests.add('scripts/test')
      }
      continue
    }
    if (path.startsWith('.github/workflows/')) {
      scriptTests.add('scripts/test/release-workflow.test.ts')
      continue
    }
    if (path === 'install.ps1' || path === 'dsh.json') {
      setup = true
      for (const test of SETUP_TESTS) scriptTests.add(test)
      continue
    }
    if (SHARED_ROOT.test(path)) {
      full = true
      continue
    }
    full = true
  }

  if (!full) {
    const dependents = reverseDependents(root)
    const queue = [...packages]
    while (queue.length > 0) {
      const current = queue.pop()
      if (current === undefined) continue
      for (const dependent of dependents.get(current) ?? []) {
        if (packages.has(dependent)) continue
        packages.add(dependent)
        queue.push(dependent)
      }
    }
    if (setup) for (const test of SETUP_TESTS) scriptTests.add(test)
  }

  const tests = new Set<string>()
  if (!full) {
    for (const packageDir of packages) {
      const testDir = join(root, packageDir, 'test')
      if (existsSync(testDir) && statSync(testDir).isDirectory()) {
        tests.add(`${packageDir}/test`)
      }
    }
    for (const test of scriptTests) {
      if (existsSync(join(root, test))) tests.add(test)
    }
    if (tests.has('scripts/test')) {
      for (const test of [...tests]) {
        if (test.startsWith('scripts/test/')) tests.delete(test)
      }
    }
  }

  return {
    full,
    setup: setup || full,
    packages: [...packages].sort(),
    tests: full ? [] : [...tests].sort(),
    changed,
    ignored,
  }
}

function git(args: readonly string[]): string {
  return execFileSync('git', [...args], {
    cwd: rootDir,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  })
}

function gitFile(ref: string, path: string): string | undefined {
  try {
    return execFileSync('git', ['show', `${ref}:${path}`], {
      cwd: rootDir,
      encoding: 'utf8',
      maxBuffer: 64 * 1024 * 1024,
      stdio: ['ignore', 'pipe', 'ignore'],
    })
  } catch {
    return undefined
  }
}

function workingFile(path: string): string | undefined {
  return readFile10(join(rootDir, path))
}

function defaultBase(): string | undefined {
  for (const ref of ['origin/main', 'HEAD']) {
    try {
      git(['rev-parse', '--verify', '--quiet', `${ref}^{commit}`])
      return ref
    } catch {
      // Try the next available baseline.
    }
  }
  return undefined
}

function diffPaths(base: string, head: string | undefined): string[] {
  const args = ['diff', '--name-only', '--diff-filter=ACMRD', base]
  if (head !== undefined) args.push(head)
  const tracked = git(args)
    .split(/\r?\n/u)
    .map((line) => line.trim())
    .filter((line) => line !== '')
  const untracked =
    head === undefined
      ? git(['ls-files', '--others', '--exclude-standard'])
          .split(/\r?\n/u)
          .map((line) => line.trim())
          .filter((line) => line !== '')
      : []
  return [...new Set([...tracked, ...untracked])]
}

function isZeroRevision(value: string): boolean {
  return /^0+$/u.test(value)
}

function runVitest(selection: AffectedSelection): void {
  if (!selection.full && selection.tests.length === 0) {
    console.log('affected-tests: no affected module tests')
    return
  }
  const args = ['exec', 'vitest', 'run', ...(selection.full ? [] : selection.tests)]
  console.log(
    selection.full
      ? 'affected-tests: shared inputs changed; running the full suite'
      : `affected-tests: ${selection.packages.join(', ')} -> ${selection.tests.join(', ')}`,
  )
  execFileSync('pnpm', args, {
    cwd: rootDir,
    stdio: 'inherit',
    shell: process.platform === 'win32',
  })
}

function main(): void {
  const argv = process.argv.slice(2)
  let baseOption: string | undefined
  let head: string | undefined
  let all = false
  let githubOutput = false
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index]
    if (arg === '--all') all = true
    else if (arg === '--github-output') githubOutput = true
    else if (arg === '--base') {
      baseOption = argv[index + 1] ?? ''
      index += 1
    } else if (arg === '--head') {
      head = argv[index + 1] ?? ''
      index += 1
    } else if (arg !== undefined) {
      throw new Error(`unknown argument: ${arg}`)
    }
  }
  const base = baseOption === undefined ? defaultBase() : baseOption
  if (all || base === undefined || base === '' || isZeroRevision(base)) {
    const selection: AffectedSelection = {
      full: true,
      setup: true,
      packages: [],
      tests: [],
      changed: [],
      ignored: [],
    }
    if (!githubOutput) {
      runVitest(selection)
      return
    }
    console.log('affected-tests: no usable base revision; selecting the full suite')
    writeGithubOutput(selection)
    return
  }
  const changed = diffPaths(base, head === '' ? undefined : head)
  const selection = selectAffected(
    rootDir,
    changed,
    (path) => gitFile(base, path),
    (path) => (head === undefined || head === '' ? workingFile(path) : gitFile(head, path)),
  )
  console.log(
    `affected-tests: base=${base}${head === undefined || head === '' ? '' : ` head=${head}`} changed=${String(changed.length)} ignored=${String(selection.ignored.length)} packages=${selection.packages.join(',') || '-'}`,
  )
  if (githubOutput) {
    writeGithubOutput(selection)
    return
  }
  runVitest(selection)
}

function writeGithubOutput(selection: AffectedSelection): void {
  const output = process.env.GITHUB_OUTPUT
  if (output === undefined || output === '') {
    throw new Error('--github-output needs GITHUB_OUTPUT')
  }
  appendFileSync(
    output,
    [
      `full=${String(selection.full)}`,
      `setup=${String(selection.setup)}`,
      `packages=${selection.packages.join(',')}`,
      `tests=${selection.tests.join(',')}`,
      '',
    ].join('\n'),
    'utf8',
  )
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    main()
  } catch (error) {
    console.error(`affected-tests: ${error instanceof Error ? error.message : String(error)}`)
    process.exitCode = 1
  }
}
