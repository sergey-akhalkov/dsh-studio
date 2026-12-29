/**
 * Presents remote sessions to the native Client session controller as normal
 * sessions, so the stock Workspaces tree and Chat UI render them unchanged.
 * Remote ids are encoded into the session id; the bridge only supplies the
 * remote-backed SessionFace and catalog rows through the existing controller.
 */
import { fetchSession, promptSession, stopSession } from './api.js'
import { targetFromSession } from './selection.js'
import { type HostRuntime, Store } from './state.js'
import type {
  CatalogSession,
  HistoryEvent,
  RemoteCatalog,
  RemoteTarget,
  SessionOpenResult,
} from './types.js'

const REMOTE_ID_PREFIX = 'ra-'

export interface RemoteSessionSnapshot {
  readonly cwd?: string
  readonly sessionId: string
  readonly pendingSubmissions: readonly {
    readonly requestId: string
    readonly placement: 'transcript' | 'queued' | 'steering'
    readonly time: number
    readonly text: string
    readonly attachments: readonly unknown[]
  }[]
  readonly running: boolean
  readonly subagent: null
  readonly removed: boolean
  readonly openState: 'cold' | 'loading' | 'open' | 'error'
  readonly openError: { readonly code: string; readonly message: string } | null
  readonly hasMore: boolean
  readonly historyWasPartial: boolean
  readonly loadingOlder: boolean
  readonly historyLoadStatus: 'idle' | 'loading' | 'pendingConsumption' | 'error'
  readonly promptError: {
    readonly op: 'send' | 'stop'
    readonly error: { readonly code: string; readonly message: string }
  } | null
  readonly blank: boolean
  readonly lastAgentError: string | null
  readonly promptAttempted: boolean
  readonly awaitingFirstTurn: boolean
}

interface BeginSubmissionInput {
  readonly mode: 'queue' | 'steer'
  readonly text: string
  readonly attachments: readonly unknown[]
  readonly onAccept?: () => void
  readonly onRetire?: (
    retirement:
      | { readonly reason: 'observed'; readonly attachments: readonly unknown[] }
      | { readonly reason: 'failed' },
  ) => void
}

interface SubmissionHandle {
  readonly requestId: string
  abandon(): void
}

interface RemoteResultSuccess<T> {
  readonly ok: true
  readonly value: T
}
interface RemoteResultFailure {
  readonly ok: false
  readonly error: { readonly code: string; readonly message: string }
}
type RemoteResult<T> = RemoteResultSuccess<T> | RemoteResultFailure

function failure(code: string, message: string): RemoteResultFailure {
  return { ok: false, error: { code, message } }
}

interface SessionEventEntry {
  readonly type: 'event'
  readonly event: HistoryEvent & { readonly time: number }
}

interface EventSnapshot {
  readonly entries: readonly SessionEventEntry[]
  readonly hasMore: boolean
  readonly revision: number
  readonly change:
    | { readonly kind: 'replace'; readonly entries: readonly SessionEventEntry[] }
    | { readonly kind: 'prepend'; readonly entries: readonly SessionEventEntry[] }
    | { readonly kind: 'append'; readonly entries: readonly SessionEventEntry[] }
    | {
        readonly kind: 'settle-assistant'
        readonly attemptId: string
        readonly entry?: SessionEventEntry
      }
}

/** Minimal contiguous event window consumed by the native Conversation assembly. */
class RemoteEventSource {
  private entries: SessionEventEntry[] = []
  private hasMore = false
  private revision = 0
  private snapshot: EventSnapshot = {
    entries: [],
    hasMore: false,
    revision: 0,
    change: { kind: 'replace', entries: [] },
  }
  private readonly listeners = new Set<() => void>()

  getSnapshot = (): EventSnapshot => this.snapshot
  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  replace(entries: readonly SessionEventEntry[], hasMore: boolean): void {
    this.entries = [...entries]
    this.hasMore = hasMore
    this.publish({ kind: 'replace', entries })
  }

  prepend(entries: readonly SessionEventEntry[], hasMore: boolean): void {
    this.entries = [...entries, ...this.entries]
    this.hasMore = hasMore
    this.publish({ kind: 'prepend', entries })
  }

  append(entries: readonly SessionEventEntry[]): void {
    if (entries.length === 0) return
    this.entries = [...this.entries, ...entries]
    this.publish({ kind: 'append', entries })
  }

  firstSeq(): number | undefined {
    return this.entries[0]?.event.seq
  }

  lastSeq(): number | undefined {
    return this.entries.at(-1)?.event.seq
  }

  private publish(change: EventSnapshot['change']): void {
    this.revision += 1
    this.snapshot = {
      entries: this.entries,
      hasMore: this.hasMore,
      revision: this.revision,
      change,
    }
    for (const listener of [...this.listeners]) listener()
  }
}

class Cell<T> {
  private value: T
  private readonly listeners = new Set<() => void>()
  constructor(initial: T) {
    this.value = initial
  }
  getSnapshot = (): T => this.value
  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }
  set(next: T): void {
    if (Object.is(this.value, next)) return
    this.value = next
    for (const listener of [...this.listeners]) listener()
  }
}

interface SubmissionRecord {
  readonly requestId: string
  readonly placement: 'transcript' | 'queued' | 'steering'
  readonly time: number
  readonly text: string
  readonly attachments: readonly unknown[]
  accepted: boolean
  readonly onAccept?: () => void
  readonly onRetire?: BeginSubmissionInput['onRetire']
}

function toEntry(event: HistoryEvent): SessionEventEntry {
  return {
    type: 'event',
    event: { ...event, time: event.time ?? 0 },
  }
}

/**
 * One remote session implementing the SessionFace surface the native session
 * controller and Conversation UI consume.
 */
class RemoteSession {
  readonly sessionId: string
  readonly eventSource = new RemoteEventSource()
  readonly projections = {
    faceOf: (key: string): Cell<unknown> => {
      let cell = this.projectionCells.get(key)
      if (cell === undefined) {
        cell = new Cell<unknown>(
          key === 'title'
            ? this.title
            : key === 'sessionListMetadata'
              ? { blank: false }
              : undefined,
        )
        this.projectionCells.set(key, cell)
      }
      return cell
    },
  }

  private readonly projectionCells = new Map<string, Cell<unknown>>()
  private readonly listeners = new Set<() => void>()
  private readonly submissions = new Map<string, SubmissionRecord>()
  private snapshot: RemoteSessionSnapshot
  private target: RemoteTarget
  private title: string
  private openPromise: Promise<void> | null = null
  private pollTimer: ReturnType<typeof setTimeout> | undefined
  private polling = false
  private disposed = false
  private loadedOnce = false
  private pendingConsume = false
  private olderInFlight: Promise<void> | null = null
  private cursor = 0

  constructor(
    sessionId: string,
    target: RemoteTarget,
    private readonly bridge: RemoteSessionBridge,
  ) {
    this.sessionId = sessionId
    this.target = target
    this.title = target.title ?? target.sessionId
    this.snapshot = {
      sessionId,
      pendingSubmissions: [],
      running: false,
      subagent: null,
      removed: false,
      openState: 'cold',
      openError: null,
      hasMore: false,
      historyWasPartial: false,
      loadingOlder: false,
      historyLoadStatus: 'idle',
      promptError: null,
      blank: false,
      lastAgentError: null,
      promptAttempted: false,
      awaitingFirstTurn: false,
      ...(this.bridge.catalogCwd(target) === undefined
        ? {}
        : { cwd: this.bridge.catalogCwd(target) }),
    }
  }

  getSnapshot = (): RemoteSessionSnapshot => this.snapshot
  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  workingDirectory(): string | undefined {
    return this.snapshot.cwd
  }

  executionWorkingDirectory(): string | undefined {
    return this.snapshot.cwd
  }

  bindScope(_ctx: unknown): void {}
  unbindScope(): void {}

  handleDirectory(cwd: string | undefined): void {
    if (cwd !== undefined && cwd !== this.snapshot.cwd) this.publish({ cwd })
  }

  bufferOlder(): void {}
  disconnect(): void {
    this.stopPolling()
    if (this.snapshot.openState === 'open') this.publish({ openState: 'cold' })
  }

  dispose(): void {
    this.disposed = true
    this.stopPolling()
    for (const record of this.submissions.values()) {
      if (!record.accepted) record.onRetire?.({ reason: 'failed' })
    }
    this.submissions.clear()
  }

  open(): Promise<void> {
    if (this.openStateIsOpen() || this.disposed) return Promise.resolve()
    if (this.openPromise !== null) return this.openPromise
    const promise = this.loadInitial().finally(() => {
      if (this.openPromise === promise) this.openPromise = null
    })
    this.openPromise = promise
    return promise
  }

  private openStateIsOpen(): boolean {
    return this.snapshot.openState === 'open'
  }

  private async loadInitial(): Promise<void> {
    this.publish({ openState: 'loading', openError: null })
    const afterSeq = this.loadedOnce ? this.cursor : undefined
    try {
      const result = await fetchSession(
        this.target.nodeId,
        this.target.sessionId,
        afterSeq,
        this.address(),
      )
      if (this.disposed) return
      this.applyResult(result, afterSeq !== undefined, true)
      this.publish({ openState: 'open', openError: null })
      this.loadedOnce = true
      this.startPolling()
    } catch (error) {
      if (this.disposed) return
      const failure = error as { code?: unknown; message?: unknown }
      this.publish({
        openState: 'error',
        openError: {
          code: typeof failure.code === 'string' ? failure.code : 'network',
          message:
            typeof failure.message === 'string' ? failure.message : 'remote session failed to load',
        },
      })
    }
  }

  private applyResult(result: SessionOpenResult, incremental: boolean, first: boolean): void {
    const incoming = result.history
    const hasMore = result.hasOlder === true || (result.reset === true && result.truncated === true)
    if (incremental && !result.reset) {
      const last = this.cursor
      const fresh = incoming.filter((event) => event.seq > last)
      if (fresh.length > 0) {
        this.eventSource.append(fresh.map(toEntry))
        this.cursor = Math.max(this.cursor, ...fresh.map((event) => event.seq))
      }
    } else {
      this.eventSource.replace(
        incoming.map(toEntry),
        first || result.reset ? hasMore : this.eventSource.getSnapshot().hasMore,
      )
      this.cursor = incoming.at(-1)?.seq ?? result.cursor ?? 0
    }
    const title = result.title || this.title
    if (title !== this.title) {
      this.title = title
      this.projections.faceOf('title').set(title)
    }
    this.publish({
      running: result.session?.running === true,
      ...(result.session?.cwd === undefined ? {} : { cwd: result.session.cwd }),
      ...(first || result.reset ? { hasMore } : {}),
    })
    this.bridge.updateActiveRow(this.sessionId, {
      title,
      ...(result.session?.cwd === undefined ? {} : { cwd: result.session.cwd }),
      running: result.session?.running === true,
      ...(result.session?.updatedAt === undefined ? {} : { updatedAt: result.session.updatedAt }),
    })
  }

  private publish(patch: Partial<RemoteSessionSnapshot>): void {
    this.snapshot = { ...this.snapshot, ...patch, sessionId: this.sessionId }
    for (const listener of [...this.listeners]) listener()
  }

  private address(): {
    readonly clusterId?: string
    readonly profileId?: string
    readonly instanceId?: string
  } {
    return {
      ...(this.target.clusterId === undefined ? {} : { clusterId: this.target.clusterId }),
      ...(this.target.profileId === undefined ? {} : { profileId: this.target.profileId }),
      ...(this.target.instanceId === undefined ? {} : { instanceId: this.target.instanceId }),
    }
  }

  private startPolling(): void {
    if (this.polling || this.disposed) return
    this.polling = true
    this.schedulePoll(700)
  }

  private stopPolling(): void {
    this.polling = false
    if (this.pollTimer !== undefined) {
      clearTimeout(this.pollTimer)
      this.pollTimer = undefined
    }
  }

  private schedulePoll(delay: number): void {
    if (!this.polling || this.disposed) return
    if (this.pollTimer !== undefined) clearTimeout(this.pollTimer)
    this.pollTimer = setTimeout(() => {
      this.pollTimer = undefined
      void this.pollNow()
    }, delay)
  }

  async pollNow(immediate = false): Promise<void> {
    if (!this.polling || this.disposed) {
      if (immediate) void this.refreshOnce()
      return
    }
    if (this.pollTimer !== undefined) {
      clearTimeout(this.pollTimer)
      this.pollTimer = undefined
    }
    await this.refreshOnce()
    if (this.polling && !this.disposed) this.schedulePoll(1000)
  }

  private async refreshOnce(): Promise<void> {
    if (this.disposed) return
    try {
      for (let hop = 0; hop < 5; hop += 1) {
        const result = await fetchSession(
          this.target.nodeId,
          this.target.sessionId,
          this.cursor,
          this.address(),
        )
        if (this.disposed) return
        this.applyResult(result, true, false)
        if (result.truncated !== true) break
      }
    } catch {
      // Keep the current history; the next poll retries.
    }
  }

  async loadOlder(options?: { readonly deferConsumption?: boolean }): Promise<void> {
    if (this.olderInFlight !== null) return this.olderInFlight
    if (!this.snapshot.hasMore || this.snapshot.loadingOlder) return
    const beforeSeq = this.eventSource.firstSeq()
    if (beforeSeq === undefined) return
    this.publish({ loadingOlder: true, historyLoadStatus: 'loading' })
    const run = (async () => {
      try {
        const result = await fetchSession(
          this.target.nodeId,
          this.target.sessionId,
          undefined,
          this.address(),
          beforeSeq,
        )
        if (this.disposed) return
        const older = result.history.filter((event) => event.seq < beforeSeq)
        const hasMore = result.hasOlder === true
        if (older.length > 0) this.eventSource.prepend(older.map(toEntry), hasMore)
        else this.eventSource.replace(this.eventSource.getSnapshot().entries, hasMore)
        this.pendingConsume = true
        this.publish({
          hasMore,
          historyLoadStatus: options?.deferConsumption === true ? 'pendingConsumption' : 'idle',
        })
      } catch {
        if (!this.disposed) this.publish({ historyLoadStatus: 'error' })
      } finally {
        if (!this.disposed) this.publish({ loadingOlder: false })
      }
    })()
    this.olderInFlight = run
    try {
      await run
    } finally {
      if (this.olderInFlight === run) this.olderInFlight = null
    }
  }

  consumeOlder(): boolean {
    if (!this.pendingConsume) return false
    this.pendingConsume = false
    if (this.snapshot.historyLoadStatus === 'pendingConsumption') {
      this.publish({ historyLoadStatus: 'idle' })
    }
    return true
  }

  async loadThrough(seq: number): Promise<void> {
    for (let page = 0; page < 50; page += 1) {
      this.consumeOlder()
      const first = this.eventSource.firstSeq()
      if (first === undefined || first <= seq || !this.snapshot.hasMore) return
      await this.loadOlder()
    }
  }

  beginSubmission(input: BeginSubmissionInput): SubmissionHandle {
    const requestId =
      typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
        ? crypto.randomUUID()
        : `ra-${Date.now()}-${Math.random().toString(36).slice(2)}`
    const placement: SubmissionRecord['placement'] = this.snapshot.running
      ? input.mode === 'steer'
        ? 'steering'
        : 'queued'
      : 'transcript'
    const record: SubmissionRecord = {
      requestId,
      placement,
      time: Date.now(),
      text: input.text,
      attachments: input.attachments,
      accepted: false,
      ...(input.onAccept === undefined ? {} : { onAccept: input.onAccept }),
      ...(input.onRetire === undefined ? {} : { onRetire: input.onRetire }),
    }
    this.submissions.set(requestId, record)
    this.publish({
      pendingSubmissions: [
        ...this.snapshot.pendingSubmissions,
        {
          requestId,
          placement,
          time: record.time,
          text: record.text,
          attachments: record.attachments,
        },
      ],
    })
    return {
      requestId,
      abandon: () => {
        this.retireSubmission(requestId, false)
      },
    }
  }

  private retireSubmission(requestId: string, observed: boolean): void {
    const record = this.submissions.get(requestId)
    if (record === undefined) return
    this.submissions.delete(requestId)
    this.publish({
      pendingSubmissions: this.snapshot.pendingSubmissions.filter(
        (item) => item.requestId !== requestId,
      ),
    })
    record.onRetire?.(observed ? { reason: 'observed', attachments: [] } : { reason: 'failed' })
  }

  async prompt(
    content: readonly unknown[],
    _mode: 'queue' | 'steer',
    _signal?: AbortSignal,
    requestId?: string,
  ): Promise<RemoteResult<{ accepted: true }>> {
    const text = content
      .flatMap((part) => {
        if (typeof part !== 'object' || part === null) return []
        const record = part as { type?: unknown; text?: unknown }
        return record.type === 'text' && typeof record.text === 'string' ? [record.text] : []
      })
      .join('\n')
    if (
      content.some(
        (part) =>
          typeof part === 'object' && part !== null && (part as { type?: unknown }).type !== 'text',
      )
    ) {
      return failure('attachments-unsupported', 'Remote sessions do not accept attachments yet')
    }
    if (text.trim() === '') return failure('empty-prompt', 'Prompt text is required')
    const id =
      requestId ??
      (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
        ? crypto.randomUUID()
        : `ra-${Date.now()}`)
    try {
      const outcome = await promptSession(
        this.target.nodeId,
        this.target.sessionId,
        text,
        id,
        this.address(),
      )
      if (outcome.outcome !== 'accepted') {
        this.publish({
          promptError: {
            op: 'send',
            error: {
              code:
                outcome.code ??
                (outcome.outcome === 'refused' ? 'prompt-refused' : 'delivery-unknown'),
              message: outcome.message ?? `prompt ${outcome.outcome}`,
            },
          },
        })
        this.retireSubmission(id, false)
        return failure(
          outcome.code ?? (outcome.outcome === 'refused' ? 'prompt-refused' : 'delivery-unknown'),
          outcome.message ?? `prompt ${outcome.outcome}`,
        )
      }
      const record = this.submissions.get(id)
      if (record !== undefined) {
        record.accepted = true
        record.onAccept?.()
        this.retireSubmission(id, true)
      }
      this.publish({ running: true, promptAttempted: true, blank: false, promptError: null })
      void this.pollNow(true)
      return { ok: true, value: { accepted: true } }
    } catch (error) {
      const cause = error as { code?: unknown; message?: unknown }
      const code = typeof cause.code === 'string' ? cause.code : 'delivery-unknown'
      const message = typeof cause.message === 'string' ? cause.message : 'prompt failed'
      this.publish({ promptError: { op: 'send', error: { code, message } } })
      this.retireSubmission(id, false)
      return failure(code, message)
    }
  }

  async cancel(): Promise<RemoteResult<{ accepted: true }>> {
    const requestId = `ra-stop-${Date.now()}`
    try {
      const outcome = await stopSession(
        this.target.nodeId,
        this.target.sessionId,
        requestId,
        this.address(),
      )
      if (outcome.outcome !== 'accepted') {
        const error = {
          code:
            outcome.code ?? (outcome.outcome === 'refused' ? 'stop-refused' : 'delivery-unknown'),
          message: outcome.message ?? `stop ${outcome.outcome}`,
        }
        this.publish({ promptError: { op: 'stop', error } })
        return { ok: false, error }
      }
      void this.pollNow(true)
      return { ok: true, value: { accepted: true } }
    } catch (error) {
      const failure = error as { code?: unknown; message?: unknown }
      const mapped = {
        code: typeof failure.code === 'string' ? failure.code : 'delivery-unknown',
        message: typeof failure.message === 'string' ? failure.message : 'stop failed',
      }
      this.publish({ promptError: { op: 'stop', error: mapped } })
      return { ok: false, error: mapped }
    }
  }

  async updateQueue(): Promise<RemoteResult<{ accepted: true }>> {
    return failure('not-supported', 'Queue steering is not available for remote sessions')
  }

  async resumeQueue(): Promise<RemoteResult<{ accepted: true }>> {
    return failure('not-supported', 'Queue resume is not available for remote sessions')
  }

  async rename(): Promise<RemoteResult<{ title: string; seq: number }>> {
    return failure('not-supported', 'Renaming remote sessions is not available yet')
  }

  async command(): Promise<RemoteResult<{ matched: boolean }>> {
    return failure('not-supported', 'Slash commands are not available for remote sessions yet')
  }

  async readAttachment(): Promise<RemoteResult<{ attachment: unknown; data: Uint8Array }>> {
    return failure('not-supported', 'Attachments are not available for remote sessions yet')
  }
}

interface NativeListState {
  readonly ids: readonly string[]
  readonly byId: Record<string, Record<string, unknown>>
  readonly phase: string
  readonly projectionsBySession?: Record<string, unknown>
}

interface NativeStore {
  getSnapshot(): NativeListState
  subscribe(listener: () => void): () => void
  set(snapshot: NativeListState): void
}

interface NativeRetainInfo {
  readonly retainedBy: Readonly<Record<string, number>>
}

interface NativeSessionManager {
  resolveTarget(target: unknown): string
  get(id: string): RemoteSession
  drop(id: string, expected: unknown): Promise<void>
  refreshProjections?(id: string): Promise<void>
}

interface NativeSessions {
  readonly list: NativeStore
  readonly manager: NativeSessionManager
  retainInfo(id: string): {
    getSnapshot(): NativeRetainInfo
    subscribe(listener: () => void): () => void
  }
}

interface ActiveRow {
  target: RemoteTarget
  title: string
  cwd?: string
  updatedAt?: number
  running: boolean
}

function encodeTarget(target: RemoteTarget): string {
  const payload = JSON.stringify([target.nodeId, target.sessionId])
  const encoded = btoa(payload).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/u, '')
  return `${REMOTE_ID_PREFIX}${encoded}`
}

function decodeTarget(id: string): { nodeId: string; sessionId: string } | null {
  if (!id.startsWith(REMOTE_ID_PREFIX)) return null
  try {
    let encoded = id.slice(REMOTE_ID_PREFIX.length).replace(/-/g, '+').replace(/_/g, '/')
    while (encoded.length % 4 !== 0) encoded += '='
    const parsed: unknown = JSON.parse(atob(encoded))
    if (
      Array.isArray(parsed) &&
      parsed.length === 2 &&
      typeof parsed[0] === 'string' &&
      typeof parsed[1] === 'string' &&
      parsed[0] !== '' &&
      parsed[1] !== ''
    ) {
      return { nodeId: parsed[0], sessionId: parsed[1] }
    }
  } catch {
    return null
  }
  return null
}

/** Bridge installed once native `sessions` is active; `available` gates the sidebar click path. */
export class RemoteSessionBridge {
  readonly active = new Store<RemoteTarget | null>(null)
  private readonly sessions = new Map<string, RemoteSession>()
  private readonly targets = new Map<string, RemoteTarget>()
  private readonly rows = new Map<string, ActiveRow>()
  private readonly native: NativeSessions
  private readonly store: NativeStore
  private readonly rawSet: (snapshot: NativeListState) => void
  private localBase: NativeListState
  private readonly originalSet: NativeStore['set']
  private readonly uninstall: (() => void)[] = []
  private readonly offCatalog: () => void

  constructor(
    nativeSessions: unknown,
    private readonly host: HostRuntime,
  ) {
    const sessions = nativeSessions as NativeSessions
    if (
      sessions === undefined ||
      sessions === null ||
      sessions.list === undefined ||
      typeof sessions.list.set !== 'function' ||
      sessions.manager === undefined ||
      typeof sessions.manager.get !== 'function' ||
      typeof sessions.manager.resolveTarget !== 'function' ||
      typeof sessions.manager.drop !== 'function'
    ) {
      throw new Error('native sessions service shape is not supported')
    }
    this.native = sessions
    this.store = sessions.list
    this.localBase = this.stripRemote(this.store.getSnapshot())
    this.originalSet = this.store.set.bind(this.store)
    this.rawSet = (snapshot) => {
      this.originalSet(snapshot)
    }
    this.store.set = (next: NativeListState): void => {
      this.localBase = this.stripRemote(next)
      this.rawSet(this.mergeList())
    }
    this.uninstall.push(() => {
      this.store.set = this.originalSet
      this.rawSet(this.localBase)
    })

    const manager = sessions.manager
    const originalResolve = manager.resolveTarget.bind(manager)
    manager.resolveTarget = (target: unknown): string => {
      if (typeof target === 'string' && decodeTarget(target) !== null) {
        this.seedRow(target)
        return target
      }
      return originalResolve(target)
    }
    this.uninstall.push(() => {
      manager.resolveTarget = originalResolve
    })

    const originalGet = manager.get.bind(manager)
    manager.get = (id: string): RemoteSession => {
      if (decodeTarget(id) !== null) return this.ensureSession(id)
      return originalGet(id)
    }
    this.uninstall.push(() => {
      manager.get = originalGet
    })

    const originalDrop = manager.drop.bind(manager)
    manager.drop = (id: string, expected: unknown): Promise<void> => {
      if (decodeTarget(id) !== null && this.sessions.get(id) === expected) {
        ;(expected as RemoteSession).dispose()
        this.sessions.delete(id)
        this.active.set(null)
        return Promise.resolve()
      }
      return originalDrop(id, expected)
    }
    this.uninstall.push(() => {
      manager.drop = originalDrop
    })

    const originalRefreshProjections = manager.refreshProjections?.bind(manager)
    if (
      typeof manager.refreshProjections === 'function' &&
      originalRefreshProjections !== undefined
    ) {
      manager.refreshProjections = (id: string): Promise<void> => {
        if (decodeTarget(id) !== null) return Promise.resolve()
        return originalRefreshProjections(id)
      }
      this.uninstall.push(() => {
        manager.refreshProjections = originalRefreshProjections
      })
    }

    this.offCatalog = this.host.catalog.subscribe(() => {
      this.refreshRowsFromCatalog()
    })
    this.refreshRowsFromCatalog()
  }

  get available(): boolean {
    return true
  }

  /** Open a remote session through the stock ui-workspace navigation path. */
  openTarget(target: RemoteTarget): string {
    const id = encodeTarget(target)
    this.targets.set(id, target)
    this.rows.set(id, {
      target,
      title: target.title ?? target.sessionId,
      running: false,
    })
    this.seedRow(id)
    return id
  }

  isRemoteSessionId(id: string): boolean {
    return decodeTarget(id) !== null
  }

  targetOf(id: string): RemoteTarget | null {
    return this.resolveTarget(id)
  }

  catalogCwd(target: RemoteTarget): string | undefined {
    const row = this.findCatalogSession(target.nodeId, target.sessionId)
    return row?.cwd
  }

  updateActiveRow(
    id: string,
    patch: { title?: string; cwd?: string; running?: boolean; updatedAt?: number },
  ): void {
    const row = this.rows.get(id)
    if (row === undefined) return
    const next: ActiveRow = {
      ...row,
      ...(patch.title === undefined ? {} : { title: patch.title }),
      ...(patch.cwd === undefined ? {} : { cwd: patch.cwd }),
      ...(patch.running === undefined ? {} : { running: patch.running }),
      ...(patch.updatedAt === undefined ? {} : { updatedAt: patch.updatedAt }),
    }
    if (
      next.title === row.title &&
      next.cwd === row.cwd &&
      next.running === row.running &&
      next.updatedAt === row.updatedAt
    ) {
      return
    }
    this.rows.set(id, next)
    this.publishList()
  }

  private seedRow(id: string): void {
    const target = this.resolveTarget(id)
    if (target === null) return
    this.targets.set(id, target)
    const catalogSession = this.findCatalogSession(target.nodeId, target.sessionId)
    const existing = this.rows.get(id)
    const title =
      existing?.title !== undefined && existing.title !== target.sessionId
        ? existing.title
        : (catalogSession?.title ?? target.title ?? target.sessionId)
    this.rows.set(id, {
      target,
      title,
      running: catalogSession?.running ?? existing?.running ?? false,
      ...((catalogSession?.cwd ?? existing?.cwd) === undefined
        ? {}
        : { cwd: catalogSession?.cwd ?? existing?.cwd }),
      ...((catalogSession?.updatedAt ?? existing?.updatedAt) === undefined
        ? {}
        : { updatedAt: catalogSession?.updatedAt ?? existing?.updatedAt }),
    })
    this.publishList()
  }

  private refreshRowsFromCatalog(): void {
    let changed = false
    for (const [id, row] of this.rows) {
      const target = this.resolveTarget(id)
      if (target === null) continue
      const catalogSession = this.findCatalogSession(target.nodeId, target.sessionId)
      if (catalogSession === undefined) continue
      const nextTitle = catalogSession.title || row.title
      const nextRunning = catalogSession.running
      const nextCwd = catalogSession.cwd ?? row.cwd
      const nextUpdated = catalogSession.updatedAt ?? row.updatedAt
      if (
        nextTitle !== row.title ||
        nextRunning !== row.running ||
        nextCwd !== row.cwd ||
        nextUpdated !== row.updatedAt
      ) {
        this.rows.set(id, {
          ...row,
          target: { ...target, title: nextTitle },
          title: nextTitle,
          running: nextRunning,
          ...(nextCwd === undefined ? {} : { cwd: nextCwd }),
          ...(nextUpdated === undefined ? {} : { updatedAt: nextUpdated }),
        })
        changed = true
      }
      const session = this.sessions.get(id)
      if (session !== undefined) {
        session.handleDirectory(nextCwd)
        // The active session refreshes its snapshot through polling; the row
        // title and cwd update here so list consumers stay current immediately.
      }
    }
    if (changed) this.publishList()
  }

  private findCatalogSession(nodeId: string, sessionId: string): CatalogSession | undefined {
    const snapshot = this.host.catalog.getSnapshot()
    const catalogs: (RemoteCatalog | undefined)[] = [
      snapshot.local,
      ...snapshot.peers.map((peer) => peer.catalog),
    ]
    for (const catalog of catalogs) {
      if (catalog === undefined || catalog.nodeId !== nodeId) continue
      const row =
        catalog.sessions.find((item) => item.sessionId === sessionId) ??
        catalog.subagents.find((item) => item.sessionId === sessionId)
      if (row !== undefined) return row
    }
    return undefined
  }

  private resolveTarget(id: string): RemoteTarget | null {
    const decoded = decodeTarget(id)
    if (decoded === null) return null
    const known = this.targets.get(id)
    if (known !== undefined) return known
    const snapshot = this.host.catalog.getSnapshot()
    const catalogs: (RemoteCatalog | undefined)[] = [
      snapshot.local,
      ...snapshot.peers.map((peer) => peer.catalog),
    ]
    for (const catalog of catalogs) {
      if (catalog === undefined || catalog.nodeId !== decoded.nodeId) continue
      const row =
        catalog.sessions.find((item) => item.sessionId === decoded.sessionId) ??
        catalog.subagents.find((item) => item.sessionId === decoded.sessionId)
      if (row !== undefined) return targetFromSession(row, catalog)
    }
    return decoded
  }

  private ensureSession(id: string): RemoteSession {
    const existing = this.sessions.get(id)
    if (existing !== undefined) return existing
    const target = this.resolveTarget(id) ?? { nodeId: '', sessionId: '' }
    const session = new RemoteSession(id, target, this)
    this.sessions.set(id, session)
    return session
  }

  private stripRemote(state: NativeListState): NativeListState {
    let touched = false
    const byId: Record<string, Record<string, unknown>> = {}
    for (const [id, row] of Object.entries(state.byId ?? {})) {
      if (decodeTarget(id) !== null) {
        touched = true
        continue
      }
      byId[id] = row
    }
    const ids = (state.ids ?? []).filter((id) => decodeTarget(id) === null)
    if (ids.length !== (state.ids ?? []).length) touched = true
    let projectionsBySession = state.projectionsBySession
    if (projectionsBySession !== undefined) {
      const kept: Record<string, unknown> = {}
      let removed = false
      for (const [id, value] of Object.entries(projectionsBySession)) {
        if (decodeTarget(id) !== null) {
          removed = true
          continue
        }
        kept[id] = value
      }
      if (removed) {
        projectionsBySession = kept
        touched = true
      }
    }
    return touched
      ? {
          ...state,
          ids,
          byId,
          ...(projectionsBySession === undefined ? {} : { projectionsBySession }),
        }
      : state
  }

  private mergeList(): NativeListState {
    const base = this.localBase
    if (this.rows.size === 0) return base
    const byId: Record<string, Record<string, unknown>> = { ...base.byId }
    for (const [id, row] of this.rows) {
      const info = this.native.retainInfo(id)?.getSnapshot() ?? { retainedBy: {} }
      byId[id] = {
        id,
        displayTitle: row.title,
        title: row.title,
        running: row.running,
        blank: false,
        updatedAt: row.updatedAt ?? 0,
        retainedBy: info.retainedBy,
        ...(row.cwd === undefined ? {} : { cwd: row.cwd }),
      }
    }
    return { ...base, byId }
  }

  private publishList(): void {
    this.rawSet(this.mergeList())
  }

  /** Publish the active remote target when the native UI selects one. */
  markActive(target: RemoteTarget | null): void {
    this.active.set(target)
  }

  dispose(): void {
    this.offCatalog()
    for (const session of this.sessions.values()) session.dispose()
    this.sessions.clear()
    for (const undo of this.uninstall.splice(0).reverse()) undo()
    this.rows.clear()
    this.active.set(null)
  }
}

/** Install the bridge when the native sessions service becomes reachable. */
export function installRemoteSessionBridge(
  scope: { get(name: string): unknown; effect(callback: () => unknown, label?: string): unknown },
  host: HostRuntime,
): RemoteSessionBridge | null {
  try {
    const native = scope.get('sessions')
    if (native === undefined || native === null) return null
    const bridge = new RemoteSessionBridge(native, host)
    scope.effect(() => () => bridge.dispose(), 'remote agents native session bridge')
    return bridge
  } catch (error) {
    console.warn(
      '[remote-agents] native session bridge unavailable:',
      error instanceof Error ? error.message : error,
    )
    return null
  }
}
