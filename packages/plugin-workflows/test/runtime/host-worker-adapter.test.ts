import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { hashSpecArtifactFiles, reviewDigest, verifyEvidence } from '../../src/host/evidence.ts'
import { EMPTY_EXECUTION_REGISTRY } from '../../src/host/execution/contracts.ts'
import {
  reconcileAssessmentObligations,
  recoverChangeLead,
  recoverExecution,
} from '../../src/host/execution/recovery.ts'
import { defaultGit, worktreeDigest } from '../../src/host/git.ts'
import { HostAuth } from '../../src/host/host-auth.ts'
import { renderActiveRunsContext } from '../../src/host/prompt.ts'
import { ReviewContextPlanner } from '../../src/host/review/reviewer-efficiency.ts'
import { snapshotKey } from '../../src/host/review/snapshot-cache.ts'
import { changedInputPaths, signatureHash } from '../../src/host/review-snapshot.ts'
import { createRun, type WorkflowRun, writeRun } from '../../src/host/runs.ts'
import {
  HostWorkerAdapter,
  type HostWorkerAdapterOptions,
} from '../../src/host/runtime/host-worker-adapter.ts'
import { RuntimeJournal } from '../../src/host/runtime/journal.ts'
import {
  type PROJECTION_EXCHANGE_VERSION,
  signProjection,
  verifySignedProjection,
} from '../../src/host/runtime/projection-exchange.ts'
import { executeHeavyTask } from '../../src/host/runtime/worker-entry.ts'
import { type ReviewContextResult, WorkerRuntime } from '../../src/host/runtime/worker-runtime.ts'
import { classifyIntent } from '../../src/host/triggers.ts'

// Worker threads do not use Vite's TypeScript transform. Tests spawn the compiled
// lib/runtime/worker-entry.js, so run `pnpm build` before this suite.
const workerEntry = new URL('../../lib/runtime/worker-entry.js', import.meta.url)

const adapters: HostWorkerAdapter[] = []
const runtimes: WorkerRuntime[] = []
const temporaryDirectories: string[] = []

function createAdapter(options: HostWorkerAdapterOptions = {}): HostWorkerAdapter {
  if (!existsSync(workerEntry)) {
    throw new Error('worker adapter tests need lib/runtime/worker-entry.js; run `pnpm build`')
  }
  const adapter = new HostWorkerAdapter({ workerEntry, ...options })
  adapters.push(adapter)
  return adapter
}

function createRuntime(): WorkerRuntime {
  const runtime = new WorkerRuntime({ workerEntry })
  runtimes.push(runtime)
  return runtime
}

async function temporaryDirectory(prefix: string): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), prefix))
  temporaryDirectories.push(directory)
  return directory
}

afterEach(async () => {
  for (const adapter of adapters.splice(0)) await adapter.dispose()
  for (const runtime of runtimes.splice(0)) await runtime.dispose()
  for (const directory of temporaryDirectories.splice(0)) {
    await rm(directory, { recursive: true, force: true }).catch(() => undefined)
  }
})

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

async function waitFor(predicate: () => boolean, label: string): Promise<void> {
  const deadline = Date.now() + 15_000
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${label}`)
    await new Promise<void>((resolve) => setTimeout(resolve, 2))
  }
}

describe('HostWorkerAdapter', () => {
  it('runs CPU-heavy review context preparation off the main event loop', async () => {
    const adapter = createAdapter({ maxHeavyWorkers: 1 })
    const runtime = createRuntime()
    const coordinatorActor = runtime.actor('ws-cpu-coordinator')
    const largeDiff = 'x'.repeat(8 * 1024 * 1024)
    const input = {
      changedFiles: [{ path: 'src/large.ts', diff: largeDiff }],
      evidence: [],
      mandatoryPaths: [],
      mandatoryEvidenceIds: [],
    }
    let settled = false
    let ticksWhileRunning = 0
    let maxGapMs = 0
    let lastTick = performance.now()
    const timer = setInterval(() => {
      const now = performance.now()
      maxGapMs = Math.max(maxGapMs, now - lastTick)
      lastTick = now
      if (!settled) ticksWhileRunning += 1
    }, 2)
    try {
      const taskPromise = adapter
        .runTaskAs<ReviewContextResult>('review/context', { input })
        .finally(() => {
          settled = true
        })
      const pong = await coordinatorActor.ping()
      expect(pong.workspaceId).toBe('ws-cpu-coordinator')
      const result = await taskPromise
      const expected = new ReviewContextPlanner().plan(input)
      expect(result.files).toEqual(expected.files)
      expect(result.evidence).toEqual(expected.evidence)
      expect(result.sizeBytes).toBe(expected.sizeBytes)
      expect(result.estimatedTokens).toBe(expected.estimatedTokens)
      expect(result.prompt).toBe(expected.prompt)
    } finally {
      clearInterval(timer)
    }
    expect(ticksWhileRunning).toBeGreaterThan(0)
    expect(maxGapMs).toBeLessThan(2000)
    expect(adapter.stats().heavyWorkers).toBe(1)
  })

  it('keeps a coordinator actor responsive while adapter heavy jobs are blocked', async () => {
    const adapter = createAdapter({ maxHeavyWorkers: 1 })
    const runtime = createRuntime()
    const actor = runtime.actor('ws-adapter-responsive')
    const actions: unknown[] = []
    runtime.setHostActionHandler((action) => {
      actions.push(action)
    })
    const gate = sharedGate()
    const blocked = adapter.runTask('wait', {
      shared: gate.shared,
      started: gate.started,
      timeoutMs: 30_000,
    })
    await waitFor(() => Atomics.load(gate.startedView, 0) === 1, 'blocking heavy task')
    const startedAt = performance.now()
    let timerTicked = false
    const timer = new Promise<void>((resolve) => {
      setTimeout(() => {
        timerTicked = true
        resolve()
      }, 10)
    })
    expect(
      actor.submit({ eventId: 'while-worker-blocked', sequence: 0, kind: 'test/event' }),
    ).toEqual({ ok: true })
    const pong = await actor.ping()
    await timer
    expect(timerTicked).toBe(true)
    expect(performance.now() - startedAt).toBeLessThan(2000)
    expect(pong.admittedEvents).toBe(1)
    expect(pong.pendingHeavy).toBe(0)
    await runtime.flushHostActions()
    expect(actions).toHaveLength(1)
    releaseGate(gate)
    await expect(blocked).resolves.toMatchObject({ result: 'ok' })
  })

  it('runs pure heavy tasks through the coordinator actor route', async () => {
    const runtime = createRuntime()
    const actor = runtime.actor('ws-coordinator-task')
    const input = {
      changedFiles: [{ path: 'a.ts', diff: '+one\n' }],
      evidence: [{ id: 'ev-1', text: 'observed' }],
      mandatoryPaths: ['a.ts'],
      mandatoryEvidenceIds: ['ev-1'],
    }
    const submitted = actor.runHeavy({ task: 'review/context', payload: { input } })
    if (!submitted.ok) throw new Error(`heavy task rejected: ${submitted.reason}`)
    const result = await submitted.promise
    const expected = new ReviewContextPlanner().plan(input)
    expect(result).toEqual(expected)
  })

  it('runs pure recovery, review, evidence, prompt, retention and journal tasks', async () => {
    const adapter = createAdapter()

    const reviewInput = {
      changedFiles: [
        { path: 'src/a.ts', diff: '+a', relevant: true },
        { path: 'src/ignored.ts', diff: '+ignored', relevant: false },
      ],
      evidence: [
        { id: 'e1', text: 'check passed' },
        { id: 'e2', text: 'optional', relevant: false },
      ],
      mandatoryPaths: ['src/a.ts'],
      mandatoryEvidenceIds: ['e1'],
    }
    await expect(adapter.runTask('review/context', { input: reviewInput })).resolves.toEqual(
      new ReviewContextPlanner().plan(reviewInput),
    )

    const keyInput = {
      repositoryIdentity: 'repo',
      worktreeIdentity: 'worktree',
      reviewScope: 'whole',
      headOid: 'a'.repeat(40),
      verifiedInputsDigest: 'b'.repeat(64),
      changeDigest: 'c'.repeat(64),
      snapshotFormatVersion: 1,
    }
    await expect(adapter.runTask('review/snapshot-key', { input: keyInput })).resolves.toEqual({
      key: snapshotKey(keyInput),
    })

    const previous = {
      root: '/repo',
      entries: [
        ['a.ts', '1:1'],
        ['b.ts', '2:2'],
      ] as const,
    }
    const current = {
      root: '/repo',
      entries: [
        ['a.ts', '1:2'],
        ['c.ts', '3:3'],
      ] as const,
    }
    await expect(adapter.runTask('review/changed-inputs', { previous, current })).resolves.toEqual({
      paths: changedInputPaths(
        { root: previous.root, entries: new Map(previous.entries) },
        { root: current.root, entries: new Map(current.entries) },
      ),
    })
    expect(signatureHash({ root: previous.root, entries: new Map(previous.entries) })).toMatch(
      /^[a-f0-9]{64}$/u,
    )

    const reviewDigestInput = {
      scope: 'task' as const,
      specDigest: 'd'.repeat(64),
      tree: 'e'.repeat(64),
      artifactDigest: 'f'.repeat(64),
    }
    await expect(
      adapter.runTask('evidence/review-digest', { input: reviewDigestInput }),
    ).resolves.toEqual({ digest: reviewDigest(reviewDigestInput) })
    const artifactFiles = [
      ['proposal.md', '# Proposal\r\n'],
      ['tasks.md', '- [x] 1.1 Done\n'],
    ] as const
    await expect(
      adapter.runTask('evidence/hash-spec-artifacts', {
        files: artifactFiles,
        skipSpecs: true,
      }),
    ).resolves.toEqual({
      digest: hashSpecArtifactFiles(new Map(artifactFiles), true),
    })

    const runs = [
      {
        id: 'run-running',
        status: 'running',
        definition: { id: 'task-review' },
        steps: [
          { id: 'review', state: 'open' },
          { id: 'done', state: 'completed' },
        ],
        branchPath: ['review', 'done'],
      },
      {
        id: 'run-blocked',
        status: 'blocked',
        definition: { id: 'intent' },
        steps: [{ id: 'intake', state: 'blocked' }],
        nextStep: 'intake',
      },
      { id: 'run-done', status: 'completed', definition: { id: 'x' }, steps: [] },
    ]
    await expect(adapter.runTask('prompt/active-runs', { runs })).resolves.toEqual({
      text: renderActiveRunsContext(runs as unknown as WorkflowRun[]),
    })

    const now = 1_800_000_000_000
    const retention = await adapter.runTask('retention/plan', {
      now,
      retentionMs: 1000,
      maxWorkspaceBytes: 100,
      files: [
        { name: 'old.jsonl', size: 90, mtimeMs: now - 2000 },
        { name: 'a.jsonl', size: 60, mtimeMs: now - 500 },
        { name: 'b.jsonl.1', size: 40, mtimeMs: now - 400 },
        { name: 'c.jsonl', size: 50, mtimeMs: now - 300 },
        { name: 'other.txt', size: 1000, mtimeMs: now - 300 },
      ],
    })
    expect(retention.remove).toEqual(['old.jsonl', 'a.jsonl'])
    expect(retention.kept.map((file) => file.name)).toEqual(['b.jsonl.1', 'c.jsonl'])
    expect(retention.keptBytes).toBe(90)

    const hmacKey = Buffer.alloc(32, 7)
    const keyHex = hmacKey.toString('hex')
    const body = {
      v: 1 as typeof PROJECTION_EXCHANGE_VERSION,
      workspaceId: 'ws-projection',
      publisherId: 'owner-1',
      publisherEpoch: 1,
      generation: 1,
      publishedAt: 123,
      fullSync: true,
      frontiers: [],
      delta: { workspaceId: 'ws-projection', runtimeEpoch: 1, generation: 1 },
    }
    const signed = signProjection(body, hmacKey)
    await expect(
      adapter.runTask('projection/verify', { document: signed, hmacKeyHex: keyHex }),
    ).resolves.toEqual(verifySignedProjection(signed, hmacKey))

    const text = 'please implement the change'
    await expect(adapter.runTask('trigger/classify-intent', { text })).resolves.toEqual(
      classifyIntent(text),
    )

    const areaDir = await temporaryDirectory('workflows-worker-journal-')
    const journal = new RuntimeJournal(areaDir, hmacKey)
    await journal.open()
    const event = {
      v: 1 as const,
      eventId: 'evt-1',
      producerId: 'host',
      producerEpoch: 1,
      sequence: 1,
      workspaceId: 'ws-journal',
      kind: 'session/opened' as const,
      observedAt: 100,
      payload: { session: 's1' },
    }
    await journal.append(event)
    await journal.saveCheckpoint({
      area: 'main',
      throughSequence: 1,
      position: 1,
      savedAt: 500,
      appliedThrough: { main: 1 },
    })
    const replayed = await adapter.runTask('runtime/cold-start-replay', {
      areaDir,
      hmacKeyHex: keyHex,
    })
    expect(replayed.records.map((record) => record.event.eventId)).toEqual(['evt-1'])
    expect(replayed.checkpoint?.throughSequence).toBe(1)
    expect(replayed.outbox).toEqual([])
  })

  it('matches host evidence, adoption and Git preparation primitives in a temporary repo', async () => {
    const adapter = createAdapter()
    const directory = await temporaryDirectory('workflows-worker-git-')
    execFileSync('git', ['init', '-q', directory], { stdio: 'ignore' })
    execFileSync('git', ['-C', directory, 'config', 'user.email', 'worker@example.test'], {
      stdio: 'ignore',
    })
    execFileSync('git', ['-C', directory, 'config', 'user.name', 'Worker Test'], {
      stdio: 'ignore',
    })
    await writeFile(join(directory, 'sample.txt'), 'sample\n', 'utf8')
    execFileSync('git', ['-C', directory, 'add', 'sample.txt'], { stdio: 'ignore' })
    execFileSync('git', ['-C', directory, 'commit', '-q', '-m', 'init'], { stdio: 'ignore' })

    const digestFromHost = await worktreeDigest(directory, defaultGit)
    const digestFromWorker = await adapter.runTask('review/worktree-digest', {
      worktree: directory,
      refresh: true,
    })
    expect(digestFromWorker.digest).toBe(digestFromHost)
    expect(digestFromWorker.digest).toMatch(/^[a-f0-9]{64}$/u)

    const prepared = await adapter.runTask('review/prepare-inputs', { worktree: directory })
    expect(prepared.completeness).toBe(true)
    expect(prepared.verifiedInputsDigest).toMatch(/^[a-f0-9]{64}$/u)
    expect(prepared.headOid).toMatch(/^[a-f0-9]{40}$/u)
    expect(prepared.changedPaths).toEqual([])

    const changeDirectory = await temporaryDirectory('workflows-worker-change-')
    await writeFile(join(changeDirectory, 'proposal.md'), '# Change\n', 'utf8')
    const signature = await adapter.runTask('review/input-signature', {
      kind: 'spec',
      changeDir: changeDirectory,
    })
    expect(signature.signatureHash).toMatch(/^[a-f0-9]{64}$/u)

    const evidence = { kind: 'file' as const, path: 'sample.txt', minBytes: 1 }
    const evidenceContext = { workspace: directory, values: {} }
    await expect(
      adapter.runTask('evidence/verify', { evidence, context: evidenceContext }),
    ).resolves.toEqual(await verifyEvidence(evidence, evidenceContext))

    const recordPath = '.dsh/workflows/records/integration-review/auth/integration.json'
    const record = {
      rule: 'integration-review',
      change: 'auth',
      phase: 'integration',
      scope: 'whole',
      workspace: directory,
      digest: 'a'.repeat(64),
      reviewedHead: 'b'.repeat(40),
      verdict: 'PASS',
      findings: [],
      target: { provider: 'spawn' },
      time: '2026-01-01T00:00:00.000Z',
    }
    const worktreeEvidence = {
      kind: 'record' as const,
      rule: 'integration-review',
      change: 'auth',
      phase: 'integration',
      scope: 'whole' as const,
      verdict: 'PASS',
      digest: 'current',
      path: recordPath,
    }
    const explicitValues = { name: 'auth', explicitReview: true }
    const withoutGit = await verifyEvidence(worktreeEvidence, {
      workspace: directory,
      values: explicitValues,
      records: new Map([[recordPath, record]]),
    })
    expect(withoutGit).toMatchObject({
      ok: false,
      failure: {
        reason: 'record-mismatch',
        detail: expect.stringContaining('without the host git runner'),
      },
    })
    const expectedWithGit = await verifyEvidence(worktreeEvidence, {
      workspace: directory,
      values: explicitValues,
      records: new Map([[recordPath, record]]),
      runGit: defaultGit,
    })
    expect(expectedWithGit).not.toEqual(withoutGit)
    await expect(
      adapter.runTask('evidence/verify', {
        evidence: worktreeEvidence,
        context: {
          workspace: directory,
          values: explicitValues,
          records: [[recordPath, record]],
          runGit: 'default',
        },
      }),
    ).resolves.toEqual(expectedWithGit)

    const adoption = await adapter.runTask('adoption/verify', {
      workspace: directory,
      change: 'missing-change',
    })
    expect(adoption.ok).toBe(false)
  })

  it('rejects cancelled jobs, fenced generations and stale submissions', async () => {
    const adapter = createAdapter({ maxHeavyWorkers: 1 })
    const gate = sharedGate()
    const controller = new AbortController()
    const cancelled = adapter.runTask(
      'wait',
      { shared: gate.shared, started: gate.started, timeoutMs: 30_000 },
      { workspaceId: 'ws-cancel', signal: controller.signal },
    )
    const cancelledRejected = expect(cancelled).rejects.toMatchObject({ code: 'cancelled' })
    await waitFor(() => Atomics.load(gate.startedView, 0) === 1, 'blocking heavy task')
    const queuedGate = sharedGate()
    const queued = adapter.runTask(
      'wait',
      { shared: queuedGate.shared, timeoutMs: 30_000 },
      { workspaceId: 'ws-cancel' },
    )
    const queuedRejected = expect(queued).rejects.toMatchObject({ code: 'stale-generation' })
    controller.abort()
    await cancelledRejected
    const fencedGeneration = adapter.fence('ws-cancel')
    expect(fencedGeneration).toBe(2)
    expect(adapter.generation('ws-cancel')).toBe(2)
    await queuedRejected
    expect(adapter.stats()).toMatchObject({
      jobsPending: 0,
      cancelled: 1,
      staleRejected: 1,
    })
    await expect(
      adapter.runTask('echo', 'stale', { workspaceId: 'ws-cancel', generation: 1 }),
    ).rejects.toMatchObject({ code: 'stale-generation' })
    await expect(
      adapter.runTask('echo', 'fresh', { workspaceId: 'ws-cancel', generation: 2 }),
    ).resolves.toBe('fresh')
    releaseGate(gate)
  })

  it('fences all workspaces with a global fence and rejects stale generations', async () => {
    const adapter = createAdapter({ maxHeavyWorkers: 1 })
    const gate = sharedGate()
    const first = adapter.runTask(
      'wait',
      { shared: gate.shared, started: gate.started, timeoutMs: 30_000 },
      { workspaceId: 'ws-a' },
    )
    const firstRejected = expect(first).rejects.toMatchObject({ code: 'stale-generation' })
    await waitFor(() => Atomics.load(gate.startedView, 0) === 1, 'blocking heavy task')
    const secondGate = sharedGate()
    const second = adapter.runTask(
      'wait',
      { shared: secondGate.shared, timeoutMs: 30_000 },
      { workspaceId: 'ws-b' },
    )
    const secondRejected = expect(second).rejects.toMatchObject({ code: 'stale-generation' })
    expect(adapter.fence()).toBe(2)
    await firstRejected
    await secondRejected
    expect(adapter.generation('ws-a')).toBe(2)
    expect(adapter.generation('ws-b')).toBe(2)
    releaseGate(gate)
    await expect(adapter.runTask('echo', 'after-global-fence')).resolves.toBe('after-global-fence')
  })

  it('bounds the queue and per-workspace pending jobs', async () => {
    const adapter = createAdapter({
      maxHeavyWorkers: 1,
      maxQueueItems: 1,
      maxWorkspaceQueueItems: 2,
    })
    const gate = sharedGate()
    const first = adapter.runTask(
      'wait',
      { shared: gate.shared, started: gate.started, timeoutMs: 30_000 },
      { workspaceId: 'ws-overflow' },
    )
    await waitFor(() => Atomics.load(gate.startedView, 0) === 1, 'blocking heavy task')
    const second = adapter.submitTask('echo', 'queued', { workspaceId: 'ws-overflow' })
    expect(second.ok).toBe(true)
    await expect(
      adapter.runTask('echo', 'overflow', { workspaceId: 'ws-overflow' }),
    ).rejects.toMatchObject({ code: 'queue-items-overflow' })
    expect(adapter.stats().jobsPending).toBe(2)
    releaseGate(gate)
    await expect(first).resolves.toMatchObject({ result: 'ok' })
    if (!second.ok) throw new Error('queued task was not admitted')
    await expect(second.promise).resolves.toBe('queued')
    expect(adapter.stats().jobsPending).toBe(0)
  })

  it('rejects typed task errors and exposes a fallback-safe route when workers cannot boot', async () => {
    const adapter = createAdapter()
    await expect(adapter.runTask('sha256', 42 as unknown as string)).rejects.toMatchObject({
      code: 'invalid-request',
    })
    await expect(adapter.runTask('missing/task' as 'echo', undefined)).rejects.toMatchObject({
      code: 'unknown-task',
    })
    await expect(
      adapter.runTask('review/snapshot-key', { input: {} as never }),
    ).rejects.toMatchObject({ code: 'invalid-request' })

    const missingWorker = new URL('./definitely-missing-heavy-worker.js', import.meta.url)
    const inline = createAdapter({ workerEntry: missingWorker })
    await expect(inline.runTask('echo', 'inline-fallback')).resolves.toBe('inline-fallback')
    expect(inline.stats().inlineFallbacks).toBeGreaterThanOrEqual(1)
    expect(inline.stats().workerExits).toBeGreaterThanOrEqual(1)

    const noFallback = createAdapter({ workerEntry: missingWorker, fallback: 'none' })
    await expect(noFallback.runTask('echo', 'no-fallback')).rejects.toMatchObject({
      code: 'worker-exit',
    })
  })

  it('disposes pending jobs, releases workers and rejects later work', async () => {
    const adapter = createAdapter({ maxHeavyWorkers: 1 })
    const gate = sharedGate()
    const running = adapter.runTask('wait', {
      shared: gate.shared,
      started: gate.started,
      timeoutMs: 30_000,
    })
    const runningRejected = expect(running).rejects.toMatchObject({ code: 'disposed' })
    await waitFor(() => Atomics.load(gate.startedView, 0) === 1, 'blocking heavy task')
    const queued = adapter.runTask('echo', 'queued')
    const queuedRejected = expect(queued).rejects.toMatchObject({ code: 'disposed' })
    const firstDispose = adapter.dispose()
    const secondDispose = adapter.dispose()
    expect(secondDispose).toBe(firstDispose)
    await firstDispose
    await runningRejected
    await queuedRejected
    expect(adapter.stats()).toMatchObject({
      disposed: true,
      jobsPending: 0,
      heavyWorkers: 0,
      heavyActive: 0,
      heavyQueued: 0,
    })
    await expect(adapter.runTask('echo', 'after-dispose')).rejects.toMatchObject({
      code: 'disposed',
    })
    const submit = adapter.submitTask('echo', 'after-dispose')
    expect(submit).toEqual({ ok: false, reason: 'disposed' })
    await expect(adapter.dispose()).resolves.toBeUndefined()
    releaseGate(gate)
  })

  it('keeps the recovery task wired to the pure execution recovery function', async () => {
    const adapter = createAdapter()
    const input = {
      registry: EMPTY_EXECUTION_REGISTRY,
      executionId: 'missing-execution',
      now: 1000,
      authorization: { valid: false, reason: 'missing authorization' },
      runtime: [],
      worktrees: {},
    }
    const expected = recoverExecution(input as unknown as Parameters<typeof recoverExecution>[0])
    await expect(adapter.runTask('recovery/execution', { input })).resolves.toEqual(expected)

    const assessmentInput = {
      executionId: 'missing-execution',
      scopeRevision: 1,
      triggers: [],
      assessments: [],
      active: false,
      now: 1000,
    }
    await expect(
      adapter.runTask('reconciliation/assessments', { input: assessmentInput }),
    ).resolves.toEqual(
      reconcileAssessmentObligations(
        assessmentInput as unknown as Parameters<typeof reconcileAssessmentObligations>[0],
      ),
    )

    const changeLeadInput = {
      assignment: {
        assignmentId: 'assignment-1',
        change: 'auth',
        repositoryId: 'repo',
        rootExecutionId: 'execution-1',
        rootSessionId: 'root-session',
        canonicalWorkspace: '/worktrees/auth',
        branch: 'lane/auth',
        generation: 1,
        state: 'active',
        phase: 'implementing',
        writing: false,
        createdAt: 1,
        updatedAt: 2,
        completedOperations: [],
        obligations: [],
        delivery: { milestone: 'implementing', outstanding: [] },
      },
      now: 1000,
      runtime: [],
      worktrees: {},
    }
    const expectedChangeLead = recoverChangeLead(
      changeLeadInput as unknown as Parameters<typeof recoverChangeLead>[0],
    )
    await expect(
      adapter.runTask('recovery/change-lead', { input: changeLeadInput }),
    ).resolves.toEqual(expectedChangeLead)
  })

  it('reconstructs trigger dedupe callbacks from serializable keys and context data', async () => {
    const adapter = createAdapter()
    const definition = {
      id: 'worker-turn-review',
      trigger: { kind: 'turn.stopping', match: {}, mode: 'active', dedupe: 'turn' },
    }
    const event = {
      kind: 'turn.stopping',
      subject: 'change:auth',
      workspace: '/ws',
      session: 's1',
      turn: 1,
      name: 'auth',
    }
    const key = 'worker-turn-review\u0000turn\u0000s1\u00001'
    await expect(
      adapter.runTask('trigger/evaluate', {
        definition,
        event,
        context: { enabled: true, ready: true },
        dedupe: { keys: [key] },
      }),
    ).resolves.toMatchObject({ matched: false, reason: 'dedupe' })
    await expect(
      adapter.runTask('trigger/evaluate', {
        definition,
        event,
        context: { enabled: true, ready: true },
        dedupeKeys: [key],
      }),
    ).resolves.toMatchObject({ matched: false, reason: 'dedupe' })
    await expect(
      adapter.runTask('trigger/evaluate', {
        definition,
        event,
        context: { enabled: true, ready: true },
      }),
    ).resolves.toMatchObject({ matched: true, reason: 'would-fire' })

    const conditional = {
      id: 'worker-conditional',
      trigger: {
        kind: 'turn.stopping',
        match: {},
        mode: 'active',
        dedupe: 'turn',
        condition: {},
      },
    }
    const conditionalKey = 'worker-conditional\u0000turn\u0000s1\u00001'
    await expect(
      adapter.runTask('trigger/evaluate', {
        definition: conditional,
        event,
        context: {
          enabled: true,
          ready: true,
          conditions: [[conditional.id, true]],
        },
        dedupe: { keys: [`${conditionalKey}\u0000auth`], currentChange: 'auth' },
      }),
    ).resolves.toMatchObject({ matched: false, reason: 'dedupe' })

    const taskReview = {
      id: 'task-review',
      trigger: { kind: 'turn.stopping', match: {}, mode: 'active', dedupe: 'turn' },
    }
    const taskReviewKey = 'task-review\u0000turn\u0000s1\u00001'
    await expect(
      adapter.runTask('trigger/evaluate', {
        definition: taskReview,
        event,
        context: { enabled: true, ready: true },
        dedupe: { keys: [taskReviewKey], taskReviewTaskIds: ['task-1'] },
      }),
    ).resolves.toMatchObject({ matched: true, reason: 'would-fire' })

    const intentDefinition = {
      id: 'worker-intent',
      trigger: { kind: 'intent', match: {}, mode: 'active', dedupe: 'turn' },
    }
    const classification = {
      intent: 'new-change',
      confidence: 0.72,
      reason: 'test',
      classifier: 'heuristic-v1',
    }
    const intentContext = {
      allowIntent: true,
      confirmed: true,
      enabled: true,
      ready: true,
      session: 's1',
      turn: 2,
    }
    const intentKey = 'worker-intent\u0000intent\u0000s1\u00002\u0000new-change'
    await expect(
      adapter.runTask('trigger/evaluate-intent', {
        definition: intentDefinition,
        classification,
        context: intentContext,
        dedupeKeys: [intentKey],
      }),
    ).resolves.toMatchObject({ matched: false, reason: 'dedupe' })
    await expect(
      adapter.runTask('trigger/evaluate-intent', {
        definition: intentDefinition,
        classification,
        context: intentContext,
      }),
    ).resolves.toMatchObject({ matched: true, reason: 'would-fire' })
  })

  it('keeps legacy inline callback contexts working for direct execution', async () => {
    const definition = {
      id: 'worker-legacy-inline',
      trigger: { kind: 'turn.stopping', match: {}, mode: 'active', dedupe: 'turn' },
    }
    const event = {
      kind: 'turn.stopping',
      subject: 'change:auth',
      session: 's1',
      turn: 1,
    }
    const key = 'worker-legacy-inline\u0000turn\u0000s1\u00001'
    const inlineTrigger = await executeHeavyTask('trigger/evaluate', {
      definition,
      event,
      context: {
        enabled: true,
        ready: true,
        isDuplicate: (candidate: string) => candidate === key,
      },
    })
    expect(inlineTrigger).toMatchObject({ matched: false, reason: 'dedupe' })

    const directory = await temporaryDirectory('workflows-worker-inline-evidence-')
    await writeFile(join(directory, 'note.txt'), 'note\n', 'utf8')
    const inlineEvidence = await executeHeavyTask('evidence/verify', {
      evidence: { kind: 'file', path: 'note.txt', minBytes: 1 },
      context: { workspace: directory, values: {}, runGit: defaultGit },
    })
    expect(inlineEvidence).toMatchObject({ ok: true })
  })

  it('loads verified history with HMAC verification through the worker', async () => {
    const adapter = createAdapter()
    const hostKey = 'adapter-verified-history-key-0123456789'
    const workspace = await temporaryDirectory('workflows-worker-history-')
    const run = createRun({
      id: 'run-adapter-00000001',
      definition: 'task-review',
      trigger: 'turn.stopping',
      session: 'session-a',
      workspace,
      context: { name: 'auth' },
      steps: ['prepare', 'review'],
      now: 1_700_000_000_000,
    })
    expect(await writeRun(workspace, run, HostAuth.fromKey(hostKey))).toBe(true)
    const hmacKeyHex = Buffer.from(hostKey, 'utf8').toString('hex')

    const result = await adapter.runTask('verified-history/load', { workspace, hmacKeyHex })
    expect(result.complete).toBe(true)
    expect(result.source).toBe('full')
    expect(result.revision).toMatch(/^[a-f0-9]{64}$/u)
    expect(result.authority).toMatch(/^[a-f0-9]{64}$/u)
    expect(result.runs.map((entry) => entry.id)).toEqual(['run-adapter-00000001'])
    expect(result.activeRuns.map((entry) => entry.id)).toEqual(['run-adapter-00000001'])
    expect(result.sessionId).toBeUndefined()

    const session = await adapter.runTask('verified-history/load', {
      workspace,
      hmacKeyHex,
      sessionId: 'session-a',
    })
    expect(session.sessionId).toBe('session-a')
    expect(session.runs.map((entry) => entry.id)).toEqual(['run-adapter-00000001'])
    expect(session.activeRuns.map((entry) => entry.id)).toEqual(['run-adapter-00000001'])
    expect(session.revision).toBe(result.revision)

    const wrongKey = 'different-adapter-history-key-0123456789'
    await expect(
      adapter.runTask('verified-history/load', {
        workspace,
        hmacKeyHex: Buffer.from(wrongKey, 'utf8').toString('hex'),
      }),
    ).rejects.toMatchObject({ code: 'corrupt-hmac' })
    await expect(
      adapter.runTask('verified-history/load', { workspace, hmacKeyHex: 'abcd' }),
    ).rejects.toMatchObject({ code: 'invalid-request' })
  })
})
