import { existsSync, statSync } from 'node:fs'
import { dirname, join, resolve, sep } from 'node:path'
import type { TodCredentialsProvider } from './config.js'
import { probeTodVersion } from './process.js'
import type { TodRuntimeManager } from './runtime.js'
import type {
  ExecutableInfo,
  RuntimeComparison,
  RuntimeCopyInfo,
  RuntimeFreshness,
} from './types.js'
import { TodError } from './types.js'
import { binaryName } from './version.js'

export interface TodResolverOptions {
  manager: TodRuntimeManager
  configuredExecutable?: string
  platform?: NodeJS.Platform
  probeVersion?: (executable: string) => Promise<string | undefined>
  credentials?: TodCredentialsProvider
  pathValue?: () => string | undefined
}

function pathDelimiter(platform: NodeJS.Platform): string {
  return platform === 'win32' ? ';' : ':'
}

function quoteForOwnerTerminal(executable: string, platform: NodeJS.Platform): string {
  if (platform === 'win32') return `& '${executable.replaceAll("'", "''")}'`
  return `'${executable.replaceAll("'", "'\\''")}'`
}

/** Owner-run tod configuration command for the selected executable. */
export function loginCommand(
  executable: string,
  platform: NodeJS.Platform = process.platform,
): string {
  if (platform === 'win32') {
    return [
      '& {',
      '  $previousTodXdg = $env:XDG_CONFIG_HOME',
      '  try {',
      "    $env:XDG_CONFIG_HOME = Join-Path $HOME '.config'",
      `    ${quoteForOwnerTerminal(executable, platform)} config set`,
      '  } finally {',
      '    $env:XDG_CONFIG_HOME = $previousTodXdg',
      '  }',
      '}',
    ].join('\n')
  }
  return `env XDG_CONFIG_HOME="$HOME/.config" ${quoteForOwnerTerminal(executable, platform)} config set`
}

/** Resolve the selected tod executable from override, managed cache, then PATH. */
export class TodResolver {
  readonly manager: TodRuntimeManager
  readonly #configured: string | undefined
  readonly #platform: NodeJS.Platform
  readonly #probeVersion: (executable: string) => Promise<string | undefined>
  readonly #credentials: TodCredentialsProvider | undefined
  readonly #pathValue: () => string | undefined
  #configuredInfo: RuntimeCopyInfo | undefined
  #configuredChecked = false

  constructor(options: TodResolverOptions) {
    this.manager = options.manager
    this.#configured =
      options.configuredExecutable === undefined ? undefined : resolve(options.configuredExecutable)
    this.#platform = options.platform ?? process.platform
    this.#credentials = options.credentials
    this.#probeVersion =
      options.probeVersion ??
      (async (executable) =>
        probeTodVersion(executable, { credentials: await this.#credentials?.() }))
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
    const name = binaryName(this.#platform)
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
        throw new TodError(
          `configured OneDev CLI executable "${this.#configured}" could not be resolved or probed`,
          'TOD_UNAVAILABLE',
        )
      return { ...info, source: 'configured' }
    }
    await this.manager.validate()
    if (this.manager.current !== undefined && this.manager.currentVersion !== undefined)
      return { path: this.manager.current, version: this.manager.currentVersion, source: 'managed' }
    const system = await this.#pathCandidate()
    if (system !== null) return { ...system, source: 'system' }
    throw new TodError(
      'no usable OneDev CLI executable is available; call tod_status for runtime diagnostics and installation guidance',
      'TOD_UNAVAILABLE',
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
        selectionError = `configured OneDev CLI executable "${this.#configured}" could not be resolved or probed`
    } else if (managed !== null) selected = { ...managed, source: 'managed' }
    else if (system !== null) selected = { ...system, source: 'system' }
    else selectionError = 'no usable OneDev CLI executable is available'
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
