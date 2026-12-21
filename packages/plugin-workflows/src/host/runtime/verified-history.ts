import { createHash, createHmac, timingSafeEqual } from 'node:crypto'
import { open, readdir, realpath, stat } from 'node:fs/promises'
import { isAbsolute, join, relative, sep } from 'node:path'

/**
 * Single-flight verified run history for the background runtime.
 *
 * One read-only workspace load is shared by every concurrent consumer (sessions,
 * recovery, due, gates, retention). Run files are parsed and HMAC-verified with
 * bounded I/O; the signed cross-process snapshot is accepted only at its exact
 * listing revision and authority. Corrupt run HMACs and unreadable stores fail
 * closed and are never cached. No file is written here.
 */

export const VERIFIED_HISTORY_TASK = 'verified-history/load'

export const VERIFIED_HISTORY_OPERATIONS = [
  'definitions',
  'history',
  'full-hmac',
  'recovery',
  'trigger-seeds',
  'due',
  'git-fingerprint',
  'snapshot',
  'retention',
] as const
export type VerifiedHistoryOperation = (typeof VERIFIED_HISTORY_OPERATIONS)[number]

const RUN_VERSION = 1
const RUN_DOMAIN = 'workflows/run/v1'
const SNAPSHOT_VERSION = 1
const SNAPSHOT_DOMAIN = 'workflows/run-snapshot/v1'
const AUTHORITY_DOMAIN = 'workflows/authority/v1'
const RUN_STATUSES: ReadonlySet<string> = new Set([
  'running',
  'blocked',
  'completed',
  'failed',
  'cancelled',
  'interrupted',
])
const REVIEW_PHASE_KEYS = [
  'requestedAt',
  'admittedAt',
  'snapshotPreparedAt',
  'activationAt',
  'verdictAt',
  'coverageAt',
  'settledAt',
] as const
const HEX_SIGNATURE = /^[a-f0-9]{64}$/u
const DEFAULT_MAX_RUN_FILE_BYTES = 4 * 1024 * 1024
const DEFAULT_MAX_SNAPSHOT_BYTES = 32 * 1024 * 1024
const DEFAULT_IO_CONCURRENCY = 16
const DEFAULT_MAX_PROJECTIONS = 16
const DEFAULT_MAX_OPERATIONS = 256
const DEFAULT_MAX_IN_FLIGHT = 64
const DEFAULT_MAX_STALE_RETRIES = 3
const SCAN_PROOF_ATTEMPTS = 4
const READ_CHUNK_BYTES = 64 * 1024
const MAX_WORKER_LOADERS = 4

export type VerifiedHistoryErrorCode =
  | 'invalid-request'
  | 'queue-overflow'
  | 'unreadable-store'
  | 'file-too-large'
  | 'corrupt-hmac'
  | 'invalid-run'
  | 'stale-revision'
  | 'stale-projection'

export class VerifiedHistoryError extends Error {
  override readonly name = 'VerifiedHistoryError'
  readonly code: VerifiedHistoryErrorCode

  constructor(
    code: VerifiedHistoryErrorCode,
    message: string,
    options?: { readonly cause?: unknown },
  ) {
    super(message, options)
    this.code = code
  }
}

export type VerifiedRunStatus =
  | 'running'
  | 'blocked'
  | 'completed'
  | 'failed'
  | 'cancelled'
  | 'interrupted'

export interface VerifiedRunDefinition {
  readonly id: string
  readonly name: string
  readonly version: number
}

/** A normalized signed run. Extra persisted fields stay on the record. */
export interface VerifiedWorkflowRun {
  readonly [key: string]: unknown
  readonly v: 1
  readonly id: string
  readonly definition: VerifiedRunDefinition
  readonly status: VerifiedRunStatus
  readonly workspaceKey: string
  readonly steps: readonly unknown[]
  readonly session?: string
  readonly trigger?: string
  readonly createdAt?: number
  readonly updatedAt?: number
  readonly dedupeKey?: string
  readonly triggerKeys?: readonly string[]
  readonly reviewKey?: string
}

/** Metadata identity bound to a listing revision. */
export interface VerifiedRunFile {
  readonly id: string
  readonly size: number
  readonly mtimeMs: number
  readonly ctimeMs: number
  readonly ino: number
}

export interface VerifiedHistoryScan {
  readonly entries: readonly VerifiedRunFile[]
  /** Cheap store change marker captured with the listing. */
  readonly marker: string
}

export interface VerifiedHistoryScanOptions {
  readonly signal: AbortSignal
  readonly ioConcurrency: number
}

export interface VerifiedHistoryReadOptions {
  readonly signal: AbortSignal
  readonly maxBytes: number
}

/** Injectable read-only filesystem seam (tests wrap the Node implementation). */
export interface VerifiedHistoryReader {
  scan(workspace: string, options: VerifiedHistoryScanOptions): Promise<VerifiedHistoryScan>
  probe(workspace: string, signal: AbortSignal): Promise<string>
  readSnapshot(workspace: string, options: VerifiedHistoryReadOptions): Promise<string | undefined>
  readRun(
    workspace: string,
    entry: VerifiedRunFile,
    options: VerifiedHistoryReadOptions,
  ): Promise<string | undefined>
  statRun(workspace: string, id: string, signal: AbortSignal): Promise<VerifiedRunFile | undefined>
}

export type VerifiedHistorySource = 'snapshot' | 'full'

export interface VerifiedHistoryProjection {
  readonly workspace: string
  readonly workspaceKey: string
  readonly revision: string
  readonly authority: string
  readonly loadedAt: number
  readonly source: VerifiedHistorySource
  readonly complete: true
  readonly runs: readonly VerifiedWorkflowRun[]
  readonly byId: ReadonlyMap<string, VerifiedWorkflowRun>
  readonly bySession: ReadonlyMap<string, readonly VerifiedWorkflowRun[]>
  readonly activeRuns: readonly VerifiedWorkflowRun[]
  readonly terminalRuns: readonly VerifiedWorkflowRun[]
  readonly triggerKeys: ReadonlySet<string>
  readonly definitions: ReadonlyMap<string, VerifiedRunDefinition>
}

export interface SessionVerifiedHistoryProjection {
  readonly workspace: string
  readonly workspaceKey: string
  readonly revision: string
  readonly authority: string
  readonly loadedAt: number
  readonly source: VerifiedHistorySource
  readonly sessionId: string
  readonly runs: readonly VerifiedWorkflowRun[]
  readonly activeRuns: readonly VerifiedWorkflowRun[]
}

export type VerifiedHistoryOperationRequest =
  | {
      readonly operation: 'definitions'
      readonly workspace: string
      readonly definitionsRevision: string
    }
  | {
      readonly operation: 'history'
      readonly workspace: string
      readonly listingRevision: string
    }
  | {
      readonly operation: 'full-hmac'
      readonly workspace: string
      readonly storeRevision: string
    }
  | {
      readonly operation: 'recovery'
      readonly workspace: string
      readonly scope: string
      readonly runtimeEpoch: number
    }
  | {
      readonly operation: 'trigger-seeds'
      readonly workspace: string
      readonly scope: string
      readonly definitionsRevision: string
      readonly historyRevision: string
    }
  | {
      readonly operation: 'due'
      readonly workspace: string
      readonly scope: string
      readonly stateRevision: string
    }
  | {
      readonly operation: 'git-fingerprint'
      readonly worktree: string
      readonly generation: number
    }
  | {
      readonly operation: 'snapshot'
      readonly workspace: string
      readonly snapshotKey: string
    }
  | {
      readonly operation: 'retention'
      readonly workspace: string
      readonly retentionRevision: string
    }

export interface VerifiedHistoryOperationContext {
  readonly signal: AbortSignal
}

export interface VerifiedHistoryOperationOptions {
  readonly signal?: AbortSignal
}

export interface VerifiedHistoryLoadOptions {
  readonly signal?: AbortSignal
  /** Exact revision required by the consumer; a moved revision fails closed. */
  readonly expectedRevision?: string
}

export interface VerifiedHistoryLoaderOptions {
  /** Raw host signing key (>=16 bytes), not the derived runtime journal key. */
  readonly hmacKey: string | Buffer | Uint8Array
  readonly reader?: VerifiedHistoryReader
  readonly now?: () => number
  readonly maxRunFileBytes?: number
  readonly maxSnapshotBytes?: number
  readonly ioConcurrency?: number
  readonly maxProjections?: number
  readonly maxOperations?: number
  readonly maxInFlight?: number
  readonly maxStaleRetries?: number
}

export interface VerifiedHistoryLoaderStats {
  readonly loads: number
  readonly joins: number
  readonly scans: number
  readonly fullVerifications: number
  readonly snapshotReuses: number
  readonly cacheHits: number
  readonly staleRetries: number
  readonly operationCacheHits: number
  readonly operationJoins: number
  readonly evictions: number
  readonly invalidations: number
  readonly queueOverflows: number
  readonly activeFlights: number
  readonly cachedProjections: number
  readonly cachedOperations: number
}

/** The canonical workspace key shared with the existing run store. */
export function normalizeVerifiedWorkspace(value: string): string {
  const raw = requireNonEmpty(value, 'workspace')
  const normalized = raw.replaceAll('\\', '/').replace(/\/+$/u, '')
  if (normalized.length === 0) {
    throw new VerifiedHistoryError('invalid-request', 'workspace must name a directory')
  }
  return process.platform === 'win32' ? normalized.toLowerCase() : normalized
}

/** Same revision formula as the existing run store's listingRevision. */
export function verifiedListingRevision(entries: readonly VerifiedRunFile[]): string {
  const sorted = [...entries].sort(
    (left, right) => left.mtimeMs - right.mtimeMs || left.id.localeCompare(right.id),
  )
  const text = sorted
    .map((entry) => `${entry.id}:${entry.size}:${entry.mtimeMs}:${entry.ctimeMs}:${entry.ino}`)
    .join('\n')
  return createHash('sha256').update(text).digest('hex')
}

/** Stable operation keys: scoped by workspace and every factor that can change each result. */
export function verifiedHistoryOperationKey(request: VerifiedHistoryOperationRequest): string {
  if (!isPlainRecord(request)) {
    throw new VerifiedHistoryError('invalid-request', 'operation request must be an object')
  }
  const raw = request as unknown as Record<string, unknown>
  const operation = raw.operation
  if (
    typeof operation !== 'string' ||
    !(VERIFIED_HISTORY_OPERATIONS as readonly string[]).includes(operation)
  ) {
    throw new VerifiedHistoryError('invalid-request', 'unknown verified-history operation')
  }
  const workspace = (): string =>
    normalizeVerifiedWorkspace(requireNonEmpty(raw.workspace, 'workspace'))
  switch (operation) {
    case 'definitions':
      return JSON.stringify([
        'definitions',
        workspace(),
        requireNonEmpty(raw.definitionsRevision, 'definitionsRevision'),
      ])
    case 'history':
      return JSON.stringify([
        'history',
        workspace(),
        requireNonEmpty(raw.listingRevision, 'listingRevision'),
      ])
    case 'full-hmac':
      return JSON.stringify([
        'full-hmac',
        workspace(),
        requireNonEmpty(raw.storeRevision, 'storeRevision'),
      ])
    case 'recovery':
      return JSON.stringify([
        'recovery',
        workspace(),
        requireNonEmpty(raw.scope, 'scope'),
        requireNonNegativeInteger(raw.runtimeEpoch, 'runtimeEpoch'),
      ])
    case 'trigger-seeds':
      return JSON.stringify([
        'trigger-seeds',
        workspace(),
        requireNonEmpty(raw.scope, 'scope'),
        requireNonEmpty(raw.definitionsRevision, 'definitionsRevision'),
        requireNonEmpty(raw.historyRevision, 'historyRevision'),
      ])
    case 'due':
      return JSON.stringify([
        'due',
        workspace(),
        requireNonEmpty(raw.scope, 'scope'),
        requireNonEmpty(raw.stateRevision, 'stateRevision'),
      ])
    case 'git-fingerprint':
      return JSON.stringify([
        'git-fingerprint',
        normalizeVerifiedWorkspace(requireNonEmpty(raw.worktree, 'worktree')),
        requireNonNegativeInteger(raw.generation, 'generation'),
      ])
    case 'snapshot':
      return JSON.stringify([
        'snapshot',
        workspace(),
        requireNonEmpty(raw.snapshotKey, 'snapshotKey'),
      ])
    case 'retention':
      return JSON.stringify([
        'retention',
        workspace(),
        requireNonEmpty(raw.retentionRevision, 'retentionRevision'),
      ])
  }
  throw new VerifiedHistoryError('invalid-request', 'unknown verified-history operation')
}

export function createNodeVerifiedHistoryReader(): VerifiedHistoryReader {
  const scanWorkspace = async (
    workspace: string,
    signal: AbortSignal,
    ioConcurrency: number,
  ): Promise<VerifiedHistoryScan> => {
    const root = await realpathWorkspace(workspace, signal)
    const dir = runsDirectoryOf(root)
    for (let attempt = 0; attempt < SCAN_PROOF_ATTEMPTS; attempt += 1) {
      const before = await probeDirectory(workspace, signal)
      let names: string[]
      try {
        names = (await readdir(dir)).filter((name) => name.endsWith('.json'))
      } catch (error) {
        if (codeOf(error) === 'ENOENT') names = []
        else {
          if (signal.aborted) throw abortReason(signal)
          throw unreadableStore('the run directory is unreadable', error)
        }
      }
      throwIfAborted(signal)
      if (names.length > 0) {
        let contained: string
        try {
          contained = await realpath(dir)
        } catch (error) {
          if (signal.aborted) throw abortReason(signal)
          throw unreadableStore('the run directory is unreadable', error)
        }
        if (!isInsidePath(root, contained)) {
          throw new VerifiedHistoryError(
            'unreadable-store',
            'the run directory escapes the workspace',
          )
        }
      }
      const entries: VerifiedRunFile[] = []
      let next = 0
      const worker = async (): Promise<void> => {
        for (;;) {
          const name = names[next]
          next += 1
          if (name === undefined) return
          throwIfAborted(signal)
          try {
            const info = await stat(join(dir, name))
            entries.push({
              id: name.slice(0, -'.json'.length),
              size: info.size,
              mtimeMs: info.mtimeMs,
              ctimeMs: info.ctimeMs,
              ino: info.ino ?? 0,
            })
          } catch (error) {
            if (codeOf(error) === 'ENOENT') continue
            if (signal.aborted) throw abortReason(signal)
            throw unreadableStore('run file metadata is unreadable', error)
          }
        }
      }
      await Promise.all(
        Array.from({ length: Math.min(ioConcurrency, Math.max(names.length, 1)) }, () => worker()),
      )
      entries.sort((left, right) => left.mtimeMs - right.mtimeMs || left.id.localeCompare(right.id))
      const after = await probeDirectory(workspace, signal)
      if (before !== after) continue
      return { entries, marker: verifiedListingRevision(entries) }
    }
    throw new VerifiedHistoryError(
      'stale-revision',
      'the run store kept moving while its listing was read',
    )
  }

  return {
    async scan(workspace, { signal, ioConcurrency }) {
      return scanWorkspace(workspace, signal, ioConcurrency)
    },

    async probe(workspace, signal) {
      const scan = await scanWorkspace(workspace, signal, DEFAULT_IO_CONCURRENCY)
      return scan.marker
    },

    async readSnapshot(workspace, { signal, maxBytes }) {
      throwIfAborted(signal)
      let root: string
      try {
        root = await realpathWorkspace(workspace, signal)
      } catch {
        return undefined
      }
      const target = join(root, '.dsh', 'workflows', 'runs.verified.json')
      let resolved: string
      try {
        resolved = await realpath(target)
      } catch {
        return undefined
      }
      if (!isInsidePath(root, resolved)) return undefined
      try {
        const bytes = await readBoundedBytes(resolved, maxBytes, signal)
        if (bytes === undefined) return undefined
        return new TextDecoder('utf-8', { fatal: true }).decode(bytes)
      } catch {
        if (signal.aborted) throw abortReason(signal)
        // A corrupt or oversized snapshot is an untrusted cache miss; runs verify it.
        return undefined
      }
    },

    async readRun(workspace, entry, { signal, maxBytes }) {
      const root = await realpathWorkspace(workspace, signal)
      assertSafeRunId(entry.id)
      const target = join(runsDirectoryOf(root), `${entry.id}.json`)
      let resolved: string
      try {
        resolved = await realpath(target)
      } catch (error) {
        if (codeOf(error) === 'ENOENT') return undefined
        if (signal.aborted) throw abortReason(signal)
        throw unreadableStore('a run file is unreadable', error)
      }
      if (!isInsidePath(root, resolved)) {
        throw new VerifiedHistoryError('unreadable-store', 'a run file escapes the workspace')
      }
      const bytes = await readBoundedBytes(resolved, maxBytes, signal)
      if (bytes === undefined) return undefined
      try {
        return new TextDecoder('utf-8', { fatal: true }).decode(bytes)
      } catch (error) {
        throw new VerifiedHistoryError('invalid-run', `run file ${entry.id} is not valid UTF-8`, {
          cause: error,
        })
      }
    },

    async statRun(workspace, id, signal) {
      const root = await realpathWorkspace(workspace, signal)
      assertSafeRunId(id)
      try {
        const info = await stat(join(runsDirectoryOf(root), `${id}.json`))
        throwIfAborted(signal)
        return {
          id,
          size: info.size,
          mtimeMs: info.mtimeMs,
          ctimeMs: info.ctimeMs,
          ino: info.ino ?? 0,
        }
      } catch (error) {
        if (error instanceof VerifiedHistoryError) throw error
        if (codeOf(error) === 'ENOENT') return undefined
        if (signal.aborted) throw abortReason(signal)
        throw unreadableStore('a run file could not be rechecked', error)
      }
    },
  }
}

interface CachedProjection {
  readonly projection: VerifiedHistoryProjection
  readonly revision: string
  marker: string
}

interface WorkspaceFlight {
  readonly workspaceKey: string
  readonly controller: AbortController
  readonly promise: Promise<VerifiedHistoryProjection>
}

interface OperationCacheEntry {
  readonly workspaceKey: string
  readonly value: unknown
}

interface OperationFlight {
  readonly workspaceKey: string
  readonly controller: AbortController
  readonly promise: Promise<unknown>
}

interface MutableStats {
  loads: number
  joins: number
  scans: number
  fullVerifications: number
  snapshotReuses: number
  cacheHits: number
  staleRetries: number
  operationCacheHits: number
  operationJoins: number
  evictions: number
  invalidations: number
  queueOverflows: number
}

export class VerifiedHistoryLoader {
  private readonly hmacKey: Buffer
  private readonly authority: string
  private readonly reader: VerifiedHistoryReader
  private readonly now: () => number
  private readonly maxRunFileBytes: number
  private readonly maxSnapshotBytes: number
  private readonly ioConcurrency: number
  private readonly maxProjections: number
  private readonly maxOperations: number
  private readonly maxInFlight: number
  private readonly maxStaleRetries: number
  private readonly projections = new Map<string, CachedProjection>()
  private readonly workspaceFlights = new Map<string, WorkspaceFlight>()
  private readonly operations = new Map<string, OperationCacheEntry>()
  private readonly operationFlights = new Map<string, OperationFlight>()
  private activeWork = 0
  private readonly counters: MutableStats = {
    loads: 0,
    joins: 0,
    scans: 0,
    fullVerifications: 0,
    snapshotReuses: 0,
    cacheHits: 0,
    staleRetries: 0,
    operationCacheHits: 0,
    operationJoins: 0,
    evictions: 0,
    invalidations: 0,
    queueOverflows: 0,
  }

  constructor(options: VerifiedHistoryLoaderOptions) {
    if (!isPlainRecord(options)) {
      throw new TypeError('verified history loader options must be an object')
    }
    const key =
      typeof options.hmacKey === 'string'
        ? Buffer.from(options.hmacKey, 'utf8')
        : Buffer.from(options.hmacKey)
    if (key.length < 16) {
      throw new TypeError('verified history HMAC key must be at least 16 bytes')
    }
    this.hmacKey = key
    this.authority = signHmac(this.hmacKey, AUTHORITY_DOMAIN, 'host')
    this.reader = options.reader ?? createNodeVerifiedHistoryReader()
    if (typeof options.now !== 'undefined' && typeof options.now !== 'function') {
      throw new TypeError('now must be a function')
    }
    this.now = options.now ?? Date.now
    this.maxRunFileBytes = positiveInteger(
      options.maxRunFileBytes,
      DEFAULT_MAX_RUN_FILE_BYTES,
      'maxRunFileBytes',
    )
    this.maxSnapshotBytes = positiveInteger(
      options.maxSnapshotBytes,
      DEFAULT_MAX_SNAPSHOT_BYTES,
      'maxSnapshotBytes',
    )
    this.ioConcurrency = positiveInteger(
      options.ioConcurrency,
      DEFAULT_IO_CONCURRENCY,
      'ioConcurrency',
    )
    this.maxProjections = positiveInteger(
      options.maxProjections,
      DEFAULT_MAX_PROJECTIONS,
      'maxProjections',
    )
    this.maxOperations = positiveInteger(
      options.maxOperations,
      DEFAULT_MAX_OPERATIONS,
      'maxOperations',
    )
    this.maxInFlight = positiveInteger(options.maxInFlight, DEFAULT_MAX_IN_FLIGHT, 'maxInFlight')
    this.maxStaleRetries = positiveInteger(
      options.maxStaleRetries,
      DEFAULT_MAX_STALE_RETRIES,
      'maxStaleRetries',
    )
  }

  /** Load (or join) the one verified projection for the workspace's current revision. */
  async load(
    workspace: string,
    options: VerifiedHistoryLoadOptions = {},
  ): Promise<VerifiedHistoryProjection> {
    const workspaceKey = normalizeVerifiedWorkspace(workspace)
    if (options.expectedRevision !== undefined) {
      requireNonEmpty(options.expectedRevision, 'expectedRevision')
    }
    throwIfAborted(options.signal)
    this.counters.loads += 1

    const existing = this.workspaceFlights.get(workspaceKey)
    if (existing !== undefined) {
      this.counters.joins += 1
      const projection = await withCallerSignal(existing.promise, options.signal)
      return this.validateLoadedProjection(projection, options.expectedRevision)
    }

    if (this.activeWork >= this.maxInFlight) {
      this.counters.queueOverflows += 1
      throw new VerifiedHistoryError(
        'queue-overflow',
        'verified history work queue is at its bound',
      )
    }

    const controller = new AbortController()
    const work = Promise.resolve()
      .then(() => this.refreshWorkspace(workspaceKey, controller.signal))
      .finally(() => {
        this.activeWork -= 1
      })
    const promise = raceWithAbort(work, controller.signal)
    const flight: WorkspaceFlight = { workspaceKey, controller, promise }
    this.workspaceFlights.set(workspaceKey, flight)
    this.activeWork += 1
    const cleanup = (): void => {
      if (this.workspaceFlights.get(workspaceKey) === flight) {
        this.workspaceFlights.delete(workspaceKey)
      }
    }
    void promise.then(cleanup, cleanup)

    const projection = await withCallerSignal(promise, options.signal)
    return this.validateLoadedProjection(projection, options.expectedRevision)
  }

  /** Derive one session's slice from the shared projection without another scan. */
  async loadSession(
    workspace: string,
    sessionId: string,
    options: VerifiedHistoryLoadOptions = {},
  ): Promise<SessionVerifiedHistoryProjection> {
    const id = requireNonEmpty(sessionId, 'sessionId')
    const projection = await this.load(workspace, options)
    this.acceptProjection(projection, options.expectedRevision)
    const runs = projection.bySession.get(id) ?? EMPTY_RUN_LIST
    return Object.freeze({
      workspace: projection.workspace,
      workspaceKey: projection.workspaceKey,
      revision: projection.revision,
      authority: projection.authority,
      loadedAt: projection.loadedAt,
      source: projection.source,
      sessionId: id,
      runs,
      activeRuns: Object.freeze(runs.filter(isActiveRun)),
    })
  }

  /** True only while this exact projection is still the cached current result. */
  isProjectionCurrent(projection: VerifiedHistoryProjection): boolean {
    if (typeof projection !== 'object' || projection === null) return false
    let workspaceKey: string
    try {
      workspaceKey = normalizeVerifiedWorkspace(projection.workspaceKey)
    } catch {
      return false
    }
    const cached = this.projections.get(workspaceKey)
    return (
      cached !== undefined &&
      cached.projection === projection &&
      cached.revision === projection.revision &&
      projection.authority === this.authority
    )
  }

  /** Refuse a projection that was invalidated, evicted, or superseded. */
  acceptProjection(
    projection: VerifiedHistoryProjection,
    expectedRevision?: string,
  ): VerifiedHistoryProjection {
    if (expectedRevision !== undefined) {
      requireNonEmpty(expectedRevision, 'expectedRevision')
    }
    if (!this.isProjectionCurrent(projection)) {
      throw new VerifiedHistoryError(
        'stale-projection',
        'the verified history projection is not current for its workspace',
      )
    }
    if (expectedRevision !== undefined && projection.revision !== expectedRevision) {
      throw new VerifiedHistoryError(
        'stale-revision',
        'the verified history revision does not match the expected revision',
      )
    }
    return projection
  }

  /**
   * Keyed single-flight with a bounded LRU result cache for derived operations.
   * Rejects new keys once the in-flight bound is reached; joins stay allowed.
   */
  async operation<T>(
    request: VerifiedHistoryOperationRequest,
    work: (context: VerifiedHistoryOperationContext) => T | Promise<T>,
    options: VerifiedHistoryOperationOptions = {},
  ): Promise<T> {
    if (typeof work !== 'function') {
      throw new VerifiedHistoryError('invalid-request', 'operation work must be a function')
    }
    const key = verifiedHistoryOperationKey(request)
    const workspaceKey = operationWorkspaceKey(request)
    throwIfAborted(options.signal)

    const cached = this.operations.get(key)
    if (cached !== undefined) {
      this.operations.delete(key)
      this.operations.set(key, cached)
      this.counters.operationCacheHits += 1
      return cached.value as T
    }

    const existing = this.operationFlights.get(key)
    if (existing !== undefined) {
      this.counters.joins += 1
      this.counters.operationJoins += 1
      return (await withCallerSignal(existing.promise, options.signal)) as T
    }

    if (this.activeWork >= this.maxInFlight) {
      this.counters.queueOverflows += 1
      throw new VerifiedHistoryError(
        'queue-overflow',
        'verified history work queue is at its bound',
      )
    }

    const controller = new AbortController()
    const workPromise = Promise.resolve()
      .then(() => work({ signal: controller.signal }))
      .then((value) => {
        if (controller.signal.aborted) throw abortReason(controller.signal)
        this.cacheOperation(key, workspaceKey, value)
        return value
      })
      .finally(() => {
        this.activeWork -= 1
      })
    const promise = raceWithAbort(workPromise, controller.signal)
    const flight: OperationFlight = { workspaceKey, controller, promise }
    this.operationFlights.set(key, flight)
    this.activeWork += 1
    const cleanup = (): void => {
      if (this.operationFlights.get(key) === flight) this.operationFlights.delete(key)
    }
    void promise.then(cleanup, cleanup)

    return (await withCallerSignal(promise, options.signal)) as T
  }

  /** Drop cache and abort in-flight work for one workspace after a mutation. */
  invalidate(workspace: string): boolean {
    const workspaceKey = normalizeVerifiedWorkspace(workspace)
    const reason = new VerifiedHistoryError(
      'stale-revision',
      'the workspace revision was invalidated',
    )
    let removed = false
    if (this.projections.delete(workspaceKey)) removed = true
    const flight = this.workspaceFlights.get(workspaceKey)
    if (flight !== undefined) {
      this.workspaceFlights.delete(workspaceKey)
      flight.controller.abort(reason)
      removed = true
    }
    for (const [key, pending] of [...this.operationFlights]) {
      if (pending.workspaceKey !== workspaceKey) continue
      this.operationFlights.delete(key)
      pending.controller.abort(reason)
      removed = true
    }
    for (const [key, entry] of [...this.operations]) {
      if (entry.workspaceKey !== workspaceKey) continue
      this.operations.delete(key)
      removed = true
    }
    if (removed) this.counters.invalidations += 1
    return removed
  }

  stats(): VerifiedHistoryLoaderStats {
    return Object.freeze({
      ...this.counters,
      activeFlights: this.activeWork,
      cachedProjections: this.projections.size,
      cachedOperations: this.operations.size,
    })
  }

  private validateLoadedProjection(
    projection: VerifiedHistoryProjection,
    expectedRevision: string | undefined,
  ): VerifiedHistoryProjection {
    if (expectedRevision !== undefined && projection.revision !== expectedRevision) {
      throw new VerifiedHistoryError(
        'stale-revision',
        'the verified history revision does not match the expected revision',
      )
    }
    return this.acceptProjection(projection)
  }

  private async refreshWorkspace(
    workspaceKey: string,
    signal: AbortSignal,
  ): Promise<VerifiedHistoryProjection> {
    let lastStale: VerifiedHistoryError | undefined
    for (let attempt = 0; attempt < this.maxStaleRetries; attempt += 1) {
      throwIfAborted(signal)
      const cached = this.projections.get(workspaceKey)
      if (cached !== undefined) {
        const marker = await this.reader.probe(workspaceKey, signal)
        throwIfAborted(signal)
        if (marker === cached.marker) {
          this.touchProjection(workspaceKey, cached)
          this.counters.cacheHits += 1
          return cached.projection
        }
      }

      this.counters.scans += 1
      const scan = await this.reader.scan(workspaceKey, {
        signal,
        ioConcurrency: this.ioConcurrency,
      })
      throwIfAborted(signal)
      const revision = verifiedListingRevision(scan.entries)
      const known = this.projections.get(workspaceKey)
      if (known !== undefined && known.revision === revision) {
        known.marker = scan.marker
        this.touchProjection(workspaceKey, known)
        this.counters.cacheHits += 1
        return known.projection
      }

      const snapshotText = await this.reader.readSnapshot(workspaceKey, {
        signal,
        maxBytes: this.maxSnapshotBytes,
      })
      throwIfAborted(signal)
      const snapshotRuns =
        snapshotText === undefined
          ? undefined
          : this.verifySnapshot(workspaceKey, revision, snapshotText)
      let projection: VerifiedHistoryProjection
      if (snapshotRuns !== undefined) {
        this.counters.snapshotReuses += 1
        projection = this.buildProjection(workspaceKey, revision, snapshotRuns, 'snapshot')
      } else {
        this.counters.fullVerifications += 1
        let runs: readonly VerifiedWorkflowRun[]
        try {
          runs = await this.verifyRuns(workspaceKey, scan.entries, signal)
        } catch (error) {
          if (signal.aborted) throw abortReason(signal)
          if (error instanceof VerifiedHistoryError && error.code === 'stale-revision') {
            this.counters.staleRetries += 1
            lastStale = error
            continue
          }
          throw error
        }
        projection = this.buildProjection(workspaceKey, revision, runs, 'full')
      }
      throwIfAborted(signal)

      const marker = await this.reader.probe(workspaceKey, signal)
      throwIfAborted(signal)
      if (marker !== scan.marker) {
        this.counters.staleRetries += 1
        lastStale = new VerifiedHistoryError(
          'stale-revision',
          'the run store changed while its history was verified',
        )
        continue
      }

      this.commitProjection(workspaceKey, {
        projection,
        revision: projection.revision,
        marker,
      })
      return projection
    }
    throw (
      lastStale ??
      new VerifiedHistoryError('stale-revision', 'the run store kept moving while it was verified')
    )
  }

  private async verifyRuns(
    workspaceKey: string,
    entries: readonly VerifiedRunFile[],
    signal: AbortSignal,
  ): Promise<readonly VerifiedWorkflowRun[]> {
    if (entries.length === 0) return EMPTY_RUN_LIST
    const local = new AbortController()
    const onAbort = (): void => {
      local.abort(abortReason(signal))
    }
    if (signal.aborted) throw abortReason(signal)
    signal.addEventListener('abort', onAbort, { once: true })
    try {
      const results: Array<VerifiedWorkflowRun | undefined> = new Array(entries.length)
      let failure: unknown
      let next = 0
      const worker = async (): Promise<void> => {
        for (;;) {
          if (failure !== undefined || local.signal.aborted) return
          const index = next
          next += 1
          const entry = entries[index]
          if (entry === undefined) return
          try {
            throwIfAborted(local.signal)
            assertSafeRunId(entry.id)
            const text = await this.reader.readRun(workspaceKey, entry, {
              signal: local.signal,
              maxBytes: this.maxRunFileBytes,
            })
            throwIfAborted(local.signal)
            if (text === undefined) {
              throw new VerifiedHistoryError(
                'stale-revision',
                `run ${entry.id} disappeared during verification`,
              )
            }
            const after = await this.reader.statRun(workspaceKey, entry.id, local.signal)
            throwIfAborted(local.signal)
            if (after === undefined || !sameRunIdentity(entry, after)) {
              throw new VerifiedHistoryError(
                'stale-revision',
                `run ${entry.id} changed during verification`,
              )
            }
            results[index] = this.verifyRun(workspaceKey, entry.id, text)
          } catch (error) {
            if (failure === undefined) {
              failure = error
              local.abort(error)
            }
            return
          }
        }
      }
      await Promise.all(
        Array.from({ length: Math.min(this.ioConcurrency, entries.length) }, () => worker()),
      )
      if (failure !== undefined) {
        if (failure instanceof VerifiedHistoryError) throw failure
        throw new VerifiedHistoryError('unreadable-store', errorMessage(failure), {
          cause: failure,
        })
      }
      throwIfAborted(local.signal)
      const runs = results.filter((run): run is VerifiedWorkflowRun => run !== undefined)
      runs.sort(
        (left, right) =>
          (typeof left.createdAt === 'number' ? left.createdAt : 0) -
            (typeof right.createdAt === 'number' ? right.createdAt : 0) ||
          left.id.localeCompare(right.id),
      )
      return Object.freeze(runs)
    } finally {
      signal.removeEventListener('abort', onAbort)
    }
  }

  private verifyRun(workspaceKey: string, entryId: string, text: string): VerifiedWorkflowRun {
    let parsed: unknown
    try {
      parsed = JSON.parse(text) as unknown
    } catch (error) {
      throw new VerifiedHistoryError('invalid-run', `run ${entryId} is not valid JSON`, {
        cause: error,
      })
    }
    if (!isPlainRecord(parsed)) {
      throw new VerifiedHistoryError('invalid-run', `run ${entryId} is not an object`)
    }
    const { signature, ...rest } = parsed
    if (!verifyHmac(this.hmacKey, RUN_DOMAIN, rest, signature)) {
      throw new VerifiedHistoryError(
        'corrupt-hmac',
        `run ${entryId} does not carry a valid host signature`,
      )
    }
    if (rest.v !== RUN_VERSION || rest.id !== entryId) {
      throw new VerifiedHistoryError('invalid-run', `run ${entryId} has an invalid identity`)
    }
    if (
      typeof rest.workspaceKey !== 'string' ||
      !sameWorkspaceBinding(rest.workspaceKey, workspaceKey)
    ) {
      throw new VerifiedHistoryError(
        'invalid-run',
        `run ${entryId} belongs to a different workspace`,
      )
    }
    return normalizeVerifiedRun(rest, entryId)
  }

  private verifySnapshot(
    workspaceKey: string,
    revision: string,
    text: string,
  ): readonly VerifiedWorkflowRun[] | undefined {
    let parsed: unknown
    try {
      parsed = JSON.parse(text) as unknown
    } catch {
      return undefined
    }
    if (!isPlainRecord(parsed)) return undefined
    const { signature, ...rest } = parsed
    if (!verifyHmac(this.hmacKey, SNAPSHOT_DOMAIN, rest, signature)) return undefined
    if (
      rest.v !== SNAPSHOT_VERSION ||
      rest.authority !== this.authority ||
      typeof rest.workspaceKey !== 'string' ||
      typeof rest.revision !== 'string' ||
      rest.revision !== revision ||
      rest.complete !== true ||
      !Array.isArray(rest.runs) ||
      !sameWorkspaceBinding(rest.workspaceKey, workspaceKey)
    ) {
      return undefined
    }
    const runs: VerifiedWorkflowRun[] = []
    const seen = new Set<string>()
    for (const value of rest.runs) {
      if (!isPlainRecord(value)) return undefined
      if (
        typeof value.workspaceKey !== 'string' ||
        !sameWorkspaceBinding(value.workspaceKey, workspaceKey)
      ) {
        return undefined
      }
      let run: VerifiedWorkflowRun
      try {
        run = normalizeVerifiedRun(value, typeof value.id === 'string' ? value.id : 'snapshot')
      } catch {
        return undefined
      }
      if (seen.has(run.id)) return undefined
      seen.add(run.id)
      runs.push(run)
    }
    runs.sort(
      (left, right) =>
        (typeof left.createdAt === 'number' ? left.createdAt : 0) -
          (typeof right.createdAt === 'number' ? right.createdAt : 0) ||
        left.id.localeCompare(right.id),
    )
    return Object.freeze(runs)
  }

  private buildProjection(
    workspaceKey: string,
    revision: string,
    runs: readonly VerifiedWorkflowRun[],
    source: VerifiedHistorySource,
  ): VerifiedHistoryProjection {
    const loadedAt = this.now()
    if (typeof loadedAt !== 'number' || !Number.isFinite(loadedAt)) {
      throw new TypeError('now() must return a finite number')
    }
    const byId = new Map<string, VerifiedWorkflowRun>()
    const sessions = new Map<string, VerifiedWorkflowRun[]>()
    const activeRuns: VerifiedWorkflowRun[] = []
    const terminalRuns: VerifiedWorkflowRun[] = []
    const triggerKeys = new Set<string>()
    const definitions = new Map<string, VerifiedRunDefinition>()
    for (const run of runs) {
      byId.set(run.id, run)
      if (typeof run.session === 'string' && run.session !== '') {
        const bucket = sessions.get(run.session)
        if (bucket === undefined) sessions.set(run.session, [run])
        else bucket.push(run)
      }
      if (isActiveRun(run)) activeRuns.push(run)
      else terminalRuns.push(run)
      if (typeof run.dedupeKey === 'string' && run.dedupeKey !== '') {
        triggerKeys.add(run.dedupeKey)
      }
      if (Array.isArray(run.triggerKeys)) {
        for (const key of run.triggerKeys) {
          if (typeof key === 'string' && key !== '') triggerKeys.add(key)
        }
      }
      definitions.set(run.definition.id, run.definition)
    }
    const bySession = new Map<string, readonly VerifiedWorkflowRun[]>()
    for (const [sessionId, bucket] of sessions) {
      bySession.set(sessionId, Object.freeze(bucket))
    }
    return Object.freeze({
      workspace: workspaceKey,
      workspaceKey,
      revision,
      authority: this.authority,
      loadedAt,
      source,
      complete: true as const,
      runs,
      byId,
      bySession,
      activeRuns: Object.freeze(activeRuns),
      terminalRuns: Object.freeze(terminalRuns),
      triggerKeys,
      definitions,
    })
  }

  private cacheOperation(key: string, workspaceKey: string, value: unknown): void {
    if (this.operations.has(key)) this.operations.delete(key)
    this.operations.set(key, { workspaceKey, value })
    while (this.operations.size > this.maxOperations) {
      const oldest = this.operations.keys().next().value
      if (oldest === undefined) break
      this.operations.delete(oldest)
      this.counters.evictions += 1
    }
  }

  private commitProjection(workspaceKey: string, cached: CachedProjection): void {
    if (this.projections.has(workspaceKey)) this.projections.delete(workspaceKey)
    this.projections.set(workspaceKey, cached)
    while (this.projections.size > this.maxProjections) {
      const oldest = this.projections.keys().next().value
      if (oldest === undefined) break
      this.projections.delete(oldest)
      this.counters.evictions += 1
    }
  }

  private touchProjection(workspaceKey: string, cached: CachedProjection): void {
    this.projections.delete(workspaceKey)
    this.projections.set(workspaceKey, cached)
  }
}

export interface VerifiedHistoryTaskPayload {
  readonly workspace: string
  readonly hmacKeyHex: string
  readonly sessionId?: string
  readonly expectedRevision?: string
  readonly maxRunFileBytes?: number
  readonly maxSnapshotBytes?: number
  readonly ioConcurrency?: number
  readonly maxProjections?: number
  readonly maxOperations?: number
  readonly maxInFlight?: number
  readonly maxStaleRetries?: number
}

export interface VerifiedHistoryTaskResult {
  readonly workspace: string
  readonly workspaceKey: string
  readonly revision: string
  readonly authority: string
  readonly loadedAt: number
  readonly source: VerifiedHistorySource
  readonly complete: true
  readonly sessionId?: string
  readonly runs: readonly VerifiedWorkflowRun[]
  readonly activeRuns: readonly VerifiedWorkflowRun[]
}

const workerLoaders = new Map<string, VerifiedHistoryLoader>()

/**
 * Serializable worker-task adapter for `executeHeavyTask`/`worker-entry`.
 * The worker-local loader registry coalesces repeated tasks for the same key
 * and limits; one loader instance per coordinator is still required to share a
 * flight across different workers/threads.
 */
export async function executeVerifiedHistoryTask(
  payload: unknown,
  signal?: AbortSignal,
): Promise<VerifiedHistoryTaskResult> {
  if (!isPlainRecord(payload)) {
    throw new TypeError(`${VERIFIED_HISTORY_TASK} payload must be an object`)
  }
  const workspace = requireTaskString(payload.workspace, 'workspace')
  const keyHex = requireTaskHmacKeyHex(payload.hmacKeyHex)
  const sessionId =
    payload.sessionId === undefined ? undefined : requireTaskString(payload.sessionId, 'sessionId')
  const expectedRevision =
    payload.expectedRevision === undefined
      ? undefined
      : requireTaskString(payload.expectedRevision, 'expectedRevision')
  const maxRunFileBytes = optionalTaskPositiveInteger(payload.maxRunFileBytes, 'maxRunFileBytes')
  const maxSnapshotBytes = optionalTaskPositiveInteger(payload.maxSnapshotBytes, 'maxSnapshotBytes')
  const ioConcurrency = optionalTaskPositiveInteger(payload.ioConcurrency, 'ioConcurrency')
  const maxProjections = optionalTaskPositiveInteger(payload.maxProjections, 'maxProjections')
  const maxOperations = optionalTaskPositiveInteger(payload.maxOperations, 'maxOperations')
  const maxInFlight = optionalTaskPositiveInteger(payload.maxInFlight, 'maxInFlight')
  const maxStaleRetries = optionalTaskPositiveInteger(payload.maxStaleRetries, 'maxStaleRetries')
  const limits = {
    ...(maxRunFileBytes === undefined ? {} : { maxRunFileBytes }),
    ...(maxSnapshotBytes === undefined ? {} : { maxSnapshotBytes }),
    ...(ioConcurrency === undefined ? {} : { ioConcurrency }),
    ...(maxProjections === undefined ? {} : { maxProjections }),
    ...(maxOperations === undefined ? {} : { maxOperations }),
    ...(maxInFlight === undefined ? {} : { maxInFlight }),
    ...(maxStaleRetries === undefined ? {} : { maxStaleRetries }),
  }
  const fingerprint = createHash('sha256')
    .update(JSON.stringify([keyHex.toLowerCase(), limits]))
    .digest('hex')
  let loader = workerLoaders.get(fingerprint)
  if (loader === undefined) {
    loader = new VerifiedHistoryLoader({
      hmacKey: Buffer.from(keyHex, 'hex'),
      ...limits,
    })
    workerLoaders.set(fingerprint, loader)
    while (workerLoaders.size > MAX_WORKER_LOADERS) {
      const oldest = workerLoaders.keys().next().value
      if (oldest === undefined) break
      workerLoaders.delete(oldest)
    }
  } else {
    workerLoaders.delete(fingerprint)
    workerLoaders.set(fingerprint, loader)
  }
  const loadOptions: VerifiedHistoryLoadOptions = {
    ...(expectedRevision === undefined ? {} : { expectedRevision }),
    ...(signal === undefined ? {} : { signal }),
  }
  if (sessionId !== undefined) {
    const session = await loader.loadSession(workspace, sessionId, loadOptions)
    return {
      workspace: session.workspace,
      workspaceKey: session.workspaceKey,
      revision: session.revision,
      authority: session.authority,
      loadedAt: session.loadedAt,
      source: session.source,
      complete: true,
      sessionId: session.sessionId,
      runs: session.runs,
      activeRuns: session.activeRuns,
    }
  }
  const projection = await loader.load(workspace, loadOptions)
  return {
    workspace: projection.workspace,
    workspaceKey: projection.workspaceKey,
    revision: projection.revision,
    authority: projection.authority,
    loadedAt: projection.loadedAt,
    source: projection.source,
    complete: true,
    runs: projection.runs,
    activeRuns: projection.activeRuns,
  }
}

const EMPTY_RUN_LIST: readonly VerifiedWorkflowRun[] = Object.freeze([])

function isActiveRun(run: VerifiedWorkflowRun): boolean {
  return run.status === 'running' || run.status === 'blocked' || run.status === 'interrupted'
}

function operationWorkspaceKey(request: VerifiedHistoryOperationRequest): string {
  const raw = request as unknown as Record<string, unknown>
  if (raw.operation === 'git-fingerprint') {
    return normalizeVerifiedWorkspace(requireNonEmpty(raw.worktree, 'worktree'))
  }
  return normalizeVerifiedWorkspace(requireNonEmpty(raw.workspace, 'workspace'))
}

function normalizeVerifiedRun(
  record: Record<string, unknown>,
  entryId: string,
): VerifiedWorkflowRun {
  const rawSteps = record.steps
  if (
    record.v !== RUN_VERSION ||
    typeof record.id !== 'string' ||
    record.id !== entryId ||
    typeof record.status !== 'string' ||
    !RUN_STATUSES.has(record.status) ||
    !Array.isArray(rawSteps)
  ) {
    throw new VerifiedHistoryError('invalid-run', `run ${entryId} has an invalid shape`)
  }
  const definition = record.definition
  if (
    typeof definition !== 'string' &&
    !(isPlainRecord(definition) && typeof definition.id === 'string')
  ) {
    throw new VerifiedHistoryError('invalid-run', `run ${entryId} has an invalid definition`)
  }
  const definitionName = record.definitionName
  const definitionVersion = record.definitionVersion
  const { definitionName: _name, definitionVersion: _version, ...rest } = record
  const normalizedDefinition: VerifiedRunDefinition =
    typeof definition === 'string'
      ? {
          id: definition,
          name:
            typeof definitionName === 'string' && definitionName !== ''
              ? definitionName
              : definition,
          version: typeof definitionVersion === 'number' ? definitionVersion : 0,
        }
      : {
          id: definition.id as string,
          name:
            typeof definition.name === 'string' && definition.name !== ''
              ? definition.name
              : (definition.id as string),
          version: typeof definition.version === 'number' ? definition.version : 0,
        }
  const steps = rawSteps.map((step) => {
    if (!isPlainRecord(step)) return step
    const { phases, ...base } = step
    const cleanPhases = sanitizePhases(phases)
    return cleanPhases === undefined ? base : { ...base, phases: cleanPhases }
  })
  return Object.freeze({
    ...rest,
    steps,
    definition: normalizedDefinition,
  } as unknown as VerifiedWorkflowRun)
}

function sanitizePhases(value: unknown): Readonly<Record<string, number>> | undefined {
  if (!isPlainRecord(value)) return undefined
  const clean: Record<string, number> = {}
  for (const key of REVIEW_PHASE_KEYS) {
    const at = value[key]
    if (typeof at === 'number' && Number.isFinite(at) && at >= 0) clean[key] = at
  }
  return Object.keys(clean).length === 0 ? undefined : clean
}

function sameRunIdentity(left: VerifiedRunFile, right: VerifiedRunFile): boolean {
  return (
    left.id === right.id &&
    left.size === right.size &&
    left.mtimeMs === right.mtimeMs &&
    left.ctimeMs === right.ctimeMs &&
    left.ino === right.ino
  )
}

function sameWorkspaceBinding(left: string, right: string): boolean {
  const normalize = (value: string): string => {
    const normalized = value.replaceAll('\\', '/').replace(/\/+$/u, '')
    return process.platform === 'win32' ? normalized.toLowerCase() : normalized
  }
  return normalize(left) === normalize(right)
}

function runsDirectoryOf(root: string): string {
  return join(root, '.dsh', 'workflows', 'runs')
}

function isInsidePath(root: string, target: string): boolean {
  const rel = relative(root, target)
  if (rel === '') return true
  const comparable = process.platform === 'win32' ? rel.toLowerCase() : rel
  return comparable !== '..' && !comparable.startsWith(`..${sep}`) && !isAbsolute(rel)
}

function assertSafeRunId(id: string): void {
  if (
    typeof id !== 'string' ||
    id.length === 0 ||
    id === '.' ||
    id === '..' ||
    id.includes('/') ||
    id.includes('\\') ||
    id.includes('\0')
  ) {
    throw new VerifiedHistoryError('invalid-request', 'run file id is unsafe')
  }
}

async function realpathWorkspace(workspace: string, signal: AbortSignal): Promise<string> {
  throwIfAborted(signal)
  try {
    const root = await realpath(workspace)
    throwIfAborted(signal)
    return root
  } catch (error) {
    if (signal.aborted) throw abortReason(signal)
    throw unreadableStore(`workspace "${workspace}" is unreadable`, error)
  }
}

async function probeDirectory(workspace: string, signal: AbortSignal): Promise<string> {
  throwIfAborted(signal)
  try {
    const info = await stat(join(workspace, '.dsh', 'workflows', 'runs'))
    throwIfAborted(signal)
    return `${info.ino ?? 0}:${info.mtimeMs}`
  } catch (error) {
    if (error instanceof VerifiedHistoryError) throw error
    if (signal.aborted) throw abortReason(signal)
    if (codeOf(error) === 'ENOENT') return 'absent'
    throw unreadableStore('the run directory is unreadable', error)
  }
}

async function readBoundedBytes(
  path: string,
  maxBytes: number,
  signal: AbortSignal,
): Promise<Buffer | undefined> {
  throwIfAborted(signal)
  let handle: Awaited<ReturnType<typeof open>>
  try {
    handle = await open(path, 'r')
  } catch (error) {
    if (codeOf(error) === 'ENOENT') return undefined
    if (signal.aborted) throw abortReason(signal)
    throw unreadableStore('a store file is unreadable', error)
  }
  try {
    throwIfAborted(signal)
    const info = await handle.stat()
    if (info.size > maxBytes) {
      throw new VerifiedHistoryError(
        'file-too-large',
        `store file exceeds the ${maxBytes}-byte read bound`,
      )
    }
    const chunks: Buffer[] = []
    let total = 0
    while (total <= maxBytes) {
      throwIfAborted(signal)
      const remaining = maxBytes + 1 - total
      const chunk = Buffer.allocUnsafe(Math.min(READ_CHUNK_BYTES, remaining))
      const { bytesRead } = await handle.read(chunk, 0, chunk.length, null)
      if (bytesRead === 0) break
      total += bytesRead
      if (total > maxBytes) {
        throw new VerifiedHistoryError(
          'file-too-large',
          `store file exceeds the ${maxBytes}-byte read bound`,
        )
      }
      chunks.push(chunk.subarray(0, bytesRead))
    }
    return Buffer.concat(chunks, total)
  } catch (error) {
    if (error instanceof VerifiedHistoryError) throw error
    if (signal.aborted) throw abortReason(signal)
    throw unreadableStore('a store file is unreadable', error)
  } finally {
    await handle.close().catch(() => undefined)
  }
}

function unreadableStore(message: string, cause: unknown): VerifiedHistoryError {
  if (cause instanceof VerifiedHistoryError) return cause
  return new VerifiedHistoryError('unreadable-store', `${message}: ${errorMessage(cause)}`, {
    cause,
  })
}

function codeOf(error: unknown): string | undefined {
  return (error as NodeJS.ErrnoException | undefined)?.code
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function abortReason(signal: AbortSignal): Error {
  const reason: unknown = signal.reason
  if (reason instanceof Error) return reason
  const error = new Error('The operation was aborted')
  error.name = 'AbortError'
  return error
}

function throwIfAborted(signal: AbortSignal | undefined): void {
  if (signal?.aborted === true) throw abortReason(signal)
}

function raceWithAbort<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(abortReason(signal))
  return new Promise<T>((resolve, reject) => {
    let done = false
    const onAbort = (): void => {
      if (done) return
      done = true
      reject(abortReason(signal))
    }
    signal.addEventListener('abort', onAbort, { once: true })
    promise.then(
      (value) => {
        if (done) return
        done = true
        signal.removeEventListener('abort', onAbort)
        resolve(value)
      },
      (error: unknown) => {
        if (done) return
        done = true
        signal.removeEventListener('abort', onAbort)
        reject(error)
      },
    )
  })
}

function withCallerSignal<T>(promise: Promise<T>, signal: AbortSignal | undefined): Promise<T> {
  if (signal === undefined) return promise
  if (signal.aborted) return Promise.reject(abortReason(signal))
  return new Promise<T>((resolve, reject) => {
    let done = false
    const onAbort = (): void => {
      if (done) return
      done = true
      reject(abortReason(signal))
    }
    signal.addEventListener('abort', onAbort, { once: true })
    promise.then(
      (value) => {
        if (done) return
        done = true
        signal.removeEventListener('abort', onAbort)
        resolve(value)
      },
      (error: unknown) => {
        if (done) return
        done = true
        signal.removeEventListener('abort', onAbort)
        reject(error)
      },
    )
  })
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function requireNonEmpty(value: unknown, name: string): string {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new VerifiedHistoryError('invalid-request', `${name} must be a non-empty string`)
  }
  return value
}

function requireNonNegativeInteger(value: unknown, name: string): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
    throw new VerifiedHistoryError('invalid-request', `${name} must be a non-negative safe integer`)
  }
  return value
}

function positiveInteger(value: number | undefined, fallback: number, name: string): number {
  if (value === undefined) return fallback
  if (!Number.isSafeInteger(value) || value <= 0) {
    throw new RangeError(`${name} must be a positive integer`)
  }
  return value
}

function canonicalJson(value: unknown): string {
  if (value === null || typeof value === 'number' || typeof value === 'boolean') {
    return JSON.stringify(value)
  }
  if (typeof value === 'string') return JSON.stringify(value)
  if (Array.isArray(value)) {
    return `[${value.map((entry) => canonicalJson(entry)).join(',')}]`
  }
  if (typeof value === 'object') {
    const record = value as Record<string, unknown>
    const keys = Object.keys(record).sort()
    return `{${keys.map((key) => `${JSON.stringify(key)}:${canonicalJson(record[key])}`).join(',')}}`
  }
  throw new TypeError('the signature payload must be JSON data')
}

function signHmac(key: Buffer, domain: string, payload: unknown): string {
  return createHmac('sha256', key)
    .update(`${domain}\n${canonicalJson(payload)}`)
    .digest('hex')
}

function verifyHmac(key: Buffer, domain: string, payload: unknown, signature: unknown): boolean {
  if (typeof signature !== 'string' || !HEX_SIGNATURE.test(signature)) return false
  let expected: string
  try {
    expected = signHmac(key, domain, payload)
  } catch {
    return false
  }
  const left = Buffer.from(expected, 'hex')
  const right = Buffer.from(signature, 'hex')
  return left.length === right.length && timingSafeEqual(left, right)
}

function requireTaskString(value: unknown, name: string): string {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new TypeError(`${VERIFIED_HISTORY_TASK}.${name} must be a non-empty string`)
  }
  return value
}

function requireTaskHmacKeyHex(value: unknown): string {
  if (typeof value !== 'string' || !/^[a-fA-F0-9]+$/u.test(value) || value.length % 2 !== 0) {
    throw new TypeError(`${VERIFIED_HISTORY_TASK}.hmacKeyHex must be a hex string`)
  }
  if (Buffer.from(value, 'hex').length < 32) {
    throw new TypeError(`${VERIFIED_HISTORY_TASK}.hmacKeyHex must encode at least 32 bytes`)
  }
  return value
}

function optionalTaskPositiveInteger(value: unknown, name: string): number | undefined {
  if (value === undefined) return undefined
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value <= 0) {
    throw new TypeError(`${VERIFIED_HISTORY_TASK}.${name} must be a positive integer`)
  }
  return value
}
