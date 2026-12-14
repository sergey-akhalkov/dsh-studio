import type { WorkflowsObservers } from '../src/host/index.ts'
import type { JournalRecord, TriggerEvaluationRecord } from '../src/host/journal.ts'
import type { ReviewSettlementStatus } from '../src/host/review-scheduler.ts'
import type { WorkflowRun } from '../src/host/runs.ts'

/** A promise with its resolver exposed for local test barriers. */
export interface Deferred<T> {
  readonly promise: Promise<T>
  resolve(value: T | PromiseLike<T>): void
  reject(reason?: unknown): void
}

export function deferred<T = void>(): Deferred<T> {
  let resolve!: (value: T | PromiseLike<T>) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

/** An awaitable counter: waiters either see the count already met or wake on increment. */
export class CountSignal {
  private current = 0
  private readonly waiters: Array<{ readonly target: number; readonly resolve: () => void }> = []

  get value(): number {
    return this.current
  }

  increment(): void {
    this.current += 1
    for (let index = this.waiters.length - 1; index >= 0; index -= 1) {
      const waiter = this.waiters[index]
      if (waiter !== undefined && waiter.target <= this.current) {
        this.waiters.splice(index, 1)
        waiter.resolve()
      }
    }
  }

  waitFor(target: number): Promise<void> {
    if (this.current >= target) return Promise.resolve()
    return new Promise((resolve) => this.waiters.push({ target, resolve }))
  }
}

/**
 * Append-only event journal with predicate waits. A waiter sees an already
 * recorded event immediately; no polling or wall-clock timer is involved.
 */
export class SignalLog<T> {
  private readonly events: T[] = []
  private readonly waiters: Array<{
    readonly predicate: (event: T) => boolean
    readonly count: number
    readonly resolve: (event: T) => void
  }> = []

  push(event: T): void {
    this.events.push(event)
    for (let index = this.waiters.length - 1; index >= 0; index -= 1) {
      const waiter = this.waiters[index]
      if (waiter === undefined) continue
      const matching = this.events.filter(waiter.predicate)
      if (matching.length >= waiter.count) {
        this.waiters.splice(index, 1)
        waiter.resolve(matching[waiter.count - 1] as T)
      }
    }
  }

  values(): readonly T[] {
    return this.events
  }

  count(predicate: (event: T) => boolean = () => true): number {
    return this.events.filter(predicate).length
  }

  wait(predicate: (event: T) => boolean = () => true, count = 1): Promise<T> {
    const matching = this.events.filter(predicate)
    if (matching.length >= count) return Promise.resolve(matching[count - 1] as T)
    return new Promise((resolve) => this.waiters.push({ predicate, count, resolve }))
  }
}

export interface RunPersistedEvent {
  readonly workspace: string
  readonly run: WorkflowRun
}

export interface JournalAppendedEvent {
  readonly workspace: string
  readonly record: JournalRecord
  readonly evaluations: readonly TriggerEvaluationRecord[]
}

/** The host observers plus their recorded-event logs for one test host. */
export class SettlementSignals {
  readonly runs = new SignalLog<RunPersistedEvent>()
  readonly journals = new SignalLog<JournalAppendedEvent>()
  readonly reviews = new SignalLog<ReviewSettlementStatus>()

  readonly observers: WorkflowsObservers = {
    runPersisted: (workspace, run) => this.runs.push({ workspace, run }),
    journalAppended: (workspace, record, evaluations) =>
      this.journals.push({ workspace, record, evaluations }),
    reviewSettled: (status) => this.reviews.push(status),
  }

  waitForRun(
    predicate: (event: RunPersistedEvent) => boolean = () => true,
    count = 1,
  ): Promise<RunPersistedEvent> {
    return this.runs.wait(predicate, count)
  }

  waitForJournal(
    predicate: (event: JournalAppendedEvent) => boolean = () => true,
    count = 1,
  ): Promise<JournalAppendedEvent> {
    return this.journals.wait(predicate, count)
  }

  waitForReview(
    predicate: (status: ReviewSettlementStatus) => boolean = () => true,
    count = 1,
  ): Promise<ReviewSettlementStatus> {
    return this.reviews.wait(predicate, count)
  }
}
