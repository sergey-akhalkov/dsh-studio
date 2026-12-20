import { randomUUID } from 'node:crypto'
import { PRIORITY, type RuntimePriority } from './contracts.js'
import { type RuntimeJob, RuntimeScheduler } from './scheduler.js'

export interface CriticalPathPriority {
  readonly dependsOn?: readonly string[]
  readonly priority?: RuntimePriority
  readonly blocks?: 'close' | 'integration' | 'next-step'
}

/** Topological order, with urgency inherited transitively by each blocker. */
export function resolveCriticalPath(graph: Readonly<Record<string, CriticalPathPriority>>) {
  const priorities = new Map<string, RuntimePriority>()
  const visiting = new Set<string>()
  function visit(name: string) {
    if (priorities.has(name)) return
    if (visiting.has(name)) throw new Error(`Dependency cycle at ${name}`)
    const task = graph[name]
    if (!Object.hasOwn(graph, name) || !task) throw new Error(`Unknown dependency: ${name}`)
    visiting.add(name)
    for (const dependency of task.dependsOn ?? []) visit(dependency)
    visiting.delete(name)
    let priority = task.priority ?? PRIORITY.snapshotOrDigest
    if (task.blocks) {
      const boost = task.blocks === 'close' ? PRIORITY.gateOrCancel : PRIORITY.admissionOrPublish
      if (boost < priority) priority = boost
    }
    priorities.set(name, priority)
  }
  for (const name of Object.keys(graph)) visit(name)
  for (const name of [...priorities.keys()].reverse()) {
    const priority = priorities.get(name) ?? PRIORITY.snapshotOrDigest
    for (const blocker of graph[name]?.dependsOn ?? []) {
      if (priority < (priorities.get(blocker) ?? PRIORITY.reconciliationOrRetention)) {
        priorities.set(blocker, priority)
      }
    }
  }
  return priorities
}

export type DependencyGraph<Results extends Record<string, unknown> = Record<string, unknown>> = {
  readonly [K in keyof Results]: CriticalPathPriority & {
    readonly run: (context: {
      readonly signal: AbortSignal
      readonly priority: RuntimePriority
      readonly inputs: Readonly<Partial<NoInfer<Results>>>
    }) => Results[K] | Promise<Results[K]>
  }
}

function abortable<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const abort = () => reject(signal.reason)
    if (signal.aborted) abort()
    else signal.addEventListener('abort', abort, { once: true })
    work.then(resolve, reject).finally(() => signal.removeEventListener('abort', abort))
  })
}

/** Activation can itself be a node, independent of unrelated background work. */
export async function runDependencyGraph<Results extends Record<string, unknown>>(
  graph: DependencyGraph<Results>,
  signal?: AbortSignal,
): Promise<Results> {
  signal?.throwIfAborted()
  const controller = new AbortController()
  const combined = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal
  const jobs = new Map<string, Promise<readonly [string, unknown]>>()
  const priorities = resolveCriticalPath(graph)
  // Stable sorting preserves topology because blockers are at least as urgent as their waiters.
  for (const [name, priority] of [...priorities].sort((a, b) => a[1] - b[1])) {
    const task = graph[name]
    if (!task) throw new Error(`Unknown task: ${name}`)
    const dependencies = (task.dependsOn ?? []).map((key) => {
      const job = jobs.get(key)
      if (!job) throw new Error(`Unscheduled dependency: ${key}`)
      return job
    })
    const result = Promise.all(dependencies).then(async (entries) => {
      combined.throwIfAborted()
      const inputs = Object.fromEntries(entries) as Partial<Results>
      const value = await task.run({ signal: combined, priority, inputs })
      combined.throwIfAborted()
      return [name, value] as const
    })
    jobs.set(name, result)
  }
  try {
    const entries = await abortable(Promise.all(jobs.values()), combined)
    return Object.fromEntries(entries) as Results
  } catch (error) {
    controller.abort(error)
    throw error
  }
}

interface PreparationScope {
  readonly workspaceId: string
  readonly scopeId: string
}

export interface PreventivePreparation extends PreparationScope {
  readonly generation: number
  readonly inputDigest: string
}

interface PreparationQueue {
  promote?: (priority: RuntimePriority) => void
}

interface CacheEntry<T> {
  readonly queue: PreparationQueue
  readonly captured: PreventivePreparation
  readonly controller: AbortController
  readonly result: Promise<T>
  readonly ready: Promise<void>
}

function scopeKey(scope: PreparationScope): string {
  return JSON.stringify([scope.workspaceId, scope.scopeId])
}

function matches(a: PreventivePreparation, b: PreventivePreparation): boolean {
  return (
    a.workspaceId === b.workspaceId &&
    a.scopeId === b.scopeId &&
    a.generation === b.generation &&
    a.inputDigest === b.inputDigest
  )
}

/** One shared, non-authoritative input per scope. Only consume exposes data. */
export class PreventiveCache<T> {
  private readonly entries = new Map<string, CacheEntry<T>>()

  constructor(private readonly scheduler = new RuntimeScheduler()) {}

  prewarm(input: PreventivePreparation, work: RuntimeJob<T>['run']): Promise<void> {
    return this.prepare(input, work, PRIORITY.reconciliationOrRetention)
  }

  prepare(
    input: PreventivePreparation,
    work: RuntimeJob<T>['run'],
    priority: RuntimePriority = PRIORITY.snapshotOrDigest,
  ): Promise<void> {
    if (
      !input.scopeId ||
      !input.inputDigest ||
      !Number.isSafeInteger(input.generation) ||
      input.generation < 0
    ) {
      return Promise.reject(new Error('Invalid preparation identity'))
    }
    const key = scopeKey(input)
    const previous = this.entries.get(key)
    if (previous) {
      if (matches(previous.captured, input)) {
        previous.queue.promote?.(priority)
        return previous.ready
      }
      if (previous.captured.generation > input.generation) {
        return Promise.reject(new Error('Stale preparation'))
      }
      this.cancel(input)
    }
    const captured = Object.freeze({ ...input })
    const controller = new AbortController()
    const queue: PreparationQueue = {}
    const scheduled = this.schedule(captured.workspaceId, controller.signal, queue, priority, work)
    const result = abortable(scheduled, controller.signal)
    const ready = result.then(
      () => {},
      (error: unknown) => {
        if (this.entries.get(key)?.controller === controller) this.entries.delete(key)
        throw error
      },
    )
    this.entries.set(key, { captured, controller, result, ready, queue })
    return ready
  }

  private async schedule(
    workspaceId: string,
    signal: AbortSignal,
    queue: PreparationQueue,
    priority: RuntimePriority,
    work: RuntimeJob<T>['run'],
  ): Promise<T> {
    // The scheduler has immutable priorities. Requeue only an unstarted job, keeping its waiters.
    while (true) {
      signal.throwIfAborted()
      const queued = new AbortController()
      queue.promote = (boost) => {
        if (boost >= priority) return
        priority = boost
        queued.abort()
      }
      const job = this.scheduler.submit({
        id: randomUUID(),
        workspaceId,
        priority,
        signal: AbortSignal.any([signal, queued.signal]),
        run: async (context) => {
          queue.promote = undefined
          await Promise.resolve()
          context.signal.throwIfAborted()
          return work(context)
        },
      })
      if (!job.ok) throw new Error(`Preparation rejected: ${job.reason}`)
      try {
        return await job.promise
      } catch (error) {
        if (!queued.signal.aborted) throw error
      }
    }
  }

  async consume(
    current: PreventivePreparation,
    isFresh: (captured: PreventivePreparation, data: T) => boolean | Promise<boolean>,
    signal?: AbortSignal,
  ): Promise<T> {
    signal?.throwIfAborted()
    const key = scopeKey(current)
    const entry = this.entries.get(key)
    if (!entry || !matches(entry.captured, current)) {
      if (entry && entry.captured.generation <= current.generation) this.cancel(current)
      throw new Error('Missing or stale preparation')
    }
    entry.queue.promote?.(PRIORITY.admissionOrPublish)
    const cancel = entry.controller.signal
    const combined = signal ? AbortSignal.any([signal, cancel]) : cancel
    const data = await abortable(entry.result, combined)
    combined.throwIfAborted()
    try {
      const fresh = await abortable(Promise.resolve(isFresh(entry.captured, data)), combined)
      combined.throwIfAborted()
      if (fresh !== true || !matches(entry.captured, current)) throw new Error('Stale preparation')
      return data
    } catch (error) {
      if (!combined.aborted) this.cancel(entry.captured)
      throw error
    }
  }

  invalidate(scope: PreparationScope): boolean {
    return this.cancel(scope)
  }

  cancel(scope: PreparationScope): boolean {
    const key = scopeKey(scope)
    const entry = this.entries.get(key)
    if (!entry) return false
    this.entries.delete(key)
    entry.controller.abort()
    return true
  }
}

export type ReviewTrigger = {
  /** Exact shared base identity, including worktree and input revision. */
  readonly preparationKey: string
  /** Changes on repair or re-review. */
  readonly round: string
} & ({ readonly taskId: string } | { readonly phase: 'spec' | 'integration' })

export interface PlannedReview {
  readonly idempotencyKey: string
  readonly round: string
  readonly taskIds: readonly string[]
  readonly sectionKey?: string
  readonly phase?: 'spec' | 'integration'
}

export interface ReviewBatchPolicy {
  readonly workspaceId: string
  readonly change: string
  /** Only existing, selectable sections, with their full checked coverage. */
  readonly sections: readonly {
    readonly key: string
    readonly covered: readonly { readonly id: string }[]
  }[]
}

/** Group only the shared preparation. Each unit still needs its own admission and verification. */
export function planReviewBatches(policy: ReviewBatchPolicy, triggers: readonly ReviewTrigger[]) {
  const sections = new Map<string, { sectionKey: string; taskIds: string[] }>()
  for (const section of policy.sections) {
    const taskIds = [...new Set(section.covered.map((task) => task.id))]
    const unit = { sectionKey: section.key, taskIds }
    for (const id of taskIds) {
      if (sections.has(id)) throw new Error(`Overlapping review sections for ${id}`)
      sections.set(id, unit)
    }
  }
  const batches = new Map<string, Map<string, PlannedReview>>()
  for (const trigger of triggers) {
    const { preparationKey, round } = trigger
    const unit =
      'taskId' in trigger
        ? (sections.get(trigger.taskId) ?? { taskIds: [trigger.taskId] })
        : { phase: trigger.phase, taskIds: [] }
    const reviews = batches.get(preparationKey) ?? new Map<string, PlannedReview>()
    const idempotencyKey = JSON.stringify([
      policy.workspaceId,
      policy.change,
      preparationKey,
      round,
      unit,
    ])
    reviews.set(idempotencyKey, { idempotencyKey, round, ...unit })
    batches.set(preparationKey, reviews)
  }
  return [...batches].map(([preparationKey, reviews]) => ({
    preparationKey,
    reviews: [...reviews.values()],
  }))
}
