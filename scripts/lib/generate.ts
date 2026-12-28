import { execFileSync } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { basename, dirname, join, relative, resolve } from 'node:path'
import { parse, stringify } from 'yaml'
import { type FragmentRow, isHarnessRowName } from './fragments.ts'
import { HINDSIGHT_PACKAGE } from './hindsight.ts'
import type { DshVersions, PackageManifest, WorkspacePackage } from './workspace.ts'
import { SETUP_PACKAGE_NAME, setupDir } from './workspace.ts'

/** One owner-defaults entry: a row id plus a configuration and/or a disable override. */
export interface DefaultsEntry {
  id: string
  config?: Record<string, unknown>
  disabled?: boolean
}

/** Generated files are addressed absolutely so drift checks compare one namespace. */
export type GeneratedFiles = Map<string, Buffer>

/** Relative path of the generated setup bundle patch. */
export const SETUP_PATCH_FILE = join(setupDir, 'cordis.patch.yml')

/** Relative path of the generated setup manifest. */
export const SETUP_MANIFEST_FILE = join(setupDir, 'package.json')

/** Relative path of the vendored plugin copies inside the setup bundle. */
export const SETUP_VENDOR_DIR = join(setupDir, 'node_modules')

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function header(lines: string[]): string {
  return `${lines.map((line) => (line === '' ? '#' : `# ${line}`)).join('\n')}\n`
}

/** Render one YAML patch list. `yaml.stringify` owns quoting and indentation. */
function renderPatchBody(entries: unknown[]): string {
  return stringify(entries, { indent: 2, lineWidth: 0, minContentWidth: 0 })
}

/** Render a package's own bundle patch from its fragment rows. */
export function renderBundlePatch(rows: FragmentRow[]): string {
  return (
    header([
      `Generated from cordis.fragment.yml by scripts/generate.ts; do not edit.`,
      `Bundle layer for ${rows[0]?.name ?? 'this package'}.`,
    ]) + renderPatchBody([{ insert: rows }])
  )
}

/** Render the aggregated setup bundle patch: every plugin row, then owner defaults. */
export function renderSetupPatch(rows: FragmentRow[], defaults: DefaultsEntry[]): string {
  const rowIds = new Set(rows.map((row) => row.id))
  // The Loader ignores a same-layer `disabled` override on a row the same patch
  // inserts, so a setup-row disable is baked into its insert entry instead.
  const disabledByRow = new Map(
    defaults
      .filter((entry) => entry.disabled !== undefined && rowIds.has(entry.id))
      .map((entry) => [entry.id, entry.disabled]),
  )
  const inserted = rows.map((row) => {
    const disabled = disabledByRow.get(row.id)
    return disabled === undefined ? row : { ...row, disabled }
  })
  const separate = defaults
    .filter((entry) => !rowIds.has(entry.id) || entry.config !== undefined)
    .map((entry) =>
      rowIds.has(entry.id) && entry.disabled !== undefined
        ? { id: entry.id, config: entry.config }
        : entry,
    )
  return (
    header([
      'Generated from every package cordis.fragment.yml and defaults.yml by',
      'scripts/generate.ts; do not edit. Run `pnpm gen` after changing a fragment',
      'or a default.',
      '',
      'Layer order: all plugin rows mount first, then owner defaults configure the',
      'rows they name; a setup-row disable is part of its inserted row. A profile',
      'cordis.patch.yml still outranks this layer.',
    ]) + renderPatchBody([{ insert: inserted }, ...separate])
  )
}

/** Read and validate the owner-defaults document. */
export function parseDefaults(text: string): DefaultsEntry[] {
  const document: unknown = parse(text)
  if (!Array.isArray(document)) throw new Error('defaults.yml must be a YAML array')
  const seen = new Set<string>()
  return document.map((entry: unknown, index: number) => {
    const at = `defaults[${index}]`
    if (!isRecord(entry)) throw new Error(`${at} must be a mapping`)
    for (const key of Object.keys(entry)) {
      if (key !== 'id' && key !== 'config' && key !== 'disabled') {
        throw new Error(`${at}: unknown field "${key}"`)
      }
    }
    if (typeof entry.id !== 'string' || entry.id.trim() === '') {
      throw new Error(`${at}.id must be a non-empty string`)
    }
    if (seen.has(entry.id)) throw new Error(`${at}.id "${entry.id}" is not unique`)
    seen.add(entry.id)
    const parsed: DefaultsEntry = { id: entry.id }
    if (entry.config !== undefined) {
      if (!isRecord(entry.config)) throw new Error(`${at}.config must be a mapping`)
      parsed.config = entry.config
    }
    if (entry.disabled !== undefined) {
      if (typeof entry.disabled !== 'boolean') {
        throw new Error(`${at}.disabled must be a boolean`)
      }
      parsed.disabled = entry.disabled
    }
    if (parsed.config === undefined && parsed.disabled === undefined) {
      throw new Error(`${at} needs "config" or "disabled"`)
    }
    return parsed
  })
}

/** Check that every setup-row default names a row the setup actually inserts. */
export function validateDefaultsTargets(
  defaults: readonly DefaultsEntry[],
  rowIds: ReadonlySet<string>,
): string[] {
  const problems: string[] = []
  for (const entry of defaults) {
    if (entry.id.startsWith('dsh-studio-') && !rowIds.has(entry.id)) {
      problems.push(`"${entry.id}" does not match a plugin row id`)
    }
  }
  return problems
}

/** Build the setup bundle manifest from the plugin packages it vendors. */
export function buildSetupManifest(
  plugins: PackageManifest[],
  version: string,
  versions: DshVersions,
  libraries: readonly PackageManifest[] = [],
): PackageManifest {
  const dependencies: Record<string, string> = {}
  const libraryNames = new Set(libraries.map((library) => library.name))
  // pnpm does not install dependencies of bundled packages, so each plugin's
  // runtime dependencies must be hoisted into the setup's own dependency set.
  const runtime = new Map<string, string>()
  for (const plugin of plugins) {
    for (const [name, range] of Object.entries(plugin.dependencies ?? {})) {
      if (name === plugin.name || libraryNames.has(name)) continue
      const existing = runtime.get(name)
      if (existing !== undefined && existing !== range) {
        throw new Error(`conflicting runtime dependency ${name}: "${existing}" vs "${range}"`)
      }
      runtime.set(name, range)
    }
  }
  const bundled: string[] = []
  const exact = [
    ...plugins.map((manifest) => ({ manifest, bundled: true })),
    ...libraries.map((manifest) => ({ manifest, bundled: false })),
  ].sort((left, right) => left.manifest.name.localeCompare(right.manifest.name))
  for (const { manifest, bundled: isBundled } of exact) {
    dependencies[manifest.name] = manifest.version
    if (isBundled) bundled.push(manifest.name)
  }
  for (const [name, range] of [...runtime].sort(([left], [right]) => left.localeCompare(right))) {
    dependencies[name] = range
  }
  return {
    name: SETUP_PACKAGE_NAME,
    version,
    license: 'MIT',
    description:
      'The full portable DeepSeek Harness studio: every plugin bundle plus owner defaults, installed as one bundle',
    icon: './icon.svg',
    files: ['cordis.patch.yml', 'defaults.yml', 'icon.svg', 'locale/*.json'],
    engines: { dsh: versions.enginesDsh },
    dependencies,
    bundleDependencies: bundled,
    dsh: {
      manifestVersion: 1,
      bundle: { patch: './cordis.patch.yml' },
    },
  }
}

/**
 * Check a setup manifest against the plugin packages the workspace contains.
 * The generator regenerates the manifest wholesale, so drift is normally caught
 * by comparing bytes; this check reports the semantic cause first.
 */
export function validateSetupManifest(
  manifest: PackageManifest,
  plugins: PackageManifest[],
  libraries: readonly PackageManifest[] = [],
): string[] {
  const problems: string[] = []
  const expected = new Map(plugins.map((plugin) => [plugin.name, plugin.version]))
  const expectedLibraries = new Map(libraries.map((library) => [library.name, library.version]))
  const workspaceNames = new Map([...expected, ...expectedLibraries])
  const runtime = new Map<string, string>()
  for (const plugin of plugins) {
    for (const [name, range] of Object.entries(plugin.dependencies ?? {})) {
      if (workspaceNames.has(name) || name === plugin.name) continue
      const existing = runtime.get(name)
      if (existing !== undefined && existing !== range) {
        problems.push(`conflicting runtime dependency ${name}: "${existing}" vs "${range}"`)
        continue
      }
      runtime.set(name, range)
    }
  }

  if (manifest.name !== SETUP_PACKAGE_NAME) {
    problems.push(`name must be ${SETUP_PACKAGE_NAME}`)
  }
  for (const [name, version] of expected) {
    const declared = manifest.dependencies?.[name]
    if (declared === undefined) problems.push(`missing dependency ${name}`)
    else if (declared !== version) {
      problems.push(`dependency ${name} is "${declared}", expected exact "${version}"`)
    }
  }
  for (const [name, version] of expectedLibraries) {
    const declared = manifest.dependencies?.[name]
    if (declared === undefined) problems.push(`missing dependency ${name}`)
    else if (declared !== version) {
      problems.push(`dependency ${name} is "${declared}", expected exact "${version}"`)
    }
  }
  for (const [name, range] of runtime) {
    const declared = manifest.dependencies?.[name]
    if (declared === undefined) problems.push(`missing runtime dependency ${name}`)
    else if (declared !== range) {
      problems.push(`runtime dependency ${name} is "${declared}", expected "${range}"`)
    }
  }
  for (const name of Object.keys(manifest.dependencies ?? {})) {
    if (!workspaceNames.has(name) && !runtime.has(name)) {
      problems.push(`unexpected dependency ${name}`)
    }
  }
  const bundled = new Set(manifest.bundleDependencies ?? [])
  for (const name of expected.keys()) {
    if (!bundled.has(name)) problems.push(`missing bundleDependency ${name}`)
  }
  for (const name of bundled) {
    if (!expected.has(name)) problems.push(`unexpected bundleDependency ${name}`)
  }
  return problems
}

/** Check a vendorable file against the package's declared `files` list. */
function globToRegExp(pattern: string): RegExp {
  const escaped = pattern.replace(/[.+^${}()|[\]\\]/g, '\\$&').replaceAll('*', '.*')
  return new RegExp(`^${escaped}$`)
}

/** Read the vendorable files of one plugin package, expanding its simple `files` globs. */
export function readPluginFiles(
  pkg: WorkspacePackage,
  skip: ReadonlySet<string> = new Set(),
): Array<{ path: string; content: Buffer }> {
  const collected: Array<{ path: string; content: Buffer }> = []
  const add = (relativePath: string): void => {
    const normalized = relativePath.replaceAll('\\', '/')
    if (skip.has(normalized)) return
    const absolute = join(pkg.dir, normalized)
    if (!statSync(absolute, { throwIfNoEntry: false })?.isFile()) {
      throw new Error(`${pkg.relativeDir}: declared file "${relativePath}" does not exist`)
    }
    collected.push({ path: normalized, content: readFileSync(absolute) })
  }

  for (const pattern of pkg.manifest.files ?? []) {
    if (pattern.includes('node_modules')) continue
    if (!pattern.includes('*')) {
      add(pattern)
      continue
    }
    const slash = pattern.lastIndexOf('/')
    const directory = slash === -1 ? '.' : pattern.slice(0, slash)
    const namePattern = pattern.slice(slash + 1)
    const matcher = globToRegExp(namePattern)
    const matches = readdirSync(join(pkg.dir, directory)).filter((name) => matcher.test(name))
    if (matches.length === 0) {
      throw new Error(`${pkg.relativeDir}: files pattern "${pattern}" matched nothing`)
    }
    for (const name of matches) add(join(directory, name))
  }
  return collected
}

/**
 * Validate that each library is vendored exactly once, at its exact version,
 * with only its declared publishable files.
 */
export function validateVendoredLibraries(
  libraries: readonly WorkspacePackage[],
  vendorRoot: string = SETUP_VENDOR_DIR,
): string[] {
  const problems: string[] = []
  if (libraries.length === 0) return problems
  const packages = new Map<string, Array<{ path: string; version?: string }>>()
  for (const file of walkFiles(vendorRoot)) {
    if (basename(file) !== 'package.json') continue
    try {
      const parsed: unknown = JSON.parse(readFileSync(file, 'utf8'))
      if (!isRecord(parsed) || typeof parsed.name !== 'string') continue
      const entries = packages.get(parsed.name) ?? []
      entries.push({
        path: relative(vendorRoot, file).replaceAll('\\', '/'),
        ...(typeof parsed.version === 'string' ? { version: parsed.version } : {}),
      })
      packages.set(parsed.name, entries)
    } catch {
      // Other package manifests are checked by their own owners.
    }
  }
  for (const library of libraries) {
    const name = library.manifest.name
    const copies = packages.get(name) ?? []
    if (copies.length === 0) {
      problems.push(`missing vendored library ${name}`)
      continue
    }
    if (copies.length > 1) {
      problems.push(`duplicate vendored library ${name}`)
      continue
    }
    const copy = copies[0]
    if (copy?.version !== library.manifest.version) {
      problems.push(
        `vendored library ${name} has version "${copy?.version ?? 'missing'}", expected "${library.manifest.version}"`,
      )
    }
    const directory = join(vendorRoot, name)
    let declared: Array<{ path: string; content: Buffer }>
    try {
      declared = readPluginFiles(library)
    } catch (error) {
      problems.push(
        `vendored library ${name}: ${error instanceof Error ? error.message : String(error)}`,
      )
      continue
    }
    const expectedPaths = new Set(['package.json', ...declared.map((file) => file.path)])
    for (const file of declared) {
      const target = join(directory, file.path)
      if (!existsSync(target)) {
        problems.push(`vendored library ${name} is missing declared file ${file.path}`)
      } else if (!readFileSync(target).equals(file.content)) {
        problems.push(`vendored library ${name} has stale file ${file.path}`)
      }
    }
    for (const file of walkFiles(directory)) {
      const path = relative(directory, file).replaceAll('\\', '/')
      if (!expectedPaths.has(path)) {
        problems.push(`vendored library ${name} has undeclared file ${path}`)
      }
    }
  }
  return problems
}

/** Read every file of a runtime dependency package, skipping nested node_modules. */
function readPackageFiles(directory: string): Array<{ path: string; content: Buffer }> {
  const collected: Array<{ path: string; content: Buffer }> = []
  const walk = (relativeDir: string): void => {
    for (const entry of readdirSync(join(directory, relativeDir), { withFileTypes: true })) {
      if (entry.name === 'node_modules') continue
      const path = relativeDir === '' ? entry.name : `${relativeDir}/${entry.name}`
      if (entry.isDirectory()) walk(path)
      else if (entry.isFile())
        collected.push({ path, content: readFileSync(join(directory, path)) })
    }
  }
  walk('')
  return collected
}

/** Compose every generated artifact: plugin patches, the setup patch, manifest, and vendored copies. */
export function computeGenerated(
  pluginRows: Array<{ pkg: WorkspacePackage; rows: FragmentRow[] }>,
  defaults: DefaultsEntry[],
  setupVersion: string,
  versions: DshVersions,
  libraries: readonly WorkspacePackage[] = [],
): GeneratedFiles {
  const files: GeneratedFiles = new Map()
  const allRows: FragmentRow[] = []
  const rowIds = new Set<string>()
  const libraryNames = new Set(libraries.map((library) => library.manifest.name))

  for (const { pkg, rows } of pluginRows) {
    for (const row of rows) {
      if (row.name !== pkg.manifest.name && !isHarnessRowName(row.name)) {
        throw new Error(
          `${pkg.relativeDir}: adapter row "${row.id}" names "${row.name}", which is not an approved adapter target`,
        )
      }
    }
    files.set(join(pkg.dir, 'cordis.patch.yml'), Buffer.from(renderBundlePatch(rows), 'utf8'))
    for (const row of rows) {
      if (rowIds.has(row.id)) throw new Error(`duplicate row id "${row.id}" in ${pkg.relativeDir}`)
      rowIds.add(row.id)
      allRows.push(row)
    }
    const vendored: Array<{ path: string; content: Buffer }> = [
      { path: 'package.json', content: Buffer.from(JSON.stringify(pkg.manifest, null, 2) + '\n') },
      ...readPluginFiles(pkg, new Set(['cordis.patch.yml'])),
      { path: 'cordis.patch.yml', content: Buffer.from(renderBundlePatch(rows), 'utf8') },
    ]
    for (const file of vendored) {
      files.set(join(SETUP_VENDOR_DIR, pkg.manifest.name, file.path), file.content)
    }
  }
  for (const library of libraries) {
    const vendored: Array<{ path: string; content: Buffer }> = [
      {
        path: 'package.json',
        content: Buffer.from(JSON.stringify(library.manifest, null, 2) + '\n'),
      },
      ...readPluginFiles(library),
    ]
    for (const file of vendored) {
      files.set(join(SETUP_VENDOR_DIR, library.manifest.name, file.path), file.content)
    }
  }

  // The vendored plugin copies cannot resolve their own dependencies from the
  // setup's node_modules, so small runtime dependency trees are vendored beside
  // them. A large registry-only tree is declared in the setup manifest and
  // installed by the profile instead: the registry-only tree is large
  // third-party code.
  // The WebAssembly speech decoder carries binary-ish minified sources that the
  // repository path scanner treats as machine paths; install it from the registry
  // like the large Hindsight runtime tree instead of vendoring it.
  const registryInstalled = (name: string): boolean =>
    name === HINDSIGHT_PACKAGE || name === 'ogg-opus-decoder' || libraryNames.has(name)
  const runtimeDependencies = new Map<string, string>()
  const storeCandidates = (name: string): string[] => {
    const store = join('node_modules', '.pnpm')
    if (!statSync(store, { throwIfNoEntry: false })?.isDirectory()) return []
    const prefix = `${name.replace('/', '+')}@`
    return readdirSync(store)
      .filter((entry) => entry.startsWith(prefix))
      .map((entry) => join(store, entry, 'node_modules', name))
  }
  const addRuntimeDependency = (name: string, candidates: string[], origin: string): void => {
    if (runtimeDependencies.has(name)) return
    const directory = [...candidates, ...storeCandidates(name)].find((candidate) =>
      statSync(candidate, { throwIfNoEntry: false })?.isDirectory(),
    )
    if (directory === undefined) {
      throw new Error(`${origin}: runtime dependency ${name} is not installed; run pnpm install`)
    }
    const resolved = realpathSync(directory)
    runtimeDependencies.set(name, resolved)
    const manifest = JSON.parse(
      readFileSync(join(resolved, 'package.json'), 'utf8'),
    ) as PackageManifest
    // In pnpm's virtual store a scoped package sits one level below its scope
    // directory; sibling dependencies live beside that scope, not inside it.
    const modulesDirectory = basename(dirname(resolved)).startsWith('@')
      ? dirname(dirname(resolved))
      : dirname(resolved)
    for (const child of Object.keys(manifest.dependencies ?? {})) {
      if (registryInstalled(child)) continue
      addRuntimeDependency(
        child,
        [
          join(modulesDirectory, child),
          join(resolved, 'node_modules', child),
          join('node_modules', child),
        ],
        `${origin} -> ${name}`,
      )
    }
  }
  for (const { pkg } of pluginRows) {
    for (const name of Object.keys(pkg.manifest.dependencies ?? {})) {
      if (registryInstalled(name)) continue
      addRuntimeDependency(
        name,
        [join(pkg.dir, 'node_modules', name), join('node_modules', name)],
        pkg.relativeDir,
      )
    }
  }
  for (const [name, directory] of [...runtimeDependencies].sort(([left], [right]) =>
    left.localeCompare(right),
  )) {
    for (const file of readPackageFiles(directory)) {
      files.set(join(SETUP_VENDOR_DIR, name, file.path), file.content)
    }
  }

  files.set(SETUP_PATCH_FILE, Buffer.from(renderSetupPatch(allRows, defaults), 'utf8'))
  files.set(
    SETUP_MANIFEST_FILE,
    Buffer.from(
      JSON.stringify(
        buildSetupManifest(
          pluginRows.map(({ pkg }) => pkg.manifest),
          setupVersion,
          versions,
          libraries.map((library) => library.manifest),
        ),
        null,
        2,
      ) + '\n',
      'utf8',
    ),
  )

  return files
}

export interface DriftReport {
  missing: string[]
  changed: string[]
  unexpected: string[]
}

function walkFiles(directory: string): string[] {
  if (!statSync(directory, { throwIfNoEntry: false })?.isDirectory()) return []
  const found: string[] = []
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const absolute = join(directory, entry.name)
    if (entry.isDirectory()) found.push(...walkFiles(absolute))
    else if (entry.isFile()) found.push(absolute)
  }
  return found
}

/**
 * Compare generated content with the working tree.
 * Every file under `scanRoots` that is not expected counts as unexpected, so a
 * removed plugin cannot leave a stale vendored package behind.
 */
export function diffGenerated(expected: GeneratedFiles, scanRoots: string[]): DriftReport {
  const report: DriftReport = { missing: [], changed: [], unexpected: [] }
  for (const [path, content] of expected) {
    if (!statSync(path, { throwIfNoEntry: false })?.isFile()) {
      report.missing.push(path)
      continue
    }
    if (!readFileSync(path).equals(content)) report.changed.push(path)
  }
  const unexpected = new Set<string>()
  for (const root of scanRoots) {
    for (const file of walkFiles(root)) if (!expected.has(file)) unexpected.add(file)
  }
  report.unexpected = [...unexpected].sort()
  report.missing.sort()
  report.changed.sort()
  return report
}

/**
 * Write every generated file, then remove vendored files the generation no
 * longer lists. `vendorRoot` is injectable so a test can never prune the real
 * setup tree. With `baseline`, every write or deletion must start from that
 * confirmed content (the planned head) or the call refuses without mutating.
 */
export function writeGenerated(
  expected: GeneratedFiles,
  vendorRoot: string = SETUP_VENDOR_DIR,
  baseline?: (path: string) => Buffer | undefined,
): number {
  const current = (path: string): Buffer | undefined => {
    try {
      return readFileSync(path)
    } catch {
      return undefined
    }
  }
  const same = (left: Buffer | undefined, right: Buffer | undefined): boolean =>
    left === undefined || right === undefined ? left === right : left.equals(right)
  const pendingWrites = new Map<string, Buffer>()
  const pendingDeletes: string[] = []
  const unconfirmed: string[] = []
  for (const [path, content] of expected) {
    const existing = current(path)
    // Byte-identical output keeps its timestamp, so a Client bundle nothing
    // rebuilt does not get a new revision in the watcher's view.
    if (existing?.equals(content)) continue
    if (baseline !== undefined && !same(existing, baseline(path))) {
      unconfirmed.push(path)
      continue
    }
    pendingWrites.set(path, content)
  }
  for (const file of walkFiles(vendorRoot)) {
    if (expected.has(file)) continue
    if (baseline !== undefined) {
      // A guarded release preparation approves no deletions; preserve every
      // existing unexpected file instead of pruning it before the tree check.
      unconfirmed.push(file)
      continue
    }
    pendingDeletes.push(file)
  }
  if (unconfirmed.length > 0) {
    const paths = [...new Set(unconfirmed)].map(displayPath).sort()
    throw new Error(`refusing to overwrite or delete unconfirmed changes: ${paths.join(', ')}`)
  }
  for (const [path, content] of pendingWrites) {
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, content)
  }
  for (const file of pendingDeletes) rmSync(file)
  return expected.size
}

/** Content of a path at HEAD, or undefined when the commit does not carry it. */
export function gitHeadBaseline(root: string): (path: string) => Buffer | undefined {
  const cache = new Map<string, Buffer | undefined>()
  return (path) => {
    if (cache.has(path)) return cache.get(path)
    const relativePath = relative(root, path).replaceAll('\\', '/')
    let content: Buffer | undefined
    if (
      relativePath !== '' &&
      relativePath !== '..' &&
      !relativePath.startsWith('../') &&
      !relativePath.startsWith('/')
    ) {
      try {
        const shown = execFileSync('git', ['show', `HEAD:${relativePath}`], {
          cwd: root,
          stdio: ['ignore', 'pipe', 'ignore'],
          maxBuffer: 64 * 1024 * 1024,
        })
        if (Buffer.isBuffer(shown)) content = shown
      } catch {
        // A path absent at HEAD has no confirmed baseline.
      }
    }
    cache.set(path, content)
    return content
  }
}

/** Path reported relative to the repository root. */
export function displayPath(path: string): string {
  return relative(resolve(setupDir, '..', '..'), path).replaceAll('\\', '/')
}
