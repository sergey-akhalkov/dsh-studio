import { existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { type HostTaskFallback, HostWorkerAdapter } from './host-worker-adapter.js'
import { executeHeavyTask, HeavyTaskError } from './worker-entry.js'
import {
  type HeavyTaskName,
  type HeavyTaskPayload,
  type HeavyTaskResult,
  RuntimeWorkerError,
} from './worker-runtime.js'

export type HostWorkerHealth = 'ready' | 'degraded'

export interface HostHeavyTasksOptions {
  readonly workerEntry?: URL | string
  readonly fallback?: HostTaskFallback
  readonly maxHeavyWorkers?: number
  readonly maxQueueItems?: number
  readonly maxWorkspaceQueueItems?: number
}

export interface HostHeavyRunOptions {
  readonly workspace?: string
  readonly generation?: number
  readonly signal?: AbortSignal
  readonly fallback?: HostTaskFallback
}

function entryExists(entry: URL | string): boolean {
  try {
    return existsSync(entry instanceof URL ? fileURLToPath(entry) : entry)
  } catch {
    return false
  }
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  const prototype = Object.getPrototypeOf(value)
  return prototype === Object.prototype || prototype === null
}

function isSerializable(value: unknown, seen: WeakSet<object> = new WeakSet()): boolean {
  if (value === null) return true
  const type = typeof value
  if (type === 'string' || type === 'number' || type === 'boolean' || type === 'undefined') {
    return true
  }
  if (type === 'bigint') return true
  if (type !== 'object') return false
  const object = value as object
  if (seen.has(object)) return true
  seen.add(object)
  if (Array.isArray(value)) return value.every((entry) => isSerializable(entry, seen))
  if (value instanceof Date || value instanceof RegExp) return true
  if (
    value instanceof ArrayBuffer ||
    (typeof SharedArrayBuffer !== 'undefined' && value instanceof SharedArrayBuffer) ||
    ArrayBuffer.isView(value)
  ) {
    return true
  }
  if (value instanceof Map) {
    for (const [key, entry] of value) {
      if (!isSerializable(key, seen) || !isSerializable(entry, seen)) return false
    }
    return true
  }
  if (value instanceof Set) {
    for (const entry of value) if (!isSerializable(entry, seen)) return false
    return true
  }
  if (!isPlainRecord(value)) return false
  return Object.values(value).every((entry) => isSerializable(entry, seen))
}

/**
 * One heavy-worker adapter per plugin. Pure serializable tasks run on the
 * bounded worker pool; a missing or failed worker falls back in-process when
 * allowed, while a Stop/dispose generation fence cancels in-flight work
 * without re-running it inline. One fence covers every workspace job of this
 * plugin instance.
 */
export class HostHeavyTasks {
  private readonly workerEntry: URL | string
  private readonly defaultFallback: HostTaskFallback
  private readonly maxHeavyWorkers: number | undefined
  private readonly maxQueueItems: number | undefined
  private readonly maxWorkspaceQueueItems: number | undefined
  private readonly entryAvailable: boolean
  private adapter: HostWorkerAdapter | undefined
  private readonly workspaceGenerations = new Map<string, number>()
  private globalGeneration = 1
  private disposed = false
  private degraded: boolean

  constructor(options: HostHeavyTasksOptions = {}) {
    this.workerEntry = options.workerEntry ?? new URL('./worker-entry.js', import.meta.url)
    this.defaultFallback = options.fallback ?? 'inline'
    this.maxHeavyWorkers = options.maxHeavyWorkers
    this.maxQueueItems = options.maxQueueItems
    this.maxWorkspaceQueueItems = options.maxWorkspaceQueueItems
    this.entryAvailable = entryExists(this.workerEntry)
    this.degraded = !this.entryAvailable
  }

  health(): HostWorkerHealth {
    return this.disposed || this.degraded ? 'degraded' : 'ready'
  }

  /** Whether the configured heavy worker entry resolves to an existing file. */
  workerEntryAvailable(): boolean {
    return this.entryAvailable && !this.disposed
  }

  /** Cancel in-flight jobs for one workspace (or all) by advancing its generation. */
  fence(workspace?: string): void {
    if (workspace === undefined) {
      this.globalGeneration = this.maxGeneration() + 1
      this.adapter?.fence()
    } else {
      this.workspaceGenerations.set(workspace, this.currentGeneration(workspace) + 1)
      this.adapter?.fence(workspace)
    }
  }

  async run<K extends HeavyTaskName>(
    task: K,
    payload: HeavyTaskPayload<K>,
    options: HostHeavyRunOptions = {},
  ): Promise<HeavyTaskResult<K>> {
    if (this.disposed) throw new RuntimeWorkerError('disposed', 'host heavy tasks are disposed')
    const signal = options.signal
    if (signal?.aborted === true) {
      throw new RuntimeWorkerError('cancelled', 'heavy task was cancelled')
    }
    const workspace = options.workspace ?? ''
    const generation = this.currentGeneration(workspace)
    const fallback = options.fallback ?? this.defaultFallback
    if (!isSerializable(payload)) {
      if (fallback === 'none') {
        throw new RuntimeWorkerError(
          'invalid-request',
          'heavy task payload is not structured-cloneable',
        )
      }
      return (await this.runInlineFenced(
        task,
        payload,
        signal,
        workspace,
        generation,
      )) as HeavyTaskResult<K>
    }
    const adapter = this.workerAdapter()
    if (adapter === undefined) {
      return (await this.runFallback(
        task,
        payload,
        signal,
        fallback,
        workspace,
        generation,
      )) as HeavyTaskResult<K>
    }
    const before = adapter.stats()
    const submitted = adapter.submitTaskAs<HeavyTaskResult<K>>(task, payload, {
      workspaceId: workspace,
      ...(options.generation === undefined ? {} : { generation: options.generation }),
      ...(signal === undefined ? {} : { signal }),
      fallback,
    })
    if (!submitted.ok) {
      if (submitted.reason === 'queue-items-overflow' && fallback === 'inline') {
        this.degraded = true
        return (await this.runInlineFenced(
          task,
          payload,
          signal,
          workspace,
          generation,
        )) as HeavyTaskResult<K>
      }
      const message =
        submitted.reason === 'disposed'
          ? 'host heavy tasks are disposed'
          : `heavy task ${task} was rejected: ${submitted.reason}`
      throw new RuntimeWorkerError(submitted.reason, message)
    }
    try {
      const value = await submitted.promise
      const after = adapter.stats()
      this.degraded = after.inlineFallbacks > before.inlineFallbacks
      return value
    } catch (error) {
      if (
        error instanceof RuntimeWorkerError &&
        error.code === 'worker-exit' &&
        fallback === 'inline' &&
        !this.disposed
      ) {
        this.degraded = true
        return (await this.runInlineFenced(
          task,
          payload,
          signal,
          workspace,
          generation,
        )) as HeavyTaskResult<K>
      }
      if (error instanceof RuntimeWorkerError && error.code === 'worker-exit') {
        this.degraded = true
      }
      throw error
    }
  }

  dispose(): Promise<void> {
    this.disposed = true
    const adapter = this.adapter
    this.adapter = undefined
    return adapter === undefined ? Promise.resolve() : adapter.dispose()
  }

  private workerAdapter(): HostWorkerAdapter | undefined {
    if (!this.entryAvailable || this.disposed) return undefined
    if (this.adapter !== undefined) return this.adapter
    this.adapter = new HostWorkerAdapter({
      workerEntry: this.workerEntry,
      fallback: this.defaultFallback,
      ...(this.maxHeavyWorkers === undefined ? {} : { maxHeavyWorkers: this.maxHeavyWorkers }),
      ...(this.maxQueueItems === undefined ? {} : { maxQueueItems: this.maxQueueItems }),
      ...(this.maxWorkspaceQueueItems === undefined
        ? {}
        : { maxWorkspaceQueueItems: this.maxWorkspaceQueueItems }),
    })
    return this.adapter
  }

  private async runFallback(
    task: string,
    payload: unknown,
    signal: AbortSignal | undefined,
    fallback: HostTaskFallback,
    workspace: string,
    generation: number,
  ): Promise<unknown> {
    if (fallback === 'none') {
      this.degraded = true
      throw new RuntimeWorkerError('worker-exit', 'the heavy worker is unavailable')
    }
    return await this.runInlineFenced(task, payload, signal, workspace, generation)
  }

  private async runInlineFenced(
    task: string,
    payload: unknown,
    signal: AbortSignal | undefined,
    workspace: string,
    generation: number,
  ): Promise<unknown> {
    try {
      const value = await this.executeInline(task, payload, signal)
      this.assertGenerationCurrent(workspace, generation)
      return value
    } catch (error) {
      this.assertGenerationCurrent(workspace, generation)
      throw error
    }
  }

  private currentGeneration(workspace: string): number {
    return Math.max(this.globalGeneration, this.workspaceGenerations.get(workspace) ?? 0)
  }

  private maxGeneration(): number {
    let max = this.globalGeneration
    for (const generation of this.workspaceGenerations.values()) {
      if (generation > max) max = generation
    }
    return max
  }

  private assertGenerationCurrent(workspace: string, generation: number): void {
    if (this.disposed) {
      throw new RuntimeWorkerError('disposed', 'host heavy tasks are disposed')
    }
    if (this.currentGeneration(workspace) !== generation) {
      throw new RuntimeWorkerError(
        'stale-generation',
        'job generation was fenced before completion',
      )
    }
  }

  private async executeInline(
    task: string,
    payload: unknown,
    signal: AbortSignal | undefined,
  ): Promise<unknown> {
    try {
      return await executeHeavyTask(task, payload, signal)
    } catch (error) {
      if (this.disposed) {
        throw new RuntimeWorkerError('disposed', 'host heavy tasks are disposed')
      }
      if (signal?.aborted === true) {
        throw new RuntimeWorkerError('cancelled', 'heavy task was cancelled')
      }
      if (error instanceof HeavyTaskError) {
        throw new RuntimeWorkerError(error.code, error.message)
      }
      throw error
    }
  }
}
