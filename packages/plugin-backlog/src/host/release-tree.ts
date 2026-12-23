import { createHash, randomUUID } from 'node:crypto'
import { type Dirent, existsSync, readdirSync, readFileSync, realpathSync, statSync } from 'node:fs'
import { mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import {
  type CommandResult,
  type CommandRunner,
  commandInvocation,
  RELEASE_TIMEOUT_MS,
  withTimeout,
} from './command.js'
import { releaseNotesPath } from './release-notes.js'
import { transformLockfileText, transformManifestText } from './release-version.js'

/**
 * The prepared release tree: one checkout at the planned head, one shared
 * version across every package, the tracked release notes, and nothing else.
 *
 * Preparation runs `release:prepare` on the pinned automation checkout, then
 * accepts only the approved output set. A file outside that set, a deleted
 * output, or an inconsistent package version refuses the tree, so the caller
 * never commits a surprise.
 */

const VERSION = /^\d+\.\d+\.\d+$/u
const SHA = /^[0-9a-f]{40}$/u

/** Cleanup Git reads and restores stay bounded without inheriting a cancelled signal. */
export const RELEASE_CLEANUP_TIMEOUT_MS = 30_000

const VENDOR_PREFIX = 'packages/setup/node_modules/'
const HINDSIGHT_PACKAGE = '@vectorize-io/hindsight-coding-agents'

const MANIFEST_PATH =
  /^(?:package\.json|packages\/[^/]+\/package\.json|packages\/setup\/node_modules\/@dsh-studio\/plugin-[^/]+\/package\.json)$/u

/** Hash one prepared content version; cleanup restores only content still matching its hash. */
export function releaseContentDigest(content: string | Uint8Array): string {
  const hash = createHash('sha256')
  if (typeof content === 'string') hash.update(content, 'utf8')
  else hash.update(content)
  return hash.digest('hex')
}

export interface ReleasePreparationInput {
  readonly root: string
  readonly git: CommandRunner
  readonly runner: CommandRunner
  /** The planned remote head; preparation refuses any other checkout state. */
  readonly head: string
  readonly version: string
  /** The planner-confirmed lower boundary; omitted only by standalone callers. */
  readonly baselineTag?: string
  /** The notes text the Host rendered from verified evidence. */
  readonly notes: string
  readonly signal?: AbortSignal
}

export interface PreparedReleaseTree {
  readonly ok: boolean
  readonly reason?: string
  readonly version: string
  readonly head: string
  readonly notesPath: string
  readonly notesFile: string
  readonly tree?: string
  readonly unexpected: readonly string[]
  /** Digests of approved paths whose content was confirmed as this preparation's own. */
  readonly owned: Readonly<Record<string, string>>
}

/** One `git status --porcelain -z` entry. */
export interface ReleaseOutputEntry {
  readonly status: string
  readonly path: string
}

function firstLine(text: string): string {
  return text.trim().split('\n')[0]?.trim() ?? ''
}

/** Parse a null-terminated status list, keeping the new path of a rename. */
export function parseStatus(text: string): ReleaseOutputEntry[] {
  const tokens = text.split('\u0000')
  const entries: ReleaseOutputEntry[] = []
  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index] ?? ''
    if (token.length < 4 || token[2] !== ' ') continue
    const status = token.slice(0, 2)
    entries.push({ status, path: token.slice(3).replaceAll('\\', '/') })
    // A rename or copy token is followed by its original path.
    if (status.startsWith('R') || status.startsWith('C')) index += 1
  }
  return entries
}

function manifestOf(directory: string): Record<string, unknown> | undefined {
  try {
    const parsed = JSON.parse(readFileSync(join(directory, 'package.json'), 'utf8')) as unknown
    return isRecord(parsed) ? parsed : undefined
  } catch {
    return undefined
  }
}

function stringField(record: Record<string, unknown> | undefined, key: string): string {
  const value = record?.[key]
  return typeof value === 'string' ? value : ''
}

function stringList(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((entry): entry is string => typeof entry === 'string')
    : []
}

function globToRegExp(pattern: string): RegExp {
  const escaped = pattern.replace(/[.+^${}()|[\]\\]/g, '\\$&').replaceAll('*', '.*')
  return new RegExp(`^${escaped}$`)
}

function walkFiles(directory: string, prefix = ''): string[] {
  const found: string[] = []
  let entries: Dirent[]
  try {
    entries = readdirSync(directory, { withFileTypes: true })
  } catch {
    return found
  }
  for (const entry of entries) {
    const relative = prefix === '' ? entry.name : `${prefix}/${entry.name}`
    if (entry.isDirectory()) found.push(...walkFiles(join(directory, entry.name), relative))
    else if (entry.isFile()) found.push(relative)
  }
  return found
}

/** Files of one installed dependency package, without descending into nested node_modules. */
function packageFiles(directory: string, prefix = ''): string[] {
  const found: string[] = []
  let entries: Dirent[]
  try {
    entries = readdirSync(directory, { withFileTypes: true })
  } catch {
    return found
  }
  for (const entry of entries) {
    if (entry.name === 'node_modules') continue
    const relative = prefix === '' ? entry.name : `${prefix}/${entry.name}`
    if (entry.isDirectory()) found.push(...packageFiles(join(directory, entry.name), relative))
    else if (entry.isFile()) found.push(relative)
  }
  return found
}

function registryInstalled(name: string): boolean {
  return (
    name.startsWith('@openai/') ||
    name.startsWith('@modelcontextprotocol/') ||
    name === HINDSIGHT_PACKAGE
  )
}

interface RuntimeDependencyOutputs {
  /** Every file `pnpm gen` would write from the installed runtime dependency packages. */
  readonly paths: ReadonlySet<string>
  /** The digest each generated file must carry to be confirmed as this preparation's own. */
  readonly digests: ReadonlyMap<string, string>
}

interface RuntimePlugin {
  readonly dir: string
  readonly manifest: Record<string, unknown>
}

/** Plugin packages as the generator selects them, from the current working tree. */
function workingRuntimePlugins(root: string): RuntimePlugin[] {
  const packagesRoot = join(root, 'packages')
  let entries: Dirent[] = []
  try {
    entries = readdirSync(packagesRoot, { withFileTypes: true })
  } catch {
    entries = []
  }
  const plugins: RuntimePlugin[] = []
  for (const entry of entries
    .filter((candidate) => candidate.isDirectory() && candidate.name !== 'setup')
    .sort((left, right) => left.name.localeCompare(right.name))) {
    const dir = join(packagesRoot, entry.name)
    const manifest = manifestOf(dir)
    if (manifest === undefined) continue
    const dsh = manifest.dsh
    if (!isRecord(dsh) || dsh.bundle === undefined) continue
    plugins.push({ dir, manifest })
  }
  return plugins
}

/**
 * Derive the vendored runtime dependency outputs from the same installed
 * packages, plugin selection, and dependency traversal that
 * `scripts/lib/generate.ts` composes. The setup manifest never adds dependencies:
 * the generator hoists them from plugin packages only, so a foreign dependency
 * in `packages/setup/package.json` cannot expand the owned file set.
 */
function runtimeDependencyOutputs(
  root: string,
  plugins: readonly RuntimePlugin[] = workingRuntimePlugins(root),
): RuntimeDependencyOutputs {
  const resolved = new Map<string, string>()
  const store = join(root, 'node_modules', '.pnpm')
  const storeCandidates = (name: string): string[] => {
    try {
      if (!statSync(store).isDirectory()) return []
      const prefix = `${name.replace('/', '+')}@`
      return readdirSync(store)
        .filter((entry) => entry.startsWith(prefix))
        .map((entry) => join(store, entry, 'node_modules', name))
    } catch {
      return []
    }
  }
  const add = (name: string, candidates: readonly string[]): void => {
    if (resolved.has(name) || registryInstalled(name)) return
    let directory: string | undefined
    for (const candidate of [...candidates, ...storeCandidates(name)]) {
      try {
        if (statSync(candidate).isDirectory()) {
          directory = realpathSync(candidate)
          break
        }
      } catch {
        // A missing candidate falls through to the next install location.
      }
    }
    if (directory === undefined) return
    resolved.set(name, directory)
    const manifest = manifestOf(directory)
    if (!isRecord(manifest?.dependencies)) return
    for (const child of Object.keys(manifest.dependencies)) {
      if (registryInstalled(child)) continue
      add(child, [
        join(dirname(directory), child),
        join(directory, 'node_modules', child),
        join(root, 'node_modules', child),
      ])
    }
  }
  for (const pkg of plugins) {
    if (!isRecord(pkg.manifest.dependencies)) continue
    for (const name of Object.keys(pkg.manifest.dependencies)) {
      add(name, [join(pkg.dir, 'node_modules', name), join(root, 'node_modules', name)])
    }
  }
  const paths = new Set<string>()
  const digests = new Map<string, string>()
  for (const [name, directory] of [...resolved].sort(([left], [right]) =>
    left.localeCompare(right),
  )) {
    for (const relative of packageFiles(directory)) {
      const path = `${VENDOR_PREFIX}${name}/${relative}`
      try {
        const digest = releaseContentDigest(readFileSync(join(directory, ...relative.split('/'))))
        paths.add(path)
        digests.set(path, digest)
      } catch {
        // An unreadable dependency file is not approved for generation.
      }
    }
  }
  return { paths, digests }
}

function manifestLibEntries(manifest: Record<string, unknown> | undefined): string[] {
  const entries = new Set<string>()
  for (const key of ['main', 'types']) {
    const value = stringField(manifest, key).replaceAll('\\', '/').replace(/^\.\//u, '')
    if (value !== '') entries.add(value)
  }
  for (const pattern of stringList(manifest?.files)) {
    if (pattern.startsWith('lib/') && !pattern.includes('*')) {
      entries.add(pattern.replace(/^\.\//u, ''))
    }
  }
  return [...entries]
}

/** The actual TypeScript build outputs of one plugin package, from its sources or manifest. */
function packageLibOutputs(
  packageDir: string,
  packageRelative: string,
  manifest: Record<string, unknown> | undefined,
): Set<string> {
  const outputs = new Set<string>()
  const sourceRoot = join(packageDir, 'src', 'host')
  if (existsSync(sourceRoot) && statSync(sourceRoot).isDirectory()) {
    for (const relative of walkFiles(sourceRoot)) {
      // tsconfig compiles src/host/**/*.ts; declaration sources emit no JavaScript or declarations.
      if (!relative.endsWith('.ts') || relative.endsWith('.d.ts')) continue
      const base = relative.slice(0, -'.ts'.length)
      outputs.add(`${packageRelative}/lib/${base}.js`)
      outputs.add(`${packageRelative}/lib/${base}.d.ts`)
    }
  } else {
    for (const entry of manifestLibEntries(manifest)) {
      outputs.add(`${packageRelative}/${entry}`)
    }
  }
  const dsh = isRecord(manifest?.dsh) ? manifest.dsh : undefined
  if (dsh !== undefined && isRecord(dsh.client)) {
    outputs.add(`${packageRelative}/lib/client.js`)
  }
  return outputs
}

function approvedReleasePaths(root: string, version: string): Set<string> {
  const allowed = new Set<string>([releaseNotesPath(version), 'package.json', 'pnpm-lock.yaml'])
  const packagesRoot = join(root, 'packages')
  let packageEntries: Array<{ readonly name: string; readonly dir: string }> = []
  try {
    packageEntries = readdirSync(packagesRoot, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => ({ name: entry.name, dir: join(packagesRoot, entry.name) }))
  } catch {
    packageEntries = []
  }
  for (const pkg of packageEntries) {
    allowed.add(`packages/${pkg.name}/package.json`)
    allowed.add(`packages/${pkg.name}/cordis.patch.yml`)
    if (!pkg.name.startsWith('plugin-') || pkg.name === 'plugin-codex-subagent') continue
    const packageRelative = `packages/${pkg.name}`
    for (const output of packageLibOutputs(pkg.dir, packageRelative, manifestOf(pkg.dir))) {
      allowed.add(output)
    }
  }
  for (const pkg of packageEntries) {
    if (!pkg.name.startsWith('plugin-')) continue
    const manifest = manifestOf(pkg.dir)
    const packageName = stringField(manifest, 'name')
    if (packageName === '') continue
    const vendorRoot = `${VENDOR_PREFIX}${packageName}`
    allowed.add(`${vendorRoot}/package.json`)
    allowed.add(`${vendorRoot}/cordis.patch.yml`)
    const packageRelative = `packages/${pkg.name}`
    const libEntries = new Map<string, string>()
    for (const output of packageLibOutputs(pkg.dir, packageRelative, manifest)) {
      const relative = output.slice(packageRelative.length + 1)
      if (relative.startsWith('lib/')) libEntries.set(relative, output)
    }
    for (const pattern of stringList(manifest?.files)) {
      if (pattern.includes('node_modules')) continue
      if (pattern === 'package.json' || pattern === 'cordis.patch.yml') continue
      if (pattern.startsWith('lib/')) {
        if (!pattern.includes('*')) {
          if (libEntries.has(pattern)) allowed.add(`${vendorRoot}/${pattern}`)
          continue
        }
        const slash = pattern.lastIndexOf('/')
        const directory = pattern.slice(0, slash)
        const matcher = globToRegExp(pattern.slice(slash + 1))
        for (const relative of libEntries.keys()) {
          const relSlash = relative.lastIndexOf('/')
          if (
            relative.slice(0, relSlash) === directory &&
            matcher.test(relative.slice(relSlash + 1))
          ) {
            allowed.add(`${vendorRoot}/${relative}`)
          }
        }
        continue
      }
      if (!pattern.includes('*')) {
        allowed.add(`${vendorRoot}/${pattern.replace(/^\.\//u, '')}`)
        continue
      }
      const slash = pattern.lastIndexOf('/')
      const directory = slash === -1 ? '.' : pattern.slice(0, slash)
      const matcher = globToRegExp(pattern.slice(slash + 1))
      let names: string[] = []
      try {
        names = readdirSync(join(pkg.dir, directory))
      } catch {
        names = []
      }
      for (const name of names) {
        if (!matcher.test(name)) continue
        const relative = directory === '.' ? name : `${directory}/${name}`
        allowed.add(`${vendorRoot}/${relative}`)
      }
    }
  }
  return allowed
}

/** Whether one changed path belongs to the approved release output set. */
function approvedOutputsFor(
  allowed: ReadonlySet<string>,
  runtime: RuntimeDependencyOutputs,
): (path: string) => boolean {
  return (path) =>
    allowed.has(path) ||
    /^packages\/[^/]+\/(?:package\.json|cordis\.patch\.yml)$/u.test(path) ||
    runtime.paths.has(path)
}

export function approvedReleaseOutputs(
  version: string,
  root: string = process.cwd(),
): (path: string) => boolean {
  return approvedOutputsFor(approvedReleasePaths(root, version), runtimeDependencyOutputs(root))
}

function outputProblems(
  entries: readonly ReleaseOutputEntry[],
  approved: (path: string) => boolean,
): string[] {
  const problems: string[] = []
  for (const entry of entries) {
    const change = entry.status.trim()
    if (!approved(entry.path)) {
      problems.push(`${entry.path} (${change}) is outside the approved release output set`)
      continue
    }
    if (entry.status.includes('D') || entry.status.includes('R')) {
      problems.push(`${entry.path} (${change}) would remove a release output`)
    }
  }
  return problems
}

/** Every path the prepared tree may not contain, with the change it would carry. */
export function releaseOutputProblems(
  entries: readonly ReleaseOutputEntry[],
  version: string,
  root: string = process.cwd(),
): string[] {
  return outputProblems(entries, approvedReleaseOutputs(version, root))
}

interface PackageVersion {
  readonly path: string
  readonly version: string | undefined
}

/** Every package manifest of the checkout, with the version it carries. */
async function packageVersions(root: string): Promise<PackageVersion[]> {
  const files = ['package.json']
  const listed = await readdir(join(root, 'packages'), { withFileTypes: true }).catch(() => [])
  for (const entry of listed) {
    if (!entry.isDirectory()) continue
    const path = `packages/${entry.name}/package.json`
    if (existsSync(join(root, path))) files.push(path)
  }
  const versions: PackageVersion[] = []
  for (const path of files) {
    try {
      const parsed = JSON.parse(await readFile(join(root, path), 'utf8')) as unknown
      const version =
        typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)
          ? (parsed as { version?: unknown }).version
          : undefined
      versions.push({ path, version: typeof version === 'string' ? version : undefined })
    } catch {
      versions.push({ path, version: undefined })
    }
  }
  return versions
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

interface PlannedManifest {
  readonly path: string
  readonly manifest: Record<string, unknown>
}

type PlannedManifests =
  | { readonly ok: true; readonly entries: readonly PlannedManifest[] }
  | { readonly ok: false; readonly problem: string }

/** Every tracked manifest at H, read before preparation can mutate the tree. */
async function plannedManifests(
  input: { readonly git: CommandRunner; readonly head: string },
  options: { readonly cwd: string; readonly signal?: AbortSignal },
): Promise<PlannedManifests> {
  const listed = await input.git.run(
    'git',
    ['ls-tree', '-r', '-z', '--name-only', input.head, '--', 'package.json', 'packages'],
    options,
  )
  if (listed.exitCode !== 0) {
    return {
      ok: false,
      problem: `the tracked manifests at ${input.head} could not be listed: ${firstLine(listed.stderr)}`,
    }
  }
  const paths = listed.stdout
    .split('\0')
    .filter((path) => /^(?:package\.json|packages\/[^/]+\/package\.json)$/u.test(path))
  const entries: PlannedManifest[] = []
  for (const path of paths) {
    const shown = await input.git.run('git', ['show', `${input.head}:${path}`], options)
    if (shown.exitCode !== 0) {
      return {
        ok: false,
        problem: `the manifest ${path} at ${input.head} could not be read: ${firstLine(shown.stderr)}`,
      }
    }
    let parsed: unknown
    try {
      parsed = JSON.parse(shown.stdout)
    } catch {
      return { ok: false, problem: `the manifest ${path} at ${input.head} is not valid JSON` }
    }
    if (!isRecord(parsed)) {
      return { ok: false, problem: `the manifest ${path} at ${input.head} is not an object` }
    }
    if (path !== 'package.json' && (typeof parsed.name !== 'string' || parsed.name.length === 0)) {
      return { ok: false, problem: `the manifest ${path} at ${input.head} has no package name` }
    }
    entries.push({ path, manifest: parsed })
  }
  return { ok: true, entries }
}

/** The confirmed workspace package names from H. */
function plannedWorkspacePackageNames(manifests: readonly PlannedManifest[]): ReadonlySet<string> {
  const names = new Set<string>()
  for (const { path, manifest } of manifests) {
    const match = /^packages\/([^/]+)\/package\.json$/u.exec(path)
    if (match?.[1] === undefined || match[1] === 'setup') continue
    if (typeof manifest.name === 'string') names.add(manifest.name)
  }
  return names
}

/** Plugin manifests of the planned head H, selected as the generator selects packages. */
function plannedRuntimePlugins(
  root: string,
  manifests: readonly PlannedManifest[],
): RuntimePlugin[] {
  const packagesRoot = join(root, 'packages')
  const plugins: RuntimePlugin[] = []
  for (const { path, manifest } of manifests) {
    const match = /^packages\/([^/]+)\/package\.json$/u.exec(path)
    if (match?.[1] === undefined || match[1] === 'setup') continue
    const dsh = manifest.dsh
    if (!isRecord(dsh) || dsh.bundle === undefined) continue
    plugins.push({ dir: join(packagesRoot, match[1]), manifest })
  }
  return plugins.sort((left, right) => left.dir.localeCompare(right.dir))
}

type ExpectedText =
  | { readonly ok: true; readonly text: string }
  | { readonly ok: false; readonly problem: string }

async function expectedManifestText(
  input: { readonly git: CommandRunner; readonly head: string },
  path: string,
  workspaceNames: ReadonlySet<string>,
  options: { readonly cwd: string; readonly signal?: AbortSignal; readonly timeoutMs?: number },
  version: string,
): Promise<ExpectedText> {
  const base = await input.git.run('git', ['show', `${input.head}:${path}`], options)
  if (base.exitCode !== 0) {
    return {
      ok: false,
      problem: `the manifest ${path} at ${input.head} could not be read: ${firstLine(base.stderr)}`,
    }
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(base.stdout)
  } catch {
    return { ok: false, problem: `the manifest ${path} at ${input.head} is not valid JSON` }
  }
  if (!isRecord(parsed)) {
    return { ok: false, problem: `the manifest ${path} at ${input.head} is not an object` }
  }
  return { ok: true, text: transformManifestText(base.stdout, version, workspaceNames) }
}

async function expectedLockfileText(
  input: { readonly git: CommandRunner; readonly head: string },
  workspaceNames: ReadonlySet<string>,
  options: { readonly cwd: string; readonly signal?: AbortSignal; readonly timeoutMs?: number },
  version: string,
): Promise<ExpectedText> {
  const base = await input.git.run('git', ['show', `${input.head}:pnpm-lock.yaml`], options)
  if (base.exitCode !== 0) {
    return {
      ok: false,
      problem: `the lockfile pnpm-lock.yaml at ${input.head} could not be read: ${firstLine(base.stderr)}`,
    }
  }
  try {
    return { ok: true, text: transformLockfileText(base.stdout, version, workspaceNames) }
  } catch (error) {
    return {
      ok: false,
      problem: `the lockfile pnpm-lock.yaml at ${input.head} could not be transformed: ${error instanceof Error ? error.message : String(error)}`,
    }
  }
}

/** Check every changed handwritten manifest differs from H only by version and exact workspace refs. */
async function manifestChangeProblem(
  input: ReleasePreparationInput,
  entries: readonly ReleaseOutputEntry[],
  workspaceNames: ReadonlySet<string>,
  options: { readonly cwd: string; readonly signal?: AbortSignal; readonly timeoutMs?: number },
  version: string,
): Promise<string | undefined> {
  const changed = entries.map((entry) => entry.path).filter((path) => MANIFEST_PATH.test(path))
  if (changed.length === 0) return undefined
  for (const path of changed) {
    const expected = await expectedManifestText(input, path, workspaceNames, options, version)
    if (!expected.ok) return expected.problem
    const current = await readFile(join(input.root, path), 'utf8')
    if (current !== expected.text) {
      return `the manifest ${path} carries changes beyond its version and workspace dependency references`
    }
  }
  return undefined
}

/**
 * Capture content this preparation can prove as its own from H and the selected
 * version: notes must match what the Host wrote, and manifests and the lockfile
 * must match their exact version transforms of H. Generated outputs without an
 * independent expectation from H are never claimed from post-prepare bytes.
 */
async function captureOwnedContent(input: {
  readonly root: string
  readonly git: CommandRunner
  readonly head: string
  readonly workspaceNames: ReadonlySet<string>
  readonly version: string
  readonly notesPath: string
  readonly notesText: string | undefined
  readonly entries: readonly ReleaseOutputEntry[]
  readonly options: {
    readonly cwd: string
    readonly signal?: AbortSignal
    readonly timeoutMs?: number
  }
  readonly approved: (path: string) => boolean
  readonly runtime: RuntimeDependencyOutputs
}): Promise<Record<string, string>> {
  const { approved, runtime, workspaceNames } = input
  const owned: Record<string, string> = {}
  for (const entry of input.entries) {
    if (entry.status.includes('D') || entry.status.includes('R')) continue
    const path = entry.path
    if (path !== input.notesPath && !approved(path)) continue
    let content: Buffer
    try {
      content = await readFile(join(input.root, ...path.split('/')))
    } catch {
      continue
    }
    if (path === input.notesPath) {
      if (input.notesText !== undefined && content.toString('utf8') === input.notesText) {
        owned[path] = releaseContentDigest(content)
      }
      continue
    }
    if (MANIFEST_PATH.test(path)) {
      const expected = await expectedManifestText(
        input,
        path,
        workspaceNames,
        input.options,
        input.version,
      )
      if (expected.ok && content.toString('utf8') === expected.text) {
        owned[path] = releaseContentDigest(content)
      }
      continue
    }
    if (path === 'pnpm-lock.yaml') {
      const expected = await expectedLockfileText(
        input,
        workspaceNames,
        input.options,
        input.version,
      )
      if (expected.ok && content.toString('utf8') === expected.text) {
        owned[path] = releaseContentDigest(content)
      }
      continue
    }
    if (runtime.digests.has(path)) {
      const expected = runtime.digests.get(path)
      if (expected !== undefined && releaseContentDigest(content) === expected) {
        owned[path] = releaseContentDigest(content)
      }
    }
    // Generated patches and build outputs have no independent version expectation from H.
  }
  return owned
}

/** Compute the exact tree of the prepared worktree against `head` without touching the real index. */
export async function preparedTreeSha(input: {
  readonly root: string
  readonly git: CommandRunner
  readonly head: string
  readonly paths: readonly string[]
  readonly signal?: AbortSignal
}): Promise<string | undefined> {
  const indexFile = join(tmpdir(), `dsh-release-index-${randomUUID()}`)
  const env = { ...process.env, GIT_INDEX_FILE: indexFile }
  const options = {
    cwd: input.root,
    env,
    ...(input.signal === undefined ? {} : { signal: input.signal }),
  }
  try {
    const readTree = await input.git.run('git', ['read-tree', input.head], options)
    if (readTree.exitCode !== 0) return undefined
    if (input.paths.length > 0) {
      const added = await input.git.run('git', ['add', '--', ...input.paths], options)
      if (added.exitCode !== 0) return undefined
    }
    const written = await input.git.run('git', ['write-tree'], options)
    if (written.exitCode !== 0) return undefined
    const tree = written.stdout.trim()
    return SHA.test(tree) ? tree : undefined
  } finally {
    await rm(indexFile, { force: true }).catch(() => undefined)
  }
}

function failed(
  input: ReleasePreparationInput,
  notesPath: string,
  reason: string,
  unexpected: readonly string[] = [],
  owned: Readonly<Record<string, string>> = {},
): PreparedReleaseTree {
  return {
    ok: false,
    reason,
    version: input.version,
    head: input.head,
    notesPath,
    notesFile: notesPath === '' ? '' : join(input.root, notesPath),
    unexpected,
    owned,
  }
}

/**
 * Prepare the release tree on the pinned automation checkout.
 *
 * The caller holds the checkout lock: this function mutates HEAD's working
 * tree, never the owner's checkout.
 */
export async function prepareReleaseTree(
  input: ReleasePreparationInput,
): Promise<PreparedReleaseTree> {
  const version = input.version.trim()
  const runner = withTimeout(input.runner, RELEASE_TIMEOUT_MS)
  const options = {
    cwd: input.root,
    ...(input.signal === undefined ? {} : { signal: input.signal }),
  }
  const cleanupOptions = { cwd: input.root, timeoutMs: RELEASE_CLEANUP_TIMEOUT_MS }
  if (!VERSION.test(version)) {
    return failed(input, '', `"${version}" is not a stable X.Y.Z version`)
  }
  const notesPath = releaseNotesPath(version)
  if (input.notes.trim() === '') {
    return failed(input, notesPath, 'the release notes are empty')
  }
  if (!SHA.test(input.head)) {
    return failed(input, notesPath, `"${input.head}" is not a commit`)
  }
  if (input.baselineTag !== undefined && !/^v\d+\.\d+\.\d+$/u.test(input.baselineTag)) {
    return failed(input, notesPath, `"${input.baselineTag}" is not a stable release tag`)
  }
  const head = await input.git.run('git', ['rev-parse', 'HEAD'], options)
  if (head.exitCode !== 0) {
    return failed(
      input,
      notesPath,
      `the checkout head could not be read: ${firstLine(head.stderr)}`,
    )
  }
  if (head.stdout.trim() !== input.head) {
    return failed(
      input,
      notesPath,
      `the checkout is at ${head.stdout.trim()}, not the planned release head ${input.head}; fetch and replan`,
    )
  }
  const clean = await input.git.run('git', ['status', '--porcelain'], options)
  if (clean.exitCode !== 0) {
    return failed(
      input,
      notesPath,
      `the checkout status could not be read: ${firstLine(clean.stderr)}`,
    )
  }
  if (clean.stdout.trim() !== '') {
    return failed(
      input,
      notesPath,
      'the automation checkout has uncommitted changes; release preparation needs a clean checkout',
    )
  }
  const manifests = await plannedManifests(input, options)
  if (!manifests.ok) return failed(input, notesPath, manifests.problem)
  const workspaceNames = plannedWorkspacePackageNames(manifests.entries)

  if (!existsSync(join(input.root, 'node_modules'))) {
    const install = commandInvocation('pnpm', ['install', '--frozen-lockfile'])
    const installed = await runner.run(install.command, install.args, options)
    if (installed.exitCode !== 0) {
      return failed(
        input,
        notesPath,
        `the fresh checkout dependencies could not be installed: ${firstLine(installed.stderr)}`,
      )
    }
  }
  const plannedPlugins = plannedRuntimePlugins(input.root, manifests.entries)
  const runtime = runtimeDependencyOutputs(input.root, plannedPlugins)
  const approved = approvedOutputsFor(approvedReleasePaths(input.root, version), runtime)
  const ownedAfterFailure = async (
    notesText: string | undefined,
  ): Promise<Record<string, string>> => {
    const status = await input.git
      .run('git', ['status', '--porcelain', '-z'], cleanupOptions)
      .catch(() => undefined)
    if (status === undefined || status.exitCode !== 0) return {}
    return captureOwnedContent({
      root: input.root,
      git: input.git,
      head: input.head,
      workspaceNames,
      version,
      notesPath,
      notesText,
      entries: parseStatus(status.stdout),
      options: cleanupOptions,
      approved,
      runtime,
    })
  }
  let prepared: CommandResult
  try {
    prepared = await runner.run(
      process.execPath,
      [
        join(input.root, 'scripts', 'release-prepare.ts'),
        '--version',
        version,
        ...(input.baselineTag === undefined ? [] : ['--from', input.baselineTag]),
      ],
      options,
    )
  } catch (error) {
    return failed(
      input,
      notesPath,
      `release:prepare failed: ${error instanceof Error ? error.message : String(error)}`,
      [],
      await ownedAfterFailure(undefined),
    )
  }
  if (prepared.exitCode !== 0) {
    return failed(
      input,
      notesPath,
      `release:prepare failed: ${firstLine(prepared.stderr)}`,
      [],
      await ownedAfterFailure(undefined),
    )
  }
  const notesFile = join(input.root, notesPath)
  const notesText = input.notes.endsWith('\n') ? input.notes : `${input.notes}\n`
  try {
    await mkdir(dirname(notesFile), { recursive: true })
    await writeFile(notesFile, notesText, { encoding: 'utf8', flag: 'wx' })
  } catch (error) {
    const code = (error as { readonly code?: unknown }).code
    if (code === 'EEXIST') {
      return failed(
        input,
        notesPath,
        `the release notes file ${notesPath} already exists; refusing to overwrite existing content`,
        [],
        await ownedAfterFailure(undefined),
      )
    }
    return failed(
      input,
      notesPath,
      `the release notes could not be written: ${error instanceof Error ? error.message : String(error)}`,
      [],
      await ownedAfterFailure(undefined),
    )
  }

  const status = await input.git.run('git', ['status', '--porcelain', '-z'], options)
  if (status.exitCode !== 0) {
    return failed(
      input,
      notesPath,
      `the prepared tree could not be inspected: ${firstLine(status.stderr)}`,
      [],
      await ownedAfterFailure(notesText),
    )
  }
  const entries = parseStatus(status.stdout)
  const owned = await captureOwnedContent({
    root: input.root,
    git: input.git,
    head: input.head,
    workspaceNames,
    version,
    notesPath,
    notesText,
    entries,
    options: cleanupOptions,
    approved,
    runtime,
  })
  if (!entries.some((entry) => entry.path === notesPath)) {
    return failed(
      input,
      notesPath,
      'the prepared tree does not carry its release notes file',
      [],
      owned,
    )
  }
  if (owned[notesPath] === undefined) {
    return failed(
      input,
      notesPath,
      `the release notes file ${notesPath} does not match the canonical Host content`,
      [],
      owned,
    )
  }
  for (const entry of entries) {
    if (entry.status.includes('D') || entry.status.includes('R')) continue
    if (runtime.paths.has(entry.path) && owned[entry.path] === undefined) {
      return failed(
        input,
        notesPath,
        `the generated dependency output ${entry.path} does not match the installed dependency content`,
        [],
        owned,
      )
    }
  }
  const mismatched = (await packageVersions(input.root)).filter(
    (entry) => entry.version !== version,
  )
  if (mismatched.length > 0) {
    return failed(
      input,
      notesPath,
      `the release version is not consistent: ${mismatched
        .map((entry) => `${entry.path} is ${entry.version ?? 'unreadable'}`)
        .join(', ')}`,
      [],
      owned,
    )
  }
  const problems = outputProblems(entries, approved)
  if (problems.length > 0) {
    return failed(
      input,
      notesPath,
      `the prepared tree carries unexpected changes: ${problems.join('; ')}`,
      entries.filter((entry) => !approved(entry.path)).map((entry) => entry.path),
      owned,
    )
  }
  if (!entries.some((entry) => entry.path === 'package.json')) {
    return failed(input, notesPath, 'release:prepare changed no package version', [], owned)
  }
  const manifestProblem = await manifestChangeProblem(
    input,
    entries,
    workspaceNames,
    options,
    version,
  )
  if (manifestProblem !== undefined) {
    return failed(input, notesPath, manifestProblem, [], owned)
  }
  const unproven = entries.filter(
    (entry) =>
      !entry.status.includes('D') &&
      !entry.status.includes('R') &&
      (entry.path === notesPath || approved(entry.path)) &&
      owned[entry.path] === undefined,
  )
  if (unproven.length > 0) {
    return failed(
      input,
      notesPath,
      `the prepared tree carries content not confirmed as this preparation's own: ${unproven
        .map((entry) => entry.path)
        .join(', ')}`,
      [],
      owned,
    )
  }
  for (const [path, digest] of Object.entries(owned)) {
    let current: Buffer
    try {
      current = await readFile(join(input.root, ...path.split('/')))
    } catch {
      return failed(
        input,
        notesPath,
        `the prepared path ${path} disappeared after its release content was confirmed`,
        [],
        owned,
      )
    }
    if (releaseContentDigest(current) !== digest) {
      return failed(
        input,
        notesPath,
        `the prepared path ${path} changed after its release content was confirmed`,
        [],
        owned,
      )
    }
  }
  const tree = await preparedTreeSha({
    root: input.root,
    git: input.git,
    head: input.head,
    paths: [...new Set(entries.map((entry) => entry.path))].sort(),
    ...(input.signal === undefined ? {} : { signal: input.signal }),
  })
  if (tree === undefined) {
    return failed(
      input,
      notesPath,
      'the prepared release tree could not be bound to a tree SHA',
      [],
      owned,
    )
  }
  for (const [path, digest] of Object.entries(owned)) {
    const staged = await input.git.run('git', ['show', `${tree}:${path}`], options)
    if (staged.exitCode !== 0) {
      return failed(
        input,
        notesPath,
        `the prepared tree does not carry the confirmed content for ${path}`,
        [],
        owned,
      )
    }
    if (releaseContentDigest(staged.stdout) !== digest) {
      return failed(
        input,
        notesPath,
        `the prepared tree content for ${path} differs from the confirmed release content`,
        [],
        owned,
      )
    }
  }
  return {
    ok: true,
    version,
    head: input.head,
    notesPath,
    notesFile,
    tree,
    unexpected: [],
    owned,
  }
}
