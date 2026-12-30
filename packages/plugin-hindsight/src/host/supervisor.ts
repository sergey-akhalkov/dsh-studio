/** Hindsight process supervision, isolated stores and bounded health recovery. */
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import {
  accessSync,
  constants,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { connect } from 'node:net'
import { join, resolve } from 'node:path'
import { terminateProcessesReferencingDirectory } from './runtime-manager.js'

export type HindsightMode = 'standalone' | 'cluster'

export type SupervisorState =
  'stopped' | 'starting' | 'ready' | 'restarting' | 'unavailable' | 'conflict' | 'problem'

export interface StoreLayout {
  readonly mode: HindsightMode
  readonly activationId: string | null
  readonly homeDir: string
  readonly dataDir: string
  readonly storeMarker: string
}

export interface StoreProbeResult {
  readonly ok: boolean
  readonly reason?: 'corrupt' | 'locked' | 'unreadable' | 'detached'
  readonly message?: string
}

export interface ManagedChildProcess {
  readonly pid?: number
  kill(signal?: NodeJS.Signals | number): void
  onceExit(listener: (code: number | null, signal: NodeJS.Signals | null) => void): void
  unref?(): void
}

export interface ProcessLaunchSpec {
  readonly command: string
  readonly args: readonly string[]
  readonly cwd: string
  readonly env: NodeJS.ProcessEnv
}

export interface ProcessLauncher {
  launch(spec: ProcessLaunchSpec): ManagedChildProcess
}

export interface HealthProblem {
  readonly code: 'provider-credential' | 'provider-quota'
  readonly message: string
}

export interface HealthResult {
  readonly healthy: boolean
  readonly version?: string
  readonly databaseConnected?: boolean
  readonly problem?: HealthProblem
  readonly reason?: string
}

export interface HindsightSupervisorOptions {
  readonly rootDir: string
  readonly mode: HindsightMode
  readonly port: number
  readonly runtimeVersion?: string
  /** Staged runtime generation directory containing the venv. */
  readonly runtimeDirectory?: string
  readonly processCommand?: string
  readonly processArgs?: readonly string[]
  readonly launcher?: ProcessLauncher
  readonly healthCheck?: (
    baseUrl: string,
    context: { layout: StoreLayout },
  ) => Promise<HealthResult>
  readonly storeProbe?: (layout: StoreLayout) => Promise<StoreProbeResult>
  readonly portOccupied?: (host: string, port: number) => Promise<boolean>
  readonly healthIntervalMs?: number
  readonly healthFailureThreshold?: number
  /** Bounded readiness wait for a newly launched process before the first restart. */
  readonly startupTimeoutMs?: number
  readonly startupPollIntervalMs?: number
  readonly restartBaseDelayMs?: number
  readonly restartMaxDelayMs?: number
  readonly now?: () => Date
  readonly env?: NodeJS.ProcessEnv
}

export interface HindsightSupervisorStatus {
  readonly mode: HindsightMode
  readonly state: SupervisorState
  readonly layout?: StoreLayout
  readonly pid?: number
  readonly version?: string
  readonly restartAttempts: number
  readonly nextRestartAt?: number
  readonly reason?: string
  readonly problem?: HealthProblem
  readonly recovery?: string
}

export const STANDALONE_STORE_MARKER = '.dsh-hindsight-store.json'
export const STANDALONE_LOCK_FILE = '.lock'
export const STANDALONE_DETACHED_MARKER = '.dsh-hindsight-cluster-configured'
export const CLUSTER_ACTIVATION_MARKER = 'activation.json'
export const MEMORY_PROVIDER_CREDENTIAL = 'provider-credential'
export const MEMORY_PROVIDER_QUOTA = 'provider-quota'

const LOOPBACK_HOST = '127.0.0.1'

function defaultProcessLauncher(): ProcessLauncher {
  return {
    launch(spec) {
      const child = spawn(spec.command, [...spec.args], {
        cwd: spec.cwd,
        env: spec.env,
        stdio: ['ignore', 'ignore', 'pipe'],
        windowsHide: true,
      })
      child.stderr?.on('data', () => undefined)
      return {
        ...(child.pid === undefined ? {} : { pid: child.pid }),
        kill: (signal) => child.kill(signal as NodeJS.Signals | undefined),
        onceExit: (listener) => {
          child.once('exit', (code, signal) => listener(code, signal))
        },
        unref: () => child.unref(),
      }
    },
  }
}

/** Resolve the mode-specific store without ever mixing standalone and cluster data. */
export function resolveStoreLayout(
  rootDir: string,
  mode: HindsightMode,
  activationId: string | null = null,
): StoreLayout {
  const root = resolve(rootDir)
  if (mode === 'standalone') {
    const base = join(root, 'standalone')
    return {
      mode,
      activationId: null,
      homeDir: join(base, 'home'),
      dataDir: join(base, 'data'),
      storeMarker: join(base, STANDALONE_STORE_MARKER),
    }
  }
  const id = activationId ?? randomUUID()
  const base = join(root, 'cluster', 'activations', id)
  return {
    mode,
    activationId: id,
    homeDir: join(base, 'home'),
    dataDir: join(base, 'data'),
    storeMarker: join(base, CLUSTER_ACTIVATION_MARKER),
  }
}

/** Preserve the standalone store untouched while explicitly detaching it for cluster mode. */
export function detachStandaloneStore(rootDir: string, now: () => Date = () => new Date()): void {
  const base = join(resolve(rootDir), 'standalone')
  mkdirSync(base, { recursive: true })
  writeFileSync(
    join(base, STANDALONE_DETACHED_MARKER),
    JSON.stringify({ schemaVersion: 1, mode: 'cluster', detachedAt: now().toISOString() }, null, 2),
    'utf8',
  )
}

export function isStandaloneStoreDetached(rootDir: string): boolean {
  return existsSync(join(resolve(rootDir), 'standalone', STANDALONE_DETACHED_MARKER))
}

/** Explicit operator reconfiguration back to standalone; never called automatically. */
export function clearStandaloneStoreDetachment(rootDir: string): boolean {
  const marker = join(resolve(rootDir), 'standalone', STANDALONE_DETACHED_MARKER)
  if (!existsSync(marker)) return false
  rmSync(marker, { force: true })
  return true
}

function defaultPortOccupied(host: string, port: number): Promise<boolean> {
  return new Promise((resolvePromise) => {
    const socket = connect({ host, port })
    const finish = (occupied: boolean): void => {
      socket.removeAllListeners()
      socket.destroy()
      resolvePromise(occupied)
    }
    socket.setTimeout(800)
    socket.once('connect', () => finish(true))
    socket.once('timeout', () => finish(true))
    socket.once('error', () => finish(false))
  })
}

function parseVersionBody(text: string): string | undefined {
  const trimmed = text.trim()
  if (trimmed === '') return undefined
  try {
    const parsed = JSON.parse(trimmed) as unknown
    if (
      typeof parsed === 'object' &&
      parsed !== null &&
      (typeof (parsed as { version?: unknown }).version === 'string' ||
        typeof (parsed as { api_version?: unknown }).api_version === 'string')
    ) {
      return ((parsed as { version?: string }).version ??
        (parsed as { api_version?: string }).api_version) as string
    }
    if (typeof parsed === 'string') return parsed
  } catch {
    return trimmed.split(/\s+/u)[0]
  }
  return undefined
}

function classifyProblem(status: number, text: string): HealthProblem | undefined {
  const lower = text.toLowerCase()
  if (
    status === 401 ||
    status === 403 ||
    /(invalid api key|api key.*invalid|credential|unauthori[sz]ed|authentication failed)/u.test(
      lower,
    )
  ) {
    return {
      code: MEMORY_PROVIDER_CREDENTIAL as HealthProblem['code'],
      message: 'Hindsight cannot authenticate with the configured LLM provider credential',
    }
  }
  if (
    status === 402 ||
    status === 429 ||
    /(quota|insufficient[_ ]balance|rate limit|billing|exceeded.*limit)/u.test(lower)
  ) {
    return {
      code: MEMORY_PROVIDER_QUOTA as HealthProblem['code'],
      message: 'Hindsight reported an LLM provider quota or rate-limit failure',
    }
  }
  return undefined
}

async function defaultHealthCheck(
  baseUrl: string,
  expectedVersion?: string,
): Promise<HealthResult> {
  let version: string | undefined
  try {
    const versionResponse = await fetch(`${baseUrl}/version`, {
      signal: AbortSignal.timeout(1500),
    })
    const text = await versionResponse.text()
    const problem = classifyProblem(versionResponse.status, text)
    if (problem !== undefined) return { healthy: false, problem }
    if (!versionResponse.ok) {
      return { healthy: false, reason: `version endpoint answered HTTP ${versionResponse.status}` }
    }
    version = parseVersionBody(text)
    if (version === undefined || version === '') {
      return { healthy: false, reason: 'version endpoint returned no version' }
    }
    if (expectedVersion !== undefined && version !== expectedVersion) {
      return {
        healthy: false,
        version,
        reason: `Hindsight version ${version} does not match runtime ${expectedVersion}`,
      }
    }
  } catch (error) {
    return {
      healthy: false,
      reason: `version check failed: ${error instanceof Error ? error.message : 'unreachable'}`,
    }
  }

  try {
    const healthResponse = await fetch(`${baseUrl}/health`, {
      signal: AbortSignal.timeout(1500),
    })
    const text = await healthResponse.text()
    const problem = classifyProblem(healthResponse.status, text)
    if (problem !== undefined) return { healthy: false, version, problem }
    if (!healthResponse.ok) {
      return {
        healthy: false,
        version,
        reason: `health endpoint answered HTTP ${healthResponse.status}`,
      }
    }
    let parsed: unknown
    try {
      parsed = JSON.parse(text)
    } catch {
      return { healthy: false, version, reason: 'health endpoint returned invalid JSON' }
    }
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      return { healthy: false, version, reason: 'health endpoint returned no health object' }
    }
    const health = parsed as Record<string, unknown>
    const status = typeof health.status === 'string' ? health.status.toLowerCase() : undefined
    const healthyFlag =
      health.healthy === true || status === 'healthy' || status === 'ok' || status === 'ready'
    const database = health.database
    const databaseConnected =
      database === 'connected' ||
      health.database_connected === true ||
      (typeof database === 'object' &&
        database !== null &&
        !Array.isArray(database) &&
        (database as { connected?: unknown }).connected === true)
    if (!healthyFlag) {
      return { healthy: false, version, reason: 'health endpoint reports an unhealthy state' }
    }
    if (!databaseConnected) {
      return { healthy: false, version, reason: 'health endpoint reports no connected database' }
    }
    return { healthy: true, version, databaseConnected: true }
  } catch (error) {
    return {
      healthy: false,
      version,
      reason: `health check failed: ${error instanceof Error ? error.message : 'unreachable'}`,
    }
  }
}

function probeStandaloneStore(layout: StoreLayout): StoreProbeResult {
  const standaloneRoot = resolve(layout.homeDir, '..')
  if (existsSync(join(standaloneRoot, STANDALONE_DETACHED_MARKER))) {
    return {
      ok: false,
      reason: 'detached',
      message:
        'standalone store is preserved but detached while this PC is configured for a cluster',
    }
  }
  const homeExists = existsSync(layout.homeDir)
  const dataExists = existsSync(layout.dataDir)
  if (
    !homeExists &&
    !dataExists &&
    !existsSync(layout.storeMarker) &&
    !existsSync(standaloneRoot)
  ) {
    return { ok: true }
  }
  if (!existsSync(layout.storeMarker)) {
    return { ok: false, reason: 'corrupt', message: 'standalone store marker is missing' }
  }
  try {
    const marker = JSON.parse(readFileSync(layout.storeMarker, 'utf8')) as unknown
    if (
      typeof marker !== 'object' ||
      marker === null ||
      (marker as { schemaVersion?: unknown }).schemaVersion !== 1 ||
      (marker as { initialized?: unknown }).initialized !== true
    ) {
      return { ok: false, reason: 'corrupt', message: 'standalone store marker is invalid' }
    }
  } catch {
    return { ok: false, reason: 'corrupt', message: 'standalone store marker is unreadable' }
  }
  if (!homeExists || !dataExists) {
    return { ok: false, reason: 'corrupt', message: 'standalone store directories are incomplete' }
  }
  if (existsSync(join(layout.dataDir, STANDALONE_LOCK_FILE))) {
    return { ok: false, reason: 'locked', message: 'standalone store is locked by another process' }
  }
  try {
    accessSync(layout.dataDir, constants.R_OK | constants.W_OK)
  } catch {
    return { ok: false, reason: 'unreadable', message: 'standalone store is not readable' }
  }
  return { ok: true }
}

/**
 * One plugin-owned Hindsight process. Cluster activations use fresh isolated
 * directories; standalone reopens its one durable store and never initializes
 * an empty replacement when that store is damaged.
 */
export class HindsightSupervisor {
  private readonly options: HindsightSupervisorOptions
  private readonly launcher: ProcessLauncher
  private readonly cleansDetachedProcesses: boolean
  private readonly portOccupied: (host: string, port: number) => Promise<boolean>
  private readonly healthFailureThreshold: number
  private readonly healthIntervalMs: number
  private readonly startupTimeoutMs: number
  private readonly startupPollIntervalMs: number
  private readonly restartBaseDelayMs: number
  private readonly restartMaxDelayMs: number
  private mode: HindsightMode
  private state: SupervisorState = 'stopped'
  private layoutValue: StoreLayout | undefined
  private child: ManagedChildProcess | undefined
  private healthTimer: ReturnType<typeof setInterval> | undefined
  private restartTimer: ReturnType<typeof setTimeout> | undefined
  private restartAttempts = 0
  private consecutiveFailures = 0
  private nextRestartAt: number | undefined
  private reason: string | undefined
  private problem: HealthProblem | undefined
  private version: string | undefined
  private stopping = false
  private startingPromise: Promise<boolean> | undefined
  private restartCleanup: Promise<void> | undefined

  constructor(options: HindsightSupervisorOptions) {
    if (typeof options.rootDir !== 'string' || options.rootDir.trim() === '') {
      throw new Error('Hindsight supervisor requires a root directory')
    }
    if (!Number.isInteger(options.port) || options.port <= 0 || options.port > 65_535) {
      throw new Error('Hindsight supervisor requires a valid loopback port')
    }
    this.options = options
    this.mode = options.mode
    this.launcher = options.launcher ?? defaultProcessLauncher()
    this.cleansDetachedProcesses = options.launcher === undefined
    this.portOccupied = options.portOccupied ?? defaultPortOccupied
    this.healthFailureThreshold = Math.max(1, options.healthFailureThreshold ?? 3)
    this.healthIntervalMs = options.healthIntervalMs ?? 30_000
    this.startupTimeoutMs = Math.max(1, options.startupTimeoutMs ?? 60_000)
    this.startupPollIntervalMs = Math.max(1, options.startupPollIntervalMs ?? 250)
    this.restartBaseDelayMs = Math.max(1, options.restartBaseDelayMs ?? 1_000)
    this.restartMaxDelayMs = Math.max(this.restartBaseDelayMs, options.restartMaxDelayMs ?? 60_000)
  }

  get modeValue(): HindsightMode {
    return this.mode
  }

  get storeLayout(): StoreLayout | undefined {
    return this.layoutValue
  }

  status(): HindsightSupervisorStatus {
    return {
      mode: this.mode,
      state: this.state,
      ...(this.layoutValue === undefined ? {} : { layout: this.layoutValue }),
      ...(this.child?.pid === undefined ? {} : { pid: this.child.pid }),
      ...(this.version === undefined ? {} : { version: this.version }),
      restartAttempts: this.restartAttempts,
      ...(this.nextRestartAt === undefined ? {} : { nextRestartAt: this.nextRestartAt }),
      ...(this.reason === undefined ? {} : { reason: this.reason }),
      ...(this.problem === undefined ? {} : { problem: this.problem }),
      ...(this.state === 'unavailable' || this.state === 'problem'
        ? {
            recovery:
              this.state === 'problem'
                ? 'Check the LLM provider credential or quota, then retry memory activation.'
                : 'Repair or restore the reported standalone store from a backup; an empty replacement is never created.',
          }
        : {}),
    }
  }

  private baseUrl(): string {
    return `http://${LOOPBACK_HOST}:${this.options.port}`
  }

  private prepareClusterLayout(): StoreLayout {
    const layout = resolveStoreLayout(this.options.rootDir, 'cluster')
    mkdirSync(layout.homeDir, { recursive: true })
    mkdirSync(layout.dataDir, { recursive: true })
    writeFileSync(
      layout.storeMarker,
      JSON.stringify(
        {
          schemaVersion: 1,
          mode: 'cluster',
          activationId: layout.activationId,
          createdAt: (this.options.now ?? (() => new Date()))().toISOString(),
        },
        null,
        2,
      ),
      'utf8',
    )
    return layout
  }

  private async prepareStandaloneLayout(): Promise<
    { ok: true; layout: StoreLayout } | { ok: false; result: StoreProbeResult }
  > {
    const layout = resolveStoreLayout(this.options.rootDir, 'standalone')
    if (isStandaloneStoreDetached(this.options.rootDir)) {
      return {
        ok: false,
        result: {
          ok: false,
          reason: 'detached',
          message:
            'standalone store is preserved but detached while this PC is configured for a cluster',
        },
      }
    }
    const probe = this.options.storeProbe ?? probeStandaloneStore
    const exists = existsSync(join(resolve(this.options.rootDir), 'standalone'))
    if (!exists) {
      // The first standalone start creates the one durable store and its marker.
      mkdirSync(layout.homeDir, { recursive: true })
      mkdirSync(layout.dataDir, { recursive: true })
      writeFileSync(
        layout.storeMarker,
        JSON.stringify(
          {
            schemaVersion: 1,
            initialized: true,
            createdAt: (this.options.now ?? (() => new Date()))().toISOString(),
          },
          null,
          2,
        ),
        'utf8',
      )
    }
    const result = await probe(layout)
    if (!result.ok) return { ok: false, result }
    return { ok: true, layout }
  }

  private processEnvironment(layout: StoreLayout): NodeJS.ProcessEnv {
    const instanceName =
      layout.mode === 'standalone'
        ? 'dsh-hindsight-standalone'
        : `dsh-hindsight-cluster-${layout.activationId ?? 'activation'}`
    return {
      ...(this.options.env ?? process.env),
      HINDSIGHT_API_HOST: LOOPBACK_HOST,
      HINDSIGHT_API_PORT: String(this.options.port),
      HINDSIGHT_API_DATABASE_URL: `pg0://${instanceName}?data_dir=${encodeURIComponent(layout.dataDir)}`,
      HINDSIGHT_HOME: layout.homeDir,
      HINDSIGHT_DATA_DIR: layout.dataDir,
      HINDSIGHT_EMBED_DAEMON_IDLE_TIMEOUT: '0',
      HINDSIGHT_EMBED_IDLE_TIMEOUT_SECONDS: '0',
      HINDSIGHT_API_IDLE_TIMEOUT_SECONDS: '0',
      HINDSIGHT_DISABLE_UPDATE_CHECK: '1',
      HINDSIGHT_EMBED_AUTO_UPDATE: '0',
      HINDSIGHT_AUTO_UPDATE: '0',
      HINDSIGHT_API_ENABLE_DOCUMENT_EXPORT_API: 'true',
      HINDSIGHT_API_ENABLE_DOCUMENT_IMPORT_API: 'true',
      HINDSIGHT_API_WORKER_ENABLED: 'true',
      PYTHONDONTWRITEBYTECODE: '1',
    }
  }

  private launchProcess(layout: StoreLayout): void {
    const runtimeDirectory =
      this.options.runtimeDirectory ?? join(this.options.rootDir, 'runtime', 'current')
    const apiExecutable = process.platform === 'win32' ? 'hindsight-api.exe' : 'hindsight-api'
    const command =
      this.options.processCommand ??
      join(
        runtimeDirectory,
        'venv',
        process.platform === 'win32' ? 'Scripts' : 'bin',
        apiExecutable,
      )
    const args = this.options.processArgs ?? [
      '--host',
      LOOPBACK_HOST,
      '--port',
      String(this.options.port),
    ]
    const child = this.launcher.launch({
      command,
      args,
      cwd: layout.homeDir,
      env: this.processEnvironment(layout),
    })
    this.child = child
    child.onceExit((code, signal) => {
      if (this.child !== child) return
      this.child = undefined
      this.clearHealthTimer()
      if (this.stopping || this.state === 'stopped' || this.problem !== undefined) return
      this.reason = `Hindsight process exited (${code ?? signal ?? 'unknown'})`
      this.scheduleRestart()
    })
  }

  private clearHealthTimer(): void {
    if (this.healthTimer !== undefined) {
      clearInterval(this.healthTimer)
      this.healthTimer = undefined
    }
  }

  private clearRestartTimer(): void {
    if (this.restartTimer !== undefined) {
      clearTimeout(this.restartTimer)
      this.restartTimer = undefined
    }
    this.nextRestartAt = undefined
  }

  private stopOwnedProcess(): void {
    const child = this.child
    this.child = undefined
    if (child === undefined) return
    try {
      child.kill('SIGTERM')
    } catch {
      // The owned process may already have exited.
    }
  }

  private scheduleRestart(): void {
    this.clearHealthTimer()
    this.stopOwnedProcess()
    const layout = this.layoutValue
    if (layout !== undefined && this.cleansDetachedProcesses) {
      this.restartCleanup = terminateProcessesReferencingDirectory(layout.dataDir).catch(
        () => undefined,
      )
    }
    this.consecutiveFailures = 0
    if (this.restartAttempts === 0) this.restartAttempts = 1
    else this.restartAttempts += 1
    const delay = Math.min(
      this.restartMaxDelayMs,
      this.restartBaseDelayMs * 2 ** Math.max(0, this.restartAttempts - 1),
    )
    this.state = 'restarting'
    this.nextRestartAt = Date.now() + delay
    this.clearRestartTimer()
    this.nextRestartAt = Date.now() + delay
    this.restartTimer = setTimeout(() => {
      this.restartTimer = undefined
      this.nextRestartAt = undefined
      void this.restartAfterBackoff()
    }, delay)
    this.restartTimer.unref()
  }

  private async restartAfterBackoff(): Promise<void> {
    if (this.stopping || this.state !== 'restarting') return
    const cleanup = this.restartCleanup
    this.restartCleanup = undefined
    if (cleanup !== undefined) await cleanup
    if (this.stopping || this.state !== 'restarting') return
    const layout = this.layoutValue
    if (layout === undefined) return
    this.state = 'starting'
    try {
      if (await this.portOccupied(LOOPBACK_HOST, this.options.port)) {
        this.state = 'conflict'
        this.reason = `port ${this.options.port} is held by another listener; refusing to reuse or terminate it`
        return
      }
    } catch {
      // A failed probe leaves the normal health path to report unreachable.
    }
    this.launchProcess(layout)
    await this.verifyStartupHealthOrFail(layout)
  }

  private async verifyStartupHealthOrFail(layout: StoreLayout): Promise<boolean> {
    const check =
      this.options.healthCheck ??
      ((baseUrl: string) => defaultHealthCheck(baseUrl, this.options.runtimeVersion))
    const deadline = Date.now() + this.startupTimeoutMs
    let last: HealthResult = {
      healthy: false,
      reason: 'Hindsight did not become healthy before the startup deadline',
    }
    for (;;) {
      if (this.stopping || this.child === undefined) return false
      let result: HealthResult
      try {
        result = await check(this.baseUrl(), { layout })
      } catch (error) {
        result = {
          healthy: false,
          reason: error instanceof Error ? error.message : 'health check failed',
        }
      }
      if (result.healthy) {
        this.state = 'ready'
        this.reason = undefined
        this.consecutiveFailures = 0
        this.restartAttempts = 0
        this.version = result.version
        if (this.healthIntervalMs > 0) {
          this.clearHealthTimer()
          this.healthTimer = setInterval(() => {
            void this.checkHealth()
          }, this.healthIntervalMs)
          this.healthTimer.unref()
        }
        return true
      }
      if (result.problem !== undefined) {
        this.handleUnhealthy(result)
        return false
      }
      last = result
      const remaining = deadline - Date.now()
      if (remaining <= 0) {
        this.handleUnhealthy(last)
        return false
      }
      await new Promise<void>((resolve) =>
        setTimeout(resolve, Math.min(this.startupPollIntervalMs, remaining)),
      )
    }
  }

  private handleUnhealthy(result: HealthResult): void {
    if (result.problem !== undefined) {
      this.problem = result.problem
      this.state = 'problem'
      this.reason = result.problem.message
      this.clearRestartTimer()
      this.clearHealthTimer()
      this.stopOwnedProcess()
      return
    }
    this.consecutiveFailures += 1
    this.reason = result.reason ?? 'Hindsight health check failed'
    if (this.consecutiveFailures >= this.healthFailureThreshold) {
      this.scheduleRestart()
    } else if (this.state === 'starting') {
      this.state = 'restarting'
      this.scheduleRestart()
    }
  }

  /** Run one health check against this supervisor's private loopback endpoint. */
  async checkHealth(): Promise<HindsightSupervisorStatus> {
    if (this.state === 'stopped' || this.state === 'unavailable' || this.state === 'problem') {
      return this.status()
    }
    const layout = this.layoutValue
    if (layout === undefined) return this.status()
    const check =
      this.options.healthCheck ??
      ((baseUrl: string) => defaultHealthCheck(baseUrl, this.options.runtimeVersion))
    let result: HealthResult
    try {
      result = await check(this.baseUrl(), { layout })
    } catch (error) {
      result = {
        healthy: false,
        reason: error instanceof Error ? error.message : 'health check failed',
      }
    }
    if (result.healthy) {
      this.state = 'ready'
      this.reason = undefined
      this.consecutiveFailures = 0
      this.restartAttempts = 0
      this.version = result.version
    } else {
      this.handleUnhealthy(result)
    }
    return this.status()
  }

  /** Start one activation; never creates a fresh standalone store over an existing damaged one. */
  async start(): Promise<HindsightSupervisorStatus> {
    if (this.startingPromise !== undefined) {
      await this.startingPromise
      return this.status()
    }
    const starting = this.startInternal()
    this.startingPromise = starting
    try {
      await starting
      return this.status()
    } finally {
      if (this.startingPromise === starting) this.startingPromise = undefined
    }
  }

  private async startInternal(): Promise<boolean> {
    this.stopping = false
    this.problem = undefined
    this.reason = undefined
    this.version = undefined
    this.clearRestartTimer()
    this.clearHealthTimer()
    if (this.layoutValue === undefined) {
      if (this.mode === 'cluster') {
        this.layoutValue = this.prepareClusterLayout()
      } else {
        const prepared = await this.prepareStandaloneLayout()
        if (!prepared.ok) {
          this.state = 'unavailable'
          this.reason = prepared.result.message ?? 'standalone store is unavailable'
          return false
        }
        this.layoutValue = prepared.layout
      }
    }
    const layout = this.layoutValue
    if (layout === undefined) return false
    this.state = 'starting'
    try {
      if (await this.portOccupied(LOOPBACK_HOST, this.options.port)) {
        this.state = 'conflict'
        this.reason = `port ${this.options.port} is held by another listener; refusing to reuse or terminate it`
        return false
      }
    } catch {
      // Probe failure is handled by endpoint health below.
    }
    this.launchProcess(layout)
    return await this.verifyStartupHealthOrFail(layout)
  }

  /** Stop only the plugin-owned process and timers; stores are left on disk. */
  async stop(): Promise<void> {
    this.stopping = true
    this.clearHealthTimer()
    this.clearRestartTimer()
    const hadChild = this.child !== undefined
    const restartCleanup = this.restartCleanup
    this.restartCleanup = undefined
    this.stopOwnedProcess()
    const layout = this.layoutValue
    if (
      layout !== undefined &&
      this.cleansDetachedProcesses &&
      (hadChild || restartCleanup !== undefined)
    ) {
      await terminateProcessesReferencingDirectory(layout.dataDir)
    }
    this.state = 'stopped'
  }

  /** Lose writer ownership: stop and drop the activation layout so re-promotion is fresh. */
  async loseOwnership(): Promise<void> {
    await this.stop()
    this.layoutValue = undefined
  }

  /** Switch mode without opening or merging the standalone store from cluster mode. */
  async switchMode(mode: HindsightMode): Promise<void> {
    if (mode === this.mode) return
    await this.stop()
    this.mode = mode
    this.layoutValue = undefined
    this.problem = undefined
    this.reason = undefined
    this.restartAttempts = 0
  }
}

/** Classify provider credential/quota messages for diagnostics without echoing secrets. */
export function classifyProviderFailure(status: number, text: string): HealthProblem | undefined {
  return classifyProblem(status, text)
}
