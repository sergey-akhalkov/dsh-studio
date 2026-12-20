import { setImmediate } from 'node:timers/promises'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  evaluateCandidate,
  REVIEW_QUALITY_CASES,
  ReviewContextPlanner,
  type ReviewQualitySample,
} from '../../src/host/review/reviewer-efficiency.js'
import { PRIORITY } from '../../src/host/runtime/contracts.js'
import {
  PreventiveCache,
  planReviewBatches,
  resolveCriticalPath,
  runDependencyGraph,
} from '../../src/host/runtime/run-acceleration.js'
import { RuntimeScheduler } from '../../src/host/runtime/scheduler.js'
import { SingleFlight } from '../../src/host/runtime/singleflight.js'

function deferred<T = void>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((done) => {
    resolve = done
  })
  return { promise, resolve }
}

afterEach(() => {
  vi.useRealTimers()
})

describe('runDependencyGraph', () => {
  it('reaches activation at the longest prerequisite chain while unrelated work is pending', async () => {
    vi.useFakeTimers({ now: 0 })
    const background = deferred()
    const started: Record<string, number> = {}
    function delay(name: string, ms: number) {
      started[name] = Date.now()
      return new Promise<string>((resolve) => setTimeout(() => resolve(name), ms))
    }
    const serial = (async () => {
      for (const ms of [20, 10, 25, 5, 15, 1])
        await new Promise<void>((resolve) => setTimeout(resolve, ms))
      return Date.now()
    })()
    const actionable = vi.fn(() => Date.now())
    const result = runDependencyGraph({
      nextStep: { dependsOn: ['activate'], blocks: 'next-step', run: actionable },
      activate: {
        dependsOn: ['recovery', 'context'],
        run: ({ inputs }) => {
          expect(inputs).toEqual({ recovery: 'recovery', context: 'context' })
          return delay('activate', 1)
        },
      },
      recovery: { dependsOn: ['history'], run: () => delay('recovery', 10) },
      history: { run: () => delay('history', 20) },
      context: {
        dependsOn: ['gitDigest', 'evidence'],
        run: ({ inputs }) => {
          expect(inputs).toEqual({ gitDigest: 'gitDigest', evidence: 'evidence' })
          return delay('context', 15)
        },
      },
      gitDigest: { run: () => delay('gitDigest', 25) },
      evidence: { run: () => delay('evidence', 5) },
      retention: { run: () => background.promise },
    })
    await vi.advanceTimersByTimeAsync(41)
    expect(started).toEqual({
      history: 0,
      gitDigest: 0,
      evidence: 0,
      recovery: 20,
      context: 25,
      activate: 40,
    })
    expect(actionable).toHaveReturnedWith(41)
    background.resolve()
    const elapsed = (await result).nextStep
    await vi.advanceTimersByTimeAsync(35)
    expect(await serial).toBe(76)
    expect(elapsed).toBeLessThan(await serial)
  })

  it('validates missing dependencies and cycles before invoking any work', async () => {
    const run = vi.fn()
    await expect(
      runDependencyGraph({ a: { run }, b: { dependsOn: ['missing'], run } }),
    ).rejects.toThrow('Unknown dependency')
    await expect(
      runDependencyGraph({ a: { dependsOn: ['b'], run }, b: { dependsOn: ['a'], run } }),
    ).rejects.toThrow('cycle')
    expect(run).not.toHaveBeenCalled()
  })

  it('propagates the original failure, aborts peers and skips dependent work', async () => {
    const error = new Error('history unavailable')
    const cancelled = vi.fn()
    const activate = vi.fn()
    const pending = deferred()
    await expect(
      runDependencyGraph({
        history: {
          run: () => {
            throw error
          },
        },
        evidence: {
          run: ({ signal }) => {
            signal.addEventListener('abort', () => cancelled(signal.reason))
            return pending.promise
          },
        },
        activate: { dependsOn: ['history'], run: activate },
      }),
    ).rejects.toBe(error)
    expect(cancelled).toHaveBeenCalledWith(error)
    expect(activate).not.toHaveBeenCalled()
    pending.resolve()
  })

  it('cancels even if a pending worker ignores its signal and never activates late', async () => {
    const pending = deferred()
    const controller = new AbortController()
    const activate = vi.fn()
    const graph = {
      history: { run: () => pending.promise },
      activate: { dependsOn: ['history'], run: activate },
    }
    const result = runDependencyGraph(graph, controller.signal)
    await setImmediate()
    controller.abort()
    await expect(result).rejects.toBe(controller.signal.reason)
    await expect(runDependencyGraph(graph, controller.signal)).rejects.toBe(
      controller.signal.reason,
    )
    pending.resolve()
    await setImmediate()
    expect(activate).not.toHaveBeenCalled()
  })

  it('boosts all waiting lanes transitively without lowering existing priorities', () => {
    const priorities = resolveCriticalPath({
      digest: { priority: PRIORITY.reconciliationOrRetention },
      laneA: { dependsOn: ['digest'] },
      laneB: {},
      integration: { blocks: 'integration', dependsOn: ['laneA', 'laneB'] },
      close: { blocks: 'close', dependsOn: ['laneA'] },
      next: { blocks: 'next-step' },
      required: { priority: PRIORITY.requiredEvent, blocks: 'integration' },
      unrelated: { priority: PRIORITY.reconciliationOrRetention },
    })
    expect(Object.fromEntries(priorities)).toEqual({
      digest: 1,
      laneA: 1,
      laneB: 2,
      integration: 2,
      close: 1,
      next: 2,
      required: 0,
      unrelated: 4,
    })
  })
})

const input = { workspaceId: 'w', scopeId: 'base', generation: 1, inputDigest: 'a' }

describe('PreventiveCache', () => {
  it('prepares once at low priority, exposes no verdict and verifies every consumer', async () => {
    const cache = new PreventiveCache<string>()
    const prepared = deferred<string>()
    const build = vi.fn(() => prepared.promise)
    const prewarm = cache.prewarm(input, build)
    const trigger = cache.prepare(input, build)
    const verify = vi.fn((captured, data) => captured.generation === 1 && data === 'context')
    const consumers = Array.from({ length: 5 }, () => cache.consume(input, verify))
    await setImmediate()
    expect(build).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ priority: PRIORITY.reconciliationOrRetention }),
    )
    expect(verify).not.toHaveBeenCalled()
    prepared.resolve('context')
    await expect(prewarm).resolves.toBeUndefined()
    await expect(trigger).resolves.toBeUndefined()
    expect(await Promise.all(consumers)).toEqual(Array(5).fill('context'))
    expect(verify).toHaveBeenCalledTimes(5)
    await expect(cache.consume(input, verify)).resolves.toBe('context')
    expect(verify).toHaveBeenCalledTimes(6)
    expect(build).toHaveBeenCalledTimes(1)
  })

  it.each([{ generation: 2 }, { inputDigest: 'b' }])(
    'discards stale prewarm on %o even if verifier would approve',
    async (edit) => {
      const cache = new PreventiveCache<string>()
      await cache.prewarm(input, () => 'old')
      const verify = vi.fn(() => true)
      await expect(cache.consume({ ...input, ...edit }, verify)).rejects.toThrow('stale')
      await expect(cache.consume(input, verify)).rejects.toThrow('Missing')
      expect(verify).not.toHaveBeenCalled()
    },
  )

  it('rejects missing mandatory inputs, isolates scopes and evicts failed work for retry', async () => {
    const cache = new PreventiveCache<string>()
    const otherScope = { ...input, scopeId: 'other' }
    const otherWorkspace = { ...input, workspaceId: 'other' }
    await cache.prewarm(otherScope, () => 'scope')
    await cache.prewarm(otherWorkspace, () => 'workspace')
    await expect(
      cache.prepare(input, () => {
        throw new Error('IO failure')
      }),
    ).rejects.toThrow('IO failure')
    await cache.prepare(input, () => 'partial')
    await expect(cache.consume(input, (_, value) => value === 'complete')).rejects.toThrow('Stale')
    await expect(cache.consume(input, () => true)).rejects.toThrow('Missing')
    expect(await cache.consume(otherScope, () => true)).toBe('scope')
    expect(await cache.consume(otherWorkspace, () => true)).toBe('workspace')
  })

  it('refuses incomplete identities and evicts inputs when a verifier throws', async () => {
    const cache = new PreventiveCache<string>()
    await expect(cache.prewarm({ ...input, inputDigest: '' }, () => 'data')).rejects.toThrow(
      'Invalid',
    )
    await cache.prewarm(input, () => 'data')
    await expect(
      cache.consume(input, async () => {
        throw new Error('check failed')
      }),
    ).rejects.toThrow('check failed')
    await expect(cache.consume(input, () => true)).rejects.toThrow('Missing')
  })

  it('cancels superseded work and rejects invalidation during freshness verification', async () => {
    const cache = new PreventiveCache<string>()
    const pending = deferred<string>()
    const cancelled = vi.fn()
    const old = cache.prewarm(input, ({ signal }) => {
      signal.addEventListener('abort', cancelled)
      return pending.promise
    })
    await setImmediate()
    const newer = { ...input, generation: 2 }
    const next = cache.prepare(newer, () => 'new')
    await expect(old).rejects.toMatchObject({ name: 'AbortError' })
    expect(cancelled).toHaveBeenCalledOnce()
    pending.resolve('obsolete')
    await next
    await expect(cache.consume(input, () => true)).rejects.toThrow('stale')
    const verified = deferred<boolean>()
    const verify = vi.fn(() => verified.promise)
    const consuming = cache.consume(newer, verify)
    await setImmediate()
    expect(verify).toHaveBeenCalledWith(newer, 'new')
    cache.invalidate(newer)
    verified.resolve(true)
    await expect(consuming).rejects.toMatchObject({ name: 'AbortError' })
    expect(cache.cancel(newer)).toBe(false)
  })

  it('keeps other consumers running when one withdraws', async () => {
    const cache = new PreventiveCache<string>()
    const pending = deferred<string>()
    const stop = new AbortController()
    const ready = cache.prepare(input, () => pending.promise)
    const first = cache.consume(input, () => true, stop.signal)
    const second = cache.consume(input, () => true)
    stop.abort()
    await expect(first).rejects.toBe(stop.signal.reason)
    pending.resolve('ok')
    await ready
    await expect(second).resolves.toBe('ok')
  })

  it('lets a close blocker overtake queued predictive work', async () => {
    const scheduler = new RuntimeScheduler({ maxHeavy: 1 })
    const cache = new PreventiveCache<number>(scheduler)
    const pending = deferred<number>()
    const order: string[] = []
    const active = cache.prepare(input, () => pending.promise)
    const background = cache.prewarm({ ...input, scopeId: 'another' }, () =>
      order.push('background'),
    )
    const blocking = { ...input, scopeId: 'blocking' }
    const prewarm = cache.prewarm(blocking, ({ priority }) => order.push(`blocking:${priority}`))
    const blocker = cache.prepare(blocking, () => order.push('duplicate'), PRIORITY.gateOrCancel)
    const consuming = cache.consume(blocking, () => true)
    pending.resolve(1)
    await Promise.all([active, background, blocker, prewarm])
    expect(await consuming).toBe(1)
    expect(order).toEqual(['blocking:1', 'background'])
  })
})

describe('planReviewBatches', () => {
  const policy = {
    workspaceId: 'w',
    change: 'c',
    sections: [
      { key: 'a', covered: [{ id: 'a1' }, { id: 'a2' }] },
      { key: 'b', covered: [{ id: 'b1' }] },
    ],
  }
  const shared = { preparationKey: 'base', round: 'initial' }

  it('coalesces repeated starts, shares the base and preserves full distinct coverage', async () => {
    const triggers = ['a2', 'b1', 'a1', 'alone', 'a1'].map((taskId) => ({ ...shared, taskId }))
    const batches = planReviewBatches(policy, triggers)
    expect(batches.map((batch) => batch.preparationKey)).toEqual(['base'])
    const reviews = batches.flatMap((batch) => batch.reviews)
    expect(reviews.map((review) => review.taskIds)).toEqual([['a1', 'a2'], ['b1'], ['alone']])
    const starts = new SingleFlight()
    const activate = vi.fn(async () => 'started')
    const retry = planReviewBatches(policy, [{ ...shared, taskId: 'a1' }])
    await Promise.all(
      [...batches, ...retry].flatMap((batch) =>
        batch.reviews.map((review) => starts.run(review.idempotencyKey, activate)),
      ),
    )
    expect(activate).toHaveBeenCalledTimes(3)
  })

  it('does not merge different revisions, review rounds or whole-review phases', () => {
    const batches = planReviewBatches(policy, [
      { ...shared, taskId: 'a2' },
      { ...shared, taskId: 'a1', round: 're-review' },
      { ...shared, phase: 'spec' },
      { ...shared, phase: 'integration' },
      { ...shared, taskId: 'a2', preparationKey: 'other' },
    ])
    expect(batches.map((batch) => batch.reviews.length)).toEqual([4, 1])
    expect(
      new Set(batches.flatMap((batch) => batch.reviews.map((review) => review.idempotencyKey)))
        .size,
    ).toBe(5)
  })
})

describe('ReviewContextPlanner', () => {
  const request = {
    changedFiles: [
      { path: 'required', diff: 'diff ✓', relevant: false },
      { path: 'optional', diff: 'small' },
      { path: 'optional', diff: 'small' },
      { path: 'irrelevant', diff: 'x'.repeat(5000), relevant: false },
    ],
    evidence: [
      { id: 'p0', text: 'previous finding', relevant: false },
      { id: 'p0', text: 'previous finding', relevant: false },
      { id: 'ignored', text: 'unrelated', relevant: false },
    ],
    mandatoryPaths: ['required', 'required'],
    mandatoryEvidenceIds: ['p0'],
  }
  it('keeps mandatory inputs, omits unrelated text and produces a reusable stable prefix', () => {
    const planner = new ReviewContextPlanner()
    const result = planner.plan(request)
    expect(result.files).toEqual({ required: 'diff ✓', optional: 'small' })
    expect(result.evidence).toEqual({ p0: 'previous finding' })
    expect(result.sizeBytes).toBe(Buffer.byteLength(result.prompt))
    expect(result.sizeBytes).toBeLessThan(150)
    expect(result.estimatedTokens).toBe(Math.ceil(result.sizeBytes / 4))
    expect(
      planner.plan({ ...request, changedFiles: [...request.changedFiles].reverse() }).prompt,
    ).toBe(result.prompt)
  })

  it('fails closed on absent or conflicting mandatory inputs', () => {
    const planner = new ReviewContextPlanner()
    expect(() => planner.plan({ ...request, changedFiles: [] })).toThrow('required')
    expect(() => planner.plan({ ...request, evidence: [] })).toThrow('p0')
    expect(() =>
      planner.plan({ ...request, evidence: [...request.evidence, { id: 'p0', text: 'other' }] }),
    ).toThrow('Conflicting')
  })

  it('reports observed latency separately from queue and TTFT, plus tokens, tools and reuse', () => {
    const planner = new ReviewContextPlanner()
    const metrics = {
      latencyMs: 120,
      modelQueueMs: 20,
      ttftMs: 30,
      promptTokens: 50,
      completionTokens: 10,
      toolCalls: 2,
      preparedContextReused: false,
      promptCacheHits: 0,
    }
    planner.record(metrics)
    planner.record({ ...metrics, latencyMs: 80, preparedContextReused: true, promptCacheHits: 1 })
    expect(planner.summary()).toEqual({
      reviews: 2,
      latencyMs: 200,
      modelQueueMs: 40,
      ttftMs: 60,
      promptTokens: 100,
      completionTokens: 20,
      totalTokens: 120,
      toolCalls: 4,
      preparedContextReuses: 1,
      promptCacheHits: 1,
    })
  })
})

describe('evaluateCandidate', () => {
  const baseline: ReviewQualitySample = {
    outcomes: REVIEW_QUALITY_CASES,
    latencyMs: 200,
    totalTokens: 120,
  }
  const candidate = { ...baseline, latencyMs: 120, totalTokens: 80 }
  it('requires equivalent outcomes and a measured improvement without regression', () => {
    expect(evaluateCandidate(baseline, candidate)).toEqual({
      approved: true,
      mismatches: [],
      latencySavedMs: 80,
      tokensSaved: 40,
    })
    expect(evaluateCandidate(baseline, baseline).approved).toBe(false)
    expect(evaluateCandidate(baseline, { ...candidate, totalTokens: 130 }).approved).toBe(false)
    expect(evaluateCandidate(baseline, { ...candidate, latencyMs: 0 }).approved).toBe(false)
  })

  it('rejects a missed P0 or spurious finding even with better measurements', () => {
    const outcomes = { ...candidate.outcomes, p0: 'PASS', pass: 'P0' } as const
    expect(evaluateCandidate(baseline, { ...candidate, outcomes })).toMatchObject({
      approved: false,
      mismatches: ['p0', 'pass'],
    })
  })

  it.each(Object.keys(REVIEW_QUALITY_CASES))(
    'rejects a faster candidate with degraded %s',
    (key) => {
      const degraded = { ...candidate, outcomes: { ...candidate.outcomes, [key]: 'ERROR' } }
      expect(evaluateCandidate(baseline, degraded)).toMatchObject({
        approved: false,
        mismatches: [key],
      })
      expect(
        evaluateCandidate({ ...baseline, outcomes: degraded.outcomes }, degraded).approved,
      ).toBe(false)
    },
  )
})
