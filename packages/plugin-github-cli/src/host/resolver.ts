import { existsSync, statSync } from 'node:fs'
import { dirname, join, resolve, sep } from 'node:path'
import { probeGhVersion } from './process.js'
import type { GhRuntimeManager } from './runtime.js'
import type {
  ExecutableInfo,
  RuntimeComparison,
  RuntimeCopyInfo,
  RuntimeFreshness,
} from './types.js'
import { GhError } from './types.js'

export interface GhResolverOptions {
  manager: GhRuntimeManager
  configuredExecutable?: string
  platform?: NodeJS.Platform
  probeVersion?: (executable: string) => Promise<string | undefined>
  pathValue?: () => string | undefined
}

function pathDelimiter(platform: NodeJS.Platform): string {
  return platform === 'win32' ? ';' : ':'
}

function quoteForOwnerTerminal(executable: string, platform: NodeJS.Platform): string {
  if (platform === 'win32') {
    return /\s/u.test(executable) ? `"${executable.replaceAll('"', '""')}"` : executable
  }
  return `'${executable.replaceAll("'", "'\\''")}'`
}

/** Validate a GitHub hostname used in status and login instructions. */
export function validateHostname(hostname: string | undefined): string {
  const host = hostname ?? 'github.com'
  if (
    host.length === 0 ||
    host.length > 253 ||
    !/^[A-Za-z0-9](?:[A-Za-z0-9.-]*[A-Za-z0-9])?(?::[0-9]{1,5})?$/u.test(host)
  )
    throw new GhError(
      'hostname must be a GitHub hostname without URL syntax or whitespace',
      'GH_INVALID_ARGUMENT',
    )
  return host
}

/** Validate an optional `[HOST/]OWNER/REPO` context value. */
export function validateRepoContext(repo: string): string {
  if (
    repo.length === 0 ||
    repo.length > 256 ||
    !/^(?:[A-Za-z0-9.-]+(?::[0-9]{1,5})?\/)?[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/u.test(repo)
  )
    throw new GhError('repo must use [HOST/]OWNER/REPO syntax', 'GH_INVALID_ARGUMENT')
  return repo
}

/** Owner-run browser-login command for the selected executable. */
export function loginCommand(
  executable: string,
  hostname: string | undefined = 'github.com',
  platform: NodeJS.Platform = process.platform,
): string {
  const host = validateHostname(hostname)
  return `${quoteForOwnerTerminal(executable, platform)} auth login --hostname ${host} --web --git-protocol https`
}

/** Resolve the selected gh executable from override, managed cache, then PATH. */
export class GhResolver {
  readonly manager: GhRuntimeManager
  readonly #configured: string | undefined
  readonly #platform: NodeJS.Platform
  readonly #probeVersion: (executable: string) => Promise<string | undefined>
  readonly #pathValue: () => string | undefined
  #configuredInfo: RuntimeCopyInfo | undefined
  #configuredChecked = false

  constructor(options: GhResolverOptions) {
    this.manager = options.manager
    this.#configured =
      options.configuredExecutable === undefined ? undefined : resolve(options.configuredExecutable)
    this.#platform = options.platform ?? process.platform
    this.#probeVersion = options.probeVersion ?? ((executable) => probeGhVersion(executable))
    this.#pathValue = options.pathValue ?? (() => process.env.PATH)
  }

  async #configuredCopy(): Promise<RuntimeCopyInfo | null> {
    if (this.#configured === undefined) return null
    if (this.#configuredChecked) return this.#configuredInfo ?? null
    this.#configuredChecked = true
    const version = await this.#probeVersion(this.#configured)
    if (version === undefined) {
      this.#configuredInfo = undefined
      return null
    }
    this.#configuredInfo = { path: this.#configured, version }
    return this.#configuredInfo
  }

  async #pathCandidate(): Promise<RuntimeCopyInfo | null> {
    const pathValue = this.#pathValue() ?? ''
    const entries = pathValue.split(pathDelimiter(this.#platform)).filter((entry) => entry !== '')
    const name = this.#platform === 'win32' ? 'gh.exe' : 'gh'
    for (const entry of entries) {
      const directory = resolve(entry)
      const candidate = join(directory, name)
      if (this.manager.ownsPath(candidate)) continue
      try {
        if (!existsSync(candidate) || !statSync(candidate).isFile()) continue
      } catch {
        continue
      }
      const version = await this.#probeVersion(candidate)
      if (version !== undefined) return { path: candidate, version }
    }
    return null
  }

  /** Probe the PATH-discovered copy excluding the plugin's managed cache. */
  async systemCopy(): Promise<RuntimeCopyInfo | null> {
    return this.#pathCandidate()
  }

  /** Select and probe the executable used by model-facing tools. */
  async select(): Promise<ExecutableInfo> {
    if (this.#configured !== undefined) {
      const info = await this.#configuredCopy()
      if (info === null)
        throw new GhError(
          `configured GitHub CLI executable "${this.#configured}" could not be resolved or probed`,
          'GH_UNAVAILABLE',
        )
      return { ...info, source: 'configured' }
    }
    await this.manager.validate()
    if (this.manager.current !== undefined && this.manager.currentVersion !== undefined)
      return { path: this.manager.current, version: this.manager.currentVersion, source: 'managed' }
    const system = await this.#pathCandidate()
    if (system !== null) return { ...system, source: 'system' }
    throw new GhError(
      'no usable GitHub CLI executable is available; call gh_status for runtime diagnostics and installation guidance',
      'GH_UNAVAILABLE',
    )
  }

  /** Report every discovered copy, the selected copy, and selection failures. */
  async describe(
    refreshHours: number,
    nowMs?: number,
  ): Promise<{
    comparison: RuntimeComparison
    freshness: RuntimeFreshness
  }> {
    await this.manager.validate()
    const configured = await this.#configuredCopy()
    const managed =
      this.manager.current !== undefined && this.manager.currentVersion !== undefined
        ? { path: this.manager.current, version: this.manager.currentVersion }
        : null
    const system = await this.#pathCandidate()
    const freshness = await this.manager.freshness(refreshHours, nowMs)
    let selected: ExecutableInfo | null = null
    let selectionError: string | undefined
    if (this.#configured !== undefined) {
      if (configured !== null) selected = { ...configured, source: 'configured' }
      else
        selectionError = `configured GitHub CLI executable "${this.#configured}" could not be resolved or probed`
    } else if (managed !== null) selected = { ...managed, source: 'managed' }
    else if (system !== null) selected = { ...system, source: 'system' }
    else selectionError = 'no usable GitHub CLI executable is available'
    return {
      comparison: {
        configured,
        managed,
        system,
        selected,
        ...(selectionError === undefined ? {} : { selectionError }),
        freshness,
      },
      freshness,
    }
  }

  /** Directory of an executable, for process PATH ownership. */
  static directoryOf(executable: string): string {
    return dirname(executable)
  }

  /** Compare path membership without resolving remote execution worlds. */
  static isInside(root: string, executable: string): boolean {
    const base = resolve(root)
    const path = resolve(executable)
    return path === base || path.startsWith(`${base}${sep}`)
  }
}
