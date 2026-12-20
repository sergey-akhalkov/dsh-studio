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
} from '../../src/host/tools.ts'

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
  readonly queueOptions?: WorkflowMutationQueueOptions
  readonly start?: (
    definition: Definition,
    at: number,
    selection?: Selection,
  ) => Promise<{ readonly run: WorkflowRun; readonly firstStep: string; readonly reused?: boolean }>
  readonly resume?: (
    runId: string,
    at: number,
  ) => Promise<{ readonly run: WorkflowRun; readonly stepId: string }>
  readonly cancel?: (runId: string, at: number) => Promise<WorkflowRun>
  readonly questions?: WorkflowsToolHost['questions']
}

function fakeHost(options: FakeHostOptions = {}) {
  const queue = new WorkflowMutationQueue(options.queueOptions)
  const events: WorkflowsMutationReceipt[] = []
  queue.subscribe((receipt) => {
    events.push(receipt)
  })
  const calls = { starts: 0, resumes: 0, cancels: 0, listRuns: 0 }
  const runs = options.runs ?? []
  const host: WorkflowsToolHost = {
    workspace: '/workspace',
    session: 'session-1',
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
    startRun: async (entry, at, selection) => {
      calls.starts += 1
      if (options.start !== undefined) return await options.start(entry, at, selection)
      const run = runFor(`run-${String(calls.starts)}`)
      runs.push(run)
      return { run, firstStep: entry.steps[0]?.id ?? 'requirements' }
    },
    resumeRun: async (runId, at) => {
      calls.resumes += 1
      if (options.resume !== undefined) return await options.resume(runId, at)
      const run = runs.find((entry) => entry.id === runId)
      if (run === undefined) throw new Error('run is unavailable')
      return { run, stepId: 'requirements' }
    },
    cancelRun: async (runId, at) => {
      calls.cancels += 1
      if (options.cancel !== undefined) return await options.cancel(runId, at)
      const run = runs.find((entry) => entry.id === runId)
      if (run === undefined) throw new Error('run is unavailable')
      return run
    },
    ...(options.questions === undefined ? {} : { questions: options.questions }),
    enqueueWorkflowsMutation: (mutation) => queue.enqueue(mutation),
  }
  return { host, queue, events, calls, runs }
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
    expect(queue.receipt('req_generated_1')).toEqual(receipt)

    await admissionStarted.promise
    expect(queue.receipt('req_generated_1')).toMatchObject({
      status: 'submitted',
      durable: false,
      phase: 'queued',
    })
    admissionGate.resolve(undefined)
    await vi.waitFor(() => {
      expect(queue.receipt('req_generated_1')?.status).toBe('accepted')
    })
    expect(queue.receipt('req_generated_1')).toMatchObject({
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

    expect(queue.progress('req_generated_1', 'preparing-inputs')).toBe(true)
    expect(queue.receipt('req_generated_1')).toMatchObject({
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
    expect(queue.progress('req_generated_1', 'admitted')).toBe(false)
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
      expect(queue.receipt('req-join')?.status).toBe('accepted')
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
    expect(queue.receipt('req-resume')?.status).toBe('submitted')
    admissionGate.resolve(undefined)
    await vi.waitFor(() => {
      expect(queue.receipt('req-resume')?.status).toBe('accepted')
    })
    expect(queue.receipt('req-resume')).toMatchObject({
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
      expect(queue.receipt('req-cancel-run')?.status).toBe('accepted')
    })
    expect(queue.receipt('req-cancel-run')).toMatchObject({
      status: 'accepted',
      durable: true,
      phase: 'cancelled',
      runId: 'run-cancel',
      operation: 'cancel',
    })
    expect(calls.cancels).toBe(1)
    expect(queue.progress('req-cancel-run', 'running')).toBe(false)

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
    early.queue.cancelRequest('req-cancel-early', 'user stopped the request')
    expect(early.queue.receipt('req-cancel-early')).toMatchObject({
      status: 'cancelled',
      durable: false,
      phase: 'cancelled',
      reason: 'user stopped the request',
    })
    await new Promise((resolve) => setTimeout(resolve, 10))
    expect(early.calls.starts).toBe(0)
    expect(early.events.some((event) => event.status === 'accepted')).toBe(false)

    const inFlight = fakeHost({
      start: async () => {
        await slowAdmission.promise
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
    inFlight.queue.cancelRequest('req-cancel-running', 'user stopped the request')
    slowAdmission.resolve(undefined)
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(inFlight.queue.receipt('req-cancel-running')).toMatchObject({
      status: 'cancelled',
      durable: false,
      phase: 'cancelled',
      reason: 'user stopped the request',
    })
    expect(inFlight.events.some((event) => event.status === 'accepted')).toBe(false)
    expect(inFlight.queue.cancelRequest('req-cancel-running')).toMatchObject({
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
      expect(thrown.queue.receipt('req-fail')?.status).toBe('failed')
    })
    expect(thrown.queue.receipt('req-fail')).toMatchObject({
      ok: false,
      status: 'failed',
      durable: false,
      phase: 'failed',
      requestId: 'req-fail',
      operation: 'start',
    })
    expect((thrown.queue.receipt('req-fail') as { reason?: string }).reason).toContain(
      'admission exploded',
    )
    expect(thrown.events.some((event) => event.status === 'accepted')).toBe(false)
    expect(thrown.queue.progress('req-fail', 'preparing-inputs')).toBe(false)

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
      expect(failedRun.queue.receipt('req-failed-run')?.status).toBe('failed')
    })
    expect(failedRun.queue.receipt('req-failed-run')).toMatchObject({
      ok: false,
      durable: false,
      status: 'failed',
    })
    expect((failedRun.queue.receipt('req-failed-run') as { reason?: string }).reason).toContain(
      'the reviewer is unavailable',
    )
    expect(failedRun.events.some((event) => event.status === 'accepted')).toBe(false)

    const staleQueue = new WorkflowMutationQueue()
    const staleEvents: WorkflowsMutationReceipt[] = []
    staleQueue.subscribe((receipt) => {
      staleEvents.push(receipt)
    })
    staleQueue.enqueue({
      requestId: 'req-stale',
      operation: 'start',
      fingerprint: 'op-stale',
      admit: async () => ({ status: 'stale', reason: 'session generation changed' }),
    })
    await vi.waitFor(() => {
      expect(staleQueue.receipt('req-stale')?.status).toBe('failed')
    })
    expect(staleQueue.receipt('req-stale')).toMatchObject({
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
      expect(queue.receipt('req-bad')?.status).toBe('failed')
    })
    expect(queue.receipt('req-bad')).toMatchObject({
      ok: false,
      durable: false,
      phase: 'failed',
    })
    expect(events.some((receipt) => receipt.status === 'accepted')).toBe(false)

    queue.enqueue({
      requestId: 'req-bad-phase',
      operation: 'start',
      fingerprint: 'op-bad-phase',
      admit: async () => ({ status: 'accepted', runId: 'run-bad', phase: 'queued' }),
    })
    await vi.waitFor(() => {
      expect(queue.receipt('req-bad-phase')?.status).toBe('failed')
    })
    expect(queue.receipt('req-bad-phase')).toMatchObject({ ok: false, durable: false })
    expect(events.some((receipt) => receipt.status === 'accepted')).toBe(false)
  })

  it('stops pending and in-flight admissions on restart without publishing a late accepted receipt', async () => {
    const admissionGate = deferred<void>()
    const first = fakeHost({
      start: async () => {
        await admissionGate.promise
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
    first.queue.stop('host restarted')
    expect(first.queue.receipt('req-restart')).toMatchObject({
      status: 'cancelled',
      durable: false,
      phase: 'cancelled',
      reason: 'host restarted',
    })
    admissionGate.resolve(undefined)
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(first.queue.receipt('req-restart')).toMatchObject({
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
      expect(second.queue.receipt('req-after-restart')?.status).toBe('accepted')
    })
    expect(second.queue.receipt('req-restart')).toBeUndefined()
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
      operation: 'start',
      fingerprint: 'op-1',
      admit: admit('one'),
    })
    expect(first).toMatchObject({ ok: true, joined: false })
    const second = queue.enqueue({
      operation: 'start',
      fingerprint: 'op-2',
      admit: admit('two'),
    })
    expect(second).toMatchObject({
      ok: true,
      receipt: { requestId: 'req_2', status: 'submitted' },
    })
    const full = queue.enqueue({
      operation: 'start',
      fingerprint: 'op-3',
      admit: admit('three'),
    })
    expect(full).toMatchObject({ ok: false, reason: 'queue_full', retryable: true })
    if (!full.ok) expect(full.message).toContain('queue is full')

    expect(queue.cancelRequest('req_2')).toMatchObject({
      status: 'cancelled',
      durable: false,
    })
    await new Promise((resolve) => setTimeout(resolve, 10))
    expect(calls).toEqual(['start:one'])
    const third = queue.enqueue({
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
      expect(queue.receipt('req_3')?.status).toBe('accepted')
    })
    expect(calls).toEqual(['start:one', 'end:one', 'start:three', 'end:three'])
    expect(queue.receipt('req_1')?.status).toBe('accepted')
    expect(queue.receipt('req_2')).toBeUndefined()
    expect(queue.receipt('req_3')?.status).toBe('accepted')
    expect(queue.receipt('req_missing')).toBeUndefined()

    queue.enqueue({
      requestId: 'req_4',
      operation: 'resume',
      fingerprint: 'op-4',
      admit: async () => ({ status: 'accepted', runId: 'run-4', phase: 'admitted' }),
    })
    await vi.waitFor(() => {
      expect(queue.receipt('req_4')?.status).toBe('accepted')
    })
    expect(queue.receipt('req_1')).toBeUndefined()
    expect(queue.receipt('req_3')?.status).toBe('accepted')
  })
})
