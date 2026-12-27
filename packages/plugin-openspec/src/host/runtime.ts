import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import {
  chmod,
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rename,
  rm,
  stat,
  writeFile,
} from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { dirname, extname, isAbsolute, join, posix, relative, resolve, win32 } from 'node:path'
import { gunzipSync } from 'node:zlib'
import { unzipSync } from 'fflate'
import { hostProcessPath, type ProcessPathRegistry } from './environment.js'
import { runProcess } from './process.js'

/** Official repository whose standalone releases are managed. */
export const OPENSPEC_REPOSITORY = 'Fission-AI/OpenSpec'
export const OPENSPEC_RELEASES_ATOM_URL = `https://github.com/${OPENSPEC_REPOSITORY}/releases.atom`
export const OPENSPEC_DOWNLOAD_ROOT = `https://github.com/${OPENSPEC_REPOSITORY}/releases/download`

export const DEFAULT_UPDATE_INTERVAL_HOURS = 6
export const MIN_UPDATE_INTERVAL_HOURS = 1
export const MAX_UPDATE_INTERVAL_HOURS = 168

const MAX_DISCOVERY_BYTES = 2 * 1024 * 1024
const MAX_ARCHIVE_BYTES = 256 * 1024 * 1024
const MAX_UNPACKED_BYTES = 512 * 1024 * 1024
const MAX_ENTRIES = 256
const MAX_REDIRECTS = 5
const FETCH_TIMEOUT_MS = 60_000
const PROBE_TIMEOUT_MS = 10_000
const PROBE_MAX_OUTPUT_BYTES = 64 * 1024
const RECORD_SCHEMA = 1
const STABLE_TAG = /^v(\d+)\.(\d+)\.(\d+)$/u
const VERSION_TEXT = /^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/u
const SHA256 = /^[0-9a-f]{64}$/u
const ALLOWED_HOSTS = new Set([
  'github.com',
  'api.github.com',
  'objects.githubusercontent.com',
  'release-assets.githubusercontent.com',
  'raw.githubusercontent.com',
])

/** Process-local runtime status phase. */
export type RuntimePhase =
  | 'starting'
  | 'installing'
  | 'updating'
  | 'ready'
  | 'unavailable'
  | 'unsupported'
  | 'configuration-error'

/** One validated executable selected for Host operations. */
export interface RuntimeSelection {
  readonly executable: string
  readonly version: string
  readonly source: 'managed' | 'external'
  readonly generation: number
}

/** Observable runtime state exposed through diagnostics and panel metadata. */
export interface RuntimeStatus {
  readonly phase: RuntimePhase
  readonly selection?: RuntimeSelection
  readonly cacheDir?: string
  readonly autoInstall: boolean
  readonly updateIntervalHours: number
  readonly lastAttempt?: string
  readonly lastError?: string
  readonly exposure: 'active' | 'inactive' | 'external' | 'error'
  readonly exposureError?: string
}

/** User configuration accepted by the OpenSpec runtime manager. */
export interface OpenSpecRuntimeConfig {
  autoInstall?: boolean
  cacheDir?: string
  executable?: string
  updateIntervalHours?: number
}

export interface ResolvedRuntimeConfig {
  readonly autoInstall: boolean
  readonly cacheDir: string
  readonly executable?: string
  readonly updateIntervalHours: number
}

export class OpenSpecRuntimeError extends Error {
  constructor(
    message: string,
    readonly phase: RuntimePhase,
  ) {
    super(message)
    this.name = 'OpenSpecRuntimeError'
  }
}

export class OpenSpecRuntimeConfigError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'OpenSpecRuntimeConfigError'
  }
}

/** An HTTP failure that carries the status needed by release discovery. */
export class RuntimeHttpError extends Error {
  constructor(
    readonly status: number,
    readonly url: string,
  ) {
    super(`OpenSpec release request returned HTTP ${String(status)}`)
    this.name = 'RuntimeHttpError'
  }
}

type FetchLike = typeof fetch

export interface RuntimeRecordEntry {
  readonly version: string
  readonly path: string
  readonly sha256: string
}

export interface RuntimeRecord {
  readonly schema: 1
  readonly generation: number
  readonly current?: RuntimeRecordEntry
  readonly lastGood?: RuntimeRecordEntry
}

export function runtimeRecordPath(cacheDir: string): string {
  return join(cacheDir, 'state.json')
}

export function isAbsoluteFor(platform: NodeJS.Platform, value: string): boolean {
  return platform === 'win32' ? win32.isAbsolute(value) : posix.isAbsolute(value)
}

/** Private cache root for the managed runtime. */
export function defaultCacheDir(
  env: Readonly<Record<string, string | undefined>> = process.env,
  platform: NodeJS.Platform = process.platform,
  home: string = homedir(),
): string {
  if (platform === 'win32') {
    const local =
      env.LOCALAPPDATA !== undefined && isAbsoluteFor(platform, env.LOCALAPPDATA)
        ? env.LOCALAPPDATA
        : join(home, 'AppData', 'Local')
    return join(local, 'dsh-studio', 'openspec')
  }
  if (platform === 'darwin') return join(home, 'Library', 'Caches', 'dsh-studio', 'openspec')
  const base =
    env.XDG_CACHE_HOME !== undefined && isAbsoluteFor(platform, env.XDG_CACHE_HOME)
      ? env.XDG_CACHE_HOME
      : join(home, '.cache')
  return join(base, 'dsh-studio', 'openspec')
}

export function detectHostLibc(
  platform: NodeJS.Platform = process.platform,
): 'glibc' | 'musl' | undefined {
  if (platform !== 'linux') return undefined
  if (existsSync('/etc/alpine-release')) return 'musl'
  try {
    const report = process.report?.getReport() as
      | { header?: { glibcVersionRuntime?: string } }
      | undefined
    return report?.header?.glibcVersionRuntime === undefined ? undefined : 'glibc'
  } catch {
    return undefined
  }
}

/** Parse a stable release tag (`v1.4.0`) into its bare version. */
export function stableVersion(tag: string): string | undefined {
  const match = STABLE_TAG.exec(tag)
  return match === null ? undefined : `${match[1]}.${match[2]}.${match[3]}`
}

export function compareVersions(left: string, right: string): number {
  const a = left.split(/[.+-]/u).map((part) => Number.parseInt(part, 10))
  const b = right.split(/[.+-]/u).map((part) => Number.parseInt(part, 10))
  for (let index = 0; index < 3; index += 1) {
    const delta = (a[index] ?? 0) - (b[index] ?? 0)
    if (delta !== 0) return delta
  }
  return 0
}

export function releaseAsset(
  platform: NodeJS.Platform,
  arch: string,
  libc?: 'glibc' | 'musl',
): string | undefined {
  if (platform === 'win32' && (arch === 'x64' || arch === 'arm64'))
    return `openspec-windows-${arch}.zip`
  if (platform === 'darwin' && (arch === 'x64' || arch === 'arm64'))
    return `openspec-darwin-${arch}.tar.gz`
  if (platform === 'linux' && (arch === 'x64' || arch === 'arm64')) {
    if (libc === 'musl') return `openspec-linux-${arch}-musl.tar.gz`
    if (libc === 'glibc') return `openspec-linux-${arch}.tar.gz`
  }
  return undefined
}

export function platformKey(
  platform: NodeJS.Platform,
  arch: string,
  libc?: 'glibc' | 'musl',
): string {
  return `${platform}-${arch}${platform === 'linux' && libc !== undefined ? `-${libc}` : ''}`
}

export function runtimeVersionDirectory(
  cacheDir: string,
  platform: NodeJS.Platform,
  arch: string,
  libc: 'glibc' | 'musl' | undefined,
  version: string,
): string {
  return join(cacheDir, 'versions', platformKey(platform, arch, libc), version)
}

export function sha256Hex(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex')
}

async function sha256File(path: string): Promise<string> {
  return sha256Hex(await readFile(path))
}

/** Find the single checksum entry for one exact asset name. */
export function checksumFor(checksums: string, assetName: string): string | undefined {
  let found: string | undefined
  for (const line of checksums.split(/\r?\n/u)) {
    const match = /^([0-9a-f]{64})\s+\*?(.+?)\s*$/iu.exec(line.trim())
    if (match?.[2] !== assetName) continue
    if (found !== undefined)
      throw new Error(`OpenSpec checksums contain duplicate entries for ${assetName}`)
    found = match[1]?.toLowerCase()
  }
  return found
}

function fileMode(value: number): number {
  return (value >>> 16) & 0xffff
}

function safeEntryName(raw: string): string | undefined {
  let name = raw
  while (name.startsWith('./')) name = name.slice(2)
  if (name === '' || name.includes('\0') || name.includes('\\')) return undefined
  if (name.startsWith('/') || /^[a-zA-Z]:/u.test(name)) return undefined
  if (name.split('/').includes('..')) return undefined
  return name
}

interface ZipEntry {
  readonly name: string
  readonly originalSize: number
  readonly directory: boolean
}

function readZipEntries(archive: Uint8Array): ZipEntry[] {
  const view = new DataView(archive.buffer, archive.byteOffset, archive.byteLength)
  let eocd = -1
  const stop = Math.max(0, archive.length - 22 - 0xffff)
  for (let index = archive.length - 22; index >= stop; index -= 1) {
    if (view.getUint32(index, true) === 0x06054b50) {
      eocd = index
      break
    }
  }
  if (eocd < 0) throw new Error('invalid OpenSpec ZIP archive')
  const count = view.getUint16(eocd + 10, true)
  const directorySize = view.getUint32(eocd + 12, true)
  const directoryOffset = view.getUint32(eocd + 16, true)
  if (count > MAX_ENTRIES) throw new Error('OpenSpec archive has too many entries')
  if (directoryOffset + directorySize > archive.length)
    throw new Error('invalid OpenSpec ZIP directory')
  const decoder = new TextDecoder()
  const entries: ZipEntry[] = []
  const seen = new Set<string>()
  let offset = directoryOffset
  let expanded = 0
  for (let index = 0; index < count; index += 1) {
    if (offset + 46 > archive.length || view.getUint32(offset, true) !== 0x02014b50)
      throw new Error('malformed OpenSpec ZIP entry')
    const madeBy = view.getUint16(offset + 4, true)
    const flags = view.getUint16(offset + 8, true)
    const packed = view.getUint32(offset + 20, true)
    const original = view.getUint32(offset + 24, true)
    const nameLength = view.getUint16(offset + 28, true)
    const extraLength = view.getUint16(offset + 30, true)
    const commentLength = view.getUint16(offset + 32, true)
    const attributes = view.getUint32(offset + 38, true)
    const end = offset + 46 + nameLength + extraLength + commentLength
    if (end > archive.length) throw new Error('malformed OpenSpec ZIP entry')
    if ((flags & 1) !== 0) throw new Error('encrypted OpenSpec archive entries are not supported')
    if (original > MAX_UNPACKED_BYTES || packed > MAX_ARCHIVE_BYTES)
      throw new Error('OpenSpec archive entry exceeds its size limit')
    const rawName = decoder.decode(archive.subarray(offset + 46, offset + 46 + nameLength))
    const name = safeEntryName(rawName)
    if (name === undefined) throw new Error('OpenSpec archive contains an unsafe path')
    if (seen.has(name)) throw new Error('OpenSpec archive contains a duplicate entry')
    seen.add(name)
    const host = (madeBy >>> 8) & 0xff
    const mode = fileMode(attributes)
    const kind = mode & 0o170000
    const directory = name.endsWith('/')
    if (host === 3 && kind === 0o120000)
      throw new Error('OpenSpec archive contains a symbolic link')
    if (kind !== 0 && kind !== 0o100000 && kind !== 0o040000)
      throw new Error('OpenSpec archive contains an unsupported entry type')
    if (directory && kind !== 0 && kind !== 0o040000)
      throw new Error('OpenSpec archive contains a malformed directory entry')
    if (!directory && kind === 0o040000)
      throw new Error('OpenSpec archive contains a malformed file entry')
    expanded += original
    if (expanded > MAX_UNPACKED_BYTES)
      throw new Error('OpenSpec archive expands beyond its size limit')
    entries.push({ name: directory ? name.slice(0, -1) : name, originalSize: original, directory })
    offset = end
  }
  return entries
}

function readTarString(header: Uint8Array, offset: number, length: number): string {
  const slice = header.subarray(offset, offset + length)
  const end = slice.indexOf(0)
  return new TextDecoder().decode(end < 0 ? slice : slice.subarray(0, end)).trim()
}

function extractTarGz(archive: Uint8Array, executableName: string): ExtractedArchive {
  let tar: Uint8Array
  try {
    tar = new Uint8Array(gunzipSync(archive, { maxOutputLength: MAX_UNPACKED_BYTES }))
  } catch {
    throw new Error('OpenSpec tar archive expands beyond its size limit')
  }
  const expected = new Set([executableName, 'LICENSE'])
  const files = new Map<string, Uint8Array>()
  const seen = new Set<string>()
  let offset = 0
  let entries = 0
  let expanded = 0
  while (offset + 512 <= tar.length) {
    const header = tar.subarray(offset, offset + 512)
    if (header.every((byte) => byte === 0)) break
    entries += 1
    if (entries > MAX_ENTRIES) throw new Error('OpenSpec archive has too many entries')
    const name = readTarString(header, 0, 100)
    const prefix = readTarString(header, 345, 155)
    const rawPath = prefix === '' ? name : `${prefix}/${name}`
    const safe = safeEntryName(rawPath)
    if (safe === undefined) throw new Error('OpenSpec archive contains an unsafe path')
    const sizeText = readTarString(header, 124, 12)
    if (sizeText !== '' && !/^[0-7]+$/u.test(sizeText))
      throw new Error('OpenSpec archive has a malformed entry size')
    const size = sizeText === '' ? 0 : Number.parseInt(sizeText, 8)
    if (!Number.isFinite(size) || size < 0 || size > MAX_UNPACKED_BYTES)
      throw new Error('OpenSpec archive entry exceeds its size limit')
    const type = header[156] === 0 ? '0' : String.fromCharCode(header[156] ?? 0)
    if (type !== '0' && type !== '5')
      throw new Error('OpenSpec archive contains an unsupported entry type')
    if (type === '5' && !safe.endsWith('/'))
      throw new Error('OpenSpec archive contains a malformed directory entry')
    const dataStart = offset + 512
    if (dataStart + size > tar.length) throw new Error('truncated OpenSpec tar archive')
    if (type === '0') {
      if (seen.has(safe)) throw new Error('OpenSpec archive contains a duplicate entry')
      seen.add(safe)
      expanded += size
      if (expanded > MAX_UNPACKED_BYTES)
        throw new Error('OpenSpec archive expands beyond its size limit')
      if (expected.has(safe)) files.set(safe, tar.slice(dataStart, dataStart + size))
    }
    offset = dataStart + Math.ceil(size / 512) * 512
  }
  const executable = files.get(executableName)
  if (executable === undefined)
    throw new Error(`OpenSpec archive does not contain ${executableName}`)
  const license = files.get('LICENSE')
  return { executable, ...(license === undefined ? {} : { license }) }
}

export interface ExtractedArchive {
  readonly executable: Uint8Array
  readonly license?: Uint8Array
}

/** Extract only the executable and release license from a verified archive. */
export function extractRuntimeArchive(
  assetName: string,
  archive: Uint8Array,
  platform: NodeJS.Platform,
): ExtractedArchive {
  const executableName = platform === 'win32' ? 'openspec.exe' : 'openspec'
  if (assetName.endsWith('.tar.gz')) return extractTarGz(archive, executableName)
  if (!assetName.endsWith('.zip')) throw new Error('unsupported OpenSpec archive format')
  const entries = readZipEntries(archive)
  const expected = new Set([executableName, 'LICENSE'])
  const names = entries.filter((entry) => !entry.directory).map((entry) => entry.name)
  if (!names.includes(executableName))
    throw new Error(`OpenSpec archive does not contain ${executableName}`)
  let unpacked: Record<string, Uint8Array>
  try {
    unpacked = unzipSync(archive, {
      filter: (file) => expected.has(file.name) && file.originalSize <= MAX_UNPACKED_BYTES,
    })
  } catch {
    throw new Error('OpenSpec ZIP archive could not be unpacked')
  }
  let total = 0
  for (const [name, bytes] of Object.entries(unpacked)) {
    if (!expected.has(name)) throw new Error('OpenSpec archive produced an unexpected entry')
    total += bytes.byteLength
    if (total > MAX_UNPACKED_BYTES)
      throw new Error('OpenSpec archive expands beyond its size limit')
  }
  const executable = unpacked[executableName]
  if (executable === undefined)
    throw new Error(`OpenSpec archive does not contain ${executableName}`)
  const license = unpacked.LICENSE
  return { executable, ...(license === undefined ? {} : { license }) }
}

function assertAllowedUrl(value: string | URL): URL {
  const url = value instanceof URL ? value : new URL(value)
  if (url.protocol !== 'https:' || !ALLOWED_HOSTS.has(url.hostname))
    throw new Error(`OpenSpec release source is not allowed: ${url.hostname}`)
  return url
}

async function fetchBytes(
  fetchImpl: FetchLike,
  url: string,
  limit: number,
  signal?: AbortSignal,
): Promise<Uint8Array> {
  let current = assertAllowedUrl(url)
  for (let redirect = 0; redirect <= MAX_REDIRECTS; redirect += 1) {
    const timeout = AbortSignal.timeout(FETCH_TIMEOUT_MS)
    const requestSignal = signal === undefined ? timeout : AbortSignal.any([signal, timeout])
    const response = await fetchImpl(current, {
      redirect: 'manual',
      headers: { 'user-agent': 'dsh-studio-openspec', accept: '*/*' },
      signal: requestSignal,
    })
    if ([301, 302, 303, 307, 308].includes(response.status)) {
      if (redirect === MAX_REDIRECTS)
        throw new Error('OpenSpec release request redirected too many times')
      const location = response.headers.get('location')
      if (location === null) throw new Error('OpenSpec release redirect has no location')
      current = assertAllowedUrl(new URL(location, current))
      continue
    }
    if (!response.ok) throw new RuntimeHttpError(response.status, current.href)
    const declared = Number(response.headers.get('content-length') ?? '0')
    if (Number.isFinite(declared) && declared > limit)
      throw new Error('OpenSpec release response exceeds its size limit')
    if (response.body === null) {
      const bytes = new Uint8Array(await response.arrayBuffer())
      if (bytes.byteLength > limit)
        throw new Error('OpenSpec release response exceeds its size limit')
      return bytes
    }
    const reader = response.body.getReader()
    const chunks: Uint8Array[] = []
    let total = 0
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      total += value.byteLength
      if (total > limit) {
        await reader.cancel()
        throw new Error('OpenSpec release response exceeds its size limit')
      }
      chunks.push(value)
    }
    const result = new Uint8Array(total)
    let offset = 0
    for (const chunk of chunks) {
      result.set(chunk, offset)
      offset += chunk.byteLength
    }
    return result
  }
  throw new Error('OpenSpec release request redirected too many times')
}

export interface CompleteRelease {
  readonly tag: string
  readonly version: string
  readonly assetName: string
  readonly checksums: string
}

/** Find the newest complete stable release for the observed platform. */
export async function latestCompleteRelease(
  fetchImpl: FetchLike,
  platform: NodeJS.Platform,
  arch: string,
  libc: 'glibc' | 'musl' | undefined,
  signal?: AbortSignal,
): Promise<CompleteRelease> {
  const assetName = releaseAsset(platform, arch, libc)
  if (assetName === undefined)
    throw new Error('This platform has no supported OpenSpec standalone asset')
  const feed = new TextDecoder().decode(
    await fetchBytes(fetchImpl, OPENSPEC_RELEASES_ATOM_URL, MAX_DISCOVERY_BYTES, signal),
  )
  const tags = [
    ...new Set(
      [...feed.matchAll(/\/releases\/tag\/(v\d+\.\d+\.\d+)/gu)].map((match) => match[1] ?? ''),
    ),
  ].filter((tag) => stableVersion(tag) !== undefined)
  if (tags.length === 0) throw new Error('No stable OpenSpec releases were found')
  tags.sort((left, right) =>
    compareVersions(stableVersion(right) ?? '0.0.0', stableVersion(left) ?? '0.0.0'),
  )
  for (const tag of tags) {
    let checksums: string
    try {
      checksums = new TextDecoder().decode(
        await fetchBytes(
          fetchImpl,
          `${OPENSPEC_DOWNLOAD_ROOT}/${tag}/SHA256SUMS`,
          MAX_DISCOVERY_BYTES,
          signal,
        ),
      )
    } catch (error: unknown) {
      if (error instanceof RuntimeHttpError && error.status === 404) continue
      throw error
    }
    if (checksumFor(checksums, assetName) === undefined) continue
    return { tag, version: stableVersion(tag) ?? '', assetName, checksums }
  }
  throw new Error('No complete stable OpenSpec release matches this platform')
}

export function resolveRuntimeConfig(
  config: OpenSpecRuntimeConfig = {},
  env: Readonly<Record<string, string | undefined>> = process.env,
  platform: NodeJS.Platform = process.platform,
  home: string = homedir(),
): ResolvedRuntimeConfig {
  if (config.autoInstall !== undefined && typeof config.autoInstall !== 'boolean')
    throw new OpenSpecRuntimeConfigError('autoInstall must be a boolean')
  if (config.cacheDir !== undefined) {
    if (
      typeof config.cacheDir !== 'string' ||
      config.cacheDir.trim() === '' ||
      !isAbsoluteFor(platform, config.cacheDir)
    )
      throw new OpenSpecRuntimeConfigError('cacheDir must be an absolute path')
  }
  if (config.executable !== undefined) {
    if (
      typeof config.executable !== 'string' ||
      config.executable.trim() === '' ||
      !isAbsoluteFor(platform, config.executable)
    )
      throw new OpenSpecRuntimeConfigError('executable must be an absolute path')
  }
  const updateIntervalHours = config.updateIntervalHours ?? DEFAULT_UPDATE_INTERVAL_HOURS
  if (
    typeof updateIntervalHours !== 'number' ||
    !Number.isFinite(updateIntervalHours) ||
    updateIntervalHours < MIN_UPDATE_INTERVAL_HOURS ||
    updateIntervalHours > MAX_UPDATE_INTERVAL_HOURS
  )
    throw new OpenSpecRuntimeConfigError(
      `updateIntervalHours must be between ${String(MIN_UPDATE_INTERVAL_HOURS)} and ${String(MAX_UPDATE_INTERVAL_HOURS)}`,
    )
  return {
    autoInstall: config.autoInstall ?? true,
    cacheDir:
      config.cacheDir === undefined
        ? defaultCacheDir(env, platform, home)
        : resolve(config.cacheDir),
    ...(config.executable === undefined ? {} : { executable: resolve(config.executable) }),
    updateIntervalHours,
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function recordEntry(value: unknown): RuntimeRecordEntry | undefined {
  if (!isRecord(value)) return undefined
  if (
    typeof value.version !== 'string' ||
    !/^\d+\.\d+\.\d+$/u.test(value.version) ||
    typeof value.path !== 'string' ||
    value.path === '' ||
    value.path.includes('\0') ||
    typeof value.sha256 !== 'string' ||
    !SHA256.test(value.sha256)
  )
    return undefined
  return { version: value.version, path: value.path, sha256: value.sha256 }
}

function parseRecord(value: unknown): RuntimeRecord | undefined {
  if (!isRecord(value) || value.schema !== RECORD_SCHEMA) return undefined
  if (
    typeof value.generation !== 'number' ||
    !Number.isSafeInteger(value.generation) ||
    value.generation < 0
  )
    return undefined
  const current = value.current === undefined ? undefined : recordEntry(value.current)
  if (value.current !== undefined && current === undefined) return undefined
  const lastGood = value.lastGood === undefined ? undefined : recordEntry(value.lastGood)
  if (value.lastGood !== undefined && lastGood === undefined) return undefined
  return {
    schema: 1,
    generation: value.generation,
    ...(current === undefined ? {} : { current }),
    ...(lastGood === undefined ? {} : { lastGood }),
  }
}

export function parseVersionText(text: string): string | undefined {
  const line = text.trim().split(/\r?\n/u)[0]?.trim() ?? ''
  return VERSION_TEXT.test(line) ? line : undefined
}

export async function probeExecutableVersion(
  executable: string,
  signal?: AbortSignal,
): Promise<string | undefined> {
  let directory: string
  try {
    directory = await mkdtemp(join(tmpdir(), 'dsh-openspec-probe-'))
  } catch {
    return undefined
  }
  try {
    const result = await runProcess(executable, ['--version'], {
      cwd: directory,
      timeoutMs: PROBE_TIMEOUT_MS,
      maxOutputBytes: PROBE_MAX_OUTPUT_BYTES,
      ...(signal === undefined ? {} : { signal }),
    })
    if (result.error !== undefined || result.timedOut || result.overflowed || result.exitCode !== 0)
      return undefined
    return parseVersionText(result.stdout.toString('utf8'))
  } catch {
    return undefined
  } finally {
    await rm(directory, { recursive: true, force: true }).catch(() => {})
  }
}

export interface RuntimeManagerOptions extends OpenSpecRuntimeConfig {
  platform?: NodeJS.Platform
  arch?: string
  libc?: 'glibc' | 'musl'
  env?: Readonly<Record<string, string | undefined>>
  home?: string
  fetch?: FetchLike
  probe?: (executable: string, signal?: AbortSignal) => Promise<string | undefined>
  pathRegistry?: ProcessPathRegistry
  log?: (message: string) => void
  now?: () => Date
  lockWaitMs?: number
  lockStaleMs?: number
}

/**
 * Owns the private OpenSpec standalone runtime: immutable versioned copies,
 * checksum-verified downloads, selection recovery, and the Host-process-only
 * PATH contribution seen by newly launched DSH children.
 */
export class OpenSpecRuntimeManager {
  readonly config?: ResolvedRuntimeConfig
  private readonly platform: NodeJS.Platform
  private readonly arch: string
  private readonly libc: 'glibc' | 'musl' | undefined
  private readonly fetchImpl: FetchLike
  private readonly probe: (executable: string, signal?: AbortSignal) => Promise<string | undefined>
  private readonly pathRegistry: ProcessPathRegistry
  private readonly log: (message: string) => void
  private readonly now: () => Date
  private readonly lockWaitMs: number
  private readonly lockStaleMs: number
  private readonly owner = Symbol('openspec-runtime')
  private readonly abort = new AbortController()
  private readonly changeListeners = new Set<() => void>()
  private initialized: Promise<void> | undefined
  private refreshPromise: Promise<RuntimeSelection | undefined> | undefined
  private selection: RuntimeSelection | undefined
  private phase: RuntimePhase = 'starting'
  private lastAttempt: string | undefined
  private lastError: string | undefined
  private exposureError: string | undefined
  private generation = 0
  private disposed = false
  private explicitError: string | undefined
  private recoverNote: string | undefined
  private configError: string | undefined

  constructor(options: RuntimeManagerOptions = {}) {
    this.platform = options.platform ?? process.platform
    this.arch = options.arch ?? process.arch
    this.libc = options.libc ?? detectHostLibc(this.platform)
    this.fetchImpl = options.fetch ?? fetch
    this.probe = options.probe ?? probeExecutableVersion
    this.pathRegistry = options.pathRegistry ?? hostProcessPath
    this.log = options.log ?? (() => {})
    this.now = options.now ?? (() => new Date())
    this.lockWaitMs = options.lockWaitMs ?? 60_000
    this.lockStaleMs = options.lockStaleMs ?? 10 * 60_000
    try {
      this.config = resolveRuntimeConfig(
        options,
        options.env ?? process.env,
        this.platform,
        options.home,
      )
    } catch (error: unknown) {
      this.configError = error instanceof Error ? error.message : String(error)
      this.phase = 'configuration-error'
      this.lastError = this.configError
    }
  }

  get current(): RuntimeSelection | undefined {
    return this.selection
  }

  get available(): boolean {
    return this.selection !== undefined
  }

  /** Immediate local recovery; network refresh begins only through refresh/start. */
  initialize(): Promise<void> {
    this.initialized ??= this.doInitialize()
    return this.initialized
  }

  /** Start local recovery and, when enabled, one asynchronous update pass. */
  async start(): Promise<void> {
    await this.initialize()
    if (this.disposed || this.config === undefined || this.configError !== undefined) return
    if (this.config.executable === undefined && this.config.autoInstall) void this.refresh()
  }

  /** Resolve the selected executable for a Host operation. */
  async acquire(): Promise<RuntimeSelection> {
    await this.initialize()
    if (this.selection !== undefined) return this.selection
    const message =
      this.lastError ??
      (this.phase === 'installing' || this.phase === 'updating'
        ? 'The OpenSpec runtime is being installed or updated.'
        : 'No usable OpenSpec runtime is available.')
    throw new OpenSpecRuntimeError(message, this.phase)
  }

  /** The selection already resolved by this manager, for latency-sensitive reads. */
  selectionNow(): RuntimeSelection | undefined {
    return this.selection
  }

  /** Subscribe to successful selection changes; returns the disposer. */
  onChange(listener: () => void): () => void {
    this.changeListeners.add(listener)
    return () => this.changeListeners.delete(listener)
  }

  private notifySelectionChanged(): void {
    for (const listener of [...this.changeListeners]) {
      try {
        listener()
      } catch (error: unknown) {
        this.log(
          `OpenSpec runtime change listener failed: ${
            error instanceof Error ? error.message : String(error)
          }`,
        )
      }
    }
  }

  status(): RuntimeStatus {
    const exposure =
      this.selection === undefined
        ? 'inactive'
        : this.selection.source === 'external'
          ? 'external'
          : this.exposureError !== undefined
            ? 'error'
            : this.pathRegistry.active === dirname(this.selection.executable)
              ? 'active'
              : 'inactive'
    return {
      phase: this.phase,
      ...(this.selection === undefined ? {} : { selection: this.selection }),
      ...(this.config === undefined ? {} : { cacheDir: this.config.cacheDir }),
      autoInstall: this.config?.autoInstall ?? true,
      updateIntervalHours: this.config?.updateIntervalHours ?? DEFAULT_UPDATE_INTERVAL_HOURS,
      ...(this.lastAttempt === undefined ? {} : { lastAttempt: this.lastAttempt }),
      ...(this.lastError === undefined ? {} : { lastError: this.lastError }),
      exposure,
      ...(this.exposureError === undefined ? {} : { exposureError: this.exposureError }),
    }
  }

  /** Check latest stable releases and publish a newer complete version. */
  refresh(): Promise<RuntimeSelection | undefined> {
    this.refreshPromise ??= this.doRefresh().finally(() => {
      this.refreshPromise = undefined
    })
    return this.refreshPromise
  }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    this.abort.abort()
    this.pathRegistry.delete(this.owner)
  }

  private async doInitialize(): Promise<void> {
    if (this.config === undefined) return
    try {
      if (this.config.executable !== undefined) {
        await this.validateExplicit()
        return
      }
      const found = await this.syncFromRecord()
      if (!found && this.selection === undefined && this.phase === 'starting') {
        this.phase = 'unavailable'
      }
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : String(error)
      this.lastError = message
      if (this.selection === undefined) this.phase = 'unavailable'
      this.log(`OpenSpec runtime initialization failed: ${message}`)
    }
  }

  private async validateExplicit(): Promise<void> {
    const executable = this.config?.executable
    if (executable === undefined) return
    const extension = extname(executable).toLowerCase()
    if (['.cmd', '.bat', '.ps1'].includes(extension)) {
      this.explicitError =
        'The explicit OpenSpec executable must be a native executable, not a shell shim.'
      this.phase = 'configuration-error'
      this.lastError = this.explicitError
      this.selection = undefined
      this.releaseExposure()
      return
    }
    let info: Awaited<ReturnType<typeof lstat>>
    try {
      info = await lstat(executable)
    } catch {
      this.explicitError = `The explicit OpenSpec executable does not exist: ${executable}`
      this.phase = 'configuration-error'
      this.lastError = this.explicitError
      this.selection = undefined
      this.releaseExposure()
      return
    }
    if (!info.isFile() || info.isSymbolicLink()) {
      this.explicitError = 'The explicit OpenSpec executable must be a regular file.'
      this.phase = 'configuration-error'
      this.lastError = this.explicitError
      this.selection = undefined
      this.releaseExposure()
      return
    }
    const version = await this.probe(executable, this.abort.signal)
    if (version === undefined) {
      this.explicitError = 'The explicit OpenSpec executable did not report a valid version.'
      this.phase = 'configuration-error'
      this.lastError = this.explicitError
      this.selection = undefined
      this.releaseExposure()
      return
    }
    this.generation += 1
    this.selection = { executable, version, source: 'external', generation: this.generation }
    this.notifySelectionChanged()
    this.explicitError = undefined
    this.lastError = undefined
    this.phase = 'ready'
    this.releaseExposure()
  }

  private releaseExposure(): void {
    try {
      this.pathRegistry.delete(this.owner)
      this.exposureError = undefined
    } catch (error: unknown) {
      this.exposureError = error instanceof Error ? error.message : String(error)
    }
  }

  private exposeManaged(executable: string): void {
    if (this.disposed || this.config?.executable !== undefined) return
    try {
      this.pathRegistry.set(this.owner, dirname(executable))
      this.exposureError = undefined
    } catch (error: unknown) {
      this.exposureError = error instanceof Error ? error.message : String(error)
      this.log(`OpenSpec runtime PATH exposure failed: ${this.exposureError}`)
    }
  }

  private async readRecord(): Promise<{
    record?: RuntimeRecord
    malformed: boolean
    existed: boolean
  }> {
    if (this.config === undefined) return { malformed: false, existed: false }
    let text: string
    try {
      text = await readFile(runtimeRecordPath(this.config.cacheDir), 'utf8')
    } catch (error: unknown) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT')
        return { malformed: false, existed: false }
      return { malformed: true, existed: false }
    }
    try {
      const record = parseRecord(JSON.parse(text) as unknown)
      return record === undefined
        ? { malformed: true, existed: true }
        : { record, malformed: false, existed: true }
    } catch {
      return { malformed: true, existed: true }
    }
  }

  private async writeRecord(record: RuntimeRecord): Promise<void> {
    if (this.config === undefined) throw new Error('OpenSpec runtime config is unavailable')
    const path = runtimeRecordPath(this.config.cacheDir)
    const temporary = join(
      this.config.cacheDir,
      `.state-${String(process.pid)}-${String(Date.now())}-${Math.random().toString(16).slice(2)}.tmp`,
    )
    try {
      await mkdir(this.config.cacheDir, { recursive: true })
      await writeFile(temporary, `${JSON.stringify(record, null, 2)}\n`, 'utf8')
      await rename(temporary, path)
    } catch (error: unknown) {
      await rm(temporary, { force: true }).catch(() => {})
      throw error
    }
  }

  private entryPath(entry: RuntimeRecordEntry): string | undefined {
    if (
      this.config === undefined ||
      isAbsolute(entry.path) ||
      isAbsoluteFor(this.platform, entry.path)
    ) {
      return undefined
    }
    const absolute = resolve(this.config.cacheDir, entry.path)
    const rel = relative(this.config.cacheDir, absolute)
    if (rel === '' || rel.startsWith('..') || isAbsolute(rel)) return undefined
    return absolute
  }

  private async validateEntry(entry: RuntimeRecordEntry): Promise<string | undefined> {
    const absolute = this.entryPath(entry)
    if (absolute === undefined || this.config === undefined) return undefined
    try {
      const info = await lstat(absolute)
      if (info.isSymbolicLink() || !info.isFile()) return undefined
      const root = await realpath(this.config.cacheDir)
      const actual = await realpath(absolute)
      const rel = relative(root, actual)
      if (rel === '' || rel.startsWith('..') || isAbsolute(rel)) return undefined
      if ((await sha256File(actual)) !== entry.sha256) return undefined
      if ((await this.probe(actual, this.abort.signal)) !== entry.version) return undefined
      return actual
    } catch {
      return undefined
    }
  }

  private adopt(entry: RuntimeRecordEntry, absolute: string, generation: number): void {
    const previous = this.selection
    this.generation = Math.max(this.generation, generation)
    const next: RuntimeSelection = {
      executable: absolute,
      version: entry.version,
      source: 'managed',
      generation: this.generation,
    }
    this.selection = next
    this.phase = 'ready'
    if (
      previous === undefined ||
      previous.executable !== next.executable ||
      previous.version !== next.version ||
      previous.source !== next.source ||
      previous.generation !== next.generation
    )
      this.notifySelectionChanged()
    this.exposeManaged(absolute)
  }

  private async syncFromRecord(): Promise<RuntimeRecord | undefined> {
    if (this.config === undefined) return undefined
    const loaded = await this.readRecord()
    if (loaded.malformed) {
      this.lastError = loaded.existed
        ? 'The cached OpenSpec runtime record is malformed.'
        : (this.lastError ?? 'The cached OpenSpec runtime record is unreadable.')
      return undefined
    }
    const record = loaded.record
    if (record === undefined) {
      if (!loaded.existed && this.selection === undefined) this.phase = 'unavailable'
      return undefined
    }
    if (this.selection !== undefined && record.generation < this.generation) return record
    const attempts: Array<{ entry: RuntimeRecordEntry; role: 'current' | 'lastGood' }> = []
    if (record.current !== undefined) attempts.push({ entry: record.current, role: 'current' })
    if (record.lastGood !== undefined) attempts.push({ entry: record.lastGood, role: 'lastGood' })
    for (const attempt of attempts) {
      const absolute = await this.validateEntry(attempt.entry)
      if (absolute === undefined) continue
      let generation = record.generation
      if (attempt.role === 'lastGood') {
        generation = record.generation + 1
        const recovered: RuntimeRecord = {
          schema: 1,
          generation,
          current: attempt.entry,
          lastGood: attempt.entry,
        }
        try {
          await this.writeRecord(recovered)
        } catch (error: unknown) {
          this.log(
            `OpenSpec runtime recovery record could not be written: ${
              error instanceof Error ? error.message : String(error)
            }`,
          )
        }
        this.recoverNote = `Recovered OpenSpec ${attempt.entry.version} from the last-good runtime.`
      }
      this.adopt(attempt.entry, absolute, generation)
      if (this.recoverNote !== undefined) {
        this.lastError = undefined
        this.log(this.recoverNote)
      }
      return record
    }
    if (this.selection === undefined) {
      this.phase = 'unavailable'
      this.lastError = this.lastError ?? 'The cached OpenSpec runtime failed validation.'
    }
    return record
  }

  private async doRefresh(): Promise<RuntimeSelection | undefined> {
    await this.initialize()
    if (this.disposed || this.config === undefined) return this.selection
    if (this.configError !== undefined || this.explicitError !== undefined) return this.selection
    if (this.config.executable !== undefined) {
      await this.validateExplicit()
      return this.selection
    }
    if (!this.config.autoInstall) return this.selection
    this.lastAttempt = this.now().toISOString()
    this.phase = this.selection === undefined ? 'installing' : 'updating'
    let release: (() => Promise<void>) | undefined
    try {
      release = await this.acquireLock()
      if (this.disposed) return this.selection
      const recordBefore = await this.syncFromRecord()
      if (this.disposed) return this.selection
      const discovered = await latestCompleteRelease(
        this.fetchImpl,
        this.platform,
        this.arch,
        this.libc,
        this.abort.signal,
      )
      if (this.disposed) return this.selection
      if (
        this.selection?.source === 'managed' &&
        compareVersions(this.selection.version, discovered.version) >= 0
      ) {
        this.phase = 'ready'
        this.lastError = undefined
        return this.selection
      }
      const checksum = checksumFor(discovered.checksums, discovered.assetName)
      if (checksum === undefined)
        throw new Error(`OpenSpec checksums do not list ${discovered.assetName}`)
      const archive = await fetchBytes(
        this.fetchImpl,
        `${OPENSPEC_DOWNLOAD_ROOT}/${discovered.tag}/${discovered.assetName}`,
        MAX_ARCHIVE_BYTES,
        this.abort.signal,
      )
      if (sha256Hex(archive) !== checksum) throw new Error('OpenSpec archive checksum mismatch')
      const extracted = extractRuntimeArchive(discovered.assetName, archive, this.platform)
      const digest = sha256Hex(extracted.executable)
      const versionDir = runtimeVersionDirectory(
        this.config.cacheDir,
        this.platform,
        this.arch,
        this.libc,
        discovered.version,
      )
      const executableName = this.platform === 'win32' ? 'openspec.exe' : 'openspec'
      const finalExecutable = join(versionDir, executableName)
      let createdFinal = false
      let existing = false
      try {
        const info = await lstat(versionDir)
        if (info.isSymbolicLink() || !info.isDirectory())
          throw new Error('The OpenSpec version directory is not a normal directory.')
        existing = true
      } catch (error: unknown) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
      }
      if (!existing) {
        const versionsParent = dirname(versionDir)
        await mkdir(versionsParent, { recursive: true })
        const stagingRoot = join(this.config.cacheDir, 'staging')
        await mkdir(stagingRoot, { recursive: true })
        const staging = await mkdtemp(join(stagingRoot, `${discovered.version}-`))
        try {
          const stagedExecutable = join(staging, executableName)
          await writeFile(stagedExecutable, extracted.executable, { mode: 0o755 })
          if (this.platform !== 'win32') await chmod(stagedExecutable, 0o755)
          if (extracted.license !== undefined)
            await writeFile(join(staging, 'LICENSE'), extracted.license)
          if ((await this.probe(stagedExecutable, this.abort.signal)) !== discovered.version)
            throw new Error('OpenSpec candidate failed its version probe')
          try {
            await rename(staging, versionDir)
            createdFinal = true
          } catch (error: unknown) {
            if (!existsSync(versionDir)) throw error
            await rm(staging, { recursive: true, force: true }).catch(() => {})
            existing = true
          }
        } catch (error: unknown) {
          await rm(staging, { recursive: true, force: true }).catch(() => {})
          throw error
        }
      }
      if (existing) {
        const info = await lstat(finalExecutable).catch(() => undefined)
        if (info === undefined || !info.isFile() || info.isSymbolicLink())
          throw new Error('The existing OpenSpec version directory conflicts with the candidate.')
        if ((await sha256File(finalExecutable)) !== digest)
          throw new Error(
            'The existing OpenSpec version directory contains a different executable.',
          )
        if ((await this.probe(finalExecutable, this.abort.signal)) !== discovered.version)
          throw new Error('The existing OpenSpec version failed its version probe.')
      } else if (createdFinal) {
        if ((await this.probe(finalExecutable, this.abort.signal)) !== discovered.version) {
          await rm(versionDir, { recursive: true, force: true }).catch(() => {})
          throw new Error('OpenSpec candidate failed its post-publish version probe')
        }
      }
      if (this.disposed) return this.selection
      const previous =
        recordBefore?.current !== undefined &&
        recordBefore.current.version === this.selection?.version
          ? recordBefore.current
          : recordBefore?.lastGood
      const next: RuntimeRecord = {
        schema: 1,
        generation: (recordBefore?.generation ?? this.generation) + 1,
        current: {
          version: discovered.version,
          path: relative(this.config.cacheDir, finalExecutable).split('\\').join('/'),
          sha256: digest,
        },
        ...(previous === undefined ? {} : { lastGood: previous }),
      }
      await this.writeRecord(next)
      this.generation = next.generation
      this.selection = {
        executable: finalExecutable,
        version: discovered.version,
        source: 'managed',
        generation: next.generation,
      }
      this.notifySelectionChanged()
      this.phase = 'ready'
      this.lastError = undefined
      this.recoverNote = undefined
      this.exposeManaged(finalExecutable)
      return this.selection
    } catch (error: unknown) {
      if (this.disposed) return this.selection
      const message = error instanceof Error ? error.message : String(error)
      this.lastError = message
      if (this.selection === undefined) {
        if (message.includes('no supported OpenSpec standalone asset')) {
          this.phase = 'unsupported'
        } else if (this.configError !== undefined) {
          this.phase = 'configuration-error'
        } else {
          this.phase = 'unavailable'
        }
      } else {
        this.phase = 'ready'
      }
      this.log(`OpenSpec runtime update failed: ${message}`)
      return this.selection
    } finally {
      await release?.().catch(() => {})
    }
  }

  private async acquireLock(): Promise<() => Promise<void>> {
    if (this.config === undefined) throw new Error('OpenSpec runtime config is unavailable')
    const lock = join(this.config.cacheDir, '.lock')
    const owner = join(lock, 'pid')
    await mkdir(this.config.cacheDir, { recursive: true })
    const deadline = Date.now() + this.lockWaitMs
    for (;;) {
      try {
        await mkdir(lock)
        await writeFile(owner, String(process.pid), 'utf8')
        let released = false
        return async () => {
          if (released) return
          released = true
          await rm(lock, { recursive: true, force: true }).catch(() => {})
        }
      } catch (error: unknown) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
        let stale = false
        try {
          stale = Date.now() - (await stat(lock)).mtimeMs > this.lockStaleMs
        } catch {
          stale = false
        }
        if (stale) {
          await rm(lock, { recursive: true, force: true }).catch(() => {})
          continue
        }
        if (Date.now() > deadline)
          throw new Error('Another OpenSpec runtime publisher holds the cache lock.')
        await new Promise((resolvePromise) => setTimeout(resolvePromise, 50))
      }
    }
  }
}
