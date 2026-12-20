import { describe, expect, it } from 'vitest'
import { PRIORITY, type RuntimePriority } from '../../src/host/runtime/contracts.ts'
import {
  RuntimeScheduler,
  runChunked,
  type SchedulerSubmitResult,
} from '../../src/host/runtime/scheduler.ts'

interface Deferred<T = void> {
  readonly promise: Promise<T>
  readonly resolve: (value: T | PromiseLike<T>) => void
  readonly reject: (reason?: unknown) => void
}

function deferred<T = void>(): Deferred<T> {
  let resolve: (value: T | PromiseLike<T>) => void = () => {}
  let reject: (reason?: unknown) => void = () => {}
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

function accepted<T>(result: SchedulerSubmitResult<T>) {
  if (!result.ok) throw new Error(`expected accepted submission, got ${result.reason}`)
  return result
}

const flush = (): Promise<void> => new Promise<void>((resolve) => setImmediate(resolve))

describe('RuntimeScheduler', () => {
  it('dispatches P0 through P4 in strict priority order when capacity frees', async () => {
    const scheduler = new RuntimeScheduler({ maxHeavy: 1 })
    const blockerGate = deferred()
    const blocker = accepted(
      scheduler.submit({
        id: 'blocker',
        priority: PRIORITY.reconciliationOrRetention,
        workspaceId: 'blocker',
        run: async () => {
          await blockerGate.promise
        },
      }),
    )
    const cases = [
      { id: 'p4', priority: PRIORITY.reconciliationOrRetention },
      { id: 'p2', priority: PRIORITY.admissionOrPublish },
      { id: 'p0', priority: PRIORITY.requiredEvent },
      { id: 'p3', priority: PRIORITY.snapshotOrDigest },
      { id: 'p1', priority: PRIORITY.gateOrCancel },
    ] as const
    const gates = new Map<string, Deferred>()
    const order: string[] = []
    const promises = [blocker.promise]
    for (const entry of cases) {
      const gate = deferred()
      gates.set(entry.id, gate)
      const result = accepted(
        scheduler.submit({
          id: entry.id,
          priority: entry.priority,
          workspaceId: `workspace-${entry.id}`,
          run: async () => {
            order.push(entry.id)
            await gate.promise
          },
        }),
      )
      promises.push(result.promise)
    }
    expect(order).toEqual([])
    expect(scheduler.stats().queued).toBe(5)

    blockerGate.resolve()
    const expected = ['p0', 'p1', 'p2', 'p3', 'p4']
    for (const [index, id] of expected.entries()) {
      await flush()
      expect(order).toEqual(expected.slice(0, index + 1))
      gates.get(id)?.resolve()
    }
    await Promise.all(promises)
    expect(scheduler.stats().completed).toBe(6)
  })

  it('promotes a waiting lower-priority job after the starvation limit', async () => {
    const scheduler = new RuntimeScheduler({ maxHeavy: 1, starvationLimit: 2 })
    const blockerGate = deferred()
    const blocker = accepted(
      scheduler.submit({
        id: 'blocker',
        priority: PRIORITY.admissionOrPublish,
        workspaceId: 'w',
        run: async () => {
          await blockerGate.promise
        },
      }),
    )
    const order: string[] = []
    const gates = new Map<string, Deferred>()
    const promises = [blocker.promise]
    const jobs = [
      { id: 'low', priority: PRIORITY.reconciliationOrRetention, workspaceId: 'low' },
      { id: 'high-a', priority: PRIORITY.requiredEvent, workspaceId: 'high-a' },
      { id: 'high-b', priority: PRIORITY.requiredEvent, workspaceId: 'high-b' },
      { id: 'high-c', priority: PRIORITY.requiredEvent, workspaceId: 'high-c' },
    ] as const
    for (const job of jobs) {
      const gate = deferred()
      gates.set(job.id, gate)
      const result = accepted(
        scheduler.submit({
          id: job.id,
          priority: job.priority,
          workspaceId: job.workspaceId,
          run: async () => {
            order.push(job.id)
            await gate.promise
          },
        }),
      )
      promises.push(result.promise)
    }

    blockerGate.resolve()
    const expected = ['high-a', 'high-b', 'low', 'high-c']
    for (const [index, id] of expected.entries()) {
      await flush()
      expect(order).toEqual(expected.slice(0, index + 1))
      gates.get(id)?.resolve()
    }
    await Promise.all(promises)
  })

  it('bounds heavy tasks to the default of two and lets light work bypass', async () => {
    const scheduler = new RuntimeScheduler()
    const started: string[] = []
    const gate0 = deferred()
    const gate1 = deferred()
    const gate2 = deferred()
    const heavy0 = accepted(
      scheduler.submit({
        id: 'heavy-0',
        priority: PRIORITY.admissionOrPublish,
        workspaceId: 'w',
        run: async () => {
          started.push('heavy-0')
          await gate0.promise
        },
      }),
    )
    const heavy1 = accepted(
      scheduler.submit({
        id: 'heavy-1',
        priority: PRIORITY.admissionOrPublish,
        workspaceId: 'w',
        run: async () => {
          started.push('heavy-1')
          await gate1.promise
        },
      }),
    )
    const heavy2 = accepted(
      scheduler.submit({
        id: 'heavy-2',
        priority: PRIORITY.admissionOrPublish,
        workspaceId: 'w',
        run: async () => {
          started.push('heavy-2')
          await gate2.promise
        },
      }),
    )
    expect(started).toEqual(['heavy-0', 'heavy-1'])
    expect(scheduler.stats().active).toBe(2)
    expect(scheduler.stats().activeHeavy).toBe(2)
    expect(scheduler.stats().queued).toBe(1)

    const lightGate = deferred()
    const light = accepted(
      scheduler.submit({
        id: 'light',
        priority: PRIORITY.requiredEvent,
        workspaceId: 'light',
        heavy: false,
        run: async () => {
          started.push('light')
          await lightGate.promise
        },
      }),
    )
    expect(started).toEqual(['heavy-0', 'heavy-1', 'light'])
    expect(scheduler.stats().active).toBe(3)
    expect(scheduler.stats().activeHeavy).toBe(2)
    expect(scheduler.stats().queued).toBe(1)

    gate0.resolve()
    await flush()
    expect(started).toEqual(['heavy-0', 'heavy-1', 'light', 'heavy-2'])
    expect(scheduler.stats().activeHeavy).toBe(2)
    lightGate.resolve()
    gate1.resolve()
    gate2.resolve()
    await Promise.all([heavy0.promise, heavy1.promise, heavy2.promise, light.promise])
    expect(scheduler.stats().completed).toBe(4)
  })

  it('defaults to sixteen global I/O slots and honors a configured budget', async () => {
    const scheduler = new RuntimeScheduler()
    const gates = Array.from({ length: 17 }, () => deferred())
    const promises: Promise<void>[] = []
    for (const [index, gate] of gates.entries()) {
      const result = accepted(
        scheduler.submit({
          id: `io-${index}`,
          priority: PRIORITY.admissionOrPublish,
          workspaceId: 'w',
          heavy: false,
          run: async () => {
            await gate.promise
          },
        }),
      )
      promises.push(result.promise)
    }
    expect(scheduler.stats().active).toBe(16)
    expect(scheduler.stats().queued).toBe(1)
    expect(scheduler.stats().activeHeavy).toBe(0)
    for (const gate of gates) gate.resolve()
    await Promise.all(promises)

    const narrow = new RuntimeScheduler({ maxHeavy: 4, maxIo: 1 })
    const gateA = deferred()
    const gateB = deferred()
    const first = accepted(
      narrow.submit({
        id: 'first',
        priority: PRIORITY.admissionOrPublish,
        workspaceId: 'w',
        run: async () => {
          await gateA.promise
        },
      }),
    )
    const second = accepted(
      narrow.submit({
        id: 'second',
        priority: PRIORITY.admissionOrPublish,
        workspaceId: 'w',
        run: async () => {
          await gateB.promise
        },
      }),
    )
    expect(narrow.stats().active).toBe(1)
    expect(narrow.stats().queued).toBe(1)
    gateA.resolve()
    await flush()
    expect(narrow.stats().active).toBe(1)
    expect(narrow.stats().queued).toBe(0)
    gateB.resolve()
    await Promise.all([first.promise, second.promise])
  })

  it('admits only one full Git walk per worktree while another worktree proceeds', async () => {
    const scheduler = new RuntimeScheduler({ maxHeavy: 4 })
    const started: string[] = []
    const gateA1 = deferred()
    const gateA2 = deferred()
    const gateB = deferred()
    const a1 = accepted(
      scheduler.submit({
        id: 'a1',
        priority: PRIORITY.snapshotOrDigest,
        workspaceId: 'wa',
        resources: ['fullGitWalk:worktree-a'],
        run: async () => {
          started.push('a1')
          await gateA1.promise
        },
      }),
    )
    const a2 = accepted(
      scheduler.submit({
        id: 'a2',
        priority: PRIORITY.snapshotOrDigest,
        workspaceId: 'wa',
        resources: ['fullGitWalk:worktree-a'],
        run: async () => {
          started.push('a2')
          await gateA2.promise
        },
      }),
    )
    const b = accepted(
      scheduler.submit({
        id: 'b',
        priority: PRIORITY.snapshotOrDigest,
        workspaceId: 'wb',
        resources: ['fullGitWalk:worktree-b'],
        run: async () => {
          started.push('b')
          await gateB.promise
        },
      }),
    )
    expect(started).toEqual(['a1', 'b'])
    expect(scheduler.stats().active).toBe(2)
    expect(scheduler.stats().queued).toBe(1)

    gateA1.resolve()
    await flush()
    expect(started).toEqual(['a1', 'b', 'a2'])
    gateA2.resolve()
    gateB.resolve()
    await Promise.all([a1.promise, a2.promise, b.promise])
  })

  it('acquires all resource keys atomically and releases them after failures', async () => {
    const scheduler = new RuntimeScheduler({ maxHeavy: 4 })
    const gateA = deferred()
    const gateB = deferred()
    const started: string[] = []
    const holderA = accepted(
      scheduler.submit({
        id: 'holder-a',
        priority: PRIORITY.snapshotOrDigest,
        workspaceId: 'w',
        resources: ['a'],
        run: async () => {
          started.push('holder-a')
          await gateA.promise
        },
      }),
    )
    const waiter = accepted(
      scheduler.submit({
        id: 'waiter',
        priority: PRIORITY.snapshotOrDigest,
        workspaceId: 'w',
        resources: ['a', 'b'],
        run: async () => {
          started.push('waiter')
        },
      }),
    )
    const holderB = accepted(
      scheduler.submit({
        id: 'holder-b',
        priority: PRIORITY.snapshotOrDigest,
        workspaceId: 'w',
        resources: ['b'],
        run: async () => {
          started.push('holder-b')
          await gateB.promise
        },
      }),
    )
    expect(started).toEqual(['holder-a', 'holder-b'])
    expect(scheduler.stats().active).toBe(2)
    expect(scheduler.stats().queued).toBe(1)

    gateA.resolve()
    await flush()
    expect(started).toEqual(['holder-a', 'holder-b'])
    expect(scheduler.stats().queued).toBe(1)
    gateB.resolve()
    await flush()
    expect(started).toEqual(['holder-a', 'holder-b', 'waiter'])
    await Promise.all([holderA.promise, holderB.promise, waiter.promise])

    const failed = accepted(
      scheduler.submit({
        id: 'fails',
        priority: PRIORITY.snapshotOrDigest,
        workspaceId: 'w',
        resources: ['c'],
        run: async () => {
          throw new Error('boom')
        },
      }),
    )
    await expect(failed.promise).rejects.toThrow('boom')
    let recovered = false
    const recoveredJob = accepted(
      scheduler.submit({
        id: 'recovered',
        priority: PRIORITY.snapshotOrDigest,
        workspaceId: 'w',
        resources: ['c'],
        run: async () => {
          recovered = true
        },
      }),
    )
    expect(recovered).toBe(true)
    await recoveredJob.promise
    expect(scheduler.stats().failed).toBe(1)
    expect(scheduler.stats().active).toBe(0)
  })

  it('round-robins workspaces at the same priority', async () => {
    const scheduler = new RuntimeScheduler({ maxHeavy: 1 })
    const blockerGate = deferred()
    const blocker = accepted(
      scheduler.submit({
        id: 'blocker',
        priority: PRIORITY.admissionOrPublish,
        workspaceId: 'blocker',
        run: async () => {
          await blockerGate.promise
        },
      }),
    )
    const started: string[] = []
    const gates = new Map<string, Deferred>()
    const promises = [blocker.promise]
    const entries = [
      ['a1', 'A'],
      ['a2', 'A'],
      ['b1', 'B'],
      ['a3', 'A'],
      ['b2', 'B'],
    ] as const
    for (const [id, workspaceId] of entries) {
      const gate = deferred()
      gates.set(id, gate)
      const result = accepted(
        scheduler.submit({
          id,
          priority: PRIORITY.admissionOrPublish,
          workspaceId,
          run: async () => {
            started.push(id)
            await gate.promise
          },
        }),
      )
      promises.push(result.promise)
    }
    expect(started).toEqual([])

    blockerGate.resolve()
    const expected = ['a1', 'b1', 'a2', 'b2', 'a3']
    for (const [index, id] of expected.entries()) {
      await flush()
      expect(started).toEqual(expected.slice(0, index + 1))
      gates.get(id)?.resolve()
    }
    await Promise.all(promises)
  })

  it('cancels queued and active jobs and releases active resources', async () => {
    const scheduler = new RuntimeScheduler({ maxHeavy: 1 })
    const blockerGate = deferred()
    const blocker = accepted(
      scheduler.submit({
        id: 'blocker',
        priority: PRIORITY.admissionOrPublish,
        workspaceId: 'w',
        run: async () => {
          await blockerGate.promise
        },
      }),
    )
    const queuedController = new AbortController()
    let queuedRan = false
    const queued = accepted(
      scheduler.submit({
        id: 'queued',
        priority: PRIORITY.admissionOrPublish,
        workspaceId: 'w',
        signal: queuedController.signal,
        run: async () => {
          queuedRan = true
        },
      }),
    )
    const queuedRejected = expect(queued.promise).rejects.toMatchObject({ name: 'AbortError' })
    queuedController.abort()
    await queuedRejected
    expect(queuedRan).toBe(false)
    expect(scheduler.stats().queued).toBe(0)
    expect(scheduler.stats().cancelled).toBe(1)

    const activeController = new AbortController()
    let sawAbort = false
    const active = accepted(
      scheduler.submit({
        id: 'active',
        priority: PRIORITY.snapshotOrDigest,
        workspaceId: 'w',
        resources: ['lock'],
        signal: activeController.signal,
        run: async ({ signal }) => {
          await new Promise<void>((_, reject) => {
            const onAbort = () => {
              sawAbort = true
              reject(signal.reason)
            }
            if (signal.aborted) onAbort()
            else signal.addEventListener('abort', onAbort, { once: true })
          })
        },
      }),
    )
    blockerGate.resolve()
    await flush()
    expect(scheduler.stats().active).toBe(1)

    const activeRejected = expect(active.promise).rejects.toMatchObject({ name: 'AbortError' })
    activeController.abort()
    await activeRejected
    await flush()
    expect(sawAbort).toBe(true)
    expect(scheduler.stats().cancelled).toBe(2)
    expect(scheduler.stats().active).toBe(0)

    const followGate = deferred()
    let followStarted = false
    const follow = accepted(
      scheduler.submit({
        id: 'follow',
        priority: PRIORITY.snapshotOrDigest,
        workspaceId: 'w',
        resources: ['lock'],
        run: async () => {
          followStarted = true
          await followGate.promise
        },
      }),
    )
    expect(followStarted).toBe(true)
    followGate.resolve()
    await Promise.all([blocker.promise, follow.promise])

    const alreadyAborted = new AbortController()
    alreadyAborted.abort()
    const rejected = scheduler.submit({
      id: 'already-aborted',
      priority: PRIORITY.snapshotOrDigest,
      workspaceId: 'w',
      signal: alreadyAborted.signal,
      run: async () => {},
    })
    expect(rejected).toEqual({ ok: false, reason: 'aborted' })
    expect(scheduler.stats().rejected).toBe(1)
  })

  it('guards queue items, queue bytes, duplicate ids, and invalid jobs', async () => {
    expect(() => new RuntimeScheduler({ maxHeavy: 0 })).toThrow(RangeError)
    const scheduler = new RuntimeScheduler({ maxHeavy: 1, maxQueueItems: 2, maxQueueBytes: 10 })
    const blockerGate = deferred()
    const blocker = accepted(
      scheduler.submit({
        id: 'blocker',
        priority: PRIORITY.reconciliationOrRetention,
        workspaceId: 'w',
        run: async () => {
          await blockerGate.promise
        },
      }),
    )
    const duplicate = scheduler.submit({
      id: 'blocker',
      priority: PRIORITY.admissionOrPublish,
      workspaceId: 'w',
      run: async () => {},
    })
    expect(duplicate).toEqual({ ok: false, reason: 'duplicate-id' })
    const invalid = scheduler.submit({
      id: '',
      priority: PRIORITY.admissionOrPublish,
      workspaceId: 'w',
      run: async () => {},
    })
    expect(invalid).toEqual({ ok: false, reason: 'invalid-job' })
    const invalidPriority = scheduler.submit({
      id: 'invalid-priority',
      priority: 9 as RuntimePriority,
      workspaceId: 'w',
      run: async () => {},
    })
    expect(invalidPriority).toEqual({ ok: false, reason: 'invalid-job' })

    const gate1 = deferred()
    const gate2 = deferred()
    const first = accepted(
      scheduler.submit({
        id: 'first',
        priority: PRIORITY.admissionOrPublish,
        workspaceId: 'w',
        sizeBytes: 6,
        run: async () => {
          await gate1.promise
        },
      }),
    )
    const second = accepted(
      scheduler.submit({
        id: 'second',
        priority: PRIORITY.admissionOrPublish,
        workspaceId: 'w',
        sizeBytes: 4,
        run: async () => {
          await gate2.promise
        },
      }),
    )
    expect(scheduler.stats().queued).toBe(2)
    expect(scheduler.stats().queuedBytes).toBe(10)
    const overflowByItems = scheduler.submit({
      id: 'third',
      priority: PRIORITY.admissionOrPublish,
      workspaceId: 'w',
      sizeBytes: 1,
      run: async () => {},
    })
    expect(overflowByItems).toEqual({ ok: false, reason: 'queue-items-overflow' })
    expect(scheduler.stats().overflow).toBe(1)

    blockerGate.resolve()
    await flush()
    gate1.resolve()
    await flush()
    gate2.resolve()
    await Promise.all([blocker.promise, first.promise, second.promise])
    expect(scheduler.stats().queued).toBe(0)
    expect(scheduler.stats().queuedBytes).toBe(0)

    const byteScheduler = new RuntimeScheduler({ maxHeavy: 1, maxQueueItems: 5, maxQueueBytes: 10 })
    const byteBlockerGate = deferred()
    const byteBlocker = accepted(
      byteScheduler.submit({
        id: 'byte-blocker',
        priority: PRIORITY.reconciliationOrRetention,
        workspaceId: 'w',
        run: async () => {
          await byteBlockerGate.promise
        },
      }),
    )
    const bigGate = deferred()
    const big = accepted(
      byteScheduler.submit({
        id: 'big',
        priority: PRIORITY.admissionOrPublish,
        workspaceId: 'w',
        sizeBytes: 8,
        run: async () => {
          await bigGate.promise
        },
      }),
    )
    const overflowByBytes = byteScheduler.submit({
      id: 'too-big',
      priority: PRIORITY.admissionOrPublish,
      workspaceId: 'w',
      sizeBytes: 3,
      run: async () => {},
    })
    expect(overflowByBytes).toEqual({ ok: false, reason: 'queue-bytes-overflow' })
    expect(byteScheduler.stats().queued).toBe(1)
    expect(byteScheduler.stats().queuedBytes).toBe(8)
    expect(byteScheduler.stats().overflow).toBe(1)
    byteBlockerGate.resolve()
    await flush()
    bigGate.resolve()
    await Promise.all([byteBlocker.promise, big.promise])
  })

  it('reports queued depth, per-priority waits and queue wait metrics', async () => {
    let clock = 0
    const scheduler = new RuntimeScheduler({ maxHeavy: 1, now: () => clock })
    const blockerGate = deferred()
    const p0Gate = deferred()
    const p3Gate = deferred()
    const blocker = accepted(
      scheduler.submit({
        id: 'blocker',
        priority: PRIORITY.reconciliationOrRetention,
        workspaceId: 'w',
        run: async () => {
          await blockerGate.promise
        },
      }),
    )
    expect(scheduler.stats().queueWait).toEqual({ count: 1, totalMs: 0, maxMs: 0, lastMs: 0 })

    clock = 5
    const p0 = accepted(
      scheduler.submit({
        id: 'p0',
        priority: PRIORITY.requiredEvent,
        workspaceId: 'p0',
        run: async () => {
          await p0Gate.promise
        },
      }),
    )
    const p3 = accepted(
      scheduler.submit({
        id: 'p3',
        priority: PRIORITY.snapshotOrDigest,
        workspaceId: 'p3',
        run: async () => {
          await p3Gate.promise
        },
      }),
    )
    let snapshot = scheduler.stats()
    expect(snapshot.queued).toBe(2)
    expect(snapshot.active).toBe(1)
    expect(snapshot.queuedByPriority).toEqual({ 0: 1, 1: 0, 2: 0, 3: 1, 4: 0 })
    expect(snapshot.waitByPriority[0]).toEqual({ count: 0, totalMs: 0, maxMs: 0, lastMs: 0 })

    clock = 12
    blockerGate.resolve()
    await flush()
    snapshot = scheduler.stats()
    expect(snapshot.queued).toBe(1)
    expect(snapshot.queueWait).toEqual({ count: 2, totalMs: 7, maxMs: 7, lastMs: 7 })
    expect(snapshot.waitByPriority[0]).toEqual({ count: 1, totalMs: 7, maxMs: 7, lastMs: 7 })

    clock = 20
    p0Gate.resolve()
    await flush()
    snapshot = scheduler.stats()
    expect(snapshot.queued).toBe(0)
    expect(snapshot.active).toBe(1)
    expect(snapshot.queueWait).toEqual({ count: 3, totalMs: 22, maxMs: 15, lastMs: 15 })
    expect(snapshot.waitByPriority[3]).toEqual({ count: 1, totalMs: 15, maxMs: 15, lastMs: 15 })
    expect(snapshot.dispatched).toBe(3)
    expect(snapshot.completed).toBe(2)

    p3Gate.resolve()
    await Promise.all([blocker.promise, p0.promise, p3.promise])
    snapshot = scheduler.stats()
    expect(snapshot.active).toBe(0)
    expect(snapshot.completed).toBe(3)
    expect(snapshot.queueWait.totalMs).toBe(22)
  })

  it('drains accepted work and remains usable afterwards', async () => {
    const scheduler = new RuntimeScheduler({ maxHeavy: 1 })
    const gateA = deferred()
    const gateB = deferred()
    const first = accepted(
      scheduler.submit({
        id: 'first',
        priority: PRIORITY.admissionOrPublish,
        workspaceId: 'w',
        run: async () => {
          await gateA.promise
        },
      }),
    )
    const second = accepted(
      scheduler.submit({
        id: 'second',
        priority: PRIORITY.admissionOrPublish,
        workspaceId: 'w',
        run: async () => {
          await gateB.promise
        },
      }),
    )
    let drained = false
    const drainPromise = scheduler.drain().then(() => {
      drained = true
    })
    await flush()
    expect(drained).toBe(false)
    gateA.resolve()
    await flush()
    expect(drained).toBe(false)
    gateB.resolve()
    await drainPromise
    expect(drained).toBe(true)
    await Promise.all([first.promise, second.promise])

    let ran = false
    const extra = accepted(
      scheduler.submit({
        id: 'extra',
        priority: PRIORITY.snapshotOrDigest,
        workspaceId: 'w',
        run: async () => {
          ran = true
        },
      }),
    )
    await extra.promise
    expect(ran).toBe(true)
  })

  it('disposes active and queued work and refuses new submissions', async () => {
    const scheduler = new RuntimeScheduler({ maxHeavy: 1 })
    let activeSignal: AbortSignal | undefined
    const active = accepted(
      scheduler.submit({
        id: 'active',
        priority: PRIORITY.gateOrCancel,
        workspaceId: 'w',
        resources: ['lock'],
        run: async ({ signal }) => {
          activeSignal = signal
          await new Promise<void>((_, reject) => {
            if (signal.aborted) reject(signal.reason)
            else {
              signal.addEventListener('abort', () => reject(signal.reason), { once: true })
            }
          })
        },
      }),
    )
    let queuedRan = false
    const queued = accepted(
      scheduler.submit({
        id: 'queued',
        priority: PRIORITY.admissionOrPublish,
        workspaceId: 'w',
        resources: ['lock'],
        run: async () => {
          queuedRan = true
        },
      }),
    )
    const activeRejected = expect(active.promise).rejects.toMatchObject({ name: 'AbortError' })
    const queuedRejected = expect(queued.promise).rejects.toMatchObject({ name: 'AbortError' })
    const disposePromise = scheduler.dispose()
    await Promise.all([activeRejected, queuedRejected, disposePromise])
    expect(activeSignal?.aborted).toBe(true)
    expect(queuedRan).toBe(false)
    const late = scheduler.submit({
      id: 'late',
      priority: PRIORITY.admissionOrPublish,
      workspaceId: 'w',
      run: async () => {},
    })
    expect(late).toEqual({ ok: false, reason: 'disposed' })
    const snapshot = scheduler.stats()
    expect(snapshot.active).toBe(0)
    expect(snapshot.queued).toBe(0)
    expect(snapshot.cancelled).toBe(2)
    await scheduler.dispose()
  })

  it('chunks work with yields while a scheduled job keeps its resource lock', async () => {
    const scheduler = new RuntimeScheduler({ maxHeavy: 2 })
    let secondStarted = false
    const events: string[] = []
    const yields: number[] = []
    const secondGate = deferred()
    const first = accepted(
      scheduler.submit({
        id: 'chunks',
        priority: PRIORITY.snapshotOrDigest,
        workspaceId: 'w',
        resources: ['snapshot:s'],
        run: async ({ signal }) => {
          await runChunked(
            [0, 1, 2, 3, 4, 5, 6],
            async (item) => {
              events.push(`item:${item}`)
            },
            {
              chunkSize: 3,
              signal,
              yieldTo: async () => {
                yields.push(events.length)
                expect(secondStarted).toBe(false)
                expect(scheduler.stats().queued).toBe(1)
                await new Promise<void>((resolve) => setImmediate(resolve))
              },
            },
          )
        },
      }),
    )
    const second = accepted(
      scheduler.submit({
        id: 'after-chunks',
        priority: PRIORITY.snapshotOrDigest,
        workspaceId: 'w',
        resources: ['snapshot:s'],
        run: async () => {
          secondStarted = true
          events.push('second-start')
          await secondGate.promise
        },
      }),
    )
    expect(secondStarted).toBe(false)
    expect(scheduler.stats().queued).toBe(1)
    await first.promise
    expect(yields).toEqual([3, 6])
    expect(events).toEqual([
      'item:0',
      'item:1',
      'item:2',
      'item:3',
      'item:4',
      'item:5',
      'item:6',
      'second-start',
    ])
    expect(secondStarted).toBe(true)
    secondGate.resolve()
    await second.promise
    expect(scheduler.stats().completed).toBe(2)

    const simple: string[] = []
    await runChunked(
      new Set([1, 2, 3]),
      async (item, index) => {
        simple.push(`${index}:${item}`)
      },
      { chunkSize: 2 },
    )
    expect(simple).toEqual(['0:1', '1:2', '2:3'])
  })

  it('stops runChunked between items when aborted', async () => {
    const controller = new AbortController()
    const visited: number[] = []
    const rejection = expect(
      runChunked(
        [1, 2, 3],
        async (item) => {
          visited.push(item)
          controller.abort()
        },
        { chunkSize: 2, signal: controller.signal },
      ),
    ).rejects.toMatchObject({ name: 'AbortError' })
    await rejection
    expect(visited).toEqual([1])
    expect(() => new RuntimeScheduler({ maxHeavy: 0 })).toThrow(RangeError)
  })

  it('serves slow-Git review backlog without letting snapshot work starve a gate decision', async () => {
    const scheduler = new RuntimeScheduler({ maxHeavy: 1 })
    const blocker = deferred()
    const started: string[] = []
    const blockerJob = accepted(
      scheduler.submit({
        id: 'slow-git-blocker',
        priority: PRIORITY.snapshotOrDigest,
        workspaceId: 'repo',
        run: async () => {
          await blocker.promise
        },
      }),
    )
    const snapshots = Array.from({ length: 5 }, (_, index) =>
      accepted(
        scheduler.submit({
          id: `review-snapshot-${String(index)}`,
          priority: PRIORITY.snapshotOrDigest,
          workspaceId: 'repo',
          resources: ['fullGitWalk:repo'],
          run: async () => {
            started.push(`snapshot-${String(index)}`)
            await flush()
          },
        }),
      ),
    )
    const gate = accepted(
      scheduler.submit({
        id: 'gate-decision',
        priority: PRIORITY.gateOrCancel,
        workspaceId: 'repo',
        run: async () => {
          started.push('gate')
        },
      }),
    )
    blocker.resolve()
    await Promise.all([
      blockerJob.promise,
      ...snapshots.map((entry) => entry.promise),
      gate.promise,
    ])
    expect(started[0]).toBe('gate')
    expect(started.filter((name) => name.startsWith('snapshot-'))).toHaveLength(5)
  })

  it('keeps queues and active slots bounded across a simulated multi-hour workload', async () => {
    let now = 0
    const scheduler = new RuntimeScheduler({ now: () => now, maxQueueItems: 8, maxHeavy: 2 })
    let completed = 0
    for (let minute = 0; minute < 120; minute += 1) {
      now += 60_000
      for (let item = 0; item < 5; item += 1) {
        const job = accepted(
          scheduler.submit({
            id: `hour-${String(minute)}-${String(item)}`,
            priority: PRIORITY.admissionOrPublish,
            workspaceId: `ws-${String(item % 3)}`,
            sizeBytes: 128,
            run: async () => {
              completed += 1
            },
          }),
        )
        await job.promise
      }
      const stats = scheduler.stats()
      expect(stats.queued).toBe(0)
      expect(stats.active).toBe(0)
      expect(stats.queuedBytes).toBe(0)
    }
    expect(completed).toBe(600)
    expect(scheduler.stats().dispatched).toBe(600)
    await scheduler.dispose()
  })
})
