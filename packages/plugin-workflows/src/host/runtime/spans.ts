import type { HandlerSpan } from './contracts.js'

export const HANDLER_BUDGET_MS = {
  'agent/pre-step': 10,
  'tools/pre-execute': 10,
  'tools/execute': 10,
  'tools/result': 10,
  'agent/turn-stopping': 15,
  'gate.lookup': 10,
  'workflows.mutation': 20,
  'workflows.status': 15,
} as const

export type MeasuredHandler = keyof typeof HANDLER_BUDGET_MS

/** Bounded in-memory own-work latency recorder; it never performs I/O. */
export class HandlerLatencyRecorder {
  private readonly entries: HandlerSpan[] = []
  private readonly listeners = new Set<(span: HandlerSpan) => void>()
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
    this.record(handler, Math.max(0, finished - started), 0)
    return result
  }

  /** Measures only the synchronous own-work prefix; next()/tool work is deliberately outside. */
  record(handler: MeasuredHandler, ownWorkMs: number, excludedNextMs = 0): HandlerSpan {
    const budgetMs = HANDLER_BUDGET_MS[handler]
    const safe = Number.isFinite(ownWorkMs) ? Math.max(0, ownWorkMs) : 0
    const span: HandlerSpan = {
      handler,
      ownWorkMs: safe,
      excludedNextMs: Number.isFinite(excludedNextMs) ? Math.max(0, excludedNextMs) : 0,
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
