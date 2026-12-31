/**
 * Presents remote sessions to the native Client session controller as normal
 * sessions, so the stock Workspaces tree and Chat UI render them unchanged.
 * Remote ids are encoded into the session id; the bridge only supplies the
 * remote-backed SessionFace and catalog rows through the existing controller.
 */
import {
  ApiError,
  beginOwnerAssertion,
  decideInteraction,
  failOwnerRequest,
  fetchSession,
  fetchSessionUi,
  promptSession,
  sessionAction,
  waitForOwnerRequest,
} from './api.js'
import { openOwnerPage } from './browser.js'
import { decisionRequestId } from './interaction.js'
import { targetFromSession } from './selection.js'
import { type HostRuntime, preferredOwnerCredential, Store } from './state.js'
import type {
  BridgeInteraction,
  CatalogSession,
  HistoryEvent,
  ProjectionBaseline,
  RemoteCatalog,
  RemoteCatalogCapabilities,
  RemoteTarget,
  SessionOpenResult,
  SessionUiSnapshot,
} from './types.js'

const REMOTE_ID_PREFIX = 'ra-'

const ACTION_CAPABILITIES: Readonly<Record<string, keyof RemoteCatalogCapabilities>> = {
  create: 'create',
  prompt: 'prompt',
  rename: 'rename',
  fork: 'fork',
  stop: 'stop',
  archive: 'archive',
  unarchive: 'unarchive',
  pin: 'pin',
  unpin: 'unpin',
  reorder: 'reorder',
  search: 'search',
  updateQueue: 'queue',
  resumeQueue: 'steerQueue',
  selectModel: 'selectModel',
  command: 'command',
  attachment: 'attachment',
  upload: 'upload',
  uploadImage: 'uploadImage',
}

class NativeEventError extends Error {
  override readonly name = 'NativeEventError'
  readonly code = 'invalid-native-event'
}

const NATIVE_SURFACE_TYPES = new Set([
  'system/message',
  'developer/message',
  'user/message',
  'assistant/message',
  'tool/result',
])

function safeNonNegativeInteger(value: unknown): value is number {
  return (
    typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && !Object.is(value, -0)
  )
}

function validReplaceOp(value: unknown): boolean {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  const op = value as Record<string, unknown>
  return (
    Object.keys(op).length === 3 &&
    op.op === 'replace' &&
    safeNonNegativeInteger(op.startSeq) &&
    safeNonNegativeInteger(op.endSeq) &&
    op.startSeq <= op.endSeq
  )
}

/** Validate the DSH 0.4.0-rc.2 wire envelope before the stock matchers see it. */
function assertNativeEvent(value: unknown): asserts value is HistoryEvent {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new NativeEventError('session event must be an object')
  }
  const event = value as Record<string, unknown>
  for (const key of Object.keys(event)) {
    if (
      key !== 'type' &&
      key !== 'seq' &&
      key !== 'time' &&
      key !== 'data' &&
      key !== 'ignorable' &&
      key !== 'surfaceOp' &&
      key !== 'sourceEventSeqs'
    ) {
      throw new NativeEventError(`session event has unexpected field ${key}`)
    }
  }
  if (
    typeof event.type !== 'string' ||
    !safeNonNegativeInteger(event.seq) ||
    typeof event.time !== 'number' ||
    !Number.isSafeInteger(event.time) ||
    !Object.hasOwn(event, 'data') ||
    event.data === undefined ||
    (Object.hasOwn(event, 'ignorable') && event.ignorable !== true)
  ) {
    throw new NativeEventError('session event has an invalid envelope')
  }
  const surface = NATIVE_SURFACE_TYPES.has(event.type)
  if (!surface) {
    if (
      event.ignorable !== true &&
      (event.surfaceOp !== undefined || event.sourceEventSeqs !== undefined)
    ) {
      throw new NativeEventError('non-surface session event carries surface metadata')
    }
    return
  }
  const op = event.surfaceOp
  if (op !== 'append' && !validReplaceOp(op)) {
    throw new NativeEventError('surface session event has an invalid surfaceOp')
  }
  if (op !== 'append') {
    const replace = op as { readonly startSeq: number; readonly endSeq: number }
    if (replace.startSeq >= event.seq || replace.endSeq >= event.seq) {
      throw new NativeEventError('surface replacement must reference earlier events')
    }
  }
  const sources = event.sourceEventSeqs
  if (sources !== undefined) {
    if (event.type === 'assistant/message') {
      throw new NativeEventError('assistant/message cannot cite source events')
    }
    if (!Array.isArray(sources) || sources.length === 0) {
      throw new NativeEventError('sourceEventSeqs must be a non-empty array')
    }
    const seen = new Set<number>()
    for (const source of sources) {
      if (!safeNonNegativeInteger(source) || source >= event.seq || seen.has(source)) {
        throw new NativeEventError('sourceEventSeqs contains an invalid reference')
      }
      seen.add(source)
    }
  }
}

interface ProjectionChannel {
  readonly listeners: Set<() => void>
  readonly face: {
    getSnapshot(): unknown
    subscribe(listener: () => void): () => void
  }
}

/** Same sequenced/cached semantics as the stock ProjectionValueStore, with a narrow public face. */
class RemoteProjectionStore {
  private readonly rows = new Map<
    string,
    { readonly kind: 'cached' | 'sequenced'; readonly value: unknown; readonly seq?: number }
  >()
  private readonly channels = new Map<string, ProjectionChannel>()
  private readonly anyListeners = new Set<() => void>()
  private valuesCache: Readonly<Record<string, unknown>> | undefined

  faceOf(key: string): ProjectionChannel['face'] {
    return this.channel(key).face
  }

  get(key: string): unknown {
    return this.rows.get(key)?.value
  }

  seqOf(key: string): number | undefined {
    const row = this.rows.get(key)
    return row?.kind === 'sequenced' ? row.seq : undefined
  }

  values(): Readonly<Record<string, unknown>> {
    this.valuesCache ??= Object.freeze(
      Object.fromEntries([...this.rows].map(([key, row]) => [key, row.value])),
    )
    return this.valuesCache
  }

  subscribeAny(listener: () => void): () => void {
    this.anyListeners.add(listener)
    return () => {
      this.anyListeners.delete(listener)
    }
  }

  apply(key: string, value: unknown, seq: number): void {
    const row = this.rows.get(key)
    if (row?.kind === 'sequenced' && row.seq !== undefined && seq <= row.seq) return
    this.rows.set(key, { kind: 'sequenced', value, seq })
    this.changed(key)
  }

  applyCached(values: Readonly<Record<string, unknown>>): void {
    for (const key of Object.keys(values)) {
      if (this.rows.get(key)?.kind === 'sequenced') continue
      this.rows.set(key, { kind: 'cached', value: values[key] })
      this.changed(key)
    }
  }

  seed(baseline: ProjectionBaseline): void {
    for (const key of [...this.rows.keys()]) {
      if (this.rows.get(key)?.kind === 'cached') {
        this.rows.delete(key)
        this.changed(key)
      }
    }
    for (const key of Object.keys(baseline.values)) {
      this.apply(key, baseline.values[key], baseline.asOfSeq)
    }
    for (const [key, row] of [...this.rows]) {
      if (Object.hasOwn(baseline.values, key)) continue
      if (row.kind === 'sequenced' && row.seq !== undefined && row.seq > baseline.asOfSeq) continue
      this.rows.delete(key)
      this.changed(key)
    }
  }

  clear(): void {
    for (const key of [...this.rows.keys()]) {
      this.rows.delete(key)
      this.changed(key)
    }
  }

  private changed(key: string): void {
    this.valuesCache = undefined
    for (const listener of [...(this.channels.get(key)?.listeners ?? [])]) listener()
    for (const listener of [...this.anyListeners]) listener()
  }

  private channel(key: string): ProjectionChannel {
    let channel = this.channels.get(key)
    if (channel === undefined) {
      const listeners = new Set<() => void>()
      channel = {
        listeners,
        face: {
          getSnapshot: () => this.rows.get(key)?.value,
          subscribe: (listener) => {
            listeners.add(listener)
            return () => {
              listeners.delete(listener)
            }
          },
        },
      }
      this.channels.set(key, channel)
    }
    return channel
  }
}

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
  readonly type: 'event' | 'transient'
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

  settleAssistant(
    attemptId: string,
    entry?: { readonly type: 'event'; readonly event: HistoryEvent & { readonly time: number } },
  ): void {
    const entries = this.entries.filter((candidate) => {
      if (candidate.type !== 'transient') return true
      const data = candidate.event.data as { readonly attemptId?: unknown } | undefined
      return data?.attemptId !== attemptId
    })
    if (entry !== undefined) {
      const index = entries.findIndex((candidate) => candidate.event.seq > entry.event.seq)
      if (index < 0) entries.push(entry)
      else entries.splice(index, 0, entry)
    }
    this.entries = entries
    const snapshot = this.snapshot
    this.publish(
      {
        kind: 'settle-assistant',
        attemptId,
        ...(entry === undefined ? {} : { entry }),
      },
      entries,
      snapshot.hasMore,
    )
  }

  firstSeq(): number | undefined {
    return this.entries[0]?.event.seq
  }

  lastSeq(): number | undefined {
    return this.entries.at(-1)?.event.seq
  }

  private publish(
    change: EventSnapshot['change'],
    entries: readonly SessionEventEntry[] = this.entries,
    hasMore: boolean = this.hasMore,
  ): void {
    this.revision += 1
    this.snapshot = {
      entries,
      hasMore,
      revision: this.revision,
      change,
    }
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
  assertNativeEvent(event)
  return {
    type: 'event',
    event: { ...event, time: event.time ?? 0 },
  }
}

function normalizePath(path: string): string {
  const trimmed = path.replace(/\\/gu, '/').replace(/\/+$/u, '')
  return (trimmed === '' ? '/' : trimmed).toLowerCase()
}

/**
 * One remote session implementing the SessionFace surface the native session
 * controller and Conversation UI consume.
 */
class RemoteSession {
  readonly sessionId: string
  readonly eventSource = new RemoteEventSource()
  readonly projections = new RemoteProjectionStore()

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
  private pendingOlder: {
    readonly entries: readonly SessionEventEntry[]
    readonly hasMore: boolean
    readonly beforeSeq: number
  } | null = null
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
    const initialProjections = this.bridge.catalogProjections(target)
    if (initialProjections !== undefined) {
      if (initialProjections.kind === 'cached') {
        this.projections.applyCached(
          encodeProjectionValues(target.nodeId, initialProjections.values),
        )
      } else {
        this.projections.seed({
          ...initialProjections,
          values: encodeProjectionValues(target.nodeId, initialProjections.values),
        })
      }
    }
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

  applyHostProjections(
    baseline: ProjectionBaseline & { readonly kind?: 'cached' | 'sequenced' },
  ): void {
    const values = encodeProjectionValues(this.target.nodeId, baseline.values)
    if (baseline.kind === 'cached') this.projections.applyCached(values)
    else this.projections.seed({ ...baseline, values })
    const projectedTitle = this.projections.get('title')
    if (typeof projectedTitle === 'string' && projectedTitle.trim() !== '') {
      this.title = projectedTitle
      this.bridge.updateActiveRow(this.sessionId, {
        title: projectedTitle,
        projectionValues: this.projections.values(),
      })
    }
  }

  bindScope(_ctx: unknown): void {}
  unbindScope(): void {}

  handleDirectory(cwd: string | undefined): void {
    if (cwd !== undefined && cwd !== this.snapshot.cwd) this.publish({ cwd })
  }

  markOffline(): void {
    if (this.snapshot.running) this.publish({ running: false })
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
    const entries = incoming.map(toEntry)
    const hasMore = result.hasOlder === true || (result.reset === true && result.truncated === true)
    if (incremental && !result.reset) {
      const fresh = entries.filter((entry) => entry.event.seq > this.cursor)
      if (fresh.length > 0) {
        this.eventSource.append(fresh)
        this.cursor = Math.max(this.cursor, ...fresh.map((entry) => entry.event.seq))
      }
    } else {
      this.pendingOlder = null
      this.pendingConsume = false
      this.eventSource.replace(
        entries,
        first || result.reset ? hasMore : this.eventSource.getSnapshot().hasMore,
      )
      this.cursor = incoming.at(-1)?.seq ?? result.cursor ?? 0
    }
    if (result.projections !== undefined) {
      this.projections.seed({
        ...result.projections,
        values: encodeProjectionValues(this.target.nodeId, result.projections.values),
      })
    }
    const projectedTitle = this.projections.get('title')
    const title =
      typeof projectedTitle === 'string' && projectedTitle.trim() !== ''
        ? projectedTitle
        : result.title || this.title
    this.title = title
    const metadata = this.projections.get('sessionListMetadata') as
      | { readonly blank?: unknown }
      | undefined
    const blank = metadata?.blank === true
    const projectionValues = this.projections.values()
    this.observeSubmissions(entries, projectionValues)
    this.bridge.capturePendingInteractions(this.target, result.pendingInteractions ?? [])
    this.publish({
      running: result.session?.running === true,
      ...(result.session?.cwd === undefined ? {} : { cwd: result.session.cwd }),
      ...(first || result.reset ? { hasMore } : {}),
      ...(result.projections === undefined ? {} : { blank }),
    })
    this.bridge.updateActiveRow(this.sessionId, {
      title,
      ...(result.session?.cwd === undefined ? {} : { cwd: result.session.cwd }),
      running: result.session?.running === true,
      ...(result.session?.updatedAt === undefined ? {} : { updatedAt: result.session.updatedAt }),
      projectionValues,
      ...(metadata === undefined ? {} : { blank }),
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
        if (this.eventSource.firstSeq() !== beforeSeq) {
          this.publish({ historyLoadStatus: 'error' })
          return
        }
        const older = result.history.filter((event) => event.seq < beforeSeq).map(toEntry)
        const hasMore = result.hasOlder === true || result.truncated === true
        if (options?.deferConsumption === true) {
          this.pendingOlder = { entries: older, hasMore, beforeSeq }
          this.publish({ hasMore, historyLoadStatus: 'pendingConsumption' })
        } else {
          this.pendingOlder = null
          this.publishOlderPage(older, hasMore)
          this.pendingConsume = true
          this.publish({ hasMore, historyLoadStatus: 'idle' })
        }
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
    const pending = this.pendingOlder
    if (pending === null) {
      if (!this.pendingConsume) return false
      this.pendingConsume = false
      if (this.snapshot.historyLoadStatus === 'pendingConsumption') {
        this.publish({ historyLoadStatus: 'idle' })
      }
      return true
    }
    this.pendingOlder = null
    if (this.eventSource.firstSeq() !== pending.beforeSeq) {
      this.publish({ historyLoadStatus: 'error' })
      return false
    }
    this.publishOlderPage(pending.entries, pending.hasMore)
    this.publish({ hasMore: pending.hasMore, historyLoadStatus: 'idle' })
    return true
  }

  private publishOlderPage(entries: readonly SessionEventEntry[], hasMore: boolean): void {
    if (entries.length > 0) this.eventSource.prepend(entries, hasMore)
    else this.eventSource.replace(this.eventSource.getSnapshot().entries, hasMore)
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

  private acceptSubmission(record: SubmissionRecord): void {
    if (record.accepted) return
    record.accepted = true
    const pending = {
      requestId: record.requestId,
      placement: record.placement,
      time: record.time,
      text: record.text,
      attachments: record.attachments,
    }
    this.publish({
      pendingSubmissions: [...this.snapshot.pendingSubmissions, pending],
    })
    record.onAccept?.()
  }

  private observeSubmissions(
    entries: readonly SessionEventEntry[],
    projectionValues: Readonly<Record<string, unknown>>,
  ): void {
    if (this.submissions.size === 0) return
    for (const [requestId, record] of [...this.submissions]) {
      if (!record.accepted) continue
      let observed = false
      for (const entry of entries) {
        const event = entry.event
        if (event.type === 'user/message') {
          const data = event.data as { readonly source?: { readonly rpcId?: unknown } } | undefined
          if (data?.source?.rpcId === requestId) {
            observed = true
            break
          }
        }
        if (event.type === 'agent/inbox/spliced' && record.placement !== 'transcript') {
          const data = event.data as
            | {
                readonly inserted?: readonly {
                  readonly source?: { readonly rpcId?: unknown }
                }[]
              }
            | undefined
          if (data?.inserted?.some((item) => item.source?.rpcId === requestId) === true) {
            observed = true
            break
          }
        }
      }
      if (!observed && record.placement !== 'transcript') {
        const inbox = projectionValues.inbox as
          | Record<string, readonly { readonly source?: { readonly rpcId?: unknown } }[]>
          | undefined
        observed =
          inbox !== undefined &&
          Object.values(inbox).some((items) =>
            Array.isArray(items) ? items.some((item) => item.source?.rpcId === requestId) : false,
          )
      }
      if (observed) this.retireSubmission(requestId, true)
    }
  }

  async prompt(
    content: readonly unknown[],
    mode: 'queue' | 'steer',
    signal?: AbortSignal,
    requestId?: string,
  ): Promise<RemoteResult<{ accepted: true }>> {
    const text = content
      .flatMap((part) => {
        if (typeof part !== 'object' || part === null) return []
        const record = part as { type?: unknown; text?: unknown }
        return record.type === 'text' && typeof record.text === 'string' ? [record.text] : []
      })
      .join('\n')
    const id =
      requestId ??
      (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
        ? crypto.randomUUID()
        : `ra-${Date.now()}`)
    const plainTextOnly = content.every(
      (part) =>
        typeof part === 'object' && part !== null && (part as { type?: unknown }).type === 'text',
    )
    if (content.length > 0 && plainTextOnly && text.trim() === '') {
      return failure('empty-prompt', this.bridge.translate('Prompt text is required'))
    }
    const unavailable = this.bridge.capabilityRefusal(this.target.nodeId, {
      action: 'prompt',
      mode,
    })
    if (unavailable !== undefined) {
      this.publish({ promptError: { op: 'send', error: unavailable } })
      return failure(unavailable.code, unavailable.message)
    }
    let response: Awaited<ReturnType<RemoteSession['act']>>
    if (plainTextOnly && mode === 'queue') {
      try {
        const outcome = await promptSession(
          this.target.nodeId,
          this.target.sessionId,
          text,
          id,
          this.address(),
        )
        response =
          outcome.outcome === 'accepted'
            ? { ok: true, result: undefined }
            : {
                ok: false,
                error: {
                  code:
                    outcome.code ??
                    (outcome.outcome === 'refused' ? 'prompt-refused' : 'delivery-unknown'),
                  message: outcome.message ?? `prompt ${outcome.outcome}`,
                },
              }
      } catch (error) {
        const cause = error as { code?: unknown; message?: unknown }
        response = {
          ok: false,
          error: {
            code: typeof cause.code === 'string' ? cause.code : 'delivery-unknown',
            message: typeof cause.message === 'string' ? cause.message : 'prompt failed',
          },
        }
      }
    } else {
      response = await this.act({ action: 'prompt', text, content, mode, requestId: id }, signal)
    }
    if (!response.ok) {
      this.publish({ promptError: { op: 'send', error: response.error } })
      this.retireSubmission(id, false)
      return failure(response.error.code, response.error.message)
    }
    const record = this.submissions.get(id)
    if (record !== undefined) this.acceptSubmission(record)
    this.publish({ running: true, promptAttempted: true, blank: false, promptError: null })
    return { ok: true, value: { accepted: true } }
  }

  async cancel(): Promise<RemoteResult<{ accepted: true }>> {
    const response = await this.act({ action: 'stop' })
    if (!response.ok) {
      this.publish({ promptError: { op: 'stop', error: response.error } })
      return { ok: false, error: response.error }
    }
    this.publish({ running: false })
    void this.pollNow(true)
    return { ok: true, value: { accepted: true } }
  }

  private async act(
    body: Record<string, unknown>,
    signal?: AbortSignal,
  ): Promise<
    | { readonly ok: true; readonly result: unknown }
    | { readonly ok: false; readonly error: { readonly code: string; readonly message: string } }
  > {
    const payload = { sessionId: this.target.sessionId, ...body }
    const unavailable = this.bridge.capabilityRefusal(this.target.nodeId, payload)
    if (unavailable !== undefined) return { ok: false, error: unavailable }
    const { requestId, signature } = this.bridge.requestIdFor(this.target.nodeId, payload)
    try {
      const outcome = await sessionAction(
        this.target.nodeId,
        { ...payload, requestId },
        this.address(),
        signal,
      )
      if (outcome.outcome !== 'accepted') {
        this.bridge.trackActionOutcome(signature, requestId, outcome.outcome === 'unknown')
        return {
          ok: false,
          error: {
            code:
              outcome.code ??
              (outcome.outcome === 'refused' ? 'remote-action-refused' : 'delivery-unknown'),
            message: outcome.message ?? `remote action ${outcome.outcome}`,
          },
        }
      }
      this.bridge.trackActionOutcome(signature, requestId, false)
      return { ok: true, result: outcome.result }
    } catch (error) {
      const cause = error as { code?: unknown; message?: unknown; name?: unknown }
      const code =
        typeof cause.code === 'string'
          ? cause.code
          : cause.name === 'AbortError'
            ? 'aborted'
            : 'delivery-unknown'
      const message = typeof cause.message === 'string' ? cause.message : 'remote action failed'
      this.bridge.trackActionOutcome(signature, requestId, !DEFINITE_ACTION_CODES.has(code))
      return { ok: false, error: { code, message } }
    }
  }

  async updateQueue(itemId: string, action: unknown): Promise<RemoteResult<{ accepted: true }>> {
    const response = await this.act({ action: 'updateQueue', itemId, queueAction: action })
    if (!response.ok) return failure(response.error.code, response.error.message)
    return { ok: true, value: { accepted: true } }
  }

  async resumeQueue(): Promise<RemoteResult<{ accepted: true }>> {
    const response = await this.act({ action: 'resumeQueue' })
    if (!response.ok) return failure(response.error.code, response.error.message)
    return { ok: true, value: { accepted: true } }
  }

  async rename(title: string): Promise<RemoteResult<{ title: string; seq: number }>> {
    const response = await this.act({ action: 'rename', title })
    if (!response.ok) return failure(response.error.code, response.error.message)
    const result = response.result as
      | { readonly title?: unknown; readonly seq?: unknown }
      | undefined
    const acceptedTitle = typeof result?.title === 'string' ? result.title : title
    const seq = typeof result?.seq === 'number' ? result.seq : 0
    this.title = acceptedTitle
    this.bridge.updateActiveRow(this.sessionId, { title: acceptedTitle })
    return { ok: true, value: { title: acceptedTitle, seq } }
  }

  async command(line: string): Promise<RemoteResult<{ matched: boolean }>> {
    const response = await this.act({ action: 'command', line })
    if (!response.ok) return failure(response.error.code, response.error.message)
    const result = response.result as { readonly matched?: unknown } | undefined
    return {
      ok: true,
      value: { matched: typeof result?.matched === 'boolean' ? result.matched : true },
    }
  }

  async readAttachment(
    attachment: unknown,
  ): Promise<RemoteResult<{ attachment: unknown; data: Uint8Array }>> {
    const response = await this.act({ action: 'attachment', attachment })
    if (!response.ok) return failure(response.error.code, response.error.message)
    const result = response.result as
      | { readonly attachment?: unknown; readonly data?: unknown }
      | undefined
    if (typeof result?.data !== 'string') {
      return failure('invalid-response', 'attachment response has no data')
    }
    try {
      const binary = atob(result.data)
      const data = new Uint8Array(binary.length)
      for (let index = 0; index < binary.length; index += 1) data[index] = binary.charCodeAt(index)
      return { ok: true, value: { attachment: result.attachment ?? attachment, data } }
    } catch {
      return failure('invalid-response', 'attachment data is not valid base64')
    }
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
  retain?(target: unknown, options?: unknown): unknown
  create?(opts?: Record<string, unknown>): Promise<unknown>
  refresh?(): Promise<void>
  refreshProjections?(sessionId: string): Promise<void>
  fork?(opts: Record<string, unknown>): Promise<unknown>
  searchStream?(
    request: Record<string, unknown>,
    signal: AbortSignal,
  ): AsyncIterable<Record<string, unknown>>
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
  blank?: boolean
  workspaceId?: string
  parentSessionId?: string
  archived?: boolean
  attention?: boolean
  role?: 'lead' | 'helper'
  projectionValues?: Readonly<Record<string, unknown>>
}

interface InteractionPresentation {
  readonly key: string
  readonly target: RemoteTarget
  readonly encodedSessionId: string
  readonly interaction: BridgeInteraction
  readonly abort: AbortController
  readonly releaseOwner: () => void
}

const REMOTE_EVENT_NOT_HANDLED = Symbol('remote-agents.remote-event-not-handled')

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

export function encodeRemoteSessionId(target: {
  readonly nodeId: string
  readonly sessionId: string
}): string {
  return encodeTarget(target as RemoteTarget)
}

export function decodeRemoteSessionId(
  id: string,
): { readonly nodeId: string; readonly sessionId: string } | null {
  return decodeTarget(id)
}

const REMOTE_WORKSPACE_PREFIX = 'rw-'
const REMOTE_ENVIRONMENT_PREFIX = 're-'

function bytesToBase64(bytes: Uint8Array): string {
  let binary = ''
  const chunk = 0x8000
  for (let offset = 0; offset < bytes.length; offset += chunk) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + chunk))
  }
  return btoa(binary)
}

function canonicalActionValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map((item) => canonicalActionValue(item))
  if (typeof value === 'object' && value !== null) {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>)
        .filter(([, entry]) => entry !== undefined)
        .sort(([left], [right]) => left.localeCompare(right))
        .map(([key, entry]) => [key, canonicalActionValue(entry)]),
    )
  }
  return value
}

function actionSignature(nodeId: string, body: Record<string, unknown>): string {
  const { requestId: _requestId, ...rest } = body
  return `${nodeId}\u0000${JSON.stringify(canonicalActionValue(rest))}`
}

const DEFINITE_ACTION_CODES = new Set([
  'invalid-request',
  'forbidden',
  'not-trusted',
  'node-revoked',
  'node-offline',
  'owner-proof-required',
  'invalid-proof',
  'interaction-not-found',
  'interaction-closed',
  'request-id-conflict',
  'unconfigured',
  'address-mismatch',
  'payload-too-large',
  'workspace/remote-workspace-readonly',
])

async function uploadBytesOf(data: unknown): Promise<Uint8Array | null> {
  if (data instanceof Uint8Array) return data
  if (typeof data !== 'object' || data === null) return null
  const candidate = data as {
    arrayBuffer?: () => Promise<ArrayBuffer>
    getReader?: () => {
      read(): Promise<{ readonly done: boolean; readonly value?: unknown }>
    }
    [Symbol.asyncIterator]?: () => AsyncIterator<unknown>
  }
  if (typeof candidate.arrayBuffer === 'function') {
    return new Uint8Array(await candidate.arrayBuffer())
  }
  const chunks: Uint8Array[] = []
  if (typeof candidate.getReader === 'function') {
    const reader = candidate.getReader()
    while (true) {
      const next = await reader.read()
      if (next.done) break
      if (next.value instanceof Uint8Array) chunks.push(next.value)
    }
  } else if (typeof candidate[Symbol.asyncIterator] === 'function') {
    for await (const chunk of data as AsyncIterable<unknown>) {
      if (chunk instanceof Uint8Array) chunks.push(chunk)
    }
  } else {
    return null
  }
  const total = chunks.reduce((sum, chunk) => sum + chunk.byteLength, 0)
  const bytes = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) {
    bytes.set(chunk, offset)
    offset += chunk.byteLength
  }
  return bytes
}

function encodeComposite(prefix: string, nodeId: string, value: string): string {
  const encoded = btoa(JSON.stringify([nodeId, value]))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/u, '')
  return `${prefix}${encoded}`
}

function decodeComposite(prefix: string, id: string): { nodeId: string; value: string } | null {
  if (!id.startsWith(prefix)) return null
  try {
    let encoded = id.slice(prefix.length).replace(/-/g, '+').replace(/_/g, '/')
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
      return { nodeId: parsed[0], value: parsed[1] }
    }
  } catch {
    return null
  }
  return null
}

function encodeWorkspace(nodeId: string, workspaceId: string): string {
  return encodeComposite(REMOTE_WORKSPACE_PREFIX, nodeId, workspaceId)
}

function decodeWorkspace(id: string): { nodeId: string; workspaceId: string } | null {
  const decoded = decodeComposite(REMOTE_WORKSPACE_PREFIX, id)
  return decoded === null ? null : { nodeId: decoded.nodeId, workspaceId: decoded.value }
}

function encodeEnvironment(nodeId: string, environmentId: string): string {
  return encodeComposite(REMOTE_ENVIRONMENT_PREFIX, nodeId, environmentId)
}

function decodeEnvironment(id: string): { nodeId: string; environmentId: string } | null {
  const decoded = decodeComposite(REMOTE_ENVIRONMENT_PREFIX, id)
  return decoded === null ? null : { nodeId: decoded.nodeId, environmentId: decoded.value }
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
  private readonly wrappedNamespaceFlags = new Set<string>()
  private readonly workspaceListeners = new Set<() => void>()
  private readonly blockedOffline = new Set<string>()
  private fileUploadWrapped = false
  private remoteAccessWrapped = false
  private composerBlocks:
    | { set(sessionId: string, block: { readonly reason: string } | undefined): void }
    | undefined
  private readonly archivedOverrides = new Map<string, boolean>()
  private readonly pinnedOverrides = new Map<string, boolean>()
  private readonly pendingInteractions = new Map<string, readonly BridgeInteraction[]>()
  private readonly remoteEventListeners = new Map<string, Set<(...args: unknown[]) => unknown>>()
  private readonly interactionPresentations = new Map<string, InteractionPresentation>()
  private readonly suppressedInteractions = new Set<string>()
  private remoteEventsWrapped = false
  private readonly unknownRequestIds = new Map<string, string>()
  private workspacesWrapped = false
  private lastWorkspaceView:
    | { readonly local: unknown; readonly catalog: unknown; readonly merged: unknown }
    | undefined
  private lastEnvironmentView:
    | { readonly local: unknown; readonly catalog: unknown; readonly merged: unknown }
    | undefined
  private wrappedWorkspacesService: unknown
  private adapterTimer: ReturnType<typeof setInterval> | undefined
  private readonly adapterUndo: (() => void)[] = []

  constructor(
    nativeSessions: unknown,
    private readonly host: HostRuntime,
    private readonly scope?: {
      get(name: string): unknown
    },
    readonly translate: (key: string, params?: Record<string, unknown>) => string = (
      key,
      params,
    ) =>
      params === undefined
        ? key
        : key.replace(/\{(\w+)\}/g, (match, name: string) =>
            name in params ? String(params[name]) : match,
          ),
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

    const sessionsRecord = sessions as unknown as Record<string, unknown>
    const originalRetain =
      typeof sessionsRecord.retain === 'function'
        ? (sessionsRecord.retain as (...args: unknown[]) => unknown).bind(sessions)
        : undefined
    const retainDescriptor = Object.getOwnPropertyDescriptor(sessionsRecord, 'retain')
    if (originalRetain !== undefined) {
      const wrappedRetain = (target: unknown, options?: unknown): unknown => {
        if (
          typeof options === 'object' &&
          options !== null &&
          (options as { readonly source?: unknown }).source === 'mainView'
        ) {
          if (typeof target === 'string') {
            const decoded = decodeTarget(target)
            if (decoded !== null) {
              this.markActive(
                this.resolveTarget(target) ?? {
                  nodeId: decoded.nodeId,
                  sessionId: decoded.sessionId,
                },
              )
            } else if (this.active.getSnapshot() !== null) {
              this.markActive(null)
            }
          } else if (this.active.getSnapshot() !== null) {
            this.markActive(null)
          }
        }
        return originalRetain(target, options)
      }
      try {
        Object.defineProperty(sessionsRecord, 'retain', {
          configurable: true,
          enumerable: true,
          writable: true,
          value: wrappedRetain,
        })
        this.uninstall.push(() => {
          if (retainDescriptor === undefined) Reflect.deleteProperty(sessionsRecord, 'retain')
          else Object.defineProperty(sessionsRecord, 'retain', retainDescriptor)
        })
      } catch {
        // A frozen service keeps its native active-selection behavior.
      }
    }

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
      this.invalidateWorkspaceCache()
      this.notifyWorkspaces()
      this.syncOfflineBlocks()
    })
    this.refreshRowsFromCatalog()
    this.syncNativeAdapters()
    this.adapterTimer = setInterval(() => {
      this.syncNativeAdapters()
    }, 1_000)
    this.adapterTimer.unref?.()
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

  catalogProjections(
    target: RemoteTarget,
  ): (ProjectionBaseline & { readonly kind: 'cached' | 'sequenced' }) | undefined {
    const hints = this.findCatalogSession(target.nodeId, target.sessionId)?.projections
    if (hints === undefined) return undefined
    return {
      kind: hints.kind,
      asOfSeq: hints.asOfSeq,
      values: encodeProjectionValues(target.nodeId, hints.values),
    }
  }

  updateActiveRow(
    id: string,
    patch: {
      title?: string
      cwd?: string
      running?: boolean
      updatedAt?: number
      blank?: boolean
      projectionValues?: Readonly<Record<string, unknown>>
    },
  ): void {
    const row = this.rows.get(id)
    if (row === undefined) return
    const next: ActiveRow = {
      ...row,
      ...(patch.title === undefined ? {} : { title: patch.title }),
      ...(patch.cwd === undefined ? {} : { cwd: patch.cwd }),
      ...(patch.running === undefined ? {} : { running: patch.running }),
      ...(patch.updatedAt === undefined ? {} : { updatedAt: patch.updatedAt }),
      ...(patch.blank === undefined ? {} : { blank: patch.blank }),
      ...(patch.projectionValues === undefined ? {} : { projectionValues: patch.projectionValues }),
    }
    if (
      next.title === row.title &&
      next.cwd === row.cwd &&
      next.running === row.running &&
      next.updatedAt === row.updatedAt &&
      next.blank === row.blank &&
      JSON.stringify(next.projectionValues) === JSON.stringify(row.projectionValues)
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
      ...((catalogSession?.workspaceId === undefined
        ? existing?.workspaceId
        : encodeWorkspace(target.nodeId, catalogSession.workspaceId)) === undefined
        ? {}
        : {
            workspaceId:
              catalogSession?.workspaceId === undefined
                ? existing?.workspaceId
                : encodeWorkspace(target.nodeId, catalogSession.workspaceId),
          }),
      ...((catalogSession?.parentSessionId === undefined
        ? existing?.parentSessionId
        : encodeTarget({ nodeId: target.nodeId, sessionId: catalogSession.parentSessionId })) ===
      undefined
        ? {}
        : {
            parentSessionId:
              catalogSession?.parentSessionId === undefined
                ? existing?.parentSessionId
                : encodeTarget({
                    nodeId: target.nodeId,
                    sessionId: catalogSession.parentSessionId,
                  }),
          }),
      ...(catalogSession === undefined
        ? existing?.archived === undefined
          ? {}
          : { archived: existing.archived }
        : { archived: this.archivedOverrides.get(id) ?? catalogSession.archived }),
      ...(catalogSession === undefined
        ? existing?.attention === undefined
          ? {}
          : { attention: existing.attention }
        : { attention: catalogSession.attention }),
      ...((catalogSession?.role ?? existing?.role) === undefined
        ? {}
        : { role: catalogSession?.role ?? existing?.role }),
      ...((catalogSession?.projections === undefined
        ? existing?.projectionValues
        : encodeProjectionValues(target.nodeId, catalogSession.projections.values)) === undefined
        ? {}
        : {
            projectionValues:
              catalogSession?.projections === undefined
                ? existing?.projectionValues
                : encodeProjectionValues(target.nodeId, catalogSession.projections.values),
          }),
      ...(typeof catalogSession?.projections?.values.sessionListMetadata === 'object' &&
      catalogSession.projections.values.sessionListMetadata !== null &&
      'blank' in catalogSession.projections.values.sessionListMetadata
        ? {
            blank:
              (catalogSession.projections.values.sessionListMetadata as { blank?: unknown })
                .blank === true,
          }
        : existing?.blank === undefined
          ? {}
          : { blank: existing.blank }),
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
    const snapshot = this.host.catalog.getSnapshot()
    const catalogs: RemoteCatalog[] = [
      ...(snapshot.local === undefined ? [] : [snapshot.local]),
      ...snapshot.peers.flatMap((peer) => (peer.catalog === undefined ? [] : [peer.catalog])),
    ]
    for (const catalog of catalogs) {
      if (catalog.nodeId === this.host.state.getSnapshot().localNodeId) continue
      for (const row of [...catalog.sessions, ...catalog.subagents]) {
        const id = encodeTarget({ nodeId: catalog.nodeId, sessionId: row.sessionId })
        const target = targetFromSession(row, catalog)
        const existing = this.rows.get(id)
        if (existing === undefined) changed = true
        this.targets.set(id, target)
        const projectionValues =
          row.projections === undefined
            ? existing?.projectionValues
            : encodeProjectionValues(catalog.nodeId, row.projections.values)
        const metadata = projectionValues?.sessionListMetadata as
          | { readonly blank?: unknown }
          | undefined
        const blank =
          row.blank === true || metadata?.blank === true
            ? true
            : row.blank === false || metadata?.blank === false
              ? false
              : existing?.blank
        this.rows.set(id, {
          ...(existing ?? {}),
          target,
          title: row.title || existing?.title || row.sessionId,
          running: row.running,
          ...(blank === undefined ? {} : { blank }),
          ...((row.cwd ?? existing?.cwd) === undefined ? {} : { cwd: row.cwd ?? existing?.cwd }),
          ...((row.updatedAt ?? existing?.updatedAt) === undefined
            ? {}
            : { updatedAt: row.updatedAt ?? existing?.updatedAt }),
          ...(row.workspaceId === undefined
            ? {}
            : {
                workspaceId: encodeWorkspace(catalog.nodeId, row.workspaceId),
              }),
          ...(row.parentSessionId === undefined
            ? {}
            : {
                parentSessionId: encodeTarget({
                  nodeId: catalog.nodeId,
                  sessionId: row.parentSessionId,
                }),
              }),
          archived: this.archivedOverrides.get(id) ?? row.archived,
          attention: row.attention,
          ...(row.role === undefined ? {} : { role: row.role }),
          ...(projectionValues === undefined ? {} : { projectionValues }),
        })
      }
    }
    for (const [id, row] of this.rows) {
      const target = this.resolveTarget(id)
      if (target === null) continue
      const catalogSession = this.findCatalogSession(target.nodeId, target.sessionId)
      if (catalogSession === undefined) continue
      const nextTitle = catalogSession.title || row.title
      const nextRunning = catalogSession.running
      const nextCwd = catalogSession.cwd ?? row.cwd
      const nextUpdated = catalogSession.updatedAt ?? row.updatedAt
      const catalogProjectionValues =
        catalogSession.projections === undefined
          ? undefined
          : encodeProjectionValues(target.nodeId, catalogSession.projections.values)
      const nextProjectionValues = catalogProjectionValues ?? row.projectionValues
      const metadata = catalogProjectionValues?.sessionListMetadata as
        | { readonly blank?: unknown }
        | undefined
      const nextBlank =
        catalogSession.blank === undefined && metadata === undefined
          ? row.blank
          : catalogSession.blank === true || metadata?.blank === true
      if (
        nextTitle !== row.title ||
        nextRunning !== row.running ||
        nextCwd !== row.cwd ||
        nextUpdated !== row.updatedAt ||
        nextBlank !== row.blank ||
        JSON.stringify(nextProjectionValues) !== JSON.stringify(row.projectionValues)
      ) {
        this.rows.set(id, {
          ...row,
          target: { ...target, title: nextTitle },
          title: nextTitle,
          running: nextRunning,
          ...(nextCwd === undefined ? {} : { cwd: nextCwd }),
          ...(nextUpdated === undefined ? {} : { updatedAt: nextUpdated }),
          ...(nextBlank === undefined ? {} : { blank: nextBlank }),
          ...(nextProjectionValues === undefined ? {} : { projectionValues: nextProjectionValues }),
        })
        changed = true
      }
      const session = this.sessions.get(id)
      if (session !== undefined) {
        session.handleDirectory(nextCwd)
        if (catalogSession.projections !== undefined) {
          session.applyHostProjections(catalogSession.projections)
        }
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
    const ids = [...base.ids]
    const projectionsBySession: Record<string, unknown> = {
      ...(base.projectionsBySession ?? {}),
    }
    for (const [id, row] of this.rows) {
      if (!ids.includes(id)) ids.push(id)
      const info = this.native.retainInfo(id)?.getSnapshot() ?? { retainedBy: {} }
      byId[id] = {
        id,
        displayTitle: row.title,
        title: row.title,
        running: row.running,
        blank: row.blank ?? false,
        updatedAt: row.updatedAt ?? 0,
        agentAvailable: true,
        retainedBy: info.retainedBy,
        ...(row.workspaceId === undefined ? {} : { workspaceId: row.workspaceId }),
        ...(row.parentSessionId === undefined ? {} : { parentSessionId: row.parentSessionId }),
        ...(row.parentSessionId === undefined ? {} : { parentId: row.parentSessionId }),
        ...(row.role === undefined
          ? {}
          : { origin: row.role === 'helper' ? 'subagent' : undefined }),
        ...(row.projectionValues === undefined ? {} : { projectionValues: row.projectionValues }),
        ...(row.cwd === undefined ? {} : { cwd: row.cwd }),
      }
      projectionsBySession[id] = {
        values: row.projectionValues ?? {},
        state: 'ready',
        error: null,
      }
    }
    return { ...base, ids, byId, projectionsBySession }
  }

  private publishList(): void {
    this.rawSet(this.mergeList())
  }

  /** Publish the active remote target when the native UI selects one. */
  markActive(target: RemoteTarget | null): void {
    const previous = this.active.getSnapshot()
    this.active.set(target)
    const previousKey =
      previous === null ? null : `${previous.nodeId}\u0000${previous.instanceId ?? ''}`
    const nextKey = target === null ? null : `${target.nodeId}\u0000${target.instanceId ?? ''}`
    if (previousKey !== nextKey) {
      try {
        const directories = this.scope?.get('modelDirectories') as
          | { refreshCatalog?: () => Promise<void> }
          | undefined
        void directories?.refreshCatalog?.().catch(() => undefined)
      } catch {
        // Model selection refresh is optional for this composition.
      }
    }
  }

  private syncNativeAdapters(): void {
    const scope = this.scope
    if (scope === undefined) return
    try {
      const remote = (() => {
        try {
          return (scope.get('remote') ?? {}) as {
            forgePanel?: unknown
            worktreeUi?: unknown
            session?: unknown
            workspace?: unknown
            userQuestions?: unknown
            agentPresets?: unknown
            models?: unknown
          }
        } catch {
          return {}
        }
      })() as {
        forgePanel?: unknown
        worktreeUi?: unknown
        session?: unknown
        workspace?: unknown
        userQuestions?: unknown
        agentPresets?: unknown
        models?: unknown
      }
      if (typeof remote === 'object') {
        const namespaceOf = (name: string, fallback: () => unknown): unknown => {
          try {
            const direct = scope.get(`remote:${name}`)
            if (direct !== undefined) return direct
          } catch {
            // Fall through to the remote service's associated property.
          }
          try {
            return fallback()
          } catch {
            // A namespace absent from this composition stays untouched.
            return undefined
          }
        }
        const attempt = (run: () => void): void => {
          try {
            run()
          } catch {
            // One unavailable namespace must not block the remaining native routes.
          }
        }
        attempt(() => this.wrapRemoteEventsService(remote))
        attempt(() =>
          this.wrapSessionUiNamespace(
            namespaceOf('forgePanel', () => remote.forgePanel),
            'forge',
          ),
        )
        attempt(() =>
          this.wrapSessionUiNamespace(
            namespaceOf('worktreeUi', () => remote.worktreeUi),
            'worktree',
          ),
        )
        attempt(() => this.wrapSessionNamespace(namespaceOf('session', () => remote.session)))
        attempt(() => this.wrapWorkspaceNamespace(namespaceOf('workspace', () => remote.workspace)))
        attempt(() =>
          this.wrapUserQuestionsNamespace(namespaceOf('userQuestions', () => remote.userQuestions)),
        )
        attempt(() =>
          this.wrapAgentPresetsNamespace(namespaceOf('agentPresets', () => remote.agentPresets)),
        )
        attempt(() => this.wrapModelsNamespace(namespaceOf('models', () => remote.models)))
      }
    } catch {
      // A composition without the Forge/worktree namespaces keeps the native surfaces.
    }
    try {
      const workspaces = scope.get('workspaces') as
        | { checkResources?: (...args: unknown[]) => unknown }
        | undefined
      if (
        workspaces !== undefined &&
        workspaces !== null &&
        typeof workspaces.checkResources === 'function'
      ) {
        this.wrapWorkspaces(workspaces)
      }
    } catch {
      // The workspace controller is optional in headless compositions.
    }
    try {
      const conversation = scope.get('conversation') as
        | {
            blocks?: {
              set(sessionId: string, block: { readonly reason: string } | undefined): void
            }
          }
        | undefined
      if (conversation?.blocks !== undefined) {
        this.composerBlocks = conversation.blocks
        this.syncOfflineBlocks()
      }
    } catch {
      // Without the conversation service offline sessions stay runnable with an explicit error.
    }
    try {
      this.wrapRemoteAccessService(scope.get('remoteAccess'))
    } catch {
      // A composition without remote access keeps the native answers.
    }
    try {
      if (!this.fileUploadWrapped) {
        const fileUpload = scope.get('fileUpload') as Record<string, unknown> | undefined
        if (fileUpload !== undefined && fileUpload !== null && typeof fileUpload === 'object') {
          this.fileUploadWrapped = true
          for (const key of ['upload', 'uploadImage'] as const) {
            const value = fileUpload[key]
            if (typeof value !== 'function') continue
            const original = (value as (...args: unknown[]) => unknown).bind(fileUpload)
            const wrapped = (...args: unknown[]): unknown =>
              this.routeFileUpload(key, original, args)
            this.replaceNamespaceMethod(fileUpload, key, wrapped)
          }
        }
      }
    } catch {
      // Without the file-upload service native uploads keep their local behavior.
    }
  }

  private async routeFileUpload(
    method: 'upload' | 'uploadImage',
    original: (...args: unknown[]) => unknown,
    args: readonly unknown[],
  ): Promise<unknown> {
    const sessionId = typeof args[0] === 'string' ? args[0] : undefined
    const decoded = sessionId === undefined ? null : decodeTarget(sessionId)
    if (decoded === null) return original(...args)
    const bytes = await uploadBytesOf(args[1])
    if (bytes === null) {
      return this.errorResult('invalid-request', 'upload data is not readable')
    }
    const name = method === 'uploadImage' ? args[3] : args[2]
    const mediaType = method === 'uploadImage' ? args[2] : undefined
    const signal = method === 'uploadImage' ? args[4] : args[3]
    const response = await this.performRemoteAction(
      decoded.nodeId,
      {
        action: method === 'uploadImage' ? 'uploadImage' : 'upload',
        sessionId: decoded.sessionId,
        data: bytesToBase64(bytes),
        ...(typeof name === 'string' ? { name } : {}),
        ...(typeof mediaType === 'string' ? { mediaType } : {}),
      },
      typeof signal === 'object' &&
        signal !== null &&
        typeof (signal as { readonly aborted?: unknown }).aborted === 'boolean'
        ? (signal as AbortSignal)
        : undefined,
    )
    if (!response.ok) return response
    return { ok: true, value: response.result }
  }

  private syncOfflineBlocks(): void {
    if (this.composerBlocks === undefined) return
    const snapshot = this.host.catalog.getSnapshot()
    const peers = new Map(snapshot.peers.map((peer) => [peer.nodeId, peer]))
    for (const [id, session] of this.sessions) {
      const target = this.targets.get(id)
      if (target === undefined) continue
      const peer = peers.get(target.nodeId)
      const offline = peer !== undefined && peer.reachable === false
      if (offline) {
        session.markOffline()
        if (!this.blockedOffline.has(id)) {
          this.blockedOffline.add(id)
          this.composerBlocks.set(id, {
            reason: this.translate(
              'Remote PC is offline; history is read-only. Reconnect to continue.',
            ),
          })
        }
      } else if (this.blockedOffline.delete(id)) {
        this.composerBlocks.set(id, undefined)
      }
    }
  }

  private claimNamespace(key: string): boolean {
    if (this.wrappedNamespaceFlags.has(key)) return false
    this.wrappedNamespaceFlags.add(key)
    return true
  }

  private replaceNamespaceMethod(
    record: Record<string, unknown>,
    key: string,
    wrapped: (...args: unknown[]) => unknown,
  ): void {
    const descriptor = Object.getOwnPropertyDescriptor(record, key)
    try {
      // Typert installs namespace methods as getter-only accessors, so plain
      // assignment throws; replace the descriptor and restore it on dispose.
      Object.defineProperty(record, key, {
        configurable: true,
        enumerable: true,
        writable: true,
        value: wrapped,
      })
    } catch {
      return
    }
    this.adapterUndo.push(() => {
      const current = Object.getOwnPropertyDescriptor(record, key)
      if (current === undefined || current.value !== wrapped) return
      if (descriptor !== undefined) Object.defineProperty(record, key, descriptor)
      else delete record[key]
    })
  }

  private wrapSessionUiNamespace(namespace: unknown, kind: 'forge' | 'worktree'): void {
    if (
      typeof namespace !== 'object' ||
      namespace === null ||
      !this.claimNamespace(`session-ui:${kind}`)
    ) {
      return
    }
    const record = namespace as Record<string, unknown>
    for (const key of Object.keys(record)) {
      const value = record[key]
      if (typeof value !== 'function') continue
      const original = (value as (...args: unknown[]) => unknown).bind(namespace)
      const wrapped = (...args: unknown[]): unknown => {
        const sessionId = typeof args[0] === 'string' ? args[0] : undefined
        if (sessionId === undefined || !this.isRemoteSessionId(sessionId)) {
          return original(...args)
        }
        if (key === 'follow') {
          return this.remoteSessionUiFollow(kind, sessionId, args[1] as AbortSignal | undefined)
        }
        if (key === 'revisit' || key === 'refresh') {
          void this.fetchRemoteSessionUi(sessionId, kind, true)
          return Promise.resolve({ ok: true, value: null })
        }
        return Promise.resolve({
          ok: false,
          error: {
            code: 'remote-session-action-unsupported',
            message: `remote ${kind} action ${key} is not routed yet`,
          },
        })
      }
      this.replaceNamespaceMethod(record, key, wrapped)
    }
  }

  private async fetchRemoteSessionUi(
    sessionId: string,
    kind: 'forge' | 'worktree',
    revisit = false,
  ): Promise<SessionUiSnapshot> {
    const target = this.resolveTarget(sessionId)
    if (target === null) return { available: false, state: null }
    return await fetchSessionUi(
      target.nodeId,
      target.sessionId,
      kind,
      {
        ...(target.clusterId === undefined ? {} : { clusterId: target.clusterId }),
        ...(target.profileId === undefined ? {} : { profileId: target.profileId }),
        ...(target.instanceId === undefined ? {} : { instanceId: target.instanceId }),
      },
      revisit,
    )
  }

  private remoteSessionUiFollow(
    kind: 'forge' | 'worktree',
    sessionId: string,
    signal: AbortSignal | undefined,
  ): {
    [Symbol.asyncIterator](): AsyncIterator<unknown>
    dispose(): void
  } {
    const controller = new AbortController()
    const stop = (): void => {
      controller.abort()
    }
    if (signal?.aborted === true) controller.abort()
    else signal?.addEventListener('abort', stop, { once: true })
    let last: string | undefined
    const bridge = this
    const iterable = (async function* (): AsyncGenerator<unknown> {
      while (!controller.signal.aborted) {
        try {
          const snapshot = await bridge.fetchRemoteSessionUi(sessionId, kind)
          if (snapshot.available && snapshot.state !== null && snapshot.state !== undefined) {
            const key = JSON.stringify(snapshot.state)
            if (key !== last) {
              last = key
              yield snapshot.state
            }
          }
        } catch {
          // The native panel stays mounted; a later poll retries the owning PC.
        }
        if (controller.signal.aborted) break
        await new Promise<void>((resolve) => {
          const timer = setTimeout(() => {
            controller.signal.removeEventListener('abort', onAbort)
            resolve()
          }, 800)
          const onAbort = (): void => {
            clearTimeout(timer)
            resolve()
          }
          controller.signal.addEventListener('abort', onAbort, { once: true })
        })
      }
    })()
    return {
      [Symbol.asyncIterator]: () => iterable,
      dispose: () => {
        controller.abort()
        signal?.removeEventListener('abort', stop)
      },
    }
  }

  private wrapWorkspaces(service: { checkResources?: (...args: unknown[]) => unknown }): void {
    if (this.workspacesWrapped) return
    this.workspacesWrapped = true
    this.wrappedWorkspacesService = service
    const record = service as Record<string, unknown>
    const undo: (() => void)[] = []
    const listSource = record.list as
      | { getSnapshot?: () => unknown; subscribe?: (listener: () => void) => () => void }
      | undefined
    if (listSource !== undefined && typeof listSource.getSnapshot === 'function') {
      const originalGet = listSource.getSnapshot.bind(listSource)
      const originalSubscribe = listSource.subscribe?.bind(listSource)
      const getSnapshot = (): unknown => {
        const local = originalGet()
        const catalog = this.host.catalog.getSnapshot()
        if (
          this.lastWorkspaceView !== undefined &&
          this.lastWorkspaceView.local === local &&
          this.lastWorkspaceView.catalog === catalog
        ) {
          return this.lastWorkspaceView.merged
        }
        const merged = this.mergeWorkspaceSnapshot(local, catalog)
        this.lastWorkspaceView = { local, catalog, merged }
        return merged
      }
      const subscribe =
        originalSubscribe === undefined
          ? (listener: () => void): (() => void) => {
              this.workspaceListeners.add(listener)
              return () => this.workspaceListeners.delete(listener)
            }
          : (listener: () => void): (() => void) => {
              const offLocal = originalSubscribe(listener)
              this.workspaceListeners.add(listener)
              return () => {
                offLocal()
                this.workspaceListeners.delete(listener)
              }
            }
      try {
        listSource.getSnapshot = getSnapshot
        listSource.subscribe = subscribe
        undo.push(() => {
          listSource.getSnapshot = originalGet
          if (originalSubscribe !== undefined) listSource.subscribe = originalSubscribe
        })
      } catch {
        // A frozen source object keeps its native behavior.
      }
    }
    const envSource = record.environments as
      | { getSnapshot?: () => unknown; subscribe?: (listener: () => void) => () => void }
      | undefined
    if (envSource !== undefined && typeof envSource.getSnapshot === 'function') {
      const originalGet = envSource.getSnapshot.bind(envSource)
      const originalSubscribe = envSource.subscribe?.bind(envSource)
      const getSnapshot = (): unknown => {
        const local = originalGet()
        const catalog = this.host.catalog.getSnapshot()
        if (
          this.lastEnvironmentView !== undefined &&
          this.lastEnvironmentView.local === local &&
          this.lastEnvironmentView.catalog === catalog
        ) {
          return this.lastEnvironmentView.merged
        }
        const merged = this.mergeEnvironmentSnapshot(local, catalog)
        this.lastEnvironmentView = { local, catalog, merged }
        return merged
      }
      const subscribe =
        originalSubscribe === undefined
          ? (listener: () => void): (() => void) => {
              this.workspaceListeners.add(listener)
              return () => this.workspaceListeners.delete(listener)
            }
          : (listener: () => void): (() => void) => {
              const offLocal = originalSubscribe(listener)
              this.workspaceListeners.add(listener)
              return () => {
                offLocal()
                this.workspaceListeners.delete(listener)
              }
            }
      try {
        envSource.getSnapshot = getSnapshot
        envSource.subscribe = subscribe
        undo.push(() => {
          envSource.getSnapshot = originalGet
          if (originalSubscribe !== undefined) envSource.subscribe = originalSubscribe
        })
      } catch {
        // A frozen source object keeps its native behavior.
      }
    }
    const original = service.checkResources
    if (typeof original === 'function') {
      const bound = original.bind(service)
      const wrapped = (resources: unknown): unknown => {
        if (!Array.isArray(resources)) return bound(resources)
        const local: unknown[] = []
        let remoteCount = 0
        for (const resource of resources) {
          const path =
            typeof resource === 'object' &&
            resource !== null &&
            'path' in resource &&
            typeof (resource as { path?: unknown }).path === 'string'
              ? (resource as { path: string }).path
              : undefined
          if (path !== undefined && this.isRemotePath(path)) remoteCount += 1
          else local.push(resource)
        }
        if (remoteCount === 0) return bound(resources)
        if (local.length === 0) return Promise.resolve(true)
        return bound(local)
      }
      try {
        service.checkResources = wrapped
        undo.push(() => {
          if (service.checkResources === wrapped) service.checkResources = original
        })
      } catch {
        // A frozen service keeps its native behavior.
      }
    }
    this.adapterUndo.push(() => {
      for (const restore of undo.reverse()) restore()
      this.workspacesWrapped = false
      if (this.wrappedWorkspacesService === service) this.wrappedWorkspacesService = undefined
    })
  }

  private remoteCatalogs(snapshot = this.host.catalog.getSnapshot()): RemoteCatalog[] {
    const localNodeId = this.host.state.getSnapshot().localNodeId
    return [
      ...(snapshot.local === undefined ? [] : [snapshot.local]),
      ...snapshot.peers.flatMap((peer) => (peer.catalog === undefined ? [] : [peer.catalog])),
    ].filter((catalog) => catalog.nodeId !== localNodeId)
  }

  private mergeWorkspaceSnapshot(local: unknown, catalogSnapshot: unknown): unknown {
    void catalogSnapshot
    const base = (typeof local === 'object' && local !== null ? local : {}) as Record<
      string,
      unknown
    >
    const localItems = Array.isArray(base.items) ? (base.items as Record<string, unknown>[]) : []
    const items = localItems.filter((item) => {
      const id = item.workspaceId
      return typeof id !== 'string' || decodeWorkspace(id) === null
    })
    const archived = Array.isArray(base.archivedSessionIds)
      ? [...(base.archivedSessionIds as string[])]
      : []
    const pinned = Array.isArray(base.pinnedSessionIds)
      ? [...(base.pinnedSessionIds as string[])]
      : []
    const seenWorkspaces = new Set(items.map((item) => String(item.workspaceId)))
    const seenArchived = new Set(archived)
    const seenPinned = new Set(pinned)
    for (const catalog of this.remoteCatalogs()) {
      const nodeId = catalog.nodeId
      const stamp = new Date(catalog.generatedAt || 0).toISOString()
      for (const workspace of catalog.workspaces) {
        const id = encodeWorkspace(nodeId, workspace.id)
        if (seenWorkspaces.has(id)) continue
        const environment = workspace.environment
        const catalogEnvironment =
          workspace.defaultEnvironmentId === undefined
            ? undefined
            : catalog.environments?.find((env) => env.id === workspace.defaultEnvironmentId)
        const resources = environment?.resources ?? catalogEnvironment?.resources ?? []
        const rawEnvironmentId =
          workspace.defaultEnvironmentId ??
          environment?.id ??
          catalogEnvironment?.id ??
          environment?.id ??
          workspace.id
        const path = workspace.path ?? resources[0]?.path ?? ''
        const sessionIds = new Set(
          (workspace.sessionIds ?? []).map((sessionId) => encodeTarget({ nodeId, sessionId })),
        )
        for (const row of [...catalog.sessions, ...catalog.subagents]) {
          if (row.workspaceId === workspace.id) {
            sessionIds.add(encodeTarget({ nodeId, sessionId: row.sessionId }))
          }
        }
        items.push({
          workspaceId: id,
          defaultEnvironmentId: encodeEnvironment(nodeId, rawEnvironmentId),
          path: path === '' ? stamp : path,
          title: `☁ ${workspace.title} · ${catalog.hostName ?? nodeId}`,
          sessionIds: [...sessionIds],
          createdAt: stamp,
          updatedAt: stamp,
          remote: {
            nodeId,
            hostName: catalog.hostName ?? nodeId,
            workspaceId: workspace.id,
            reachable:
              this.host.catalog.getSnapshot().peers.find((peer) => peer.nodeId === nodeId)
                ?.reachable === true,
          },
        })
        seenWorkspaces.add(id)
      }
      for (const row of [...catalog.sessions, ...catalog.subagents]) {
        const id = encodeTarget({ nodeId, sessionId: row.sessionId })
        const override = this.archivedOverrides.get(id)
        const archivedState = override ?? row.archived
        if (archivedState && !seenArchived.has(id)) {
          archived.push(id)
          seenArchived.add(id)
        } else if (!archivedState) {
          const index = archived.indexOf(id)
          if (index !== -1) archived.splice(index, 1)
          seenArchived.delete(id)
        }
        const pinnedOverride = this.pinnedOverrides.get(id)
        const isPinned = pinnedOverride ?? row.pinned === true
        if (isPinned && !seenPinned.has(id)) {
          pinned.unshift(id)
          seenPinned.add(id)
        } else if (!isPinned) {
          const index = pinned.indexOf(id)
          if (index !== -1) pinned.splice(index, 1)
          seenPinned.delete(id)
        }
      }
    }
    for (const [id, value] of this.archivedOverrides) {
      if (decodeTarget(id) === null) continue
      if (value && !seenArchived.has(id)) {
        archived.push(id)
        seenArchived.add(id)
      } else if (!value) {
        const index = archived.indexOf(id)
        if (index !== -1) archived.splice(index, 1)
        seenArchived.delete(id)
      }
    }
    for (const [id, value] of this.pinnedOverrides) {
      if (decodeTarget(id) === null) continue
      if (value && !seenPinned.has(id)) {
        pinned.unshift(id)
        seenPinned.add(id)
      } else if (!value) {
        const index = pinned.indexOf(id)
        if (index !== -1) pinned.splice(index, 1)
        seenPinned.delete(id)
      }
    }
    return { ...base, items, archivedSessionIds: archived, pinnedSessionIds: pinned }
  }

  private mergeEnvironmentSnapshot(local: unknown, catalogSnapshot: unknown): unknown {
    void catalogSnapshot
    const base = Array.isArray(local) ? [...(local as unknown[])] : []
    const seen = new Set<string>()
    for (const catalog of this.remoteCatalogs()) {
      const stamp = new Date(catalog.generatedAt || 0).toISOString()
      const environments = [...(catalog.environments ?? [])]
      for (const workspace of catalog.workspaces) {
        if (workspace.environment === undefined) continue
        if (!environments.some((env) => env.id === workspace.environment?.id)) {
          environments.push(workspace.environment)
        }
      }
      for (const environment of environments) {
        const id = encodeEnvironment(catalog.nodeId, environment.id)
        if (seen.has(id)) continue
        seen.add(id)
        base.push({
          environmentId: id,
          resources: environment.resources,
          createdAt: stamp,
          updatedAt: stamp,
        })
      }
    }
    return base
  }

  private notifyWorkspaces(): void {
    for (const listener of [...this.workspaceListeners]) listener()
  }

  private invalidateWorkspaceCache(): void {
    this.lastWorkspaceView = undefined
    this.lastEnvironmentView = undefined
  }

  private remoteWorkspaceView(nodeId: string, workspaceId: string): Record<string, unknown> {
    const catalog = this.remoteCatalogs().find((item) => item.nodeId === nodeId)
    const workspace = catalog?.workspaces.find((item) => item.id === workspaceId)
    const stamp = new Date(catalog?.generatedAt ?? 0).toISOString()
    const environment = workspace?.environment
    const rawEnvironmentId =
      workspace?.defaultEnvironmentId ?? environment?.id ?? `workspace:${workspaceId}`
    const sessionIds = (workspace?.sessionIds ?? []).map((sessionId) =>
      encodeTarget({ nodeId, sessionId }),
    )
    return {
      workspaceId: encodeWorkspace(nodeId, workspaceId),
      defaultEnvironmentId: encodeEnvironment(nodeId, rawEnvironmentId),
      path: workspace?.path ?? environment?.resources[0]?.path ?? stamp,
      title: workspace?.title ?? workspaceId,
      sessionIds,
      createdAt: stamp,
      updatedAt: stamp,
    }
  }

  private currentArchived(): string[] {
    const snapshot = this.wrappedWorkspacesService as
      | {
          list?: {
            getSnapshot?: () => { readonly archivedSessionIds?: readonly string[] }
          }
        }
      | undefined
    const value = snapshot?.list?.getSnapshot?.().archivedSessionIds ?? []
    return [...value]
  }

  private currentPinned(): string[] {
    const snapshot = this.wrappedWorkspacesService as
      | {
          list?: {
            getSnapshot?: () => { readonly pinnedSessionIds?: readonly string[] }
          }
        }
      | undefined
    const value = snapshot?.list?.getSnapshot?.().pinnedSessionIds ?? []
    return [...value]
  }

  private errorResult(
    code: string,
    message: string,
  ): {
    readonly ok: false
    readonly error: { readonly code: string; readonly message: string }
  } {
    return { ok: false, error: { code, message } }
  }

  private addressForNode(nodeId: string): {
    readonly clusterId?: string
    readonly profileId?: string
    readonly instanceId?: string
  } {
    const catalog = this.remoteCatalogs().find((item) => item.nodeId === nodeId)
    return {
      ...(catalog?.clusterId === undefined ? {} : { clusterId: catalog.clusterId }),
      ...(catalog?.profileId === undefined ? {} : { profileId: catalog.profileId }),
      ...(catalog?.instanceId === undefined ? {} : { instanceId: catalog.instanceId }),
    }
  }

  private wrapRemoteAccessService(service: unknown): void {
    if (this.remoteAccessWrapped) return
    if (typeof service !== 'object' || service === null) return
    const record = service as Record<string, unknown>
    if (typeof record.source !== 'function') return
    this.remoteAccessWrapped = true
    const original = (record.source as (...args: unknown[]) => unknown).bind(service)
    const wrapped = (...args: unknown[]): unknown => {
      const [kind, id, action] = args
      if (kind === 'workspace' && typeof id === 'string') {
        const decoded = decodeWorkspace(id)
        if (decoded !== null) {
          return this.remoteWorkspaceAccess(decoded.nodeId, decoded.workspaceId, String(action))
        }
      }
      return original(...args)
    }
    this.replaceNamespaceMethod(record, 'source', wrapped)
  }

  private remoteWorkspaceAccess(
    nodeId: string,
    workspaceId: string,
    action: string,
  ): { getSnapshot(): boolean; subscribe(listener: () => void): () => void } {
    const read = (): boolean => {
      const peer = this.host.catalog.getSnapshot().peers.find((item) => item.nodeId === nodeId)
      if (peer === undefined || peer.reachable !== true || peer.catalog === undefined) return false
      if (!peer.catalog.workspaces.some((workspace) => workspace.id === workspaceId)) return false
      if (action === 'session/create') return peer.catalog.capabilities?.create !== false
      return false
    }
    return { getSnapshot: read, subscribe: (listener) => this.host.catalog.subscribe(listener) }
  }

  capabilityRefusal(
    nodeId: string,
    body: Record<string, unknown>,
  ): { readonly code: string; readonly message: string } | undefined {
    const action = body.action
    if (typeof action !== 'string') return undefined
    let capability = ACTION_CAPABILITIES[action]
    if (capability === undefined) return undefined
    if (action === 'prompt' && body.mode === 'steer') capability = 'steer'
    const snapshot = this.host.catalog.getSnapshot()
    const localNodeId = this.host.state.getSnapshot().localNodeId
    const catalog =
      nodeId === localNodeId
        ? snapshot.local
        : snapshot.peers.find((peer) => peer.nodeId === nodeId)?.catalog
    if (catalog?.capabilities?.[capability] !== false) return undefined
    return {
      code: 'capability-unavailable',
      message: this.translate('The owning PC does not advertise {capability} for this session.', {
        capability,
      }),
    }
  }

  requestIdFor(
    nodeId: string,
    body: Record<string, unknown>,
  ): { readonly requestId: string; readonly signature?: string } {
    if (typeof body.requestId === 'string' && body.requestId !== '') {
      return { requestId: body.requestId }
    }
    const signature = actionSignature(nodeId, body)
    const existing = this.unknownRequestIds.get(signature)
    if (existing !== undefined) return { requestId: existing, signature }
    const requestId =
      typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
        ? crypto.randomUUID()
        : `ra-${Date.now()}`
    return { requestId, signature }
  }

  trackActionOutcome(signature: string | undefined, requestId: string, uncertain: boolean): void {
    if (signature === undefined) return
    if (uncertain) {
      this.unknownRequestIds.set(signature, requestId)
    } else if (this.unknownRequestIds.get(signature) === requestId) {
      this.unknownRequestIds.delete(signature)
    }
  }

  private async performRemoteAction(
    nodeId: string,
    body: Record<string, unknown>,
    signal?: AbortSignal,
  ): Promise<
    | { readonly ok: true; readonly result: unknown }
    | { readonly ok: false; readonly error: { readonly code: string; readonly message: string } }
  > {
    const unavailable = this.capabilityRefusal(nodeId, body)
    if (unavailable !== undefined) return { ok: false, error: unavailable }
    const { requestId, signature } = this.requestIdFor(nodeId, body)
    try {
      const outcome = await sessionAction(
        nodeId,
        { ...body, requestId },
        this.addressForNode(nodeId),
        signal,
      )
      if (outcome.outcome !== 'accepted') {
        this.trackActionOutcome(signature, requestId, outcome.outcome === 'unknown')
        return this.errorResult(
          outcome.code ??
            (outcome.outcome === 'refused' ? 'remote-action-refused' : 'delivery-unknown'),
          outcome.message ?? `remote action ${outcome.outcome}`,
        )
      }
      this.trackActionOutcome(signature, requestId, false)
      return { ok: true, result: outcome.result }
    } catch (error) {
      const cause = error as { code?: unknown; message?: unknown; name?: unknown }
      const code =
        typeof cause.code === 'string'
          ? cause.code
          : cause.name === 'AbortError'
            ? 'aborted'
            : 'delivery-unknown'
      this.trackActionOutcome(signature, requestId, !DEFINITE_ACTION_CODES.has(code))
      return this.errorResult(
        code,
        typeof cause.message === 'string' ? cause.message : 'remote action failed',
      )
    }
  }

  capturePendingInteractions(
    target: RemoteTarget,
    interactions: readonly BridgeInteraction[],
  ): void {
    this.pendingInteractions.set(`${target.nodeId}\u0000${target.sessionId}`, interactions)
    this.reconcileInteractionPresentations(target)
  }

  private wrapRemoteEventsService(remote: unknown): void {
    if (this.remoteEventsWrapped) return
    if (typeof remote !== 'object' || remote === null) return
    const record = remote as Record<string, unknown>
    if (typeof record.$on !== 'function') return
    this.remoteEventsWrapped = true
    const traced = record as unknown as { readonly [key: symbol]: unknown }
    const target = (traced[Symbol.for('cordis.original')] ?? record) as Record<string, unknown>
    const prototype = Object.getPrototypeOf(target) as Record<string, unknown> | null
    const original = (
      prototype !== null && typeof prototype.$on === 'function' ? prototype.$on : target.$on
    ) as (this: unknown, event: unknown, listener: unknown) => unknown
    const bridge = this
    const wrapped = function (this: unknown, event: unknown, listener: unknown): unknown {
      const dispose = original.call(this, event, listener)
      if (
        (event !== 'approval/request' && event !== 'user-questions/request') ||
        typeof listener !== 'function'
      ) {
        return dispose
      }
      let listeners = bridge.remoteEventListeners.get(event)
      if (listeners === undefined) {
        listeners = new Set()
        bridge.remoteEventListeners.set(event, listeners)
      }
      const registered = listener as (...args: unknown[]) => unknown
      listeners.add(registered)
      bridge.suppressedInteractions.clear()
      bridge.reconcileAllInteractionPresentations()
      return () => {
        listeners?.delete(registered)
        if (typeof dispose === 'function') dispose()
      }
    }
    this.replaceNamespaceMethod(record, '$on', wrapped)
  }

  private reconcileAllInteractionPresentations(): void {
    for (const target of this.targets.values()) {
      this.reconcileInteractionPresentations(target)
    }
  }

  private interactionListeners(event: string): ((...args: unknown[]) => unknown)[] {
    const events = (
      this.scope as unknown as
        | {
            readonly events?: {
              readonly _hooks?: Readonly<
                Record<
                  string,
                  readonly { readonly callback?: unknown; readonly removed?: boolean }[]
                >
              >
            }
          }
        | undefined
    )?.events
    if (events?._hooks !== undefined) {
      const suffix = `/${event}`
      const found: ((...args: unknown[]) => unknown)[] = []
      for (const [name, hooks] of Object.entries(events._hooks)) {
        if (!name.endsWith(suffix)) continue
        for (const hook of hooks) {
          if (hook.removed === true || typeof hook.callback !== 'function') continue
          found.push(hook.callback as (...args: unknown[]) => unknown)
        }
      }
      if (found.length > 0) return found
    }
    return [...(this.remoteEventListeners.get(event) ?? [])]
  }

  private reconcileInteractionPresentations(target: RemoteTarget): void {
    const encoded = encodeTarget(target)
    const interactions = this.pendingInteractions.get(`${target.nodeId}\u0000${target.sessionId}`)
    const pending = new Map(
      (interactions ?? [])
        .filter((interaction) => interaction.status === 'pending')
        .map((interaction) => [interaction.id, interaction]),
    )
    for (const [key, presentation] of this.interactionPresentations) {
      if (presentation.encodedSessionId !== encoded) continue
      if (pending.has(presentation.interaction.id)) continue
      this.interactionPresentations.delete(key)
      presentation.abort.abort()
      presentation.releaseOwner()
    }
    const prefix = `${encoded}\u0000`
    for (const key of [...this.suppressedInteractions]) {
      if (!key.startsWith(prefix)) continue
      if (!pending.has(key.slice(prefix.length))) this.suppressedInteractions.delete(key)
    }
    for (const [interactionId, interaction] of pending) {
      const key = `${encoded}\u0000${interactionId}`
      if (this.interactionPresentations.has(key) || this.suppressedInteractions.has(key)) {
        continue
      }
      this.startInteractionPresentation(target, encoded, interaction, key)
    }
  }

  private startInteractionPresentation(
    target: RemoteTarget,
    encoded: string,
    interaction: BridgeInteraction,
    key: string,
  ): void {
    const event = interaction.kind === 'approval' ? 'approval/request' : 'user-questions/request'
    const listeners = this.interactionListeners(event)
    if (listeners.length === 0) return
    const retain = this.native.retain
    if (typeof retain !== 'function') return
    let reference:
      | { readonly binding?: { readonly ctx?: unknown }; release?: () => void }
      | undefined
    try {
      reference = retain.call(this.native, encoded, {
        source: 'gateway',
        connection: false,
      }) as typeof reference
    } catch {
      reference = undefined
    }
    const owner = reference?.binding?.ctx
    if (owner === undefined) {
      reference?.release?.()
      return
    }
    let released = false
    const releaseOwner = (): void => {
      if (released) return
      released = true
      reference?.release?.()
    }
    const presentation: InteractionPresentation = {
      key,
      target,
      encodedSessionId: encoded,
      interaction,
      abort: new AbortController(),
      releaseOwner,
    }
    this.interactionPresentations.set(key, presentation)
    void this.runInteractionPresentation(presentation, owner, listeners)
  }

  private async runInteractionPresentation(
    presentation: InteractionPresentation,
    owner: unknown,
    listeners: readonly ((...args: unknown[]) => unknown)[],
  ): Promise<void> {
    const { interaction } = presentation
    const request =
      interaction.kind === 'approval'
        ? {
            toolName: interaction.toolName ?? 'tool',
            ...(interaction.callId === undefined ? {} : { callId: interaction.callId }),
            ...(interaction.reason === undefined ? {} : { reason: interaction.reason }),
            ...(interaction.displayReason === undefined
              ? {}
              : { displayReason: interaction.displayReason }),
            signal: presentation.abort.signal,
          }
        : {
            questions: interaction.questions ?? [],
            ...(interaction.callId === undefined ? {} : { wait: { callId: interaction.callId } }),
            ...(interaction.timeout === undefined ? {} : { timeout: interaction.timeout }),
            signal: presentation.abort.signal,
          }
    const next = async (): Promise<symbol> => REMOTE_EVENT_NOT_HANDLED
    let outcome: unknown = REMOTE_EVENT_NOT_HANDLED
    try {
      for (const listener of listeners) {
        const value = await listener.call(owner, request, next)
        if (value !== undefined && value !== REMOTE_EVENT_NOT_HANDLED) {
          outcome = value
          break
        }
      }
      if (outcome === REMOTE_EVENT_NOT_HANDLED) {
        this.suppressedInteractions.add(presentation.key)
        return
      }
      if (presentation.abort.signal.aborted) return
      const decision = await this.decideRemoteInteraction(
        presentation.target.nodeId,
        interaction,
        outcome,
      )
      if (!decision.ok) this.suppressedInteractions.add(presentation.key)
    } catch {
      if (!presentation.abort.signal.aborted) {
        this.suppressedInteractions.add(presentation.key)
      }
    } finally {
      if (this.interactionPresentations.get(presentation.key) === presentation) {
        this.interactionPresentations.delete(presentation.key)
        presentation.abort.abort()
        presentation.releaseOwner()
      }
    }
  }

  private async decideRemoteInteraction(
    nodeId: string,
    interaction: BridgeInteraction,
    value: unknown,
  ): Promise<
    | { readonly ok: true; readonly value: boolean }
    | { readonly ok: false; readonly error: { readonly code: string; readonly message: string } }
  > {
    const requestId = decisionRequestId(interaction.id, value)
    try {
      const state = this.host.state.getSnapshot()
      if (state.localNodeId === nodeId) {
        await decideInteraction('local', interaction.id, value, undefined, requestId)
        return { ok: true, value: true }
      }
      const owners = state.admin?.owners ?? []
      const owner =
        owners.find((item) => item.credentialId === preferredOwnerCredential.getSnapshot()) ??
        owners[0]
      if (owner === undefined) {
        return this.errorResult(
          'owner-proof-required',
          this.translate(
            'No enrolled owner device on this PC; enroll one in Remote agents settings.',
          ),
        )
      }
      const handle = await beginOwnerAssertion({
        credentialId: owner.credentialId,
        interaction,
        interactionId: interaction.id,
        node: nodeId,
        value,
      })
      try {
        openOwnerPage(handle.url, this.translate as never)
      } catch (browserError) {
        await failOwnerRequest(
          handle.requestId,
          'missing-browser',
          browserError instanceof Error ? browserError.message : 'system browser is not available',
        ).catch(() => undefined)
        return this.errorResult(
          'missing-browser',
          this.translate('the system browser could not open the owner verification page'),
        )
      }
      const view = await waitForOwnerRequest(handle.requestId)
      if (view.proof === undefined) {
        return this.errorResult(
          'owner-proof-required',
          this.translate('owner verification returned no proof'),
        )
      }
      await decideInteraction(nodeId, interaction.id, value, view.proof, requestId)
      return { ok: true, value: true }
    } catch (error) {
      if (error instanceof ApiError) return this.errorResult(error.code, error.message)
      return this.errorResult(
        'decision-failed',
        error instanceof Error ? error.message : 'decision failed',
      )
    }
  }

  private wrapUserQuestionsNamespace(namespace: unknown): void {
    if (
      typeof namespace !== 'object' ||
      namespace === null ||
      !this.claimNamespace('userQuestions')
    ) {
      return
    }
    const record = namespace as Record<string, unknown>
    for (const key of Object.keys(record)) {
      const value = record[key]
      if (typeof value !== 'function') continue
      const original = (value as (...args: unknown[]) => unknown).bind(namespace)
      const wrapped = (...args: unknown[]): unknown => {
        const sessionId = typeof args[0] === 'string' ? args[0] : undefined
        const decoded = sessionId === undefined ? null : decodeTarget(sessionId)
        if (decoded === null) return original(...args)
        if (key === 'answer') {
          const callId = typeof args[1] === 'string' ? args[1] : undefined
          const answer = args[2]
          const interactions =
            this.pendingInteractions.get(`${decoded.nodeId}\u0000${decoded.sessionId}`) ?? []
          const interaction =
            interactions.find(
              (item) =>
                item.status === 'pending' &&
                (item.callId === callId || item.id === callId || item.id === args[1]),
            ) ?? interactions.find((item) => item.status === 'pending')
          if (interaction === undefined) {
            return Promise.resolve(
              this.errorResult('interaction-not-found', 'the pending interaction does not exist'),
            )
          }
          return this.decideRemoteInteraction(decoded.nodeId, interaction, answer)
        }
        if (key === 'watchTimeout') {
          return (async function* (): AsyncGenerator<unknown> {
            await Promise.resolve()
            yield* []
          })()
        }
        if (key === 'holdTimeout') {
          return Promise.resolve({ ok: true, value: false })
        }
        if (key === 'attachWait') {
          return {
            dispose: () => undefined,
            [Symbol.asyncIterator]: async function* (): AsyncGenerator<unknown> {
              yield* []
            },
          }
        }
        return Promise.resolve(
          this.errorResult(
            'remote-session-action-unsupported',
            `remote user-questions action ${key} is not routed`,
          ),
        )
      }
      this.replaceNamespaceMethod(record, key, wrapped)
    }
  }

  private wrapSessionNamespace(namespace: unknown): void {
    this.wrapSessionNamespaceInner(namespace)
  }

  private wrapAgentPresetsNamespace(namespace: unknown): void {
    if (
      typeof namespace !== 'object' ||
      namespace === null ||
      !this.claimNamespace('agentPresets')
    ) {
      return
    }
    const record = namespace as Record<string, unknown>
    for (const key of Object.keys(record)) {
      const value = record[key]
      if (typeof value !== 'function') continue
      const original = (value as (...args: unknown[]) => unknown).bind(namespace)
      const wrapped = (...args: unknown[]): unknown => {
        if (key === 'select' || key === 'composed' || key === 'label') {
          const sessionId = typeof args[0] === 'string' ? args[0] : undefined
          const decoded = sessionId === undefined ? null : decodeTarget(sessionId)
          if (decoded === null) return original(...args)
          if (key === 'select') {
            if (typeof args[1] !== 'string') {
              return Promise.resolve(
                this.errorResult('invalid-request', 'agent preset id is required'),
              )
            }
            return this.performRemoteAction(decoded.nodeId, {
              action: 'selectPreset',
              sessionId: decoded.sessionId,
              agentPreset: args[1],
            }).then((response) => (response.ok ? { ok: true, value: response.result } : response))
          }
          return this.performRemoteAction(decoded.nodeId, {
            action: key === 'composed' ? 'presetComposed' : 'presetLabel',
            sessionId: decoded.sessionId,
          }).then((response) => (response.ok ? { ok: true, value: response.result } : response))
        }
        if (key === 'list') {
          return (async () => {
            const result = (await original(...args)) as {
              readonly ok?: boolean
              readonly value?: { readonly presets?: readonly Record<string, unknown>[] }
            }
            if (result?.ok !== true || result.value === undefined) return result
            const active = this.active.getSnapshot()
            if (active === null) return result
            const catalog = this.remoteCatalogs().find((item) => item.nodeId === active.nodeId)
            const presets = (catalog?.presets ?? []).map((preset) => ({
              id: preset.id,
              ...(preset.name === undefined ? {} : { name: preset.name }),
              ...(preset.description === undefined ? {} : { description: preset.description }),
              ...(preset.broken === undefined ? {} : { broken: preset.broken }),
              ...(preset.isDefault === undefined ? {} : { isDefault: preset.isDefault }),
              source: catalog?.hostName ?? active.nodeId,
            }))
            return { ...result, value: { ...result.value, presets } }
          })()
        }
        return original(...args)
      }
      this.replaceNamespaceMethod(record, key, wrapped)
    }
  }

  private wrapModelsNamespace(namespace: unknown): void {
    if (typeof namespace !== 'object' || namespace === null || !this.claimNamespace('models')) {
      return
    }
    const record = namespace as Record<string, unknown>
    for (const key of Object.keys(record)) {
      const value = record[key]
      if (typeof value !== 'function') continue
      const original = (value as (...args: unknown[]) => unknown).bind(namespace)
      if (key !== 'catalog') continue
      const wrapped = (...args: unknown[]): unknown => {
        return (async () => {
          const result = (await original(...args)) as {
            readonly ok?: boolean
            readonly value?: {
              readonly groups?: readonly {
                readonly id: string
                readonly name: string
                readonly models: readonly Record<string, unknown>[]
              }[]
            }
          }
          if (result?.ok !== true || result.value === undefined) {
            return result
          }
          const active = this.active.getSnapshot()
          if (active === null) return result
          const catalog = this.remoteCatalogs().find((item) => item.nodeId === active.nodeId)
          const groups: {
            id: string
            name: string
            models: Record<string, unknown>[]
          }[] = []
          for (const model of catalog?.models ?? []) {
            let group = groups.find((item) => item.id === model.provider)
            if (group === undefined) {
              group = { id: model.provider, name: model.provider, models: [] }
              groups.push(group)
            }
            if (group.models.some((item) => item.id === model.id)) continue
            group.models.push({
              id: model.id,
              name: model.name ?? model.id,
              ...(model.description === undefined ? {} : { description: model.description }),
              ...(model.badge === undefined ? {} : { badge: model.badge }),
            })
          }
          return {
            ...result,
            value: {
              ...result.value,
              groups,
              routableProviders: groups.map((group) => group.id),
              failures: [],
            },
          }
        })()
      }
      this.replaceNamespaceMethod(record, key, wrapped)
    }
  }

  private wrapSessionNamespaceInner(namespace: unknown): void {
    if (typeof namespace !== 'object' || namespace === null || !this.claimNamespace('session')) {
      return
    }
    const record = namespace as Record<string, unknown>
    const originalMethods = new Map<string, (...args: unknown[]) => unknown>()
    for (const key of Object.keys(record)) {
      const value = record[key]
      if (typeof value !== 'function') continue
      const original = (value as (...args: unknown[]) => unknown).bind(namespace)
      originalMethods.set(key, original)
      if (key === 'searchStream') {
        const wrapped = (...args: unknown[]): unknown =>
          this.searchSessions(
            original,
            (args[0] ?? {}) as Record<string, unknown>,
            args[1] as AbortSignal,
          )
        this.replaceNamespaceMethod(record, key, wrapped)
        continue
      }
      const wrapped = (...args: unknown[]): unknown => {
        const request =
          typeof args[0] === 'object' && args[0] !== null
            ? (args[0] as Record<string, unknown>)
            : undefined
        const sessionId = typeof request?.sessionId === 'string' ? request.sessionId : undefined
        const workspaceId =
          typeof request?.workspaceId === 'string' ? request.workspaceId : undefined
        const decodedSession = sessionId === undefined ? null : decodeTarget(sessionId)
        const decodedWorkspace = workspaceId === undefined ? null : decodeWorkspace(workspaceId)
        if (decodedSession === null && decodedWorkspace === null) return original(...args)
        const nodeId = decodedWorkspace?.nodeId ?? decodedSession?.nodeId
        if (nodeId === undefined) {
          return Promise.resolve(this.errorResult('invalid-request', 'remote target is invalid'))
        }
        const rawSessionId = decodedSession?.sessionId
        const rawWorkspaceId = decodedWorkspace?.workspaceId
        const signal = args.find(
          (arg): arg is AbortSignal =>
            typeof arg === 'object' &&
            arg !== null &&
            typeof (arg as { aborted?: unknown }).aborted === 'boolean',
        )
        return this.routeSessionNamespace(
          key,
          nodeId,
          rawSessionId,
          rawWorkspaceId,
          request ?? {},
          signal,
        )
      }
      this.replaceNamespaceMethod(record, key, wrapped)
    }
  }

  private async routeSessionNamespace(
    key: string,
    nodeId: string,
    rawSessionId: string | undefined,
    rawWorkspaceId: string | undefined,
    request: Record<string, unknown>,
    signal?: AbortSignal,
  ): Promise<unknown> {
    if (key === 'create') {
      if (typeof request.cwd === 'string' && this.isRemotePath(request.cwd)) {
        return this.errorResult(
          'invalid-request',
          'arbitrary remote cwd is forbidden; name a registered workspace',
        )
      }
      if (rawWorkspaceId === undefined) {
        if (rawSessionId === undefined) {
          return this.errorResult('invalid-request', 'workspace id is required')
        }
        const row = this.findCatalogSession(nodeId, rawSessionId)
        if (row?.workspaceId === undefined) {
          return this.errorResult('workspace-not-found', 'the session workspace is unknown')
        }
        rawWorkspaceId = row.workspaceId
      }
      const response = await this.performRemoteAction(
        nodeId,
        {
          action: 'create',
          workspaceId: rawWorkspaceId,
          ...(rawSessionId === undefined ? {} : { sessionId: rawSessionId }),
          ...(typeof request.agentPreset === 'string' ? { agentPreset: request.agentPreset } : {}),
        },
        signal,
      )
      if (!response.ok) return response
      const result = response.result as { readonly sessionId?: unknown } | undefined
      if (typeof result?.sessionId !== 'string') {
        return this.errorResult('invalid-response', 'session create response has no id')
      }
      const encoded = this.openTarget({
        nodeId,
        sessionId: result.sessionId,
        ...(rawWorkspaceId === undefined ? {} : { workspaceId: rawWorkspaceId }),
      })
      await this.host.refresh()
      return { ok: true, value: { sessionId: encoded } }
    }
    if (key === 'fork') {
      if (rawSessionId === undefined) {
        return this.errorResult('invalid-request', 'session id is required')
      }
      const response = await this.performRemoteAction(
        nodeId,
        {
          action: 'fork',
          sessionId: rawSessionId,
          ...(typeof request.atSeq === 'number' ? { atSeq: request.atSeq } : {}),
          ...(typeof request.allowMigration === 'boolean'
            ? { allowMigration: request.allowMigration }
            : {}),
        },
        signal,
      )
      if (!response.ok) return response
      const result = response.result as { readonly sessionId?: unknown } | undefined
      if (typeof result?.sessionId !== 'string') {
        return this.errorResult('invalid-response', 'session fork response has no id')
      }
      const parent = this.findCatalogSession(nodeId, rawSessionId)
      const encoded = this.openTarget({
        nodeId,
        sessionId: result.sessionId,
        ...(parent?.workspaceId === undefined ? {} : { workspaceId: parent.workspaceId }),
        ...(parent?.cwd === undefined ? {} : {}),
      })
      await this.host.refresh()
      return { ok: true, value: { sessionId: encoded } }
    }
    if (rawSessionId === undefined) {
      return this.errorResult('invalid-request', 'session id is required')
    }
    if (key === 'rename') {
      if (typeof request.title !== 'string') {
        return this.errorResult('invalid-request', 'title is required')
      }
      const response = await this.performRemoteAction(
        nodeId,
        { action: 'rename', sessionId: rawSessionId, title: request.title },
        signal,
      )
      if (!response.ok) return response
      const result = response.result as
        | { readonly title?: unknown; readonly seq?: unknown }
        | undefined
      const title = typeof result?.title === 'string' ? result.title : request.title
      const encoded = encodeTarget({ nodeId, sessionId: rawSessionId })
      this.updateActiveRow(encoded, { title })
      return {
        ok: true,
        value: { title, seq: typeof result?.seq === 'number' ? result.seq : 0 },
      }
    }
    if (key === 'selectModel') {
      if (typeof request.provider !== 'string' || typeof request.model !== 'string') {
        return this.errorResult('invalid-request', 'provider and model are required')
      }
      return await this.performRemoteAction(
        nodeId,
        {
          action: 'selectModel',
          sessionId: rawSessionId,
          provider: request.provider,
          model: request.model,
          ...(typeof request.reasoningEffort === 'string'
            ? { reasoningEffort: request.reasoningEffort }
            : {}),
        },
        signal,
      ).then((response) => (response.ok ? { ok: true, value: response.result } : response))
    }
    if (key === 'prompt') {
      return await this.routeNamespacePrompt(nodeId, rawSessionId, request, signal)
    }
    if (key === 'updateQueue') {
      return await this.performRemoteAction(
        nodeId,
        {
          action: 'updateQueue',
          sessionId: rawSessionId,
          itemId: request.itemId,
          queueAction: request.action,
        },
        signal,
      ).then((response) =>
        response.ok ? { ok: true, value: response.result ?? { accepted: true } } : response,
      )
    }
    if (key === 'resumeQueue') {
      return await this.performRemoteAction(
        nodeId,
        { action: 'resumeQueue', sessionId: rawSessionId },
        signal,
      ).then((response) =>
        response.ok ? { ok: true, value: response.result ?? { accepted: true } } : response,
      )
    }
    if (key === 'cancel') {
      return await this.performRemoteAction(
        nodeId,
        { action: 'stop', sessionId: rawSessionId },
        signal,
      ).then((response) =>
        response.ok ? { ok: true, value: response.result ?? { accepted: true } } : response,
      )
    }
    if (key === 'attachment') {
      return await this.performRemoteAction(
        nodeId,
        { action: 'attachment', sessionId: rawSessionId, attachment: request.attachment },
        signal,
      ).then((response) => (response.ok ? { ok: true, value: response.result } : response))
    }
    if (key === 'projections') {
      const row = this.findCatalogSession(nodeId, rawSessionId)
      if (row?.projections === undefined) return { ok: true, value: null }
      return {
        ok: true,
        value: {
          kind: 'sequenced',
          asOfSeq: row.projections.asOfSeq,
          values: encodeProjectionValues(nodeId, row.projections.values),
        },
      }
    }
    return this.errorResult(
      'remote-session-action-unsupported',
      `remote session action ${key} is not routed`,
    )
  }

  private async routeNamespacePrompt(
    nodeId: string,
    rawSessionId: string,
    request: Record<string, unknown>,
    signal?: AbortSignal,
  ): Promise<unknown> {
    const response = await this.performRemoteAction(
      nodeId,
      {
        action: 'prompt',
        sessionId: rawSessionId,
        ...(typeof request.requestId === 'string' ? { requestId: request.requestId } : {}),
        ...(typeof request.mode === 'string' ? { mode: request.mode } : {}),
        ...(Array.isArray(request.content) ? { content: request.content } : {}),
        ...(typeof request.clientTimeZone === 'string'
          ? { clientTimeZone: request.clientTimeZone }
          : {}),
      },
      signal,
    )
    if (!response.ok) return response
    return { ok: true, value: { accepted: true } }
  }

  private searchSessions(
    originalSearch: (...args: unknown[]) => unknown,
    request: Record<string, unknown>,
    signal: AbortSignal,
  ): AsyncIterable<unknown> {
    const bridge = this
    return (async function* (): AsyncGenerator<unknown> {
      const items: unknown[] = []
      let hasMore = false
      let available = false
      let complete = true
      let sawRemote = false
      let localError: unknown
      try {
        for await (const frame of originalSearch(request, signal) as AsyncIterable<{
          readonly type?: unknown
          readonly items?: unknown
          readonly hasMore?: unknown
          readonly available?: unknown
          readonly complete?: unknown
        }>) {
          if (frame?.type === 'matches' && Array.isArray(frame.items)) {
            items.push(...frame.items)
          } else if (frame?.type === 'done') {
            hasMore = frame.hasMore === true
            available = frame.available === true
            complete = frame.complete === true
          }
        }
      } catch (error) {
        localError = error
        complete = false
      }
      for (const catalog of bridge.remoteCatalogs()) {
        if (signal.aborted) break
        if (typeof request.query !== 'string' || request.query.trim() === '') continue
        const peer = bridge.host.catalog
          .getSnapshot()
          .peers.find((item) => item.nodeId === catalog.nodeId)
        if (peer === undefined || !peer.reachable) {
          complete = false
          continue
        }
        sawRemote = true
        const outcome = await bridge.performRemoteAction(
          catalog.nodeId,
          {
            action: 'search',
            nodeId: catalog.nodeId,
            query: request.query,
            ...(typeof request.archived === 'string' ? { archived: request.archived } : {}),
            ...(typeof request.expanded === 'boolean' ? { expanded: request.expanded } : {}),
            ...(Array.isArray(request.seen) ? { seen: request.seen } : {}),
            ...(typeof request.continuation === 'boolean'
              ? { continuation: request.continuation }
              : {}),
          },
          signal,
        )
        if (!outcome.ok) {
          complete = false
          continue
        }
        const result = outcome.result as
          | {
              readonly items?: unknown[]
              readonly done?: {
                readonly hasMore?: unknown
                readonly available?: unknown
                readonly complete?: unknown
              }
            }
          | undefined
        if (Array.isArray(result?.items)) {
          for (const raw of result.items) {
            if (typeof raw !== 'object' || raw === null) continue
            const item = raw as Record<string, unknown>
            if (typeof item.sessionId !== 'string') continue
            items.push({
              ...item,
              sessionId: encodeTarget({ nodeId: catalog.nodeId, sessionId: item.sessionId }),
              nodeId: catalog.nodeId,
            })
          }
        }
        if (result?.done !== undefined) {
          hasMore = hasMore || result.done.hasMore === true
          available = available || result.done.available === true
          complete = complete && result.done.complete === true
        }
      }
      if (items.length === 0 && localError !== undefined && !sawRemote) throw localError
      if (items.length > 0) yield { type: 'matches', items }
      yield { type: 'done', hasMore, available, complete }
    })()
  }

  private wrapWorkspaceNamespace(namespace: unknown): void {
    if (typeof namespace !== 'object' || namespace === null || !this.claimNamespace('workspace')) {
      return
    }
    const record = namespace as Record<string, unknown>
    for (const key of Object.keys(record)) {
      const value = record[key]
      if (typeof value !== 'function') continue
      const original = (value as (...args: unknown[]) => unknown).bind(namespace)
      const wrapped = (...args: unknown[]): unknown => {
        if (
          typeof args[0] !== 'object' ||
          args[0] === null ||
          typeof (args[0] as { readonly aborted?: unknown }).aborted === 'boolean'
        ) {
          return original(...args)
        }
        const request = args[0] as Record<string, unknown>
        const workspaceId =
          typeof request.workspaceId === 'string' ? request.workspaceId : undefined
        const beforeWorkspaceId =
          typeof request.beforeWorkspaceId === 'string' ? request.beforeWorkspaceId : undefined
        const sessionId = typeof request.sessionId === 'string' ? request.sessionId : undefined
        const beforeSessionId =
          typeof request.beforeSessionId === 'string' ? request.beforeSessionId : undefined
        const environmentId =
          typeof request.environmentId === 'string' ? request.environmentId : undefined
        const remote =
          (workspaceId !== undefined && decodeWorkspace(workspaceId) !== null) ||
          (beforeWorkspaceId !== undefined && decodeWorkspace(beforeWorkspaceId) !== null) ||
          (sessionId !== undefined && decodeTarget(sessionId) !== null) ||
          (beforeSessionId !== undefined && decodeTarget(beforeSessionId) !== null) ||
          (environmentId !== undefined && decodeEnvironment(environmentId) !== null) ||
          (key === 'create' &&
            typeof request.path === 'string' &&
            this.isRemotePath(request.path)) ||
          (key === 'checkResources' &&
            Array.isArray(request.resources) &&
            request.resources.some(
              (resource) =>
                typeof resource === 'object' &&
                resource !== null &&
                typeof (resource as { readonly path?: unknown }).path === 'string' &&
                this.isRemotePath((resource as { readonly path: string }).path),
            ))
        if (!remote) return original(...args)
        return this.routeWorkspaceNamespace(key, request, original, args)
      }
      this.replaceNamespaceMethod(record, key, wrapped)
    }
  }

  private async routeWorkspaceNamespace(
    key: string,
    request: Record<string, unknown>,
    original: (...args: unknown[]) => unknown,
    args: readonly unknown[],
  ): Promise<unknown> {
    const workspaceId = typeof request.workspaceId === 'string' ? request.workspaceId : undefined
    const beforeWorkspaceId =
      typeof request.beforeWorkspaceId === 'string' ? request.beforeWorkspaceId : undefined
    const sessionId = typeof request.sessionId === 'string' ? request.sessionId : undefined
    const beforeSessionId =
      typeof request.beforeSessionId === 'string' ? request.beforeSessionId : undefined
    const environmentId =
      typeof request.environmentId === 'string' ? request.environmentId : undefined
    const decodedWorkspace = workspaceId === undefined ? null : decodeWorkspace(workspaceId)
    const decodedSession = sessionId === undefined ? null : decodeTarget(sessionId)
    if (key === 'create') {
      if (typeof request.path === 'string' && this.isRemotePath(request.path)) {
        return this.errorResult(
          'workspace/remote-workspace-readonly',
          'Remote workspaces cannot be added, renamed or deleted from this PC',
        )
      }
      return original(...args)
    }
    if (key === 'checkResources') {
      if (!Array.isArray(request.resources)) return original(...args)
      const local = request.resources.filter((resource) => {
        const path =
          typeof resource === 'object' &&
          resource !== null &&
          typeof (resource as { path?: unknown }).path === 'string'
            ? (resource as { path: string }).path
            : undefined
        return path === undefined || !this.isRemotePath(path)
      })
      if (local.length === 0) return { ok: true, value: { unavailable: [] } }
      const result = (await original({ ...request, resources: local }, ...args.slice(1))) as {
        readonly ok?: boolean
      }
      if (local.length === request.resources.length) return result
      if (result?.ok === true) return { ok: true, value: { unavailable: [] } }
      return result
    }
    if (key === 'create' || key === 'initializeDefault') return original(...args)
    if (
      key === 'rename' ||
      key === 'delete' ||
      key === 'insertBefore' ||
      key === 'updateEnvironment'
    ) {
      const touchesRemote =
        decodedWorkspace !== null ||
        (beforeWorkspaceId !== undefined && decodeWorkspace(beforeWorkspaceId) !== null) ||
        (environmentId !== undefined && decodeEnvironment(environmentId) !== null)
      if (touchesRemote) {
        return this.errorResult(
          'workspace/remote-workspace-readonly',
          'Remote workspaces and environments are read-only on this PC',
        )
      }
      return original(...args)
    }
    if (key === 'archiveSession' || key === 'unarchiveSession') {
      if (decodedSession === null) return original(...args)
      const encoded = encodeTarget({
        nodeId: decodedSession.nodeId,
        sessionId: decodedSession.sessionId,
      })
      const response = await this.performRemoteAction(decodedSession.nodeId, {
        action: key === 'archiveSession' ? 'archive' : 'unarchive',
        sessionId: decodedSession.sessionId,
        ...(key === 'archiveSession' && request.stopActivity === true
          ? { stopActivity: true }
          : {}),
      })
      if (!response.ok) return response
      this.archivedOverrides.set(encoded, key === 'archiveSession')
      if (key === 'archiveSession') this.pinnedOverrides.set(encoded, false)
      this.invalidateWorkspaceCache()
      this.notifyWorkspaces()
      return { ok: true, value: { archivedSessionIds: this.currentArchived() } }
    }
    if (key === 'pinSession' || key === 'unpinSession') {
      if (decodedSession === null) return original(...args)
      const encoded = encodeTarget({
        nodeId: decodedSession.nodeId,
        sessionId: decodedSession.sessionId,
      })
      const response = await this.performRemoteAction(decodedSession.nodeId, {
        action: key === 'pinSession' ? 'pin' : 'unpin',
        sessionId: decodedSession.sessionId,
      })
      if (!response.ok) return response
      this.pinnedOverrides.set(encoded, key === 'pinSession')
      if (key === 'pinSession') this.archivedOverrides.set(encoded, false)
      this.invalidateWorkspaceCache()
      this.notifyWorkspaces()
      return { ok: true, value: { pinnedSessionIds: this.currentPinned() } }
    }
    if (key === 'insertSessionBefore') {
      if (decodedWorkspace !== null) {
        if (decodedSession === null || decodedSession.nodeId !== decodedWorkspace.nodeId) {
          return this.errorResult(
            'invalid-request',
            'session does not belong to the remote workspace',
          )
        }
        const decodedBefore = beforeSessionId === undefined ? null : decodeTarget(beforeSessionId)
        if (beforeSessionId !== undefined && decodedBefore?.nodeId !== decodedWorkspace.nodeId) {
          return this.errorResult('invalid-request', 'reorder anchor must belong to the same PC')
        }
        const response = await this.performRemoteAction(decodedWorkspace.nodeId, {
          action: 'reorder',
          workspaceId: decodedWorkspace.workspaceId,
          sessionId: decodedSession.sessionId,
          ...(decodedBefore === null ? {} : { beforeSessionId: decodedBefore.sessionId }),
        })
        if (!response.ok) return response
        await this.host.refresh()
        return {
          ok: true,
          value: {
            workspace: this.remoteWorkspaceView(
              decodedWorkspace.nodeId,
              decodedWorkspace.workspaceId,
            ),
          },
        }
      }
      if (decodedSession !== null) {
        return this.errorResult(
          'workspace/remote-workspace-readonly',
          'Remote sessions stay ordered inside their owning Workspace',
        )
      }
      return original(...args)
    }
    if (key === 'archiveAllSessions') {
      if (decodedWorkspace === null) return original(...args)
      const catalog = this.remoteCatalogs().find((item) => item.nodeId === decodedWorkspace.nodeId)
      const rawIds =
        catalog?.workspaces.find((item) => item.id === decodedWorkspace.workspaceId)?.sessionIds ??
        []
      const newlyArchivedSessionIds: string[] = []
      for (const rawId of rawIds) {
        const encoded = encodeTarget({
          nodeId: decodedWorkspace.nodeId,
          sessionId: rawId,
        })
        const before = this.archivedOverrides.get(encoded) ?? false
        if (before) continue
        const response = await this.performRemoteAction(decodedWorkspace.nodeId, {
          action: 'archive',
          sessionId: rawId,
        })
        if (!response.ok) return response
        this.archivedOverrides.set(encoded, true)
        this.pinnedOverrides.set(encoded, false)
        newlyArchivedSessionIds.push(encoded)
      }
      this.invalidateWorkspaceCache()
      this.notifyWorkspaces()
      return {
        ok: true,
        value: {
          archivedSessionIds: this.currentArchived(),
          newlyArchivedSessionIds,
        },
      }
    }
    const touchesRemote =
      decodedWorkspace !== null ||
      decodedSession !== null ||
      (environmentId !== undefined && decodeEnvironment(environmentId) !== null) ||
      (beforeWorkspaceId !== undefined && decodeWorkspace(beforeWorkspaceId) !== null)
    if (touchesRemote) {
      return this.errorResult(
        'workspace/remote-workspace-readonly',
        `Remote workspace action ${key} is not supported on this PC`,
      )
    }
    return original(...args)
  }

  private isRemotePath(path: string): boolean {
    const normalized = normalizePath(path)
    const snapshot = this.host.catalog.getSnapshot()
    for (const peer of snapshot.peers) {
      const catalog = peer.catalog
      if (catalog === undefined) continue
      const paths = [
        ...catalog.workspaces.map((workspace) => workspace.path),
        ...catalog.sessions.map((session) => session.cwd),
        ...catalog.subagents.map((session) => session.cwd),
      ]
      for (const candidate of paths) {
        if (candidate === undefined) continue
        const root = normalizePath(candidate)
        if (normalized === root || normalized.startsWith(`${root}/`)) return true
      }
    }
    return false
  }

  dispose(): void {
    for (const presentation of this.interactionPresentations.values()) {
      presentation.abort.abort()
      presentation.releaseOwner()
    }
    this.interactionPresentations.clear()
    this.suppressedInteractions.clear()
    this.remoteEventListeners.clear()
    if (this.adapterTimer !== undefined) clearInterval(this.adapterTimer)
    this.adapterTimer = undefined
    for (const id of this.blockedOffline) this.composerBlocks?.set(id, undefined)
    this.blockedOffline.clear()
    for (const undo of this.adapterUndo.splice(0).reverse()) undo()
    this.offCatalog()
    for (const session of this.sessions.values()) session.dispose()
    this.sessions.clear()
    for (const undo of this.uninstall.splice(0).reverse()) undo()
    this.rows.clear()
    this.active.set(null)
  }
}

function encodeProjectionValues(
  nodeId: string,
  values: Readonly<Record<string, unknown>>,
): Readonly<Record<string, unknown>> {
  const catalog = values.subagentCatalog
  if (!Array.isArray(catalog)) return values
  let changed = false
  const entries = catalog.map((entry) => {
    if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) return entry
    const record = entry as Record<string, unknown>
    if (
      record.mode === 'external' ||
      typeof record.id !== 'string' ||
      record.id.startsWith(REMOTE_ID_PREFIX)
    ) {
      return entry
    }
    changed = true
    return { ...record, id: encodeTarget({ nodeId, sessionId: record.id }) }
  })
  return changed ? { ...values, subagentCatalog: entries } : values
}

/** Install the bridge when the native sessions service becomes reachable. */
export function installRemoteSessionBridge(
  scope: { get(name: string): unknown; effect(callback: () => unknown, label?: string): unknown },
  host: HostRuntime,
  translate?: (key: string, params?: Record<string, unknown>) => string,
): RemoteSessionBridge | null {
  try {
    const native = scope.get('sessions')
    if (native === undefined || native === null) return null
    const bridge = new RemoteSessionBridge(native, host, scope, translate)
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
