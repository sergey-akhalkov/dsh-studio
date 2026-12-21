import { watch } from 'node:fs'
import { mkdir, readdir, readFile, stat } from 'node:fs/promises'
import { basename, dirname } from 'node:path'
import type { WorkflowsObservers } from '../src/host/index.ts'
import type { JournalRecord, TriggerEvaluationRecord } from '../src/host/journal.ts'
import type { ReviewSettlementStatus } from '../src/host/review-scheduler.ts'
import type { WorkflowRun } from '../src/host/runs.ts'

const settlementWaiters = new Set<() => void>()

/** Wake every observer-driven or local-signal waiter after a state change. */
export function notifySettlement(): void {
  const waiters = [...settlementWaiters]
  settlementWaiters.clear()
  for (const resolve of waiters) resolve()
}

/**
 * Wait for a positive condition, re-evaluating it on each observed host or
 * local settlement event instead of polling a wall-clock timer. A hanging
 * condition is bounded only by the runner's emergency timeout.
 */
export async function waitForSignal(
  check: () => boolean | Promise<boolean>,
  _legacyTimeoutMs?: number,
): Promise<void> {
  for (;;) {
    if (await check()) return
    await new Promise<void>((resolve) => {
      let settled = false
      const finish = (): void => {
        if (settled) return
        settled = true
        settlementWaiters.delete(onEvent)
        resolve()
      }
      const onEvent = (): void => finish()
      settlementWaiters.add(onEvent)
      // Poll at a short interval so a condition updated between the check and
      // waiter registration (without a later notifySettlement) is still seen.
      setTimeout(finish, 10)
    })
  }
}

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
    notifySettlement()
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
    notifySettlement()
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

  /** Wait for the next matching event after this call, ignoring older matches. */
  next(predicate: (event: T) => boolean = () => true): Promise<T> {
    return this.wait(predicate, this.events.filter(predicate).length + 1)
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
  readonly recoveries = new SignalLog<{ readonly workspace: string }>()

  readonly observers: WorkflowsObservers = {
    runPersisted: (workspace, run) => this.runs.push({ workspace, run }),
    journalAppended: (workspace, record, evaluations) =>
      this.journals.push({ workspace, record, evaluations }),
    reviewSettled: (status) => this.reviews.push(status),
    recoverySettled: (workspace) => this.recoveries.push({ workspace }),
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

/**
 * Wait for a file's content to satisfy a predicate using one directory watch
 * plus an immediate read; no polling timer or wall-clock window is involved.
 */
export async function waitForFileContent(
  file: string,
  predicate: (text: string | undefined) => boolean,
): Promise<void> {
  const check = async (): Promise<boolean> =>
    predicate(await readFile(file, 'utf8').catch(() => undefined))
  if (await check()) return
  await mkdir(dirname(file), { recursive: true })
  await new Promise<void>((resolve, reject) => {
    let settled = false
    let watcher: ReturnType<typeof watch>
    const finish = (error?: unknown): void => {
      if (settled) return
      settled = true
      watcher.close()
      if (error === undefined) resolve()
      else reject(error)
    }
    watcher = watch(dirname(file), { persistent: false }, (_event, changed) => {
      if (changed !== undefined && String(changed) !== basename(file)) return
      void check().then(
        (matched) => {
          if (matched) finish()
        },
        (error: unknown) => finish(error),
      )
    })
    watcher.on('error', (error) => finish(error))
    // Register the watch first, then re-read so a write in between is not lost.
    void check().then(
      (matched) => {
        if (matched) finish()
      },
      (error: unknown) => finish(error),
    )
  })
}

/** Wait for a path to disappear using one directory watch plus an immediate stat. */
export async function waitForPathGone(path: string): Promise<void> {
  const check = async (): Promise<boolean> =>
    (await stat(path).catch(() => undefined)) === undefined
  if (await check()) return
  await new Promise<void>((resolve, reject) => {
    let settled = false
    let watcher: ReturnType<typeof watch> | undefined
    const finish = (error?: unknown): void => {
      if (settled) return
      settled = true
      watcher?.close()
      if (error === undefined) resolve()
      else reject(error)
    }
    watcher = watch(dirname(path), { persistent: false }, () => {
      void check().then(
        (gone) => {
          if (gone) finish()
        },
        (error: unknown) => finish(error),
      )
    })
    watcher.on('error', (error) => finish(error))
    void check().then(
      (gone) => {
        if (gone) finish()
      },
      (error: unknown) => finish(error),
    )
  })
}

/** Wait for a directory to have no entries using one directory watch. */
export async function waitForDirectoryEmpty(directory: string): Promise<void> {
  const check = async (): Promise<boolean> =>
    (await readdir(directory).catch(() => [] as string[])).length === 0
  if (await check()) return
  await new Promise<void>((resolve, reject) => {
    let settled = false
    let watcher: ReturnType<typeof watch> | undefined
    const finish = (error?: unknown): void => {
      if (settled) return
      settled = true
      watcher?.close()
      if (error === undefined) resolve()
      else reject(error)
    }
    watcher = watch(directory, { persistent: false }, () => {
      void check().then(
        (empty) => {
          if (empty) finish()
        },
        (error: unknown) => finish(error),
      )
    })
    watcher.on('error', (error) => finish(error))
    void check().then(
      (empty) => {
        if (empty) finish()
      },
      (error: unknown) => finish(error),
    )
  })
}
