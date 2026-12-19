import { createHash } from 'node:crypto'
import { createReadStream, type Stats } from 'node:fs'
import { lstat, readlink, realpath } from 'node:fs/promises'
import { isAbsolute, relative, resolve, sep } from 'node:path'
import { defaultGit, type GitRunner } from '../git.js'

/**
 * A rebuildable, incremental view of one worktree. Git proves the tracked
 * baseline; dirty, untracked and symlink entries are hashed from the bytes on
 * disk. Invalidations only schedule re-reads; they never prove content stayed
 * the same or changed.
 */

const INDEX_DIGEST_DOMAIN = 'workflows-worktree-index-v1'
const OID_RE = /^[0-9a-f]{40,64}$/u
const TRACKED_MODES = new Set(['100644', '100755', '120000', '160000'])
const UNMERGED_CODES = new Set(['DD', 'AU', 'UD', 'UA', 'DU', 'AA', 'UU'])

export type WorktreeEntryType = 'file' | 'symlink' | 'gitlink' | 'missing'

export interface WorktreeFileDigest {
  /** Canonical Git-style mode; content hashing includes it. */
  readonly mode: string
  readonly type: WorktreeEntryType
  /** `git-blob:<oid>` for clean tracked entries, otherwise `sha256:<hex>`. */
  readonly digest: string
  /** Raw content SHA-256 when the bytes were streamed from the working tree. */
  readonly sha256?: string
  readonly size?: number
  readonly blobOid?: string
}

export interface WorktreeIndexEntry extends WorktreeFileDigest {
  readonly path: string
  readonly status?: string
  readonly originalPath?: string
}

export interface WorktreeIndexRefreshOptions {
  /** Re-read every dirty/untracked entry even without an invalidation signal. */
  readonly full?: boolean
  readonly signal?: AbortSignal
}

export interface WorktreeSnapshotKeyInputs {
  readonly repositoryIdentity: string
  readonly worktreeIdentity: string
  readonly headOid: string | undefined
  readonly verifiedInputsDigest: string
  readonly completeness: boolean
}

interface IndexRecord {
  readonly path: string
  readonly mode: string
  readonly oid: string
  readonly stage: string
}

interface StatusRecord {
  readonly code: string
  readonly path: string
  readonly originalPath?: string
}

interface ParsedIndex {
  readonly records: readonly IndexRecord[]
  readonly complete: boolean
}

interface ParsedStatus {
  readonly records: readonly StatusRecord[]
  readonly complete: boolean
}

interface CachedDigest {
  readonly signature: string
  readonly digest: WorktreeFileDigest
}

function isMissingPathError(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException | undefined)?.code
  return code === 'ENOENT' || code === 'ENOTDIR'
}

function throwIfAborted(signal: AbortSignal | undefined, error?: unknown): void {
  if (signal?.aborted !== true) return
  if (signal.reason !== undefined) throw signal.reason
  if (error !== undefined) throw error
  throw new Error('the worktree index refresh was aborted')
}

function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0
}

function sha256Hex(data: string | Buffer): string {
  return createHash('sha256').update(data).digest('hex')
}

function freezeDigest(digest: WorktreeFileDigest): WorktreeFileDigest {
  return Object.freeze({ ...digest })
}

function freezeEntry(entry: WorktreeIndexEntry): WorktreeIndexEntry {
  return Object.freeze({ ...entry })
}

function missingDigest(): WorktreeFileDigest {
  return freezeDigest({ mode: '000000', type: 'missing', digest: 'missing' })
}

function fileModeFromStat(executable: boolean, indexMode?: string): string {
  if (indexMode === '100755' || indexMode === '100644') {
    if (process.platform === 'win32') return indexMode
  }
  return executable ? '100755' : '100644'
}

function typeFromMode(mode: string): WorktreeEntryType {
  if (mode === '120000') return 'symlink'
  if (mode === '160000') return 'gitlink'
  return 'file'
}

function resolveInside(root: string, path: string): string | undefined {
  if (path === '' || path.includes('\0') || isAbsolute(path)) return undefined
  const target = resolve(root, ...path.split('/'))
  const rel = relative(root, target)
  if (rel === '' || rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)) {
    return undefined
  }
  return target
}

function normalizeInvalidationPath(root: string, raw: string): string | undefined {
  if (raw === '' || raw.includes('\0')) return undefined
  if (isAbsolute(raw)) {
    const rel = relative(root, resolve(raw)).split(sep).join('/')
    if (rel === '') return '.'
    if (rel === '..' || rel.startsWith('../') || isAbsolute(rel)) return undefined
    return rel
  }
  const normalized = raw.split(sep).join('/').replace(/^\.\//u, '').replace(/\/+$/u, '')
  if (normalized === '' || normalized === '.') return '.'
  return normalized
}

function invalidatedPathMatches(invalidated: string, path: string): boolean {
  if (invalidated === '.' || invalidated === '*') return true
  return path === invalidated || path.startsWith(`${invalidated}/`)
}

function parseStatus(raw: Buffer): ParsedStatus {
  const tokens = raw.toString('utf8').split('\0')
  const records: StatusRecord[] = []
  let complete = true
  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index] ?? ''
    if (token === '') continue
    if (token.length < 4 || token[2] !== ' ') {
      complete = false
      continue
    }
    const code = token.slice(0, 2)
    const path = token.slice(3)
    if (path === '') {
      complete = false
      continue
    }
    let originalPath: string | undefined
    if (code.includes('R') || code.includes('C')) {
      originalPath = tokens[index + 1]
      index += 1
      if (originalPath === undefined || originalPath === '') {
        complete = false
        originalPath = undefined
      }
    }
    records.push({
      code,
      path,
      ...(originalPath === undefined ? {} : { originalPath }),
    })
  }
  return { records, complete }
}

function parseIndex(raw: Buffer): ParsedIndex {
  const records: IndexRecord[] = []
  let complete = true
  const seen = new Set<string>()
  for (const token of raw.toString('utf8').split('\0')) {
    if (token === '') continue
    const tab = token.indexOf('\t')
    if (tab < 0) {
      complete = false
      continue
    }
    const meta = token.slice(0, tab).split(' ')
    if (meta.length !== 3) {
      complete = false
      continue
    }
    const [mode, oid, stage] = meta
    const path = token.slice(tab + 1)
    if (
      mode === undefined ||
      oid === undefined ||
      stage === undefined ||
      !TRACKED_MODES.has(mode) ||
      !OID_RE.test(oid) ||
      !/^[0-3]$/u.test(stage) ||
      path === ''
    ) {
      complete = false
      continue
    }
    if (stage !== '0' || seen.has(path)) {
      complete = false
      if (stage !== '0') continue
    }
    seen.add(path)
    records.push({ path, mode, oid, stage })
  }
  return { records, complete }
}

/**
 * Per-worktree incremental index. `refresh` always reconciles the Git view;
 * content hashing is cached by immutable digest entries and re-run only for
 * invalidated, newly dirty or explicitly full-refreshed entries.
 */
export class WorktreeIndex {
  readonly root: string
  readonly runGit: GitRunner
  repositoryIdentity: string
  worktreeIdentity: string
  headOid: string | undefined
  indexRevision = ''
  generation = 0
  trackedEntries: ReadonlyMap<string, WorktreeIndexEntry> = new Map()
  dirtyEntries: ReadonlyMap<string, WorktreeIndexEntry> = new Map()
  untrackedEntries: ReadonlyMap<string, WorktreeIndexEntry> = new Map()
  contentDigests: ReadonlyMap<string, WorktreeFileDigest> = new Map()
  completeness = false

  private readonly invalidatedPaths = new Set<string>()
  private readonly digestCache = new Map<string, CachedDigest>()
  private readonly gitDigestCache = new Map<string, WorktreeFileDigest>()
  private readonly identityPromises = new Map<
    string,
    Promise<{ repositoryIdentity: string; worktreeIdentity: string; proven: boolean }>
  >()
  private refreshQueue: Promise<void> = Promise.resolve()

  constructor(root: string, runGit: GitRunner = defaultGit) {
    this.root = resolve(root)
    this.runGit = runGit
    this.repositoryIdentity = this.root
    this.worktreeIdentity = this.root
  }

  /** Mark paths as possibly changed. Content is verified by the next refresh. */
  invalidate(paths: readonly string[]): void {
    const normalized: string[] = []
    for (const raw of paths) {
      const path = normalizeInvalidationPath(this.root, raw)
      if (path === undefined) continue
      normalized.push(path)
      for (const cachedPath of [...this.digestCache.keys()]) {
        if (invalidatedPathMatches(path, cachedPath)) this.digestCache.delete(cachedPath)
      }
    }
    if (normalized.length === 0) return
    for (const path of normalized) this.invalidatedPaths.add(path)
    this.generation += 1
  }

  async refresh(options: WorktreeIndexRefreshOptions = {}): Promise<WorktreeIndex> {
    const run = this.refreshQueue.then(
      () => this.runRefresh(options),
      () => this.runRefresh(options),
    )
    this.refreshQueue = run.then(
      () => undefined,
      () => undefined,
    )
    return run
  }

  /** Inputs for the immutable snapshot key; excludes the invalidation counter. */
  snapshotKeyInputs(): WorktreeSnapshotKeyInputs {
    return {
      repositoryIdentity: this.repositoryIdentity,
      worktreeIdentity: this.worktreeIdentity,
      headOid: this.headOid,
      verifiedInputsDigest: this.canonicalDigest(),
      completeness: this.completeness,
    }
  }

  /** Deterministic digest over identities, HEAD/index state and verified inputs. */
  canonicalDigest(): string {
    const files = [...this.contentDigests.entries()]
      .sort(([left], [right]) => compareText(left, right))
      .map(([path, entry]) => [
        path,
        entry.mode,
        entry.type,
        entry.digest,
        entry.sha256 ?? null,
        entry.size ?? null,
        entry.blobOid ?? null,
      ])
    const dirty = [...this.dirtyEntries.values()]
      .sort((left, right) => compareText(left.path, right.path))
      .map((entry) => [entry.path, entry.status ?? '', entry.originalPath ?? null])
    const untracked = [...this.untrackedEntries.keys()].sort(compareText)
    const canonical = JSON.stringify([
      INDEX_DIGEST_DOMAIN,
      this.repositoryIdentity,
      this.worktreeIdentity,
      this.headOid ?? null,
      this.indexRevision,
      this.completeness,
      files,
      dirty,
      untracked,
    ])
    return sha256Hex(canonical)
  }

  private identity(): Promise<{
    repositoryIdentity: string
    worktreeIdentity: string
    proven: boolean
  }> {
    const existing = this.identityPromises.get(this.root)
    if (existing !== undefined) return existing
    const pending = (async () => {
      const worktreeIdentity = await realpath(this.root).catch(() => this.root)
      try {
        const raw = (await this.runGit(['rev-parse', '--git-common-dir'], this.root))
          .toString('utf8')
          .trim()
        if (raw === '') {
          return { repositoryIdentity: worktreeIdentity, worktreeIdentity, proven: false }
        }
        const common = isAbsolute(raw) ? raw : resolve(this.root, raw)
        const repositoryIdentity = await realpath(common).catch(() => common)
        return { repositoryIdentity, worktreeIdentity, proven: true }
      } catch {
        return { repositoryIdentity: worktreeIdentity, worktreeIdentity, proven: false }
      }
    })()
    this.identityPromises.set(this.root, pending)
    return pending
  }

  private gitDigest(mode: string, oid: string): WorktreeFileDigest {
    const key = `${mode}:${oid}`
    const cached = this.gitDigestCache.get(key)
    if (cached !== undefined) return cached
    const digest = freezeDigest({
      mode,
      type: typeFromMode(mode),
      digest: `git-blob:${oid}`,
      blobOid: oid,
    })
    this.gitDigestCache.set(key, digest)
    return digest
  }

  private async runRefresh(options: WorktreeIndexRefreshOptions): Promise<WorktreeIndex> {
    const { full = false, signal } = options
    signal?.throwIfAborted()
    const pendingInvalidations = new Set(this.invalidatedPaths)
    this.invalidatedPaths.clear()
    try {
      const identity = await this.identity()
      throwIfAborted(signal)
      if (!identity.proven) this.identityPromises.delete(this.root)
      this.worktreeIdentity = identity.worktreeIdentity
      this.repositoryIdentity = identity.repositoryIdentity
      let complete = identity.proven

      let headRaw: Buffer | undefined
      let statusRaw: Buffer | undefined
      let indexRaw: Buffer | undefined
      try {
        headRaw = await this.runGit(['rev-parse', 'HEAD'], this.root, signal)
      } catch (error) {
        throwIfAborted(signal, error)
        complete = false
      }
      signal?.throwIfAborted()
      try {
        statusRaw = await this.runGit(
          ['status', '--porcelain=v1', '-z', '--untracked-files=all'],
          this.root,
          signal,
        )
      } catch (error) {
        throwIfAborted(signal, error)
        complete = false
      }
      signal?.throwIfAborted()
      try {
        indexRaw = await this.runGit(['ls-files', '-s', '-z'], this.root, signal)
      } catch (error) {
        throwIfAborted(signal, error)
        complete = false
      }
      signal?.throwIfAborted()

      let headOid: string | undefined
      if (headRaw !== undefined) {
        const candidate = headRaw.toString('utf8').trim()
        if (OID_RE.test(candidate)) headOid = candidate
        else complete = false
      }

      const parsedIndex: ParsedIndex =
        indexRaw === undefined ? { records: [], complete: false } : parseIndex(indexRaw)
      if (!parsedIndex.complete) complete = false
      const parsedStatus: ParsedStatus =
        statusRaw === undefined ? { records: [], complete: false } : parseStatus(statusRaw)
      if (!parsedStatus.complete) complete = false

      const indexByPath = new Map<string, IndexRecord>()
      for (const record of parsedIndex.records) indexByPath.set(record.path, record)
      const dirtyByPath = new Map<string, StatusRecord>()
      for (const record of parsedStatus.records) {
        if (record.code === '??' || record.code === '!!') continue
        if (UNMERGED_CODES.has(record.code)) complete = false
        dirtyByPath.set(record.path, record)
      }

      const tracked = new Map<string, WorktreeIndexEntry>()
      const dirty = new Map<string, WorktreeIndexEntry>()
      const untracked = new Map<string, WorktreeIndexEntry>()
      const digests = new Map<string, WorktreeFileDigest>()
      const state = {
        complete,
      }
      const addDigest = (path: string, digest: WorktreeFileDigest): WorktreeIndexEntry => {
        const entry = freezeEntry({ path, ...digest })
        digests.set(path, digest)
        return entry
      }

      for (const record of parsedIndex.records) {
        if (dirtyByPath.has(record.path)) continue
        const entry = addDigest(record.path, this.gitDigest(record.mode, record.oid))
        tracked.set(record.path, entry)
      }

      for (const record of parsedStatus.records) {
        if (record.code === '!!') continue
        signal?.throwIfAborted()
        if (record.code === '??') {
          const digest = await this.workingDigest(
            record.path,
            {
              full,
              invalidated: [...pendingInvalidations].some((path) =>
                invalidatedPathMatches(path, record.path),
              ),
              signal,
              indexRecord: undefined,
              state,
            },
            this.digestCache,
          )
          const entry = addDigest(record.path, digest)
          untracked.set(record.path, entry)
          continue
        }
        const indexRecord = indexByPath.get(record.path)
        tracked.delete(record.path)
        const digest = await this.workingDigest(
          record.path,
          {
            full,
            invalidated: [...pendingInvalidations].some((path) =>
              invalidatedPathMatches(path, record.path),
            ),
            signal,
            indexRecord,
            state,
          },
          this.digestCache,
        )
        const entry = addDigest(record.path, digest)
        dirty.set(
          record.path,
          freezeEntry({
            ...entry,
            status: record.code,
            ...(record.originalPath === undefined ? {} : { originalPath: record.originalPath }),
          }),
        )
        if (indexRecord !== undefined && digest.type !== 'missing') tracked.set(record.path, entry)
      }

      complete = complete && state.complete
      this.headOid = headOid
      this.indexRevision = indexRaw === undefined ? '' : sha256Hex(indexRaw)
      this.trackedEntries = tracked
      this.dirtyEntries = dirty
      this.untrackedEntries = untracked
      this.contentDigests = digests
      this.completeness = complete
      return this
    } catch (error) {
      for (const path of pendingInvalidations) this.invalidatedPaths.add(path)
      if (signal?.aborted === true) throw signal.reason ?? error
      throw error
    }
  }

  private async workingDigest(
    path: string,
    options: {
      readonly full: boolean
      readonly invalidated: boolean
      readonly signal?: AbortSignal
      readonly indexRecord: IndexRecord | undefined
      readonly state: { complete: boolean }
    },
    cache: Map<string, CachedDigest>,
  ): Promise<WorktreeFileDigest> {
    const { full, invalidated, signal, indexRecord, state } = options
    const absolute = resolveInside(this.root, path)
    if (absolute === undefined) {
      state.complete = false
      return missingDigest()
    }
    let info: Stats
    try {
      info = await lstat(absolute)
    } catch (error) {
      throwIfAborted(signal, error)
      if (isMissingPathError(error)) {
        const signature = 'missing'
        const cached = cache.get(path)
        if (!full && !invalidated && cached?.signature === signature) return cached.digest
        const digest = missingDigest()
        cache.set(path, { signature, digest })
        return digest
      }
      state.complete = false
      return missingDigest()
    }
    throwIfAborted(signal)
    let type: WorktreeEntryType
    let mode: string
    if (info.isSymbolicLink()) {
      type = 'symlink'
      mode = '120000'
    } else if (info.isFile()) {
      type = 'file'
      mode = fileModeFromStat((info.mode & 0o111) !== 0, indexRecord?.mode)
    } else if (info.isDirectory() && indexRecord?.mode === '160000') {
      state.complete = false
      const signature = 'gitlink-dir'
      const cached = cache.get(path)
      if (!full && !invalidated && cached?.signature === signature) return cached.digest
      const digest = freezeDigest({
        mode: '160000',
        type: 'gitlink',
        digest: `gitlink-dirty:${indexRecord.oid}`,
        blobOid: indexRecord.oid,
      })
      cache.set(path, { signature, digest })
      return digest
    } else {
      state.complete = false
      return missingDigest()
    }

    const signature = `worktree:${type}:${mode}`
    const cached = cache.get(path)
    if (!full && !invalidated && cached?.signature === signature) return cached.digest
    let digest: WorktreeFileDigest
    if (type === 'symlink') {
      digest = await hashSymlink(absolute, mode, state, signal)
    } else {
      digest = await hashRegularFile(absolute, mode, state, signal)
    }
    if (digest.digest !== 'unreadable') cache.set(path, { signature, digest })
    return digest
  }
}

async function hashRegularFile(
  absolute: string,
  mode: string,
  state: { complete: boolean },
  signal: AbortSignal | undefined,
): Promise<WorktreeFileDigest> {
  const contentHash = createHash('sha256')
  const digestHash = createHash('sha256')
  digestHash.update(`${INDEX_DIGEST_DOMAIN}\0${mode}\0file\0`)
  let size = 0
  try {
    const stream = createReadStream(absolute, signal === undefined ? undefined : { signal })
    for await (const chunk of stream) {
      throwIfAborted(signal)
      const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array)
      contentHash.update(bytes)
      digestHash.update(bytes)
      size += bytes.length
    }
  } catch (error) {
    throwIfAborted(signal, error)
    state.complete = false
    return freezeDigest({
      mode,
      type: 'file',
      digest: 'unreadable',
      size: 0,
    })
  }
  return freezeDigest({
    mode,
    type: 'file',
    digest: `sha256:${digestHash.digest('hex')}`,
    sha256: contentHash.digest('hex'),
    size,
  })
}

async function hashSymlink(
  absolute: string,
  mode: string,
  state: { complete: boolean },
  signal: AbortSignal | undefined,
): Promise<WorktreeFileDigest> {
  let target: string
  try {
    target = await readlink(absolute)
  } catch (error) {
    throwIfAborted(signal, error)
    state.complete = false
    return freezeDigest({
      mode,
      type: 'symlink',
      digest: 'unreadable',
    })
  }
  throwIfAborted(signal)
  const bytes = Buffer.from(target, 'utf8')
  const digestHash = createHash('sha256')
  digestHash.update(`${INDEX_DIGEST_DOMAIN}\0${mode}\0symlink\0`)
  digestHash.update(bytes)
  return freezeDigest({
    mode,
    type: 'symlink',
    digest: `sha256:${digestHash.digest('hex')}`,
    sha256: sha256Hex(bytes),
    size: bytes.length,
  })
}
