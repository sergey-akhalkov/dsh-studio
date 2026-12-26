import { homedir } from 'node:os'
import { isAbsolute, join, relative, resolve } from 'node:path'
import { type Document, isMap, isSeq, parse, parseDocument, type YAMLMap } from 'yaml'
import type { CliResolution } from './cli.ts'
import { patchRowIds } from './dogfood.ts'
import { SETUP_PACKAGE_NAME, type WorkspacePackage } from './workspace.ts'

/**
 * Pure decisions for the development command.
 *
 * The runner owns processes and files; every choice it makes before touching
 * either is computed here, so the modes, the profile reconciliation, the patch
 * text and the command lines are unit-testable without a Harness install.
 */

/** The profile the development command owns. Never `desktop`. */
export const DEV_PROFILE = 'dev'

/** Environment override for the development Harness home. */
export const DEV_HOME_ENV = 'DSH_DEV_HOME'

/** Suffix appended to the live home for the default development Harness home. */
export const DEV_HOME_SUFFIX = '-dev'

/** The shipped profile template a missing development profile is created from. */
export const DEV_TEMPLATE = 'web'

/** Root-level live-home settings copied into the development home. */
export const ROOT_SETTING_FILES = [
  '.credentials.yaml',
  '.env',
  'AGENTS.md',
  'cordis.patch.yml',
] as const

/** Root-level live-home directories copied into the development home. */
export const ROOT_SETTING_DIRS = ['skills'] as const

/** Profile files owned by the runner or derived for the development profile. */
export const PROFILE_MANAGED_FILES = ['package.json', 'cordis.patch.yml', 'pnpm-lock.yaml'] as const

/** Flags the command accepts, named in every usage error. */
export const ACCEPTED_FLAGS = '--plugin <name>, --refresh'

/** The loader patch entry the command owns in the development profile. */
export const HMR_PATCH_ID = 'hmr'

/** The package that supplies the module-watch row. */
export const HMR_PACKAGE = '@deepseek-ai/dsh-hmr'

/** One workspace plugin a contributor can develop. */
export interface DevPlugin {
  /** Package name from its manifest. */
  name: string
  /** Absolute package directory. */
  dir: string
  /** Directory name under `packages/`, accepted as the short form. */
  shortName: string
}

/** The parsed command line. */
export interface DevOptions {
  mode: 'setup' | 'plugin'
  plugin?: string
  refresh: boolean
}

/** Dependencies the command manages when it reconciles a reused profile. */
export function managedNames(plugins: readonly DevPlugin[]): string[] {
  const current = [SETUP_PACKAGE_NAME, ...plugins.map((plugin) => plugin.name)]
  const legacy = current.flatMap((name) => {
    const old = legacyPackageName(name)
    return old === undefined ? [] : [old]
  })
  return [...current, ...legacy, ...RETIRED_STANDALONE_PACKAGES]
}

/** The `@dsh-setup` spelling a reused profile may still carry for a current first-party package. */
export function legacyPackageName(name: string): string | undefined {
  return name.startsWith(CURRENT_SCOPE)
    ? `${LEGACY_SCOPE}${name.slice(CURRENT_SCOPE.length)}`
    : undefined
}

/** The current package scope, and the legacy spelling its first-party names replace. */
const CURRENT_SCOPE = '@dsh-studio/'
const LEGACY_SCOPE = '@dsh-setup/'

/** Retired standalone bundles with no current workspace package: still managed, never linked. */
export const RETIRED_STANDALONE_PACKAGES = [
  '@dsh-setup/plugin-delegation-rules',
  '@dsh-studio/plugin-nuphus-mcp',
  '@dsh-setup/plugin-nuphus-mcp',
] as const

/** Current and legacy composition row-id prefixes. */
const CURRENT_ROW_PREFIX = 'dsh-studio-'
const LEGACY_ROW_PREFIX = 'dsh-setup-'

/** One stale row target a profile patch still uses, with the id that replaces it. */
export interface StaleRowTarget {
  id: string
  retarget: string
}

/**
 * Row ids an effective profile patch still spells with the legacy prefix where a
 * current `dsh-studio-*` row exists. An id with no current counterpart (a retired
 * adapter or delegation row) stays a no-op and is not reported.
 */
export function staleRowTargets(
  patchText: string | undefined,
  currentRowIds: ReadonlySet<string>,
): StaleRowTarget[] {
  if (patchText === undefined) return []
  return patchRowIds(patchText).flatMap((id) => {
    if (!id.startsWith(LEGACY_ROW_PREFIX)) return []
    const retarget = `${CURRENT_ROW_PREFIX}${id.slice(LEGACY_ROW_PREFIX.length)}`
    return currentRowIds.has(retarget) ? [{ id, retarget }] : []
  })
}

/** Row ids the generated setup patch inserts or configures, for stale-target detection. */
export function setupRowIds(setupPatchText: string): Set<string> {
  const ids = new Set<string>()
  const document: unknown = (() => {
    try {
      return parse(setupPatchText)
    } catch {
      return undefined
    }
  })()
  if (!Array.isArray(document)) return ids
  for (const entry of document) {
    if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) continue
    const record = entry as Record<string, unknown>
    if (typeof record.id === 'string') ids.add(record.id)
    if (!Array.isArray(record.insert)) continue
    for (const row of record.insert) {
      if (
        typeof row === 'object' &&
        row !== null &&
        typeof (row as { id?: unknown }).id === 'string'
      ) {
        ids.add((row as { id: string }).id)
      }
    }
  }
  return ids
}

/** Map workspace packages to the plugins the command can link. */
export function workspaceDevPlugins(packages: readonly WorkspacePackage[]): DevPlugin[] {
  return packages.map((pkg) => ({
    name: pkg.manifest.name,
    dir: pkg.dir,
    shortName: pkg.relativeDir.replace(/^packages[\\/]/u, ''),
  }))
}

/** Parse the command's own flags; anything else is a usage error. */
export function parseDevArgs(argv: readonly string[]): DevOptions {
  let plugin: string | undefined
  let refresh = false
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index] ?? ''
    if (token === '--refresh') {
      refresh = true
      continue
    }
    if (token === '--plugin') {
      const value = argv[index + 1]
      if (value === undefined || value === '' || value.startsWith('-')) {
        throw new Error(`--plugin needs a plugin name; accepted flags: ${ACCEPTED_FLAGS}`)
      }
      plugin = value
      index += 1
      continue
    }
    if (token.startsWith('--plugin=')) {
      const value = token.slice('--plugin='.length)
      if (value === '') {
        throw new Error(`--plugin needs a plugin name; accepted flags: ${ACCEPTED_FLAGS}`)
      }
      plugin = value
      continue
    }
    throw new Error(`unsupported argument "${token}"; accepted flags: ${ACCEPTED_FLAGS}`)
  }
  return plugin === undefined ? { mode: 'setup', refresh } : { mode: 'plugin', plugin, refresh }
}

/** Find one workspace plugin by package name or directory name. */
export function findPlugin(plugins: readonly DevPlugin[], requested: string): DevPlugin {
  const found = plugins.find(
    (plugin) => plugin.name === requested || plugin.shortName === requested,
  )
  if (found === undefined) {
    const accepted = plugins
      .map((plugin) => plugin.shortName)
      .sort()
      .join(', ')
    throw new Error(`unknown plugin "${requested}"; workspace plugins: ${accepted}`)
  }
  return found
}

/** The pnpm spec that links a checkout instead of copying it. */
export function linkSpec(dir: string): string {
  return `link:${dir.replaceAll('\\', '/')}`
}

/**
 * A profile-relative `file:` or `link:` source names a path inside the profile
 * that recorded it, not the command's working directory. Resolve it against
 * that profile, so a mirrored archive or checkout exists for the new profile.
 */
export function profileRelativeSpec(spec: string, profileDir: string): string {
  const match = /^(file|link):(.*)$/u.exec(spec)
  if (match === null) return spec
  const target = match[2] ?? ''
  if (target === '' || isAbsolute(target)) return spec
  return `${match[1]}:${join(profileDir, target).replaceAll('\\', '/')}`
}

/** The Harness home the environment selects. */
export function resolveHome(
  env: NodeJS.ProcessEnv,
  fallback: string = join(homedir(), '.dsh'),
): string {
  const configured = env.DSH_HOME?.trim()
  return configured === undefined || configured === '' ? fallback : configured
}

function isWithin(parent: string, child: string): boolean {
  const rel = relative(parent, child)
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel))
}

/**
 * Validate a development home against the live home and its Desktop profile.
 * The development host needs its own root outside the live home. It must never
 * resolve to a location that contains the live store, lies inside it, or can
 * overwrite the Electron-owned Desktop profile.
 */
export function assertDevHome(liveHome: string, devHome: string): string {
  const live = resolve(liveHome)
  const dev = resolve(devHome)
  if (dev === live || isWithin(dev, live) || isWithin(live, dev)) {
    throw new Error(`the development home (${dev}) must be outside the live Harness home (${live})`)
  }
  return dev
}

/**
 * Resolve the development Harness home. A non-empty `DSH_DEV_HOME` wins;
 * otherwise the resolved live home gets the `-dev` suffix.
 */
export function resolveDevHome(
  env: NodeJS.ProcessEnv,
  liveHome: string = resolveHome(env),
): string {
  const live = resolve(liveHome)
  const configured = env[DEV_HOME_ENV]?.trim()
  const candidate =
    configured === undefined || configured === ''
      ? `${live}${DEV_HOME_SUFFIX}`
      : resolve(configured)
  return assertDevHome(live, candidate)
}

/** Paths of the development profile; `desktop` is refused by name. */
export function devProfilePaths(
  home: string,
  profile: string = DEV_PROFILE,
): { profileDir: string; manifestPath: string; patchPath: string } {
  if (profile.toLowerCase() === 'desktop') {
    throw new Error('profile "desktop" is managed exclusively by the Desktop application')
  }
  const profileDir = join(home, 'profiles', profile)
  return {
    profileDir,
    manifestPath: join(profileDir, 'package.json'),
    patchPath: join(profileDir, 'cordis.patch.yml'),
  }
}

/** The reconciliation a reused profile needs before the requested link is added. */
export interface ReconcilePlan {
  /** Managed packages installed in a direct dependency field; remove through the CLI. */
  removals: string[]
  /** Stale managed bundle selections with no installed dependency; drop from bundles directly. */
  bundleRemovals: string[]
  /** The package the requested mode adds. */
  addition: string
}

/** Direct dependency fields a profile manifest may record. */
export interface DirectDependencies {
  dependencies?: Readonly<Record<string, string>>
  optionalDependencies?: Readonly<Record<string, string>>
  devDependencies?: Readonly<Record<string, string>>
}

/** A profile manifest as the mirror reads it. */
export interface MirrorManifest {
  dependencies?: Record<string, string>
  dsh?: { profile?: { bundles?: string[] } }
}

/** The selection and dependencies copied from the desktop profile. */
export interface MirrorPlan {
  /** Bundle names to record in the development profile, the requested one last. */
  bundles: string[]
  /** Desktop dependencies the development profile must install too. */
  installs: Array<{ name: string; spec: string }>
}

/**
 * Mirror the desktop profile's selection so the web host mounts the same
 * bundles: keep every desktop bundle except the setup and the plugin names the
 * command manages itself, carry over bundles the development profile enabled
 * on its own (for example the Experimental toggles), record the requested
 * package last, and carry the desktop's external dependencies over. Reading is
 * read-only; the desktop profile is never written. `undefined` means the
 * machine has no desktop profile to mirror.
 */
export function mirrorPlan(
  desktop: MirrorManifest | undefined,
  requested: string,
  managed: readonly string[],
): MirrorPlan | undefined {
  if (desktop === undefined) return undefined
  const desktopBundles = desktop.dsh?.profile?.bundles ?? []
  const bundles = desktopBundles.filter(
    (name) => name !== SETUP_PACKAGE_NAME && name !== requested && !managed.includes(name),
  )
  bundles.push(requested)
  const installs = Object.entries(desktop.dependencies ?? {})
    .filter(([name]) => name !== SETUP_PACKAGE_NAME && !managed.includes(name))
    .map(([name, spec]) => ({ name, spec }))
  return { bundles, installs }
}

/** One installer-pinned third-party bundle the development profile also needs. */
export interface PinnedDevBundle {
  name: string
  spec: string
}

/**
 * Add the installer's pinned third-party bundles to a Desktop mirror plan.
 * Their recorded specs replace any stale Desktop pins of the same package, and
 * the requested workspace target remains last.
 */
export function withPinnedBundles(
  plan: MirrorPlan,
  pinned: readonly PinnedDevBundle[],
  requested: string,
): MirrorPlan {
  const unique = [...new Map(pinned.map((entry) => [entry.name, entry])).values()]
  const names = new Set(unique.map((entry) => entry.name))
  return {
    bundles: [
      ...plan.bundles.filter((name) => name !== requested && !names.has(name)),
      ...unique.map((entry) => entry.name),
      requested,
    ],
    installs: [
      ...plan.installs.filter((entry) => entry.name !== requested && !names.has(entry.name)),
      ...unique,
    ],
  }
}

/**
 * Direct dependencies a reused development profile must drop so it carries
 * only the requested development target and the Desktop's mirrored
 * dependencies. Existing desktop-owned dependencies are updated separately
 * through the CLI; this list is limited to names outside that desired set.
 */
export function mirrorDependencyRemovals(
  current: DirectDependencies | Readonly<Record<string, string>> | undefined,
  mirror: MirrorPlan,
  requested: string,
): string[] {
  const desired = new Set([requested, ...mirror.installs.map((entry) => entry.name)])
  const fields = current as DirectDependencies | undefined
  const names: string[] = []
  for (const field of ['dependencies', 'optionalDependencies', 'devDependencies'] as const) {
    for (const name of Object.keys(fields?.[field] ?? {})) {
      if (desired.has(name) || names.includes(name)) continue
      names.push(name)
    }
  }
  return names
}

/** Remove every managed dependency or selection the requested mode does not want. */
export function reconcilePlan(
  directDependencies: DirectDependencies | Readonly<Record<string, string>> | undefined,
  bundles: readonly string[] | undefined,
  requested: string,
  managed: readonly string[],
): ReconcilePlan {
  const fields = directDependencies as DirectDependencies | undefined
  const dependencyFields =
    fields !== undefined &&
    ['dependencies', 'optionalDependencies', 'devDependencies'].some((field) =>
      Object.hasOwn(fields, field),
    )
  const installed = new Set(
    dependencyFields
      ? [
          ...Object.keys(fields.dependencies ?? {}),
          ...Object.keys(fields.optionalDependencies ?? {}),
          ...Object.keys(fields.devDependencies ?? {}),
        ]
      : Object.keys(directDependencies ?? {}),
  )
  const selected = new Set(bundles ?? [])
  const removals = managed.filter((name) => name !== requested && installed.has(name))
  const bundleRemovals = managed.filter(
    (name) => name !== requested && !installed.has(name) && selected.has(name),
  )
  return { removals, bundleRemovals, addition: requested }
}

function entryText(indent = ''): string {
  return [
    `${indent}- id: hmr`,
    `${indent}  name: "@deepseek-ai/dsh-hmr"`,
    `${indent}  config:`,
    `${indent}    root: []`,
  ].join('\n')
}

function flowEntry(): string {
  return '{ id: hmr, name: "@deepseek-ai/dsh-hmr", config: { root: [] } }'
}

function withFinalNewline(text: string): string {
  return text.endsWith('\n') ? text : `${text}\n`
}

function parsePatch(text: string): Document {
  const document = parseDocument(text)
  if (document.errors.length > 0) {
    throw new Error(
      `the development profile patch is not valid YAML: ${document.errors[0]?.message ?? 'unknown error'}`,
    )
  }
  if (document.contents !== null && !isSeq(document.contents)) {
    throw new Error('the development profile patch is not a YAML array')
  }
  return document
}

/** The source span one top-level entry occupies, including its indicator line. */
interface ItemBounds {
  start: number
  end: number
  indent: string
}

function itemBounds(text: string, item: YAMLMap): ItemBounds {
  const range = item.range
  if (range === undefined || range === null) {
    throw new Error('the development profile patch entry has no source range')
  }
  const lineStart = text.lastIndexOf('\n', range[0] - 1) + 1
  const indicator = /^(\s*)-[ \t]*(?:[&!]\S*[ \t]*)?(?:#.*)?$/u
  const sameLine = indicator.exec(text.slice(lineStart, range[0]))
  if (sameLine !== null) {
    return { start: lineStart, end: range[2], indent: sameLine[1] ?? '' }
  }
  const previousStart = lineStart === 0 ? 0 : text.lastIndexOf('\n', lineStart - 2) + 1
  const previous = lineStart === 0 ? '' : text.slice(previousStart, lineStart - 1)
  const ownLine = indicator.exec(previous)
  if (ownLine !== null) {
    return { start: previousStart, end: range[2], indent: ownLine[1] ?? '' }
  }
  return { start: range[0], end: range[2], indent: '' }
}

/** Remove one item from a flow sequence together with its separator comma. */
function flowRemoval(text: string, item: YAMLMap): string {
  const range = item.range
  if (range === undefined || range === null) {
    throw new Error('the development profile patch entry has no source range')
  }
  const [start, , end] = range
  let next = end
  while (next < text.length && /[ \t\n]/u.test(text[next] ?? '')) next += 1
  if (text[next] === ',') {
    let cut = next + 1
    while (cut < text.length && /[ \t]/u.test(text[cut] ?? '')) cut += 1
    return `${text.slice(0, start)}${text.slice(cut)}`
  }
  let previous = start - 1
  while (previous >= 0 && /[ \t\n]/u.test(text[previous] ?? '')) previous -= 1
  if (text[previous] === ',') return `${text.slice(0, previous)}${text.slice(end)}`
  return `${text.slice(0, start)}${text.slice(end)}`
}

function removeBlock(text: string, item: YAMLMap): string {
  const bounds = itemBounds(text, item)
  return `${text.slice(0, bounds.start)}${text.slice(bounds.end)}`
}

function replaceBlock(text: string, item: YAMLMap, entry: string): string {
  const bounds = itemBounds(text, item)
  const after = text.slice(bounds.end)
  const glue = after === '' || after.startsWith('\n') ? '' : '\n'
  return withFinalNewline(`${text.slice(0, bounds.start)}${entry}${glue}${after}`)
}

/**
 * Rewrite the development profile patch by touching only the entry the
 * command owns, `id: hmr` naming the module-watch package. The entry keeps an
 * empty module-watch root: Host updates reach the running host only through the
 * runner's trigger, never through a second watch path the runner cannot guard.
 *
 * The edit is source-preserving on purpose: a YAML parse/stringify round trip
 * would turn Harness `!!js` expressions in unrelated entries into plain
 * strings. The source ranges come from the parsed document, so block and flow
 * sequences, inline comments, and an indicator on its own line are handled
 * without reserializing anything the command does not own.
 */
export function patchText(existing: string | undefined, mode: 'setup' | 'plugin'): string {
  const text = (existing ?? '').replaceAll('\r\n', '\n')
  const document = parsePatch(text)
  const sequence = isSeq(document.contents) ? document.contents : undefined
  const flow = sequence?.flow === true
  const owned = sequence?.items.find(
    (item) => isMap(item) && item.get('id') === HMR_PATCH_ID && item.get('name') === HMR_PACKAGE,
  )

  if (mode === 'setup') {
    if (owned === undefined || !isMap(owned)) return text.trim() === '' ? '[]\n' : text
    const result = flow ? flowRemoval(text, owned) : removeBlock(text, owned)
    // An empty file is not a patch list: the boot rejects a null document.
    return result.trim() === '' ? '[]\n' : withFinalNewline(result)
  }

  if (owned !== undefined && isMap(owned)) {
    if (flow) {
      const range = owned.range
      if (range === undefined || range === null) {
        throw new Error('the development profile patch entry has no source range')
      }
      return withFinalNewline(`${text.slice(0, range[0])}${flowEntry()}${text.slice(range[2])}`)
    }
    return replaceBlock(text, owned, entryText(itemBounds(text, owned).indent))
  }

  if (sequence !== undefined && flow && sequence.items.length > 0) {
    const close = (sequence.range?.[1] ?? text.length) - 1
    if (close < 0) throw new Error('the development profile patch has no source range')
    const last = sequence.items[sequence.items.length - 1]
    const lastRange = (last as { range?: [number, number, number] | null } | undefined)?.range
    const lastEnd = lastRange?.[2] ?? close
    // A comma inside a trailing comment is not a YAML separator.
    let separator = ', '
    let comment = false
    for (let index = lastEnd; index < close; index += 1) {
      const character = text[index] ?? ''
      if (comment) {
        if (character === '\n') comment = false
        continue
      }
      if (character === '#') {
        comment = true
        continue
      }
      if (character === ',') {
        separator = ' '
        break
      }
    }
    return withFinalNewline(`${text.slice(0, close)}${separator}${flowEntry()}${text.slice(close)}`)
  }

  if (sequence !== undefined && sequence.items.length > 0) {
    const first = sequence.items[0]
    const indent = first !== undefined && isMap(first) ? itemBounds(text, first).indent : ''
    const end = sequence.range?.[2] ?? text.length
    const before = text.slice(0, end)
    const after = text.slice(end)
    const separator = before.endsWith('\n') ? '' : '\n'
    return `${before}${separator}${entryText(indent)}\n${after}`
  }

  if (sequence !== undefined) {
    const range = sequence.range
    if (range === undefined || range === null) {
      throw new Error('the development profile patch has no source range')
    }
    const [start, end] = range
    const after = text.slice(end)
    const entry = entryText()
    const insertion = after.startsWith('\n') ? entry : `${entry}\n`
    return withFinalNewline(`${text.slice(0, start)}${insertion}${after}`)
  }

  const separator = text === '' || text.endsWith('\n') ? '' : '\n'
  return `${text}${separator}${entryText()}\n`
}

/** Browser-written fields the Desktop native shell does not persist for the Web host. */
const WEB_OWNED_SETTINGS = [
  {
    id: 'locale',
    name: '@deepseek-ai/dsh-client-locale',
    field: 'preference',
  },
  {
    id: 'ui-settings-general',
    name: '@deepseek-ai/dsh-client-ui-settings-general',
    field: 'welcomeNoticeVersion',
  },
] as const

/**
 * Read one page-written setting from a patch. Only the exact owning row and
 * field count; unrelated user configuration is never carried from the old
 * development patch into the Desktop copy.
 */
function webOwnedSetting(document: Document, id: string, name: string, field: string): unknown {
  if (!isSeq(document.contents)) return undefined
  for (let index = document.contents.items.length - 1; index >= 0; index -= 1) {
    const item = document.contents.items[index]
    if (!isMap(item) || item.get('id') !== id || item.get('name') !== name) continue
    const value = document.getIn([index, 'config', field])
    if (value !== undefined && value !== null) return value
  }
  return undefined
}

/**
 * The patch the development profile is rewritten from. When the Desktop
 * profile exists its current patch is the base on every start, so later
 * Desktop settings still reach the Web host. The browser-owned language and
 * preview-notice acknowledgement survive because the Desktop native shell
 * never exposes them there: a value the Desktop copy does not carry is filled
 * from the existing development patch. Without a Desktop profile the existing
 * development patch (or the template) is used. The chosen source must be a
 * YAML array before the runner rewrites it.
 */
export function patchBaseText(
  existing: string | undefined,
  desktop: string | undefined,
): string | undefined {
  if (desktop === undefined) {
    if (existing === undefined) return undefined
    parsePatch(existing.replaceAll('\r\n', '\n'))
    return existing
  }
  const desktopText = desktop.replaceAll('\r\n', '\n')
  const base = parsePatch(desktopText)
  if (existing === undefined) return desktop
  const current = parsePatch(existing.replaceAll('\r\n', '\n'))
  const additions: Array<{ id: string; name: string; config: Record<string, unknown> }> = []
  const pending = new Map<string, { id: string; name: string; config: Record<string, unknown> }>()
  let changed = false

  for (const setting of WEB_OWNED_SETTINGS) {
    const value = webOwnedSetting(current, setting.id, setting.name, setting.field)
    if (value === undefined) continue
    const items = isSeq(base.contents) ? base.contents.items : []
    let target = -1
    for (let index = items.length - 1; index >= 0; index -= 1) {
      const item = items[index]
      if (isMap(item) && item.get('id') === setting.id && item.get('name') === setting.name) {
        target = index
        break
      }
    }
    if (target >= 0) {
      const config = base.getIn([target, 'config'])
      if (config === undefined || config === null) {
        base.setIn([target, 'config'], { [setting.field]: value })
        changed = true
      } else if (isMap(config)) {
        if (base.getIn([target, 'config', setting.field]) === undefined) {
          base.setIn([target, 'config', setting.field], value)
          changed = true
        }
      }
      continue
    }
    const entry = pending.get(setting.id) ?? { id: setting.id, name: setting.name, config: {} }
    entry.config[setting.field] = value
    pending.set(setting.id, entry)
  }
  additions.push(...pending.values())
  if (additions.length > 0) changed = true
  for (const entry of additions) base.add(entry)
  return changed ? withFinalNewline(String(base)) : desktop
}

/** Launcher arguments that boot the development host without opening a browser. */
export function hostArgs(profile: string = DEV_PROFILE): string[] {
  return ['--profile', profile, '--no-open']
}

/** Launcher arguments that create the profile from the shipped template and exit. */
export function initArgs(profile: string = DEV_PROFILE): string[] {
  return ['--profile', profile, '--from-default-profile', DEV_TEMPLATE, '--dump-config']
}

/** Arguments that link the requested package into the profile. */
export function installArgs(profile: string, spec: string): string[] {
  return ['plugin', '--profile', profile, 'add', spec]
}

/**
 * The `plugin add` argument a mirrored desktop dependency needs. A registry
 * version or range has to name its package, or the CLI resolves `^1.2.3` as a
 * package name; a protocol or relative-path spec is already complete.
 */
export function mirroredInstallSpec(name: string, spec: string): string {
  // shortcut: a bare GitHub "owner/repo" shorthand is treated as a registry
  // spec; add the `github:` prefix when a profile starts using that shorthand.
  return /^(?:[A-Za-z][A-Za-z0-9+.-]*:|[./\\])/u.test(spec) ? spec : `${name}@${spec}`
}

/** Arguments that remove a managed dependency and its selection. */
export function removeArgs(profile: string, name: string): string[] {
  return ['plugin', '--profile', profile, 'remove', name]
}

/** The operator-facing line that names the resolved Harness and its version. */
export function cliDisplay(resolution: CliResolution, version?: string): string {
  const suffix =
    version === undefined || version.trim() === '' ? '' : ` (version ${version.trim()})`
  return `Harness CLI (${resolution.source}): ${resolution.commandLine}${suffix}`
}

/**
 * The full patch text after a Host rebuild so HMR recomposes: every previous
 * generated trigger line is replaced by one comment numbered above the highest
 * seen, so the bytes change across restarts without accumulating comments.
 */
export function recompositionTrigger(existing: string): string {
  const generated = /^# dev rebuild (\d+)[ \t]*$/u
  let highest = 0
  const kept: string[] = []
  for (const line of existing.split(/(?<=\n)/u)) {
    const match = generated.exec(line.replace(/\r?\n$/u, ''))
    if (match !== null) {
      highest = Math.max(highest, Number(match[1]))
    } else {
      kept.push(line)
    }
  }
  const body = kept.join('')
  const separator = body === '' || body.endsWith('\n') ? '' : '\n'
  return `${body}${separator}# dev rebuild ${String(highest + 1)}\n`
}

/** Definition ids whose live run reviews a change in this checkout. */
const REVIEW_DEFINITION_IDS = new Set(['task-review', 'spec-review', 'integration-review'])

/** The change-intake steps that author a change; its review follows them. */
const INTAKE_AUTHORING_STEPS = [
  'requirements',
  'architecture',
  'interface',
  'create-change',
  'spec',
]

/** The change-intake steps that run the spec review and hold its owner approval. */
const INTAKE_REVIEW_STEPS = ['spec-review', 'approval']

/** One workspace key two spellings share: Workflows folds case on Windows. */
function workspaceKey(value: string): string {
  const normalized = value.replaceAll('\\', '/').replace(/\/+$/u, '')
  return process.platform === 'win32' ? normalized.toLowerCase() : normalized
}

/** Whether two spellings name the same checkout, as Workflows compares runs. */
function sameWorkspace(left: string, right: string): boolean {
  return workspaceKey(left) === workspaceKey(right)
}

/** The definition id of a stored run, including the legacy string shape. */
function definitionId(definition: unknown): string | undefined {
  if (typeof definition === 'string') return definition
  if (typeof definition === 'object' && definition !== null) {
    const id = (definition as { id?: unknown }).id
    if (typeof id === 'string') return id
  }
  return undefined
}

/** One named step's stored state, if the record carries it. */
function stepState(steps: unknown, wanted: string): string | undefined {
  if (!Array.isArray(steps)) return undefined
  for (const step of steps) {
    if (typeof step !== 'object' || step === null) continue
    const record = step as { id?: unknown; state?: unknown }
    if (record.id === wanted && typeof record.state === 'string') return record.state
  }
  return undefined
}

/**
 * Whether one stored run holds a Host update for this checkout. The record is a
 * scheduling signal only, never approval evidence: any session's live review
 * protects the shared host, and an unrelated, foreign, or settled run does not.
 */
export function runHoldsHostUpdate(record: unknown, workspace: string): boolean {
  if (typeof record !== 'object' || record === null) return false
  const run = record as {
    workspaceKey?: unknown
    status?: unknown
    definition?: unknown
    steps?: unknown
  }
  if (typeof run.workspaceKey !== 'string' || !sameWorkspace(run.workspaceKey, workspace)) {
    return false
  }
  if (run.status !== 'running' && run.status !== 'blocked') return false
  const id = definitionId(run.definition)
  if (id === undefined) return false
  if (REVIEW_DEFINITION_IDS.has(id)) return true
  // A change-intake run reuses its own definition id while it runs the spec
  // review and waits for owner approval, so hold once its authoring is done.
  if (id !== 'change-intake') return false
  return (
    INTAKE_AUTHORING_STEPS.every((step) => stepState(run.steps, step) === 'done') &&
    INTAKE_REVIEW_STEPS.some((step) => {
      const state = stepState(run.steps, step)
      return state === 'open' || state === 'blocked'
    })
  )
}

/** What a set of rebuilt artifacts requires. */
export type ArtifactClass = 'client' | 'host' | 'both' | 'none'

/** Classify changed build outputs; type declarations and maps need nothing. */
export function classifyArtifacts(paths: readonly string[]): ArtifactClass {
  let client = false
  let host = false
  for (const path of paths) {
    const normalized = path.replaceAll('\\', '/')
    if (!normalized.includes('/lib/')) continue
    // The browser bundle is exactly the package's lib/client.js; a nested
    // module that happens to share the name is Host code.
    if (/(?:^|\/)lib\/client\.js$/u.test(normalized)) client = true
    else if (normalized.endsWith('.js')) host = true
  }
  if (client && host) return 'both'
  if (client) return 'client'
  if (host) return 'host'
  return 'none'
}
