import { createHash, randomUUID } from 'node:crypto'
import { createReadStream, createWriteStream, type Dirent, type Stats } from 'node:fs'
import {
  chmod,
  cp,
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  readlink,
  realpath,
  rename,
  rm,
  rmdir,
  symlink,
  unlink,
  writeFile,
} from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'

/**
 * Immutable, content-addressed review snapshots. A published snapshot is
 * keyed by the verified inputs, checked against its manifest and copied into a
 * private writable directory before a reviewer can mutate it.
 */

export const SNAPSHOT_FORMAT_VERSION = 1
export const SNAPSHOT_MANIFEST_FILE = '.snapshot-manifest.json'
const SNAPSHOT_KEY_DOMAIN = 'workflows-snapshot-key-v1'
const SHA256_RE = /^[0-9a-f]{64}$/u
const FILE_MODE_RE = /^(?:100644|100755)$/u
const MAX_SNAPSHOT_CHAIN_DEPTH = 32

export interface SnapshotKeyInput {
  readonly repositoryIdentity: string
  readonly worktreeIdentity: string
  readonly reviewScope: string
  readonly headOid: string
  readonly verifiedInputsDigest: string
  readonly changeDigest: string
  readonly snapshotFormatVersion: number
}

export type SnapshotFileMode = '100644' | '100755' | '120000'
export type SnapshotFileType = 'file' | 'symlink'

export interface SnapshotManifestFile {
  readonly path: string
  readonly size: number
  readonly sha256: string
  readonly mode: SnapshotFileMode
  readonly type: SnapshotFileType
}

export interface SnapshotBaseReference {
  readonly key: string
  readonly manifestSha256: string
}

export interface SnapshotManifest {
  readonly version: 1
  readonly files: readonly SnapshotManifestFile[]
  /** Shared base snapshot whose unchanged files this snapshot inherits. */
  readonly base?: SnapshotBaseReference
  /** Files physically stored in this snapshot directory when `base` is used. */
  readonly stored?: readonly string[]
}

export interface ImmutableSnapshot {
  readonly key: string
  readonly scopeIdentity: string
  readonly directory: string
  readonly manifest: SnapshotManifest
}

export interface SnapshotFileSource {
  readonly source: string
  readonly path?: string
  readonly mode?: SnapshotFileMode
}

export interface SnapshotFilesSource {
  readonly files: readonly SnapshotFileSource[]
}

export interface SnapshotDirectorySource {
  readonly directory: string
  /** Repository-relative files/directories; omitted means the whole directory. */
  readonly paths?: readonly string[]
}

export type SnapshotSource = string | SnapshotDirectorySource | SnapshotFilesSource

export interface SnapshotVerification {
  readonly generation: number
  readonly headOid: string
  readonly verifiedInputsDigest: string
}

export type SnapshotVerifierResult = boolean | SnapshotVerification

export type SnapshotVerifier = (
  captured: SnapshotVerification,
  signal: AbortSignal,
) => SnapshotVerifierResult | Promise<SnapshotVerifierResult>

export interface SnapshotRequest extends SnapshotKeyInput {
  readonly generation?: number
  readonly verify?: SnapshotVerifier
  readonly signal?: AbortSignal
}

export interface SnapshotCreateInput extends SnapshotRequest {
  readonly sources: readonly SnapshotSource[]
}

export interface SnapshotPublishInput extends SnapshotRequest {
  readonly manifest: SnapshotManifest
  readonly sourceDirectory: string
}

export interface SnapshotOpenInput extends Omit<SnapshotRequest, 'reviewScope'> {
  readonly reviewScope?: string
  readonly sources?: readonly SnapshotSource[]
  readonly manifest?: SnapshotManifest
  readonly sourceDirectory?: string
}

export interface SnapshotLease {
  readonly key: string
  readonly scopeIdentity: string
  /** Resolves when the shared immutable snapshot is ready. */
  readonly ready: Promise<ImmutableSnapshot>
  /** Alias for `ready`. */
  readonly snapshot: Promise<ImmutableSnapshot>
  /** Drop this consumer; the last pre-ready release cancels and reclaims. */
  release(): Promise<void>
  /** Cancel only this consumer; other consumers keep sharing preparation. */
  cancel(): Promise<void>
}

export interface SnapshotCacheStats {
  readonly builds: number
  readonly hits: number
  readonly joins: number
  readonly cancels: number
  readonly stale: number
  readonly evictions: number
  readonly sharedBases: number
  readonly filesCopied: number
  readonly filesInherited: number
}

export interface SnapshotCacheOptions {
  readonly cacheDir: string
}

export class SnapshotStaleError extends Error {
  readonly code = 'SNAPSHOT_STALE'
  constructor(
    readonly key: string,
    readonly captured: SnapshotVerification,
    readonly current?: SnapshotVerification,
  ) {
    super('the captured review inputs no longer match the current generation, head or digest')
    this.name = 'SnapshotStaleError'
  }
}

export class SnapshotIntegrityError extends Error {
  readonly code = 'SNAPSHOT_INTEGRITY'
  constructor(message: string) {
    super(message)
    this.name = 'SnapshotIntegrityError'
  }
}

export class SnapshotPathError extends Error {
  readonly code = 'SNAPSHOT_PATH'
  constructor(message: string) {
    super(message)
    this.name = 'SnapshotPathError'
  }
}

export class SnapshotCancelledError extends Error {
  readonly code = 'SNAPSHOT_CANCELLED'
  constructor(message = 'the snapshot preparation was cancelled') {
    super(message)
    this.name = 'SnapshotCancelledError'
  }
}

export class SnapshotBusyError extends Error {
  readonly code = 'SNAPSHOT_BUSY'
  constructor(message = 'the snapshot still has active consumers') {
    super(message)
    this.name = 'SnapshotBusyError'
  }
}

function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0
}

function sha256Hex(data: string | Buffer): string {
  return createHash('sha256').update(data).digest('hex')
}

function requireText(value: unknown, name: string): string {
  if (typeof value !== 'string' || value.length === 0) {
    throw new TypeError(`${name} must be a non-empty string`)
  }
  return value
}

export function snapshotKey(input: SnapshotKeyInput): string {
  requireText(input.repositoryIdentity, 'repositoryIdentity')
  requireText(input.worktreeIdentity, 'worktreeIdentity')
  requireText(input.reviewScope, 'reviewScope')
  requireText(input.headOid, 'headOid')
  requireText(input.verifiedInputsDigest, 'verifiedInputsDigest')
  requireText(input.changeDigest, 'changeDigest')
  if (
    typeof input.snapshotFormatVersion !== 'number' ||
    !Number.isFinite(input.snapshotFormatVersion)
  ) {
    throw new TypeError('snapshotFormatVersion must be a finite number')
  }
  return sha256Hex(
    JSON.stringify([
      SNAPSHOT_KEY_DOMAIN,
      input.repositoryIdentity,
      input.worktreeIdentity,
      input.reviewScope,
      input.headOid,
      input.verifiedInputsDigest,
      input.changeDigest,
      input.snapshotFormatVersion,
    ]),
  )
}

function normalizeManifestPath(path: unknown): string {
  if (
    typeof path !== 'string' ||
    path === '' ||
    path.includes('\0') ||
    path.includes('\\') ||
    isAbsolute(path) ||
    /^[A-Za-z]:/u.test(path)
  ) {
    throw new SnapshotPathError('snapshot manifest path is not a safe relative path')
  }
  if (path === SNAPSHOT_MANIFEST_FILE) {
    throw new SnapshotPathError('snapshot manifest path uses a reserved name')
  }
  const segments = path.split('/')
  if (segments.some((segment) => segment === '' || segment === '.' || segment === '..')) {
    throw new SnapshotPathError('snapshot manifest path contains traversal or an empty segment')
  }
  return path
}

function normalizeSourceRelativePath(raw: string): string {
  requireText(raw, 'source path')
  if (raw.includes('\0')) throw new SnapshotPathError('snapshot source path contains a NUL byte')
  const normalized = raw.replaceAll('\\', '/').replace(/^\.\//u, '').replace(/\/+$/u, '')
  if (normalized === '.' || normalized === '') return ''
  if (isAbsolute(raw) || isAbsolute(normalized) || /^[A-Za-z]:/u.test(normalized)) {
    throw new SnapshotPathError('snapshot source path must be relative')
  }
  const segments = normalized.split('/')
  if (segments.some((segment) => segment === '' || segment === '.' || segment === '..')) {
    throw new SnapshotPathError('snapshot source path contains traversal')
  }
  return normalized
}

function containedPath(root: string, path: string): string {
  const resolvedRoot = resolve(root)
  const target = resolve(resolvedRoot, path)
  const rel = relative(resolvedRoot, target)
  if (
    rel === '' ||
    rel === '..' ||
    rel.startsWith(`..${sep}`) ||
    isAbsolute(rel) ||
    target === resolvedRoot
  ) {
    throw new SnapshotPathError('snapshot path escapes its containing directory')
  }
  return target
}

function validateManifest(value: unknown): SnapshotManifest {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new SnapshotIntegrityError('snapshot manifest is not an object')
  }
  const record = value as Record<string, unknown>
  if (record.version !== 1 || !Array.isArray(record.files)) {
    throw new SnapshotIntegrityError('snapshot manifest has an unsupported version or shape')
  }
  const seen = new Set<string>()
  const files: SnapshotManifestFile[] = []
  for (const raw of record.files) {
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
      throw new SnapshotIntegrityError('snapshot manifest entry is not an object')
    }
    const entry = raw as Record<string, unknown>
    const path = normalizeManifestPath(entry.path)
    if (seen.has(path))
      throw new SnapshotIntegrityError('snapshot manifest contains duplicate paths')
    seen.add(path)
    if (typeof entry.size !== 'number' || !Number.isSafeInteger(entry.size) || entry.size < 0) {
      throw new SnapshotIntegrityError('snapshot manifest file size is invalid')
    }
    if (typeof entry.sha256 !== 'string' || !SHA256_RE.test(entry.sha256)) {
      throw new SnapshotIntegrityError('snapshot manifest file digest is invalid')
    }
    if (
      (entry.mode !== '100644' && entry.mode !== '100755' && entry.mode !== '120000') ||
      (entry.type !== 'file' && entry.type !== 'symlink')
    ) {
      throw new SnapshotIntegrityError('snapshot manifest file mode/type is invalid')
    }
    if (
      (entry.type === 'symlink' && entry.mode !== '120000') ||
      (entry.type === 'file' && entry.mode === '120000')
    ) {
      throw new SnapshotIntegrityError('snapshot manifest file mode/type disagree')
    }
    files.push(
      Object.freeze({
        path,
        size: entry.size,
        sha256: entry.sha256,
        mode: entry.mode as SnapshotFileMode,
        type: entry.type as SnapshotFileType,
      }),
    )
  }
  let base: SnapshotBaseReference | undefined
  if (record.base !== undefined) {
    if (typeof record.base !== 'object' || record.base === null || Array.isArray(record.base)) {
      throw new SnapshotIntegrityError('snapshot manifest base reference is invalid')
    }
    const rawBase = record.base as Record<string, unknown>
    if (
      typeof rawBase.key !== 'string' ||
      !SHA256_RE.test(rawBase.key) ||
      typeof rawBase.manifestSha256 !== 'string' ||
      !SHA256_RE.test(rawBase.manifestSha256)
    ) {
      throw new SnapshotIntegrityError('snapshot manifest base reference is invalid')
    }
    base = Object.freeze({ key: rawBase.key, manifestSha256: rawBase.manifestSha256 })
  }
  let stored: readonly string[] | undefined
  if (base !== undefined) {
    if (!Array.isArray(record.stored)) {
      throw new SnapshotIntegrityError('shared snapshot manifest has no stored file list')
    }
    const storedPaths: string[] = []
    const storedSeen = new Set<string>()
    for (const raw of record.stored) {
      const path = normalizeManifestPath(raw)
      if (storedSeen.has(path) || !seen.has(path)) {
        throw new SnapshotIntegrityError('shared snapshot manifest stored list is invalid')
      }
      storedSeen.add(path)
      storedPaths.push(path)
    }
    storedPaths.sort(compareText)
    stored = Object.freeze(storedPaths)
  } else if (record.stored !== undefined) {
    throw new SnapshotIntegrityError('snapshot manifest stored list requires a base')
  }
  return Object.freeze({
    version: 1 as const,
    files: Object.freeze(files),
    ...(base === undefined ? {} : { base }),
    ...(stored === undefined ? {} : { stored }),
  })
}

function snapshotManifestSha256(manifest: SnapshotManifest): string {
  const files = [...manifest.files].sort((left, right) => compareText(left.path, right.path))
  return sha256Hex(JSON.stringify([SNAPSHOT_FORMAT_VERSION, 'snapshot-manifest', files]))
}

function manifestFilesEqual(left: SnapshotManifestFile, right: SnapshotManifestFile): boolean {
  return (
    left.path === right.path &&
    left.size === right.size &&
    left.sha256 === right.sha256 &&
    left.mode === right.mode &&
    left.type === right.type
  )
}

function gitModeToFsMode(mode: SnapshotFileMode): number {
  if (mode === '100755') return 0o755
  if (mode === '100644') return 0o644
  return 0o644
}

function fileModeFromStat(statMode: number): SnapshotFileMode {
  return (statMode & 0o111) !== 0 ? '100755' : '100644'
}

function isMissingPathError(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException | undefined)?.code
  return code === 'ENOENT' || code === 'ENOTDIR'
}

function abortReason(signal: AbortSignal): Error {
  const reason: unknown = signal.reason
  if (reason instanceof Error) return reason
  return new SnapshotCancelledError()
}

function throwIfAborted(signal: AbortSignal): void {
  if (signal.aborted) throw abortReason(signal)
}

function raceWithAbort<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(abortReason(signal))
  return new Promise<T>((resolvePromise, rejectPromise) => {
    const onAbort = (): void => {
      rejectPromise(abortReason(signal))
    }
    signal.addEventListener('abort', onAbort, { once: true })
    promise.then(
      (value) => {
        signal.removeEventListener('abort', onAbort)
        resolvePromise(value)
      },
      (error: unknown) => {
        signal.removeEventListener('abort', onAbort)
        rejectPromise(error)
      },
    )
  })
}

async function verifyGeneration(
  input: Pick<SnapshotRequest, 'generation' | 'headOid' | 'verifiedInputsDigest' | 'verify'>,
  key: string,
  captured: SnapshotVerification,
  signal: AbortSignal,
): Promise<void> {
  const verify = input.verify
  if (verify === undefined) return
  let result: SnapshotVerifierResult
  try {
    result = await raceWithAbort(
      Promise.resolve().then(() => verify(captured, signal)),
      signal,
    )
  } catch (error) {
    if (signal.aborted) throw abortReason(signal)
    if (error instanceof SnapshotStaleError) throw error
    throw error
  }
  throwIfAborted(signal)
  if (result === false) throw new SnapshotStaleError(key, captured)
  if (typeof result === 'object' && result !== null) {
    if (
      result.generation !== captured.generation ||
      result.headOid !== captured.headOid ||
      result.verifiedInputsDigest !== captured.verifiedInputsDigest
    ) {
      throw new SnapshotStaleError(key, captured, result)
    }
    return
  }
  if (result !== true) throw new SnapshotStaleError(key, captured)
}

function isSafeSymlinkTarget(linkPath: string, target: string): boolean {
  if (
    target === '' ||
    target.includes('\0') ||
    isAbsolute(target) ||
    /^[A-Za-z]:[\\/]/u.test(target)
  ) {
    return false
  }
  const segments = linkPath.split('/')
  segments.pop()
  const stack: string[] = []
  for (const segment of [...segments, ...target.replaceAll('\\', '/').split('/')]) {
    if (segment === '' || segment === '.') continue
    if (segment === '..') {
      if (stack.length === 0) return false
      stack.pop()
      continue
    }
    stack.push(segment)
  }
  return true
}

async function hashFileStream(
  absolute: string,
  signal?: AbortSignal,
): Promise<{ sha256: string; size: number }> {
  const hash = createHash('sha256')
  let size = 0
  const stream = createReadStream(absolute, signal === undefined ? undefined : { signal })
  for await (const chunk of stream) {
    if (signal?.aborted === true) throw abortReason(signal)
    const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array)
    hash.update(bytes)
    size += bytes.length
  }
  return { sha256: hash.digest('hex'), size }
}

async function copyFileStreaming(
  source: string,
  destination: string,
  signal: AbortSignal,
): Promise<{ sha256: string; size: number }> {
  const hash = createHash('sha256')
  let size = 0
  const transform = new Transform({
    transform(chunk: Buffer, _encoding, callback) {
      if (signal.aborted) {
        callback(abortReason(signal))
        return
      }
      hash.update(chunk)
      size += chunk.length
      callback(null, chunk)
    },
  })
  const read = createReadStream(source, { signal })
  const write = createWriteStream(destination, { flags: 'wx', mode: 0o600 })
  await pipeline(read, transform, write, { signal })
  return { sha256: hash.digest('hex'), size }
}

interface SnapshotIdentityMetadata {
  readonly repositoryIdentity: string
  readonly worktreeIdentity: string
  readonly reviewScope: string
  readonly snapshotFormatVersion: number
}

interface StoredSnapshotMetadata {
  readonly identity?: SnapshotIdentityMetadata
  readonly createdAt?: number
  readonly depth?: number
}

async function writeStoredManifest(
  directory: string,
  key: string,
  manifest: SnapshotManifest,
  metadata: StoredSnapshotMetadata = {},
): Promise<void> {
  await writeFile(
    join(directory, SNAPSHOT_MANIFEST_FILE),
    `${JSON.stringify(
      {
        version: manifest.version,
        key,
        ...(metadata.identity === undefined ? {} : { identity: metadata.identity }),
        ...(metadata.createdAt === undefined ? {} : { createdAt: metadata.createdAt }),
        ...(metadata.depth === undefined ? {} : { depth: metadata.depth }),
        ...(manifest.base === undefined ? {} : { base: manifest.base }),
        ...(manifest.stored === undefined ? {} : { stored: manifest.stored }),
        files: manifest.files,
      },
      null,
      2,
    )}\n`,
    'utf8',
  )
}

function parseStoredMetadata(record: Record<string, unknown>): StoredSnapshotMetadata {
  let identity: SnapshotIdentityMetadata | undefined
  if (typeof record.identity === 'object' && record.identity !== null) {
    const raw = record.identity as Record<string, unknown>
    if (
      typeof raw.repositoryIdentity === 'string' &&
      raw.repositoryIdentity.length > 0 &&
      typeof raw.worktreeIdentity === 'string' &&
      raw.worktreeIdentity.length > 0 &&
      typeof raw.reviewScope === 'string' &&
      raw.reviewScope.length > 0 &&
      typeof raw.snapshotFormatVersion === 'number' &&
      Number.isFinite(raw.snapshotFormatVersion)
    ) {
      identity = Object.freeze({
        repositoryIdentity: raw.repositoryIdentity,
        worktreeIdentity: raw.worktreeIdentity,
        reviewScope: raw.reviewScope,
        snapshotFormatVersion: raw.snapshotFormatVersion,
      })
    }
  }
  const createdAt =
    typeof record.createdAt === 'number' && Number.isFinite(record.createdAt)
      ? record.createdAt
      : undefined
  const depth =
    typeof record.depth === 'number' && Number.isSafeInteger(record.depth) && record.depth > 0
      ? record.depth
      : undefined
  return Object.freeze({
    ...(identity === undefined ? {} : { identity }),
    ...(createdAt === undefined ? {} : { createdAt }),
    ...(depth === undefined ? {} : { depth }),
  })
}

async function readStoredSnapshot(
  directory: string,
  expectedKey?: string,
): Promise<{ key: string; manifest: SnapshotManifest; metadata: StoredSnapshotMetadata }> {
  let raw: string
  try {
    raw = await readFile(join(directory, SNAPSHOT_MANIFEST_FILE), 'utf8')
  } catch {
    throw new SnapshotIntegrityError('snapshot manifest is missing or unreadable')
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    throw new SnapshotIntegrityError('snapshot manifest is not valid JSON')
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new SnapshotIntegrityError('stored snapshot manifest has an invalid shape')
  }
  const record = parsed as Record<string, unknown>
  if (typeof record.key !== 'string' || record.key.length === 0) {
    throw new SnapshotIntegrityError('stored snapshot manifest has no key')
  }
  if (expectedKey !== undefined && record.key !== expectedKey) {
    throw new SnapshotIntegrityError('stored snapshot manifest key does not match the snapshot key')
  }
  return {
    key: record.key,
    manifest: validateManifest(parsed),
    metadata: parseStoredMetadata(record),
  }
}

async function readStoredManifest(
  directory: string,
  expectedKey?: string,
): Promise<{ key: string; manifest: SnapshotManifest }> {
  const stored = await readStoredSnapshot(directory, expectedKey)
  return { key: stored.key, manifest: stored.manifest }
}

async function walkSnapshotFiles(
  current: string,
  prefix: string,
  files: Map<string, { absolute: string; type: SnapshotFileType; lstatMode: number }>,
): Promise<void> {
  let entries: Dirent<string>[]
  try {
    entries = await readdir(current, { withFileTypes: true })
  } catch {
    throw new SnapshotIntegrityError('snapshot directory cannot be read')
  }
  entries.sort((left, right) => compareText(left.name, right.name))
  for (const entry of entries) {
    const relativePath = prefix === '' ? entry.name : `${prefix}/${entry.name}`
    if (prefix === '' && entry.name === SNAPSHOT_MANIFEST_FILE) continue
    const absolute = join(current, entry.name)
    let info: Stats
    try {
      info = await lstat(absolute)
    } catch {
      throw new SnapshotIntegrityError('snapshot entry cannot be read')
    }
    if (info.isDirectory()) {
      await walkSnapshotFiles(absolute, relativePath, files)
      continue
    }
    const type: SnapshotFileType = info.isSymbolicLink()
      ? 'symlink'
      : info.isFile()
        ? 'file'
        : (() => {
            throw new SnapshotIntegrityError('snapshot contains an unsupported entry type')
          })()
    files.set(relativePath, { absolute, type, lstatMode: info.mode })
  }
}

async function verifySnapshotTree(
  directory: string,
  manifest: SnapshotManifest,
  visited: Set<string>,
  baseRootDirectory?: string,
): Promise<SnapshotManifest> {
  if (visited.has(directory)) {
    throw new SnapshotIntegrityError('snapshot base chain contains a cycle')
  }
  if (visited.size > 128) {
    throw new SnapshotIntegrityError('snapshot base chain is too deep')
  }
  visited.add(directory)
  let parent: SnapshotManifest | undefined
  if (manifest.base !== undefined) {
    if (manifest.stored === undefined) {
      throw new SnapshotIntegrityError('shared snapshot manifest has no stored file list')
    }
    const baseDir = join(baseRootDirectory ?? dirname(directory), manifest.base.key)
    const baseStored = await readStoredSnapshot(baseDir, manifest.base.key)
    if (snapshotManifestSha256(baseStored.manifest) !== manifest.base.manifestSha256) {
      throw new SnapshotIntegrityError('snapshot base manifest does not match its reference')
    }
    parent = await verifySnapshotTree(baseDir, baseStored.manifest, visited)
  }
  const local =
    manifest.stored === undefined
      ? new Set(manifest.files.map((file) => file.path))
      : new Set(manifest.stored)
  const actual = new Map<string, { absolute: string; type: SnapshotFileType; lstatMode: number }>()
  await walkSnapshotFiles(directory, '', actual)
  if (actual.size !== local.size) {
    throw new SnapshotIntegrityError('snapshot file set does not match its manifest')
  }
  for (const path of actual.keys()) {
    if (!local.has(path)) {
      throw new SnapshotIntegrityError('snapshot directory contains an unexpected file')
    }
  }
  const parentByPath =
    parent === undefined
      ? new Map<string, SnapshotManifestFile>()
      : new Map(parent.files.map((file) => [file.path, file]))
  for (const file of manifest.files) {
    if (!local.has(file.path)) {
      const inherited = parentByPath.get(file.path)
      if (inherited === undefined || !manifestFilesEqual(inherited, file)) {
        throw new SnapshotIntegrityError('snapshot inherited file does not match its base manifest')
      }
      continue
    }
    const found = actual.get(file.path)
    if (found === undefined) {
      throw new SnapshotIntegrityError('snapshot file listed in the manifest is missing')
    }
    if (found.type !== file.type) {
      throw new SnapshotIntegrityError('snapshot file type does not match its manifest')
    }
    if (file.type === 'symlink') {
      let target: string
      try {
        target = await readlink(found.absolute)
      } catch {
        throw new SnapshotIntegrityError('snapshot symlink cannot be read')
      }
      const bytes = Buffer.from(target, 'utf8')
      if (bytes.length !== file.size || sha256Hex(bytes) !== file.sha256) {
        throw new SnapshotIntegrityError('snapshot symlink target does not match its manifest')
      }
      if (!isSafeSymlinkTarget(file.path, target)) {
        throw new SnapshotPathError('snapshot symlink target escapes the snapshot root')
      }
      continue
    }
    let hashed: { sha256: string; size: number }
    try {
      hashed = await hashFileStream(found.absolute)
    } catch {
      throw new SnapshotIntegrityError('snapshot file cannot be hashed')
    }
    if (hashed.size !== file.size || hashed.sha256 !== file.sha256) {
      throw new SnapshotIntegrityError('snapshot file content does not match its manifest')
    }
    if (process.platform !== 'win32' && fileModeFromStat(found.lstatMode) !== file.mode) {
      throw new SnapshotIntegrityError('snapshot file mode does not match its manifest')
    }
  }
  return manifest
}

export async function verifyManifest(
  directory: string,
  manifest?: SnapshotManifest,
): Promise<SnapshotManifest> {
  const root = resolve(directory)
  const expected =
    manifest === undefined ? (await readStoredManifest(root)).manifest : validateManifest(manifest)
  return verifySnapshotTree(root, expected, new Set())
}

function verifyStagedManifest(
  directory: string,
  manifest: SnapshotManifest,
  baseRootDirectory: string,
): Promise<SnapshotManifest> {
  return verifySnapshotTree(
    resolve(directory),
    validateManifest(manifest),
    new Set(),
    baseRootDirectory,
  )
}

async function snapshotFileDirectories(
  directory: string,
  manifest: SnapshotManifest,
  visited: Set<string>,
): Promise<Map<string, string>> {
  if (visited.has(directory)) {
    throw new SnapshotIntegrityError('snapshot base chain contains a cycle')
  }
  visited.add(directory)
  const local = manifest.stored === undefined ? undefined : new Set(manifest.stored)
  const locations = new Map<string, string>()
  if (manifest.base !== undefined) {
    const baseDir = join(dirname(directory), manifest.base.key)
    const baseStored = await readStoredSnapshot(baseDir, manifest.base.key)
    if (snapshotManifestSha256(baseStored.manifest) !== manifest.base.manifestSha256) {
      throw new SnapshotIntegrityError('snapshot base manifest does not match its reference')
    }
    const inherited = await snapshotFileDirectories(baseDir, baseStored.manifest, visited)
    for (const [path, sourceDirectory] of inherited) locations.set(path, sourceDirectory)
  }
  for (const file of manifest.files) {
    if (local === undefined || local.has(file.path)) {
      locations.set(file.path, directory)
    } else if (!locations.has(file.path)) {
      throw new SnapshotIntegrityError('snapshot inherited file has no base source')
    }
  }
  return locations
}

async function ensureDestinationDirectory(
  root: string,
  segments: readonly string[],
): Promise<void> {
  let current = root
  for (const segment of segments) {
    if (segment === '') continue
    current = join(current, segment)
    try {
      const info = await lstat(current)
      if (!info.isDirectory() || info.isSymbolicLink()) {
        throw new SnapshotPathError('snapshot destination contains a non-directory or symlink')
      }
    } catch (error) {
      if (!isMissingPathError(error)) throw error
      await mkdir(current)
    }
  }
}

export async function materializeWritable(
  snapshot: ImmutableSnapshot,
  destination: string,
): Promise<void> {
  const snapshotDir = resolve(snapshot.directory)
  const dest = resolve(destination)
  const insideDirectory = (directory: string): boolean => {
    const rel = relative(resolve(directory), dest)
    return rel === '' || (!rel.startsWith(`..${sep}`) && rel !== '..' && !isAbsolute(rel))
  }
  if (insideDirectory(snapshotDir)) {
    throw new SnapshotPathError('snapshot destination must not be inside the immutable cache')
  }
  const validated = await verifyManifest(snapshotDir, snapshot.manifest)
  const fileDirectories = await snapshotFileDirectories(snapshotDir, validated, new Set())
  for (const directory of new Set(fileDirectories.values())) {
    if (insideDirectory(directory)) {
      throw new SnapshotPathError('snapshot destination must not be inside the immutable cache')
    }
  }
  let destinationInfo: Stats | undefined
  try {
    destinationInfo = await lstat(dest)
  } catch (error) {
    if (!isMissingPathError(error)) throw error
    destinationInfo = undefined
  }
  if (destinationInfo === undefined) {
    await mkdir(dest, { recursive: true })
  } else if (!destinationInfo.isDirectory() || destinationInfo.isSymbolicLink()) {
    throw new SnapshotPathError('snapshot destination must be a real directory')
  }
  for (const file of validated.files) {
    const relativePath = normalizeManifestPath(file.path)
    const target = containedPath(dest, relativePath)
    const parentSegments = relativePath.split('/').slice(0, -1)
    await ensureDestinationDirectory(dest, parentSegments)
    const sourceDirectory = fileDirectories.get(file.path)
    if (sourceDirectory === undefined) {
      throw new SnapshotIntegrityError('snapshot file has no stored source')
    }
    const source = containedPath(sourceDirectory, relativePath)
    if (file.type === 'symlink') {
      let linkTarget: string
      try {
        linkTarget = await readlink(source)
      } catch {
        throw new SnapshotIntegrityError('snapshot symlink cannot be read')
      }
      if (!isSafeSymlinkTarget(relativePath, linkTarget)) {
        throw new SnapshotPathError('snapshot symlink target escapes the destination root')
      }
      try {
        await unlink(target)
      } catch (error) {
        if (!isMissingPathError(error)) throw error
      }
      await symlink(linkTarget, target, process.platform === 'win32' ? 'file' : undefined)
      continue
    }
    try {
      const existing = await lstat(target)
      if (existing.isDirectory()) {
        throw new SnapshotPathError('snapshot destination file collides with a directory')
      }
      await unlink(target)
    } catch (error) {
      if (!isMissingPathError(error)) throw error
    }
    // Copy bytes into an independent inode (COW/reflink-safe on filesystems
    // that support it); never share a writable hardlink with the cache.
    await cp(source, target, { force: true })
    await chmod(target, gitModeToFsMode(file.mode))
  }
}

async function assertParentContained(rootReal: string, absolute: string): Promise<void> {
  let parent: string
  try {
    parent = await realpath(dirname(absolute))
  } catch {
    throw new SnapshotPathError('snapshot source path cannot be resolved')
  }
  if (parent !== rootReal && !parent.startsWith(`${rootReal}${sep}`)) {
    throw new SnapshotPathError('snapshot source path escapes its source directory')
  }
}

interface CollectedSource {
  readonly destination: string
  readonly source: string
  readonly mode?: SnapshotFileMode
}

async function walkSourceDirectory(
  directory: string,
  prefix: string,
  out: CollectedSource[],
  signal: AbortSignal,
): Promise<void> {
  throwIfAborted(signal)
  let entries: Dirent<string>[]
  try {
    entries = await readdir(directory, { withFileTypes: true })
  } catch {
    throw new SnapshotPathError('snapshot source directory cannot be read')
  }
  entries.sort((left, right) => compareText(left.name, right.name))
  for (const entry of entries) {
    throwIfAborted(signal)
    if (prefix === '' && entry.name.toLowerCase() === '.git') continue
    const relativePath = prefix === '' ? entry.name : `${prefix}/${entry.name}`
    const absolute = join(directory, entry.name)
    let info: Stats
    try {
      info = await lstat(absolute)
    } catch {
      throw new SnapshotPathError('snapshot source entry cannot be read')
    }
    if (info.isDirectory()) {
      await walkSourceDirectory(absolute, relativePath, out, signal)
      continue
    }
    if (!info.isFile() && !info.isSymbolicLink()) {
      throw new SnapshotPathError('snapshot source contains an unsupported entry type')
    }
    normalizeManifestPath(relativePath)
    out.push({ destination: relativePath, source: absolute })
  }
}

async function collectDirectorySource(
  source: SnapshotDirectorySource,
  out: CollectedSource[],
  signal: AbortSignal,
): Promise<void> {
  const root = resolve(requireText(source.directory, 'snapshot source directory'))
  const rootReal = await realpath(root).catch(() => {
    throw new SnapshotPathError('snapshot source directory does not exist')
  })
  if (source.paths === undefined) {
    await walkSourceDirectory(root, '', out, signal)
    return
  }
  for (const raw of source.paths) {
    const relativePath = normalizeSourceRelativePath(raw)
    const absolute = relativePath === '' ? root : containedPath(rootReal, relativePath)
    let info: Stats
    try {
      info = await lstat(absolute)
    } catch {
      throw new SnapshotPathError('snapshot source path is missing')
    }
    if (!info.isSymbolicLink()) await assertParentContained(rootReal, absolute)
    if (info.isDirectory()) {
      await walkSourceDirectory(absolute, relativePath, out, signal)
      continue
    }
    if (!info.isFile() && !info.isSymbolicLink()) {
      throw new SnapshotPathError('snapshot source contains an unsupported entry type')
    }
    if (relativePath === '') {
      throw new SnapshotPathError('snapshot source file path is empty')
    }
    normalizeManifestPath(relativePath)
    out.push({ destination: relativePath, source: absolute })
  }
}

function collectFilesSource(source: SnapshotFilesSource, out: CollectedSource[]): void {
  for (const file of source.files) {
    const absolute = resolve(requireText(file.source, 'snapshot source file'))
    const destination =
      file.path === undefined
        ? normalizeManifestPath(basename(absolute))
        : normalizeManifestPath(file.path)
    if (file.mode !== undefined && !FILE_MODE_RE.test(file.mode)) {
      throw new SnapshotPathError('snapshot file source mode must be a regular file mode')
    }
    out.push({
      destination,
      source: absolute,
      ...(file.mode === undefined ? {} : { mode: file.mode }),
    })
  }
}

interface SnapshotBase {
  readonly key: string
  readonly manifest: SnapshotManifest
  readonly manifestSha256: string
  readonly depth: number
}

function withBaseLayout(
  files: readonly SnapshotManifestFile[],
  stored: readonly string[],
  base: SnapshotBase | undefined,
): SnapshotManifest {
  if (base === undefined) {
    return Object.freeze({ version: 1 as const, files: Object.freeze([...files]) })
  }
  return Object.freeze({
    version: 1 as const,
    files: Object.freeze([...files]),
    base: Object.freeze({ key: base.key, manifestSha256: base.manifestSha256 }),
    stored: Object.freeze([...stored].sort(compareText)),
  })
}

async function buildManifestFromSources(
  sources: readonly SnapshotSource[],
  stagingDir: string,
  signal: AbortSignal,
  base?: SnapshotBase,
): Promise<SnapshotManifest> {
  const collected: CollectedSource[] = []
  for (const source of sources) {
    throwIfAborted(signal)
    if (typeof source === 'string') {
      await collectDirectorySource({ directory: source }, collected, signal)
    } else if ('files' in source) {
      collectFilesSource(source, collected)
    } else {
      await collectDirectorySource(source, collected, signal)
    }
  }
  const byPath = new Map<string, CollectedSource>()
  for (const item of collected) {
    const destination = normalizeManifestPath(item.destination)
    if (byPath.has(destination)) {
      throw new SnapshotPathError('snapshot sources contain duplicate destination paths')
    }
    byPath.set(destination, { ...item, destination })
  }
  const files: SnapshotManifestFile[] = []
  const stored: string[] = []
  const baseByPath =
    base === undefined ? undefined : new Map(base.manifest.files.map((file) => [file.path, file]))
  for (const item of [...byPath.values()].sort((left, right) =>
    compareText(left.destination, right.destination),
  )) {
    throwIfAborted(signal)
    let info: Stats
    try {
      info = await lstat(item.source)
    } catch {
      throw new SnapshotPathError('snapshot source file cannot be read')
    }
    const destination = containedPath(stagingDir, item.destination)
    if (info.isSymbolicLink()) {
      if (item.mode !== undefined) {
        throw new SnapshotPathError('snapshot symlink source cannot carry a file mode override')
      }
      let target: string
      try {
        target = await readlink(item.source)
      } catch {
        throw new SnapshotPathError('snapshot symlink source cannot be read')
      }
      if (!isSafeSymlinkTarget(item.destination, target)) {
        throw new SnapshotPathError('snapshot symlink target escapes the snapshot root')
      }
      const bytes = Buffer.from(target, 'utf8')
      const entry = Object.freeze({
        path: item.destination,
        size: bytes.length,
        sha256: sha256Hex(bytes),
        mode: '120000' as const,
        type: 'symlink' as const,
      })
      files.push(entry)
      const inherited = baseByPath?.get(item.destination)
      if (
        baseByPath !== undefined &&
        inherited !== undefined &&
        manifestFilesEqual(inherited, entry)
      ) {
        continue
      }
      await mkdir(dirname(destination), { recursive: true })
      await symlink(target, destination, process.platform === 'win32' ? 'file' : undefined)
      stored.push(item.destination)
      continue
    }
    if (!info.isFile()) {
      throw new SnapshotPathError('snapshot source contains an unsupported entry type')
    }
    const mode = item.mode ?? fileModeFromStat(info.mode)
    if (baseByPath !== undefined) {
      // Hash first so unchanged files are inherited without being written into
      // this snapshot directory; only changed/new additions are copied.
      const hashed = await hashFileStream(item.source, signal)
      let entry: SnapshotManifestFile = Object.freeze({
        path: item.destination,
        size: hashed.size,
        sha256: hashed.sha256,
        mode,
        type: 'file' as const,
      })
      files.push(entry)
      const inherited = baseByPath.get(item.destination)
      if (inherited !== undefined && manifestFilesEqual(inherited, entry)) continue
      await mkdir(dirname(destination), { recursive: true })
      const copied = await copyFileStreaming(item.source, destination, signal)
      if (copied.size !== entry.size || copied.sha256 !== entry.sha256) {
        entry = Object.freeze({ ...entry, size: copied.size, sha256: copied.sha256 })
        files[files.length - 1] = entry
      }
      await chmod(destination, gitModeToFsMode(mode))
      stored.push(item.destination)
      continue
    }
    await mkdir(dirname(destination), { recursive: true })
    const copied = await copyFileStreaming(item.source, destination, signal)
    await chmod(destination, gitModeToFsMode(mode))
    files.push(
      Object.freeze({
        path: item.destination,
        size: copied.size,
        sha256: copied.sha256,
        mode,
        type: 'file' as const,
      }),
    )
  }
  return withBaseLayout(files, stored, base)
}

async function buildManifestFromPublish(
  inputManifest: SnapshotManifest,
  sourceDirectory: string,
  stagingDir: string,
  signal: AbortSignal,
  base?: SnapshotBase,
): Promise<SnapshotManifest> {
  const manifest = validateManifest(inputManifest)
  const sourceRoot = resolve(requireText(sourceDirectory, 'snapshot sourceDirectory'))
  const sourceReal = await realpath(sourceRoot).catch(() => {
    throw new SnapshotPathError('snapshot sourceDirectory does not exist')
  })
  const files: SnapshotManifestFile[] = []
  const stored: string[] = []
  const baseByPath =
    base === undefined ? undefined : new Map(base.manifest.files.map((file) => [file.path, file]))
  for (const file of [...manifest.files].sort((left, right) =>
    compareText(left.path, right.path),
  )) {
    throwIfAborted(signal)
    const entry = Object.freeze({ ...file })
    files.push(entry)
    const inherited = baseByPath?.get(file.path)
    if (
      baseByPath !== undefined &&
      inherited !== undefined &&
      manifestFilesEqual(inherited, entry)
    ) {
      continue
    }
    const source = containedPath(sourceRoot, file.path)
    let info: Stats
    try {
      info = await lstat(source)
    } catch {
      throw new SnapshotIntegrityError('snapshot publish source file is missing')
    }
    if (!info.isSymbolicLink()) await assertParentContained(sourceReal, source)
    const destination = containedPath(stagingDir, file.path)
    if (file.type === 'symlink') {
      if (!info.isSymbolicLink()) {
        throw new SnapshotIntegrityError('snapshot publish source type does not match its manifest')
      }
      let target: string
      try {
        target = await readlink(source)
      } catch {
        throw new SnapshotIntegrityError('snapshot publish symlink cannot be read')
      }
      if (!isSafeSymlinkTarget(file.path, target)) {
        throw new SnapshotPathError('snapshot symlink target escapes the snapshot root')
      }
      const bytes = Buffer.from(target, 'utf8')
      if (bytes.length !== file.size || sha256Hex(bytes) !== file.sha256) {
        throw new SnapshotIntegrityError('snapshot publish symlink does not match its manifest')
      }
      await mkdir(dirname(destination), { recursive: true })
      await symlink(target, destination, process.platform === 'win32' ? 'file' : undefined)
    } else {
      if (!info.isFile()) {
        throw new SnapshotIntegrityError('snapshot publish source type does not match its manifest')
      }
      await mkdir(dirname(destination), { recursive: true })
      const copied = await copyFileStreaming(source, destination, signal)
      if (copied.size !== file.size || copied.sha256 !== file.sha256) {
        throw new SnapshotIntegrityError(
          'snapshot publish source content does not match its manifest',
        )
      }
      await chmod(destination, gitModeToFsMode(file.mode))
    }
    stored.push(file.path)
  }
  return withBaseLayout(files, stored, base)
}

interface Consumer {
  readonly id: string
  readonly promise: Promise<ImmutableSnapshot>
  readonly resolve: (snapshot: ImmutableSnapshot) => void
  readonly reject: (error: Error) => void
  settled: boolean
  detachSignal?: () => void
  releasePromise?: Promise<void>
}

function createConsumer(id: string): Consumer {
  let resolveFn!: (snapshot: ImmutableSnapshot) => void
  let rejectFn!: (error: Error) => void
  const promise = new Promise<ImmutableSnapshot>((resolvePromise, rejectPromise) => {
    resolveFn = resolvePromise
    rejectFn = rejectPromise
  })
  // A cancelled consumer may never be awaited; keep the rejection observable
  // to callers without turning it into a process-level unhandled rejection.
  void promise.catch(() => undefined)
  const consumer: Consumer = {
    id,
    promise,
    settled: false,
    resolve(snapshot) {
      if (consumer.settled) return
      consumer.settled = true
      resolveFn(snapshot)
    },
    reject(error) {
      if (consumer.settled) return
      consumer.settled = true
      rejectFn(error)
    },
  }
  return consumer
}

interface CacheEntry {
  readonly key: string
  readonly scopeIdentity: string
  kind: 'building' | 'ready'
  refCount: number
  readonly controller?: AbortController
  readonly waiters: Set<Consumer>
  build?: Promise<ImmutableSnapshot>
  initialized: boolean
  initialization: Promise<void>
  settled: Promise<void>
  snapshot?: ImmutableSnapshot
}

interface SnapshotCounters {
  builds: number
  hits: number
  joins: number
  cancels: number
  stale: number
  evictions: number
  sharedBases: number
  filesCopied: number
  filesInherited: number
}

export class SnapshotCache {
  readonly cacheDir: string
  readonly snapshotsDir: string
  readonly stagingDir: string
  readonly leasesDir: string
  private readonly entries = new Map<string, CacheEntry>()
  private readonly pendingCleanup = new Map<string, Promise<void>>()
  private readonly latestByScope = new Map<string, { key: string; createdAt: number }>()
  private latestScanned = false
  private readonly counters: SnapshotCounters = {
    builds: 0,
    hits: 0,
    joins: 0,
    cancels: 0,
    stale: 0,
    evictions: 0,
    sharedBases: 0,
    filesCopied: 0,
    filesInherited: 0,
  }

  constructor(options: string | SnapshotCacheOptions) {
    const cacheDir = typeof options === 'string' ? options : options.cacheDir
    this.cacheDir = resolve(requireText(cacheDir, 'cacheDir'))
    this.snapshotsDir = join(this.cacheDir, 'snapshots')
    this.stagingDir = join(this.cacheDir, 'staging')
    this.leasesDir = join(this.cacheDir, 'leases')
  }

  get stats(): SnapshotCacheStats {
    return Object.freeze({ ...this.counters })
  }

  async verifyManifest(directory: string, manifest?: SnapshotManifest): Promise<SnapshotManifest> {
    return verifyManifest(directory, manifest)
  }

  async materializeWritable(snapshot: ImmutableSnapshot, destination: string): Promise<void> {
    return materializeWritable(snapshot, destination)
  }

  async acquire(scopeIdentity: string, input: SnapshotOpenInput): Promise<SnapshotLease> {
    return this.open(scopeIdentity, input)
  }

  async create(input: SnapshotCreateInput): Promise<ImmutableSnapshot> {
    if (!Array.isArray(input.sources)) {
      throw new SnapshotPathError('snapshot create requires a sources list')
    }
    return this.oneShot(input.reviewScope, input)
  }

  async publish(input: SnapshotPublishInput): Promise<ImmutableSnapshot> {
    validateManifest(input.manifest)
    requireText(input.sourceDirectory, 'sourceDirectory')
    return this.oneShot(input.reviewScope, input)
  }

  async open(scopeIdentity: string, input: SnapshotOpenInput): Promise<SnapshotLease> {
    const fallbackScope = requireText(scopeIdentity, 'scopeIdentity')
    const resolvedScope =
      input.reviewScope === undefined
        ? fallbackScope
        : requireText(input.reviewScope, 'reviewScope')
    const keyInput: SnapshotKeyInput = {
      repositoryIdentity: input.repositoryIdentity,
      worktreeIdentity: input.worktreeIdentity,
      reviewScope: resolvedScope,
      headOid: input.headOid,
      verifiedInputsDigest: input.verifiedInputsDigest,
      changeDigest: input.changeDigest,
      snapshotFormatVersion: input.snapshotFormatVersion,
    }
    const key = snapshotKey(keyInput)
    let entry = this.entries.get(key)
    if (entry === undefined) {
      entry = {
        key,
        scopeIdentity: resolvedScope,
        kind: 'building',
        refCount: 0,
        controller: new AbortController(),
        waiters: new Set(),
        initialized: false,
        initialization: Promise.resolve(),
        settled: Promise.resolve(),
      }
      this.entries.set(key, entry)
      entry.initialization = this.initializeEntry(entry, key, resolvedScope)
    } else if (entry.kind === 'ready') {
      this.counters.hits += 1
    } else {
      this.counters.joins += 1
    }

    if (!entry.initialized) {
      await entry.initialization
      if (this.entries.get(key) !== entry) return this.open(scopeIdentity, input)
    }

    const consumer = createConsumer(randomUUID())
    entry.refCount += 1
    if (entry.kind === 'ready' && entry.snapshot !== undefined) {
      consumer.resolve(entry.snapshot)
    } else {
      entry.waiters.add(consumer)
    }

    const leaseFile = this.leaseFilePath(key, consumer.id)
    try {
      await mkdir(dirname(leaseFile), { recursive: true })
      await writeFile(
        leaseFile,
        `${JSON.stringify({
          key,
          scopeIdentity: resolvedScope,
          leaseId: consumer.id,
          pid: process.pid,
        })}\n`,
        'utf8',
      )
    } catch (error) {
      if (entry.refCount > 0) entry.refCount -= 1
      entry.waiters.delete(consumer)
      consumer.reject(error instanceof Error ? error : new Error(String(error)))
      if (this.entries.get(key) === entry && entry.kind === 'building' && entry.refCount === 0) {
        this.entries.delete(key)
        entry.controller?.abort(new SnapshotCancelledError())
        if (entry.build !== undefined) {
          this.counters.cancels += 1
          const cleanup = (async () => {
            await entry.settled.catch(() => undefined)
            await rm(join(this.snapshotsDir, key), {
              recursive: true,
              force: true,
            }).catch(() => undefined)
            await rm(join(this.leasesDir, key), {
              recursive: true,
              force: true,
            }).catch(() => undefined)
          })()
          await this.trackCleanup(key, cleanup)
        }
      }
      await unlink(leaseFile).catch(() => undefined)
      throw error
    }

    if (
      entry.kind === 'building' &&
      entry.controller !== undefined &&
      entry.build === undefined &&
      this.entries.get(key) === entry
    ) {
      this.startBuild(entry, key, resolvedScope, input, entry.controller)
    }

    const ready = consumer.promise
    const lease: SnapshotLease = {
      key,
      scopeIdentity: resolvedScope,
      ready,
      snapshot: ready,
      release: () => this.releaseConsumer(entry, consumer, false),
      cancel: () => this.releaseConsumer(entry, consumer, true),
    }
    const signal = input.signal
    if (signal !== undefined) {
      const onAbort = (): void => {
        void lease.cancel().catch(() => undefined)
      }
      if (signal.aborted) queueMicrotask(onAbort)
      else {
        signal.addEventListener('abort', onAbort, { once: true })
        consumer.detachSignal = () => signal.removeEventListener('abort', onAbort)
      }
    }
    return lease
  }

  async evict(target: string | ImmutableSnapshot): Promise<void> {
    const key = typeof target === 'string' ? target : target.key
    if (!SHA256_RE.test(key)) throw new SnapshotPathError('snapshot key is not a valid hash')
    const keys = await this.evictKeysOf(key)
    for (const candidate of keys) {
      const entry = this.entries.get(candidate)
      if (entry?.kind === 'building') {
        throw new SnapshotBusyError('cannot evict a snapshot while it is being prepared')
      }
      if (entry !== undefined && entry.refCount > 0) {
        throw new SnapshotBusyError('cannot evict a snapshot with active consumers')
      }
    }
    const removed = new Set(keys)
    for (const candidate of keys) {
      await this.waitForCleanup(candidate)
      await rm(join(this.snapshotsDir, candidate), { recursive: true, force: true })
      await rm(join(this.leasesDir, candidate), { recursive: true, force: true })
      const entry = this.entries.get(candidate)
      if (entry !== undefined) this.entries.delete(candidate)
      this.counters.evictions += 1
    }
    for (const [scopeKey, latest] of [...this.latestByScope.entries()]) {
      if (removed.has(latest.key)) this.latestByScope.delete(scopeKey)
    }
  }

  /** A target plus every snapshot whose base chain descends from it. */
  private async evictKeysOf(key: string): Promise<string[]> {
    const keys = new Set<string>([key])
    let directories: Dirent<string>[] = []
    try {
      directories = await readdir(this.snapshotsDir, { withFileTypes: true })
    } catch {
      directories = []
    }
    const manifests = new Map<string, SnapshotManifest>()
    for (const entry of directories) {
      if (!entry.isDirectory() || !SHA256_RE.test(entry.name)) continue
      try {
        const stored = await readStoredSnapshot(join(this.snapshotsDir, entry.name), entry.name)
        manifests.set(entry.name, stored.manifest)
      } catch {
        // An unreadable sibling cannot prove a dependency; evict the target only.
      }
    }
    let changed = true
    while (changed) {
      changed = false
      for (const [candidate, manifest] of manifests) {
        if (keys.has(candidate)) continue
        if (manifest.base !== undefined && keys.has(manifest.base.key)) {
          keys.add(candidate)
          changed = true
        }
      }
    }
    return [...keys]
  }

  private async oneShot(
    scopeIdentity: string,
    input: SnapshotOpenInput,
  ): Promise<ImmutableSnapshot> {
    const lease = await this.open(scopeIdentity, input)
    try {
      return await lease.ready
    } finally {
      await lease.release().catch(() => undefined)
    }
  }

  private async initializeEntry(
    entry: CacheEntry,
    key: string,
    scopeIdentity: string,
  ): Promise<void> {
    try {
      await this.waitForCleanup(key)
      await mkdir(this.snapshotsDir, { recursive: true })
      await mkdir(this.stagingDir, { recursive: true })
      await mkdir(this.leasesDir, { recursive: true })
      const finalDir = join(this.snapshotsDir, key)
      let existing: Stats | undefined
      try {
        existing = await lstat(finalDir)
      } catch (error) {
        if (!isMissingPathError(error)) throw error
      }
      if (existing !== undefined) {
        if (!existing.isDirectory()) {
          throw new SnapshotIntegrityError('cached snapshot path is not a directory')
        }
        const stored = await readStoredSnapshot(finalDir, key)
        await verifyManifest(finalDir, stored.manifest)
        if (stored.metadata.identity !== undefined) {
          this.recordLatest(stored.metadata.identity, key, stored.metadata.createdAt ?? 0)
        }
        entry.kind = 'ready'
        entry.snapshot = Object.freeze({
          key,
          scopeIdentity,
          directory: finalDir,
          manifest: stored.manifest,
        })
        this.counters.hits += 1
        return
      }
      this.counters.builds += 1
    } catch (error) {
      if (this.entries.get(key) === entry) this.entries.delete(key)
      throw error
    } finally {
      entry.initialized = true
    }
  }

  private startBuild(
    entry: CacheEntry,
    key: string,
    scopeIdentity: string,
    input: SnapshotOpenInput,
    controller: AbortController,
  ): void {
    const build = this.buildSnapshot(key, scopeIdentity, input, controller.signal)
    entry.build = build
    const handler = build.then(
      (snapshot) => {
        this.finishBuild(entry, snapshot)
      },
      async (error: unknown) => {
        await this.failBuild(entry, error)
      },
    )
    entry.settled = handler.then(
      () => undefined,
      () => undefined,
    )
  }

  private finishBuild(entry: CacheEntry, snapshot: ImmutableSnapshot): void {
    // Waiters belong to the entry, not its map slot, so eviction cannot strand them.
    entry.kind = 'ready'
    entry.snapshot = snapshot
    entry.build = undefined
    const waiters = [...entry.waiters]
    entry.waiters.clear()
    for (const waiter of waiters) waiter.resolve(snapshot)
  }

  private async failBuild(entry: CacheEntry, error: unknown): Promise<void> {
    const failure = error instanceof Error ? error : new Error(String(error))
    if (failure instanceof SnapshotStaleError) this.counters.stale += 1
    const isCurrent = this.entries.get(entry.key) === entry
    if (isCurrent) {
      this.entries.delete(entry.key)
      const cleanup = rm(join(this.leasesDir, entry.key), {
        recursive: true,
        force: true,
      }).catch(() => undefined)
      await this.trackCleanup(entry.key, cleanup)
    }
    const waiters = [...entry.waiters]
    entry.waiters.clear()
    for (const waiter of waiters) waiter.reject(failure)
  }

  private releaseConsumer(entry: CacheEntry, consumer: Consumer, cancel: boolean): Promise<void> {
    if (consumer.releasePromise !== undefined) return consumer.releasePromise
    consumer.detachSignal?.()
    consumer.detachSignal = undefined
    if (cancel) consumer.reject(new SnapshotCancelledError())
    const releasePromise = (async () => {
      if (entry.refCount > 0) entry.refCount -= 1
      if (cancel) entry.waiters.delete(consumer)
      const isCurrent = this.entries.get(entry.key) === entry
      if (entry.kind === 'building' && entry.refCount === 0 && isCurrent) {
        this.entries.delete(entry.key)
        this.counters.cancels += 1
        const cancelled = new SnapshotCancelledError()
        entry.controller?.abort(cancelled)
        for (const waiter of [...entry.waiters]) {
          entry.waiters.delete(waiter)
          waiter.reject(cancelled)
        }
        const cleanup = (async () => {
          await entry.settled.catch(() => undefined)
          await rm(join(this.snapshotsDir, entry.key), {
            recursive: true,
            force: true,
          }).catch(() => undefined)
          await rm(join(this.leasesDir, entry.key), {
            recursive: true,
            force: true,
          }).catch(() => undefined)
        })()
        await this.trackCleanup(entry.key, cleanup)
        return
      }
      await this.removeLeaseFile(entry.key, consumer.id)
    })()
    consumer.releasePromise = releasePromise
    return releasePromise
  }

  private async removeLeaseFile(key: string, leaseId: string): Promise<void> {
    const file = this.leaseFilePath(key, leaseId)
    await unlink(file).catch((error: unknown) => {
      if (!isMissingPathError(error)) return
    })
    await rmdir(dirname(file)).catch(() => undefined)
  }

  private leaseFilePath(key: string, leaseId: string): string {
    return join(this.leasesDir, key, `${leaseId}.lease`)
  }

  private trackCleanup(key: string, cleanup: Promise<void>): Promise<void> {
    const prior = this.pendingCleanup.get(key)
    const chained =
      prior === undefined
        ? cleanup
        : prior.then(
            () => cleanup,
            () => cleanup,
          )
    let tracked!: Promise<void>
    tracked = chained
      .catch(() => undefined)
      .finally(() => {
        if (this.pendingCleanup.get(key) === tracked) this.pendingCleanup.delete(key)
      })
    this.pendingCleanup.set(key, tracked)
    return tracked
  }

  private async waitForCleanup(key: string): Promise<void> {
    for (;;) {
      const pending = this.pendingCleanup.get(key)
      if (pending === undefined) return
      await pending.catch(() => undefined)
    }
  }

  private scopeKeyOf(identity: SnapshotIdentityMetadata): string {
    return JSON.stringify([
      identity.repositoryIdentity,
      identity.worktreeIdentity,
      identity.reviewScope,
      identity.snapshotFormatVersion,
    ])
  }

  private recordLatest(identity: SnapshotIdentityMetadata, key: string, createdAt: number): void {
    const scopeKey = this.scopeKeyOf(identity)
    const existing = this.latestByScope.get(scopeKey)
    if (existing === undefined || createdAt >= existing.createdAt) {
      this.latestByScope.set(scopeKey, { key, createdAt })
    }
  }

  private forgetLatest(scopeKey: string, key: string): void {
    const latest = this.latestByScope.get(scopeKey)
    if (latest?.key === key) this.latestByScope.delete(scopeKey)
  }

  private async ensureLatestScanned(): Promise<void> {
    if (this.latestScanned) return
    this.latestScanned = true
    let directories: Dirent<string>[] = []
    try {
      directories = await readdir(this.snapshotsDir, { withFileTypes: true })
    } catch {
      return
    }
    for (const entry of directories) {
      if (!entry.isDirectory() || !SHA256_RE.test(entry.name)) continue
      try {
        const stored = await readStoredSnapshot(join(this.snapshotsDir, entry.name), entry.name)
        if (stored.metadata.identity === undefined) continue
        this.recordLatest(stored.metadata.identity, entry.name, stored.metadata.createdAt ?? 0)
      } catch {
        // A damaged legacy entry is skipped; the next build stays self-contained.
      }
    }
  }

  /** Reuse the latest verified same-scope snapshot as an immutable base. */
  private async findBase(
    identity: SnapshotIdentityMetadata,
    key: string,
    signal: AbortSignal,
  ): Promise<SnapshotBase | undefined> {
    await this.ensureLatestScanned()
    throwIfAborted(signal)
    const scopeKey = this.scopeKeyOf(identity)
    const candidate = this.latestByScope.get(scopeKey)
    if (candidate === undefined || candidate.key === key) return undefined
    const baseDir = join(this.snapshotsDir, candidate.key)
    try {
      const stored = await readStoredSnapshot(baseDir, candidate.key)
      if (
        stored.metadata.identity === undefined ||
        this.scopeKeyOf(stored.metadata.identity) !== scopeKey
      ) {
        this.forgetLatest(scopeKey, candidate.key)
        return undefined
      }
      const depth = stored.metadata.depth ?? 1
      if (depth >= MAX_SNAPSHOT_CHAIN_DEPTH) return undefined
      await verifyManifest(baseDir, stored.manifest)
      throwIfAborted(signal)
      return {
        key: candidate.key,
        manifest: stored.manifest,
        manifestSha256: snapshotManifestSha256(stored.manifest),
        depth,
      }
    } catch {
      if (signal.aborted) throw abortReason(signal)
      this.forgetLatest(scopeKey, candidate.key)
      return undefined
    }
  }

  private async buildSnapshot(
    key: string,
    scopeIdentity: string,
    input: SnapshotOpenInput,
    signal: AbortSignal,
  ): Promise<ImmutableSnapshot> {
    const captured: SnapshotVerification = {
      generation: input.generation ?? 0,
      headOid: input.headOid,
      verifiedInputsDigest: input.verifiedInputsDigest,
    }
    await mkdir(this.stagingDir, { recursive: true })
    const staging = await mkdtemp(join(this.stagingDir, `${key.slice(0, 12)}-`))
    const finalDir = join(this.snapshotsDir, key)
    const identity: SnapshotIdentityMetadata = {
      repositoryIdentity: input.repositoryIdentity,
      worktreeIdentity: input.worktreeIdentity,
      reviewScope: scopeIdentity,
      snapshotFormatVersion: input.snapshotFormatVersion,
    }
    const createdAt = Date.now()
    let publishedHere = false
    try {
      throwIfAborted(signal)
      const base = await this.findBase(identity, key, signal)
      let manifest: SnapshotManifest
      if (input.sources !== undefined) {
        manifest = await buildManifestFromSources(input.sources, staging, signal, base)
      } else if (input.manifest !== undefined && input.sourceDirectory !== undefined) {
        manifest = await buildManifestFromPublish(
          input.manifest,
          input.sourceDirectory,
          staging,
          signal,
          base,
        )
      } else {
        throw new SnapshotPathError(
          'snapshot input requires sources or manifest and sourceDirectory',
        )
      }
      const copied = manifest.stored?.length ?? manifest.files.length
      if (manifest.base !== undefined) this.counters.sharedBases += 1
      this.counters.filesCopied += copied
      this.counters.filesInherited += manifest.files.length - copied
      throwIfAborted(signal)
      const depth = base === undefined ? 1 : base.depth + 1
      await writeStoredManifest(staging, key, manifest, { identity, createdAt, depth })
      await verifyStagedManifest(staging, manifest, this.snapshotsDir)
      await verifyGeneration(input, key, captured, signal)
      throwIfAborted(signal)
      let existing: Stats | undefined
      try {
        existing = await lstat(finalDir)
      } catch (error) {
        if (!isMissingPathError(error)) throw error
      }
      if (existing !== undefined) {
        if (!existing.isDirectory()) {
          throw new SnapshotIntegrityError('cached snapshot path is not a directory')
        }
        const stored = await readStoredSnapshot(finalDir, key)
        await verifyManifest(finalDir, stored.manifest)
        if (stored.metadata.identity !== undefined) {
          this.recordLatest(stored.metadata.identity, key, stored.metadata.createdAt ?? 0)
        }
        return Object.freeze({
          key,
          scopeIdentity,
          directory: finalDir,
          manifest: stored.manifest,
        })
      }
      await mkdir(this.snapshotsDir, { recursive: true })
      throwIfAborted(signal)
      await rename(staging, finalDir)
      publishedHere = true
      this.recordLatest(identity, key, createdAt)
      throwIfAborted(signal)
      return Object.freeze({
        key,
        scopeIdentity,
        directory: finalDir,
        manifest,
      })
    } catch (error) {
      if (publishedHere) {
        await rm(finalDir, { recursive: true, force: true }).catch(() => undefined)
      }
      if (signal.aborted) throw abortReason(signal)
      throw error
    } finally {
      await rm(staging, { recursive: true, force: true }).catch(() => undefined)
    }
  }
}
