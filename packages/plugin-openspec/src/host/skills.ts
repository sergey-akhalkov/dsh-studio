import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { lstat, mkdir, mkdtemp, readFile, rename, rm } from 'node:fs/promises'
import { dirname, join, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { Context } from '@deepseek-ai/cordis'
import type { SkillCandidate, SkillProvider } from '@deepseek-ai/dsh-skill'
import type { PromptSection } from '@deepseek-ai/dsh-system-prompt'
import { parse } from 'yaml'
import { loadExploreContextGuidance } from './explore-guidance.js'
import { type ProcessResult, runProcess } from './process.js'
import { formatReviewerRouting } from './reviewers.js'
import { compareVersions, type OpenSpecRuntimeManager, type RuntimeSelection } from './runtime.js'

const PROVIDER_NAME = 'dsh-studio-openspec'
const SECTION_NAME = 'dsh-studio:change-delegation'
const SECTION_ORDER = 130
const BUNDLED_SKILL_RANK = 600
const SKILL_CACHE_DIRECTORY = 'skill-cache'
const INIT_TIMEOUT_MS = 30_000
const INIT_MAX_OUTPUT_BYTES = 128 * 1024

/** The six official upstream workflow skills this plugin exposes. */
export const OPENSPEC_SKILL_NAMES = [
  'openspec-explore',
  'openspec-propose',
  'openspec-apply-change',
  'openspec-update-change',
  'openspec-sync-specs',
  'openspec-archive-change',
] as const

const UPDATE_SKILL = 'openspec-update-change'
const GUIDANCE_SKILLS: ReadonlySet<string> = new Set([
  'openspec-apply-change',
  'openspec-propose',
  UPDATE_SKILL,
])
const EXPLORE_SKILL = 'openspec-explore'
const ARCHIVE_SKILL = 'openspec-archive-change'
const ASSET_CANDIDATES = {
  delivery: [
    new URL('../assets/guidance/delivery-guidance.md', import.meta.url),
    new URL('../../assets/guidance/delivery-guidance.md', import.meta.url),
  ],
  archive: [
    new URL('../assets/guidance/archive-guidance.md', import.meta.url),
    new URL('../../assets/guidance/archive-guidance.md', import.meta.url),
  ],
  update: [
    new URL('../assets/guidance/update-polish.md', import.meta.url),
    new URL('../../assets/guidance/update-polish.md', import.meta.url),
  ],
  delegation: [
    new URL('../assets/guidance/change-delegation.md', import.meta.url),
    new URL('../../assets/guidance/change-delegation.md', import.meta.url),
  ],
} as const

interface AssetName {
  readonly key: keyof typeof ASSET_CANDIDATES
  readonly label: string
}

function assetPath(asset: AssetName): string {
  const candidates = ASSET_CANDIDATES[asset.key].map((url) => fileURLToPath(url))
  const existing = candidates.find((candidate) => existsSync(candidate))
  if (existing === undefined) {
    throw new Error(`${PROVIDER_NAME}: guidance asset ${asset.label} is missing`)
  }
  return existing
}

function readGuidance(asset: AssetName): string {
  const text = readFileSync(assetPath(asset), 'utf8')
  if (text.trim() === '') {
    throw new Error(`${PROVIDER_NAME}: guidance asset ${asset.label} is empty`)
  }
  return text
}

/** Read the archive completion guidance from the packaged asset. */
export function loadArchiveGuidance(): string {
  return readGuidance({ key: 'archive', label: 'archive-guidance.md' })
}

interface SkillRecord {
  readonly name: string
  readonly description: string
  readonly file: string
}

interface SkillCatalog {
  readonly version: string
  readonly skills: readonly SkillRecord[]
}

type ProcessRunner = (
  executable: string,
  args: readonly string[],
  options: {
    cwd?: string
    env?: NodeJS.ProcessEnv
    timeoutMs: number
    maxOutputBytes?: number
    signal?: AbortSignal
  },
) => Promise<ProcessResult>

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function stripFrontmatter(text: string): string {
  return text.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/u, '').replace(/^\n+/u, '')
}

function parseSkillFile(text: string, expectedName: string, file: string): SkillRecord {
  const match = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/u.exec(text)
  if (match?.[1] === undefined) {
    throw new Error(`${PROVIDER_NAME}: ${file} has no YAML frontmatter`)
  }
  let parsed: unknown
  try {
    parsed = parse(match[1])
  } catch (error: unknown) {
    throw new Error(
      `${PROVIDER_NAME}: ${file} frontmatter is invalid: ${
        error instanceof Error ? error.message : String(error)
      }`,
    )
  }
  if (
    !isRecord(parsed) ||
    typeof parsed.name !== 'string' ||
    typeof parsed.description !== 'string'
  ) {
    throw new Error(`${PROVIDER_NAME}: ${file} frontmatter lacks name or description`)
  }
  if (parsed.name !== expectedName) {
    throw new Error(
      `${PROVIDER_NAME}: ${file} declares skill "${parsed.name}", expected "${expectedName}"`,
    )
  }
  return { name: expectedName, description: parsed.description, file }
}

function loadCatalog(directory: string, version: string): SkillCatalog {
  const root = join(directory, '.agents', 'skills')
  const skills = OPENSPEC_SKILL_NAMES.map((name) => {
    const file = join(root, name, 'SKILL.md')
    return parseSkillFile(readFileSync(file, 'utf8'), name, file)
  })
  return { version, skills }
}

function loadCachedCatalog(cacheDir: string): SkillCatalog | undefined {
  const root = join(cacheDir, SKILL_CACHE_DIRECTORY)
  let entries: string[]
  try {
    entries = readdirSync(root, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
  } catch {
    return undefined
  }
  const versions = entries
    .filter((name) => /^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/u.test(name))
    .sort(compareVersions)
    .reverse()
  for (const version of versions) {
    try {
      return loadCatalog(join(root, version), version)
    } catch {
      // Try the next cached version.
    }
  }
  return undefined
}

function adapterNote(version: string): string {
  return [
    '',
    '',
    '---',
    '',
    `DeepSeek Harness adapter: this skill is provided by the OpenSpec plugin from the managed OpenSpec ${version} CLI and is available in every workspace of this profile. The plugin refreshes these skills automatically when the managed CLI is updated.`,
    "Specs live in the workspace's own `openspec/` root. When none exists, run `openspec init --tools none` at the workspace root; do not install or copy project-local OpenSpec skills, because this profile supplies them.",
  ].join('\n')
}

async function materializeSkills(
  runner: ProcessRunner,
  selection: RuntimeSelection,
  cacheDir: string,
  signal: AbortSignal,
): Promise<SkillCatalog> {
  const cacheRoot = join(cacheDir, SKILL_CACHE_DIRECTORY)
  await mkdir(cacheRoot, { recursive: true })
  const target = join(cacheRoot, selection.version)
  if (!resolve(target).startsWith(`${resolve(cacheRoot)}${sep}`)) {
    throw new Error(`${PROVIDER_NAME}: unsafe skill cache path`)
  }
  try {
    return loadCatalog(target, selection.version)
  } catch {
    // Materialize the version from the selected CLI below.
  }
  const staging = await mkdtemp(join(cacheRoot, `${selection.version}-`))
  try {
    const project = join(staging, 'project')
    const home = join(staging, 'home')
    await mkdir(project, { recursive: true })
    for (const directory of ['AppData/Roaming', 'AppData/Local', '.config', '.cache']) {
      await mkdir(join(home, directory), { recursive: true })
    }
    const result = await runner(
      selection.executable,
      ['init', '--tools', 'dsh', '--scope', 'project', '--no-animation', '--no-copilot-cloud'],
      {
        cwd: project,
        env: {
          HOME: home,
          USERPROFILE: home,
          APPDATA: join(home, 'AppData/Roaming'),
          LOCALAPPDATA: join(home, 'AppData/Local'),
          XDG_CONFIG_HOME: join(home, '.config'),
          XDG_CACHE_HOME: join(home, '.cache'),
          OPENSPEC_TELEMETRY: '0',
        },
        timeoutMs: INIT_TIMEOUT_MS,
        maxOutputBytes: INIT_MAX_OUTPUT_BYTES,
        signal,
      },
    )
    if (
      result.error !== undefined ||
      result.timedOut ||
      result.overflowed ||
      result.exitCode !== 0
    ) {
      const detail =
        result.error?.message ??
        (result.timedOut
          ? 'timed out'
          : result.overflowed
            ? 'output limit exceeded'
            : `exit code ${String(result.exitCode)}`)
      throw new Error(`${PROVIDER_NAME}: OpenSpec skill initialization failed (${detail})`)
    }
    loadCatalog(project, selection.version)
    let targetInfo: Awaited<ReturnType<typeof lstat>> | undefined
    try {
      targetInfo = await lstat(target)
    } catch {
      targetInfo = undefined
    }
    if (targetInfo !== undefined) {
      try {
        return loadCatalog(target, selection.version)
      } catch {
        await rm(target, { recursive: true, force: true })
      }
    }
    await rename(project, target)
    return loadCatalog(target, selection.version)
  } finally {
    await rm(staging, { recursive: true, force: true })
  }
}

/** Owns the plugin-delivered OpenSpec skills and their cache materialization. */
export class OpenSpecSkills {
  private catalog: SkillCatalog | undefined
  private pending: { readonly key: string; readonly promise: Promise<void> } | undefined
  private latestKey: string | undefined
  private disposed = false
  private readonly abort = new AbortController()
  private readonly cacheDir: string
  private readonly guidance: string
  private readonly archiveGuidance: string
  private readonly exploreGuidance: string
  private readonly updateGuidance: string
  private readonly reviewers: () => unknown
  private readonly log: (message: string) => void
  private readonly runner: ProcessRunner

  constructor(options: {
    cacheDir: string
    log: (message: string) => void
    runner?: ProcessRunner
    reviewers?: () => unknown
  }) {
    this.cacheDir = options.cacheDir
    this.log = options.log
    this.reviewers = options.reviewers ?? (() => ({}))
    this.runner = options.runner ?? runProcess
    this.guidance = readGuidance({ key: 'delivery', label: 'delivery-guidance.md' })
    this.archiveGuidance = loadArchiveGuidance()
    this.exploreGuidance = loadExploreContextGuidance()
    this.updateGuidance = readGuidance({ key: 'update', label: 'update-polish.md' })
    this.catalog = loadCachedCatalog(options.cacheDir)
  }

  sync(selection: RuntimeSelection): Promise<void> {
    if (this.disposed) return Promise.resolve()
    const key = `${selection.version}\0${selection.executable}`
    this.latestKey = key
    if (this.catalog?.version === selection.version) return Promise.resolve()
    if (this.pending?.key === key) return this.pending.promise
    const promise = (async () => {
      try {
        const catalog = await materializeSkills(
          this.runner,
          selection,
          this.cacheDir,
          this.abort.signal,
        )
        if (!this.disposed && this.latestKey === key) this.catalog = catalog
      } catch (error: unknown) {
        if (!this.disposed && this.latestKey === key) {
          this.log(
            `OpenSpec skill sync failed: ${error instanceof Error ? error.message : String(error)}`,
          )
        }
      }
    })()
    this.pending = { key, promise }
    void promise.finally(() => {
      if (this.pending?.key === key) this.pending = undefined
    })
    return promise
  }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    this.abort.abort()
    this.pending = undefined
    this.latestKey = undefined
  }

  provider(): SkillProvider {
    const invocation = { modelInvocable: true, userInvocable: true }
    return {
      name: PROVIDER_NAME,
      list: (): Promise<SkillCandidate[]> => {
        const catalog = this.catalog
        if (catalog === undefined) return Promise.resolve([])
        return Promise.resolve(
          catalog.skills.map((skill) => ({
            name: skill.name,
            description: skill.description,
            invocation,
            provider: PROVIDER_NAME,
            source: 'bundled',
            resourceBase: {
              kind: 'directory',
              path: dirname(skill.file).replaceAll('\\', '/'),
            },
            rank: BUNDLED_SKILL_RANK,
            locator: skill.file,
          })),
        )
      },
      get: async (loaded, options) => {
        const catalog = this.catalog
        const skill = catalog?.skills.find((entry) => entry.name === loaded.name)
        if (catalog === undefined || skill === undefined) return undefined
        const raw = await readFile(skill.file, { encoding: 'utf8', signal: options.signal })
        return {
          name: skill.name,
          description: skill.description,
          invocation,
          provider: PROVIDER_NAME,
          source: 'bundled',
          resourceBase: {
            kind: 'directory',
            path: dirname(skill.file).replaceAll('\\', '/'),
          },
          content: `${stripFrontmatter(raw)}${
            GUIDANCE_SKILLS.has(skill.name)
              ? `\n\n${this.guidance}\n${formatReviewerRouting(this.reviewers())}`
              : ''
          }${skill.name === EXPLORE_SKILL ? `\n\n${this.exploreGuidance}` : ''}${
            skill.name === UPDATE_SKILL ? `\n\n${this.updateGuidance}` : ''
          }${
            skill.name === ARCHIVE_SKILL ? `\n\n${this.archiveGuidance}` : ''
          }${adapterNote(catalog.version)}`,
        }
      },
    }
  }
}

interface SkillRegistryService {
  registerProvider(create: () => SkillProvider): void
}

interface SystemPromptService {
  section(section: PromptSection): void
}

function resolveService<T>(ctx: Context, key: string, method: string): T | undefined {
  try {
    const lookedUp =
      typeof (ctx as unknown as { get?: unknown }).get === 'function'
        ? ((ctx as unknown as { get: (name: string) => unknown }).get(key) as T | undefined)
        : undefined
    if (
      lookedUp !== undefined &&
      typeof (lookedUp as Record<string, unknown>)[method] === 'function'
    ) {
      return lookedUp
    }
  } catch {
    // The optional Host lookup is unavailable.
  }
  try {
    const direct = (ctx as unknown as Record<string, unknown>)[key] as T | undefined
    if (direct !== undefined && typeof (direct as Record<string, unknown>)[method] === 'function') {
      return direct
    }
  } catch {
    // Direct property access requires a declared injection and may throw.
  }
  return undefined
}

export interface OpenSpecSkillsHandle {
  sync(selection: RuntimeSelection): Promise<void>
  dispose(): void
}

/**
 * Register the plugin-delivered official skills and the change-delegation
 * pointer when the Host exposes the optional skill and prompt services.
 */
export function registerOpenSpecSkills(
  ctx: Context,
  runtime: OpenSpecRuntimeManager,
  log: (message: string) => void,
  options: {
    alwaysOn?: boolean
    runner?: ProcessRunner
    reviewers?: () => unknown
  } = {},
): OpenSpecSkillsHandle {
  let skills: OpenSpecSkills | undefined
  const registry = resolveService<SkillRegistryService>(ctx, 'skills', 'registerProvider')
  const cacheDir = runtime.status().cacheDir ?? runtime.config?.cacheDir
  if (registry !== undefined && cacheDir !== undefined) {
    try {
      const instance = new OpenSpecSkills({
        cacheDir,
        log,
        ...(options.runner === undefined ? {} : { runner: options.runner }),
        ...(options.reviewers === undefined ? {} : { reviewers: options.reviewers }),
      })
      skills = instance
      registry.registerProvider(() => instance.provider())
    } catch (error: unknown) {
      log(
        `OpenSpec skills were not registered: ${
          error instanceof Error ? error.message : String(error)
        }`,
      )
      skills = undefined
    }
  } else if (registry !== undefined) {
    log('OpenSpec skills were not registered: the runtime cache directory is unavailable.')
  }
  const systemPrompt = resolveService<SystemPromptService>(ctx, 'systemPrompt', 'section')
  if (options.alwaysOn !== false && systemPrompt !== undefined) {
    try {
      const section: PromptSection = {
        name: SECTION_NAME,
        order: SECTION_ORDER,
        text: readGuidance({ key: 'delegation', label: 'change-delegation.md' }),
        interpolate: false,
      }
      systemPrompt.section(section)
    } catch (error: unknown) {
      log(
        `OpenSpec change-delegation section was not registered: ${
          error instanceof Error ? error.message : String(error)
        }`,
      )
    }
  }
  return {
    sync: (selection) => skills?.sync(selection) ?? Promise.resolve(),
    dispose: () => skills?.dispose(),
  }
}
