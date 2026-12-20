import { executeHeavyTask, HeavyTaskError } from './worker-entry.js'
import {
  DEFAULT_MAX_HEAVY_QUEUE_ITEMS,
  DEFAULT_MAX_HEAVY_WORKERS,
  type HeavyOutcome,
  type HeavyTaskName,
  type HeavyTaskPayload,
  type HeavyTaskResult,
  HeavyWorkerPool,
  type PoolJob,
  type RuntimeErrorCode,
  RuntimeWorkerError,
} from './worker-runtime.js'

export const DEFAULT_MAX_WORKSPACE_QUEUE_ITEMS = 256

export type HostTaskFallback = 'inline' | 'none'

export type HostTaskRejectionReason =
  | 'invalid-request'
  | 'disposed'
  | 'stale-generation'
  | 'cancelled'
  | 'queue-items-overflow'

export type HostTaskSubmitResult<T = unknown> =
  | { readonly ok: true; readonly jobId: string; readonly promise: Promise<T> }
  | { readonly ok: false; readonly reason: HostTaskRejectionReason }

export interface HostTaskOptions {
  /** Jobs are fenced per workspace; omitted jobs share the empty workspace key. */
  readonly workspaceId?: string
  /** Expected current generation; a stale value is rejected before enqueueing. */
  readonly generation?: number
  readonly signal?: AbortSignal
  /** Inline fallback runs only when heavy workers fail to boot or exit. */
  readonly fallback?: HostTaskFallback
}

export interface HostWorkerAdapterOptions {
  readonly workerEntry?: URL | string
  readonly maxHeavyWorkers?: number
  readonly maxQueueItems?: number
  readonly maxWorkspaceQueueItems?: number
  readonly fallback?: HostTaskFallback
}

export interface HostWorkerAdapterStats {
  readonly disposed: boolean
  readonly jobsPending: number
  readonly heavyWorkers: number
  readonly heavyActive: number
  readonly heavyQueued: number
  readonly inlineFallbacks: number
  readonly staleRejected: number
  readonly cancelled: number
  readonly taskFailures: number
  readonly workerExits: number
}

interface AdapterJob {
  readonly jobId: string
  readonly workspaceId: string
  readonly generation: number
  readonly task: string
  readonly payload: unknown
  readonly fallback: HostTaskFallback
  readonly controller: AbortController
  readonly resolve: (value: unknown) => void
  readonly reject: (reason: unknown) => void
  readonly signal: AbortSignal | undefined
  onAbort: (() => void) | undefined
  settled: boolean
}

function positiveInteger(value: number | undefined, fallback: number, name: string): number {
  if (value === undefined) return fallback
  if (!Number.isInteger(value) || value <= 0) {
    throw new RangeError(`${name} must be a positive integer`)
  }
  return value
}

function validateFallback(value: HostTaskFallback | undefined): HostTaskFallback {
  const fallback = value ?? 'inline'
  if (fallback !== 'inline' && fallback !== 'none') {
    throw new TypeError('fallback must be "inline" or "none"')
  }
  return fallback
}

function toRuntimeWorkerError(error: unknown): RuntimeWorkerError {
  if (error instanceof RuntimeWorkerError) return error
  if (error instanceof HeavyTaskError) return new RuntimeWorkerError(error.code, error.message)
  return new RuntimeWorkerError(
    'task-failed',
    error instanceof Error ? error.message : String(error),
  )
}

function rejectionMessage(reason: HostTaskRejectionReason): string {
  switch (reason) {
    case 'invalid-request':
      return 'heavy task request is invalid'
    case 'disposed':
      return 'host worker adapter is disposed'
    case 'stale-generation':
      return 'heavy task generation is stale'
    case 'cancelled':
      return 'heavy task was cancelled'
    case 'queue-items-overflow':
      return 'heavy task queue is full'
  }
}

/**
 * Host-facing route for pure serializable heavy tasks. The main thread only
 * tracks job promises and fences; execution happens in the shared bounded
 * worker pool, with an explicit inline fallback when workers cannot boot.
 */
export class HostWorkerAdapter {
  private readonly pool: HeavyWorkerPool
  private readonly maxWorkspaceQueueItems: number
  private readonly fallback: HostTaskFallback
  private readonly jobs = new Map<string, AdapterJob>()
  private readonly workspaceGenerations = new Map<string, number>()
  private globalGeneration = 1
  private jobSeq = 0
  private inlineFallbacks = 0
  private staleRejected = 0
  private cancelled = 0
  private taskFailures = 0
  private workerExits = 0
  private disposed = false
  private disposePromise: Promise<void> | undefined

  constructor(options: HostWorkerAdapterOptions = {}) {
    const workerEntry = options.workerEntry ?? new URL('./worker-entry.js', import.meta.url)
    const maxHeavyWorkers = positiveInteger(
      options.maxHeavyWorkers,
      DEFAULT_MAX_HEAVY_WORKERS,
      'maxHeavyWorkers',
    )
    const maxQueueItems = positiveInteger(
      options.maxQueueItems,
      DEFAULT_MAX_HEAVY_QUEUE_ITEMS,
      'maxQueueItems',
    )
    this.maxWorkspaceQueueItems = positiveInteger(
      options.maxWorkspaceQueueItems,
      DEFAULT_MAX_WORKSPACE_QUEUE_ITEMS,
      'maxWorkspaceQueueItems',
    )
    this.fallback = validateFallback(options.fallback)
    this.pool = new HeavyWorkerPool({
      entry: workerEntry,
      maxWorkers: maxHeavyWorkers,
      maxQueueItems,
      onComplete: (job, outcome) => this.handleComplete(job, outcome),
    })
  }

  /** Current effective generation for a workspace. */
  generation(workspaceId = ''): number {
    return this.currentGeneration(workspaceId)
  }

  /** Fence one workspace (or all workspaces), rejecting in-flight jobs as stale. */
  fence(workspaceId?: string): number {
    if (workspaceId !== undefined && typeof workspaceId !== 'string') {
      throw new TypeError('workspaceId must be a string')
    }
    if (this.disposed) return this.currentGeneration(workspaceId ?? '')
    let generation: number
    if (workspaceId === undefined) {
      this.globalGeneration = this.maxGeneration() + 1
      generation = this.globalGeneration
    } else {
      generation = this.currentGeneration(workspaceId) + 1
      this.workspaceGenerations.set(workspaceId, generation)
    }
    for (const job of [...this.jobs.values()]) {
      if (workspaceId !== undefined && job.workspaceId !== workspaceId) continue
      if (job.generation < generation) {
        this.cancelAndReject(job, 'stale-generation', 'job generation was fenced')
      }
    }
    return generation
  }

  /** Open a fresh generation for new work; same fence semantics as `fence`. */
  beginGeneration(workspaceId?: string): number {
    return this.fence(workspaceId)
  }

  submitTask<K extends HeavyTaskName>(
    task: K,
    payload: HeavyTaskPayload<K>,
    options?: HostTaskOptions,
  ): HostTaskSubmitResult<HeavyTaskResult<K>>
  submitTask(
    task: string,
    payload: unknown,
    options: HostTaskOptions = {},
  ): HostTaskSubmitResult<unknown> {
    return this.enqueueTask(task, payload, options)
  }

  /** Submit a task with a caller-supplied result type (for host-domain results). */
  submitTaskAs<T>(
    task: string,
    payload: unknown,
    options: HostTaskOptions = {},
  ): HostTaskSubmitResult<T> {
    return this.enqueueTask<T>(task, payload, options)
  }

  async runTask<K extends HeavyTaskName>(
    task: K,
    payload: HeavyTaskPayload<K>,
    options?: HostTaskOptions,
  ): Promise<HeavyTaskResult<K>>
  async runTask(task: string, payload: unknown, options: HostTaskOptions = {}): Promise<unknown> {
    const submitted = this.enqueueTask(task, payload, options)
    if (!submitted.ok) {
      throw new RuntimeWorkerError(submitted.reason, rejectionMessage(submitted.reason))
    }
    return submitted.promise
  }

  /** Run a task with a caller-supplied result type (for host-domain results). */
  async runTaskAs<T>(task: string, payload: unknown, options: HostTaskOptions = {}): Promise<T> {
    const submitted = this.enqueueTask<T>(task, payload, options)
    if (!submitted.ok) {
      throw new RuntimeWorkerError(submitted.reason, rejectionMessage(submitted.reason))
    }
    return submitted.promise
  }

  stats(): HostWorkerAdapterStats {
    const pool = this.pool.stats()
    return {
      disposed: this.disposed,
      jobsPending: this.jobs.size,
      heavyWorkers: pool.workers,
      heavyActive: pool.active,
      heavyQueued: pool.queued,
      inlineFallbacks: this.inlineFallbacks,
      staleRejected: this.staleRejected,
      cancelled: this.cancelled,
      taskFailures: this.taskFailures,
      workerExits: this.workerExits,
    }
  }

  dispose(): Promise<void> {
    if (this.disposePromise !== undefined) return this.disposePromise
    this.disposed = true
    for (const job of [...this.jobs.values()]) {
      this.settleReject(job, 'disposed', 'host worker adapter is disposed', false)
    }
    this.disposePromise = this.pool.dispose()
    return this.disposePromise
  }

  private enqueueTask<T>(
    task: string,
    payload: unknown,
    options: HostTaskOptions,
  ): HostTaskSubmitResult<T> {
    if (this.disposed) return { ok: false, reason: 'disposed' }
    if (typeof task !== 'string' || task.length === 0) {
      return { ok: false, reason: 'invalid-request' }
    }
    const workspaceId = options.workspaceId ?? ''
    if (typeof workspaceId !== 'string') return { ok: false, reason: 'invalid-request' }
    const fallback = options.fallback ?? this.fallback
    if (fallback !== 'inline' && fallback !== 'none') {
      return { ok: false, reason: 'invalid-request' }
    }
    if (
      options.generation !== undefined &&
      (!Number.isSafeInteger(options.generation) || options.generation <= 0)
    ) {
      return { ok: false, reason: 'invalid-request' }
    }
    const generation = this.currentGeneration(workspaceId)
    if (options.generation !== undefined && options.generation !== generation) {
      this.staleRejected += 1
      return { ok: false, reason: 'stale-generation' }
    }
    if (options.signal?.aborted === true) {
      this.cancelled += 1
      return { ok: false, reason: 'cancelled' }
    }
    if (this.workspaceJobCount(workspaceId) >= this.maxWorkspaceQueueItems) {
      return { ok: false, reason: 'queue-items-overflow' }
    }
    const jobId = `adapter-job-${++this.jobSeq}`
    let resolveJob: (value: unknown) => void = () => {}
    let rejectJob: (reason: unknown) => void = () => {}
    const promise = new Promise<T>((resolve, reject) => {
      resolveJob = (value) => {
        resolve(value as T)
      }
      rejectJob = reject
    })
    void promise.catch(() => undefined)
    const controller = new AbortController()
    const job: AdapterJob = {
      jobId,
      workspaceId,
      generation,
      task,
      payload,
      fallback,
      controller,
      resolve: resolveJob,
      reject: rejectJob,
      signal: options.signal,
      onAbort: undefined,
      settled: false,
    }
    this.jobs.set(jobId, job)
    const submitted = this.pool.submit({
      jobId,
      workspaceId,
      generation,
      task,
      payload,
    })
    if (!submitted.ok) {
      job.settled = true
      this.jobs.delete(jobId)
      job.reject(new RuntimeWorkerError(submitted.reason, rejectionMessage(submitted.reason)))
      return { ok: false, reason: submitted.reason }
    }
    if (options.signal !== undefined) {
      const onAbort = (): void => {
        this.cancelAndReject(job, 'cancelled', 'task was aborted')
      }
      job.onAbort = onAbort
      options.signal.addEventListener('abort', onAbort, { once: true })
    }
    return { ok: true, jobId, promise }
  }

  private currentGeneration(workspaceId: string): number {
    return Math.max(this.globalGeneration, this.workspaceGenerations.get(workspaceId) ?? 0)
  }

  private maxGeneration(): number {
    let max = this.globalGeneration
    for (const generation of this.workspaceGenerations.values()) {
      if (generation > max) max = generation
    }
    return max
  }

  private workspaceJobCount(workspaceId: string): number {
    let count = 0
    for (const job of this.jobs.values()) {
      if (job.workspaceId === workspaceId) count += 1
    }
    return count
  }

  private isCurrent(job: AdapterJob): boolean {
    return (
      !this.disposed && !job.settled && job.generation === this.currentGeneration(job.workspaceId)
    )
  }

  private cancelAndReject(
    job: AdapterJob,
    code: 'cancelled' | 'stale-generation' | 'disposed',
    message: string,
  ): void {
    if (job.settled) return
    if (code === 'cancelled') this.cancelled += 1
    else if (code === 'stale-generation') this.staleRejected += 1
    this.settleReject(job, code, message, true)
  }

  private settleResolve(job: AdapterJob, value: unknown): void {
    if (job.settled) return
    job.settled = true
    this.jobs.delete(job.jobId)
    this.cleanupJob(job)
    job.resolve(value)
  }

  private settleReject(
    job: AdapterJob,
    code: RuntimeErrorCode,
    message: string,
    cancelInPool: boolean,
  ): void {
    if (job.settled) return
    job.settled = true
    this.jobs.delete(job.jobId)
    job.controller.abort()
    this.cleanupJob(job)
    if (cancelInPool && !this.disposed) this.pool.cancelJob(job.jobId)
    job.reject(new RuntimeWorkerError(code, message))
  }

  private cleanupJob(job: AdapterJob): void {
    if (job.signal !== undefined && job.onAbort !== undefined) {
      job.signal.removeEventListener('abort', job.onAbort)
      job.onAbort = undefined
    }
  }

  private handleComplete(poolJob: PoolJob, outcome: HeavyOutcome): void {
    const job = this.jobs.get(poolJob.jobId)
    if (job === undefined || job.settled) return
    if (!outcome.ok && outcome.error.code === 'worker-exit') {
      this.workerExits += 1
      if (job.fallback === 'inline' && this.isCurrent(job)) {
        this.runInlineFallback(job)
        return
      }
    }
    if (!this.isCurrent(job)) {
      this.cancelAndReject(job, 'stale-generation', 'job generation was fenced before completion')
      return
    }
    if (outcome.ok) {
      this.settleResolve(job, outcome.value)
      return
    }
    if (outcome.error.code !== 'worker-exit') this.taskFailures += 1
    this.settleReject(job, outcome.error.code, outcome.error.message, false)
  }

  private runInlineFallback(job: AdapterJob): void {
    this.inlineFallbacks += 1
    void executeHeavyTask(job.task, job.payload, job.controller.signal).then(
      (value) => {
        if (job.settled) return
        if (this.disposed) {
          this.settleReject(job, 'disposed', 'host worker adapter is disposed', false)
          return
        }
        if (!this.isCurrent(job)) {
          this.cancelAndReject(
            job,
            'stale-generation',
            'job generation was fenced before completion',
          )
          return
        }
        this.settleResolve(job, value)
      },
      (error: unknown) => {
        if (job.settled) return
        if (this.disposed) {
          this.settleReject(job, 'disposed', 'host worker adapter is disposed', false)
          return
        }
        if (!this.isCurrent(job)) {
          this.cancelAndReject(
            job,
            'stale-generation',
            'job generation was fenced before completion',
          )
          return
        }
        const mapped = toRuntimeWorkerError(error)
        if (mapped.code !== 'invalid-request' && mapped.code !== 'unknown-task') {
          this.taskFailures += 1
        }
        this.settleReject(job, mapped.code, mapped.message, false)
      },
    )
  }
}
