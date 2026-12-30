/** Private, checksummed Hindsight runtime generations with staging and rollback. */
import { spawn, spawnSync } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { createServer } from 'node:net'
import { dirname, join, relative, resolve, sep } from 'node:path'
import { unzipSync } from 'fflate'

export type RuntimeErrorCode =
  | 'invalid-config'
  | 'uv-unavailable'
  | 'catalog-unavailable'
  | 'no-compatible-release'
  | 'install-failed'
  | 'checksum-mismatch'
  | 'candidate-failed'
  | 'not-staged'
  | 'backup-unavailable'
  | 'rollback-failed'

export class RuntimeError extends Error {
  readonly code: RuntimeErrorCode

  constructor(code: RuntimeErrorCode, message: string, options?: { cause?: unknown }) {
    super(message, options)
    this.name = 'RuntimeError'
    this.code = code
  }
}

export interface RuntimeCommandResult {
  readonly code: number
  readonly stdout: string
  readonly stderr: string
}

export interface RuntimeCommandOptions {
  readonly cwd?: string
  readonly env?: NodeJS.ProcessEnv
  readonly timeoutMs?: number
}

export interface RuntimeCommandRunner {
  run(
    command: string,
    args: readonly string[],
    options?: RuntimeCommandOptions,
  ): Promise<RuntimeCommandResult>
}

/** Default process runner; output is bounded and failures are reported by exit code. */
export function createRuntimeCommandRunner(
  spawnImpl: typeof spawn = spawn,
  defaultTimeoutMs = 60 * 60_000,
): RuntimeCommandRunner {
  return {
    run(command, args, options = {}) {
      return new Promise((resolvePromise, reject) => {
        const child = spawnImpl(command, [...args], {
          cwd: options.cwd,
          env: options.env,
          stdio: ['ignore', 'pipe', 'pipe'],
        })
        let stdout = ''
        let stderr = ''
        const timeoutMs = options.timeoutMs ?? defaultTimeoutMs
        const timer = setTimeout(() => {
          child.kill()
          reject(
            new RuntimeError(
              'install-failed',
              `${command} ${args[0] ?? ''} timed out after ${timeoutMs} ms`,
            ),
          )
        }, timeoutMs)
        child.stdout?.on('data', (chunk: Buffer) => {
          stdout = `${stdout}${String(chunk)}`.slice(-64_000)
        })
        child.stderr?.on('data', (chunk: Buffer) => {
          stderr = `${stderr}${String(chunk)}`.slice(-64_000)
        })
        child.on('error', (error) => {
          clearTimeout(timer)
          reject(
            new RuntimeError(
              command === 'uv' ||
                command.endsWith(`uv${process.platform === 'win32' ? '.exe' : ''}`)
                ? 'uv-unavailable'
                : 'install-failed',
              `cannot run ${command}: ${error.message}`,
              { cause: error },
            ),
          )
        })
        child.on('close', (code) => {
          clearTimeout(timer)
          resolvePromise({
            code: code ?? 1,
            stdout: stdout.trim(),
            stderr: stderr.trim(),
          })
        })
      })
    },
  }
}

export interface RuntimeReleaseCandidate {
  readonly embed: string
  readonly api: string
  readonly stable: boolean
  readonly compatible: boolean
  readonly python?: string
  readonly uv?: string
}

export interface RuntimeManifest {
  readonly schemaVersion: 1
  readonly generation: string
  readonly embed: string
  readonly api: string
  readonly python: string
  readonly uv: string
  readonly createdAt: string
  readonly checksums: Record<string, string>
}

export interface StagedRuntime {
  readonly id: string
  readonly directory: string
  readonly manifest: RuntimeManifest
}

export interface RuntimeCandidateContext {
  readonly generation: string
  readonly directory: string
  readonly venvDirectory: string
  readonly pythonExecutable: string
  readonly tempDatabaseDirectory: string
  readonly manifest: RuntimeManifest
  /** Machine-local environment for the verified candidate (for example the configured LLM key). */
  readonly env?: NodeJS.ProcessEnv
  readonly run: (
    command: string,
    args: readonly string[],
    options?: RuntimeCommandOptions,
  ) => Promise<RuntimeCommandResult>
}

export type RuntimeCandidateVerifier = (context: RuntimeCandidateContext) => Promise<void>

export interface RuntimeBackupRecord {
  readonly schemaVersion: 1
  readonly backupId: string
  readonly runtimeGeneration: string | null
  readonly dataDir: string
  readonly createdAt: string
  readonly dataChecksum: string
}

export interface RuntimeActivationResult {
  readonly generation: StagedRuntime
  readonly previousGeneration: string | null
  readonly backup?: RuntimeBackupRecord
}

export interface RuntimeRollbackResult {
  readonly backup: RuntimeBackupRecord
  readonly generation: string
}

interface RuntimeCurrentPointer {
  readonly schemaVersion: 1
  readonly generation: string | null
  readonly previousGeneration: string | null
  readonly updatedAt: string
}

export interface RuntimeManagerOptions {
  readonly rootDir: string
  readonly platform?: NodeJS.Platform
  readonly arch?: string
  readonly runner?: RuntimeCommandRunner
  readonly uvPath?: string
  readonly fetchImpl?: typeof fetch
  readonly catalog?: () => Promise<readonly RuntimeReleaseCandidate[]>
  readonly verifyCandidate?: RuntimeCandidateVerifier
  readonly now?: () => Date
}

function stableVersion(version: unknown): version is string {
  return typeof version === 'string' && /^\d+(?:\.\d+)+$/u.test(version)
}

function majorOf(version: string): string {
  return version.split('.')[0] ?? version
}

function minorOf(version: string): string {
  return version.split('.').slice(0, 2).join('.')
}

async function latestStableFromPypi(packageName: string, fetchImpl: typeof fetch): Promise<string> {
  let response: Response
  try {
    response = await fetchImpl(`https://pypi.org/pypi/${encodeURIComponent(packageName)}/json`, {
      signal: AbortSignal.timeout(10_000),
    })
  } catch (error) {
    throw new RuntimeError(
      'catalog-unavailable',
      `cannot query the ${packageName} release catalog: ${error instanceof Error ? error.message : 'network error'}`,
      { cause: error },
    )
  }
  if (!response.ok) {
    throw new RuntimeError(
      'catalog-unavailable',
      `the ${packageName} release catalog answered HTTP ${response.status}`,
    )
  }
  const document = (await response.json()) as {
    info?: { version?: unknown }
    releases?: Record<string, unknown>
  }
  const versions = new Set<string>()
  if (stableVersion(document.info?.version)) versions.add(document.info.version)
  for (const [version, release] of Object.entries(document.releases ?? {})) {
    if (stableVersion(version) && Array.isArray(release) && release.length > 0)
      versions.add(version)
  }
  const sorted = [...versions].sort((left, right) => {
    const a = left.split('.').map(Number)
    const b = right.split('.').map(Number)
    for (let index = 0; index < Math.max(a.length, b.length); index += 1) {
      const difference = (a[index] ?? 0) - (b[index] ?? 0)
      if (difference !== 0) return difference
    }
    return 0
  })
  const latest = sorted.at(-1)
  if (latest === undefined) {
    throw new RuntimeError('no-compatible-release', `no stable release found for ${packageName}`)
  }
  return latest
}

async function defaultCatalog(
  fetchImpl: typeof fetch,
): Promise<readonly RuntimeReleaseCandidate[]> {
  const [embed, api] = await Promise.all([
    latestStableFromPypi('hindsight-embed', fetchImpl),
    latestStableFromPypi('hindsight-api', fetchImpl),
  ])
  return [
    {
      embed,
      api,
      stable: true,
      compatible: minorOf(embed) === minorOf(api) || majorOf(embed) === majorOf(api),
      python: '3.12',
    },
  ]
}

function compareReleaseCandidates(
  left: RuntimeReleaseCandidate,
  right: RuntimeReleaseCandidate,
): number {
  const pack = (candidate: RuntimeReleaseCandidate): number[] =>
    `${candidate.embed}.${candidate.api}`.split('.').map((part) => Number(part) || 0)
  const a = pack(left)
  const b = pack(right)
  for (let index = 0; index < Math.max(a.length, b.length); index += 1) {
    const difference = (a[index] ?? 0) - (b[index] ?? 0)
    if (difference !== 0) return difference
  }
  return 0
}

function sha256(bytes: Uint8Array | string): string {
  return createHash('sha256').update(bytes).digest('hex')
}

function filesUnder(directory: string, prefix = ''): string[] {
  const result: string[] = []
  const entries = readdirSync(join(directory, prefix), { withFileTypes: true }).sort(
    (left, right) => left.name.localeCompare(right.name),
  )
  for (const entry of entries) {
    const relativePath = prefix === '' ? entry.name : `${prefix}/${entry.name}`
    if (entry.isDirectory()) result.push(...filesUnder(directory, relativePath))
    else if (entry.isFile()) result.push(relativePath)
  }
  return result
}

function checksumTree(directory: string, excludes: readonly string[] = []): Record<string, string> {
  const checksums: Record<string, string> = {}
  for (const path of filesUnder(directory)) {
    if (excludes.includes(path)) continue
    checksums[path] = sha256(readFileSync(join(directory, ...path.split('/'))))
  }
  return checksums
}

async function checksumTreeYielding(
  directory: string,
  excludes: readonly string[] = [],
): Promise<Record<string, string>> {
  const checksums: Record<string, string> = {}
  let lastYield = performance.now()
  for (const path of filesUnder(directory)) {
    if (excludes.includes(path)) continue
    checksums[path] = sha256(readFileSync(join(directory, ...path.split('/'))))
    if (performance.now() - lastYield >= 10) {
      await new Promise<void>((resolvePromise) => setImmediate(resolvePromise))
      lastYield = performance.now()
    }
  }
  return checksums
}

function readJson<T>(path: string): T | undefined {
  try {
    return JSON.parse(readFileSync(path, 'utf8')) as T
  } catch {
    return undefined
  }
}

function atomicJson(path: string, value: unknown): void {
  mkdirSync(dirname(path), { recursive: true })
  const temporary = `${path}.${randomUUID()}.tmp`
  writeFileSync(temporary, JSON.stringify(value, null, 2), 'utf8')
  renameSync(temporary, path)
}

function executableName(platform: NodeJS.Platform): string {
  return platform === 'win32' ? 'python.exe' : 'python'
}

function resolveSafe(root: string, relativePath: string): string {
  const target = resolve(root, relativePath)
  const prefix = resolve(root)
  if (target !== prefix && !target.startsWith(`${prefix}${sep}`)) {
    throw new RuntimeError(
      'checksum-mismatch',
      `runtime manifest path escapes its generation: ${relativePath}`,
    )
  }
  return target
}

function validManifest(value: unknown): value is RuntimeManifest {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  const manifest = value as Partial<RuntimeManifest>
  return (
    manifest.schemaVersion === 1 &&
    typeof manifest.generation === 'string' &&
    typeof manifest.embed === 'string' &&
    typeof manifest.api === 'string' &&
    typeof manifest.python === 'string' &&
    typeof manifest.uv === 'string' &&
    typeof manifest.createdAt === 'string' &&
    typeof manifest.checksums === 'object' &&
    manifest.checksums !== null &&
    !Array.isArray(manifest.checksums)
  )
}

function copyDirectory(source: string, destination: string): void {
  mkdirSync(dirname(destination), { recursive: true })
  if (!existsSync(source)) {
    mkdirSync(destination, { recursive: true })
    return
  }
  cpSync(source, destination, { recursive: true, force: false, errorOnExist: true })
}

function locateOnPath(executable: string, platform: NodeJS.Platform): string | undefined {
  const pathValue = process.env.PATH ?? process.env.Path ?? ''
  const extensions =
    platform === 'win32'
      ? (process.env.PATHEXT ?? '.EXE;.CMD;.BAT;.COM').split(';').filter(Boolean)
      : ['']
  for (const directory of pathValue.split(platform === 'win32' ? ';' : ':')) {
    if (directory === '') continue
    for (const extension of extensions) {
      const candidate = join(directory, `${executable}${extension}`)
      if (existsSync(candidate)) return candidate
    }
  }
  return undefined
}

async function freeLoopbackPort(): Promise<number> {
  const server = createServer()
  await new Promise<void>((resolvePromise, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => resolvePromise())
  })
  const address = server.address()
  const port = typeof address === 'object' && address !== null ? address.port : 0
  await new Promise<void>((resolvePromise) => server.close(() => resolvePromise()))
  return port
}

function removeTempDirectory(path: string): void {
  try {
    rmSync(path, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
  } catch {
    // A just-stopped embedded database can briefly hold a Windows handle; the
    // verified candidate stays valid and a later pass can sweep the temp tree.
  }
}

async function renameDirectoryWithRetry(from: string, to: string): Promise<void> {
  for (let attempt = 0; attempt < 20; attempt += 1) {
    try {
      renameSync(from, to)
      return
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code
      if ((code === 'EBUSY' || code === 'EPERM' || code === 'EACCES') && attempt < 19) {
        await new Promise((resolvePromise) => setTimeout(resolvePromise, 250))
        continue
      }
      throw error
    }
  }
}

/**
 * Stop the detached cmd/postgres processes pg0 leaves behind when a Hindsight
 * API is terminated. Their command lines name the store's data directory, so
 * only processes started for that exact store match (pg0 uses forward slashes).
 */
export async function terminateProcessesReferencingDirectory(directory: string): Promise<void> {
  if (process.platform !== 'win32') return
  const needle = resolve(directory).replaceAll("'", "''")
  const script = [
    `$needle = '${needle}'.Replace('\\', '/')`,
    "Get-CimInstance Win32_Process -Filter \"Name='postgres.exe' OR Name='cmd.exe'\" |",
    "  Where-Object { $_.CommandLine -and $_.CommandLine.Replace('\\', '/').IndexOf($needle, [System.StringComparison]::OrdinalIgnoreCase) -ge 0 } |",
    '  ForEach-Object { taskkill /PID $_.ProcessId /T /F | Out-Null }',
  ].join('\n')
  await new Promise<void>((resolvePromise) => {
    const killer = spawn(
      'powershell.exe',
      ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', script],
      { stdio: 'ignore', windowsHide: true },
    )
    const timer = setTimeout(() => {
      killer.kill()
      resolvePromise()
    }, 15_000)
    const done = () => {
      clearTimeout(timer)
      resolvePromise()
    }
    killer.once('exit', done)
    killer.once('error', done)
  })
}

/** Verify the staged candidate by opening a real temporary Hindsight DB and checking health/version. */
async function verifyCandidateOnTemporaryDatabase(context: RuntimeCandidateContext): Promise<void> {
  const executableName = process.platform === 'win32' ? 'hindsight-api.exe' : 'hindsight-api'
  const apiExecutable = join(dirname(context.pythonExecutable), executableName)
  if (!existsSync(apiExecutable)) {
    throw new RuntimeError(
      'candidate-failed',
      `staged Hindsight API executable is missing beside the candidate Python environment`,
    )
  }
  const port = await freeLoopbackPort()
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    ...(context.env ?? {}),
    HINDSIGHT_API_HOST: '127.0.0.1',
    HINDSIGHT_API_PORT: String(port),
    HINDSIGHT_API_DATABASE_URL: `pg0://candidate-${randomUUID()}?data_dir=${encodeURIComponent(context.tempDatabaseDirectory)}`,
    HINDSIGHT_HOME: context.tempDatabaseDirectory,
    HINDSIGHT_DATA_DIR: context.tempDatabaseDirectory,
    HINDSIGHT_API_RUN_MIGRATIONS_ON_STARTUP: 'true',
    HINDSIGHT_API_WORKER_ENABLED: 'false',
    PYTHONDONTWRITEBYTECODE: '1',
  }
  const child = spawn(apiExecutable, ['--host', '127.0.0.1', '--port', String(port)], {
    cwd: context.directory,
    env,
    stdio: ['ignore', 'ignore', 'pipe'],
    windowsHide: true,
  })
  let stderr = ''
  let exited: number | undefined
  child.stderr?.on('data', (chunk: Buffer) => {
    stderr = `${stderr}${String(chunk)}`.slice(-4000)
  })
  child.once('exit', (code) => {
    exited = code ?? 1
  })
  const base = `http://127.0.0.1:${port}`
  let version: string | undefined
  try {
    const deadline = Date.now() + 90_000
    while (Date.now() < deadline) {
      if (exited !== undefined) {
        throw new Error(`candidate API exited with code ${exited}: ${stderr || 'no diagnostics'}`)
      }
      try {
        const versionResponse = await fetch(`${base}/version`, {
          signal: AbortSignal.timeout(1000),
        })
        if (versionResponse.ok) {
          const text = await versionResponse.text()
          try {
            const parsed = JSON.parse(text) as { api_version?: unknown; version?: unknown }
            version =
              typeof parsed.api_version === 'string'
                ? parsed.api_version
                : typeof parsed.version === 'string'
                  ? parsed.version
                  : undefined
          } catch {
            version = text.trim().split(/\s+/u)[0]
          }
        }
        const healthResponse = await fetch(`${base}/health`, {
          signal: AbortSignal.timeout(1000),
        })
        if (versionResponse.ok && healthResponse.ok && version !== undefined) {
          const health = (await healthResponse.json()) as {
            status?: unknown
            database?: unknown
          }
          if (
            typeof health.status === 'string' &&
            health.status.toLowerCase() === 'healthy' &&
            health.database === 'connected'
          ) {
            if (version !== context.manifest.api) {
              throw new Error(
                `candidate API version ${version} does not match staged runtime ${context.manifest.api}`,
              )
            }
            return
          }
        }
      } catch (error) {
        if (error instanceof Error && /does not match/u.test(error.message)) throw error
      }
      await new Promise((resolvePromise) => setTimeout(resolvePromise, 250))
    }
    throw new Error(`candidate API health check timed out: ${stderr || 'no diagnostics'}`)
  } finally {
    if (exited === undefined) {
      if (process.platform === 'win32' && child.pid !== undefined) {
        spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], {
          stdio: 'ignore',
          windowsHide: true,
        })
      } else {
        child.kill()
      }
      if (exited === undefined) {
        await new Promise<void>((resolvePromise) => {
          const timer = setTimeout(resolvePromise, 5_000)
          child.once('exit', () => {
            clearTimeout(timer)
            resolvePromise()
          })
        })
      }
    }
    await terminateProcessesReferencingDirectory(context.tempDatabaseDirectory)
  }
}

/**
 * Owns plugin-private runtime generations, the latest-stable selection, staging
 * verification, activation pointers and schema-safe data backups.
 */
export class RuntimeManager {
  private readonly rootDir: string
  private readonly platform: NodeJS.Platform
  private readonly arch: string
  private readonly runner: RuntimeCommandRunner
  private readonly uvPath: string | undefined
  private readonly fetchImpl: typeof fetch
  private readonly catalog: () => Promise<readonly RuntimeReleaseCandidate[]>
  private readonly verifyCandidate: RuntimeCandidateVerifier
  private readonly now: () => Date

  constructor(options: RuntimeManagerOptions) {
    if (typeof options.rootDir !== 'string' || options.rootDir.trim() === '') {
      throw new RuntimeError('invalid-config', 'runtime root directory is required')
    }
    this.rootDir = resolve(options.rootDir)
    this.platform = options.platform ?? process.platform
    this.arch = options.arch ?? process.arch
    this.runner = options.runner ?? createRuntimeCommandRunner()
    this.uvPath = options.uvPath
    this.fetchImpl = options.fetchImpl ?? fetch
    this.catalog = options.catalog ?? (() => defaultCatalog(this.fetchImpl))
    this.verifyCandidate = options.verifyCandidate ?? verifyCandidateOnTemporaryDatabase
    this.now = options.now ?? (() => new Date())
  }

  private get runtimesDir(): string {
    return join(this.rootDir, 'runtimes')
  }

  private get stagingDir(): string {
    return join(this.rootDir, 'staging')
  }

  private get pointerPath(): string {
    return join(this.rootDir, 'runtime-current.json')
  }

  private get backupsDir(): string {
    return join(this.rootDir, 'backups')
  }

  /** Select the newest stable compatible release, never a prerelease or incompatible pair. */
  async selectLatestStable(): Promise<RuntimeReleaseCandidate> {
    let candidates: readonly RuntimeReleaseCandidate[]
    try {
      candidates = await this.catalog()
    } catch (error) {
      if (error instanceof RuntimeError) throw error
      throw new RuntimeError('catalog-unavailable', 'cannot read the Hindsight runtime catalog', {
        cause: error,
      })
    }
    const eligible = candidates.filter(
      (candidate) =>
        candidate.stable &&
        candidate.compatible &&
        stableVersion(candidate.embed) &&
        stableVersion(candidate.api),
    )
    const selected = eligible.sort(compareReleaseCandidates).at(-1)
    if (selected === undefined) {
      throw new RuntimeError('no-compatible-release', 'no compatible stable Hindsight runtime pair')
    }
    return selected
  }

  private async ensureUv(requestedVersion?: string): Promise<{ path: string; version: string }> {
    if (this.uvPath !== undefined) {
      const result = await this.runner.run(this.uvPath, ['--version'])
      if (result.code !== 0) {
        throw new RuntimeError('uv-unavailable', 'managed uv is not executable')
      }
      return { path: this.uvPath, version: result.stdout || requestedVersion || 'unknown' }
    }
    const exe = this.platform === 'win32' ? 'uv.exe' : 'uv'
    const privatePath = join(this.rootDir, 'tools', 'uv', exe)
    if (existsSync(privatePath)) {
      const result = await this.runner.run(privatePath, ['--version'])
      if (result.code === 0) {
        return { path: privatePath, version: result.stdout || requestedVersion || 'unknown' }
      }
    }
    const located = locateOnPath('uv', this.platform)
    if (located !== undefined) {
      mkdirSync(dirname(privatePath), { recursive: true })
      cpSync(located, privatePath)
      if (this.platform !== 'win32') chmodSync(privatePath, 0o755)
      const result = await this.runner.run(privatePath, ['--version'])
      if (result.code !== 0) {
        throw new RuntimeError('uv-unavailable', 'managed uv is not executable')
      }
      return { path: privatePath, version: result.stdout || requestedVersion || 'unknown' }
    }
    if (this.platform === 'win32' && this.arch === 'x64') {
      const downloaded = await this.downloadWindowsUv(privatePath)
      const result = await this.runner.run(downloaded, ['--version'])
      if (result.code !== 0)
        throw new RuntimeError('uv-unavailable', 'downloaded uv is not executable')
      return { path: downloaded, version: result.stdout || requestedVersion || 'unknown' }
    }
    throw new RuntimeError(
      'uv-unavailable',
      'uv is unavailable; install uv or use the Windows x64 installer',
    )
  }

  private async downloadWindowsUv(destination: string): Promise<string> {
    let release: Response
    try {
      release = await this.fetchImpl('https://api.github.com/repos/astral-sh/uv/releases/latest', {
        headers: { accept: 'application/vnd.github+json' },
      })
    } catch (error) {
      throw new RuntimeError('uv-unavailable', 'cannot reach the uv release catalog', {
        cause: error,
      })
    }
    if (!release.ok) {
      throw new RuntimeError('uv-unavailable', `uv release catalog answered HTTP ${release.status}`)
    }
    const body = (await release.json()) as {
      assets?: Array<{ name?: unknown; browser_download_url?: unknown }>
    }
    const asset = (body.assets ?? []).find(
      (entry) =>
        typeof entry.name === 'string' &&
        entry.name.includes('x86_64-pc-windows-msvc') &&
        entry.name.endsWith('.zip') &&
        typeof entry.browser_download_url === 'string',
    )
    if (asset === undefined || typeof asset.browser_download_url !== 'string') {
      throw new RuntimeError('uv-unavailable', 'uv Windows archive was not found in the release')
    }
    const archiveResponse = await this.fetchImpl(asset.browser_download_url)
    if (!archiveResponse.ok) {
      throw new RuntimeError('uv-unavailable', `uv archive answered HTTP ${archiveResponse.status}`)
    }
    const archive = new Uint8Array(await archiveResponse.arrayBuffer())
    const checksumResponse = await this.fetchImpl(`${asset.browser_download_url}.sha256`)
    if (!checksumResponse.ok) {
      throw new RuntimeError('checksum-mismatch', 'uv archive checksum is unavailable')
    }
    const expected = (await checksumResponse.text()).trim().split(/\s+/u)[0]?.toLowerCase()
    if (expected === undefined || expected !== sha256(archive)) {
      throw new RuntimeError('checksum-mismatch', 'uv archive checksum does not match')
    }
    let entries: Record<string, Uint8Array>
    try {
      entries = unzipSync(archive)
    } catch (error) {
      throw new RuntimeError('uv-unavailable', 'uv archive could not be extracted', {
        cause: error,
      })
    }
    const uvEntry = Object.entries(entries).find(([name]) => /(^|\/)uv\.exe$/u.test(name))
    if (uvEntry === undefined) {
      throw new RuntimeError('uv-unavailable', 'uv archive contains no uv.exe')
    }
    mkdirSync(dirname(destination), { recursive: true })
    writeFileSync(destination, uvEntry[1])
    return destination
  }

  private async installInto(
    stageDir: string,
    candidate: RuntimeReleaseCandidate,
  ): Promise<{ venvDir: string; pythonExecutable: string; manifest: RuntimeManifest }> {
    const uv = await this.ensureUv(candidate.uv)
    const pythonVersion = candidate.python ?? '3.12'
    const managedPythonDir = join(this.rootDir, 'python')
    const uvEnv: NodeJS.ProcessEnv = {
      ...process.env,
      UV_PYTHON_INSTALL_DIR: managedPythonDir,
      UV_CACHE_DIR: join(this.rootDir, 'uv-cache'),
      UV_TOOL_DIR: join(this.rootDir, 'uv-tools'),
      UV_TOOL_BIN_DIR: join(this.rootDir, 'uv-tool-bin'),
      UV_NO_MODIFY_PATH: '1',
    }
    const python = await this.runner.run(
      uv.path,
      ['python', 'install', pythonVersion, '--install-dir', managedPythonDir],
      { cwd: this.rootDir, env: uvEnv },
    )
    if (python.code !== 0) {
      throw new RuntimeError(
        'install-failed',
        `managed Python install failed: ${python.stderr || python.stdout}`,
      )
    }
    const venvDir = join(stageDir, 'venv')
    const venv = await this.runner.run(
      uv.path,
      [
        'venv',
        venvDir,
        '--python',
        pythonVersion,
        '--python-preference',
        'only-managed',
        '--relocatable',
      ],
      { cwd: stageDir, env: uvEnv },
    )
    if (venv.code !== 0) {
      throw new RuntimeError(
        'install-failed',
        `isolated runtime environment failed: ${venv.stderr || venv.stdout}`,
      )
    }
    const pythonExecutable =
      this.platform === 'win32'
        ? join(venvDir, 'Scripts', executableName(this.platform))
        : join(venvDir, 'bin', executableName(this.platform))
    const pip = await this.runner.run(
      uv.path,
      [
        'pip',
        'install',
        '--python',
        pythonExecutable,
        `hindsight-embed==${candidate.embed}`,
        `hindsight-api==${candidate.api}`,
      ],
      { cwd: stageDir, env: uvEnv },
    )
    if (pip.code !== 0) {
      throw new RuntimeError(
        'install-failed',
        `Hindsight runtime install failed: ${pip.stderr || pip.stdout}`,
      )
    }
    const checksums = await checksumTreeYielding(stageDir, ['manifest.json'])
    const manifest: RuntimeManifest = {
      schemaVersion: 1,
      generation: `${candidate.embed}+${candidate.api}-${sha256(`${candidate.embed}:${candidate.api}:${pythonVersion}`).slice(0, 12)}`,
      embed: candidate.embed,
      api: candidate.api,
      python: pythonVersion,
      uv: uv.version,
      createdAt: this.now().toISOString(),
      checksums,
    }
    writeFileSync(join(stageDir, 'manifest.json'), JSON.stringify(manifest, null, 2), 'utf8')
    await this.verifyDirectory(stageDir, manifest)
    return { venvDir, pythonExecutable, manifest }
  }

  private async verifyDirectory(directory: string, manifest: RuntimeManifest): Promise<void> {
    const actual = await checksumTreeYielding(directory, ['manifest.json'])
    const expectedKeys = Object.keys(manifest.checksums).sort()
    const actualKeys = Object.keys(actual).sort()
    if (
      expectedKeys.length !== actualKeys.length ||
      expectedKeys.some((key, index) => key !== actualKeys[index])
    ) {
      throw new RuntimeError(
        'checksum-mismatch',
        `runtime ${manifest.generation} file list does not match its manifest`,
      )
    }
    for (const [path, expected] of Object.entries(manifest.checksums)) {
      if (actual[path] !== expected) {
        throw new RuntimeError(
          'checksum-mismatch',
          `runtime ${manifest.generation} checksum mismatch at ${path}`,
        )
      }
    }
  }

  /** Install and verify a candidate in staging without changing the active runtime. */
  async stageCandidate(
    requested?: RuntimeReleaseCandidate,
    options: { readonly env?: NodeJS.ProcessEnv } = {},
  ): Promise<StagedRuntime> {
    const candidate = requested ?? (await this.selectLatestStable())
    if (!candidate.stable || !candidate.compatible) {
      throw new RuntimeError(
        'no-compatible-release',
        'only a stable compatible runtime pair can be staged',
      )
    }
    if (!stableVersion(candidate.embed) || !stableVersion(candidate.api)) {
      throw new RuntimeError(
        'no-compatible-release',
        'runtime versions must be exact stable versions',
      )
    }
    const generation = `${candidate.embed}+${candidate.api}-${sha256(
      `${candidate.embed}:${candidate.api}:${candidate.python ?? '3.12'}`,
    ).slice(0, 12)}`
    const finalDir = join(this.runtimesDir, generation)
    if (existsSync(finalDir)) {
      const existing = this.readManifest(finalDir)
      await this.verifyDirectory(finalDir, existing)
      return { id: existing.generation, directory: finalDir, manifest: existing }
    }
    mkdirSync(this.stagingDir, { recursive: true })
    const stageDir = join(this.stagingDir, `${generation}-${randomUUID()}`)
    mkdirSync(stageDir, { recursive: true })
    const tempDatabaseDir = join(this.rootDir, 'tmp', `candidate-${randomUUID()}`)
    let moved = false
    try {
      const installed = await this.installInto(stageDir, candidate)
      mkdirSync(tempDatabaseDir, { recursive: true })
      await this.verifyCandidate({
        generation: installed.manifest.generation,
        directory: stageDir,
        venvDirectory: installed.venvDir,
        pythonExecutable: installed.pythonExecutable,
        tempDatabaseDirectory: tempDatabaseDir,
        manifest: installed.manifest,
        ...(options.env === undefined ? {} : { env: options.env }),
        run: (command, args, options) => this.runner.run(command, args, options),
      })
      await this.verifyDirectory(stageDir, installed.manifest)
      mkdirSync(this.runtimesDir, { recursive: true })
      if (existsSync(finalDir)) {
        const existing = this.readManifest(finalDir)
        await this.verifyDirectory(finalDir, existing)
        removeTempDirectory(stageDir)
        return { id: existing.generation, directory: finalDir, manifest: existing }
      }
      await renameDirectoryWithRetry(stageDir, finalDir)
      moved = true
      return {
        id: installed.manifest.generation,
        directory: finalDir,
        manifest: installed.manifest,
      }
    } catch (error) {
      if (!moved) removeTempDirectory(stageDir)
      if (error instanceof RuntimeError) throw error
      throw new RuntimeError(
        'candidate-failed',
        `runtime candidate ${generation} failed verification: ${error instanceof Error ? error.message : 'unknown error'}`,
        { cause: error },
      )
    } finally {
      removeTempDirectory(tempDatabaseDir)
    }
  }

  private readManifest(generationDir: string): RuntimeManifest {
    const parsed = readJson<unknown>(join(generationDir, 'manifest.json'))
    if (!validManifest(parsed)) {
      throw new RuntimeError('not-staged', 'runtime manifest is missing or invalid')
    }
    return parsed
  }

  /** List complete staged generations, verifying each manifest on demand. */
  async listGenerations(): Promise<StagedRuntime[]> {
    if (!existsSync(this.runtimesDir)) return []
    const result: StagedRuntime[] = []
    for (const name of readdirSync(this.runtimesDir).sort()) {
      const directory = join(this.runtimesDir, name)
      try {
        const manifest = this.readManifest(directory)
        result.push({ id: manifest.generation, directory, manifest })
      } catch {
        // An incomplete directory is not a generation.
      }
    }
    return result
  }

  /** Re-verify every file of one staged generation before activation. */
  async verifyGeneration(generationId: string): Promise<StagedRuntime> {
    const directory = join(this.runtimesDir, generationId)
    if (!existsSync(directory)) {
      throw new RuntimeError('not-staged', `runtime ${generationId} is not staged`)
    }
    const manifest = this.readManifest(directory)
    if (manifest.generation !== generationId) {
      throw new RuntimeError(
        'checksum-mismatch',
        'runtime directory name does not match its manifest',
      )
    }
    await this.verifyDirectory(directory, manifest)
    return { id: manifest.generation, directory, manifest }
  }

  private readCurrent(): RuntimeCurrentPointer | undefined {
    return readJson<RuntimeCurrentPointer>(this.pointerPath)
  }

  currentGeneration(): string | null {
    return this.readCurrent()?.generation ?? null
  }

  /** Activate a verified generation, backing up data first when schema may migrate. */
  async activateGeneration(
    generationId: string,
    options: { dataDir: string; mayMigrateSchema?: boolean },
  ): Promise<RuntimeActivationResult> {
    if (typeof options.dataDir !== 'string' || options.dataDir.trim() === '') {
      throw new RuntimeError('invalid-config', 'a data directory is required for activation')
    }
    const generation = await this.verifyGeneration(generationId)
    const previous = this.readCurrent()
    const previousGeneration = previous?.generation ?? null
    const backup =
      options.mayMigrateSchema === true
        ? this.backupData(previousGeneration, resolve(options.dataDir))
        : undefined
    atomicJson(this.pointerPath, {
      schemaVersion: 1,
      generation: generationId,
      previousGeneration,
      updatedAt: this.now().toISOString(),
    } satisfies RuntimeCurrentPointer)
    return { generation, previousGeneration, ...(backup === undefined ? {} : { backup }) }
  }

  private backupData(runtimeGeneration: string | null, dataDir: string): RuntimeBackupRecord {
    const backupId = `${this.now().toISOString().replace(/[:.]/gu, '-')}-${randomUUID().slice(0, 8)}`
    const backupRoot = join(this.backupsDir, backupId)
    const dataBackup = join(backupRoot, 'data')
    try {
      copyDirectory(dataDir, dataBackup)
    } catch (error) {
      throw new RuntimeError(
        'backup-unavailable',
        `cannot back up Hindsight data before a schema migration: ${error instanceof Error ? error.message : 'copy failed'}`,
        { cause: error },
      )
    }
    const dataChecksum = sha256(JSON.stringify(checksumTree(dataBackup)))
    const record: RuntimeBackupRecord = {
      schemaVersion: 1,
      backupId,
      runtimeGeneration,
      dataDir,
      createdAt: this.now().toISOString(),
      dataChecksum,
    }
    writeFileSync(join(backupRoot, 'backup.json'), JSON.stringify(record, null, 2), 'utf8')
    return record
  }

  listBackups(): RuntimeBackupRecord[] {
    if (!existsSync(this.backupsDir)) return []
    return readdirSync(this.backupsDir)
      .map((name) => readJson<RuntimeBackupRecord>(join(this.backupsDir, name, 'backup.json')))
      .filter(
        (record): record is RuntimeBackupRecord =>
          record !== undefined && record.schemaVersion === 1,
      )
      .sort((left, right) => right.createdAt.localeCompare(left.createdAt))
  }

  /** Restore both the previous runtime pointer and its database backup. */
  async rollback(backupId?: string): Promise<RuntimeRollbackResult> {
    const backups = this.listBackups()
    const backup =
      backupId === undefined ? backups[0] : backups.find((entry) => entry.backupId === backupId)
    if (backup === undefined) {
      throw new RuntimeError('backup-unavailable', 'no Hindsight runtime backup is available')
    }
    const backupRoot = join(this.backupsDir, backup.backupId)
    const dataBackup = join(backupRoot, 'data')
    if (!existsSync(dataBackup)) {
      throw new RuntimeError('rollback-failed', 'Hindsight runtime backup data is missing')
    }
    const expectedChecksum = sha256(JSON.stringify(checksumTree(dataBackup)))
    if (expectedChecksum !== backup.dataChecksum) {
      throw new RuntimeError('checksum-mismatch', 'Hindsight runtime backup failed its checksum')
    }
    if (backup.runtimeGeneration !== null) {
      await this.verifyGeneration(backup.runtimeGeneration)
    }
    const temporary = `${backup.dataDir}.rollback-${randomUUID()}`
    const displaced = `${backup.dataDir}.displaced-${randomUUID()}`
    try {
      copyDirectory(dataBackup, temporary)
      mkdirSync(dirname(backup.dataDir), { recursive: true })
      if (existsSync(backup.dataDir)) renameSync(backup.dataDir, displaced)
      try {
        renameSync(temporary, backup.dataDir)
      } catch (error) {
        if (existsSync(displaced) && !existsSync(backup.dataDir))
          renameSync(displaced, backup.dataDir)
        throw error
      }
      rmSync(displaced, { recursive: true, force: true })
    } catch (error) {
      rmSync(temporary, { recursive: true, force: true })
      if (error instanceof RuntimeError) throw error
      throw new RuntimeError(
        'rollback-failed',
        `cannot restore Hindsight runtime data: ${error instanceof Error ? error.message : 'copy failed'}`,
        { cause: error },
      )
    }
    const previous = this.readCurrent()
    atomicJson(this.pointerPath, {
      schemaVersion: 1,
      generation: backup.runtimeGeneration,
      previousGeneration: previous?.generation ?? null,
      updatedAt: this.now().toISOString(),
    } satisfies RuntimeCurrentPointer)
    return {
      backup,
      generation: backup.runtimeGeneration ?? '',
    }
  }
}

/** Relative path helper kept local to avoid leaking machine-local paths into reports. */
export function relativeRuntimePath(root: string, target: string): string {
  return relative(root, target).split(sep).join('/')
}

/** Checksum every file in a directory, exported for backup integrity tests. */
export function runtimeTreeChecksum(directory: string): string {
  return sha256(JSON.stringify(checksumTree(directory)))
}

/** Read a runtime manifest using the same strict validator as the manager. */
export function readRuntimeManifest(directory: string): RuntimeManifest {
  const parsed = readJson<unknown>(join(directory, 'manifest.json'))
  if (!validManifest(parsed))
    throw new RuntimeError('not-staged', 'runtime manifest is missing or invalid')
  for (const [path] of Object.entries(parsed.checksums)) resolveSafe(directory, path)
  return parsed
}

export function runtimeDirectorySize(directory: string): number {
  return filesUnder(directory).reduce((total, path) => {
    try {
      return total + statSync(join(directory, ...path.split('/'))).size
    } catch {
      return total
    }
  }, 0)
}
