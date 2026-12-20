import { MAX_EVENT_TEXT_LENGTH } from './contracts.js'
import type { ProjectionStore } from './projections.js'

export const DEFAULT_OWNER_INTAKE_MAX_ENTRIES = 1024
export const DEFAULT_OWNER_INTAKE_BASE_DELAY_MS = 100
export const DEFAULT_OWNER_INTAKE_MAX_DELAY_MS = 30_000

const MAX_LAST_ERROR_LENGTH = 512
const MAX_GATE_POISON_IDS = 100_000
const OWNER_INTAKE_UNAVAILABLE_EVENT_ID = 'owner-intake-unavailable'
/** execution/scope.ts returns this exact reason for unsupported owner prose. */
export const UNSUPPORTED_OWNER_TEXT_MESSAGE =
  'the owner request is not a supported explicit scope or OpenSpec command; provide a structured scope, /openspec-apply-change <change>, or /openspec-archive-change <change>'

/** Canonical key for one workspace queue; Windows paths differ only by case or separators. */
export function ownerIntakeWorkspaceKey(value: string): string {
  const normalized = value.replaceAll('\\', '/').replace(/\/+$/u, '')
  return process.platform === 'win32' ? normalized.toLowerCase() : normalized
}

export interface OwnerIntakeObservation {
  readonly eventId: string
  readonly scopeId: string
}

export type OwnerIntakeStatus = 'pending' | 'applying' | 'applied' | 'unresolved'

export interface OwnerIntakeRecord {
  readonly eventId: string
  readonly scopeId: string
  readonly status: OwnerIntakeStatus
  readonly attempts: number
  readonly nextAttemptAt: number
  readonly durable: boolean
  readonly lastError?: string
  readonly conflictScopes?: readonly string[]
}

/** Durable retry metadata; the observation payload is resolved by the caller from its journal. */
export interface StoredOwnerIntakeRecord {
  readonly eventId: string
  readonly scopeId: string
  readonly status: 'pending' | 'unresolved'
  readonly attempts: number
  readonly nextAttemptAt: number
  readonly lastError?: string
  readonly conflictScopes?: readonly string[]
}

export interface OwnerIntakeIncomingRecord {
  readonly eventId: string
  readonly scopeId: string
  readonly payload: unknown
  readonly enqueuedAt: number
}

export interface OwnerIntakeStorage {
  load(): Promise<readonly StoredOwnerIntakeRecord[]> | readonly StoredOwnerIntakeRecord[]
  save(records: readonly StoredOwnerIntakeRecord[]): Promise<void> | void
  remember?(eventId: string, payload: unknown): void
  payloadOf?(eventId: string): unknown
  /** Drop the replay payload of a settled or rejected observation. */
  forget?(eventId: string): void
  /** Release workspace queue ownership held by this storage instance. */
  release?(): Promise<void> | void
  /** Durably journal an incoming observation before main queue ownership is available. */
  enqueueIncoming?(
    observation: OwnerIntakeObservation,
    payload: unknown,
  ): Promise<OwnerIntakeIncomingRecord> | OwnerIntakeIncomingRecord
  /** Verified unconfirmed incoming observations from the shared outbox. */
  pendingIncoming?():
    | Promise<readonly OwnerIntakeIncomingRecord[]>
    | readonly OwnerIntakeIncomingRecord[]
  /** Confirm incoming observations once durably represented in the main queue. */
  ackIncoming?(eventIds: readonly string[]): Promise<void> | void
}

export type OwnerIntakeAttempt =
  | { readonly status: 'applied' }
  | { readonly status: 'retry'; readonly reason?: string }
  | { readonly status: 'unresolved'; readonly reason: string }

export type OwnerIntakeApply = (
  observation: OwnerIntakeObservation,
) => OwnerIntakeAttempt | Promise<OwnerIntakeAttempt>

export interface OwnerIntakeTimers {
  setTimeout(callback: () => void, delayMs: number): unknown
  clearTimeout(handle: unknown): void
}

export type OwnerIntakeSubmitResult =
  | {
      readonly ok: true
      readonly duplicate: boolean
      readonly status: OwnerIntakeStatus
      readonly durable: boolean
    }
  | {
      readonly ok: false
      readonly reason: 'invalid_observation' | 'retry_queue_full' | 'owner_intake_unavailable'
      readonly retryable: boolean
    }

export type OwnerIntakeBlockReason =
  | 'owner_intake_pending'
  | 'owner_intake_unresolved'
  | 'owner_intake_unavailable'

export type OwnerIntakeGateDecision =
  | { readonly allowed: true }
  | {
      readonly allowed: false
      readonly reason: OwnerIntakeBlockReason
      readonly eventIds: readonly string[]
      readonly retryable: boolean
    }

export interface OwnerIntakeOptions {
  readonly workspaceId: string
  readonly projections: ProjectionStore
  readonly apply: OwnerIntakeApply
  readonly storage?: OwnerIntakeStorage
  readonly now?: () => number
  readonly random?: () => number
  readonly timers?: OwnerIntakeTimers
  readonly baseDelayMs?: number
  readonly maxDelayMs?: number
  readonly maxEntries?: number
}

interface Entry {
  readonly eventId: string
  readonly scopeId: string
  status: 'pending' | 'applying' | 'unresolved'
  attempts: number
  nextAttemptAt: number
  durable: boolean
  revision: number
  lastError?: string
  conflictScopes?: Set<string>
}

const DEFAULT_TIMERS: OwnerIntakeTimers = {
  setTimeout(callback, delayMs) {
    const handle = setTimeout(callback, delayMs)
    handle.unref?.()
    return handle
  },
  clearTimeout(handle) {
    clearTimeout(handle as ReturnType<typeof setTimeout>)
  },
}

/**
 * Per-workspace owner-intake retry queue. It never blocks a handler: state changes are
 * synchronous, attempts run on injected timers, and durable retry metadata goes through
 * injected storage. Poisoned/unresolved events block only their own scope in projections.
 */
export class OwnerIntakeRetry {
  private readonly workspaceId: string
  private readonly projections: ProjectionStore
  private readonly apply: OwnerIntakeApply
  private readonly storage: OwnerIntakeStorage | undefined
  private readonly now: () => number
  private readonly random: () => number
  private readonly timers: OwnerIntakeTimers
  private readonly baseDelayMs: number
  private readonly maxDelayMs: number
  private readonly maxEntries: number
  private readonly entries = new Map<string, Entry>()
  private readonly settled = new Set<string>()
  private readonly journaled = new Set<string>()
  private readonly mainEventIds = new Set<string>()
  private readonly pendingIncoming = new Map<
    string,
    { readonly observation: OwnerIntakeObservation; readonly payload: unknown }
  >()
  private readonly reservations = new Map<
    string,
    {
      readonly scopeId: string
      readonly promise: Promise<void>
      readonly release: () => void
    }
  >()
  private readonly deferredIncoming = new Map<string, string>()
  private loadInFlight: Promise<void> | undefined
  private loadRetryTimer: unknown
  private loadRetryAttempt = 0
  private incomingPollTimer: unknown
  private incomingRefresh: Promise<void> | undefined
  private incomingRetryTimer: unknown
  private incomingRetryAttempt = 0
  private loaded = false
  private unavailable = false
  private overflowBlocked = false
  private disposed = false
  private attemptTimer: unknown
  private timerDueAt: number | undefined
  private persistRetryTimer: unknown
  private persistRetryAttempt = 0
  private persistDirty = false
  private persistChain: Promise<void> = Promise.resolve()

  constructor(options: OwnerIntakeOptions) {
    if (!isBoundedText(options.workspaceId)) {
      throw new RangeError('workspaceId must be a non-empty bounded string')
    }
    this.workspaceId = ownerIntakeWorkspaceKey(options.workspaceId)
    this.projections = options.projections
    this.apply = options.apply
    this.storage = options.storage
    this.baseDelayMs = options.baseDelayMs ?? DEFAULT_OWNER_INTAKE_BASE_DELAY_MS
    this.maxDelayMs = options.maxDelayMs ?? DEFAULT_OWNER_INTAKE_MAX_DELAY_MS
    this.maxEntries = options.maxEntries ?? DEFAULT_OWNER_INTAKE_MAX_ENTRIES
    if (!positiveInteger(this.baseDelayMs)) {
      throw new RangeError('baseDelayMs must be a positive integer')
    }
    if (!positiveInteger(this.maxDelayMs) || this.maxDelayMs < this.baseDelayMs) {
      throw new RangeError('maxDelayMs must be a positive integer at least baseDelayMs')
    }
    if (!positiveInteger(this.maxEntries)) {
      throw new RangeError('maxEntries must be a positive integer')
    }
    this.now = options.now ?? (() => Date.now())
    this.random = options.random ?? (() => Math.random())
    this.timers = options.timers ?? DEFAULT_TIMERS
  }

  /** Loads durable retry metadata, re-poisons its events, and arms due retries without a host event. */
  start(): Promise<void> {
    if (this.disposed || this.unavailable || this.loaded) return Promise.resolve()
    if (this.loadInFlight !== undefined) return this.loadInFlight
    if (this.loadRetryTimer !== undefined) return Promise.resolve()
    return this.beginLoad()
  }

  /** Registers one owner observation; duplicate ids never reset attempts or reapply settled work. */
  submit(observation: OwnerIntakeObservation): Promise<OwnerIntakeSubmitResult> {
    if (!isValidObservation(observation)) {
      return Promise.resolve(
        Object.freeze({ ok: false, reason: 'invalid_observation', retryable: false }),
      )
    }
    if (this.unavailable || this.disposed) {
      return Promise.resolve(
        Object.freeze({ ok: false, reason: 'owner_intake_unavailable', retryable: true }),
      )
    }
    if (this.loaded) return this.admitObservation(observation)
    return this.submitAfterLoad(observation)
  }

  private async submitAfterLoad(
    observation: OwnerIntakeObservation,
  ): Promise<OwnerIntakeSubmitResult> {
    await this.start()
    if (this.unavailable || this.disposed) {
      return Object.freeze({ ok: false, reason: 'owner_intake_unavailable', retryable: true })
    }
    return this.admitObservation(observation)
  }

  private async admitObservation(
    observation: OwnerIntakeObservation,
  ): Promise<OwnerIntakeSubmitResult> {
    const { eventId, scopeId } = observation
    const existing = this.entries.get(eventId)
    if (existing !== undefined) {
      if (!entryBlocksScope(existing, scopeId)) {
        return Object.freeze({ ok: false, reason: 'invalid_observation', retryable: false })
      }
      if (!existing.durable && !this.disposed && this.loaded) {
        try {
          await this.persist()
        } catch {
          // Persistence retry is already scheduled; the receipt below reports the actual state.
        }
      }
      return Object.freeze({
        ok: true,
        duplicate: true,
        status: existing.status,
        durable: existing.durable || this.journaled.has(eventId),
      })
    }
    if (this.settled.has(eventId)) {
      return Object.freeze({ ok: true, duplicate: true, status: 'applied', durable: true })
    }
    const deferredScope = this.deferredIncoming.get(eventId)
    if (deferredScope !== undefined) {
      if (deferredScope !== scopeId) {
        return Object.freeze({ ok: false, reason: 'invalid_observation', retryable: false })
      }
      return Object.freeze({
        ok: true,
        duplicate: true,
        status: 'pending',
        durable: this.journaled.has(eventId),
      })
    }
    const inFlight = this.reservations.get(eventId)
    if (inFlight !== undefined) {
      await inFlight.promise
      if (this.unavailable || this.disposed) {
        return Object.freeze({ ok: false, reason: 'owner_intake_unavailable', retryable: true })
      }
      return this.submit(observation)
    }
    if (this.entries.size + this.reservations.size >= this.maxEntries) {
      // Unknown poison ids fail closed globally until this event is accepted and settles.
      // Publish the prohibition synchronously before the returned promise settles:
      // protected gates gate on this field and must never see a stale allow.
      this.overflowBlocked = true
      this.projections.poisonEvent(this.workspaceId, eventId)
      return Object.freeze({ ok: false, reason: 'retry_queue_full', retryable: true })
    }
    let resolveReservation: (() => void) | undefined
    const reservationPromise = new Promise<void>((resolve) => {
      resolveReservation = resolve
    })
    let held = true
    const releaseReservation = (): void => {
      if (!held) return
      held = false
      this.reservations.delete(eventId)
      resolveReservation?.()
    }
    this.reservations.set(eventId, {
      scopeId,
      promise: reservationPromise,
      release: releaseReservation,
    })
    this.projections.poisonEvent(this.workspaceId, eventId)
    try {
      if (this.storage?.enqueueIncoming !== undefined && !this.journaled.has(eventId)) {
        const payload = this.storage.payloadOf?.(eventId)
        try {
          await this.storage.enqueueIncoming(observation, payload)
          this.journaled.add(eventId)
          this.pendingIncoming.delete(eventId)
        } catch (error) {
          if (isIncomingFullError(error)) {
            this.overflowBlocked = true
            this.projections.poisonEvent(this.workspaceId, eventId)
            return Object.freeze({ ok: false, reason: 'retry_queue_full', retryable: true })
          }
          if (isIncomingConflictError(error) || error instanceof TypeError) {
            if (error instanceof TypeError) {
              this.projections.resolvePoisonEvent(this.workspaceId, eventId)
            }
            return Object.freeze({ ok: false, reason: 'invalid_observation', retryable: false })
          }
          if (isRetryableStorageError(error)) {
            this.pendingIncoming.set(eventId, { observation, payload })
            this.scheduleIncomingRetry()
          } else {
            this.markUnavailable()
            return Object.freeze({ ok: false, reason: 'owner_intake_unavailable', retryable: true })
          }
        }
      }
      if (this.unavailable || this.disposed) {
        return Object.freeze({ ok: false, reason: 'owner_intake_unavailable', retryable: true })
      }
      const loadedExisting = this.entries.get(eventId)
      if (loadedExisting !== undefined) {
        if (!entryBlocksScope(loadedExisting, scopeId)) {
          return Object.freeze({ ok: false, reason: 'invalid_observation', retryable: false })
        }
        if (!loadedExisting.durable && !this.disposed && this.loaded) {
          try {
            await this.persist()
          } catch {
            // Persistence retry is already scheduled; the receipt reports the actual state.
          }
        }
        return Object.freeze({
          ok: true,
          duplicate: true,
          status: loadedExisting.status,
          durable: loadedExisting.durable || this.journaled.has(eventId),
        })
      }
      if (this.settled.has(eventId)) {
        return Object.freeze({ ok: true, duplicate: true, status: 'applied', durable: true })
      }
      if (this.entries.size + this.reservations.size - 1 >= this.maxEntries) {
        this.overflowBlocked = true
        this.projections.poisonEvent(this.workspaceId, eventId)
        return Object.freeze({ ok: false, reason: 'retry_queue_full', retryable: true })
      }
      releaseReservation()
      const now = this.now()
      const entry: Entry = {
        eventId,
        scopeId,
        status: 'pending',
        attempts: 0,
        nextAttemptAt: now,
        durable: this.storage === undefined,
        revision: 1,
      }
      this.entries.set(eventId, entry)
      this.projections.poisonEvent(this.workspaceId, eventId)
      if (this.storage !== undefined && this.loaded) {
        try {
          await this.persist()
        } catch {
          // Persistence retry is already scheduled; the receipt reports the actual durable flag.
        }
      }
      if (!this.disposed && entry.durable) this.armTimer()
      return Object.freeze({
        ok: true,
        duplicate: false,
        status: entry.status,
        durable: entry.durable || this.journaled.has(eventId),
      })
    } finally {
      releaseReservation()
    }
  }

  /** Remembers an owner input and durably journals it before queue admission. */
  async rememberAndSubmit(
    observation: OwnerIntakeObservation,
    payload: unknown,
  ): Promise<OwnerIntakeSubmitResult> {
    if (!isValidObservation(observation)) {
      return Object.freeze({ ok: false, reason: 'invalid_observation', retryable: false })
    }
    this.storage?.remember?.(observation.eventId, payload)
    return this.submit(observation)
  }

  /**
   * Fail-closed projection gate for protected operations (archive, merge, update_goal, close).
   * Pending/unresolved entries refuse only their own scope; unknown/overflow poisoning refuses all.
   */
  checkProtected(scopeId: string): OwnerIntakeGateDecision {
    if (this.unavailable) return blocked('owner_intake_unavailable', [], true)
    if (!isBoundedText(scopeId)) return blocked('owner_intake_unavailable', [], false)
    if (!this.loaded) {
      const reserved = this.pendingScopeEventIds(scopeId)
      return reserved.length === 0
        ? blocked('owner_intake_unavailable', [], true)
        : blocked('owner_intake_pending', reserved, true)
    }
    // Snapshot limits are resolved internally; only the poisoned event list is needed here.
    const snapshot = this.projections.snapshot(this.workspaceId, {
      decisions: 1,
      poisonedEventIds: MAX_GATE_POISON_IDS,
      leases: 1,
      invalidatedScopes: 1,
      workspaces: 1,
    })
    if (snapshot.unresolvedOverflow || snapshot.poisonedEventIds.length >= MAX_GATE_POISON_IDS) {
      return blocked('owner_intake_unavailable', [], true)
    }
    const matched: string[] = []
    for (const eventId of snapshot.poisonedEventIds) {
      const entry = this.entries.get(eventId)
      if (entry === undefined) {
        if (this.reservations.has(eventId) || this.deferredIncoming.has(eventId)) continue
        return blocked('owner_intake_unavailable', [eventId], true)
      }
      if (!entryBlocksScope(entry, scopeId) || matched.includes(eventId)) continue
      matched.push(eventId)
    }
    // The overflowed event was accepted or cleared; normal poisoning remains.
    this.overflowBlocked = false
    for (const entry of this.entries.values()) {
      if (entryBlocksScope(entry, scopeId) && !matched.includes(entry.eventId)) {
        matched.push(entry.eventId)
      }
    }
    for (const eventId of this.pendingScopeEventIds(scopeId)) {
      if (!matched.includes(eventId)) matched.push(eventId)
    }
    if (matched.length === 0) return Object.freeze({ allowed: true })
    const unresolved = matched.some((eventId) => this.entries.get(eventId)?.status === 'unresolved')
    return blocked(
      unresolved ? 'owner_intake_unresolved' : 'owner_intake_pending',
      matched,
      !unresolved,
    )
  }

  private pendingScopeEventIds(scopeId: string): string[] {
    const ids: string[] = []
    for (const [eventId, reservation] of this.reservations) {
      if (reservation.scopeId === scopeId) ids.push(eventId)
    }
    for (const [eventId, deferredScope] of this.deferredIncoming) {
      if (deferredScope === scopeId && !ids.includes(eventId)) ids.push(eventId)
    }
    return ids
  }

  records(): readonly OwnerIntakeRecord[] {
    return Object.freeze([...this.entries.values()].map((entry) => this.publicRecord(entry)))
  }

  /** Whether a local overflow currently forbids every protected operation. */
  get overflowed(): boolean {
    return this.overflowBlocked
  }

  inspect(eventId: string): OwnerIntakeRecord | undefined {
    const entry = this.entries.get(eventId)
    return entry === undefined ? undefined : this.publicRecord(entry)
  }

  flush(): Promise<void> {
    return this.persistChain
  }

  async dispose(): Promise<void> {
    if (this.disposed) return
    this.disposed = true
    this.overflowBlocked = false
    if (this.attemptTimer !== undefined) {
      this.timers.clearTimeout(this.attemptTimer)
      this.attemptTimer = undefined
      this.timerDueAt = undefined
    }
    if (this.persistRetryTimer !== undefined) {
      this.timers.clearTimeout(this.persistRetryTimer)
      this.persistRetryTimer = undefined
    }
    if (this.loadRetryTimer !== undefined) {
      this.timers.clearTimeout(this.loadRetryTimer)
      this.loadRetryTimer = undefined
    }
    if (this.incomingPollTimer !== undefined) {
      this.timers.clearTimeout(this.incomingPollTimer)
      this.incomingPollTimer = undefined
    }
    if (this.incomingRetryTimer !== undefined) {
      this.timers.clearTimeout(this.incomingRetryTimer)
      this.incomingRetryTimer = undefined
    }
    if (this.persistDirty) await this.persist().catch(() => undefined)
    await this.persistChain
    if (this.incomingRefresh !== undefined) await this.incomingRefresh.catch(() => undefined)
    try {
      await this.storage?.release?.()
    } catch {
      // Disposal is best-effort for ownership release; the marker becomes reclaimable with the process.
    }
  }

  private beginLoad(): Promise<void> {
    if (this.loadInFlight !== undefined) return this.loadInFlight
    const run = this.attemptLoad()
    this.loadInFlight = run
    const clear = (): void => {
      if (this.loadInFlight === run) this.loadInFlight = undefined
    }
    void run.then(clear, clear)
    return run
  }

  private async attemptLoad(): Promise<void> {
    const storage = this.storage
    if (storage === undefined) {
      this.loaded = true
      this.overflowBlocked = false
      this.armTimer()
      return
    }
    let raw: unknown
    try {
      raw = await storage.load()
    } catch (error) {
      if (this.disposed) return
      if (isRetryableStorageError(error)) {
        this.scheduleLoadRetry()
        return
      }
      this.markUnavailable()
      return
    }
    if (this.disposed || this.unavailable) return
    const records = parseStoredRecords(raw, this.maxEntries)
    if (records === undefined) {
      this.markUnavailable()
      return
    }
    this.mainEventIds.clear()
    const diskRecordIds = new Set<string>()
    for (const record of records) {
      if (record.status === 'unresolved' && record.lastError === UNSUPPORTED_OWNER_TEXT_MESSAGE) {
        continue
      }
      diskRecordIds.add(record.eventId)
    }
    const localOnly = [...this.entries.values()].filter(
      (entry) => !diskRecordIds.has(entry.eventId),
    )
    const localSlots = Math.max(0, this.maxEntries - diskRecordIds.size)
    for (let index = localSlots; index < localOnly.length; index += 1) {
      const evicted = localOnly[index]
      if (evicted === undefined) continue
      this.entries.delete(evicted.eventId)
      this.deferEvictedEntry(evicted)
    }
    let droppedLegacy = false
    for (const record of records) {
      if (record.status === 'unresolved' && record.lastError === UNSUPPORTED_OWNER_TEXT_MESSAGE) {
        droppedLegacy = true
        this.forgetPayload(record.eventId)
        if (this.entries.delete(record.eventId)) {
          this.projections.resolvePoisonEvent(this.workspaceId, record.eventId)
        }
        this.markSettled(record.eventId)
        continue
      }
      this.mainEventIds.add(record.eventId)
      const local = this.entries.get(record.eventId)
      this.entries.set(
        record.eventId,
        local === undefined
          ? {
              eventId: record.eventId,
              scopeId: record.scopeId,
              status: record.status,
              attempts: record.attempts,
              nextAttemptAt: record.nextAttemptAt,
              durable: true,
              revision: 0,
              ...(record.lastError === undefined ? {} : { lastError: record.lastError }),
              ...(record.conflictScopes === undefined || record.conflictScopes.length === 0
                ? {}
                : { conflictScopes: new Set(record.conflictScopes) }),
            }
          : mergeLoadedDuplicate(local, record),
      )
      this.projections.poisonEvent(this.workspaceId, record.eventId)
    }
    let incomingEntries: readonly OwnerIntakeIncomingRecord[] = []
    let incomingChanged = false
    if (storage.pendingIncoming !== undefined) {
      try {
        incomingEntries = await storage.pendingIncoming()
      } catch (error) {
        if (this.disposed) return
        if (isRetryableStorageError(error)) {
          this.scheduleLoadRetry()
          return
        }
        this.markUnavailable()
        return
      }
      if (this.disposed || this.unavailable) return
      for (const incoming of incomingEntries) {
        if (this.ingestIncoming(incoming)) incomingChanged = true
      }
    }
    if (this.entries.size > this.maxEntries) {
      this.markUnavailable()
      return
    }
    this.loaded = true
    this.overflowBlocked = false
    this.loadRetryAttempt = 0
    if (this.loadRetryTimer !== undefined) {
      this.timers.clearTimeout(this.loadRetryTimer)
      this.loadRetryTimer = undefined
    }
    const queuedLocally = [...this.entries.values()].some((entry) => !entry.durable)
    if (droppedLegacy || queuedLocally || incomingChanged) {
      try {
        await this.persist()
      } catch {
        // Persistence retry keeps the locally queued events and truthful durable flags.
      }
    }
    if (this.disposed) return
    this.armTimer()
    this.armIncomingPoll()
  }

  private ingestIncoming(incoming: OwnerIntakeIncomingRecord): boolean {
    if (this.disposed || this.unavailable) return false
    if (!isBoundedText(incoming.eventId) || !isBoundedText(incoming.scopeId)) {
      this.markUnavailable()
      return false
    }
    this.journaled.add(incoming.eventId)
    const existing = this.entries.get(incoming.eventId)
    if (existing !== undefined) {
      this.deferredIncoming.delete(incoming.eventId)
      const mainDurable = this.mainEventIds.has(incoming.eventId)
      const merged = mergeIncomingDuplicate(existing, incoming)
      this.entries.set(incoming.eventId, merged)
      if (!mainDurable) this.rememberIncomingPayload(incoming)
      this.projections.poisonEvent(this.workspaceId, incoming.eventId)
      return true
    }
    if (this.settled.has(incoming.eventId)) {
      this.deferredIncoming.delete(incoming.eventId)
      return true
    }
    if (this.entries.size >= this.maxEntries) {
      this.deferredIncoming.set(incoming.eventId, incoming.scopeId)
      this.projections.poisonEvent(this.workspaceId, incoming.eventId)
      return false
    }
    this.deferredIncoming.delete(incoming.eventId)
    this.rememberIncomingPayload(incoming)
    this.entries.set(incoming.eventId, {
      eventId: incoming.eventId,
      scopeId: incoming.scopeId,
      status: 'pending',
      attempts: 0,
      nextAttemptAt: this.now(),
      durable: false,
      revision: 1,
    })
    this.projections.poisonEvent(this.workspaceId, incoming.eventId)
    return true
  }

  private deferEvictedEntry(entry: Entry): void {
    this.deferredIncoming.set(entry.eventId, entry.scopeId)
    this.projections.poisonEvent(this.workspaceId, entry.eventId)
    if (this.journaled.has(entry.eventId) || this.pendingIncoming.has(entry.eventId)) return
    if (this.storage?.enqueueIncoming === undefined) return
    this.pendingIncoming.set(entry.eventId, {
      observation: { eventId: entry.eventId, scopeId: entry.scopeId },
      payload: this.storage.payloadOf?.(entry.eventId),
    })
    this.scheduleIncomingRetry()
  }

  private rememberIncomingPayload(incoming: OwnerIntakeIncomingRecord): void {
    if (!isRecord(incoming.payload)) return
    if (this.storage?.remember === undefined) return
    if (this.storage.payloadOf?.(incoming.eventId) !== undefined) return
    this.storage.remember(incoming.eventId, incoming.payload)
  }

  private armIncomingPoll(): void {
    if (
      this.disposed ||
      this.unavailable ||
      !this.loaded ||
      this.storage?.pendingIncoming === undefined
    ) {
      return
    }
    if (this.incomingPollTimer !== undefined) return
    this.incomingPollTimer = this.timers.setTimeout(() => {
      this.incomingPollTimer = undefined
      if (this.disposed || this.unavailable || !this.loaded) return
      void this.refreshIncoming()
        .catch(() => undefined)
        .finally(() => {
          if (!this.disposed) this.armIncomingPoll()
        })
    }, this.baseDelayMs)
  }

  private refreshIncoming(): Promise<void> {
    if (
      this.disposed ||
      this.unavailable ||
      !this.loaded ||
      this.storage?.pendingIncoming === undefined
    ) {
      return Promise.resolve()
    }
    if (this.incomingRefresh !== undefined) return this.incomingRefresh
    const run = this.refreshIncomingLocked()
    this.incomingRefresh = run
    const clear = (): void => {
      if (this.incomingRefresh === run) this.incomingRefresh = undefined
    }
    void run.then(clear, clear)
    return run
  }

  private async refreshIncomingLocked(): Promise<void> {
    const storage = this.storage
    if (storage?.pendingIncoming === undefined) return
    let incoming: readonly OwnerIntakeIncomingRecord[]
    try {
      incoming = await storage.pendingIncoming()
    } catch (error) {
      if (this.disposed) return
      if (isRetryableStorageError(error)) return
      this.markUnavailable()
      return
    }
    if (this.disposed || this.unavailable || incoming.length === 0) return
    let changed = false
    for (const entry of incoming) {
      if (this.ingestIncoming(entry)) changed = true
    }
    if (this.disposed || this.unavailable || !changed) return
    try {
      await this.persist()
    } catch {
      // Persistence retry retains the outbox entries and local queue state.
    }
  }

  private scheduleIncomingRetry(): void {
    if (
      this.disposed ||
      this.unavailable ||
      this.storage?.enqueueIncoming === undefined ||
      this.incomingRetryTimer !== undefined
    ) {
      return
    }
    this.incomingRetryAttempt += 1
    const delay = this.delayFor(this.incomingRetryAttempt)
    this.incomingRetryTimer = this.timers.setTimeout(() => {
      this.incomingRetryTimer = undefined
      if (this.disposed || this.unavailable) return
      void this.flushPendingIncoming().catch(() => undefined)
    }, delay)
  }

  private async flushPendingIncoming(): Promise<void> {
    const enqueue = this.storage?.enqueueIncoming
    if (enqueue === undefined || this.storage === undefined || this.disposed || this.unavailable) {
      return
    }
    let changed = false
    for (const [eventId, item] of [...this.pendingIncoming]) {
      try {
        await enqueue.call(this.storage, item.observation, item.payload)
        this.pendingIncoming.delete(eventId)
        this.journaled.add(eventId)
        changed = true
      } catch (error) {
        if (isIncomingFullError(error)) {
          this.pendingIncoming.delete(eventId)
          this.overflowBlocked = true
          this.projections.poisonEvent(this.workspaceId, eventId)
          continue
        }
        if (isIncomingConflictError(error)) {
          this.pendingIncoming.delete(eventId)
          continue
        }
        if (isRetryableStorageError(error)) {
          this.scheduleIncomingRetry()
          break
        }
        this.markUnavailable()
        return
      }
    }
    if (this.pendingIncoming.size === 0) this.incomingRetryAttempt = 0
    if (changed && this.loaded && !this.disposed) {
      try {
        await this.persist()
      } catch {
        // Persistence retry covers both main state and outbox acknowledgement.
      }
      if (this.deferredIncoming.size > 0) {
        void this.refreshIncoming().catch(() => undefined)
      }
    }
  }

  private scheduleLoadRetry(): void {
    if (this.disposed || this.unavailable || this.loaded || this.loadRetryTimer !== undefined)
      return
    this.loadRetryAttempt += 1
    const delay = this.delayFor(this.loadRetryAttempt)
    this.loadRetryTimer = this.timers.setTimeout(() => {
      this.loadRetryTimer = undefined
      if (this.disposed || this.unavailable || this.loaded) return
      void this.beginLoad().catch(() => undefined)
    }, delay)
  }

  private markUnavailable(): void {
    this.unavailable = true
    this.projections.poisonEvent(this.workspaceId, OWNER_INTAKE_UNAVAILABLE_EVENT_ID)
    try {
      void Promise.resolve(this.storage?.release?.()).catch(() => undefined)
    } catch {
      // Ownership release is best-effort; the process exit still makes the marker reclaimable.
    }
  }

  private armTimer(): void {
    if (this.disposed || this.unavailable || !this.loaded) return
    let dueAt: number | undefined
    for (const entry of this.entries.values()) {
      if (entry.status !== 'pending' || !entry.durable) continue
      if (dueAt === undefined || entry.nextAttemptAt < dueAt) dueAt = entry.nextAttemptAt
    }
    if (dueAt === undefined) {
      if (this.attemptTimer !== undefined) {
        this.timers.clearTimeout(this.attemptTimer)
        this.attemptTimer = undefined
        this.timerDueAt = undefined
      }
      return
    }
    if (
      this.attemptTimer !== undefined &&
      this.timerDueAt !== undefined &&
      this.timerDueAt <= dueAt
    ) {
      return
    }
    if (this.attemptTimer !== undefined) this.timers.clearTimeout(this.attemptTimer)
    this.timerDueAt = dueAt
    this.attemptTimer = this.timers.setTimeout(
      () => {
        this.attemptTimer = undefined
        this.timerDueAt = undefined
        if (!this.disposed) this.runDue()
      },
      Math.max(0, dueAt - this.now()),
    )
  }

  private runDue(): void {
    if (this.disposed || this.unavailable || !this.loaded) return
    const now = this.now()
    const due: Entry[] = []
    for (const entry of this.entries.values()) {
      if (entry.status === 'pending' && entry.durable && entry.nextAttemptAt <= now) due.push(entry)
    }
    for (const entry of due) {
      entry.status = 'applying'
      void this.runAttempt(entry)
    }
    this.armTimer()
  }

  private async runAttempt(entry: Entry): Promise<void> {
    let outcome: OwnerIntakeAttempt
    try {
      outcome = normalizeAttempt(
        await this.apply({ eventId: entry.eventId, scopeId: entry.scopeId }),
      )
    } catch (error) {
      outcome = { status: 'retry', reason: errorText(error) }
    }
    if (this.disposed || this.entries.get(entry.eventId) !== entry) return
    if (outcome.status === 'applied') {
      this.entries.delete(entry.eventId)
      this.projections.resolvePoisonEvent(this.workspaceId, entry.eventId)
      this.markSettled(entry.eventId)
      this.forgetPayload(entry.eventId)
    } else if (outcome.status === 'unresolved') {
      this.forgetPayload(entry.eventId)
      if (outcome.reason === UNSUPPORTED_OWNER_TEXT_MESSAGE) {
        this.entries.delete(entry.eventId)
        this.projections.resolvePoisonEvent(this.workspaceId, entry.eventId)
        this.markSettled(entry.eventId)
      } else {
        entry.status = 'unresolved'
        entry.lastError = boundedError(outcome.reason)
        this.touch(entry)
        this.projections.poisonEvent(this.workspaceId, entry.eventId)
      }
    } else {
      entry.status = 'pending'
      entry.attempts += 1
      entry.lastError = boundedError(outcome.reason ?? 'owner intake attempt failed')
      entry.nextAttemptAt = this.now() + this.delayFor(entry.attempts)
      this.touch(entry)
      this.projections.poisonEvent(this.workspaceId, entry.eventId)
    }
    this.armTimer()
    void this.persist().catch(() => undefined)
    if (this.deferredIncoming.size > 0) {
      void this.refreshIncoming().catch(() => undefined)
    }
  }

  private forgetPayload(eventId: string): void {
    this.storage?.forget?.(eventId)
  }

  private markSettled(eventId: string): void {
    this.settled.delete(eventId)
    this.settled.add(eventId)
    while (this.settled.size > this.maxEntries) {
      const oldest = this.settled.values().next().value
      if (oldest === undefined) break
      this.settled.delete(oldest)
    }
  }

  private delayFor(attempt: number): number {
    const exponent = Math.max(0, Math.min(attempt - 1, 30))
    const ceiling = Math.min(this.maxDelayMs, this.baseDelayMs * 2 ** exponent)
    const noise = clamp01(this.random())
    return Math.max(0, Math.floor(ceiling * (0.5 + 0.5 * noise)))
  }

  private touch(entry: Entry): void {
    entry.revision += 1
    entry.durable = this.storage === undefined
  }

  private publicRecord(entry: Entry): OwnerIntakeRecord {
    return Object.freeze({
      eventId: entry.eventId,
      scopeId: entry.scopeId,
      status: entry.status,
      attempts: entry.attempts,
      nextAttemptAt: entry.nextAttemptAt,
      durable: entry.durable,
      ...(entry.lastError === undefined ? {} : { lastError: entry.lastError }),
      ...(entry.conflictScopes === undefined || entry.conflictScopes.size === 0
        ? {}
        : { conflictScopes: Object.freeze([...entry.conflictScopes].sort()) }),
    })
  }

  private storedSnapshot(): {
    readonly records: StoredOwnerIntakeRecord[]
    readonly captured: readonly { readonly entry: Entry; readonly revision: number }[]
  } {
    const sorted = [...this.entries.values()].sort((left, right) =>
      left.eventId < right.eventId ? -1 : left.eventId > right.eventId ? 1 : 0,
    )
    const captured = sorted.map((entry) => ({ entry, revision: entry.revision }))
    const records = sorted.map((entry) =>
      Object.freeze({
        eventId: entry.eventId,
        scopeId: entry.scopeId,
        status: entry.status === 'unresolved' ? 'unresolved' : 'pending',
        attempts: entry.attempts,
        nextAttemptAt: entry.nextAttemptAt,
        ...(entry.lastError === undefined ? {} : { lastError: entry.lastError }),
        ...(entry.conflictScopes === undefined || entry.conflictScopes.size === 0
          ? {}
          : { conflictScopes: Object.freeze([...entry.conflictScopes].sort()) }),
      }),
    )
    return { records, captured }
  }

  private persist(): Promise<void> {
    const storage = this.storage
    if (storage === undefined) return Promise.resolve()
    if (!this.loaded) return Promise.resolve()
    this.persistDirty = true
    const run = this.persistChain.then(async () => {
      if (!this.persistDirty) return
      this.persistDirty = false
      const snapshot = this.storedSnapshot()
      if (snapshot.records.length > this.maxEntries) {
        this.markUnavailable()
        throw new Error('owner-intake queue state exceeds maxEntries')
      }
      try {
        await storage.save(snapshot.records)
        for (const item of snapshot.captured) {
          if (
            this.entries.get(item.entry.eventId) === item.entry &&
            item.entry.revision === item.revision
          ) {
            item.entry.durable = true
          }
        }
        await this.ackConfirmedIncoming(snapshot.records)
        this.persistRetryAttempt = 0
        if (this.persistRetryTimer !== undefined) {
          this.timers.clearTimeout(this.persistRetryTimer)
          this.persistRetryTimer = undefined
        }
        this.armTimer()
      } catch (error) {
        if (isIncomingCorruptionError(error)) {
          this.markUnavailable()
          throw error
        }
        this.persistDirty = true
        this.schedulePersistRetry()
        throw error
      }
    })
    this.persistChain = run.then(
      () => undefined,
      () => undefined,
    )
    return run
  }

  private async ackConfirmedIncoming(records: readonly StoredOwnerIntakeRecord[]): Promise<void> {
    const ack = this.storage?.ackIncoming
    if (ack === undefined || this.storage === undefined || this.journaled.size === 0) return
    const saved = new Set(records.map((record) => record.eventId))
    const confirmed = [...this.journaled].filter(
      (eventId) => saved.has(eventId) || this.settled.has(eventId),
    )
    if (confirmed.length === 0) return
    await ack.call(this.storage, confirmed)
    for (const eventId of confirmed) this.journaled.delete(eventId)
  }

  private schedulePersistRetry(): void {
    if (
      this.disposed ||
      this.unavailable ||
      this.storage === undefined ||
      this.persistRetryTimer !== undefined
    ) {
      return
    }
    this.persistRetryAttempt += 1
    const delay = this.delayFor(this.persistRetryAttempt)
    this.persistRetryTimer = this.timers.setTimeout(() => {
      this.persistRetryTimer = undefined
      if (this.disposed) return
      void this.persist().catch(() => undefined)
    }, delay)
  }
}

function entryBlocksScope(entry: Entry, scopeId: string): boolean {
  return entry.scopeId === scopeId || entry.conflictScopes?.has(scopeId) === true
}

/** Durable disk state wins; an unresolved or cross-scope duplicate never downgrades it. */
function mergeLoadedDuplicate(local: Entry, record: StoredOwnerIntakeRecord): Entry {
  const conflictScopes = new Set([
    ...(record.conflictScopes ?? []),
    ...(local.conflictScopes ?? []),
  ])
  const scopeConflict = local.scopeId !== record.scopeId
  if (scopeConflict) conflictScopes.add(local.scopeId)
  let status: Entry['status'] =
    record.status === 'unresolved' || local.status === 'unresolved' ? 'unresolved' : record.status
  let lastError =
    status === 'unresolved'
      ? record.status === 'unresolved'
        ? (record.lastError ?? local.lastError)
        : (local.lastError ?? record.lastError)
      : (record.lastError ?? local.lastError)
  if (scopeConflict && status !== 'unresolved') {
    status = 'unresolved'
    lastError = 'owner-intake conflicting duplicate observation scope'
  } else if (status === 'unresolved' && lastError === undefined && record.status !== 'unresolved') {
    lastError = 'owner-intake unresolved'
  }
  const changed =
    status !== record.status ||
    lastError !== record.lastError ||
    !sameConflictScopes(conflictScopes, record.conflictScopes)
  return {
    eventId: record.eventId,
    scopeId: record.scopeId,
    status,
    attempts: Math.max(record.attempts, local.attempts),
    nextAttemptAt: record.nextAttemptAt,
    durable: !changed,
    revision: changed ? 1 : 0,
    ...(lastError === undefined ? {} : { lastError }),
    ...(conflictScopes.size === 0 ? {} : { conflictScopes }),
  }
}

function sameConflictScopes(
  scopes: ReadonlySet<string>,
  stored: readonly string[] | undefined,
): boolean {
  const previous = stored ?? []
  if (scopes.size !== previous.length) return false
  const previousSet = new Set(previous)
  if (previousSet.size !== previous.length) return false
  for (const scope of scopes) {
    if (!previousSet.has(scope)) return false
  }
  return true
}

function mergeIncomingDuplicate(existing: Entry, incoming: OwnerIntakeIncomingRecord): Entry {
  if (existing.status === 'applying') return existing
  const conflictScopes = new Set(existing.conflictScopes ?? [])
  const scopeConflict = existing.scopeId !== incoming.scopeId
  if (scopeConflict) conflictScopes.add(incoming.scopeId)
  const scopesChanged = !sameScopeSet(existing.conflictScopes, conflictScopes)
  let status = existing.status
  let lastError = existing.lastError
  let changed = scopesChanged
  if (scopeConflict && status !== 'unresolved') {
    status = 'unresolved'
    lastError = 'owner-intake conflicting duplicate observation scope'
    changed = true
  }
  if (!changed) return existing
  return {
    eventId: existing.eventId,
    scopeId: existing.scopeId,
    status,
    attempts: existing.attempts,
    nextAttemptAt: existing.nextAttemptAt,
    durable: false,
    revision: existing.revision + 1,
    ...(lastError === undefined ? {} : { lastError }),
    ...(conflictScopes.size === 0 ? {} : { conflictScopes }),
  }
}

function sameScopeSet(left: ReadonlySet<string> | undefined, right: ReadonlySet<string>): boolean {
  if ((left?.size ?? 0) !== right.size) return false
  if (left === undefined) return right.size === 0
  for (const scope of right) {
    if (!left.has(scope)) return false
  }
  return true
}

function isIncomingCorruptionError(error: unknown): boolean {
  return isRecord(error) && error.code === 'owner_intake_incoming_corrupt'
}

function isIncomingFullError(error: unknown): boolean {
  return isRecord(error) && error.code === 'owner_intake_incoming_full'
}

function isIncomingConflictError(error: unknown): boolean {
  return isRecord(error) && error.code === 'owner_intake_incoming_conflict'
}

function blocked(
  reason: OwnerIntakeBlockReason,
  eventIds: readonly string[],
  retryable: boolean,
): OwnerIntakeGateDecision {
  return Object.freeze({
    allowed: false,
    reason,
    eventIds: Object.freeze([...eventIds]),
    retryable,
  })
}

function normalizeAttempt(value: unknown): OwnerIntakeAttempt {
  if (isRecord(value)) {
    if (value.status === 'applied') return { status: 'applied' }
    if (value.status === 'unresolved') {
      const reason =
        typeof value.reason === 'string' && value.reason.length > 0
          ? value.reason
          : 'owner intake unresolved'
      return { status: 'unresolved', reason: boundedError(reason) }
    }
    if (value.status === 'retry') {
      const reason =
        typeof value.reason === 'string' && value.reason.length > 0
          ? value.reason
          : 'owner intake attempt failed'
      return { status: 'retry', reason: boundedError(reason) }
    }
  }
  return { status: 'retry', reason: 'invalid owner-intake attempt result' }
}

function parseStoredRecords(
  value: unknown,
  maxEntries: number,
): StoredOwnerIntakeRecord[] | undefined {
  if (!Array.isArray(value) || value.length > maxEntries) return undefined
  const seen = new Set<string>()
  const records: StoredOwnerIntakeRecord[] = []
  for (const raw of value) {
    if (!isRecord(raw)) return undefined
    const { eventId, scopeId, status, attempts, nextAttemptAt, lastError, conflictScopes } = raw
    if (!isBoundedText(eventId) || !isBoundedText(scopeId)) return undefined
    if (status !== 'pending' && status !== 'unresolved') return undefined
    if (typeof attempts !== 'number' || !Number.isSafeInteger(attempts) || attempts < 0) {
      return undefined
    }
    if (typeof nextAttemptAt !== 'number' || !Number.isFinite(nextAttemptAt)) return undefined
    if (lastError !== undefined && !isBoundedText(lastError)) return undefined
    let storedConflictScopes: readonly string[] | undefined
    if (conflictScopes !== undefined) {
      if (!Array.isArray(conflictScopes) || conflictScopes.length > maxEntries) return undefined
      const parsedScopes: string[] = []
      for (const scope of conflictScopes) {
        if (!isBoundedText(scope) || parsedScopes.includes(scope)) return undefined
        parsedScopes.push(scope)
      }
      storedConflictScopes = Object.freeze(parsedScopes)
    }
    if (seen.has(eventId)) return undefined
    seen.add(eventId)
    records.push(
      Object.freeze({
        eventId,
        scopeId,
        status,
        attempts,
        nextAttemptAt,
        ...(lastError === undefined ? {} : { lastError }),
        ...(storedConflictScopes === undefined ? {} : { conflictScopes: storedConflictScopes }),
      }),
    )
  }
  return records
}

function isValidObservation(value: unknown): value is OwnerIntakeObservation {
  return isRecord(value) && isBoundedText(value.eventId) && isBoundedText(value.scopeId)
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isRetryableStorageError(error: unknown): boolean {
  if (!isRecord(error)) return false
  if (error.retryable === true) return true
  return error.code === 'ENOENT' || error.code === 'EBUSY' || error.code === 'EPERM'
}

function isBoundedText(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= MAX_EVENT_TEXT_LENGTH
}

function positiveInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0
}

function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0
  return Math.min(1, Math.max(0, value))
}

function errorText(error: unknown): string {
  const raw =
    error instanceof Error
      ? error.message
      : typeof error === 'string'
        ? error
        : 'owner-intake attempt failed'
  return boundedError(raw.length === 0 ? 'owner-intake attempt failed' : raw)
}

function boundedError(value: string): string {
  return value.length <= MAX_LAST_ERROR_LENGTH ? value : value.slice(0, MAX_LAST_ERROR_LENGTH)
}
