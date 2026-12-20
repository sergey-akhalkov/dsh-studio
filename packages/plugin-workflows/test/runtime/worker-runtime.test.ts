import { existsSync } from 'node:fs'
import { afterEach, describe, expect, it } from 'vitest'
import {
  DEFAULT_MAX_HEAVY_WORKERS,
  type HostAction,
  WorkerRuntime,
  type WorkerRuntimeOptions,
  type WorkspaceActor,
} from '../../src/host/runtime/worker-runtime.ts'

// Worker threads do not use Vite's TypeScript transform. Tests spawn the compiled
// lib/runtime/worker-entry.js, so run `pnpm build` before this suite.
const workerEntry = new URL('../../lib/runtime/worker-entry.js', import.meta.url)

const runtimes: WorkerRuntime[] = []

function createRuntime(options: WorkerRuntimeOptions = {}): WorkerRuntime {
  if (!existsSync(workerEntry)) {
    throw new Error('worker-runtime tests need lib/runtime/worker-entry.js; run `pnpm build`')
  }
  const runtime = new WorkerRuntime({ workerEntry, ...options })
  runtimes.push(runtime)
  return runtime
}

afterEach(async () => {
  for (const runtime of runtimes.splice(0)) await runtime.dispose()
})

function startHeavy(actor: WorkspaceActor, task: string, payload?: unknown) {
  const result = actor.runHeavy(payload === undefined ? { task } : { task, payload })
  if (!result.ok) throw new Error(`heavy task rejected: ${result.reason}`)
  return result
}

function sharedGate() {
  const shared = new SharedArrayBuffer(4)
  const started = new SharedArrayBuffer(4)
  return {
    shared,
    started,
    view: new Int32Array(shared),
    startedView: new Int32Array(started),
  }
}

function releaseGate(gate: ReturnType<typeof sharedGate>): void {
  Atomics.store(gate.view, 0, 1)
  Atomics.notify(gate.view, 0, 1)
}

function eventIdOf(action: HostAction | undefined): string | undefined {
  return action === undefined ? undefined : (action.payload as { eventId?: string }).eventId
}

async function waitFor(predicate: () => boolean, label: string): Promise<void> {
  const deadline = Date.now() + 5000
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${label}`)
    await new Promise<void>((resolve) => setTimeout(resolve, 2))
  }
}

describe('WorkerRuntime', () => {
  it('admits events in submission order with one coordinator worker per workspace actor', async () => {
    const runtime = createRuntime()
    const actions: HostAction[] = []
    runtime.setHostActionHandler((action) => {
      actions.push(action)
    })
    const workspaceA = runtime.actor('ws-a')
    const workspaceB = runtime.actor('ws-b')
    const count = 25
    for (let index = 0; index < count; index += 1) {
      expect(
        workspaceA.submit({
          eventId: `a-${index}`,
          sequence: index,
          kind: 'test/event',
          payload: { index },
        }),
      ).toEqual({ ok: true })
    }
    for (let index = 0; index < 5; index += 1) {
      expect(
        workspaceB.submit({ eventId: `b-${index}`, sequence: index, kind: 'test/event' }),
      ).toEqual({ ok: true })
    }
    const [pongA, pongB] = await Promise.all([workspaceA.ping(), workspaceB.ping()])
    await runtime.flushHostActions()
    expect(pongA.workspaceId).toBe('ws-a')
    expect(pongA.generation).toBe(1)
    expect(pongA.admittedEvents).toBe(count)
    expect(pongB.workspaceId).toBe('ws-b')
    expect(pongB.admittedEvents).toBe(5)
    const actionsA = actions.filter((action) => action.workspaceId === 'ws-a')
    expect(actionsA.map((action) => (action.payload as { eventId: string }).eventId)).toEqual(
      Array.from({ length: count }, (_, index) => `a-${index}`),
    )
    expect(actionsA.every((action) => action.name === 'event/admitted')).toBe(true)
    expect(actionsA.every((action) => action.generation === 1)).toBe(true)
    expect(actions.filter((action) => action.workspaceId === 'ws-b')).toHaveLength(5)
    expect(runtime.stats().actors).toBe(2)
    expect(runtime.actor('ws-a')).toBe(workspaceA)
  })

  it('bounds the per-actor command queue and recovers after admission drains', async () => {
    const runtime = createRuntime({ maxActorQueueItems: 3 })
    const actor = runtime.actor('ws-queue')
    const delivered: HostAction[] = []
    runtime.setHostActionHandler((action) => {
      delivered.push(action)
    })
    const results = [0, 1, 2, 3].map((index) =>
      actor.submit({ eventId: `event-${index}`, sequence: index, kind: 'test/event' }),
    )
    expect(results.slice(0, 3).every((result) => result.ok)).toBe(true)
    expect(results[3]).toEqual({ ok: false, reason: 'queue-items-overflow' })
    await actor.ping()
    await runtime.flushHostActions()
    expect(runtime.stats().inFlightCommands).toBe(0)
    expect(actor.submit({ eventId: 'event-4', sequence: 4, kind: 'test/event' })).toEqual({
      ok: true,
    })
    await actor.ping()
    await runtime.flushHostActions()
    expect(delivered).toHaveLength(4)
    expect(runtime.stats().actionsDelivered).toBe(4)
  })

  it('cancels running and queued heavy work on stop and runs the next generation freshly', async () => {
    const runtime = createRuntime({ maxHeavyWorkers: 1 })
    const actor = runtime.actor('ws-stop')
    const actions: HostAction[] = []
    runtime.setHostActionHandler((action) => {
      actions.push(action)
    })
    const gate = sharedGate()
    const running = startHeavy(actor, 'wait', {
      shared: gate.shared,
      started: gate.started,
      timeoutMs: 30_000,
    })
    const runningRejected = expect(running.promise).rejects.toMatchObject({ code: 'cancelled' })
    await waitFor(() => Atomics.load(gate.startedView, 0) === 1, 'blocking heavy task')
    await waitFor(() => runtime.stats().heavyActive === 1, 'active heavy worker')
    const queued = startHeavy(actor, 'echo', 'queued')
    const queuedRejected = expect(queued.promise).rejects.toMatchObject({ code: 'cancelled' })
    actor.stop()
    expect(actor.stopped).toBe(true)
    expect(actor.generation).toBe(2)
    expect(actor.submit({ eventId: 'after-stop', sequence: 0, kind: 'test/event' })).toEqual({
      ok: false,
      reason: 'stopped',
    })
    expect(actor.runHeavy({ task: 'echo' })).toEqual({ ok: false, reason: 'stopped' })
    await runningRejected
    await queuedRejected
    await actor.ping()
    await runtime.flushHostActions()
    expect(actions.filter((action) => action.name === 'heavy/completed')).toEqual([])
    releaseGate(gate)
    expect(actor.beginGeneration()).toBe(2)
    expect(actor.stopped).toBe(false)
    expect(actor.submit({ eventId: 'after-begin', sequence: 0, kind: 'test/event' })).toEqual({
      ok: true,
    })
    const echo = startHeavy(actor, 'echo', { hello: 'world' })
    await expect(echo.promise).resolves.toEqual({ hello: 'world' })
    await actor.ping()
    await runtime.flushHostActions()
    const completed = actions.find((action) => action.name === 'heavy/completed')
    expect(completed?.generation).toBe(2)
    expect(completed?.payload).toEqual({
      jobId: echo.jobId,
      task: 'echo',
      value: { hello: 'world' },
    })
    const admitted = actions.find((action) => action.name === 'event/admitted')
    expect(admitted?.generation).toBe(2)
    expect(eventIdOf(admitted)).toBe('after-begin')
  })

  it('rejects stale host actions from a fenced generation', async () => {
    const runtime = createRuntime()
    const actor = runtime.actor('ws-stale')
    const actions: HostAction[] = []
    runtime.setHostActionHandler((action) => {
      actions.push(action)
    })
    expect(actor.submit({ eventId: 'stale-event', sequence: 0, kind: 'test/event' })).toEqual({
      ok: true,
    })
    actor.stop()
    await actor.ping()
    await runtime.flushHostActions()
    expect(actions).toEqual([])
    expect(runtime.stats().staleActionsRejected).toBeGreaterThanOrEqual(1)
    expect(actor.beginGeneration()).toBe(2)
    expect(actor.submit({ eventId: 'fresh-event', sequence: 0, kind: 'test/event' })).toEqual({
      ok: true,
    })
    await actor.ping()
    await runtime.flushHostActions()
    expect(actions).toHaveLength(1)
    expect(actions[0]?.generation).toBe(2)
    expect(eventIdOf(actions[0])).toBe('fresh-event')
  })

  it('keeps the main event loop and coordinator responsive while a heavy worker blocks', async () => {
    const runtime = createRuntime()
    expect(DEFAULT_MAX_HEAVY_WORKERS).toBe(2)
    const actor = runtime.actor('ws-responsive')
    const actions: HostAction[] = []
    runtime.setHostActionHandler((action) => {
      actions.push(action)
    })
    const gate = sharedGate()
    let settled = false
    const heavy = startHeavy(actor, 'wait', {
      shared: gate.shared,
      started: gate.started,
      timeoutMs: 30_000,
    })
    heavy.promise.then(
      () => {
        settled = true
      },
      () => {
        settled = true
      },
    )
    await waitFor(() => Atomics.load(gate.startedView, 0) === 1, 'blocking heavy task')
    expect(runtime.stats().heavyActive).toBe(1)
    const startedAt = performance.now()
    let timerTicked = false
    const timer = new Promise<void>((resolve) => {
      setTimeout(() => {
        timerTicked = true
        resolve()
      }, 10)
    })
    expect(actor.submit({ eventId: 'while-blocked', sequence: 0, kind: 'test/event' })).toEqual({
      ok: true,
    })
    const pong = await actor.ping()
    await timer
    expect(timerTicked).toBe(true)
    expect(performance.now() - startedAt).toBeLessThan(2000)
    expect(settled).toBe(false)
    expect(pong.admittedEvents).toBe(1)
    expect(pong.workspaceId).toBe('ws-responsive')
    await runtime.flushHostActions()
    expect(actions.filter((action) => action.name === 'event/admitted')).toHaveLength(1)
    expect(settled).toBe(false)
    releaseGate(gate)
    await expect(heavy.promise).resolves.toEqual({ result: 'ok', value: 1 })
    await actor.ping()
    await runtime.flushHostActions()
    expect(actions.find((action) => action.name === 'heavy/completed')?.payload).toEqual({
      jobId: heavy.jobId,
      task: 'wait',
      value: { result: 'ok', value: 1 },
    })
  })

  it('bounds heavy execution to two workers and queues excess jobs', async () => {
    const runtime = createRuntime()
    const workspaceA = runtime.actor('ws-pool-a')
    const workspaceB = runtime.actor('ws-pool-b')
    const actions: HostAction[] = []
    runtime.setHostActionHandler((action) => {
      actions.push(action)
    })
    const gateA = sharedGate()
    const gateB = sharedGate()
    const first = startHeavy(workspaceA, 'wait', {
      shared: gateA.shared,
      started: gateA.started,
      timeoutMs: 10_000,
    })
    const second = startHeavy(workspaceB, 'wait', {
      shared: gateB.shared,
      started: gateB.started,
      timeoutMs: 10_000,
    })
    await waitFor(
      () => Atomics.load(gateA.startedView, 0) === 1 && Atomics.load(gateB.startedView, 0) === 1,
      'both heavy workers to block',
    )
    expect(runtime.stats().heavyWorkers).toBe(2)
    expect(runtime.stats().heavyActive).toBe(2)
    const third = startHeavy(workspaceA, 'echo', { queued: true })
    await workspaceA.ping()
    await waitFor(() => runtime.stats().heavyQueued === 1, 'third heavy job to queue')
    expect(runtime.stats().heavyWorkers).toBe(2)
    expect(runtime.stats().heavyActive).toBe(2)
    expect(runtime.stats().heavyQueued).toBe(1)
    releaseGate(gateA)
    await expect(first.promise).resolves.toMatchObject({ result: 'ok' })
    await expect(third.promise).resolves.toEqual({ queued: true })
    expect(runtime.stats().heavyActive).toBe(1)
    expect(runtime.stats().heavyQueued).toBe(0)
    releaseGate(gateB)
    await expect(second.promise).resolves.toMatchObject({ result: 'ok' })
    await workspaceA.ping()
    await workspaceB.ping()
    await runtime.flushHostActions()
    expect(actions.filter((action) => action.name === 'heavy/completed')).toHaveLength(3)
  })

  it('rejects heavy jobs beyond the bounded heavy queue', async () => {
    const runtime = createRuntime({ maxHeavyWorkers: 1, maxHeavyQueueItems: 1 })
    const actor = runtime.actor('ws-overflow')
    const gate = sharedGate()
    const first = startHeavy(actor, 'wait', {
      shared: gate.shared,
      started: gate.started,
      timeoutMs: 10_000,
    })
    await waitFor(() => Atomics.load(gate.startedView, 0) === 1, 'blocking heavy task')
    const second = startHeavy(actor, 'echo', 'queued')
    await actor.ping()
    await waitFor(() => runtime.stats().heavyQueued === 1, 'second heavy job to queue')
    const third = startHeavy(actor, 'echo', 'overflow')
    await expect(third.promise).rejects.toMatchObject({ code: 'queue-items-overflow' })
    expect(runtime.stats().heavyQueued).toBe(1)
    releaseGate(gate)
    await expect(first.promise).resolves.toMatchObject({ result: 'ok' })
    await expect(second.promise).resolves.toBe('queued')
    await actor.ping()
    await runtime.flushHostActions()
    expect(runtime.stats().jobsPending).toBe(0)
  })

  it('finishes completed heavy work before an orderly dispose', async () => {
    const runtime = createRuntime()
    const actor = runtime.actor('ws-orderly')
    const actions: HostAction[] = []
    runtime.setHostActionHandler((action) => {
      actions.push(action)
    })
    const echo = startHeavy(actor, 'echo', 'done')
    await expect(echo.promise).resolves.toBe('done')
    const digest = startHeavy(actor, 'sha256', 'abc')
    await expect(digest.promise).resolves.toBe(
      'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
    )
    await actor.ping()
    await runtime.flushHostActions()
    expect(actions.filter((action) => action.name === 'heavy/completed')).toHaveLength(2)
    await runtime.dispose()
    expect(runtime.stats().heavyWorkers).toBe(0)
    expect(runtime.stats().actors).toBe(0)
  })

  it('disposes gracefully, rejecting unfinished work and releasing workers', async () => {
    const runtime = createRuntime({ maxHeavyWorkers: 1 })
    const actor = runtime.actor('ws-dispose')
    const actions: HostAction[] = []
    runtime.setHostActionHandler((action) => {
      actions.push(action)
    })
    const gate = sharedGate()
    const running = startHeavy(actor, 'wait', {
      shared: gate.shared,
      started: gate.started,
      timeoutMs: 10_000,
    })
    await waitFor(() => Atomics.load(gate.startedView, 0) === 1, 'blocking heavy task')
    const queued = startHeavy(actor, 'echo', 'queued')
    const runningRejected = expect(running.promise).rejects.toMatchObject({ code: 'disposed' })
    const queuedRejected = expect(queued.promise).rejects.toMatchObject({ code: 'disposed' })
    const ping = actor.ping()
    const pingRejected = expect(ping).rejects.toMatchObject({ code: 'disposed' })
    const firstDispose = runtime.dispose()
    const secondDispose = runtime.dispose()
    expect(secondDispose).toBe(firstDispose)
    await firstDispose
    await runningRejected
    await queuedRejected
    await pingRejected
    const stats = runtime.stats()
    expect(stats.disposed).toBe(true)
    expect(stats.actors).toBe(0)
    expect(stats.heavyWorkers).toBe(0)
    expect(stats.heavyActive).toBe(0)
    expect(stats.jobsPending).toBe(0)
    expect(actor.submit({ eventId: 'after-dispose', sequence: 0, kind: 'test/event' })).toEqual({
      ok: false,
      reason: 'disposed',
    })
    expect(actor.runHeavy({ task: 'echo' })).toEqual({ ok: false, reason: 'disposed' })
    await expect(actor.ping()).rejects.toMatchObject({ code: 'disposed' })
    expect(() => runtime.actor('ws-new')).toThrowError(/disposed/i)
    await expect(runtime.dispose()).resolves.toBeUndefined()
    expect(actions).toEqual([])
    releaseGate(gate)
  })

  it('disposes from a host-action handler without deadlocking or leaking workers', async () => {
    const runtime = createRuntime({ maxHeavyWorkers: 1 })
    const actor = runtime.actor('ws-dispose-action')
    const warmup = startHeavy(actor, 'echo', 'warmup')
    await expect(warmup.promise).resolves.toBe('warmup')
    await waitFor(() => runtime.stats().heavyWorkers === 1, 'heavy worker to boot')
    let handlerFinished = false
    runtime.setHostActionHandler(async (action) => {
      if (action.name !== 'event/admitted') return
      await runtime.dispose()
      handlerFinished = true
    })
    expect(actor.submit({ eventId: 'dispose-event', sequence: 0, kind: 'test/event' })).toEqual({
      ok: true,
    })
    await waitFor(() => handlerFinished, 'dispose called from host-action handler')
    expect(runtime.stats()).toMatchObject({
      disposed: true,
      actors: 0,
      heavyWorkers: 0,
      heavyActive: 0,
      heavyQueued: 0,
      jobsPending: 0,
    })
    await runtime.flushHostActions()
  })
})
