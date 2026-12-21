import { AsyncLocalStorage } from 'node:async_hooks'
import type { HandlerSpan } from './contracts.js'

export const HANDLER_BUDGET_MS = {
  'agent/pre-step': 10,
  'tools/pre-execute': 10,
  'tools/execute': 10,
  'tools/result': 10,
  'agent/turn-stopping': 15,
  'agent/created': 10,
  'agent/disposed': 10,
  'subagent/start': 10,
  'subagent/end': 10,
  'fs/change': 10,
  'gate.lookup': 10,
  'workflows.mutation': 20,
  'workflows.status': 15,
} as const

export type MeasuredHandler = keyof typeof HANDLER_BUDGET_MS
type MaybePromise<T> = T | Promise<T>

function isPromiseLike<T>(value: MaybePromise<T>): value is Promise<T> {
  return (
    (typeof value === 'object' || typeof value === 'function') &&
    value !== null &&
    typeof (value as { readonly then?: unknown }).then === 'function'
  )
}

/** Wraps one callback with a synchronous own-work span, preserving its result. */
export function measuredCallback<A extends readonly unknown[], R>(
  recorder: HandlerLatencyRecorder,
  handler: MeasuredHandler,
  callback: (...args: A) => R,
): (...args: A) => R {
  return (...args) => recorder.measure(handler, () => callback(...args))
}

/** Bounded in-memory own-work latency recorder; it never performs I/O. */
export class HandlerLatencyRecorder {
  private readonly entries: HandlerSpan[] = []
  private readonly listeners = new Set<(span: HandlerSpan) => void>()
  private readonly guardWaitScope = new AsyncLocalStorage<{ excludedGuardMs: number }>()
  private readonly now: () => number
  private readonly capacity: number

  constructor(options: { readonly now?: () => number; readonly capacity?: number } = {}) {
    this.now = options.now ?? (() => performance.now())
    this.capacity = Math.max(1, options.capacity ?? 512)
  }

  measure<T>(handler: MeasuredHandler, work: () => T): T {
    const started = this.now()
    const result = work()
    const finished = this.now()
    try {
      this.record(handler, Math.max(0, finished - started), 0)
    } catch {
      // Instrumentation never changes a handler's result or error.
    }
    return result
  }

  /** Measures a promise-returning handler's full own work, including rejections. */
  async measureAsync<T>(handler: MeasuredHandler, work: () => Promise<T>): Promise<T> {
    const started = this.now()
    try {
      return await work()
    } finally {
      try {
        this.record(handler, Math.max(0, this.now() - started), 0)
      } catch {
        // Instrumentation never changes a handler's result or error.
      }
    }
  }

  /**
   * Measures the handler's full work minus the time spent inside the wrapped
   * `next()`. A synchronous handler keeps its synchronous return or throw.
   */
  measureWithNext<T>(
    handler: MeasuredHandler,
    next: () => Promise<T>,
    run: (next: () => Promise<T>) => Promise<T>,
  ): Promise<T>
  measureWithNext<T>(
    handler: MeasuredHandler,
    next: () => MaybePromise<T>,
    run: (next: () => MaybePromise<T>) => MaybePromise<T>,
  ): MaybePromise<T>
  measureWithNext<T>(
    handler: MeasuredHandler,
    next: () => MaybePromise<T>,
    run: (next: () => MaybePromise<T>) => MaybePromise<T>,
  ): MaybePromise<T> {
    const started = this.now()
    let excluded = 0
    let recorded = false
    const guardScope = { excludedGuardMs: 0 }
    const finish = (): void => {
      if (recorded) return
      recorded = true
      try {
        const guardMs = Math.max(0, guardScope.excludedGuardMs)
        this.record(
          handler,
          Math.max(0, this.now() - started - excluded - guardMs),
          excluded,
          guardMs,
        )
      } catch {
        // Instrumentation never changes a handler's result or error.
      }
    }
    const trackedNext = (): MaybePromise<T> => {
      const nextStarted = this.now()
      let value: MaybePromise<T>
      try {
        value = next()
      } catch (error) {
        excluded += Math.max(0, this.now() - nextStarted)
        throw error
      }
      if (isPromiseLike(value)) {
        return Promise.resolve(value).finally(() => {
          excluded += Math.max(0, this.now() - nextStarted)
        }) as Promise<T>
      }
      excluded += Math.max(0, this.now() - nextStarted)
      return value
    }
    let result: MaybePromise<T>
    try {
      result = this.guardWaitScope.run(guardScope, () => run(trackedNext))
    } catch (error) {
      finish()
      throw error
    }
    if (isPromiseLike(result)) {
      return Promise.resolve(result).finally(finish) as Promise<T>
    }
    finish()
    return result
  }

  /** Excludes the explicitly marked guard readiness wait from handler own work. */
  excludeWait<T>(work: () => Promise<T>): Promise<T> {
    const scope = this.guardWaitScope.getStore()
    if (scope === undefined) return work()
    const started = this.now()
    return work().finally(() => {
      scope.excludedGuardMs += Math.max(0, this.now() - started)
    })
  }

  /** Measures only the synchronous own-work prefix; next()/tool work is deliberately outside. */
  record(
    handler: MeasuredHandler,
    ownWorkMs: number,
    excludedNextMs = 0,
    excludedGuardMs = 0,
  ): HandlerSpan {
    const budgetMs = HANDLER_BUDGET_MS[handler]
    const safe = Number.isFinite(ownWorkMs) ? Math.max(0, ownWorkMs) : 0
    const span: HandlerSpan = {
      handler,
      ownWorkMs: safe,
      excludedNextMs: Number.isFinite(excludedNextMs) ? Math.max(0, excludedNextMs) : 0,
      excludedGuardMs: Number.isFinite(excludedGuardMs) ? Math.max(0, excludedGuardMs) : 0,
      budgetMs,
      exceeded: safe > budgetMs,
      at: this.now(),
    }
    if (this.entries.length >= this.capacity) this.entries.shift()
    this.entries.push(span)
    for (const listener of this.listeners) {
      try {
        listener(span)
      } catch {
        // Metrics listeners never break a handler.
      }
    }
    return span
  }

  spans(): readonly HandlerSpan[] {
    return [...this.entries]
  }

  exceededCount(): number {
    return this.entries.reduce((count, entry) => count + (entry.exceeded ? 1 : 0), 0)
  }

  subscribe(listener: (span: HandlerSpan) => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  clear(): void {
    this.entries.length = 0
  }
}
