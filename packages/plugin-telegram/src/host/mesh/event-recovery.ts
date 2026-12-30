/** Durable Connector events, delivery receipts and identifier-based peer replication. */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import type { BridgeLogger } from '../surfaces.js'
import type { EmergencyJournalFs } from './emergency-journal.js'
import type { ConnectorEvent } from './protocol.js'

export type RecoveryErrorCode =
  | 'durable-state-unavailable'
  | 'durable-write-failed'
  | 'invalid-recovery-state'
  | 'queue-overflow'

export class RecoveryStoreError extends Error {
  readonly code: RecoveryErrorCode
  constructor(code: RecoveryErrorCode, message: string, options?: { cause?: unknown }) {
    super(message, options)
    this.name = 'RecoveryStoreError'
    this.code = code
  }
}

export interface RecoveryEventRecord {
  readonly event: ConnectorEvent
  readonly originNodeId: string
  readonly receivedFrom?: string
  readonly acceptedBy?: string
  readonly acceptedAt?: number
}

export interface RecoveryPart {
  readonly partId: string
  readonly eventId: string
  readonly state: 'pending' | 'sent' | 'unknown' | 'failed'
  readonly updatedAt: number
  readonly messageId?: number
}

export interface RecoveryReceipt {
  readonly receiptId: string
  readonly eventId: string
  readonly partId?: string
  readonly ownerNodeId: string
  readonly outcome: 'delivered' | 'terminal' | 'failed'
  readonly confirmedAt: number
  readonly messageId?: number
  readonly term?: number
  readonly epoch?: number
}

export interface EventRecoverySnapshot {
  readonly events: readonly RecoveryEventRecord[]
  readonly parts: readonly RecoveryPart[]
  readonly receipts: readonly RecoveryReceipt[]
  /** Released completed event ids kept for identifier-based dedup across merges. */
  readonly completedEvents?: readonly string[]
}

interface EventRecoveryDocument extends EventRecoverySnapshot {
  readonly schema: 1
  readonly nodeId: string
  readonly maxEvents: number
  readonly overflowPolicy: 'reject-newest'
  readonly completedEvents: readonly string[]
}

export interface EventRecoveryStatus {
  readonly nodeId: string
  readonly path?: string
  readonly healthy: boolean
  readonly loadError?: string
  readonly lastError?: string
  readonly durableWriteFailures: number
  readonly overflowed: boolean
  readonly maxEvents: number
  readonly overflowPolicy: 'reject-newest'
  readonly eventCount: number
  readonly partCount: number
  readonly receiptCount: number
}

export const EVENT_RECOVERY_OVERFLOW_POLICY = 'reject-newest' as const

const defaultFs: EmergencyJournalFs = {
  exists: existsSync,
  readFile: (path) => readFileSync(path, 'utf8'),
  writeFile: (path, data) => writeFileSync(path, data, 'utf8'),
  rename: renameSync,
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function validEventRecord(value: unknown): value is RecoveryEventRecord {
  if (!isRecord(value)) return false
  if (typeof value.originNodeId !== 'string') return false
  const event = value.event
  if (!isRecord(event)) return false
  return (
    typeof event.id === 'string' &&
    event.id !== '' &&
    typeof event.nodeId === 'string' &&
    typeof event.sessionId === 'string' &&
    typeof event.kind === 'string' &&
    typeof event.seq === 'number'
  )
}

function validPart(value: unknown): value is RecoveryPart {
  if (!isRecord(value)) return false
  return (
    typeof value.partId === 'string' &&
    typeof value.eventId === 'string' &&
    typeof value.state === 'string' &&
    ['pending', 'sent', 'unknown', 'failed'].includes(value.state) &&
    typeof value.updatedAt === 'number'
  )
}

function validReceipt(value: unknown): value is RecoveryReceipt {
  if (!isRecord(value)) return false
  return (
    typeof value.receiptId === 'string' &&
    typeof value.eventId === 'string' &&
    typeof value.ownerNodeId === 'string' &&
    ['delivered', 'terminal', 'failed'].includes(value.outcome as string) &&
    typeof value.confirmedAt === 'number'
  )
}

function partStateRank(state: RecoveryPart['state']): number {
  return { pending: 0, unknown: 1, sent: 2, failed: 2 }[state]
}

function receiptRank(outcome: RecoveryReceipt['outcome']): number {
  return { failed: 0, terminal: 1, delivered: 2 }[outcome]
}

function mergePart(current: RecoveryPart | undefined, incoming: RecoveryPart): RecoveryPart {
  if (current === undefined) return { ...incoming }
  const currentRank = partStateRank(current.state)
  const incomingRank = partStateRank(incoming.state)
  const messageId = incoming.messageId ?? current.messageId
  if (incomingRank > currentRank)
    return {
      ...incoming,
      ...(messageId === undefined ? {} : { messageId }),
      updatedAt: Math.max(current.updatedAt, incoming.updatedAt),
    }
  if (incomingRank < currentRank)
    return { ...current, updatedAt: Math.max(current.updatedAt, incoming.updatedAt) }
  return {
    ...current,
    ...(messageId === undefined ? {} : { messageId }),
    updatedAt: Math.max(current.updatedAt, incoming.updatedAt),
  }
}

function mergeReceipt(
  current: RecoveryReceipt | undefined,
  incoming: RecoveryReceipt,
): RecoveryReceipt {
  if (current === undefined) return { ...incoming }
  const ours = receiptRank(current.outcome)
  const theirs = receiptRank(incoming.outcome)
  if (theirs > ours) return { ...incoming }
  if (theirs < ours) return { ...current }
  if (current.ownerNodeId.localeCompare(incoming.ownerNodeId) <= 0) return { ...current }
  return { ...incoming }
}

export function eventRecoveryPath(stateDir: string, nodeId: string): string {
  return join(stateDir, `event-recovery-${nodeId}.json`)
}

export interface EventRecoveryStoreOptions {
  readonly nodeId: string
  readonly stateDir?: string
  readonly path?: string
  readonly maxEvents?: number
  readonly now?: () => number
  readonly fs?: EmergencyJournalFs
  readonly onReport?: (message: string) => void
}

/** Bounded durable store merged strictly by stable event/part/receipt identifiers. */
export class EventRecoveryStore {
  readonly nodeId: string
  readonly path: string | undefined
  readonly maxEvents: number
  private readonly now: () => number
  private readonly fs: EmergencyJournalFs
  private readonly onReport: ((message: string) => void) | undefined
  private readonly events = new Map<string, RecoveryEventRecord>()
  private readonly parts = new Map<string, RecoveryPart>()
  private readonly receipts = new Map<string, RecoveryReceipt>()
  private readonly completedEvents = new Set<string>()
  private healthy = true
  private loadError: string | undefined
  private lastError: string | undefined
  private durableWriteFailures = 0
  private overflowed = false
  private tempCounter = 0

  constructor(options: EventRecoveryStoreOptions) {
    this.nodeId = options.nodeId
    this.path =
      options.path ??
      (options.stateDir === undefined
        ? undefined
        : eventRecoveryPath(options.stateDir, options.nodeId))
    this.maxEvents = options.maxEvents ?? 2000
    if (!Number.isSafeInteger(this.maxEvents) || this.maxEvents < 1)
      throw new RecoveryStoreError('invalid-recovery-state', 'maxEvents must be a positive integer')
    this.now = options.now ?? Date.now
    this.fs = options.fs ?? defaultFs
    this.onReport = options.onReport
    this.load()
  }

  private load(): void {
    if (this.path === undefined || !this.fs.exists(this.path)) return
    try {
      const parsed: unknown = JSON.parse(this.fs.readFile(this.path))
      if (!isRecord(parsed) || parsed.schema !== 1)
        throw new Error('event recovery state schema is unsupported')
      if (parsed.nodeId !== this.nodeId)
        throw new Error('event recovery state node id does not match')
      if (!Array.isArray(parsed.events) || !parsed.events.every(validEventRecord))
        throw new Error('event recovery events are invalid')
      if (!Array.isArray(parsed.parts) || !parsed.parts.every(validPart))
        throw new Error('event recovery parts are invalid')
      if (!Array.isArray(parsed.receipts) || !parsed.receipts.every(validReceipt))
        throw new Error('event recovery receipts are invalid')
      if (
        parsed.completedEvents !== undefined &&
        (!Array.isArray(parsed.completedEvents) ||
          !parsed.completedEvents.every((id): id is string => typeof id === 'string'))
      )
        throw new Error('event recovery completed events are invalid')
      for (const record of parsed.events) this.events.set(record.event.id, { ...record })
      for (const part of parsed.parts) this.parts.set(part.partId, { ...part })
      for (const receipt of parsed.receipts) this.receipts.set(receipt.receiptId, { ...receipt })
      for (const id of (parsed.completedEvents as string[] | undefined) ?? []) {
        this.completedEvents.add(id)
      }
      this.pruneCompleted(this.events, this.parts, this.receipts, this.completedEvents)
    } catch (error) {
      this.healthy = false
      this.loadError = error instanceof Error ? error.message : 'invalid recovery state'
      this.report(`event recovery load failed: ${this.loadError}`)
    }
  }

  private report(message: string): void {
    this.lastError = message
    this.onReport?.(message)
  }

  private persist(
    events: ReadonlyMap<string, RecoveryEventRecord>,
    parts: ReadonlyMap<string, RecoveryPart>,
    receipts: ReadonlyMap<string, RecoveryReceipt>,
    completedEvents: ReadonlySet<string>,
  ): void {
    if (this.path === undefined) return
    const directory = dirname(this.path)
    mkdirSync(directory, { recursive: true })
    this.tempCounter += 1
    const temporary = `${this.path}.${process.pid}.${this.tempCounter}.tmp`
    const document: EventRecoveryDocument = {
      schema: 1,
      nodeId: this.nodeId,
      maxEvents: this.maxEvents,
      overflowPolicy: EVENT_RECOVERY_OVERFLOW_POLICY,
      events: [...events.values()],
      parts: [...parts.values()],
      receipts: [...receipts.values()],
      completedEvents: [...completedEvents],
    }
    try {
      this.fs.writeFile(temporary, `${JSON.stringify(document, null, 2)}\n`)
      this.fs.rename(temporary, this.path)
    } catch (error) {
      this.durableWriteFailures += 1
      const message = error instanceof Error ? error.message : 'unknown write error'
      this.report(`event recovery write failed: ${message}`)
      throw new RecoveryStoreError(
        'durable-write-failed',
        `event recovery write failed: ${message}`,
        { cause: error },
      )
    }
  }

  private writable(): void {
    if (!this.healthy)
      throw new RecoveryStoreError(
        'durable-state-unavailable',
        `event recovery state is unavailable: ${this.loadError ?? 'load failed'}`,
      )
  }

  private cloneMap<T>(map: ReadonlyMap<string, T>): Map<string, T> {
    return new Map(map)
  }

  private adopt(
    events: Map<string, RecoveryEventRecord>,
    parts: Map<string, RecoveryPart>,
    receipts: Map<string, RecoveryReceipt>,
    completedEvents: Set<string>,
  ): void {
    // Snapshot inputs first: callers may pass the live maps/sets stored on this instance.
    const eventEntries = [...events.entries()]
    const partEntries = [...parts.entries()]
    const receiptEntries = [...receipts.entries()]
    const completedIds = [...completedEvents]
    this.events.clear()
    for (const [id, record] of eventEntries) this.events.set(id, record)
    this.parts.clear()
    for (const [id, part] of partEntries) this.parts.set(id, part)
    this.receipts.clear()
    for (const [id, receipt] of receiptEntries) this.receipts.set(id, receipt)
    this.completedEvents.clear()
    for (const id of completedIds) this.completedEvents.add(id)
  }

  private resolvedByMaps(
    eventId: string,
    parts: ReadonlyMap<string, RecoveryPart>,
    receipts: ReadonlyMap<string, RecoveryReceipt>,
    completedEvents: ReadonlySet<string>,
  ): boolean {
    if (completedEvents.has(eventId) || receipts.has(`receipt:${eventId}`)) return true
    for (const receipt of receipts.values()) {
      if (receipt.eventId === eventId && receipt.partId === undefined) return true
    }
    const eventParts = [...parts.values()].filter((part) => part.eventId === eventId)
    if (eventParts.length === 0) return false
    return eventParts.every(
      (part) =>
        receipts.has(`receipt:${part.partId}`) ||
        [...receipts.values()].some(
          (receipt) => receipt.eventId === eventId && receipt.partId === part.partId,
        ),
    )
  }

  private pruneCompleted(
    events: Map<string, RecoveryEventRecord>,
    parts: Map<string, RecoveryPart>,
    receipts: Map<string, RecoveryReceipt>,
    completedEvents: Set<string>,
  ): void {
    const candidates = new Set<string>([...events.keys()])
    for (const part of parts.values()) candidates.add(part.eventId)
    for (const receipt of receipts.values()) candidates.add(receipt.eventId)
    for (const eventId of candidates) {
      if (!this.resolvedByMaps(eventId, parts, receipts, completedEvents)) continue
      completedEvents.add(eventId)
      events.delete(eventId)
      for (const part of [...parts.values()]) {
        if (part.eventId === eventId) parts.delete(part.partId)
      }
    }
  }

  snapshot(): EventRecoverySnapshot {
    return {
      events: [...this.events.values()].map((record) => ({
        ...record,
        event: { ...record.event },
      })),
      parts: [...this.parts.values()].map((part) => ({ ...part })),
      receipts: [...this.receipts.values()].map((receipt) => ({ ...receipt })),
      completedEvents: [...this.completedEvents],
    }
  }

  hasEvent(eventId: string): boolean {
    return this.events.has(eventId)
  }

  addLocalEvent(event: ConnectorEvent): RecoveryEventRecord {
    this.writable()
    const events = this.cloneMap(this.events)
    const parts = this.cloneMap(this.parts)
    const completed = new Set(this.completedEvents)
    this.pruneCompleted(events, parts, this.receipts, completed)
    const existing = events.get(event.id)
    if (existing !== undefined) return existing
    if (completed.has(event.id)) {
      return {
        event: { ...event },
        originNodeId: event.nodeId,
        receivedFrom: event.nodeId,
      }
    }
    if (events.size >= this.maxEvents) {
      this.overflowed = true
      const message = `event recovery queue is full (${this.maxEvents} events, ${EVENT_RECOVERY_OVERFLOW_POLICY})`
      this.report(message)
      throw new RecoveryStoreError('queue-overflow', message)
    }
    const record: RecoveryEventRecord = {
      event: { ...event },
      originNodeId: event.nodeId,
      receivedFrom: event.nodeId,
    }
    events.set(event.id, record)
    this.persist(events, parts, this.receipts, completed)
    this.adopt(events, parts, this.receipts, completed)
    return record
  }

  mergeEvents(
    events: readonly ConnectorEvent[],
    originNodeId: string,
    receivedFrom?: string,
  ): number {
    this.writable()
    const next = this.cloneMap(this.events)
    const parts = this.cloneMap(this.parts)
    const completed = new Set(this.completedEvents)
    this.pruneCompleted(next, parts, this.receipts, completed)
    let added = 0
    for (const event of events) {
      if (completed.has(event.id)) continue
      if (next.has(event.id)) continue
      if (next.size >= this.maxEvents) {
        this.overflowed = true
        const message = `event recovery queue is full (${this.maxEvents} events, ${EVENT_RECOVERY_OVERFLOW_POLICY})`
        this.report(message)
        throw new RecoveryStoreError('queue-overflow', message)
      }
      next.set(event.id, {
        event: { ...event },
        originNodeId,
        receivedFrom: receivedFrom ?? originNodeId,
      })
      added += 1
    }
    if (added === 0) return 0
    this.persist(next, parts, this.receipts, completed)
    this.adopt(next, parts, this.receipts, completed)
    return added
  }

  markAccepted(eventIds: readonly string[], hubNodeId: string): number {
    this.writable()
    const at = this.now()
    const next = this.cloneMap(this.events)
    const parts = this.cloneMap(this.parts)
    const completed = new Set(this.completedEvents)
    let changed = false
    for (const id of eventIds) {
      const record = next.get(id)
      if (record === undefined || record.acceptedBy !== undefined) continue
      next.set(id, { ...record, acceptedBy: hubNodeId, acceptedAt: at })
      changed = true
    }
    if (!changed) return 0
    this.pruneCompleted(next, parts, this.receipts, completed)
    this.persist(next, parts, this.receipts, completed)
    this.adopt(next, parts, this.receipts, completed)
    return 1
  }

  recordPart(part: RecoveryPart): void {
    this.writable()
    const current = this.parts.get(part.partId)
    const merged = mergePart(current, part)
    if (
      current !== undefined &&
      current.state === merged.state &&
      current.messageId === merged.messageId &&
      current.updatedAt === merged.updatedAt
    )
      return
    const parts = this.cloneMap(this.parts)
    parts.set(part.partId, merged)
    const events = this.cloneMap(this.events)
    const completed = new Set(this.completedEvents)
    this.pruneCompleted(events, parts, this.receipts, completed)
    this.persist(events, parts, this.receipts, completed)
    this.adopt(events, parts, this.receipts, completed)
  }

  recordReceipt(receipt: RecoveryReceipt): void {
    this.writable()
    const current = this.receipts.get(receipt.receiptId)
    const merged = mergeReceipt(current, receipt)
    if (
      current !== undefined &&
      current.outcome === merged.outcome &&
      current.ownerNodeId === merged.ownerNodeId &&
      current.confirmedAt === merged.confirmedAt &&
      current.messageId === merged.messageId
    )
      return
    const receipts = this.cloneMap(this.receipts)
    receipts.set(receipt.receiptId, merged)
    const events = this.cloneMap(this.events)
    const parts = this.cloneMap(this.parts)
    const completed = new Set(this.completedEvents)
    this.pruneCompleted(events, parts, receipts, completed)
    this.persist(events, parts, receipts, completed)
    this.adopt(events, parts, receipts, completed)
  }

  recordEventReceipt(
    eventId: string,
    outcome: RecoveryReceipt['outcome'],
    options: {
      readonly ownerNodeId?: string
      readonly messageId?: number
      readonly term?: number
      readonly epoch?: number
    } = {},
  ): void {
    this.recordReceipt({
      receiptId: `receipt:${eventId}`,
      eventId,
      ownerNodeId: options.ownerNodeId ?? this.nodeId,
      outcome,
      confirmedAt: this.now(),
      ...(options.messageId === undefined ? {} : { messageId: options.messageId }),
      ...(options.term === undefined ? {} : { term: options.term }),
      ...(options.epoch === undefined ? {} : { epoch: options.epoch }),
    })
  }

  merge(snapshot: EventRecoverySnapshot): number {
    this.writable()
    if (
      !isRecord(snapshot) ||
      !Array.isArray(snapshot.events) ||
      !Array.isArray(snapshot.parts) ||
      !Array.isArray(snapshot.receipts)
    ) {
      throw new RecoveryStoreError('invalid-recovery-state', 'invalid recovery snapshot')
    }
    const events = this.cloneMap(this.events)
    const parts = this.cloneMap(this.parts)
    const receipts = this.cloneMap(this.receipts)
    const completed = new Set(this.completedEvents)
    let changed = false
    if (Array.isArray(snapshot.completedEvents)) {
      for (const id of snapshot.completedEvents) {
        if (typeof id === 'string' && !completed.has(id)) {
          completed.add(id)
          changed = true
        }
      }
    }
    for (const raw of snapshot.parts) {
      if (!validPart(raw)) continue
      const merged = mergePart(parts.get(raw.partId), raw)
      const current = parts.get(raw.partId)
      if (
        current === undefined ||
        current.state !== merged.state ||
        current.messageId !== merged.messageId ||
        current.updatedAt !== merged.updatedAt
      ) {
        parts.set(raw.partId, merged)
        changed = true
      }
    }
    for (const raw of snapshot.receipts) {
      if (!validReceipt(raw)) continue
      const merged = mergeReceipt(receipts.get(raw.receiptId), raw)
      const current = receipts.get(raw.receiptId)
      if (
        current === undefined ||
        current.outcome !== merged.outcome ||
        current.ownerNodeId !== merged.ownerNodeId ||
        current.confirmedAt !== merged.confirmedAt ||
        current.messageId !== merged.messageId
      ) {
        receipts.set(raw.receiptId, merged)
        changed = true
      }
    }
    const beforePrune = completed.size
    this.pruneCompleted(events, parts, receipts, completed)
    if (completed.size !== beforePrune) changed = true
    for (const raw of snapshot.events) {
      if (!validEventRecord(raw)) continue
      const eventId = raw.event.id
      if (completed.has(eventId) || this.resolvedByMaps(eventId, parts, receipts, completed)) {
        if (!completed.has(eventId)) completed.add(eventId)
        continue
      }
      if (events.has(eventId)) {
        const current = events.get(eventId)
        if (
          current !== undefined &&
          raw.acceptedBy !== undefined &&
          current.acceptedBy === undefined
        ) {
          events.set(eventId, {
            ...current,
            acceptedBy: raw.acceptedBy,
            ...(raw.acceptedAt === undefined ? {} : { acceptedAt: raw.acceptedAt }),
          })
          changed = true
        }
        continue
      }
      if (events.size >= this.maxEvents) {
        this.overflowed = true
        const message = `event recovery queue is full (${this.maxEvents} events, ${EVENT_RECOVERY_OVERFLOW_POLICY})`
        this.report(message)
        throw new RecoveryStoreError('queue-overflow', message)
      }
      events.set(eventId, { ...raw, event: { ...raw.event } })
      changed = true
    }
    if (!changed) return 0
    this.persist(events, parts, receipts, completed)
    this.adopt(events, parts, receipts, completed)
    return 1
  }

  partsForEvent(eventId: string): readonly RecoveryPart[] {
    return [...this.parts.values()].filter((part) => part.eventId === eventId)
  }

  receiptsForEvent(eventId: string): readonly RecoveryReceipt[] {
    return [...this.receipts.values()].filter((receipt) => receipt.eventId === eventId)
  }

  hasReceipt(receiptId: string): boolean {
    return this.receipts.has(receiptId)
  }

  isResolved(eventId: string): boolean {
    if (this.completedEvents.has(eventId)) return true
    const eventReceipt = this.receipts.get(`receipt:${eventId}`)
    if (eventReceipt !== undefined) return true
    if (
      [...this.receipts.values()].some(
        (receipt) => receipt.eventId === eventId && receipt.partId === undefined,
      )
    )
      return true
    const parts = this.partsForEvent(eventId)
    if (parts.length === 0) return false
    return parts.every(
      (part) =>
        this.receipts.has(`receipt:${part.partId}`) ||
        [...this.receipts.values()].some(
          (receipt) => receipt.eventId === eventId && receipt.partId === part.partId,
        ),
    )
  }

  deliverableEvents(): readonly ConnectorEvent[] {
    const unique = new Map<string, ConnectorEvent>()
    for (const record of this.events.values()) {
      if (this.isResolved(record.event.id)) continue
      unique.set(record.event.id, { ...record.event })
    }
    return [...unique.values()].sort(
      (left, right) => left.createdAt - right.createdAt || left.id.localeCompare(right.id),
    )
  }

  status(): EventRecoveryStatus {
    return {
      nodeId: this.nodeId,
      ...(this.path === undefined ? {} : { path: this.path }),
      healthy: this.healthy,
      ...(this.loadError === undefined ? {} : { loadError: this.loadError }),
      ...(this.lastError === undefined ? {} : { lastError: this.lastError }),
      durableWriteFailures: this.durableWriteFailures,
      overflowed: this.overflowed,
      maxEvents: this.maxEvents,
      overflowPolicy: EVENT_RECOVERY_OVERFLOW_POLICY,
      eventCount: this.events.size,
      partCount: this.parts.size,
      receiptCount: this.receipts.size,
    }
  }
}

export interface EventRecoveryReplicatorOptions {
  readonly nodeId: string
  readonly recovery: EventRecoveryStore
  readonly peers: () => readonly string[]
  readonly request: (peerId: string, method: string, params: unknown) => Promise<unknown>
  readonly intervalMs?: number
  readonly logger?: BridgeLogger
}

export interface EventRecoveryReplicatorStatus {
  readonly running: boolean
  readonly lastSyncAt: number | null
  readonly syncedPeers: readonly string[]
  readonly lastError?: string
}

/** Copies events and receipts asynchronously to trusted peers over authenticated mesh RPC. */
export class EventRecoveryReplicator {
  private readonly options: EventRecoveryReplicatorOptions
  private timer: ReturnType<typeof setInterval> | undefined
  private syncing = false
  private lastSyncAt: number | null = null
  private syncedPeers: string[] = []
  private lastError: string | undefined

  constructor(options: EventRecoveryReplicatorOptions) {
    this.options = options
  }

  get running(): boolean {
    return this.timer !== undefined
  }

  start(): void {
    if (this.timer !== undefined) return
    const interval = this.options.intervalMs ?? 250
    if (interval <= 0) return
    this.timer = setInterval(() => {
      void this.syncOnce().catch(() => undefined)
    }, interval)
    this.timer.unref?.()
  }

  stop(): void {
    if (this.timer !== undefined) clearInterval(this.timer)
    this.timer = undefined
  }

  status(): EventRecoveryReplicatorStatus {
    return {
      running: this.running,
      lastSyncAt: this.lastSyncAt,
      syncedPeers: [...this.syncedPeers],
      ...(this.lastError === undefined ? {} : { lastError: this.lastError }),
    }
  }

  async syncOnce(peers: readonly string[] = this.options.peers()): Promise<readonly string[]> {
    if (this.syncing) return []
    this.syncing = true
    const synced: string[] = []
    try {
      const snapshot = this.options.recovery.snapshot()
      for (const peer of peers) {
        if (peer === this.options.nodeId) continue
        try {
          const response = await this.options.request(peer, 'recovery.exchange', {
            nodeId: this.options.nodeId,
            snapshot,
          })
          if (!isRecord(response) || response.nodeId !== peer) continue
          if (isRecord(response.snapshot)) {
            this.options.recovery.merge(response.snapshot as unknown as EventRecoverySnapshot)
          }
          synced.push(peer)
        } catch (error) {
          const message = error instanceof Error ? error.message : 'unknown error'
          this.lastError = `recovery exchange with ${peer} failed: ${message}`
          this.options.logger?.warn(`telegram mesh: ${this.lastError}`)
        }
      }
      this.syncedPeers = synced
      this.lastSyncAt = Date.now()
      if (synced.length > 0) this.lastError = undefined
      return synced
    } finally {
      this.syncing = false
    }
  }
}
