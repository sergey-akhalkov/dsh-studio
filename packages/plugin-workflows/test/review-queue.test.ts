import { describe, expect, it } from 'vitest'
import {
  classifyFailure,
  type QueueLimits,
  type QueueRun,
  ReviewQueue,
  retryDelayMs,
} from '../src/host/review-queue.ts'
import { notifySettlement, waitForSignal as waitFor } from './settlement-signal.ts'

interface TestRun extends QueueRun {
  readonly label: string
}

function run(label: string, key = label, identity = label): TestRun {
  return {
    label,
    file: {
      id: label,
      key,
      identity,
      state: 'queued',
    },
  }
}

/**
 * The retired `concurrency`, `maxQueued`, and `waitTimeoutMs` values stay in
 * the fixture on purpose: they are accepted and ignored.
 */
function limits(overrides: Partial<QueueLimits> = {}): QueueLimits {
  return {
    enabled: true,
    concurrency: 1,
    maxQueued: 1,
    waitTimeoutMs: 20,
    maxAttempts: 1,
    baseDelayMs: 0,
    maxDelayMs: 0,
    ...overrides,
  }
}

interface Hooks {
  started: string[]
  failed: string[]
  settled: string[]
  start?: (entry: TestRun) => Promise<void>
}

function hooks(): Hooks {
  return { started: [], failed: [], settled: [] }
}

function queueFor(
  state: Hooks,
  overrides: Partial<QueueLimits> = {},
  live?: QueueLimits,
): ReviewQueue<TestRun> {
  return new ReviewQueue<TestRun>(live ?? limits(overrides), {
    start: async (entry) => {
      state.started.push(entry.label)
      notifySettlement()
      await state.start?.(entry)
    },
    persist: () => {
      notifySettlement()
      return undefined
    },
    fail: async (entry) => {
      state.failed.push(entry.label)
      notifySettlement()
    },
    settled: (entry) => {
      state.settled.push(entry.label)
      notifySettlement()
    },
    now: () => new Date(),
  })
}

describe('review queue admission', () => {
  it('starts many distinct identities together with no queue position', async () => {
    const state = hooks()
    const queue = queueFor(state)
    const pending = Array.from({ length: 20 }, (_, index) => run(`run-${String(index)}`))
    for (const entry of pending) {
      expect(await queue.submit(entry)).toEqual({ kind: 'accepted', phase: 'running' })
      expect('queuePosition' in entry.file).toBe(false)
      expect('waitMs' in entry.file).toBe(false)
    }
    expect(state.started).toHaveLength(20)
    expect(queue.summary()).toEqual({ enabled: true, active: 20, attempts: 20 })
    queue.dispose()
  })

  it('serializes one shared conversation key and starts its follower when it settles', async () => {
    const state = hooks()
    const queue = queueFor(state)
    const first = run('a', 'unit')
    const second = run('b', 'unit')
    expect((await queue.submit(first)).kind).toBe('accepted')
    expect(await queue.submit(second)).toEqual({ kind: 'accepted', phase: 'queued' })
    expect(state.started).toEqual(['a'])
    expect(queue.summary()).toMatchObject({ active: 1 })
    await queue.complete(first, 'completed')
    await waitFor(() => state.started.includes('b'))
    expect(state.started).toEqual(['a', 'b'])
    expect(state.settled).toEqual(['a'])
    await queue.complete(second, 'completed')
    expect(queue.summary()).toEqual({ enabled: true, active: 0, attempts: 0 })
    queue.dispose()
  })

  it('dedupes a live identity and admits a changed identity as a distinct run', async () => {
    const state = hooks()
    const queue = queueFor(state)
    const first = run('a', 'unit', 'identity-a')
    expect((await queue.submit(first)).kind).toBe('accepted')
    expect(await queue.submit(run('duplicate', 'unit', 'identity-a'))).toEqual({
      kind: 'duplicate',
      run: first,
    })
    const changed = run('changed', 'unit', 'identity-b')
    expect(await queue.submit(changed)).toEqual({ kind: 'accepted', phase: 'queued' })
    expect(state.started).toEqual(['a'])
    await queue.complete(first, 'completed')
    await waitFor(() => state.started.includes('changed'))
    queue.dispose()
  })

  it('releases a settled admission from the entry map', async () => {
    const state = hooks()
    const queue = queueFor(state)
    const first = run('a')
    expect((await queue.submit(first)).kind).toBe('accepted')
    const entries = (queue as unknown as { entries: Map<string, unknown> }).entries
    expect(entries.has('a')).toBe(true)
    await queue.complete(first, 'completed')
    expect(entries.has('a')).toBe(false)
    expect(queue.attemptFacts('a')).toEqual({})
    queue.dispose()
  })

  it('never times out a follower waiting on a shared key', async () => {
    const state = hooks()
    const queue = queueFor(state, { waitTimeoutMs: 10 })
    const first = run('a', 'unit')
    const second = run('b', 'unit')
    await queue.submit(first)
    await queue.submit(second)
    await new Promise((resolve) => setTimeout(resolve, 60))
    // The retired wait timeout has no effect: no failure, no start.
    expect(state.started).toEqual(['a'])
    expect(state.failed).toEqual([])
    await queue.complete(first, 'completed')
    await waitFor(() => state.started.includes('b'))
    expect(state.started).toEqual(['a', 'b'])
    queue.dispose()
  })

  it('retries a transient start failure with backoff and starts one reviewer', async () => {
    const state = hooks()
    let calls = 0
    state.start = async () => {
      calls += 1
      if (calls === 1) throw new Error('active child limit reached')
    }
    const queue = queueFor(state, { maxAttempts: 2, baseDelayMs: 10, maxDelayMs: 10 })
    const entry = run('a')
    expect((await queue.submit(entry)).kind).toBe('accepted')
    await waitFor(() => state.started.length === 2 && calls === 2)
    expect(state.failed).toEqual([])
    expect(queue.attemptsOf('a')).toBe(2)
    queue.dispose()
  })

  it('settles the prior failure when the live budget drops during retry-wait', async () => {
    const state = hooks()
    let calls = 0
    state.start = async () => {
      calls += 1
      throw new Error('active child limit reached')
    }
    const live = limits({ maxAttempts: 3, baseDelayMs: 120, maxDelayMs: 120 })
    const queue = queueFor(state, {}, live)
    const entry = run('a')
    expect((await queue.submit(entry)).kind).toBe('accepted')
    await waitFor(() => entry.file.state === 'retry-wait')
    // The edit lands while the run waits for its retry timer.
    live.maxAttempts = 1
    await waitFor(
      () =>
        state.failed.length === 1 && entry.file.state === 'failed' && state.settled.length === 1,
    )
    expect(calls).toBe(1)
    expect(state.started).toEqual(['a'])
    expect(state.settled).toEqual(['a'])
    expect(entry.file.attempts).toBe(1)
    expect(entry.file.failureClass).toBe('child-limit')
    queue.dispose()
  })

  it('keeps a provider quota failure transient so the fallback reviewer takes the retry', () => {
    const error = Object.assign(new Error('review target "codex" did not complete'), {
      name: 'ProviderResultError',
      providerMessage:
        "You've hit your usage limit. Visit https://chatgpt.com/settings/usage to purchase more credits or try again at Dec 12th, 2026 12:00 PM.",
    })
    const failure = classifyFailure(error, 'run')
    expect(failure.failureClass).toBe('child-limit')
    expect(failure.transient).toBe(true)
  })

  it('reads a nested provider cause for a transient quota failure', () => {
    const error = Object.assign(new Error('review target "codex" did not complete'), {
      name: 'ProviderResultError',
      cause: new Error("You've hit your usage limit. Purchase more credits or try again later."),
    })
    const failure = classifyFailure(error, 'run')
    expect(failure.failureClass).toBe('child-limit')
    expect(failure.transient).toBe(true)
  })

  it('classifies the exact native CYBER_POLICY diagnostic as permanent permission', () => {
    for (const diagnostic of [
      'Subagent failure (code: CYBER_POLICY)',
      'Subagent failure (code: CYBER_POLICY; HTTP status: 403)',
    ]) {
      for (const name of ['ProviderStartError', 'ProviderResultError']) {
        const error = Object.assign(
          new Error(
            'product subagent failure: quota exceeded and capacity limit reached; re-run the review',
          ),
          { name, providerMessage: diagnostic },
        )
        const failure = classifyFailure(error, name === 'ProviderStartError' ? 'start' : 'run')
        expect(failure.failureClass).toBe('permission')
        expect(failure.transient).toBe(false)
      }
    }
  })

  it('keeps generic permission failures, UNKNOWN diagnostics, and untrusted policy text distinct', () => {
    const generic = Object.assign(new Error('not allowed'), {
      name: 'ProviderResultError',
      providerMessage: 'Subagent failure (code: UNKNOWN)',
    })
    expect(classifyFailure(generic, 'run')).toMatchObject({
      failureClass: 'unknown',
      transient: false,
    })
    const permission = Object.assign(new Error('access denied'), {
      name: 'ProviderResultError',
      providerMessage: 'Subagent failure (code: UNAUTHORIZED; HTTP status: 401)',
    })
    expect(classifyFailure(permission, 'run')).toMatchObject({
      failureClass: 'permission',
      transient: false,
    })
    expect(
      classifyFailure(new Error('CYBER_POLICY appears in reviewed text'), 'run').failureClass,
    ).not.toBe('permission')
  })

  it('settles the identity once when the retry budget is exhausted', async () => {
    const state = hooks()
    const queue = queueFor(state, { maxAttempts: 1, baseDelayMs: 0, maxDelayMs: 0 })
    state.start = async () => {
      throw new Error('active child limit reached')
    }
    await queue.submit(run('a'))
    await waitFor(() => state.failed.length === 1)
    expect(state.started).toEqual(['a'])
    expect(state.failed).toEqual(['a'])
    expect(state.settled).toEqual(['a'])
    queue.dispose()
  })
})

describe('review queue retry backoff', () => {
  it('backs off exponentially with a cap and honors retry-after', () => {
    const limits = {
      enabled: true,
      maxAttempts: 3,
      baseDelayMs: 100,
      maxDelayMs: 1000,
    }
    expect(retryDelayMs(1, limits, undefined, () => 1)).toBe(100)
    expect(retryDelayMs(1, limits, undefined, () => 0)).toBe(50)
    expect(retryDelayMs(2, limits, undefined, () => 1)).toBe(200)
    expect(retryDelayMs(3, limits, undefined, () => 1)).toBe(400)
    expect(retryDelayMs(10, limits, undefined, () => 1)).toBe(1000)
    expect(retryDelayMs(1, limits, 700, () => 0)).toBe(700)
    expect(retryDelayMs(1, limits, 5000, () => 1)).toBe(1000)
  })
})
