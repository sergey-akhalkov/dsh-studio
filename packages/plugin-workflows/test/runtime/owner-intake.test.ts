import { describe, expect, it } from 'vitest'
import { MAX_EVENT_TEXT_LENGTH } from '../../src/host/runtime/contracts.ts'
import {
  OwnerIntakeRetry,
  type OwnerIntakeStorage,
  type OwnerIntakeTimers,
  type StoredOwnerIntakeRecord,
  UNSUPPORTED_OWNER_TEXT_MESSAGE,
} from '../../src/host/runtime/owner-intake.ts'
import { ProjectionStore } from '../../src/host/runtime/projections.ts'

interface ScheduledTimer {
  readonly id: number
  readonly at: number
  readonly callback: () => void
}

async function settle(): Promise<void> {
  for (let turn = 0; turn < 4; turn += 1) {
    await new Promise<void>((resolve) => setImmediate(resolve))
  }
}

class FakeTimers implements OwnerIntakeTimers {
  now = 0
  private nextId = 1
  private readonly timers = new Map<number, ScheduledTimer>()

  setTimeout(callback: () => void, delayMs: number): number {
    const id = this.nextId++
    this.timers.set(id, { id, at: this.now + Math.max(0, delayMs), callback })
    return id
  }

  clearTimeout(handle: unknown): void {
    this.timers.delete(handle as number)
  }

  pendingDelays(): readonly number[] {
    return [...this.timers.values()].map((timer) => timer.at - this.now).sort((a, b) => a - b)
  }

  async advance(ms: number): Promise<void> {
    const target = this.now + ms
    for (;;) {
      let next: ScheduledTimer | undefined
      for (const timer of this.timers.values()) {
        if (timer.at > target) continue
        if (
          next === undefined ||
          timer.at < next.at ||
          (timer.at === next.at && timer.id < next.id)
        ) {
          next = timer
        }
      }
      if (next === undefined) break
      this.timers.delete(next.id)
      this.now = Math.max(this.now, next.at)
      next.callback()
      await settle()
    }
    this.now = target
    await settle()
  }
}

class MemoryStorage implements OwnerIntakeStorage {
  records: StoredOwnerIntakeRecord[] = []
  loads = 0
  saves = 0

  constructor(initial: readonly StoredOwnerIntakeRecord[] = []) {
    this.records = initial.map((record) => ({ ...record }))
  }

  load(): StoredOwnerIntakeRecord[] {
    this.loads += 1
    return this.records.map((record) => ({ ...record }))
  }

  save(records: readonly StoredOwnerIntakeRecord[]): void {
    this.saves += 1
    this.records = records.map((record) => ({ ...record }))
  }
}

class FlakyStorage extends MemoryStorage {
  failures: number

  constructor(failures: number) {
    super()
    this.failures = failures
  }

  override save(records: readonly StoredOwnerIntakeRecord[]): void {
    this.saves += 1
    if (this.failures > 0) {
      this.failures -= 1
      throw new Error('checkpoint storage temporarily busy')
    }
    this.records = records.map((record) => ({ ...record }))
  }
}

class PayloadMemoryStorage extends MemoryStorage {
  readonly forgotten: string[] = []
  private readonly payloads = new Map<string, unknown>()

  remember(eventId: string, payload: unknown): void {
    this.payloads.set(eventId, payload)
  }

  payloadOf(eventId: string): unknown {
    return this.payloads.get(eventId)
  }

  forget(eventId: string): void {
    this.forgotten.push(eventId)
    this.payloads.delete(eventId)
  }
}

class BusyLoadStorage extends MemoryStorage {
  available = false
  loadFailures = 0

  override load(): StoredOwnerIntakeRecord[] {
    if (!this.available) {
      this.loadFailures += 1
      const error = new Error(
        'owner-intake queue is owned by another live host process',
      ) as Error & {
        retryable: boolean
      }
      error.retryable = true
      throw error
    }
    return super.load()
  }
}

class DelayedIncomingStorage extends MemoryStorage {
  readonly enqueueCalls: string[] = []
  private readonly waiters: Array<() => void> = []

  enqueueIncoming(
    observation: { readonly eventId: string; readonly scopeId: string },
    payload: unknown,
  ): Promise<{
    readonly eventId: string
    readonly scopeId: string
    readonly payload: unknown
    readonly enqueuedAt: number
  }> {
    this.enqueueCalls.push(observation.eventId)
    return new Promise((resolve) => {
      this.waiters.push(() => {
        resolve({
          eventId: observation.eventId,
          scopeId: observation.scopeId,
          payload,
          enqueuedAt: 0,
        })
      })
    })
  }

  releaseIncoming(): void {
    for (const release of this.waiters.splice(0)) release()
  }
}

interface TestOutboxEntry {
  readonly eventId: string
  readonly scopeId: string
  readonly payload: unknown
  readonly enqueuedAt: number
}

class RetryThenOutboxStorage extends BusyLoadStorage {
  readonly outbox: TestOutboxEntry[] = []
  private enqueueFailures = 1

  enqueueIncoming(
    observation: { readonly eventId: string; readonly scopeId: string },
    payload: unknown,
  ): Promise<TestOutboxEntry> {
    if (this.enqueueFailures > 0) {
      this.enqueueFailures -= 1
      return Promise.reject(
        Object.assign(new Error('incoming journal is busy'), {
          code: 'owner_intake_incoming_busy',
          retryable: true,
        }),
      )
    }
    const entry: TestOutboxEntry = {
      eventId: observation.eventId,
      scopeId: observation.scopeId,
      payload,
      enqueuedAt: 0,
    }
    this.outbox.push(entry)
    return Promise.resolve(entry)
  }

  pendingIncoming(): Promise<readonly TestOutboxEntry[]> {
    return Promise.resolve(
      this.outbox.map((entry) => ({
        eventId: entry.eventId,
        scopeId: entry.scopeId,
        payload: entry.payload,
        enqueuedAt: entry.enqueuedAt,
      })),
    )
  }
}

function createIntake(options: {
  readonly timers: FakeTimers
  readonly projections?: ProjectionStore
  readonly storage?: OwnerIntakeStorage
  readonly apply: ConstructorParameters<typeof OwnerIntakeRetry>[0]['apply']
  readonly random?: () => number
  readonly baseDelayMs?: number
  readonly maxDelayMs?: number
  readonly maxEntries?: number
}): { readonly intake: OwnerIntakeRetry; readonly projections: ProjectionStore } {
  const projections = options.projections ?? new ProjectionStore()
  const intake = new OwnerIntakeRetry({
    workspaceId: 'ws',
    projections,
    timers: options.timers,
    now: () => options.timers.now,
    random: options.random ?? (() => 0),
    ...(options.storage === undefined ? {} : { storage: options.storage }),
    ...(options.baseDelayMs === undefined ? {} : { baseDelayMs: options.baseDelayMs }),
    ...(options.maxDelayMs === undefined ? {} : { maxDelayMs: options.maxDelayMs }),
    ...(options.maxEntries === undefined ? {} : { maxEntries: options.maxEntries }),
    apply: options.apply,
  })
  return { intake, projections }
}

describe('OwnerIntakeRetry', () => {
  it('poisons a scope while its observation is pending and clears it only after settlement', async () => {
    const timers = new FakeTimers()
    const storage = new MemoryStorage()
    const applied: string[] = []
    const { intake, projections } = createIntake({
      timers,
      storage,
      apply: (observation) => {
        applied.push(observation.eventId)
        return { status: 'applied' }
      },
    })

    expect(await intake.submit({ eventId: '', scopeId: 'scope-a' })).toEqual({
      ok: false,
      reason: 'invalid_observation',
      retryable: false,
    })
    expect(
      await intake.submit({
        eventId: 'evt-a',
        scopeId: 'x'.repeat(MAX_EVENT_TEXT_LENGTH + 1),
      }),
    ).toEqual({ ok: false, reason: 'invalid_observation', retryable: false })

    const result = await intake.submit({ eventId: 'evt-a', scopeId: 'scope-a' })
    expect(result).toEqual({ ok: true, duplicate: false, status: 'pending', durable: true })
    expect(applied).toEqual([])
    expect(projections.isPoisoned('ws', 'evt-a')).toBe(true)
    expect(intake.checkProtected('scope-a')).toEqual({
      allowed: false,
      reason: 'owner_intake_pending',
      eventIds: ['evt-a'],
      retryable: true,
    })
    expect(intake.checkProtected('scope-b')).toEqual({ allowed: true })

    expect(await intake.submit({ eventId: 'evt-a', scopeId: 'scope-a' })).toMatchObject({
      ok: true,
      duplicate: true,
      status: 'pending',
      durable: true,
    })
    expect(await intake.submit({ eventId: 'evt-a', scopeId: 'scope-b' })).toEqual({
      ok: false,
      reason: 'invalid_observation',
      retryable: false,
    })
    expect(intake.records()).toHaveLength(1)
    expect(storage.records).toHaveLength(1)

    await timers.advance(0)
    expect(applied).toEqual(['evt-a'])
    expect(projections.isPoisoned('ws', 'evt-a')).toBe(false)
    expect(intake.inspect('evt-a')).toBeUndefined()
    expect(intake.checkProtected('scope-a')).toEqual({ allowed: true })
    expect(storage.records).toEqual([])

    expect(await intake.submit({ eventId: 'evt-a', scopeId: 'scope-a' })).toMatchObject({
      ok: true,
      duplicate: true,
      status: 'applied',
      durable: true,
    })
    await timers.advance(10_000)
    expect(applied).toEqual(['evt-a'])
    await intake.dispose()
  })

  it('retries a lock timeout in the background with capped exponential backoff and jitter', async () => {
    const timers = new FakeTimers()
    const storage = new MemoryStorage()
    const randoms = [0, 1, 0, 0, 1, 0]
    let attempts = 0
    const { intake, projections } = createIntake({
      timers,
      storage,
      baseDelayMs: 100,
      maxDelayMs: 1000,
      random: () => randoms.shift() ?? 0,
      apply: () => {
        attempts += 1
        if (attempts <= 6) throw new Error('execution-state lock timeout')
        return { status: 'applied' }
      },
    })
    await intake.submit({ eventId: 'evt-retry', scopeId: 'scope-a' })
    await timers.advance(0)
    expect(attempts).toBe(1)
    expect(intake.inspect('evt-retry')).toMatchObject({
      status: 'pending',
      attempts: 1,
      nextAttemptAt: 50,
      lastError: 'execution-state lock timeout',
    })
    expect(intake.checkProtected('scope-a')).toMatchObject({
      allowed: false,
      reason: 'owner_intake_pending',
      retryable: true,
    })
    expect(timers.pendingDelays()).toEqual([50])

    // No new host event or turn is needed; only the timer advances the retry.
    await timers.advance(49)
    expect(attempts).toBe(1)
    await timers.advance(1)
    expect(attempts).toBe(2)
    expect(intake.inspect('evt-retry')).toMatchObject({ attempts: 2, nextAttemptAt: 250 })

    await timers.advance(199)
    expect(attempts).toBe(2)
    await timers.advance(1)
    expect(attempts).toBe(3)
    expect(intake.inspect('evt-retry')).toMatchObject({ attempts: 3, nextAttemptAt: 450 })

    await timers.advance(200)
    expect(attempts).toBe(4)
    expect(intake.inspect('evt-retry')).toMatchObject({ attempts: 4, nextAttemptAt: 850 })

    await timers.advance(400)
    expect(attempts).toBe(5)
    expect(intake.inspect('evt-retry')).toMatchObject({ attempts: 5, nextAttemptAt: 1850 })

    await timers.advance(1000)
    expect(attempts).toBe(6)
    expect(intake.inspect('evt-retry')).toMatchObject({ attempts: 6, nextAttemptAt: 2350 })

    await timers.advance(500)
    expect(attempts).toBe(7)
    expect(intake.inspect('evt-retry')).toBeUndefined()
    expect(projections.isPoisoned('ws', 'evt-retry')).toBe(false)
    expect(intake.checkProtected('scope-a')).toEqual({ allowed: true })
    expect(storage.records).toEqual([])
    await intake.dispose()
  })

  it('keeps event A poisoned when event B of the same scope succeeds', async () => {
    const timers = new FakeTimers()
    let failedA = false
    let attemptsA = 0
    const { intake, projections } = createIntake({
      timers,
      apply: (observation) => {
        if (observation.eventId === 'evt-a') {
          attemptsA += 1
          if (!failedA) {
            failedA = true
            return { status: 'retry', reason: 'lock busy' }
          }
        }
        return { status: 'applied' }
      },
    })
    await intake.submit({ eventId: 'evt-a', scopeId: 'scope-a' })
    await intake.submit({ eventId: 'evt-b', scopeId: 'scope-a' })
    await timers.advance(0)
    expect(attemptsA).toBe(1)
    expect(projections.isPoisoned('ws', 'evt-a')).toBe(true)
    expect(projections.isPoisoned('ws', 'evt-b')).toBe(false)
    expect(intake.inspect('evt-b')).toBeUndefined()
    expect(intake.checkProtected('scope-a')).toEqual({
      allowed: false,
      reason: 'owner_intake_pending',
      eventIds: ['evt-a'],
      retryable: true,
    })
    expect(intake.checkProtected('scope-b')).toEqual({ allowed: true })

    await timers.advance(49)
    expect(attemptsA).toBe(1)
    await timers.advance(1)
    expect(attemptsA).toBe(2)
    expect(projections.isPoisoned('ws', 'evt-a')).toBe(false)
    expect(intake.checkProtected('scope-a')).toEqual({ allowed: true })
    await intake.dispose()
  })

  it('resolves poison only for the settled event scope while other events stay poisoned', async () => {
    const timers = new FakeTimers()
    const failing = new Set(['evt-a1', 'evt-a2', 'evt-b1'])
    const { intake, projections } = createIntake({
      timers,
      apply: (observation) =>
        failing.has(observation.eventId)
          ? { status: 'retry', reason: 'busy' }
          : { status: 'applied' },
    })
    await intake.submit({ eventId: 'evt-a1', scopeId: 'scope-a' })
    await intake.submit({ eventId: 'evt-a2', scopeId: 'scope-a' })
    await intake.submit({ eventId: 'evt-b1', scopeId: 'scope-b' })
    await timers.advance(0)
    expect(projections.snapshot('ws', { poisonedEventIds: 16 }).poisonedEventIds).toEqual([
      'evt-a1',
      'evt-a2',
      'evt-b1',
    ])
    expect(intake.checkProtected('scope-a')).toEqual({
      allowed: false,
      reason: 'owner_intake_pending',
      eventIds: ['evt-a1', 'evt-a2'],
      retryable: true,
    })
    expect(intake.checkProtected('scope-b')).toEqual({
      allowed: false,
      reason: 'owner_intake_pending',
      eventIds: ['evt-b1'],
      retryable: true,
    })
    expect(intake.checkProtected('scope-c')).toEqual({ allowed: true })

    failing.delete('evt-a1')
    await timers.advance(50)
    expect(projections.snapshot('ws', { poisonedEventIds: 16 }).poisonedEventIds).toEqual([
      'evt-a2',
      'evt-b1',
    ])
    expect(intake.checkProtected('scope-a')).toEqual({
      allowed: false,
      reason: 'owner_intake_pending',
      eventIds: ['evt-a2'],
      retryable: true,
    })
    expect(intake.checkProtected('scope-b')).toEqual({
      allowed: false,
      reason: 'owner_intake_pending',
      eventIds: ['evt-b1'],
      retryable: true,
    })

    failing.delete('evt-b1')
    await timers.advance(100)
    expect(intake.checkProtected('scope-b')).toEqual({ allowed: true })
    expect(intake.checkProtected('scope-a')).toMatchObject({
      allowed: false,
      eventIds: ['evt-a2'],
    })
    expect(projections.isPoisoned('ws', 'evt-b1')).toBe(false)
    expect(projections.isPoisoned('ws', 'evt-a2')).toBe(true)

    failing.delete('evt-a2')
    await timers.advance(200)
    expect(intake.checkProtected('scope-a')).toEqual({ allowed: true })
    expect(projections.poisonCount('ws')).toBe(0)
    expect(intake.records()).toEqual([])
    await intake.dispose()
  })

  it('marks invalid evidence unresolved without retrying and keeps other scopes allowed', async () => {
    const timers = new FakeTimers()
    const storage = new MemoryStorage()
    const calls: string[] = []
    const { intake, projections } = createIntake({
      timers,
      storage,
      apply: (observation) => {
        calls.push(observation.eventId)
        if (observation.eventId === 'evt-invalid') {
          return {
            status: 'unresolved',
            reason: 'invalid owner evidence: repository mismatch',
          }
        }
        return { status: 'applied' }
      },
    })
    await intake.submit({ eventId: 'evt-invalid', scopeId: 'scope-a' })
    await intake.submit({ eventId: 'evt-ok', scopeId: 'scope-b' })
    await timers.advance(0)
    expect(calls.sort()).toEqual(['evt-invalid', 'evt-ok'])
    expect(intake.inspect('evt-invalid')).toMatchObject({
      status: 'unresolved',
      attempts: 0,
      lastError: 'invalid owner evidence: repository mismatch',
    })
    expect(projections.isPoisoned('ws', 'evt-invalid')).toBe(true)
    expect(projections.isPoisoned('ws', 'evt-ok')).toBe(false)
    expect(intake.checkProtected('scope-a')).toEqual({
      allowed: false,
      reason: 'owner_intake_unresolved',
      eventIds: ['evt-invalid'],
      retryable: false,
    })
    expect(intake.checkProtected('scope-b')).toEqual({ allowed: true })
    expect(timers.pendingDelays()).toEqual([])
    expect(storage.records).toEqual([
      {
        eventId: 'evt-invalid',
        scopeId: 'scope-a',
        status: 'unresolved',
        attempts: 0,
        nextAttemptAt: 0,
        lastError: 'invalid owner evidence: repository mismatch',
      },
    ])

    await timers.advance(60_000)
    expect(calls.filter((id) => id === 'evt-invalid')).toHaveLength(1)
    expect(await intake.submit({ eventId: 'evt-invalid', scopeId: 'scope-a' })).toMatchObject({
      ok: true,
      duplicate: true,
      status: 'unresolved',
    })
    expect(calls.filter((id) => id === 'evt-invalid')).toHaveLength(1)
    await intake.dispose()
  })

  it('persists retry state, poisons, and unresolved evidence across a restart and clears only on success', async () => {
    const timers = new FakeTimers()
    const storage = new MemoryStorage()
    const projections = new ProjectionStore()
    const firstCalls: string[] = []
    const first = createIntake({
      timers,
      storage,
      projections,
      apply: (observation) => {
        firstCalls.push(observation.eventId)
        if (observation.eventId === 'evt-b') {
          return { status: 'unresolved', reason: 'invalid owner evidence' }
        }
        return { status: 'retry', reason: 'execution lock timeout' }
      },
    }).intake
    await first.submit({ eventId: 'evt-a', scopeId: 'scope-a' })
    await first.submit({ eventId: 'evt-b', scopeId: 'scope-b' })
    await timers.advance(0)
    expect(firstCalls.sort()).toEqual(['evt-a', 'evt-b'])
    expect(first.inspect('evt-a')).toMatchObject({
      status: 'pending',
      attempts: 1,
      nextAttemptAt: 50,
    })
    expect(storage.records).toContainEqual({
      eventId: 'evt-a',
      scopeId: 'scope-a',
      status: 'pending',
      attempts: 1,
      nextAttemptAt: 50,
      lastError: 'execution lock timeout',
    })
    await timers.advance(10)
    await first.dispose()
    expect(timers.pendingDelays()).toEqual([])
    await timers.advance(10)
    expect(firstCalls).toHaveLength(2)

    const secondCalls: string[] = []
    const secondProjections = new ProjectionStore()
    const restarted = createIntake({
      timers,
      storage,
      projections: secondProjections,
      apply: (observation) => {
        secondCalls.push(observation.eventId)
        return { status: 'applied' }
      },
    }).intake
    await restarted.start()
    expect(secondCalls).toEqual([])
    expect(secondProjections.isPoisoned('ws', 'evt-a')).toBe(true)
    expect(secondProjections.isPoisoned('ws', 'evt-b')).toBe(true)
    expect(restarted.checkProtected('scope-a')).toEqual({
      allowed: false,
      reason: 'owner_intake_pending',
      eventIds: ['evt-a'],
      retryable: true,
    })
    expect(restarted.checkProtected('scope-b')).toEqual({
      allowed: false,
      reason: 'owner_intake_unresolved',
      eventIds: ['evt-b'],
      retryable: false,
    })
    expect(restarted.checkProtected('scope-c')).toEqual({ allowed: true })
    expect(restarted.inspect('evt-a')).toMatchObject({ attempts: 1, nextAttemptAt: 50 })

    await timers.advance(29)
    expect(secondCalls).toEqual([])
    await timers.advance(1)
    expect(secondCalls).toEqual(['evt-a'])
    expect(secondProjections.isPoisoned('ws', 'evt-a')).toBe(false)
    expect(secondProjections.isPoisoned('ws', 'evt-b')).toBe(true)
    expect(restarted.checkProtected('scope-a')).toEqual({ allowed: true })
    expect(restarted.checkProtected('scope-b')).toEqual({
      allowed: false,
      reason: 'owner_intake_unresolved',
      eventIds: ['evt-b'],
      retryable: false,
    })
    expect(storage.records).toEqual([
      {
        eventId: 'evt-b',
        scopeId: 'scope-b',
        status: 'unresolved',
        attempts: 0,
        nextAttemptAt: 0,
        lastError: 'invalid owner evidence',
      },
    ])
    await timers.advance(60_000)
    expect(secondCalls).toEqual(['evt-a'])
    await restarted.dispose()
  })

  it('bounds the retry queue and fails closed until the refused event is accepted and settles', async () => {
    const timers = new FakeTimers()
    const storage = new MemoryStorage()
    const applied: string[] = []
    const { intake, projections } = createIntake({
      timers,
      storage,
      maxEntries: 2,
      apply: (observation) => {
        applied.push(observation.eventId)
        return { status: 'applied' }
      },
    })
    await intake.submit({ eventId: 'evt-1', scopeId: 'scope-a' })
    await intake.submit({ eventId: 'evt-2', scopeId: 'scope-b' })
    expect(intake.records()).toHaveLength(2)
    expect(storage.records).toHaveLength(2)
    expect(await intake.submit({ eventId: 'evt-1', scopeId: 'scope-a' })).toMatchObject({
      ok: true,
      duplicate: true,
    })

    expect(await intake.submit({ eventId: 'evt-3', scopeId: 'scope-c' })).toEqual({
      ok: false,
      reason: 'retry_queue_full',
      retryable: true,
    })
    expect(intake.records()).toHaveLength(2)
    expect(storage.records).toHaveLength(2)
    expect(projections.isPoisoned('ws', 'evt-3')).toBe(true)
    expect(intake.checkProtected('scope-a')).toEqual({
      allowed: false,
      reason: 'owner_intake_unavailable',
      eventIds: ['evt-3'],
      retryable: true,
    })
    expect(intake.checkProtected('scope-d')).toEqual({
      allowed: false,
      reason: 'owner_intake_unavailable',
      eventIds: ['evt-3'],
      retryable: true,
    })

    await timers.advance(0)
    expect(applied.sort()).toEqual(['evt-1', 'evt-2'])
    expect(intake.records()).toEqual([])
    expect(intake.checkProtected('scope-a')).toEqual({
      allowed: false,
      reason: 'owner_intake_unavailable',
      eventIds: ['evt-3'],
      retryable: true,
    })

    expect(await intake.submit({ eventId: 'evt-3', scopeId: 'scope-c' })).toMatchObject({
      ok: true,
      duplicate: false,
      status: 'pending',
    })
    await timers.advance(0)
    expect(applied).toContain('evt-3')
    expect(projections.poisonCount('ws')).toBe(0)
    expect(intake.checkProtected('scope-a')).toEqual({ allowed: true })
    expect(intake.checkProtected('scope-d')).toEqual({ allowed: true })
    await intake.dispose()
  })

  it('keeps the event poisoned and defers work when durable storage temporarily fails', async () => {
    const timers = new FakeTimers()
    const storage = new FlakyStorage(1)
    let attempts = 0
    const { intake, projections } = createIntake({
      timers,
      storage,
      random: () => 1,
      apply: () => {
        attempts += 1
        return attempts === 1
          ? { status: 'retry', reason: 'lock still busy' }
          : { status: 'applied' }
      },
    })
    expect(await intake.submit({ eventId: 'evt-retry', scopeId: 'scope-a' })).toEqual({
      ok: true,
      duplicate: false,
      status: 'pending',
      durable: false,
    })
    expect(intake.inspect('evt-retry')).toMatchObject({ status: 'pending', durable: false })
    expect(projections.isPoisoned('ws', 'evt-retry')).toBe(true)
    expect(intake.checkProtected('scope-a')).toMatchObject({
      allowed: false,
      reason: 'owner_intake_pending',
      retryable: true,
    })
    expect(timers.pendingDelays()).toEqual([100])
    await timers.advance(99)
    expect(attempts).toBe(0)
    await timers.advance(1)
    expect(attempts).toBe(1)
    expect(intake.inspect('evt-retry')).toMatchObject({
      status: 'pending',
      attempts: 1,
      durable: true,
    })
    expect(storage.records).toEqual([
      {
        eventId: 'evt-retry',
        scopeId: 'scope-a',
        status: 'pending',
        attempts: 1,
        nextAttemptAt: 200,
        lastError: 'lock still busy',
      },
    ])
    expect(intake.checkProtected('scope-a')).toMatchObject({
      allowed: false,
      reason: 'owner_intake_pending',
      retryable: true,
    })
    await timers.advance(99)
    expect(attempts).toBe(1)
    await timers.advance(1)
    expect(attempts).toBe(2)
    expect(projections.isPoisoned('ws', 'evt-retry')).toBe(false)
    expect(intake.checkProtected('scope-a')).toEqual({ allowed: true })
    expect(storage.records).toEqual([])
    await intake.dispose()
  })

  it('fails closed for protected checks until saved state finishes loading', async () => {
    const timers = new FakeTimers()
    const projections = new ProjectionStore()
    let resolveLoad: ((records: readonly StoredOwnerIntakeRecord[]) => void) | undefined
    const storage: OwnerIntakeStorage = {
      load: () =>
        new Promise<readonly StoredOwnerIntakeRecord[]>((resolve) => {
          resolveLoad = resolve
        }),
      save: () => undefined,
    }
    const { intake } = createIntake({
      timers,
      projections,
      storage,
      apply: () => ({ status: 'applied' }),
    })
    expect(intake.checkProtected('scope-a')).toEqual({
      allowed: false,
      reason: 'owner_intake_unavailable',
      eventIds: [],
      retryable: true,
    })
    const starting = intake.start()
    expect(intake.checkProtected('scope-a')).toEqual({
      allowed: false,
      reason: 'owner_intake_unavailable',
      eventIds: [],
      retryable: true,
    })
    expect(intake.checkProtected('scope-b')).toEqual({
      allowed: false,
      reason: 'owner_intake_unavailable',
      eventIds: [],
      retryable: true,
    })
    if (resolveLoad === undefined) throw new Error('load was not requested')
    resolveLoad([
      {
        eventId: 'evt-loaded',
        scopeId: 'scope-a',
        status: 'pending',
        attempts: 2,
        nextAttemptAt: 500,
        lastError: 'busy',
      },
    ])
    await starting
    expect(projections.isPoisoned('ws', 'evt-loaded')).toBe(true)
    expect(intake.checkProtected('scope-a')).toEqual({
      allowed: false,
      reason: 'owner_intake_pending',
      eventIds: ['evt-loaded'],
      retryable: true,
    })
    expect(intake.checkProtected('scope-b')).toEqual({ allowed: true })
    await timers.advance(500)
    expect(projections.isPoisoned('ws', 'evt-loaded')).toBe(false)
    expect(intake.checkProtected('scope-a')).toEqual({ allowed: true })

    const plain = createIntake({
      timers,
      projections: new ProjectionStore(),
      apply: () => ({ status: 'applied' }),
    }).intake
    expect(plain.checkProtected('scope-a')).toEqual({
      allowed: false,
      reason: 'owner_intake_unavailable',
      eventIds: [],
      retryable: true,
    })
    await plain.start()
    expect(plain.checkProtected('scope-a')).toEqual({ allowed: true })
    await plain.dispose()
    await intake.dispose()
  })

  it('reports durable truthfully on duplicate submit after a failed initial save and retries persistence', async () => {
    const timers = new FakeTimers()
    const storage = new FlakyStorage(2)
    let attempts = 0
    const { intake, projections } = createIntake({
      timers,
      storage,
      random: () => 1,
      apply: () => {
        attempts += 1
        return { status: 'applied' }
      },
    })
    expect(await intake.submit({ eventId: 'evt-a', scopeId: 'scope-a' })).toEqual({
      ok: true,
      duplicate: false,
      status: 'pending',
      durable: false,
    })
    expect(intake.inspect('evt-a')).toMatchObject({ status: 'pending', durable: false })
    expect(storage.saves).toBe(1)
    expect(attempts).toBe(0)
    expect(timers.pendingDelays()).toEqual([100])

    expect(await intake.submit({ eventId: 'evt-a', scopeId: 'scope-a' })).toEqual({
      ok: true,
      duplicate: true,
      status: 'pending',
      durable: false,
    })
    expect(storage.saves).toBe(2)
    expect(intake.inspect('evt-a')).toMatchObject({ durable: false })
    expect(attempts).toBe(0)
    expect(timers.pendingDelays()).toEqual([100])

    expect(await intake.submit({ eventId: 'evt-a', scopeId: 'scope-a' })).toEqual({
      ok: true,
      duplicate: true,
      status: 'pending',
      durable: true,
    })
    expect(storage.saves).toBe(3)
    expect(storage.records).toEqual([
      {
        eventId: 'evt-a',
        scopeId: 'scope-a',
        status: 'pending',
        attempts: 0,
        nextAttemptAt: 0,
      },
    ])
    expect(intake.inspect('evt-a')).toMatchObject({ durable: true })
    expect(attempts).toBe(0)
    expect(timers.pendingDelays()).toEqual([0])

    await timers.advance(0)
    expect(attempts).toBe(1)
    expect(projections.isPoisoned('ws', 'evt-a')).toBe(false)
    expect(storage.records).toEqual([])
    expect(timers.pendingDelays()).toEqual([])
    expect(await intake.submit({ eventId: 'evt-a', scopeId: 'scope-a' })).toEqual({
      ok: true,
      duplicate: true,
      status: 'applied',
      durable: true,
    })
    expect(attempts).toBe(1)
    await intake.dispose()
  })

  it('fails closed globally when durable retry state is unreadable', async () => {
    const timers = new FakeTimers()
    const projections = new ProjectionStore()
    const storage: OwnerIntakeStorage = {
      load: () => [
        {
          eventId: '',
          scopeId: 'scope-a',
          status: 'pending',
          attempts: 0,
          nextAttemptAt: 0,
        },
      ],
      save: () => undefined,
    }
    const { intake } = createIntake({
      timers,
      projections,
      storage,
      apply: () => ({ status: 'applied' }),
    })
    await intake.start()
    expect(projections.isPoisoned('ws', 'owner-intake-unavailable')).toBe(true)
    expect(intake.checkProtected('scope-a')).toEqual({
      allowed: false,
      reason: 'owner_intake_unavailable',
      eventIds: [],
      retryable: true,
    })
    expect(await intake.submit({ eventId: 'evt-x', scopeId: 'scope-a' })).toEqual({
      ok: false,
      reason: 'owner_intake_unavailable',
      retryable: true,
    })
    await intake.dispose()
  })

  it('reclassifies the exact legacy unsupported-prose record as nonblocking and keeps other invalid evidence unresolved', async () => {
    const timers = new FakeTimers()
    const projections = new ProjectionStore()
    const storage = new PayloadMemoryStorage([
      {
        eventId: 'evt-legacy-prose',
        scopeId: 'scope-prose',
        status: 'unresolved',
        attempts: 0,
        nextAttemptAt: 0,
        lastError: UNSUPPORTED_OWNER_TEXT_MESSAGE,
      },
      {
        eventId: 'evt-invalid',
        scopeId: 'scope-invalid',
        status: 'unresolved',
        attempts: 0,
        nextAttemptAt: 0,
        lastError: 'invalid owner evidence: repository mismatch',
      },
    ])
    storage.remember('evt-legacy-prose', { eventId: 'evt-legacy-prose' })
    storage.remember('evt-invalid', { eventId: 'evt-invalid' })
    const { intake } = createIntake({
      timers,
      projections,
      storage,
      apply: () => ({ status: 'applied' }),
    })
    await intake.start()
    expect(storage.forgotten).toContain('evt-legacy-prose')
    expect(intake.inspect('evt-legacy-prose')).toBeUndefined()
    expect(projections.isPoisoned('ws', 'evt-legacy-prose')).toBe(false)
    expect(intake.checkProtected('scope-prose')).toEqual({ allowed: true })
    expect(intake.inspect('evt-invalid')).toMatchObject({
      status: 'unresolved',
      lastError: 'invalid owner evidence: repository mismatch',
    })
    expect(intake.checkProtected('scope-invalid')).toEqual({
      allowed: false,
      reason: 'owner_intake_unresolved',
      eventIds: ['evt-invalid'],
      retryable: false,
    })
    expect(storage.records).toEqual([
      {
        eventId: 'evt-invalid',
        scopeId: 'scope-invalid',
        status: 'unresolved',
        attempts: 0,
        nextAttemptAt: 0,
        lastError: 'invalid owner evidence: repository mismatch',
      },
    ])
    expect(await intake.submit({ eventId: 'evt-legacy-prose', scopeId: 'scope-prose' })).toEqual({
      ok: true,
      duplicate: true,
      status: 'applied',
      durable: true,
    })
    await intake.dispose()

    const liveTimers = new FakeTimers()
    const liveStorage = new PayloadMemoryStorage()
    liveStorage.remember('evt-live-prose', { eventId: 'evt-live-prose' })
    liveStorage.remember('evt-live-invalid', { eventId: 'evt-live-invalid' })
    const liveProjections = new ProjectionStore()
    const live = createIntake({
      timers: liveTimers,
      projections: liveProjections,
      storage: liveStorage,
      apply: (observation) =>
        observation.eventId === 'evt-live-prose'
          ? { status: 'unresolved', reason: UNSUPPORTED_OWNER_TEXT_MESSAGE }
          : { status: 'unresolved', reason: 'invalid owner evidence: repository mismatch' },
    })
    await live.intake.submit({ eventId: 'evt-live-prose', scopeId: 'scope-prose' })
    await live.intake.submit({ eventId: 'evt-live-invalid', scopeId: 'scope-invalid' })
    await liveTimers.advance(0)
    expect(liveStorage.forgotten).toContain('evt-live-prose')
    expect(live.intake.inspect('evt-live-prose')).toBeUndefined()
    expect(liveProjections.isPoisoned('ws', 'evt-live-prose')).toBe(false)
    expect(live.intake.checkProtected('scope-prose')).toEqual({ allowed: true })
    expect(live.intake.inspect('evt-live-invalid')).toMatchObject({
      status: 'unresolved',
      lastError: 'invalid owner evidence: repository mismatch',
    })
    expect(live.intake.checkProtected('scope-invalid')).toMatchObject({
      allowed: false,
      reason: 'owner_intake_unresolved',
      retryable: false,
    })
    await live.intake.dispose()
  })

  it('retries a busy ownership load in the background while queueing new events with truthful durability', async () => {
    const timers = new FakeTimers()
    const projections = new ProjectionStore()
    const storage = new BusyLoadStorage([
      {
        eventId: 'evt-old',
        scopeId: 'scope-old',
        status: 'pending',
        attempts: 0,
        nextAttemptAt: 0,
      },
    ])
    const applied: string[] = []
    const { intake } = createIntake({
      timers,
      projections,
      storage,
      random: () => 0,
      apply: (observation) => {
        applied.push(observation.eventId)
        return { status: 'applied' }
      },
    })

    await intake.start()
    expect(storage.loadFailures).toBe(1)
    expect(projections.isPoisoned('ws', 'owner-intake-unavailable')).toBe(false)
    expect(intake.checkProtected('scope-old')).toEqual({
      allowed: false,
      reason: 'owner_intake_unavailable',
      eventIds: [],
      retryable: true,
    })
    expect(await intake.submit({ eventId: 'evt-new', scopeId: 'scope-new' })).toEqual({
      ok: true,
      duplicate: false,
      status: 'pending',
      durable: false,
    })
    expect(intake.inspect('evt-new')).toMatchObject({ status: 'pending', durable: false })
    expect(intake.checkProtected('scope-new')).toEqual({
      allowed: false,
      reason: 'owner_intake_unavailable',
      eventIds: [],
      retryable: true,
    })
    expect(storage.saves).toBe(0)
    expect(applied).toEqual([])
    expect(timers.pendingDelays()).toEqual([50])
    expect(await intake.submit({ eventId: 'evt-new', scopeId: 'scope-new' })).toEqual({
      ok: true,
      duplicate: true,
      status: 'pending',
      durable: false,
    })
    expect(storage.saves).toBe(0)

    storage.available = true
    await timers.advance(50)
    expect(storage.loadFailures).toBe(1)
    expect(storage.saves).toBeGreaterThanOrEqual(2)
    expect(applied.sort()).toEqual(['evt-new', 'evt-old'])
    expect(intake.records()).toEqual([])
    expect(storage.records).toEqual([])
    expect(intake.checkProtected('scope-new')).toEqual({ allowed: true })
    expect(intake.checkProtected('scope-old')).toEqual({ allowed: true })
    await intake.dispose()
  })

  it('fails closed without retrying when load reports a non-retryable integrity error', async () => {
    const timers = new FakeTimers()
    const projections = new ProjectionStore()
    let loads = 0
    const storage: OwnerIntakeStorage = {
      load: () => {
        loads += 1
        throw new Error('owner-intake state failed integrity validation')
      },
      save: () => undefined,
    }
    const { intake } = createIntake({
      timers,
      projections,
      storage,
      apply: () => ({ status: 'applied' }),
    })
    await intake.start()
    expect(loads).toBe(1)
    expect(timers.pendingDelays()).toEqual([])
    expect(projections.isPoisoned('ws', 'owner-intake-unavailable')).toBe(true)
    expect(intake.checkProtected('scope-a')).toEqual({
      allowed: false,
      reason: 'owner_intake_unavailable',
      eventIds: [],
      retryable: true,
    })
    expect(await intake.submit({ eventId: 'evt-a', scopeId: 'scope-a' })).toEqual({
      ok: false,
      reason: 'owner_intake_unavailable',
      retryable: true,
    })
    await timers.advance(60_000)
    expect(loads).toBe(1)
    await intake.dispose()
  })

  it('keeps a durable unresolved record over a local duplicate after ownership change and blocks both scopes', async () => {
    const timers = new FakeTimers()
    const projections = new ProjectionStore()
    const durableRecord: StoredOwnerIntakeRecord = {
      eventId: 'evt-dup',
      scopeId: 'scope-disk',
      status: 'unresolved',
      attempts: 2,
      nextAttemptAt: 0,
      lastError: 'invalid owner evidence: repository mismatch',
    }
    const storage = new BusyLoadStorage([durableRecord])
    const applied: string[] = []
    const { intake } = createIntake({
      timers,
      projections,
      storage,
      random: () => 0,
      apply: (observation) => {
        applied.push(observation.eventId)
        return { status: 'applied' }
      },
    })
    await intake.start()
    expect(await intake.submit({ eventId: 'evt-dup', scopeId: 'scope-local' })).toEqual({
      ok: true,
      duplicate: false,
      status: 'pending',
      durable: false,
    })
    storage.available = true
    await timers.advance(50)
    expect(applied).toEqual([])
    expect(intake.inspect('evt-dup')).toEqual({
      eventId: 'evt-dup',
      scopeId: 'scope-disk',
      status: 'unresolved',
      attempts: 2,
      nextAttemptAt: 0,
      durable: true,
      lastError: 'invalid owner evidence: repository mismatch',
      conflictScopes: ['scope-local'],
    })
    const blocked = {
      allowed: false,
      reason: 'owner_intake_unresolved',
      eventIds: ['evt-dup'],
      retryable: false,
    }
    expect(intake.checkProtected('scope-disk')).toEqual(blocked)
    expect(intake.checkProtected('scope-local')).toEqual(blocked)
    expect(intake.checkProtected('scope-other')).toEqual({ allowed: true })
    expect(storage.records).toEqual([{ ...durableRecord, conflictScopes: ['scope-local'] }])
    expect(await intake.submit({ eventId: 'evt-dup', scopeId: 'scope-local' })).toEqual({
      ok: true,
      duplicate: true,
      status: 'unresolved',
      durable: true,
    })
    expect(await intake.submit({ eventId: 'evt-dup', scopeId: 'scope-other' })).toEqual({
      ok: false,
      reason: 'invalid_observation',
      retryable: false,
    })
    await intake.dispose()

    const restartTimers = new FakeTimers()
    const restartProjections = new ProjectionStore()
    const restarted = createIntake({
      timers: restartTimers,
      projections: restartProjections,
      storage: new MemoryStorage(storage.records),
      apply: () => ({ status: 'applied' }),
    })
    await restarted.intake.start()
    expect(restarted.intake.inspect('evt-dup')).toMatchObject({
      scopeId: 'scope-disk',
      status: 'unresolved',
      attempts: 2,
      lastError: 'invalid owner evidence: repository mismatch',
      durable: true,
      conflictScopes: ['scope-local'],
    })
    expect(restarted.intake.checkProtected('scope-disk')).toEqual(blocked)
    expect(restarted.intake.checkProtected('scope-local')).toEqual(blocked)
    await restarted.intake.dispose()
  })

  it('keeps durable pending retry state and fails a cross-scope duplicate closed as unresolved', async () => {
    const timers = new FakeTimers()
    const storage = new BusyLoadStorage([
      {
        eventId: 'evt-same',
        scopeId: 'scope-a',
        status: 'pending',
        attempts: 3,
        nextAttemptAt: 900,
        lastError: 'execution-state lock timeout',
      },
      {
        eventId: 'evt-cross',
        scopeId: 'scope-b',
        status: 'pending',
        attempts: 1,
        nextAttemptAt: 0,
        lastError: 'execution-state lock timeout',
      },
    ])
    const applied: string[] = []
    const { intake } = createIntake({
      timers,
      storage,
      random: () => 0,
      apply: (observation) => {
        applied.push(observation.eventId)
        return { status: 'retry', reason: 'still busy' }
      },
    })
    await intake.start()
    expect(await intake.submit({ eventId: 'evt-same', scopeId: 'scope-a' })).toMatchObject({
      ok: true,
      duplicate: false,
      durable: false,
    })
    expect(await intake.submit({ eventId: 'evt-cross', scopeId: 'scope-c' })).toMatchObject({
      ok: true,
      duplicate: false,
      durable: false,
    })
    storage.available = true
    await timers.advance(50)
    expect(applied).toEqual([])
    expect(intake.inspect('evt-same')).toMatchObject({
      scopeId: 'scope-a',
      status: 'pending',
      attempts: 3,
      nextAttemptAt: 900,
      lastError: 'execution-state lock timeout',
      durable: true,
    })
    expect(intake.inspect('evt-cross')).toMatchObject({
      scopeId: 'scope-b',
      status: 'unresolved',
      attempts: 1,
      lastError: 'owner-intake conflicting duplicate observation scope',
      durable: true,
      conflictScopes: ['scope-c'],
    })
    expect(intake.checkProtected('scope-a')).toEqual({
      allowed: false,
      reason: 'owner_intake_pending',
      eventIds: ['evt-same'],
      retryable: true,
    })
    expect(intake.checkProtected('scope-b')).toEqual({
      allowed: false,
      reason: 'owner_intake_unresolved',
      eventIds: ['evt-cross'],
      retryable: false,
    })
    expect(intake.checkProtected('scope-c')).toEqual({
      allowed: false,
      reason: 'owner_intake_unresolved',
      eventIds: ['evt-cross'],
      retryable: false,
    })
    expect(storage.records).toEqual([
      {
        eventId: 'evt-cross',
        scopeId: 'scope-b',
        status: 'unresolved',
        attempts: 1,
        nextAttemptAt: 0,
        lastError: 'owner-intake conflicting duplicate observation scope',
        conflictScopes: ['scope-c'],
      },
      {
        eventId: 'evt-same',
        scopeId: 'scope-a',
        status: 'pending',
        attempts: 3,
        nextAttemptAt: 900,
        lastError: 'execution-state lock timeout',
      },
    ])
    await intake.dispose()
  })

  it('reserves capacity and blocks the scope synchronously during a delayed incoming write, then restarts with bounded state', async () => {
    const timers = new FakeTimers()
    const storage = new DelayedIncomingStorage()
    const projections = new ProjectionStore()
    const applied: string[] = []
    const { intake } = createIntake({
      timers,
      projections,
      storage,
      maxEntries: 2,
      apply: (observation) => {
        applied.push(observation.eventId)
        return { status: 'applied' }
      },
    })
    await intake.start()
    const first = intake.submit({ eventId: 'evt-1', scopeId: 'scope-a' })
    const second = intake.submit({ eventId: 'evt-2', scopeId: 'scope-b' })
    expect(storage.enqueueCalls).toEqual(['evt-1', 'evt-2'])
    expect(intake.checkProtected('scope-a')).toEqual({
      allowed: false,
      reason: 'owner_intake_pending',
      eventIds: ['evt-1'],
      retryable: true,
    })
    expect(intake.checkProtected('scope-b')).toEqual({
      allowed: false,
      reason: 'owner_intake_pending',
      eventIds: ['evt-2'],
      retryable: true,
    })
    const overflow = intake.submit({ eventId: 'evt-3', scopeId: 'scope-c' })
    expect(await overflow).toEqual({
      ok: false,
      reason: 'retry_queue_full',
      retryable: true,
    })
    expect(projections.isPoisoned('ws', 'evt-3')).toBe(true)
    storage.releaseIncoming()
    expect(await first).toEqual({
      ok: true,
      duplicate: false,
      status: 'pending',
      durable: true,
    })
    expect(await second).toEqual({
      ok: true,
      duplicate: false,
      status: 'pending',
      durable: true,
    })
    expect(intake.records().map((record) => record.eventId)).toEqual(['evt-1', 'evt-2'])
    expect(storage.records).toHaveLength(2)
    expect(applied).toEqual([])
    await intake.dispose()

    const restarted = createIntake({
      timers: new FakeTimers(),
      projections: new ProjectionStore(),
      storage: new MemoryStorage(storage.records),
      maxEntries: 2,
      apply: () => ({ status: 'applied' }),
    })
    await restarted.intake.start()
    expect(
      restarted.intake
        .records()
        .map((record) => record.eventId)
        .sort(),
    ).toEqual(['evt-1', 'evt-2'])
    expect(restarted.intake.checkProtected('scope-a')).toMatchObject({
      allowed: false,
      reason: 'owner_intake_pending',
      eventIds: ['evt-1'],
    })
    await restarted.intake.dispose()
  })

  it('reports a deferred evicted event durable only after its outbox write is confirmed', async () => {
    const timers = new FakeTimers()
    const storage = new RetryThenOutboxStorage()
    storage.records = [
      {
        eventId: 'evt-disk-1',
        scopeId: 'scope-disk-1',
        status: 'pending',
        attempts: 0,
        nextAttemptAt: 100_000,
      },
      {
        eventId: 'evt-disk-2',
        scopeId: 'scope-disk-2',
        status: 'pending',
        attempts: 0,
        nextAttemptAt: 100_000,
      },
    ]
    const randoms = [0.5, 1]
    const { intake, projections } = createIntake({
      timers,
      storage,
      maxEntries: 2,
      random: () => randoms.shift() ?? 0,
      apply: () => ({ status: 'retry', reason: 'hold' }),
    })
    await intake.start()
    expect(await intake.submit({ eventId: 'evt-local', scopeId: 'scope-local' })).toEqual({
      ok: true,
      duplicate: false,
      status: 'pending',
      durable: false,
    })
    expect(timers.pendingDelays()).toEqual([75, 100])
    storage.available = true
    await timers.advance(75)
    expect(intake.records().map((record) => record.eventId)).toEqual(['evt-disk-1', 'evt-disk-2'])
    expect(intake.inspect('evt-local')).toBeUndefined()
    expect(projections.isPoisoned('ws', 'evt-local')).toBe(true)
    expect(intake.checkProtected('scope-local')).toEqual({
      allowed: false,
      reason: 'owner_intake_pending',
      eventIds: ['evt-local'],
      retryable: true,
    })
    expect(await intake.submit({ eventId: 'evt-local', scopeId: 'scope-local' })).toEqual({
      ok: true,
      duplicate: true,
      status: 'pending',
      durable: false,
    })
    expect(storage.outbox).toEqual([])

    await timers.advance(25)
    expect(storage.outbox.map((entry) => entry.eventId)).toEqual(['evt-local'])
    expect(await intake.submit({ eventId: 'evt-local', scopeId: 'scope-local' })).toEqual({
      ok: true,
      duplicate: true,
      status: 'pending',
      durable: true,
    })
    await intake.dispose()
  })
})
