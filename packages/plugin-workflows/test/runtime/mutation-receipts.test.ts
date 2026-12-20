import { describe, expect, it, vi } from 'vitest'
import { type Definition, validateDefinition } from '../../src/host/definitions.ts'
import { HostAuth } from '../../src/host/host-auth.ts'
import {
  WorkflowMutationQueue,
  type WorkflowMutationQueueOptions,
  type WorkflowsMutationAdmission,
  type WorkflowsMutationReceipt,
} from '../../src/host/mutation-receipts.ts'
import { createRun, type WorkflowRun } from '../../src/host/runs.ts'
import {
  executeWorkflowsTool,
  parseWorkflowsToolArgs,
  type WorkflowsToolHost,
  type WorkflowsToolRunOptions,
} from '../../src/host/tools.ts'

const SCOPE = { workspace: '/workspace', session: 'session-1' } as const

function modelDefinition(id = 'model-start'): Definition {
  return validateDefinition({
    v: 1,
    id,
    name: id,
    version: 1,
    trigger: { kind: 'turn.stopping', match: {}, mode: 'shadow', dedupe: 'turn' },
    settings: {
      allowModelStart: true,
      risk: 'low',
      gateOwnership: 'own',
      maxBlocks: 3,
      allowIntent: false,
    },
    steps: [
      {
        id: 'requirements',
        title: 'Requirements',
        executor: 'main',
        prompt: 'Write the requirements.',
        evidence: { kind: 'file', path: 'out.md' },
        next: 'end',
      },
    ],
  })
}

function runFor(id: string): WorkflowRun {
  return createRun({
    definition: 'model-start',
    trigger: 'turn.stopping',
    session: 'session-1',
    workspace: '/workspace',
    context: { name: 'auth' },
    steps: ['requirements'],
    now: 1_000,
    id,
  })
}

function deferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise
    reject = rejectPromise
  })
  return { promise, resolve, reject }
}

type Selection =
  | { readonly change?: string; readonly task?: string; readonly section?: string }
  | undefined

interface FakeHostOptions {
  readonly definitions?: readonly Definition[]
  readonly runs?: WorkflowRun[]
  readonly queue?: WorkflowMutationQueue
  readonly queueOptions?: WorkflowMutationQueueOptions
  readonly workspace?: string
  readonly session?: string
  readonly start?: (
    definition: Definition,
    at: number,
    selection?: Selection,
    options?: WorkflowsToolRunOptions,
  ) => Promise<{ readonly run: WorkflowRun; readonly firstStep: string; readonly reused?: boolean }>
  readonly resume?: (
    runId: string,
    at: number,
    options?: WorkflowsToolRunOptions,
  ) => Promise<{ readonly run: WorkflowRun; readonly stepId: string }>
  readonly cancel?: (
    runId: string,
    at: number,
    options?: WorkflowsToolRunOptions,
  ) => Promise<WorkflowRun>
  readonly questions?: WorkflowsToolHost['questions']
}

function fakeHost(options: FakeHostOptions = {}) {
  const queue = options.queue ?? new WorkflowMutationQueue(options.queueOptions)
  const scope = {
    workspace: options.workspace ?? SCOPE.workspace,
    session: options.session ?? SCOPE.session,
  }
  const events: WorkflowsMutationReceipt[] = []
  queue.subscribe((receipt) => {
    events.push(receipt)
  })
  const calls = { starts: 0, resumes: 0, cancels: 0, listRuns: 0 }
  const runs = options.runs ?? []
  const host: WorkflowsToolHost = {
    workspace: scope.workspace,
    session: scope.session,
    definitions: options.definitions ?? [modelDefinition()],
    auth: HostAuth.fromKey('test-tools-host-key-0123456789'),
    maxRuns: 5,
    sessionExecuting: () => true,
    listRuns: async () => {
      calls.listRuns += 1
      return runs
    },
    readRun: async (runId) => runs.find((run) => run.id === runId),
    readRunForStatus: async (runId) => runs.find((run) => run.id === runId),
    startRun: async (entry, at, selection, runOptions) => {
      calls.starts += 1
      if (options.start !== undefined) return await options.start(entry, at, selection, runOptions)
      const run = runFor(`run-${String(calls.starts)}`)
      runs.push(run)
      return { run, firstStep: entry.steps[0]?.id ?? 'requirements' }
    },
    resumeRun: async (runId, at, runOptions) => {
      calls.resumes += 1
      if (options.resume !== undefined) return await options.resume(runId, at, runOptions)
      const run = runs.find((entry) => entry.id === runId)
      if (run === undefined) throw new Error('run is unavailable')
      return { run, stepId: 'requirements' }
    },
    cancelRun: async (runId, at, runOptions) => {
      calls.cancels += 1
      if (options.cancel !== undefined) return await options.cancel(runId, at, runOptions)
      const run = runs.find((entry) => entry.id === runId)
      if (run === undefined) throw new Error('run is unavailable')
      return run
    },
    ...(options.questions === undefined ? {} : { questions: options.questions }),
    enqueueWorkflowsMutation: (mutation) => queue.enqueue(mutation),
  }
  return { host, queue, scope, events, calls, runs }
}

describe('queued workflows mutation receipts', () => {
  it('returns the submitted receipt before delayed admission and publishes accepted once durable', async () => {
    const admissionGate = deferred<void>()
    const admissionStarted = deferred<void>()
    const { host, queue, events, calls } = fakeHost({
      queueOptions: { idFactory: () => 'req_generated_1' },
      start: async () => {
        admissionStarted.resolve(undefined)
        await admissionGate.promise
        return { run: runFor('run-delayed'), firstStep: 'requirements' }
      },
    })
    const startedAt = performance.now()
    const text = await executeWorkflowsTool({ action: 'start', definitionId: 'model-start' }, host)
    const elapsedMs = performance.now() - startedAt
    const receipt = JSON.parse(text) as Record<string, unknown>
    expect(receipt).toEqual({
      ok: true,
      requestId: 'req_generated_1',
      operation: 'start',
      status: 'submitted',
      durable: false,
      phase: 'queued',
    })
    expect(elapsedMs).toBeLessThan(100)
    // The tool resolved before the background admission even started its I/O.
    expect(calls.starts).toBe(0)
    expect(queue.receipt(SCOPE, 'req_generated_1')).toEqual(receipt)

    await admissionStarted.promise
    expect(queue.receipt(SCOPE, 'req_generated_1')).toMatchObject({
      status: 'submitted',
      durable: false,
      phase: 'queued',
    })
    admissionGate.resolve(undefined)
    await vi.waitFor(() => {
      expect(queue.receipt(SCOPE, 'req_generated_1')?.status).toBe('accepted')
    })
    expect(queue.receipt(SCOPE, 'req_generated_1')).toMatchObject({
      ok: true,
      requestId: 'req_generated_1',
      operation: 'start',
      status: 'accepted',
      durable: true,
      phase: 'admitted',
      runId: 'run-delayed',
      stepId: 'requirements',
    })
    expect(calls.starts).toBe(1)
    expect(calls.listRuns).toBe(1)
    expect(events.map((event) => event.status)).toEqual(['submitted', 'accepted'])
    expect(events.at(-1)).toMatchObject({
      status: 'accepted',
      durable: true,
      runId: 'run-delayed',
      stepId: 'requirements',
    })

    expect(queue.progress(SCOPE, 'req_generated_1', 'preparing-inputs')).toBe(true)
    expect(queue.receipt(SCOPE, 'req_generated_1')).toMatchObject({
      status: 'accepted',
      durable: true,
      phase: 'preparing-inputs',
      runId: 'run-delayed',
      stepId: 'requirements',
    })
    expect(events.at(-1)).toMatchObject({
      status: 'accepted',
      durable: true,
      phase: 'preparing-inputs',
      runId: 'run-delayed',
    })
    expect(queue.progress(SCOPE, 'req_generated_1', 'admitted')).toBe(false)
  })

  it('joins duplicate submitted requests by request identity and refuses requestId reuse', async () => {
    const admissionGate = deferred<void>()
    const { host, queue, events, calls } = fakeHost({
      start: async () => {
        await admissionGate.promise
        return { run: runFor('run-joined'), firstStep: 'requirements' }
      },
    })
    const args = { action: 'start', definitionId: 'model-start', requestId: 'req-join' }
    const first = await executeWorkflowsTool(args, host)
    const second = await executeWorkflowsTool(args, host)
    expect(JSON.parse(second)).toEqual(JSON.parse(first))
    expect(JSON.parse(second)).toMatchObject({
      status: 'submitted',
      durable: false,
      requestId: 'req-join',
    })
    await vi.waitFor(() => {
      expect(calls.starts).toBe(1)
    })
    const third = await executeWorkflowsTool(args, host)
    expect(JSON.parse(third)).toMatchObject({ status: 'submitted', durable: false })
    expect(calls.starts).toBe(1)
    await expect(
      executeWorkflowsTool({ ...args, change: 'different-request' }, host),
    ).rejects.toThrow(/already bound to a different workflow mutation/u)

    admissionGate.resolve(undefined)
    await vi.waitFor(() => {
      expect(queue.receipt(SCOPE, 'req-join')?.status).toBe('accepted')
    })
    const retried = await executeWorkflowsTool(args, host)
    expect(JSON.parse(retried)).toMatchObject({
      status: 'accepted',
      durable: true,
      requestId: 'req-join',
      runId: 'run-joined',
      stepId: 'requirements',
    })
    expect(calls.starts).toBe(1)
    expect(events.filter((event) => event.status === 'accepted')).toHaveLength(1)
  })

  it('accepts requestId only for start, resume, and cancel', () => {
    expect(
      parseWorkflowsToolArgs({
        action: 'start',
        definitionId: 'model-start',
        requestId: 'req-1',
      }),
    ).toMatchObject({ requestId: 'req-1' })
    expect(
      parseWorkflowsToolArgs({ action: 'resume', runId: 'run-1', requestId: 'req-2' }),
    ).toMatchObject({ requestId: 'req-2' })
    expect(
      parseWorkflowsToolArgs({ action: 'cancel', runId: 'run-1', requestId: 'req-3' }),
    ).toMatchObject({ requestId: 'req-3' })
    expect(() =>
      parseWorkflowsToolArgs({ action: 'status', runId: 'run-1', requestId: 'req-4' }),
    ).toThrow(/available only to start, resume, and cancel/u)
    expect(() =>
      parseWorkflowsToolArgs({
        action: 'start',
        definitionId: 'model-start',
        requestId: 'bad id',
      }),
    ).toThrow(/bounded plain identity/u)
    expect(() =>
      parseWorkflowsToolArgs({ action: 'start', all: true, requestId: 'req-5' }),
    ).toThrow(/batch start form/u)
  })

  it('queues resume admission and reports the resumed step once durable', async () => {
    const runs = [runFor('run-resume')]
    const admissionGate = deferred<void>()
    const { host, queue, calls } = fakeHost({
      runs,
      resume: async (runId) => {
        await admissionGate.promise
        return { run: runs.find((run) => run.id === runId) as WorkflowRun, stepId: 'requirements' }
      },
    })
    const text = await executeWorkflowsTool(
      { action: 'resume', runId: 'run-resume', requestId: 'req-resume' },
      host,
    )
    expect(JSON.parse(text)).toEqual({
      ok: true,
      requestId: 'req-resume',
      operation: 'resume',
      status: 'submitted',
      durable: false,
      phase: 'queued',
    })
    await vi.waitFor(() => {
      expect(calls.resumes).toBe(1)
    })
    expect(queue.receipt(SCOPE, 'req-resume')?.status).toBe('submitted')
    admissionGate.resolve(undefined)
    await vi.waitFor(() => {
      expect(queue.receipt(SCOPE, 'req-resume')?.status).toBe('accepted')
    })
    expect(queue.receipt(SCOPE, 'req-resume')).toMatchObject({
      status: 'accepted',
      durable: true,
      runId: 'run-resume',
      stepId: 'requirements',
      phase: 'admitted',
    })
  })

  it('cancels a run through background admission and never accepts a cancelled request', async () => {
    const runs = [runFor('run-cancel')]
    const cancelGate = deferred<void>()
    const { host, queue, calls } = fakeHost({
      runs,
      cancel: async (runId) => {
        await cancelGate.promise
        return runs.find((run) => run.id === runId) as WorkflowRun
      },
    })
    const cancelText = await executeWorkflowsTool(
      { action: 'cancel', runId: 'run-cancel', requestId: 'req-cancel-run' },
      host,
    )
    expect(JSON.parse(cancelText)).toEqual({
      ok: true,
      requestId: 'req-cancel-run',
      operation: 'cancel',
      status: 'submitted',
      durable: false,
      phase: 'queued',
    })
    expect(calls.cancels).toBe(0)
    await vi.waitFor(() => {
      expect(calls.cancels).toBe(1)
    })
    cancelGate.resolve(undefined)
    await vi.waitFor(() => {
      expect(queue.receipt(SCOPE, 'req-cancel-run')?.status).toBe('accepted')
    })
    expect(queue.receipt(SCOPE, 'req-cancel-run')).toMatchObject({
      status: 'accepted',
      durable: true,
      phase: 'cancelled',
      runId: 'run-cancel',
      operation: 'cancel',
    })
    expect(calls.cancels).toBe(1)
    expect(queue.progress(SCOPE, 'req-cancel-run', 'running')).toBe(false)

    const slowAdmission = deferred<void>()
    const early = fakeHost({
      start: async () => {
        await slowAdmission.promise
        return { run: runFor('run-late'), firstStep: 'requirements' }
      },
    })
    await executeWorkflowsTool(
      { action: 'start', definitionId: 'model-start', requestId: 'req-cancel-early' },
      early.host,
    )
    early.queue.cancelRequest(SCOPE, 'req-cancel-early', 'user stopped the request')
    expect(early.queue.receipt(SCOPE, 'req-cancel-early')).toMatchObject({
      status: 'cancelled',
      durable: false,
      phase: 'cancelled',
      reason: 'user stopped the request',
    })
    await new Promise((resolve) => setTimeout(resolve, 10))
    expect(early.calls.starts).toBe(0)
    expect(early.events.some((event) => event.status === 'accepted')).toBe(false)

    let inFlightSignal: AbortSignal | undefined
    const inFlight = fakeHost({
      start: async (_definition, _at, _selection, options) => {
        inFlightSignal = options?.signal
        await new Promise<void>((resolve) => {
          const signal = options?.signal
          if (signal?.aborted === true) {
            resolve()
            return
          }
          signal?.addEventListener('abort', () => resolve(), { once: true })
          void slowAdmission.promise.then(() => resolve())
        })
        if (options?.signal?.aborted === true) {
          throw new Error('the start admission was stopped before it persisted')
        }
        return { run: runFor('run-late'), firstStep: 'requirements' }
      },
    })
    await executeWorkflowsTool(
      { action: 'start', definitionId: 'model-start', requestId: 'req-cancel-running' },
      inFlight.host,
    )
    await vi.waitFor(() => {
      expect(inFlight.calls.starts).toBe(1)
    })
    inFlight.queue.cancelRequest(SCOPE, 'req-cancel-running', 'user stopped the request')
    expect(inFlightSignal?.aborted).toBe(true)
    await vi.waitFor(() => {
      expect(inFlight.queue.receipt(SCOPE, 'req-cancel-running')?.status).toBe('cancelled')
    })
    slowAdmission.resolve(undefined)
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(inFlight.queue.receipt(SCOPE, 'req-cancel-running')).toMatchObject({
      status: 'cancelled',
      durable: false,
      phase: 'cancelled',
      reason: 'user stopped the request',
    })
    expect(inFlight.events.some((event) => event.status === 'accepted')).toBe(false)
    expect(inFlight.queue.cancelRequest(SCOPE, 'req-cancel-running')).toMatchObject({
      status: 'cancelled',
    })
  })

  it('never reports a thrown, failed-run, or stale admission as accepted', async () => {
    const thrown = fakeHost({
      start: async () => {
        throw new Error('admission exploded')
      },
    })
    const startedText = await executeWorkflowsTool(
      { action: 'start', definitionId: 'model-start', requestId: 'req-fail' },
      thrown.host,
    )
    expect(JSON.parse(startedText)).toMatchObject({ status: 'submitted', durable: false })
    await vi.waitFor(() => {
      expect(thrown.queue.receipt(SCOPE, 'req-fail')?.status).toBe('failed')
    })
    expect(thrown.queue.receipt(SCOPE, 'req-fail')).toMatchObject({
      ok: false,
      status: 'failed',
      durable: false,
      phase: 'failed',
      requestId: 'req-fail',
      operation: 'start',
    })
    expect((thrown.queue.receipt(SCOPE, 'req-fail') as { reason?: string }).reason).toContain(
      'admission exploded',
    )
    expect(thrown.events.some((event) => event.status === 'accepted')).toBe(false)
    expect(thrown.queue.progress(SCOPE, 'req-fail', 'preparing-inputs')).toBe(false)

    const failedRun = fakeHost({
      start: async () => ({
        run: { ...runFor('run-failed'), status: 'failed', reason: 'the reviewer is unavailable' },
        firstStep: 'requirements',
      }),
    })
    await executeWorkflowsTool(
      { action: 'start', definitionId: 'model-start', requestId: 'req-failed-run' },
      failedRun.host,
    )
    await vi.waitFor(() => {
      expect(failedRun.queue.receipt(SCOPE, 'req-failed-run')?.status).toBe('failed')
    })
    expect(failedRun.queue.receipt(SCOPE, 'req-failed-run')).toMatchObject({
      ok: false,
      durable: false,
      status: 'failed',
    })
    expect(
      (failedRun.queue.receipt(SCOPE, 'req-failed-run') as { reason?: string }).reason,
    ).toContain('the reviewer is unavailable')
    expect(failedRun.events.some((event) => event.status === 'accepted')).toBe(false)

    const cancelledRun = fakeHost({
      start: async () => ({
        run: {
          ...runFor('run-cancelled'),
          status: 'cancelled',
          reason: 'cancelled before receipt publication',
        },
        firstStep: 'requirements',
      }),
    })
    await executeWorkflowsTool(
      { action: 'start', definitionId: 'model-start', requestId: 'req-cancelled-run' },
      cancelledRun.host,
    )
    await vi.waitFor(() => {
      expect(cancelledRun.queue.receipt(SCOPE, 'req-cancelled-run')?.status).toBe('cancelled')
    })
    expect(cancelledRun.queue.receipt(SCOPE, 'req-cancelled-run')).toMatchObject({
      ok: true,
      status: 'cancelled',
      durable: false,
      phase: 'cancelled',
      requestId: 'req-cancelled-run',
      operation: 'start',
    })
    expect(
      (cancelledRun.queue.receipt(SCOPE, 'req-cancelled-run') as { reason?: string }).reason,
    ).toContain('cancelled before receipt publication')
    expect(cancelledRun.events.some((event) => event.status === 'accepted')).toBe(false)

    const staleQueue = new WorkflowMutationQueue()
    const staleEvents: WorkflowsMutationReceipt[] = []
    staleQueue.subscribe((receipt) => {
      staleEvents.push(receipt)
    })
    staleQueue.enqueue({
      scope: SCOPE,
      requestId: 'req-stale',
      operation: 'start',
      fingerprint: 'op-stale',
      admit: async () => ({ status: 'stale', reason: 'session generation changed' }),
    })
    await vi.waitFor(() => {
      expect(staleQueue.receipt(SCOPE, 'req-stale')?.status).toBe('failed')
    })
    expect(staleQueue.receipt(SCOPE, 'req-stale')).toMatchObject({
      ok: false,
      durable: false,
      phase: 'failed',
    })
    expect(staleEvents.some((receipt) => receipt.status === 'accepted')).toBe(false)
  })

  it('rejects malformed admission results and requires a durable run identity', async () => {
    const queue = new WorkflowMutationQueue()
    const events: WorkflowsMutationReceipt[] = []
    queue.subscribe((receipt) => {
      events.push(receipt)
    })
    const enqueued = queue.enqueue({
      scope: SCOPE,
      requestId: 'req-bad',
      operation: 'start',
      fingerprint: 'op-bad',
      admit: async () => ({ status: 'accepted', runId: '', phase: 'admitted' }),
    })
    expect(enqueued).toMatchObject({
      ok: true,
      receipt: { status: 'submitted', durable: false },
    })
    await vi.waitFor(() => {
      expect(queue.receipt(SCOPE, 'req-bad')?.status).toBe('failed')
    })
    expect(queue.receipt(SCOPE, 'req-bad')).toMatchObject({
      ok: false,
      durable: false,
      phase: 'failed',
    })
    expect(events.some((receipt) => receipt.status === 'accepted')).toBe(false)

    queue.enqueue({
      scope: SCOPE,
      requestId: 'req-bad-phase',
      operation: 'start',
      fingerprint: 'op-bad-phase',
      admit: async () => ({ status: 'accepted', runId: 'run-bad', phase: 'queued' }),
    })
    await vi.waitFor(() => {
      expect(queue.receipt(SCOPE, 'req-bad-phase')?.status).toBe('failed')
    })
    expect(queue.receipt(SCOPE, 'req-bad-phase')).toMatchObject({ ok: false, durable: false })
    expect(events.some((receipt) => receipt.status === 'accepted')).toBe(false)
  })

  it('stops pending and in-flight admissions on restart without publishing a late accepted receipt', async () => {
    const admissionGate = deferred<void>()
    const admissionStarted = deferred<AbortSignal | undefined>()
    const first = fakeHost({
      start: async (_definition, _at, _selection, options) => {
        admissionStarted.resolve(options?.signal)
        await new Promise<void>((resolve) => {
          const signal = options?.signal
          if (signal?.aborted === true) {
            resolve()
            return
          }
          signal?.addEventListener('abort', () => resolve(), { once: true })
          void admissionGate.promise.then(() => resolve())
        })
        if (options?.signal?.aborted === true) {
          throw new Error('the host stopped the start admission')
        }
        return { run: runFor('run-restart-late'), firstStep: 'requirements' }
      },
    })
    await executeWorkflowsTool(
      { action: 'start', definitionId: 'model-start', requestId: 'req-restart' },
      first.host,
    )
    await vi.waitFor(() => {
      expect(first.calls.starts).toBe(1)
    })
    const signal = await admissionStarted.promise
    expect(signal?.aborted).toBe(false)
    first.queue.stop('host restarted')
    expect(signal?.aborted).toBe(true)
    await vi.waitFor(() => {
      expect(first.queue.receipt(SCOPE, 'req-restart')?.status).toBe('cancelled')
    })
    expect(first.queue.receipt(SCOPE, 'req-restart')).toMatchObject({
      status: 'cancelled',
      durable: false,
      phase: 'cancelled',
      reason: 'host restarted',
    })
    admissionGate.resolve(undefined)
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(first.queue.receipt(SCOPE, 'req-restart')).toMatchObject({
      status: 'cancelled',
      durable: false,
    })
    expect(first.events.some((event) => event.status === 'accepted')).toBe(false)
    await expect(
      executeWorkflowsTool({ action: 'start', definitionId: 'model-start' }, first.host),
    ).rejects.toThrow(/queue is stopped/u)

    const second = fakeHost()
    const fresh = await executeWorkflowsTool(
      { action: 'start', definitionId: 'model-start', requestId: 'req-after-restart' },
      second.host,
    )
    expect(JSON.parse(fresh)).toMatchObject({
      status: 'submitted',
      requestId: 'req-after-restart',
    })
    await vi.waitFor(() => {
      expect(second.queue.receipt(SCOPE, 'req-after-restart')?.status).toBe('accepted')
    })
    expect(second.queue.receipt(SCOPE, 'req-restart')).toBeUndefined()
  })

  it('bounds pending admissions and retained receipts while freeing cancelled queue entries', async () => {
    const admissionGate = deferred<void>()
    let nextId = 0
    const queue = new WorkflowMutationQueue({
      maxConcurrent: 1,
      maxPending: 2,
      maxReceipts: 2,
      idFactory: () => `req_${String(++nextId)}`,
    })
    const calls: string[] = []
    const admit = (label: string) => async (): Promise<WorkflowsMutationAdmission> => {
      calls.push(`start:${label}`)
      await admissionGate.promise
      calls.push(`end:${label}`)
      return { status: 'accepted', runId: `run-${label}`, phase: 'admitted' }
    }
    const first = queue.enqueue({
      scope: SCOPE,
      operation: 'start',
      fingerprint: 'op-1',
      admit: admit('one'),
    })
    expect(first).toMatchObject({ ok: true, joined: false })
    const second = queue.enqueue({
      scope: SCOPE,
      operation: 'start',
      fingerprint: 'op-2',
      admit: admit('two'),
    })
    expect(second).toMatchObject({
      ok: true,
      receipt: { requestId: 'req_2', status: 'submitted' },
    })
    const full = queue.enqueue({
      scope: SCOPE,
      operation: 'start',
      fingerprint: 'op-3',
      admit: admit('three'),
    })
    expect(full).toMatchObject({ ok: false, reason: 'queue_full', retryable: true })
    if (!full.ok) expect(full.message).toContain('queue is full')

    expect(queue.cancelRequest(SCOPE, 'req_2')).toMatchObject({
      status: 'cancelled',
      durable: false,
    })
    await new Promise((resolve) => setTimeout(resolve, 10))
    expect(calls).toEqual(['start:one'])
    const third = queue.enqueue({
      scope: SCOPE,
      requestId: 'req_3',
      operation: 'start',
      fingerprint: 'op-3',
      admit: admit('three'),
    })
    expect(third).toMatchObject({
      ok: true,
      receipt: { requestId: 'req_3', status: 'submitted' },
    })
    admissionGate.resolve(undefined)
    await vi.waitFor(() => {
      expect(queue.receipt(SCOPE, 'req_3')?.status).toBe('accepted')
    })
    expect(calls).toEqual(['start:one', 'end:one', 'start:three', 'end:three'])
    expect(queue.receipt(SCOPE, 'req_1')?.status).toBe('accepted')
    expect(queue.receipt(SCOPE, 'req_2')).toBeUndefined()
    expect(queue.receipt(SCOPE, 'req_3')?.status).toBe('accepted')
    expect(queue.receipt(SCOPE, 'req_missing')).toBeUndefined()

    // An accepted run is not terminal: its receipt must not be evicted to make room.
    const activeFull = queue.enqueue({
      scope: SCOPE,
      requestId: 'req_4',
      operation: 'resume',
      fingerprint: 'op-4',
      admit: async () => ({ status: 'accepted', runId: 'run-4', phase: 'admitted' }),
    })
    expect(activeFull).toMatchObject({ ok: false, reason: 'queue_full', retryable: true })
    expect(queue.receipt(SCOPE, 'req_1')?.status).toBe('accepted')
    expect(queue.receipt(SCOPE, 'req_3')?.status).toBe('accepted')
    expect(queue.progress(SCOPE, 'req_1', 'completed')).toBe(true)
    const fourth = queue.enqueue({
      scope: SCOPE,
      requestId: 'req_4',
      operation: 'resume',
      fingerprint: 'op-4',
      admit: async () => ({ status: 'accepted', runId: 'run-4', phase: 'admitted' }),
    })
    expect(fourth).toMatchObject({
      ok: true,
      receipt: { requestId: 'req_4', status: 'submitted' },
    })
    await vi.waitFor(() => {
      expect(queue.receipt(SCOPE, 'req_4')?.status).toBe('accepted')
    })
    expect(queue.receipt(SCOPE, 'req_1')).toBeUndefined()
    expect(queue.receipt(SCOPE, 'req_3')?.status).toBe('accepted')
  })

  it('evicts only terminal receipts and accepts a reused requestId as a fresh request', async () => {
    const queue = new WorkflowMutationQueue({
      maxConcurrent: 2,
      maxPending: 2,
      maxReceipts: 2,
    })
    let admits = 0
    const admit = (runId: string) => async (): Promise<WorkflowsMutationAdmission> => {
      admits += 1
      return { status: 'accepted', runId, phase: 'admitted' }
    }
    expect(
      queue.enqueue({
        scope: SCOPE,
        requestId: 'req-reuse',
        operation: 'start',
        fingerprint: 'op-reuse',
        admit: admit('run-first'),
      }),
    ).toMatchObject({ ok: true, joined: false })
    await vi.waitFor(() => {
      expect(queue.receipt(SCOPE, 'req-reuse')?.status).toBe('accepted')
    })
    expect(
      queue.enqueue({
        scope: SCOPE,
        requestId: 'req-other',
        operation: 'start',
        fingerprint: 'op-other',
        admit: admit('run-other'),
      }),
    ).toMatchObject({ ok: true, joined: false })
    await vi.waitFor(() => {
      expect(queue.receipt(SCOPE, 'req-other')?.status).toBe('accepted')
    })
    const blocked = queue.enqueue({
      scope: SCOPE,
      requestId: 'req-blocked',
      operation: 'start',
      fingerprint: 'op-blocked',
      admit: admit('run-blocked'),
    })
    expect(blocked).toMatchObject({ ok: false, reason: 'queue_full', retryable: true })
    expect(admits).toBe(2)
    expect(queue.progress(SCOPE, 'req-reuse', 'completed')).toBe(true)
    expect(
      queue.enqueue({
        scope: SCOPE,
        requestId: 'req-third',
        operation: 'start',
        fingerprint: 'op-third',
        admit: admit('run-third'),
      }),
    ).toMatchObject({ ok: true, joined: false })
    await vi.waitFor(() => {
      expect(queue.receipt(SCOPE, 'req-third')?.status).toBe('accepted')
    })
    expect(queue.receipt(SCOPE, 'req-reuse')).toBeUndefined()
    expect(queue.receipt(SCOPE, 'req-other')?.status).toBe('accepted')
    // Free a slot from the remaining terminal receipt and register the same id fresh.
    expect(queue.progress(SCOPE, 'req-other', 'completed')).toBe(true)
    const again = queue.enqueue({
      scope: SCOPE,
      requestId: 'req-reuse',
      operation: 'cancel',
      fingerprint: 'op-cancel',
      admit: async () => {
        admits += 1
        return { status: 'accepted', runId: 'run-cancel', phase: 'cancelled' }
      },
    })
    expect(again).toMatchObject({ ok: true, joined: false })
    await vi.waitFor(() => {
      expect(queue.receipt(SCOPE, 'req-reuse')).toMatchObject({
        status: 'accepted',
        phase: 'cancelled',
        runId: 'run-cancel',
      })
    })
    expect(admits).toBe(4)
  })

  it('frees all 1024 interrupted run receipts for new resume and cancel requests', async () => {
    const queue = new WorkflowMutationQueue({
      maxConcurrent: 1024,
      maxPending: 1024,
    })
    let resumes = 0
    let cancels = 0
    for (let index = 0; index < 1024; index += 1) {
      expect(
        queue.enqueue({
          scope: SCOPE,
          requestId: `req-interrupted-${String(index)}`,
          operation: 'start',
          fingerprint: `op-start-${String(index)}`,
          admit: async () => ({
            status: 'accepted',
            runId: `run-${String(index)}`,
            phase: 'admitted',
          }),
        }),
      ).toMatchObject({ ok: true, joined: false })
    }
    await vi.waitFor(
      () => {
        for (let index = 0; index < 1024; index += 1) {
          expect(queue.receipt(SCOPE, `req-interrupted-${String(index)}`)?.status).toBe('accepted')
        }
      },
      { timeout: 10_000, interval: 10 },
    )
    const blocked = queue.enqueue({
      scope: SCOPE,
      requestId: 'req-blocked-delivery',
      operation: 'resume',
      fingerprint: 'op-blocked-delivery',
      admit: async () => ({ status: 'accepted', runId: 'run-blocked', phase: 'admitted' }),
    })
    expect(blocked).toMatchObject({ ok: false, reason: 'queue_full', retryable: true })
    for (let index = 0; index < 1024; index += 1) {
      expect(
        queue.progress(SCOPE, `req-interrupted-${String(index)}`, 'interrupted', 'session ended'),
      ).toBe(true)
    }
    expect(queue.receipt(SCOPE, 'req-interrupted-0')).toMatchObject({
      status: 'accepted',
      durable: true,
      phase: 'interrupted',
      runId: 'run-0',
    })
    const resume = queue.enqueue({
      scope: SCOPE,
      requestId: 'req-resume-after-interrupt',
      operation: 'resume',
      fingerprint: 'op-resume-after-interrupt',
      admit: async () => {
        resumes += 1
        return { status: 'accepted', runId: 'run-resumed', phase: 'admitted' }
      },
    })
    expect(resume).toMatchObject({ ok: true, joined: false })
    const cancel = queue.enqueue({
      scope: SCOPE,
      requestId: 'req-cancel-after-interrupt',
      operation: 'cancel',
      fingerprint: 'op-cancel-after-interrupt',
      admit: async () => {
        cancels += 1
        return { status: 'accepted', runId: 'run-cancelled', phase: 'cancelled' }
      },
    })
    expect(cancel).toMatchObject({ ok: true, joined: false })
    await vi.waitFor(() => {
      expect(queue.receipt(SCOPE, 'req-resume-after-interrupt')).toMatchObject({
        status: 'accepted',
        runId: 'run-resumed',
      })
      expect(queue.receipt(SCOPE, 'req-cancel-after-interrupt')).toMatchObject({
        status: 'accepted',
        phase: 'cancelled',
        runId: 'run-cancelled',
      })
    })
    expect(resumes).toBe(1)
    expect(cancels).toBe(1)
    expect(queue.receipt(SCOPE, 'req-interrupted-0')).toBeUndefined()
  })

  it('isolates requestId dedupe and receipt lookup by workspace and session', async () => {
    const shared = new WorkflowMutationQueue()
    const runA = runFor('run-a')
    const runB = runFor('run-b')
    const runC = runFor('run-c')
    const a = fakeHost({
      queue: shared,
      workspace: '/workspace-a',
      session: 'session-1',
      start: async () => ({ run: runA, firstStep: 'requirements' }),
    })
    const b = fakeHost({
      queue: shared,
      workspace: '/workspace-a',
      session: 'session-2',
      start: async () => ({ run: runB, firstStep: 'requirements' }),
    })
    const c = fakeHost({
      queue: shared,
      workspace: '/workspace-b',
      session: 'session-1',
      definitions: [modelDefinition('other-start')],
      start: async () => ({ run: runC, firstStep: 'requirements' }),
    })
    const args = { action: 'start', definitionId: 'model-start', requestId: 'req-shared' }
    const [first, second, third] = await Promise.all([
      executeWorkflowsTool(args, a.host),
      executeWorkflowsTool(args, b.host),
      executeWorkflowsTool({ ...args, definitionId: 'other-start' }, c.host),
    ])
    for (const text of [first, second, third]) {
      expect(JSON.parse(text)).toMatchObject({
        requestId: 'req-shared',
        status: 'submitted',
        durable: false,
      })
    }
    await vi.waitFor(() => {
      expect(shared.receipt(a.scope, 'req-shared')).toMatchObject({
        status: 'accepted',
        runId: 'run-a',
      })
      expect(shared.receipt(b.scope, 'req-shared')).toMatchObject({
        status: 'accepted',
        runId: 'run-b',
      })
      expect(shared.receipt(c.scope, 'req-shared')).toMatchObject({
        status: 'accepted',
        runId: 'run-c',
      })
    })
    expect([a.calls.starts, b.calls.starts, c.calls.starts]).toEqual([1, 1, 1])
    const retried = await executeWorkflowsTool(args, a.host)
    expect(JSON.parse(retried)).toMatchObject({ status: 'accepted', runId: 'run-a' })
    expect(a.calls.starts).toBe(1)
  })

  it('aborts a delayed admission before durable work and defers its cancelled receipt', async () => {
    const queue = new WorkflowMutationQueue()
    const events: WorkflowsMutationReceipt[] = []
    queue.subscribe((receipt) => {
      events.push(receipt)
    })
    const admissionStarted = deferred<void>()
    const release = deferred<void>()
    let signalSeen: AbortSignal | undefined
    let sideEffect = false
    queue.enqueue({
      scope: SCOPE,
      requestId: 'req-late-cancel',
      operation: 'start',
      fingerprint: 'op-late-cancel',
      admit: async (signal) => {
        signalSeen = signal
        admissionStarted.resolve(undefined)
        await release.promise
        if (signal.aborted) return { status: 'cancelled', reason: 'stopped before write' }
        sideEffect = true
        return { status: 'accepted', runId: 'run-late-cancel', phase: 'admitted' }
      },
    })
    await admissionStarted.promise
    const pending = queue.cancelRequest(SCOPE, 'req-late-cancel', 'user stopped the request')
    expect(pending?.status).toBe('submitted')
    expect(queue.receipt(SCOPE, 'req-late-cancel')?.status).toBe('submitted')
    expect(signalSeen?.aborted).toBe(true)
    release.resolve(undefined)
    await vi.waitFor(() => {
      expect(queue.receipt(SCOPE, 'req-late-cancel')?.status).toBe('cancelled')
    })
    expect(sideEffect).toBe(false)
    expect(queue.receipt(SCOPE, 'req-late-cancel')).toMatchObject({
      status: 'cancelled',
      durable: false,
      phase: 'cancelled',
      reason: 'user stopped the request',
    })
    expect(events.some((event) => event.status === 'accepted')).toBe(false)
  })

  it('never records cancelled when an in-flight admission already persisted a side effect', async () => {
    const queue = new WorkflowMutationQueue()
    const events: WorkflowsMutationReceipt[] = []
    queue.subscribe((receipt) => {
      events.push(receipt)
    })
    const admissionStarted = deferred<void>()
    const release = deferred<void>()
    let sideEffect = false
    queue.enqueue({
      scope: SCOPE,
      requestId: 'req-persisted',
      operation: 'start',
      fingerprint: 'op-persisted',
      admit: async () => {
        admissionStarted.resolve(undefined)
        await release.promise
        sideEffect = true
        return { status: 'accepted', runId: 'run-persisted', phase: 'admitted' }
      },
    })
    await admissionStarted.promise
    queue.cancelRequest(SCOPE, 'req-persisted', 'too late')
    expect(queue.receipt(SCOPE, 'req-persisted')?.status).toBe('submitted')
    release.resolve(undefined)
    await vi.waitFor(() => {
      expect(queue.receipt(SCOPE, 'req-persisted')?.status).toBe('accepted')
    })
    expect(sideEffect).toBe(true)
    expect(queue.receipt(SCOPE, 'req-persisted')).toMatchObject({
      status: 'accepted',
      durable: true,
      runId: 'run-persisted',
    })
    expect(events.some((event) => event.status === 'cancelled')).toBe(false)
  })

  it('aborts a start admission waiting on an await when the queue stops', async () => {
    const queue = new WorkflowMutationQueue()
    const events: WorkflowsMutationReceipt[] = []
    queue.subscribe((receipt) => {
      events.push(receipt)
    })
    const admissionStarted = deferred<void>()
    let observedSignal: AbortSignal | undefined
    let sideEffect = false
    queue.enqueue({
      scope: SCOPE,
      requestId: 'req-stop-start',
      operation: 'start',
      fingerprint: 'op-stop-start',
      admit: async (signal) => {
        observedSignal = signal
        admissionStarted.resolve(undefined)
        await new Promise<void>((resolve) => {
          if (signal.aborted) {
            resolve()
            return
          }
          signal.addEventListener('abort', () => resolve(), { once: true })
        })
        if (signal.aborted) {
          return { status: 'cancelled', reason: 'the workflows host was disposed' }
        }
        sideEffect = true
        return { status: 'accepted', runId: 'run-after-stop', phase: 'admitted' }
      },
    })
    await admissionStarted.promise
    expect(observedSignal?.aborted).toBe(false)
    queue.stop('the workflows host was disposed')
    expect(observedSignal?.aborted).toBe(true)
    await vi.waitFor(() => {
      expect(queue.receipt(SCOPE, 'req-stop-start')?.status).toBe('cancelled')
    })
    expect(queue.receipt(SCOPE, 'req-stop-start')).toMatchObject({
      status: 'cancelled',
      durable: false,
      phase: 'cancelled',
      reason: 'the workflows host was disposed',
    })
    expect(sideEffect).toBe(false)
    expect(events.some((event) => event.status === 'accepted')).toBe(false)
  })

  it('honors a terminal run status before publishing accepted for its submitted request', async () => {
    const queue = new WorkflowMutationQueue()
    const events: WorkflowsMutationReceipt[] = []
    queue.subscribe((receipt) => {
      events.push(receipt)
    })
    const admissionStarted = deferred<void>()
    const release = deferred<void>()
    queue.enqueue({
      scope: SCOPE,
      requestId: 'req-run-terminal',
      operation: 'start',
      fingerprint: 'op-run-terminal',
      admit: async () => {
        admissionStarted.resolve(undefined)
        await release.promise
        return { status: 'accepted', runId: 'run-terminal', phase: 'admitted' }
      },
    })
    await admissionStarted.promise
    expect(queue.progress(SCOPE, 'req-run-terminal', 'cancelled', 'the run was cancelled')).toBe(
      true,
    )
    expect(queue.receipt(SCOPE, 'req-run-terminal')).toMatchObject({
      status: 'cancelled',
      durable: false,
      phase: 'cancelled',
      reason: 'the run was cancelled',
    })
    release.resolve(undefined)
    await new Promise((resolve) => setTimeout(resolve, 10))
    expect(queue.receipt(SCOPE, 'req-run-terminal')).toMatchObject({ status: 'cancelled' })
    expect(events.some((event) => event.status === 'accepted')).toBe(false)
  })
})
