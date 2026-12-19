import { join } from 'node:path'
import {
  PRIORITY,
  RUNTIME_CONTRACT_VERSION,
  type RuntimeLease,
  type WorkflowEvent,
} from './contracts.js'
import { type EventInput, EventIntake, type EventSubmitResult } from './event-intake.js'
import { type JournalAppendResult, RuntimeJournal } from './journal.js'
import { LeaseManager, type LeaseManagerOptions } from './leases.js'
import {
  type PreparedProjectionDelta,
  ProjectionStore,
  type ProjectionStoreOptions,
} from './projections.js'
import { type RuntimeJob, RuntimeScheduler } from './scheduler.js'

export interface CoordinatorOptions {
  readonly areaDir: string
  readonly workspaceId: string
  readonly ownerId: string
  readonly hmacKey: Buffer
  readonly lease?: LeaseManagerOptions
  readonly projections?: ProjectionStoreOptions
  readonly scheduler?: {
    readonly maxHeavy?: number
    readonly maxIo?: number
    readonly maxQueueItems?: number
    readonly maxQueueBytes?: number
    readonly now?: () => number
  }
  readonly intake?: {
    readonly producerId?: string
    readonly producerEpoch?: number
    readonly maxItems?: number
    readonly maxBytes?: number
    readonly now?: () => number
  }
  /** Runs in the scheduler after durable persistence; rules/decisions live here. */
  readonly onEvent?: (event: WorkflowEvent, queuedAt: number) => void | Promise<void>
}

export interface CoordinatorMetrics {
  readonly queued: number
  readonly active: number
  readonly activeHeavy: number
  readonly persistedEvents: number
  readonly failedEvents: number
  readonly pendingOutbox: number
  readonly projection: ReturnType<ProjectionStore['snapshot']>
}

/**
 * Runtime coordinator: the host submits compact events synchronously and never awaits this class's I/O.
 * Heavy work is bounded by RuntimeScheduler; durable acknowledgement comes only from RuntimeJournal.
 */
export class RuntimeCoordinator {
  readonly workspaceId: string
  readonly intake: EventIntake
  readonly projections: ProjectionStore
  readonly scheduler: RuntimeScheduler
  readonly journal: RuntimeJournal
  readonly leases: LeaseManager
  readonly areaDir: string
  private startPromise: Promise<void> | undefined
  private disposed = false
  private drainChain: Promise<void> = Promise.resolve()
  private drainScheduled = false
  private retryTimer: ReturnType<typeof setTimeout> | undefined
  private retryAttempt = 0
  private persistedEvents = 0
  private failedEvents = 0
  private unresolvedEvents = new Set<string>()
  private pendingApply = new Map<string, { event: WorkflowEvent; area: string; queuedAt: number }>()
  private readonly onEvent?: CoordinatorOptions['onEvent']
  private readonly startedAt: number

  constructor(options: CoordinatorOptions) {
    this.workspaceId = options.workspaceId
    this.areaDir = options.areaDir
    this.onEvent = options.onEvent
    this.startedAt = options.scheduler?.now?.() ?? options.intake?.now?.() ?? Date.now()
    this.projections = new ProjectionStore(options.projections)
    this.scheduler = new RuntimeScheduler(options.scheduler)
    this.journal = new RuntimeJournal(options.areaDir, options.hmacKey)
    this.intake = new EventIntake({
      producerId: options.intake?.producerId ?? options.ownerId,
      producerEpoch: options.intake?.producerEpoch ?? 1,
      ...(options.intake?.maxItems === undefined ? {} : { maxItems: options.intake.maxItems }),
      ...(options.intake?.maxBytes === undefined ? {} : { maxBytes: options.intake.maxBytes }),
      ...(options.intake?.now === undefined ? {} : { now: options.intake.now }),
      onOverflow: (rejection) => {
        const workspace = this.projections
          .snapshot()
          .workspaces.find((entry) => entry.workspaceId === this.workspaceId)
        for (const decision of workspace?.decisions ?? []) {
          this.projections.invalidateScope(this.workspaceId, decision.scopeId)
        }
        this.projections.poisonEvent(this.workspaceId, rejection.eventId ?? rejection.reason)
        this.failedEvents += 1
      },
    })
    this.leases = new LeaseManager(join(options.areaDir, 'leases'), options.ownerId, options.lease)
  }

  start(): Promise<void> {
    if (this.startPromise !== undefined) return this.startPromise
    this.startPromise = (async () => {
      await this.journal.open()
      const checkpoint = await this.journal.loadCheckpoint()
      if (checkpoint !== undefined) {
        for (const eventId of this.unresolvedEvents) {
          this.projections.poisonEvent(this.workspaceId, eventId)
        }
      }
      await this.reconcilePersisted()
    })()
    return this.startPromise
  }

  /** Reconcile durable journal records that have no applied watermark yet. */
  private async reconcilePersisted(): Promise<void> {
    try {
      const records = await this.journal.records()
      const watermarks = await this.journal.watermarks()
      for (const record of records) {
        const area = record.event.sessionId
          ? `${record.event.workspaceId}::${record.event.sessionId}`
          : record.event.workspaceId
        if (record.event.sequence <= (watermarks[area]?.appliedSequence ?? 0)) continue
        const jobId = `replay:${record.event.eventId}`
        const submitted = this.scheduler.submit({
          id: jobId,
          priority: PRIORITY.gateOrCancel,
          workspaceId: record.event.workspaceId,
          heavy: false,
          run: async () => {
            await this.applyPersisted(record.event, area, record.persistedAt)
          },
        })
        if (submitted.ok) await submitted.promise
      }
    } catch {
      // Corrupt journal requires explicit reconciliation; fail closed for protected operations.
      this.projections.poisonEvent(this.workspaceId, 'journal-unresolved')
    }
  }

  submit(input: EventInput): EventSubmitResult {
    if (this.disposed) {
      return {
        ok: false,
        reason: 'invalid_event',
        retryable: true,
        invalidatedMandatory: false,
        message: 'runtime is disposed',
      }
    }
    const result = this.intake.submit(input)
    if (result.ok) this.scheduleDrain()
    return result
  }

  /** Queue arbitrary background work; the caller never awaits it from a handler. */
  enqueue<T>(job: RuntimeJob<T>) {
    return this.scheduler.submit(job)
  }

  /** Nonblocking persistence kick; background failures stay durable/retryable in the intake. */
  private scheduleDrain(): void {
    if (this.drainScheduled || this.disposed) return
    this.drainScheduled = true
    this.drainChain = this.drainChain
      .then(async () => {
        this.drainScheduled = false
        await this.drainIntake()
      })
      .catch(() => {
        this.drainScheduled = false
        this.failedEvents += 1
        this.scheduleRetry()
      })
  }

  /** Retry failed persistence independently of future handler activity. */
  private scheduleRetry(): void {
    if (this.disposed || this.retryTimer !== undefined) return
    const delay = Math.min(30_000, 100 * 2 ** Math.min(this.retryAttempt, 8))
    this.retryAttempt += 1
    this.retryTimer = setTimeout(() => {
      this.retryTimer = undefined
      if (this.disposed) return
      const pending = [...this.pendingApply.values()]
      this.pendingApply.clear()
      for (const entry of pending) {
        void this.applyPersisted(entry.event, entry.area, entry.queuedAt)
      }
      this.scheduleDrain()
    }, delay)
    this.retryTimer.unref?.()
  }

  /** Persist queued events in order, then apply/emit deltas. Safe to call in tests. */
  async drainIntake(): Promise<number> {
    if (this.disposed) return 0
    await this.start()
    let count = 0
    for (const entry of this.intake.pendingForPersistence()) {
      const event = entry.event
      let appended: JournalAppendResult
      try {
        appended = await this.journal.append(event)
      } catch {
        this.failedEvents += 1
        this.unresolvedEvents.add(event.eventId)
        this.projections.poisonEvent(this.workspaceId, event.eventId)
        this.scheduleRetry()
        continue
      }
      if (appended.status === 'gap') {
        this.failedEvents += 1
        this.unresolvedEvents.add(event.eventId)
        this.projections.poisonEvent(this.workspaceId, event.eventId)
        this.scheduleRetry()
        continue
      }
      this.retryAttempt = 0
      this.unresolvedEvents.delete(event.eventId)
      this.projections.resolvePoisonEvent(this.workspaceId, event.eventId)
      this.intake.markPersisted(entry.area, event.sequence)
      this.persistedEvents += 1
      count += 1
      const job = this.scheduler.submit({
        id: `apply:${event.eventId}`,
        priority: PRIORITY.gateOrCancel,
        workspaceId: event.workspaceId,
        heavy: false,
        run: async () => {
          await this.applyPersisted(event, entry.area, entry.receivedAt)
        },
      })
      if (!job.ok) {
        this.failedEvents += 1
        this.projections.poisonEvent(this.workspaceId, event.eventId)
      }
    }
    await this.scheduler.drain()
    return count
  }

  private async applyPersisted(
    event: WorkflowEvent,
    area: string,
    queuedAt: number,
  ): Promise<void> {
    try {
      await this.onEvent?.(event, queuedAt)
      await this.journal.advanceWatermark(area, 'applied', event.sequence)
      this.intake.markApplied(area, event.sequence)
      await this.journal.advanceWatermark(area, 'settled', event.sequence)
      this.intake.markSettled(area, event.sequence)
      this.unresolvedEvents.delete(event.eventId)
      this.projections.resolvePoisonEvent(this.workspaceId, event.eventId)
      this.pendingApply.delete(event.eventId)
    } catch {
      this.failedEvents += 1
      this.unresolvedEvents.add(event.eventId)
      this.pendingApply.set(event.eventId, { event, area, queuedAt })
      this.projections.poisonEvent(this.workspaceId, event.eventId)
      this.scheduleRetry()
    }
  }

  publishDelta(delta: PreparedProjectionDelta): boolean {
    return this.projections.applyDelta(delta)
  }

  async acquireLease(expectedEpoch?: number): Promise<RuntimeLease | undefined> {
    return this.leases.acquire(expectedEpoch)
  }

  async renewLease(lease: RuntimeLease): Promise<RuntimeLease | undefined> {
    return this.leases.renew(lease)
  }

  async releaseLease(lease: RuntimeLease): Promise<boolean> {
    return this.leases.release(lease)
  }

  metrics(): CoordinatorMetrics {
    const stats = this.scheduler.stats()
    return {
      queued: stats.queued,
      active: stats.active,
      activeHeavy: stats.activeHeavy,
      persistedEvents: this.persistedEvents,
      failedEvents: this.failedEvents,
      pendingOutbox: this.unresolvedEvents.size,
      projection: this.projections.snapshot(),
    }
  }

  async flush(): Promise<void> {
    await this.drainChain
    await this.drainIntake()
    await this.scheduler.drain()
  }

  async dispose(): Promise<void> {
    if (this.disposed) return
    await this.flush()
    this.disposed = true
    if (this.retryTimer !== undefined) clearTimeout(this.retryTimer)
    this.retryTimer = undefined
    await this.scheduler.dispose()
  }

  /** Compact event helper for host handlers; no I/O. */
  submitObservation(
    kind: EventInput['kind'],
    payload: EventInput['payload'],
    context: {
      readonly sessionId?: string
      readonly turnId?: string
      readonly stepId?: string
      readonly mandatory?: boolean
      readonly dedupeKey?: string
    } = {},
  ): EventSubmitResult {
    return this.submit({
      v: RUNTIME_CONTRACT_VERSION,
      workspaceId: this.workspaceId,
      kind,
      payload,
      ...context,
      ...(context.mandatory === undefined ? {} : { mandatory: context.mandatory }),
      observedAt: this.startedAt,
    })
  }
}
