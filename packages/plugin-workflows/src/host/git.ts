import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import type { BigIntStats } from 'node:fs'
import { lstat, readdir, readFile, readlink } from 'node:fs/promises'
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path'

/**
 * The bounded git seam shared by the trigger condition's worktree digest and
 * the review snapshot. The shell is never used: arguments are fixed and no
 * user text is interpolated.
 */

/** One fixed-argument git invocation; output is raw bytes so diffs stay lossless. */
export type GitRunner = (
  args: readonly string[],
  cwd: string,
  signal?: AbortSignal,
  /** Extra environment, merged over `process.env`; used for `GIT_INDEX_FILE`. */
  env?: Record<string, string>,
  /** Bytes written to the child's stdin and closed; used for `--stdin` path lists. */
  stdin?: string | Buffer,
) => Promise<Buffer>

export class GitError extends Error {
  constructor(
    message: string,
    readonly exitCode?: number | null,
  ) {
    super(message)
    this.name = 'GitError'
  }
}

/** A cancelled signal must reject, never read as an unreadable/absent git result. */
function rethrowIfAborted(error: unknown, signal?: AbortSignal): void {
  const code = (error as { code?: unknown } | undefined)?.code
  if (
    signal?.aborted === true ||
    (error instanceof Error && error.name === 'AbortError') ||
    code === 'ABORT_ERR'
  ) {
    throw error
  }
}

/** The production runner: spawn git with the fixed argument list. */
export function defaultGit(
  args: readonly string[],
  cwd: string,
  signal?: AbortSignal,
  env?: Record<string, string>,
  stdin?: string | Buffer,
): Promise<Buffer> {
  return new Promise<Buffer>((done, failed) => {
    const child = spawn('git', [...args], {
      cwd,
      signal,
      windowsHide: true,
      ...(env === undefined ? {} : { env: { ...process.env, ...env } }),
    })
    const chunks: Buffer[] = []
    let stderr = ''
    let stdinFailure: Error | undefined
    child.stdout.on('data', (chunk: Buffer) => chunks.push(chunk))
    child.stderr.on('data', (chunk: Buffer) => {
      if (stderr.length < 2_000) stderr += chunk.toString('utf8')
    })
    let abortError: unknown
    child.on('error', (error) => {
      const name = (error as { readonly name?: unknown }).name
      const code = (error as { readonly code?: unknown }).code
      if (name === 'AbortError' || code === 'ABORT_ERR') {
        // The child may still finish a commit after the signal: wait for close
        // so the actual HEAD/ref outcome can be inspected instead of guessing.
        abortError = error
        return
      }
      failed(new GitError(`git ${args[0] ?? 'command'} failed: ${error.message}`))
    })
    child.on('close', (code) => {
      if (code === 0) {
        if (stdinFailure === undefined) {
          done(Buffer.concat(chunks))
          return
        }
        failed(
          new GitError(
            `git ${args[0] ?? 'command'} could not receive stdin: ${stdinFailure.message}`,
          ),
        )
        return
      }
      if (abortError !== undefined) {
        failed(abortError)
        return
      }
      const detail = stderr.trim().replace(/\s+/g, ' ').slice(0, 300)
      failed(
        new GitError(
          `git ${args[0] ?? 'command'} failed (exit ${code ?? 'unknown'})${detail ? `: ${detail}` : ''}`,
          code,
        ),
      )
    })
    child.stdin.on('error', (error: Error) => {
      stdinFailure = error
    })
    child.stdin.end(stdin)
  })
}

/** Path entries and diff bytes, ignoring the engine's own state and scratch. */
export function ignoredForDigest(path: string): boolean {
  // Git reports forward-slash paths; the comparison is case-insensitive because
  // Windows treats `.DSH` and `.dsh` as the same directory.
  const first = path.split('/')[0]?.toLowerCase()
  return first === '.dsh' || first === '.tmp' || first === '.tmp-workspace'
}

interface StatusEntry {
  readonly code: string
  readonly path: string
}

function parseStatus(raw: Buffer): StatusEntry[] {
  const entries: StatusEntry[] = []
  const tokens = raw.toString('utf8').split('\0')
  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index] as string
    if (token.length < 4) continue
    const code = token.slice(0, 2)
    const path = token.slice(3)
    entries.push({ code, path })
    if (code.startsWith('R') || code.startsWith('C')) index += 1
  }
  return entries
}

function hashParts(parts: ReadonlyArray<string | Buffer>): string {
  const hash = createHash('sha256')
  for (const part of parts) {
    hash.update(part)
    hash.update('\0')
  }
  return hash.digest('hex')
}

export async function repositoryRoot(
  cwd: string,
  runGit: GitRunner,
  signal?: AbortSignal,
): Promise<string> {
  return (await repositoryRootStrict(cwd, runGit, signal)) ?? cwd
}

/** The repository root, or undefined when Git cannot prove it. */
export async function repositoryRootStrict(
  cwd: string,
  runGit: GitRunner,
  signal?: AbortSignal,
): Promise<string | undefined> {
  try {
    const raw = (await runGit(['rev-parse', '--show-toplevel'], cwd, signal))
      .toString('utf8')
      .trim()
    return raw === '' ? undefined : resolve(raw)
  } catch (error) {
    rethrowIfAborted(error, signal)
    return undefined
  }
}

/** Files that count as implementation work rather than documentation/plan state. */
function isImplementationPath(path: string): boolean {
  if (ignoredForDigest(path)) return false
  if (path === 'docs' || path.startsWith('docs/')) return false
  if (path === 'openspec' || path.startsWith('openspec/')) return false
  if (path === 'market' || path.startsWith('market/')) return false
  return !/\.(?:md|mdx)$/iu.test(path)
}

/**
 * The committed implementation state: every tracked implementation file's tree
 * entry at HEAD. A clean status cannot see an edit that was committed before the
 * close, while a documentation-only commit leaves this identity unchanged.
 * Undefined when HEAD has no tree (unborn) or git cannot read it.
 */
async function committedImplementationState(
  root: string,
  runGit: GitRunner,
  signal?: AbortSignal,
): Promise<string | undefined> {
  let raw: Buffer
  try {
    raw = await runGit(['ls-tree', '-r', '-z', '--full-tree', 'HEAD'], root, signal)
  } catch (error) {
    rethrowIfAborted(error, signal)
    return undefined
  }
  const entries: string[] = []
  for (const record of raw.toString('utf8').split('\0')) {
    const tab = record.indexOf('\t')
    if (tab === -1) continue
    const path = record.slice(tab + 1)
    if (isImplementationPath(path)) entries.push(record)
  }
  entries.sort()
  return hashParts(entries)
}

/**
 * The implementation-state fingerprint: every dirty implementation file's
 * status code and content plus HEAD's committed implementation tree. Unlike a
 * write observation it sees a shell edit, so a turn-start/close comparison
 * cannot miss one, whether the edit is dirty or already committed. Undefined
 * when git cannot read the tree; the caller then falls back to the write
 * observations.
 */
export async function implementationFingerprint(
  cwd: string,
  runGit: GitRunner,
  signal?: AbortSignal,
  notBefore?: number,
): Promise<string | undefined> {
  const root = await repositoryRoot(cwd, runGit, signal)
  let status: Buffer
  try {
    status = await runGit(['status', '--porcelain=v1', '-z', '--untracked-files=all'], cwd, signal)
  } catch (error) {
    rethrowIfAborted(error, signal)
    return undefined
  }
  const entries = parseStatus(status).filter((entry) => isImplementationPath(entry.path))
  if (notBefore !== undefined) {
    for (const entry of entries) {
      signal?.throwIfAborted()
      try {
        const info = await lstat(resolve(root, entry.path))
        if (info.mtimeMs >= notBefore || info.ctimeMs >= notBefore) return undefined
      } catch (error) {
        rethrowIfAborted(error, signal)
      }
    }
  }
  const parts: Array<string | Buffer> = ['implementation-v1']
  for (const entry of entries.sort((left, right) => left.path.localeCompare(right.path))) {
    signal?.throwIfAborted()
    parts.push(`${entry.code} ${entry.path}`)
    try {
      parts.push(
        await readFile(resolve(root, entry.path), signal === undefined ? undefined : { signal }),
      )
    } catch (error) {
      // A user stop rejects the read instead of counting as a deleted file.
      if (signal?.aborted) throw error
      parts.push('[deleted]')
    }
  }
  // The marker keeps an unborn HEAD distinct from a committed history whose
  // implementation identity is only discovered at the close.
  parts.push((await committedImplementationState(root, runGit, signal)) ?? '[no-head]')
  return hashParts(parts)
}

/** Verified content entries a caller already indexed, keyed by repository-relative path. */
export type WorktreeDigestPreloadedValue =
  | string
  | {
      /** SHA-256 hex of the current bytes. */
      readonly sha256?: string
      /** Current bytes, when the caller already holds them. */
      readonly content?: Buffer
    }

export interface WorktreeDigestOptions {
  /** Preloaded `git status --porcelain=v1 -z --untracked-files=all` output. */
  readonly preloadedStatus?: Buffer | string
  /** Verified content entries from an indexed manifest; avoids re-reading those paths. */
  readonly preloadedEntries?: ReadonlyMap<string, WorktreeDigestPreloadedValue>
  /** Bypass a warm cache entry and recompute the canonical digest. */
  readonly refresh?: boolean
}

export interface WorktreeDigestMetrics {
  /** Files read or hashed by a full scan/recompute. */
  readonly filesScanned: number
  /** Bytes passed through SHA-256 for content digests/canonical hashing. */
  readonly bytesHashed: number
  /** Warm cache entries validated and reused. */
  readonly cacheHits: number
  readonly cacheMisses: number
  readonly fullRecomputes: number
  /** Files whose content was re-read to verify a warm cache entry. */
  readonly filesVerified: number
  readonly bytesVerified: number
  readonly statusCalls: number
  readonly singleFlightJoins: number
  readonly cacheEntries: number
  readonly cachedContentBytes: number
}

interface CachedContentState {
  readonly content?: Buffer
  readonly sha256?: string
  readonly size: number
}

type CachedTrackedState =
  | { readonly kind: 'missing' }
  | {
      /** Clean tracked entry: Git's index blob identity plus a stat-change hint. */
      readonly kind: 'git'
      readonly mode: string
      readonly oid: string
      readonly hint: string
    }
  | {
      readonly kind: 'symlink'
      readonly mode: number
      readonly content: Buffer
      readonly size: number
    }
  | {
      readonly kind: 'file'
      readonly mode: number
      readonly content?: Buffer
      readonly sha256?: string
      readonly size: number
    }

interface CachedDigestEntry {
  readonly key: string
  readonly root: string
  readonly cwd: string
  readonly digest: string
  readonly headBytes: Buffer | undefined
  readonly indexPath: string
  readonly indexDigest: string
  readonly excludePath: string
  readonly excludeDigest: string
  readonly tracked: ReadonlyMap<string, CachedTrackedState>
  readonly untracked: ReadonlyMap<string, CachedContentState>
  readonly directories: ReadonlyMap<string, readonly string[]>
  readonly rawBytes: number
}

const DIGEST_CONCURRENCY = 16
const DIGEST_MAX_RAW_FILE_BYTES = 1024 * 1024
const DIGEST_MAX_ENTRY_RAW_BYTES = 64 * 1024 * 1024
const DIGEST_MAX_TOTAL_RAW_BYTES = 96 * 1024 * 1024
const DIGEST_MAX_ENTRIES = 16
const SHA256_HEX = /^[0-9a-f]{64}$/u
const INDEX_OID = /^[0-9a-f]{40,64}$/u
const INDEX_MODES = new Set(['100644', '100755', '120000', '160000'])

function statHint(info: BigIntStats): string {
  // Stat fields are only a change detector: a mismatch forces a Git/content
  // recheck, a match never proves content is unchanged.
  return `${String(info.mode)}:${String(info.size)}:${String(info.mtimeNs)}:${String(info.ctimeNs)}:${String(info.ino)}:${String(info.dev)}`
}

function expectedGitType(info: BigIntStats, mode: string): boolean {
  if (mode === '120000') return info.isSymbolicLink()
  return mode !== '160000' && info.isFile()
}

interface IndexRecord {
  readonly path: string
  readonly mode: string
  readonly oid: string
  readonly stage: string
}

function parseIndexRecords(raw: Buffer): {
  readonly records: ReadonlyMap<string, IndexRecord>
  readonly cacheable: boolean
} {
  const records = new Map<string, IndexRecord>()
  let cacheable = true
  for (const token of raw.toString('utf8').split('\0')) {
    if (token === '') continue
    const tab = token.indexOf('\t')
    if (tab < 0) {
      cacheable = false
      continue
    }
    const meta = token.slice(0, tab).split(' ')
    const [mode, oid, stage] = meta
    const path = token.slice(tab + 1)
    if (
      meta.length !== 3 ||
      mode === undefined ||
      oid === undefined ||
      stage === undefined ||
      !INDEX_MODES.has(mode) ||
      !INDEX_OID.test(oid) ||
      !/^[0-3]$/u.test(stage) ||
      path === ''
    ) {
      cacheable = false
      continue
    }
    if (stage !== '0' || records.has(path)) cacheable = false
    if (!records.has(path)) records.set(path, { path, mode, oid, stage })
  }
  return { records, cacheable }
}

const digestMetrics = {
  filesScanned: 0,
  bytesHashed: 0,
  cacheHits: 0,
  cacheMisses: 0,
  fullRecomputes: 0,
  filesVerified: 0,
  bytesVerified: 0,
  statusCalls: 0,
  singleFlightJoins: 0,
}

const digestCache = new Map<string, CachedDigestEntry>()
let digestRawBytes = 0
const digestGenerations = new Map<string, number>()
let digestGlobalGeneration = 0
const digestRunnerIds = new WeakMap<GitRunner, number>()
let nextDigestRunnerId = 1

function digestRunnerId(runGit: GitRunner): string {
  if (runGit === defaultGit) return 'default'
  let id = digestRunnerIds.get(runGit)
  if (id === undefined) {
    id = nextDigestRunnerId++
    digestRunnerIds.set(runGit, id)
  }
  return `runner-${String(id)}`
}

function bumpDigestGeneration(root: string): void {
  digestGenerations.set(root, (digestGenerations.get(root) ?? 0) + 1)
}

/** Cumulative in-process counters for the incremental worktree digest cache. */
export function worktreeDigestMetrics(): WorktreeDigestMetrics {
  return {
    ...digestMetrics,
    cacheEntries: digestCache.size,
    cachedContentBytes: digestRawBytes,
  }
}

/** Reset cumulative counters without discarding verified entries. */
export function resetWorktreeDigestMetrics(): void {
  for (const key of Object.keys(digestMetrics) as Array<keyof typeof digestMetrics>) {
    digestMetrics[key] = 0
  }
}

function deleteDigestEntry(key: string): void {
  const entry = digestCache.get(key)
  if (entry === undefined) return
  digestRawBytes -= entry.rawBytes
  digestCache.delete(key)
}

/** Drop every verified digest entry, or those under one worktree path. */
export function clearWorktreeDigestCache(worktree?: string): void {
  if (worktree === undefined) {
    digestGlobalGeneration += 1
    for (const key of [...digestCache.keys()]) deleteDigestEntry(key)
    for (const [key, flight] of [...digestFlights.entries()]) {
      digestFlights.delete(key)
      flight.controller.abort(new DOMException('worktree digest invalidated', 'AbortError'))
    }
    return
  }
  const target = resolve(worktree)
  bumpDigestGeneration(target)
  for (const [key, entry] of [...digestCache.entries()]) {
    if (entry.root === target || entry.cwd === target) deleteDigestEntry(key)
  }
  for (const [key, flight] of [...digestFlights.entries()]) {
    if (flight.root !== target && flight.cwd !== target) continue
    digestFlights.delete(key)
    flight.controller.abort(new DOMException('worktree digest invalidated', 'AbortError'))
  }
}

/**
 * Explicit invalidation hook for tool writes/notifications. With paths, only a
 * worktree entry that actually covers one of them is dropped; the next digest
 * still verifies every remaining file and directory on disk.
 */
export function invalidateWorktreeDigest(worktree: string, paths?: readonly string[]): void {
  const target = resolve(worktree)
  bumpDigestGeneration(target)
  for (const [key, flight] of [...digestFlights.entries()]) {
    if (flight.root !== target && flight.cwd !== target) continue
    digestFlights.delete(key)
    flight.controller.abort(new DOMException('worktree digest invalidated', 'AbortError'))
  }
  if (paths === undefined || paths.length === 0) {
    for (const [key, entry] of [...digestCache.entries()]) {
      if (entry.root === target || entry.cwd === target) deleteDigestEntry(key)
    }
    return
  }
  const normalized = paths
    .map((raw) => {
      if (isAbsolute(raw)) {
        return relative(target, resolve(raw)).split(sep).join('/')
      }
      return raw.replaceAll('\\', '/').replace(/^\.\//u, '').replace(/\/+$/u, '')
    })
    .filter((path) => path !== '')
  for (const [key, entry] of [...digestCache.entries()]) {
    if (entry.root !== target && entry.cwd !== target) continue
    const matches = normalized.some((path) => {
      if (path === '.' || path === '*' || path === '..' || path.startsWith('../')) return true
      for (const candidate of entry.tracked.keys()) {
        if (candidate === path || candidate.startsWith(`${path}/`)) return true
      }
      for (const candidate of entry.untracked.keys()) {
        if (candidate === path || candidate.startsWith(`${path}/`)) return true
      }
      for (const directory of entry.directories.keys()) {
        const rel = relative(target, directory).split(sep).join('/')
        if (rel === path || rel.startsWith(`${path}/`)) return true
      }
      return false
    })
    if (matches) deleteDigestEntry(key)
  }
}

function throwIfAbortedSignal(signal?: AbortSignal): void {
  if (signal?.aborted === true) {
    if (signal.reason !== undefined) throw signal.reason
    throw new DOMException('This operation was aborted', 'AbortError')
  }
}

function isMissingPathError(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException | undefined)?.code
  return code === 'ENOENT' || code === 'ENOTDIR'
}

function sha256Hex(data: Buffer | string): string {
  return createHash('sha256').update(data).digest('hex')
}

function cacheKeyOf(root: string, cwd: string, runGit: GitRunner): string {
  const runner = digestRunnerId(runGit)
  return `${root}\u0000${cwd}\u0000${runner}`
}

function flightKeyOf(root: string, cwd: string, runGit: GitRunner): string {
  const generation = digestGenerations.get(root) ?? 0
  return `${cacheKeyOf(root, cwd, runGit)}\u0000${String(digestGlobalGeneration)}\u0000${String(generation)}`
}

function resolveInside(root: string, path: string): string | undefined {
  if (path === '' || path.includes('\0') || isAbsolute(path) || /^[A-Za-z]:/u.test(path)) {
    return undefined
  }
  const absolute = resolve(root, path)
  const rel = relative(root, absolute)
  if (rel === '' || rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)) return undefined
  return absolute
}

function preloadedEntryOf(
  entries: ReadonlyMap<string, WorktreeDigestPreloadedValue> | undefined,
  path: string,
): { content?: Buffer; sha256?: string } | undefined {
  const raw = entries?.get(path)
  if (raw === undefined) return undefined
  if (typeof raw === 'string') return SHA256_HEX.test(raw) ? { sha256: raw } : undefined
  if (Buffer.isBuffer(raw.content)) return { content: raw.content }
  if (typeof raw.sha256 === 'string' && SHA256_HEX.test(raw.sha256)) return { sha256: raw.sha256 }
  return undefined
}

function verifyPreloadedContent(
  preloaded: { content?: Buffer; sha256?: string },
  state: { content?: Buffer; sha256?: string },
): boolean | undefined {
  if (preloaded.sha256 !== undefined) {
    if (state.sha256 !== undefined) return preloaded.sha256 === state.sha256
    if (state.content !== undefined) return sha256Hex(state.content) === preloaded.sha256
  }
  if (preloaded.content !== undefined) {
    if (state.content !== undefined) return preloaded.content.equals(state.content)
    if (state.sha256 !== undefined) return sha256Hex(preloaded.content) === state.sha256
  }
  return undefined
}

async function forEachLimited<T>(
  items: readonly T[],
  limit: number,
  work: (item: T) => Promise<void>,
): Promise<void> {
  let cursor = 0
  let failure: unknown
  const worker = async (): Promise<void> => {
    for (;;) {
      if (failure !== undefined) return
      const index = cursor
      cursor += 1
      if (index >= items.length) return
      try {
        await work(items[index] as T)
      } catch (error) {
        if (failure === undefined) failure = error
        return
      }
    }
  }
  const workers = Array.from({ length: Math.min(limit, Math.max(1, items.length)) }, () => worker())
  await Promise.all(workers)
  if (failure !== undefined) throw failure
}

function makeContentState(
  buffer: Buffer,
  budget: { remaining: number },
  onHashed: (bytes: number) => void,
): CachedContentState {
  if (buffer.length <= DIGEST_MAX_RAW_FILE_BYTES && budget.remaining >= buffer.length) {
    budget.remaining -= buffer.length
    return { content: buffer, size: buffer.length }
  }
  onHashed(buffer.length)
  return { sha256: sha256Hex(buffer), size: buffer.length }
}

function buffersEqual(left: Buffer | undefined, right: Buffer | undefined): boolean {
  if (left === undefined || right === undefined) return left === right
  return left.equals(right)
}

async function fileDigestOf(path: string, signal?: AbortSignal): Promise<string | undefined> {
  try {
    const bytes = await readFile(path, signal === undefined ? undefined : { signal })
    return `sha256:${sha256Hex(bytes)}`
  } catch (error) {
    if (signal?.aborted === true) throw error
    return isMissingPathError(error) ? 'missing' : undefined
  }
}

async function validateDigestEntry(
  entry: CachedDigestEntry,
  runGit: GitRunner,
  signal: AbortSignal,
  preloadedEntries: ReadonlyMap<string, WorktreeDigestPreloadedValue> | undefined,
): Promise<boolean> {
  // shortcut: additions are detected by re-listing directories that hold tracked or visible
  // entries; global Git config/exclude-file changes need invalidateWorktreeDigest().
  const { root, cwd } = entry
  let headBytes: Buffer | undefined
  try {
    headBytes = await runGit(['rev-parse', 'HEAD'], cwd, signal)
  } catch (error) {
    rethrowIfAborted(error, signal)
    throwIfAbortedSignal(signal)
    headBytes = undefined
  }
  if (!buffersEqual(headBytes, entry.headBytes)) return false
  if ((await fileDigestOf(entry.indexPath, signal)) !== entry.indexDigest) return false
  if ((await fileDigestOf(entry.excludePath, signal)) !== entry.excludeDigest) return false

  let valid = true
  await forEachLimited(
    [...entry.directories.entries()],
    DIGEST_CONCURRENCY,
    async ([directory, names]) => {
      if (!valid) return
      throwIfAbortedSignal(signal)
      let current: string[]
      try {
        current = (await readdir(directory)).sort()
      } catch (error) {
        if (signal.aborted) throw error
        valid = false
        return
      }
      if (current.length !== names.length || current.some((name, index) => name !== names[index])) {
        valid = false
      }
    },
  )
  if (!valid) return false

  await forEachLimited([...entry.tracked.entries()], DIGEST_CONCURRENCY, async ([path, state]) => {
    if (!valid) return
    throwIfAbortedSignal(signal)
    const absolute = resolveInside(root, path)
    if (absolute === undefined) {
      valid = false
      return
    }
    let info: BigIntStats
    try {
      info = await lstat(absolute, { bigint: true })
    } catch (error) {
      if (signal.aborted) throw error
      if (isMissingPathError(error)) {
        if (state.kind !== 'missing') valid = false
        return
      }
      valid = false
      return
    }
    if (state.kind === 'missing') {
      valid = false
      return
    }
    if (state.kind === 'git') {
      // Unchanged tracked inputs are proven by Git identity; the stat hint only
      // detects a possible working-tree change without re-reading clean files.
      if (
        state.mode === '160000' ||
        !expectedGitType(info, state.mode) ||
        statHint(info) !== state.hint
      ) {
        valid = false
      }
      return
    }
    if (info.isSymbolicLink()) {
      if (state.kind !== 'symlink' || Number(info.mode & 0o777n) !== state.mode) {
        valid = false
        return
      }
      let target: string
      try {
        target = await readlink(absolute)
      } catch (error) {
        if (signal.aborted) throw error
        valid = false
        return
      }
      const bytes = Buffer.from(target, 'utf8')
      digestMetrics.filesVerified += 1
      digestMetrics.bytesVerified += bytes.length
      if (!bytes.equals(state.content)) valid = false
      return
    }
    if (!info.isFile() || state.kind !== 'file' || Number(info.mode & 0o777n) !== state.mode) {
      valid = false
      return
    }
    const preloaded = preloadedEntryOf(preloadedEntries, path)
    if (preloaded !== undefined) {
      const proven = verifyPreloadedContent(preloaded, state)
      if (proven !== undefined) {
        if (!proven) valid = false
        return
      }
    }
    let buffer: Buffer
    try {
      buffer = await readFile(absolute, { signal })
    } catch (error) {
      if (signal.aborted) throw error
      valid = false
      return
    }
    digestMetrics.filesVerified += 1
    digestMetrics.bytesVerified += buffer.length
    if (state.content !== undefined) {
      if (!buffer.equals(state.content)) valid = false
      return
    }
    if (state.sha256 === undefined) {
      valid = false
      return
    }
    digestMetrics.bytesHashed += buffer.length
    if (sha256Hex(buffer) !== state.sha256) valid = false
  })
  if (!valid) return false

  await forEachLimited(
    [...entry.untracked.entries()],
    DIGEST_CONCURRENCY,
    async ([path, state]) => {
      if (!valid) return
      throwIfAbortedSignal(signal)
      const absolute = resolveInside(root, path)
      if (absolute === undefined) {
        valid = false
        return
      }
      const preloaded = preloadedEntryOf(preloadedEntries, path)
      if (preloaded !== undefined) {
        const proven = verifyPreloadedContent(preloaded, state)
        if (proven !== undefined) {
          if (!proven) valid = false
          return
        }
      }
      let buffer: Buffer
      try {
        buffer = await readFile(absolute, { signal })
      } catch (error) {
        if (signal.aborted) throw error
        valid = false
        return
      }
      digestMetrics.filesVerified += 1
      digestMetrics.bytesVerified += buffer.length
      if (state.content !== undefined) {
        if (!buffer.equals(state.content)) valid = false
        return
      }
      if (state.sha256 === undefined) {
        valid = false
        return
      }
      digestMetrics.bytesHashed += buffer.length
      if (sha256Hex(buffer) !== state.sha256) valid = false
    },
  )
  return valid
}

function storeDigestEntry(entry: CachedDigestEntry): void {
  deleteDigestEntry(entry.key)
  while (
    digestCache.size > 0 &&
    (digestCache.size >= DIGEST_MAX_ENTRIES ||
      digestRawBytes + entry.rawBytes > DIGEST_MAX_TOTAL_RAW_BYTES)
  ) {
    const oldest = digestCache.keys().next().value
    if (oldest === undefined) break
    deleteDigestEntry(oldest)
  }
  digestCache.set(entry.key, entry)
  digestRawBytes += entry.rawBytes
}

function getDigestEntry(key: string): CachedDigestEntry | undefined {
  const entry = digestCache.get(key)
  if (entry === undefined) return undefined
  digestCache.delete(key)
  digestCache.set(key, entry)
  return entry
}

/**
 * Directories with no visible tracked/untracked entries still need a listing in
 * the cache: a file created later inside an empty directory (for example `src`)
 * must invalidate the digest instead of being invisible to warm validation.
 */
async function extraDirectoriesForDigest(
  root: string,
  runGit: GitRunner,
  signal: AbortSignal | undefined,
): Promise<string[]> {
  const ignoredDirectories = new Set<string>()
  try {
    const ignored = await runGit(
      ['ls-files', '--others', '--ignored', '--exclude-standard', '--directory', '-z'],
      root,
      signal,
    )
    for (const entry of ignored.toString('utf8').split('\u0000')) {
      if (entry === '') continue
      ignoredDirectories.add(entry.replace(/\/+$/u, ''))
    }
  } catch {
    // Without Git's ignore listing, walk all non-engine directories.
  }
  const extras: string[] = []
  let pending: string[] = ['']
  while (pending.length > 0) {
    const next: string[] = []
    for (const relativeDir of pending) {
      if (signal !== undefined) throwIfAbortedSignal(signal)
      const absoluteDir = relativeDir === '' ? root : resolve(root, relativeDir)
      let entries: Array<{ name: string; isDirectory: () => boolean }>
      try {
        entries = await readdir(absoluteDir, { withFileTypes: true, encoding: 'utf8' })
      } catch (error) {
        if (signal?.aborted === true) throw error
        continue
      }
      for (const entry of entries) {
        if (!entry.isDirectory()) continue
        const name = entry.name
        if (name === '.git') continue
        const path = relativeDir === '' ? name : `${relativeDir}/${name}`
        if (ignoredForDigest(path)) continue
        if (
          ignoredDirectories.has(path) ||
          [...ignoredDirectories].some((ignoredPath) => path.startsWith(`${ignoredPath}/`))
        ) {
          continue
        }
        const absolute = resolve(root, path)
        extras.push(absolute)
        next.push(path)
      }
    }
    pending = next
  }
  return extras
}

/**
 * The canonical worktree content digest, computed once per verified input
 * state. Verified file/dir state is cached per worktree identity and checked on
 * every call: stat is never trusted as content proof, and the cache entry is
 * captured before the Git walk so any later change forces a recompute.
 */
async function computeWorktreeDigest(
  root: string,
  cwd: string,
  runGit: GitRunner,
  signal: AbortSignal | undefined,
  options: WorktreeDigestOptions,
  attempt = 0,
): Promise<string | undefined> {
  const preloadedEntries = options.preloadedEntries
  let headBytes: Buffer | undefined
  try {
    headBytes = await runGit(['rev-parse', 'HEAD'], cwd, signal)
  } catch (error) {
    rethrowIfAborted(error, signal)
    headBytes = undefined
  }
  throwIfAbortedSignal(signal)

  let status: Buffer
  if (options.preloadedStatus !== undefined) {
    status = Buffer.isBuffer(options.preloadedStatus)
      ? options.preloadedStatus
      : Buffer.from(options.preloadedStatus, 'utf8')
  } else {
    digestMetrics.statusCalls += 1
    try {
      status = await runGit(
        ['status', '--porcelain=v1', '-z', '--untracked-files=all'],
        cwd,
        signal,
      )
    } catch (error) {
      rethrowIfAborted(error, signal)
      return undefined
    }
  }
  throwIfAbortedSignal(signal)
  const entries = parseStatus(status)
  const dirtyPaths = new Set(
    entries
      .filter((entry) => entry.code !== '??' && entry.code !== '!!')
      .map((entry) => entry.path),
  )

  let cacheable = true
  const rawBudget = { remaining: DIGEST_MAX_ENTRY_RAW_BYTES }
  const trackedStates = new Map<string, CachedTrackedState>()
  const untrackedStates = new Map<string, CachedContentState>()
  const untrackedBuffers = new Map<string, Buffer>()
  let indexPath = ''
  let indexDigest: string | undefined
  let excludePath = ''
  let excludeDigest: string | undefined
  const directories = new Map<string, readonly string[]>()
  try {
    const indexRawPath = (await runGit(['rev-parse', '--git-path', 'index'], root, signal))
      .toString('utf8')
      .trim()
    const excludeRawPath = (await runGit(['rev-parse', '--git-path', 'info/exclude'], root, signal))
      .toString('utf8')
      .trim()
    if (indexRawPath === '' || excludeRawPath === '') throw new Error('git paths unavailable')
    indexPath = isAbsolute(indexRawPath) ? indexRawPath : resolve(root, indexRawPath)
    excludePath = isAbsolute(excludeRawPath) ? excludeRawPath : resolve(root, excludeRawPath)
    indexDigest = await fileDigestOf(indexPath, signal)
    excludeDigest = await fileDigestOf(excludePath, signal)
    if (indexDigest === undefined || excludeDigest === undefined) {
      throw new Error('git state unreadable')
    }
    // A synthetic Git seam or incomplete repository without a real index/exclude
    // file cannot prove cache freshness: compute the canonical digest fresh.
    if (indexDigest === 'missing' || excludeDigest === 'missing') cacheable = false
    throwIfAbortedSignal(signal)

    const trackedRaw = await runGit(['ls-files', '-s', '-z', '--cached'], root, signal)
    const otherRaw = (
      await runGit(['ls-files', '-z', '--others', '--exclude-standard'], root, signal)
    ).toString('utf8')
    throwIfAbortedSignal(signal)
    const parsedIndex = parseIndexRecords(trackedRaw)
    if (!parsedIndex.cacheable) cacheable = false
    const trackedPaths = [...parsedIndex.records.keys()]
    const untrackedCandidatePaths = [
      ...new Set(otherRaw.split('\0').filter((path) => path !== '' && !ignoredForDigest(path))),
    ]
    const directorySet = new Set<string>([root])
    for (const path of [...trackedPaths, ...untrackedCandidatePaths]) {
      const absolute = resolve(root, path)
      let current = dirname(absolute)
      for (;;) {
        if (current === root) {
          directorySet.add(root)
          break
        }
        const rel = relative(root, current)
        if (rel === '' || rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)) break
        directorySet.add(current)
        const next = dirname(current)
        if (next === current) break
        current = next
      }
    }
    const extras = await extraDirectoriesForDigest(root, runGit, signal)
    for (const directory of extras) directorySet.add(directory)

    await forEachLimited(trackedPaths, DIGEST_CONCURRENCY, async (path) => {
      throwIfAbortedSignal(signal)
      if (!cacheable) return
      const absolute = resolveInside(root, path)
      if (absolute === undefined) {
        cacheable = false
        return
      }
      const record = parsedIndex.records.get(path)
      if (record === undefined) {
        cacheable = false
        return
      }
      // A submodule's working-tree content and nested state can change without
      // altering the superproject directory metadata; never cache around it.
      if (record.mode === '160000') {
        cacheable = false
        return
      }
      if (!dirtyPaths.has(path)) {
        // Clean tracked inputs rely on Git's immutable index identity. Only a
        // stat hint is retained so an external edit can invalidate the cache
        // without re-reading or hashing every clean tracked file.
        let info: BigIntStats
        try {
          info = await lstat(absolute, { bigint: true })
        } catch (error) {
          if (signal?.aborted === true) throw error
          if (isMissingPathError(error)) {
            trackedStates.set(path, {
              kind: 'git',
              mode: record.mode,
              oid: record.oid,
              hint: 'missing',
            })
            return
          }
          cacheable = false
          return
        }
        if (!expectedGitType(info, record.mode)) {
          cacheable = false
          return
        }
        trackedStates.set(path, {
          kind: 'git',
          mode: record.mode,
          oid: record.oid,
          hint: statHint(info),
        })
        return
      }
      let info: BigIntStats
      try {
        info = await lstat(absolute, { bigint: true })
      } catch (error) {
        if (signal?.aborted === true) throw error
        if (isMissingPathError(error)) {
          trackedStates.set(path, { kind: 'missing' })
          return
        }
        cacheable = false
        return
      }
      if (info.isSymbolicLink()) {
        let target: string
        try {
          target = await readlink(absolute)
        } catch (error) {
          if (signal?.aborted === true) throw error
          cacheable = false
          return
        }
        const bytes = Buffer.from(target, 'utf8')
        trackedStates.set(path, {
          kind: 'symlink',
          mode: Number(info.mode & 0o777n),
          content: bytes,
          size: bytes.length,
        })
        digestMetrics.filesScanned += 1
        return
      }
      if (!info.isFile()) {
        cacheable = false
        return
      }
      const preloaded = preloadedEntryOf(preloadedEntries, path)
      if (preloaded?.content !== undefined) {
        const state = makeContentState(preloaded.content, rawBudget, (bytes) => {
          digestMetrics.bytesHashed += bytes
        })
        trackedStates.set(path, { kind: 'file', mode: Number(info.mode & 0o777n), ...state })
        return
      }
      if (preloaded?.sha256 !== undefined) {
        trackedStates.set(path, {
          kind: 'file',
          mode: Number(info.mode & 0o777n),
          sha256: preloaded.sha256,
          size: Number(info.size),
        })
        return
      }
      let buffer: Buffer
      try {
        buffer = await readFile(absolute, signal === undefined ? undefined : { signal })
      } catch (error) {
        if (signal?.aborted === true) throw error
        cacheable = false
        return
      }
      digestMetrics.filesScanned += 1
      const state = makeContentState(buffer, rawBudget, (bytes) => {
        digestMetrics.bytesHashed += bytes
      })
      trackedStates.set(path, { kind: 'file', mode: Number(info.mode & 0o777n), ...state })
    })

    await forEachLimited(untrackedCandidatePaths, DIGEST_CONCURRENCY, async (path) => {
      throwIfAbortedSignal(signal)
      if (!cacheable) return
      const absolute = resolveInside(root, path)
      if (absolute === undefined) {
        cacheable = false
        return
      }
      const preloaded = preloadedEntryOf(preloadedEntries, path)
      if (preloaded?.content !== undefined) {
        const state = makeContentState(preloaded.content, rawBudget, (bytes) => {
          digestMetrics.bytesHashed += bytes
        })
        untrackedStates.set(path, state)
        untrackedBuffers.set(path, preloaded.content)
        return
      }
      if (preloaded?.sha256 !== undefined) {
        untrackedStates.set(path, { sha256: preloaded.sha256, size: 0 })
        return
      }
      let buffer: Buffer
      try {
        buffer = await readFile(absolute, signal === undefined ? undefined : { signal })
      } catch (error) {
        if (signal?.aborted === true) throw error
        cacheable = false
        return
      }
      digestMetrics.filesScanned += 1
      untrackedBuffers.set(path, buffer)
      const state = makeContentState(buffer, rawBudget, (bytes) => {
        digestMetrics.bytesHashed += bytes
      })
      untrackedStates.set(path, state)
    })

    await forEachLimited([...directorySet], DIGEST_CONCURRENCY, async (directory) => {
      throwIfAbortedSignal(signal)
      if (!cacheable) return
      try {
        directories.set(directory, (await readdir(directory)).sort())
      } catch (error) {
        if (signal?.aborted === true) throw error
        cacheable = false
      }
    })
  } catch (error) {
    if (signal?.aborted === true) throw signal.reason ?? error
    cacheable = false
  }
  throwIfAbortedSignal(signal)

  const visible = entries.filter((entry) => !ignoredForDigest(entry.path))
  const sorted = [...visible].sort((left, right) => left.path.localeCompare(right.path))
  const untrackedContent = new Map<string, Buffer | string>()
  const untrackedPaths = [
    ...new Set(sorted.filter((entry) => entry.code === '??').map((entry) => entry.path)),
  ]
  await forEachLimited(untrackedPaths, DIGEST_CONCURRENCY, async (path) => {
    throwIfAbortedSignal(signal)
    const state = untrackedStates.get(path)
    const buffered = untrackedBuffers.get(path)
    if (buffered !== undefined) {
      untrackedContent.set(path, buffered)
      if (state?.sha256 === undefined) digestMetrics.bytesHashed += buffered.length
      return
    }
    try {
      const buffer = await readFile(
        resolve(root, path),
        signal === undefined ? undefined : { signal },
      )
      untrackedContent.set(path, buffer)
      if (cacheable && state === undefined) {
        digestMetrics.filesScanned += 1
        const captured = makeContentState(buffer, rawBudget, (bytes) => {
          digestMetrics.bytesHashed += bytes
        })
        untrackedStates.set(path, captured)
        if (captured.content !== undefined) digestMetrics.bytesHashed += buffer.length
      }
    } catch (error) {
      if (signal?.aborted === true) throw error
      untrackedContent.set(path, '[unreadable]')
      cacheable = false
    }
  })

  const parts: Array<string | Buffer> = ['worktree-v1']
  for (const entry of sorted) {
    parts.push(`${entry.code} ${entry.path}`)
    if (entry.code === '??') {
      parts.push(untrackedContent.get(entry.path) ?? '[unreadable]')
    }
  }
  if (headBytes !== undefined) parts.push(headBytes)
  let diff: Buffer
  try {
    diff = await runGit(['diff', '--binary', 'HEAD'], cwd, signal)
  } catch (error) {
    rethrowIfAborted(error, signal)
    return undefined
  }
  parts.push(diff)
  if (options.preloadedStatus === undefined) {
    // A file added between the first status and the Git/file walk would be
    // cached without ever entering the digest. Re-read status before publishing
    // and retry from scratch while it disagrees with the captured snapshot.
    throwIfAbortedSignal(signal)
    digestMetrics.statusCalls += 1
    let verifiedStatus: Buffer
    try {
      verifiedStatus = await runGit(
        ['status', '--porcelain=v1', '-z', '--untracked-files=all'],
        cwd,
        signal,
      )
    } catch (error) {
      rethrowIfAborted(error, signal)
      return undefined
    }
    throwIfAbortedSignal(signal)
    if (!verifiedStatus.equals(status)) {
      if (attempt < 2) {
        return computeWorktreeDigest(root, cwd, runGit, signal, options, attempt + 1)
      }
      cacheable = false
    }
  }
  const digest = hashParts(parts)
  if (
    signal?.aborted !== true &&
    cacheable &&
    indexDigest !== undefined &&
    excludeDigest !== undefined &&
    indexDigest !== 'missing' &&
    excludeDigest !== 'missing' &&
    indexPath !== '' &&
    excludePath !== ''
  ) {
    storeDigestEntry({
      key: cacheKeyOf(root, cwd, runGit),
      root,
      cwd,
      digest,
      headBytes,
      indexPath,
      indexDigest,
      excludePath,
      excludeDigest,
      tracked: trackedStates,
      untracked: untrackedStates,
      directories,
      rawBytes: DIGEST_MAX_ENTRY_RAW_BYTES - rawBudget.remaining,
    })
  }
  return digest
}

interface DigestFlight {
  promise: Promise<string | undefined>
  readonly controller: AbortController
  readonly root: string
  readonly cwd: string
  active: number
  settled: boolean
}

const digestFlights = new Map<string, DigestFlight>()
const digestWalkChains = new Map<string, Promise<void>>()

/** At most one full status/diff walk per worktree at a time. */
async function withDigestWalk<T>(worktree: string, work: () => Promise<T>): Promise<T> {
  const prior = digestWalkChains.get(worktree) ?? Promise.resolve()
  const run = prior.then(work, work)
  const tail = run.then(
    () => undefined,
    () => undefined,
  )
  digestWalkChains.set(worktree, tail)
  try {
    return await run
  } finally {
    void tail.then(() => {
      if (digestWalkChains.get(worktree) === tail) digestWalkChains.delete(worktree)
    })
  }
}

function joinDigestFlight(flight: DigestFlight, signal?: AbortSignal): Promise<string | undefined> {
  flight.active += 1
  let released = false
  const release = (): void => {
    if (released) return
    released = true
    flight.active -= 1
    if (flight.active === 0 && !flight.settled) {
      flight.controller.abort(
        signal?.reason ?? new DOMException('The worktree digest was cancelled', 'AbortError'),
      )
    }
  }
  if (signal === undefined) {
    return flight.promise.then(
      (value) => {
        release()
        return value
      },
      (error: unknown) => {
        release()
        throw error
      },
    )
  }
  if (signal.aborted) {
    release()
    return Promise.reject(
      signal.reason ?? new DOMException('This operation was aborted', 'AbortError'),
    )
  }
  return new Promise<string | undefined>((resolvePromise, rejectPromise) => {
    const onAbort = (): void => {
      release()
      rejectPromise(signal.reason ?? new DOMException('This operation was aborted', 'AbortError'))
    }
    signal.addEventListener('abort', onAbort, { once: true })
    flight.promise.then(
      (value) => {
        signal.removeEventListener('abort', onAbort)
        if (released) return
        release()
        resolvePromise(value)
      },
      (error: unknown) => {
        signal.removeEventListener('abort', onAbort)
        if (released) return
        release()
        rejectPromise(error)
      },
    )
  })
}

/**
 * The worktree content digest: tracked diffs plus untracked files, ignoring the
 * engine's own `.dsh` and `.tmp` state. Undefined when git cannot read the tree.
 *
 * Concurrent callers share one single-flight computation per worktree. Warm
 * calls re-verify every cached file's content and directory listing instead of
 * trusting stat data, then reuse the canonical digest without another full
 * `git status`/`git diff` walk.
 */
export async function worktreeDigest(
  cwd: string,
  runGit: GitRunner,
  signal?: AbortSignal,
  options?: WorktreeDigestOptions,
): Promise<string | undefined> {
  throwIfAbortedSignal(signal)
  const root = resolve(await repositoryRoot(cwd, runGit, signal))
  throwIfAbortedSignal(signal)
  const normalizedCwd = resolve(cwd)
  const flightKey = flightKeyOf(root, normalizedCwd, runGit)
  const cacheKey = cacheKeyOf(root, normalizedCwd, runGit)
  const joinable =
    options === undefined ||
    (options.preloadedStatus === undefined &&
      options.preloadedEntries === undefined &&
      options.refresh !== true)

  if (joinable) {
    const existing = digestFlights.get(flightKey)
    if (existing !== undefined) {
      digestMetrics.singleFlightJoins += 1
      return joinDigestFlight(existing, signal)
    }
  }

  const controller = new AbortController()
  const work = (async (): Promise<string | undefined> => {
    throwIfAbortedSignal(controller.signal)
    const entry = options?.refresh === true ? undefined : getDigestEntry(cacheKey)
    if (entry !== undefined) {
      let valid = false
      try {
        valid = await validateDigestEntry(
          entry,
          runGit,
          controller.signal,
          options?.preloadedEntries,
        )
      } catch (error) {
        if (controller.signal.aborted) throw error
        valid = false
      }
      if (valid) {
        digestMetrics.cacheHits += 1
        return entry.digest
      }
    }
    if (options?.refresh === true) deleteDigestEntry(cacheKey)
    digestMetrics.cacheMisses += 1
    digestMetrics.fullRecomputes += 1
    return withDigestWalk(root, () =>
      computeWorktreeDigest(root, normalizedCwd, runGit, controller.signal, options ?? {}),
    )
  })()

  const flight: DigestFlight = {
    promise: work,
    controller,
    root,
    cwd: normalizedCwd,
    active: 0,
    settled: false,
  }
  const shared = work.then(
    (value) => {
      flight.settled = true
      if (digestFlights.get(flightKey) === flight) digestFlights.delete(flightKey)
      return value
    },
    (error: unknown) => {
      flight.settled = true
      if (digestFlights.get(flightKey) === flight) digestFlights.delete(flightKey)
      throw error
    },
  )
  flight.promise = shared
  void shared.catch(() => undefined)
  if (joinable) digestFlights.set(flightKey, flight)
  return joinDigestFlight(flight, signal)
}

/** A commit id in either the SHA-1 or the SHA-256 object format. */
export const COMMIT_ID = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/u

/** One commit's identity: its parent ids and its tree id. */
export interface CommitIdentity {
  readonly id: string
  readonly parents: readonly string[]
  readonly tree: string
}

/** Resolve one non-empty reference to its commit id; undefined when unreadable. */
export async function resolveCommit(
  cwd: string,
  ref: string,
  runGit: GitRunner,
  signal?: AbortSignal,
): Promise<string | undefined> {
  if (ref.trim() === '') return undefined
  try {
    const raw = (await runGit(['rev-parse', '--verify', `${ref}^{commit}`], cwd, signal))
      .toString('utf8')
      .trim()
    return COMMIT_ID.test(raw) ? raw : undefined
  } catch {
    return undefined
  }
}

/** One commit's parents and tree; undefined when the commit cannot be read. */
export async function commitIdentity(
  cwd: string,
  commit: string,
  runGit: GitRunner,
  signal?: AbortSignal,
): Promise<CommitIdentity | undefined> {
  if (!COMMIT_ID.test(commit)) return undefined
  try {
    const raw = (await runGit(['cat-file', 'commit', commit], cwd, signal)).toString('utf8')
    const header = raw.slice(0, raw.indexOf('\n\n') < 0 ? raw.length : raw.indexOf('\n\n'))
    const parents: string[] = []
    let tree: string | undefined
    for (const line of header.split('\n')) {
      if (line.startsWith('tree ')) tree = line.slice('tree '.length).trim()
      if (line.startsWith('parent ')) parents.push(line.slice('parent '.length).trim())
    }
    if (tree === undefined || !COMMIT_ID.test(tree)) return undefined
    return { id: commit, parents, tree }
  } catch {
    return undefined
  }
}

/**
 * Whether `ancestor` is contained in `descendant`'s history. False for a proven
 * non-ancestor; undefined when git cannot decide (missing objects, bad refs).
 */
export async function isAncestor(
  cwd: string,
  ancestor: string,
  descendant: string,
  runGit: GitRunner,
  signal?: AbortSignal,
): Promise<boolean | undefined> {
  if (!COMMIT_ID.test(ancestor) || !COMMIT_ID.test(descendant)) return undefined
  try {
    await runGit(['merge-base', '--is-ancestor', ancestor, descendant], cwd, signal)
    return true
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    // `merge-base --is-ancestor` exits 1 for the ordinary "not an ancestor"
    // answer; any other failure is an unreadable comparison.
    return /exit 1\b/u.test(message) ? false : undefined
  }
}

/** The paths Git reports as unmerged in the index; undefined when unreadable. */
export async function unmergedPaths(
  cwd: string,
  runGit: GitRunner,
  signal?: AbortSignal,
): Promise<string[] | undefined> {
  let raw: Buffer
  try {
    raw = await runGit(['ls-files', '-u', '-z'], cwd, signal)
  } catch {
    return undefined
  }
  const paths = new Set<string>()
  for (const record of raw.toString('utf8').split('\0')) {
    const tab = record.indexOf('\t')
    if (tab !== -1) paths.add(record.slice(tab + 1))
  }
  return [...paths]
}

/**
 * The tree Git produces by merging `left` and `right` automatically. Undefined
 * when the automatic merge conflicts or cannot be computed: the caller refuses
 * rather than reading a partial result.
 */
export async function automaticMergeTree(
  cwd: string,
  left: string,
  right: string,
  runGit: GitRunner,
  signal?: AbortSignal,
): Promise<string | undefined> {
  const outcome = await automaticMergeOutcome(cwd, left, right, runGit, signal)
  return outcome.kind === 'tree' ? outcome.tree : undefined
}

/** The automatic merge result: a tree, a confirmed conflict, or unavailability. */
export type AutomaticMergeOutcome =
  | { readonly kind: 'tree'; readonly tree: string }
  | { readonly kind: 'conflict' }
  | { readonly kind: 'unavailable' }

export async function automaticMergeOutcome(
  cwd: string,
  left: string,
  right: string,
  runGit: GitRunner,
  signal?: AbortSignal,
): Promise<AutomaticMergeOutcome> {
  if (!COMMIT_ID.test(left) || !COMMIT_ID.test(right)) return { kind: 'unavailable' }
  try {
    const raw = (await runGit(['merge-tree', '--write-tree', left, right], cwd, signal))
      .toString('utf8')
      .trim()
    const tree = raw.split(/\s+/u)[0] ?? ''
    return COMMIT_ID.test(tree) ? { kind: 'tree', tree } : { kind: 'unavailable' }
  } catch (error) {
    rethrowIfAborted(error, signal)
    // `merge-tree --write-tree` exits 1 only for a conflict; any other exit
    // means the comparison itself could not be computed.
    return error instanceof GitError && error.exitCode === 1
      ? { kind: 'conflict' }
      : { kind: 'unavailable' }
  }
}

/** One changed path between two commits: its status letter and path. */
export interface CommitChange {
  readonly status: string
  readonly path: string
}

/** The committed changes between two commits, without rename detection. */
export async function commitChanges(
  cwd: string,
  from: string,
  to: string,
  runGit: GitRunner,
  signal?: AbortSignal,
): Promise<CommitChange[] | undefined> {
  if (!COMMIT_ID.test(from) || !COMMIT_ID.test(to)) return undefined
  let raw: Buffer
  try {
    // Rename detection is off deliberately: the archive move must be visible as
    // a deletion plus an addition so its content can be compared path by path.
    raw = await runGit(['diff', '--name-status', '-z', '--no-renames', from, to], cwd, signal)
  } catch {
    return undefined
  }
  const tokens = raw.toString('utf8').split('\0')
  const changes: CommitChange[] = []
  for (let index = 0; index < tokens.length; index += 1) {
    const status = tokens[index] ?? ''
    if (status === '') continue
    const path = tokens[index + 1] ?? ''
    if (path === '') return undefined
    changes.push({ status: status[0] ?? '', path })
    index += 1
  }
  return changes
}

/** One path's blob id in a commit's tree. */
export interface TreeBlob {
  readonly path: string
  readonly blob: string
}

/** The regular blobs under an optional pathspec in one commit's tree. */
export async function treeBlobs(
  cwd: string,
  commit: string,
  pathspec: readonly string[],
  runGit: GitRunner,
  signal?: AbortSignal,
): Promise<TreeBlob[] | undefined> {
  if (!COMMIT_ID.test(commit)) return undefined
  if (pathspec.some((path) => path === '' || path.startsWith('-') || path.includes('\0'))) {
    return undefined
  }
  let raw: Buffer
  try {
    raw = await runGit(
      ['ls-tree', '-r', '-z', '--full-tree', commit, '--', ...pathspec],
      cwd,
      signal,
    )
  } catch (error) {
    rethrowIfAborted(error, signal)
    return undefined
  }
  const blobs: TreeBlob[] = []
  for (const record of raw.toString('utf8').split('\0')) {
    if (record === '') continue
    const tab = record.indexOf('\t')
    if (tab === -1) continue
    const meta = record.slice(0, tab).split(' ')
    // A symlink is not regular file content; the digest walk skips it too.
    if (meta[1] !== 'blob' || meta[0] === '120000') continue
    const blob = meta[2] ?? ''
    if (!COMMIT_ID.test(blob)) return undefined
    blobs.push({ path: record.slice(tab + 1), blob })
  }
  return blobs
}

/** The bytes of one blob; undefined when it cannot be read. */
export async function readBlob(
  cwd: string,
  blob: string,
  runGit: GitRunner,
  signal?: AbortSignal,
): Promise<Buffer | undefined> {
  try {
    return await runGit(['cat-file', 'blob', blob], cwd, signal)
  } catch {
    return undefined
  }
}

/** The first-parent commits from `from` (exclusive) to `to` (inclusive). */
export async function firstParentCommits(
  cwd: string,
  from: string,
  to: string,
  runGit: GitRunner,
  signal?: AbortSignal,
): Promise<string[] | undefined> {
  if (!COMMIT_ID.test(from) || !COMMIT_ID.test(to)) return undefined
  try {
    const raw = (
      await runGit(['rev-list', '--first-parent', '--reverse', `${from}..${to}`], cwd, signal)
    )
      .toString('utf8')
      .trim()
    if (raw === '') return []
    const ids = raw.split('\n').map((line) => line.trim())
    return ids.every((id) => COMMIT_ID.test(id)) ? ids : undefined
  } catch {
    return undefined
  }
}
