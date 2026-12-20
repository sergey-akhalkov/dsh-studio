import type { RuntimePriority } from './contracts.js'

const PRIORITIES: readonly RuntimePriority[] = [0, 1, 2, 3, 4]
const FULL_GIT_WALK_PREFIX = 'fullGitWalk:'

export const DEFAULT_MAX_HEAVY_TASKS = 2
export const DEFAULT_MAX_IO = 16
export const DEFAULT_MAX_QUEUE_ITEMS = 1024
export const DEFAULT_MAX_QUEUE_BYTES = 16 * 1024 * 1024
export const DEFAULT_STARVATION_LIMIT = 32
export const DEFAULT_CHUNK_SIZE = 16

export interface RuntimeJobContext {
  readonly jobId: string
  readonly priority: RuntimePriority
  readonly workspaceId: string
  readonly signal: AbortSignal
}

export interface RuntimeJob<T = unknown> {
  readonly id: string
  readonly priority: RuntimePriority
  readonly workspaceId: string
  readonly resources?: readonly string[]
  readonly signal?: AbortSignal
  /** Defaults to true; set false for coordinator work that bypasses the heavy-worker bound. */
  readonly heavy?: boolean
  /** Caller-supplied queue byte estimate so the scheduler stays bounded without inspecting closures. */
  readonly sizeBytes?: number
  readonly run: (context: RuntimeJobContext) => T | Promise<T>
}

export type SchedulerSubmitRejectionReason =
  | 'invalid-job'
  | 'duplicate-id'
  | 'aborted'
  | 'queue-items-overflow'
  | 'queue-bytes-overflow'
  | 'disposed'

export type SchedulerSubmitResult<T> =
  | { readonly ok: true; readonly id: string; readonly promise: Promise<T> }
  | { readonly ok: false; readonly reason: SchedulerSubmitRejectionReason }

export interface RuntimeSchedulerOptions {
  readonly maxHeavy?: number
  readonly maxIo?: number
  readonly maxQueueItems?: number
  readonly maxQueueBytes?: number
  readonly starvationLimit?: number
  readonly now?: () => number
}

export interface SchedulerWaitMetrics {
  readonly count: number
  readonly totalMs: number
  readonly maxMs: number
  readonly lastMs: number
}

export interface RuntimeSchedulerStats {
  readonly queued: number
  readonly active: number
  readonly activeHeavy: number
  readonly queuedBytes: number
  readonly queuedByPriority: Readonly<Record<RuntimePriority, number>>
  readonly waitByPriority: Readonly<Record<RuntimePriority, SchedulerWaitMetrics>>
  readonly queueWait: SchedulerWaitMetrics
  readonly dispatched: number
  readonly completed: number
  readonly failed: number
  readonly cancelled: number
  readonly rejected: number
  readonly overflow: number
}

export interface RunChunkedOptions {
  readonly chunkSize?: number
  readonly signal?: AbortSignal
  readonly yieldTo?: () => void | Promise<void>
}

interface MutableWaitMetrics {
  count: number
  totalMs: number
  maxMs: number
  lastMs: number
}

type JobState = 'queued' | 'active' | 'settled'

interface QueueEntry {
  readonly job: RuntimeJob<unknown>
  readonly id: string
  readonly priority: RuntimePriority
  readonly workspaceId: string
  readonly resources: readonly string[]
  readonly signal?: AbortSignal
  readonly heavy: boolean
  readonly sizeBytes: number
  readonly queuedAt: number
  readonly enqueuedAtDispatch: number
  readonly sequence: number
  readonly resolve: (value: unknown) => void
  readonly reject: (reason?: unknown) => void
  state: JobState
  abortListener?: () => void
  controller?: AbortController
}

interface PriorityBucket {
  readonly workspaces: Map<string, QueueEntry[]>
  readonly order: string[]
}

type PreparedJob =
  | {
      readonly ok: true
      readonly resources: readonly string[]
      readonly heavy: boolean
      readonly sizeBytes: number
    }
  | { readonly ok: false; readonly reason: 'invalid-job' }

function priorityRecord<T>(factory: (priority: RuntimePriority) => T): Record<RuntimePriority, T> {
  return {
    0: factory(0),
    1: factory(1),
    2: factory(2),
    3: factory(3),
    4: factory(4),
  }
}

function createBucket(): PriorityBucket {
  return { workspaces: new Map(), order: [] }
}

function emptyWaitMetrics(): MutableWaitMetrics {
  return { count: 0, totalMs: 0, maxMs: 0, lastMs: 0 }
}

function positiveInteger(value: number | undefined, fallback: number, name: string): number {
  if (value === undefined) return fallback
  if (!Number.isInteger(value) || value <= 0) {
    throw new RangeError(`${name} must be a positive integer`)
  }
  return value
}

function isRuntimePriority(value: unknown): value is RuntimePriority {
  return value === 0 || value === 1 || value === 2 || value === 3 || value === 4
}

function isAbortSignal(value: unknown): value is AbortSignal {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof (value as AbortSignal).aborted === 'boolean' &&
    typeof (value as AbortSignal).addEventListener === 'function' &&
    typeof (value as AbortSignal).removeEventListener === 'function'
  )
}

function createAbortError(message: string): Error {
  const error = new Error(message)
  error.name = 'AbortError'
  return error
}

function abortReason(signal: AbortSignal | undefined): unknown {
  if (signal?.aborted && signal.reason !== undefined) return signal.reason
  return createAbortError('The operation was aborted')
}

function throwIfAborted(signal: AbortSignal | undefined): void {
  if (signal?.aborted) throw abortReason(signal)
}

function prepareJob(job: RuntimeJob<unknown>): PreparedJob {
  if (typeof job !== 'object' || job === null) return { ok: false, reason: 'invalid-job' }
  if (typeof job.id !== 'string' || job.id.length === 0) return { ok: false, reason: 'invalid-job' }
  if (!isRuntimePriority(job.priority)) return { ok: false, reason: 'invalid-job' }
  if (typeof job.workspaceId !== 'string' || job.workspaceId.length === 0) {
    return { ok: false, reason: 'invalid-job' }
  }
  if (typeof job.run !== 'function') return { ok: false, reason: 'invalid-job' }
  if (job.signal !== undefined && !isAbortSignal(job.signal)) {
    return { ok: false, reason: 'invalid-job' }
  }
  if (job.heavy !== undefined && typeof job.heavy !== 'boolean') {
    return { ok: false, reason: 'invalid-job' }
  }
  const sizeBytes = job.sizeBytes ?? 0
  if (!Number.isInteger(sizeBytes) || sizeBytes < 0) return { ok: false, reason: 'invalid-job' }
  const resources: string[] = []
  if (job.resources !== undefined) {
    if (!Array.isArray(job.resources)) return { ok: false, reason: 'invalid-job' }
    const unique = new Set<string>()
    for (const resource of job.resources) {
      if (typeof resource !== 'string' || resource.length === 0) {
        return { ok: false, reason: 'invalid-job' }
      }
      if (
        resource.startsWith(FULL_GIT_WALK_PREFIX) &&
        resource.length === FULL_GIT_WALK_PREFIX.length
      ) {
        return { ok: false, reason: 'invalid-job' }
      }
      unique.add(resource)
    }
    resources.push(...unique)
  }
  return { ok: true, resources, heavy: job.heavy ?? true, sizeBytes }
}

/**
 * Bounded in-memory scheduler for Workflows background work. Resource locks are
 * acquired all-or-nothing for active jobs and released in finally; queued jobs
 * never hold a lock. Strict P0–P4 priority is used within each dispatch choice,
 * with round-robin across workspaces at the same priority and a bounded
 * anti-starvation promotion after `starvationLimit` intervening dispatches.
 */
export class RuntimeScheduler {
  private readonly maxHeavy: number
  private readonly maxIo: number
  private readonly maxQueueItems: number
  private readonly maxQueueBytes: number
  private readonly starvationLimit: number
  private readonly now: () => number
  private readonly buckets: Record<RuntimePriority, PriorityBucket>
  private readonly queuedByPriority: Record<RuntimePriority, number>
  private readonly waitByPriority: Record<RuntimePriority, MutableWaitMetrics>
  private readonly queueWait: MutableWaitMetrics = emptyWaitMetrics()
  private readonly locks = new Map<string, string>()
  private readonly jobsById = new Map<string, QueueEntry>()
  private readonly activeJobs = new Map<string, QueueEntry>()
  private readonly idleWaiters: Array<() => void> = []
  private pendingCount = 0
  private queuedBytes = 0
  private activeCount = 0
  private activeHeavyCount = 0
  private dispatchedTotal = 0
  private sequence = 0
  private completed = 0
  private failed = 0
  private cancelled = 0
  private rejected = 0
  private overflow = 0
  private disposed = false
  private disposePromise: Promise<void> | undefined
  private scheduling = false
  private scheduleRequested = false

  constructor(options: RuntimeSchedulerOptions = {}) {
    this.maxHeavy = positiveInteger(options.maxHeavy, DEFAULT_MAX_HEAVY_TASKS, 'maxHeavy')
    this.maxIo = positiveInteger(options.maxIo, DEFAULT_MAX_IO, 'maxIo')
    this.maxQueueItems = positiveInteger(
      options.maxQueueItems,
      DEFAULT_MAX_QUEUE_ITEMS,
      'maxQueueItems',
    )
    this.maxQueueBytes = positiveInteger(
      options.maxQueueBytes,
      DEFAULT_MAX_QUEUE_BYTES,
      'maxQueueBytes',
    )
    this.starvationLimit = positiveInteger(
      options.starvationLimit,
      DEFAULT_STARVATION_LIMIT,
      'starvationLimit',
    )
    if (options.now !== undefined && typeof options.now !== 'function') {
      throw new TypeError('now must be a function')
    }
    this.now = options.now ?? (() => performance.now())
    this.buckets = priorityRecord(createBucket)
    this.queuedByPriority = priorityRecord(() => 0)
    this.waitByPriority = priorityRecord(emptyWaitMetrics)
  }

  submit<T>(job: RuntimeJob<T>): SchedulerSubmitResult<T> {
    if (this.disposed) {
      this.rejected += 1
      return { ok: false, reason: 'disposed' }
    }
    const prepared = prepareJob(job as RuntimeJob<unknown>)
    if (!prepared.ok) {
      this.rejected += 1
      return { ok: false, reason: prepared.reason }
    }
    if (this.jobsById.has(job.id)) {
      this.rejected += 1
      return { ok: false, reason: 'duplicate-id' }
    }
    if (job.signal?.aborted) {
      this.rejected += 1
      return { ok: false, reason: 'aborted' }
    }
    if (this.pendingCount + 1 > this.maxQueueItems) {
      this.rejected += 1
      this.overflow += 1
      return { ok: false, reason: 'queue-items-overflow' }
    }
    if (this.queuedBytes + prepared.sizeBytes > this.maxQueueBytes) {
      this.rejected += 1
      this.overflow += 1
      return { ok: false, reason: 'queue-bytes-overflow' }
    }

    let resolveJob: (value: unknown) => void = () => {}
    let rejectJob: (reason?: unknown) => void = () => {}
    const promise = new Promise<T>((resolve, reject) => {
      resolveJob = (value) => resolve(value as T)
      rejectJob = reject
    })
    const entry: QueueEntry = {
      job: job as RuntimeJob<unknown>,
      id: job.id,
      priority: job.priority,
      workspaceId: job.workspaceId,
      resources: prepared.resources,
      ...(job.signal === undefined ? {} : { signal: job.signal }),
      heavy: prepared.heavy,
      sizeBytes: prepared.sizeBytes,
      queuedAt: this.now(),
      enqueuedAtDispatch: this.dispatchedTotal,
      sequence: this.sequence++,
      resolve: resolveJob,
      reject: rejectJob,
      state: 'queued',
    }

    this.jobsById.set(entry.id, entry)
    if (entry.signal !== undefined) {
      const onAbort = () => this.cancelQueued(entry)
      entry.abortListener = onAbort
      entry.signal.addEventListener('abort', onAbort, { once: true })
    }
    const bucket = this.buckets[entry.priority]
    let queue = bucket.workspaces.get(entry.workspaceId)
    if (queue === undefined) {
      queue = []
      bucket.workspaces.set(entry.workspaceId, queue)
      bucket.order.push(entry.workspaceId)
    }
    queue.push(entry)
    this.pendingCount += 1
    this.queuedByPriority[entry.priority] += 1
    this.queuedBytes += entry.sizeBytes
    this.schedule()
    return { ok: true, id: entry.id, promise }
  }

  enqueue<T>(job: RuntimeJob<T>): SchedulerSubmitResult<T> {
    return this.submit(job)
  }

  stats(): RuntimeSchedulerStats {
    return {
      queued: this.pendingCount,
      active: this.activeCount,
      activeHeavy: this.activeHeavyCount,
      queuedBytes: this.queuedBytes,
      queuedByPriority: priorityRecord((priority) => this.queuedByPriority[priority]),
      waitByPriority: priorityRecord((priority) => ({ ...this.waitByPriority[priority] })),
      queueWait: { ...this.queueWait },
      dispatched: this.dispatchedTotal,
      completed: this.completed,
      failed: this.failed,
      cancelled: this.cancelled,
      rejected: this.rejected,
      overflow: this.overflow,
    }
  }

  drain(): Promise<void> {
    if (this.isIdle()) return Promise.resolve()
    return new Promise<void>((resolve) => {
      this.idleWaiters.push(resolve)
    })
  }

  dispose(): Promise<void> {
    if (this.disposePromise !== undefined) return this.disposePromise
    this.disposed = true
    const error = createAbortError('RuntimeScheduler disposed')
    const queued: QueueEntry[] = []
    for (const priority of PRIORITIES) {
      for (const queue of this.buckets[priority].workspaces.values()) {
        queued.push(...queue)
      }
    }
    for (const entry of queued) this.cancelQueued(entry, error)
    this.disposePromise = this.drain()
    for (const entry of this.activeJobs.values()) entry.controller?.abort(error)
    return this.disposePromise
  }

  private schedule(): void {
    if (this.scheduling) {
      this.scheduleRequested = true
      return
    }
    this.scheduling = true
    try {
      do {
        this.scheduleRequested = false
        while (this.dispatchOne()) {}
      } while (this.scheduleRequested)
    } finally {
      this.scheduling = false
    }
    this.notifyIdle()
  }

  private dispatchOne(): boolean {
    if (this.disposed || this.activeCount >= this.maxIo) return false
    const entry = this.selectNext()
    if (entry === undefined) return false

    this.removeFromPending(entry, true)
    if (entry.signal !== undefined && entry.abortListener !== undefined) {
      entry.signal.removeEventListener('abort', entry.abortListener)
      entry.abortListener = undefined
    }
    entry.state = 'active'
    // All keys were checked free with no await between the check and this loop.
    // Every key is exclusive, so fullGitWalk:<worktreeKey> permits one walk per worktree.
    for (const resource of entry.resources) this.locks.set(resource, entry.id)
    this.activeJobs.set(entry.id, entry)
    this.activeCount += 1
    if (entry.heavy) this.activeHeavyCount += 1
    this.dispatchedTotal += 1
    this.recordWait(entry.priority, this.now() - entry.queuedAt)
    void this.runEntry(entry)
    return true
  }

  private selectNext(): QueueEntry | undefined {
    let starved: QueueEntry | undefined
    for (const priority of PRIORITIES) {
      const bucket = this.buckets[priority]
      for (const workspaceId of bucket.order) {
        const queue = bucket.workspaces.get(workspaceId)
        if (queue === undefined) continue
        for (const entry of queue) {
          if (!this.canStart(entry)) continue
          if (this.dispatchedTotal - entry.enqueuedAtDispatch < this.starvationLimit) continue
          if (starved === undefined || entry.sequence < starved.sequence) starved = entry
        }
      }
    }
    if (starved !== undefined) return starved

    for (const priority of PRIORITIES) {
      const bucket = this.buckets[priority]
      for (const workspaceId of bucket.order) {
        const queue = bucket.workspaces.get(workspaceId)
        if (queue === undefined) continue
        for (const entry of queue) {
          if (this.canStart(entry)) return entry
        }
      }
    }
    return undefined
  }

  private canStart(entry: QueueEntry): boolean {
    if (entry.state !== 'queued') return false
    if (entry.heavy && this.activeHeavyCount >= this.maxHeavy) return false
    if (this.activeCount >= this.maxIo) return false
    for (const resource of entry.resources) {
      if (this.locks.has(resource)) return false
    }
    return true
  }

  private removeFromPending(entry: QueueEntry, rotateWorkspace: boolean): void {
    const bucket = this.buckets[entry.priority]
    const queue = bucket.workspaces.get(entry.workspaceId)
    if (queue !== undefined) {
      const index = queue.indexOf(entry)
      if (index >= 0) queue.splice(index, 1)
      if (queue.length === 0) {
        bucket.workspaces.delete(entry.workspaceId)
        const orderIndex = bucket.order.indexOf(entry.workspaceId)
        if (orderIndex >= 0) bucket.order.splice(orderIndex, 1)
      } else if (rotateWorkspace) {
        const orderIndex = bucket.order.indexOf(entry.workspaceId)
        if (orderIndex >= 0) {
          bucket.order.splice(orderIndex, 1)
          bucket.order.push(entry.workspaceId)
        }
      }
    }
    this.pendingCount -= 1
    this.queuedByPriority[entry.priority] -= 1
    this.queuedBytes -= entry.sizeBytes
  }

  private cancelQueued(entry: QueueEntry, reason?: unknown): void {
    if (entry.state !== 'queued') return
    this.removeFromPending(entry, false)
    entry.state = 'settled'
    this.jobsById.delete(entry.id)
    if (entry.signal !== undefined && entry.abortListener !== undefined) {
      entry.signal.removeEventListener('abort', entry.abortListener)
    }
    entry.abortListener = undefined
    this.cancelled += 1
    entry.reject(reason ?? abortReason(entry.signal))
    this.notifyIdle()
  }

  private async runEntry(entry: QueueEntry): Promise<void> {
    const controller = new AbortController()
    entry.controller = controller
    const source = entry.signal
    const forwardAbort = () => {
      if (!controller.signal.aborted) controller.abort(abortReason(source))
    }
    if (source !== undefined) {
      if (source.aborted) forwardAbort()
      else source.addEventListener('abort', forwardAbort, { once: true })
    }

    let succeeded = false
    let aborted = false
    let value: unknown
    let failure: unknown
    try {
      throwIfAborted(controller.signal)
      const result = await entry.job.run({
        jobId: entry.id,
        priority: entry.priority,
        workspaceId: entry.workspaceId,
        signal: controller.signal,
      })
      if (controller.signal.aborted) throw abortReason(controller.signal)
      succeeded = true
      value = result
    } catch (error) {
      aborted = controller.signal.aborted
      failure = aborted ? abortReason(controller.signal) : error
    } finally {
      if (source !== undefined) source.removeEventListener('abort', forwardAbort)
      for (const resource of entry.resources) {
        if (this.locks.get(resource) === entry.id) this.locks.delete(resource)
      }
      this.activeJobs.delete(entry.id)
      this.jobsById.delete(entry.id)
      this.activeCount -= 1
      if (entry.heavy) this.activeHeavyCount -= 1
      entry.state = 'settled'
      entry.controller = undefined
      if (succeeded) {
        this.completed += 1
        entry.resolve(value)
      } else {
        if (aborted) this.cancelled += 1
        else this.failed += 1
        entry.reject(failure)
      }
      this.schedule()
      this.notifyIdle()
    }
  }

  private recordWait(priority: RuntimePriority, waitMs: number): void {
    const safe = Number.isFinite(waitMs) ? Math.max(0, waitMs) : 0
    this.updateWaitMetrics(this.queueWait, safe)
    this.updateWaitMetrics(this.waitByPriority[priority], safe)
  }

  private updateWaitMetrics(metrics: MutableWaitMetrics, waitMs: number): void {
    metrics.count += 1
    metrics.totalMs += waitMs
    metrics.maxMs = Math.max(metrics.maxMs, waitMs)
    metrics.lastMs = waitMs
  }

  private isIdle(): boolean {
    return this.pendingCount === 0 && this.activeCount === 0
  }

  private notifyIdle(): void {
    if (!this.isIdle()) return
    const waiters = this.idleWaiters.splice(0)
    for (const resolve of waiters) resolve()
  }
}

/**
 * Runs `work` over items in bounded chunks and yields between chunks. Call it
 * inside a scheduled job to keep that job's resource locks held until every
 * chunk completes; aborting rejects with the signal reason.
 */
export async function runChunked<T>(
  items: Iterable<T> | AsyncIterable<T>,
  work: (item: T, index: number) => void | Promise<void>,
  options: RunChunkedOptions = {},
): Promise<void> {
  const chunkSize = options.chunkSize ?? DEFAULT_CHUNK_SIZE
  if (!Number.isInteger(chunkSize) || chunkSize <= 0) {
    throw new RangeError('chunkSize must be a positive integer')
  }
  const signal = options.signal
  const yieldTo = options.yieldTo ?? (() => new Promise<void>((resolve) => setImmediate(resolve)))
  throwIfAborted(signal)
  const iterator = asAsyncIterable(items)[Symbol.asyncIterator]()
  let next = await iterator.next()
  let index = 0
  try {
    while (!next.done) {
      for (let processed = 0; processed < chunkSize; processed += 1) {
        if (next.done) break
        throwIfAborted(signal)
        await work(next.value, index)
        index += 1
        throwIfAborted(signal)
        next = await iterator.next()
      }
      if (next.done) break
      await yieldTo()
      throwIfAborted(signal)
    }
  } finally {
    if (!next.done) await iterator.return?.()
  }
}

async function* asAsyncIterable<T>(items: Iterable<T> | AsyncIterable<T>): AsyncIterable<T> {
  if (typeof (items as AsyncIterable<T>)[Symbol.asyncIterator] === 'function') {
    yield* items as AsyncIterable<T>
  } else {
    yield* items as Iterable<T>
  }
}
