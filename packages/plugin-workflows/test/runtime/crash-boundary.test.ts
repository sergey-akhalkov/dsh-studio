import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { defaultGit } from '../../src/host/git.ts'
import { HostAuth } from '../../src/host/host-auth.ts'
import {
  type ProtectedBinding,
  type ProtectedEvidence,
  ProtectedExecutor,
} from '../../src/host/protected-execution.ts'
import { HostReviewPreparation } from '../../src/host/review/host-preparation.ts'
import { SNAPSHOT_FORMAT_VERSION, SnapshotCache } from '../../src/host/review/snapshot-cache.ts'
import {
  createRun,
  readAuthenticatedRun,
  runPath,
  settleStep,
  writeRun,
} from '../../src/host/runs.ts'
import {
  type GateRequest,
  type PreparedDecision,
  preparedDecisionAllows,
  RUNTIME_CONTRACT_VERSION,
} from '../../src/host/runtime/contracts.ts'
import { RuntimeCoordinator } from '../../src/host/runtime/coordinator.ts'
import type { EventInput } from '../../src/host/runtime/event-intake.ts'
import {
  JournalCorruptionError,
  type OutboxEntry,
  RuntimeJournal,
} from '../../src/host/runtime/journal.ts'
import { LeaseFenceError, LeaseManager } from '../../src/host/runtime/leases.ts'
import { ProjectionStore } from '../../src/host/runtime/projections.ts'
import { type HostAction, WorkerRuntime } from '../../src/host/runtime/worker-runtime.ts'
import {
  isIsolatedTempWorkspace,
  type LiveProfileFingerprint,
  liveProfileFingerprint,
} from './performance-harness.ts'

/**
 * Fault-injected crash/restart checks over the real journal, coordinator,
 * worker-thread runtime, review preparation, snapshot cache, signed run store,
 * projections and guarded executor. Only the fault gates and activation
 * side-effect ledger are synthetic; every fixture stays in an isolated temp dir.
 */

const KEY = Buffer.alloc(32, 0x5a)
const WORKSPACE_ID = 'ws-crash'
const AREA = `${WORKSPACE_ID}::session-1`
const directories: string[] = []
let previousDshHome: string | undefined
let liveBefore: LiveProfileFingerprint | undefined

beforeEach(async () => {
  previousDshHome = process.env.DSH_HOME
  liveBefore = await liveProfileFingerprint()
  process.env.DSH_HOME = await tempDirectory('workflows-crash-home-')
})

afterEach(async () => {
  if (previousDshHome === undefined) delete process.env.DSH_HOME
  else process.env.DSH_HOME = previousDshHome
  for (const directory of directories.splice(0).reverse()) {
    await rm(directory, { recursive: true, force: true, maxRetries: 20, retryDelay: 50 }).catch(
      () => undefined,
    )
  }
  expect(await liveProfileFingerprint()).toEqual(liveBefore)
})

async function tempDirectory(prefix: string): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), prefix))
  if (!isIsolatedTempWorkspace(directory)) {
    await rm(directory, { recursive: true, force: true })
    throw new Error('crash-boundary fixture escaped the isolated temp directory')
  }
  directories.push(directory)
  return directory
}

function deferred<T = void>() {
  let resolve!: (value: T | PromiseLike<T>) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((done, fail) => {
    resolve = done
    reject = fail
  })
  return { promise, resolve, reject }
}

function eventInput(sequence: number, eventId: string, mandatory = true): EventInput {
  return {
    v: RUNTIME_CONTRACT_VERSION,
    eventId,
    producerId: 'host-crash',
    producerEpoch: 1,
    sequence,
    workspaceId: WORKSPACE_ID,
    sessionId: 'session-1',
    kind: 'gate/requested' as const,
    observedAt: 1_000 + sequence,
    payload: { gate: `gate-${String(sequence)}` },
    mandatory,
    dedupeKey: `gate:${String(sequence)}`,
  }
}

describe('crash and restart at persistence boundaries (real modules, injected faults)', () => {
  it('delayed journal: returns a synchronous non-durable receipt while the real append is held, then persists once', async () => {
    const areaDir = await tempDirectory('workflows-crash-delayed-journal-')
    const appendStarted = deferred()
    const releaseAppend = deferred()
    const applied: string[] = []
    const coordinator = new RuntimeCoordinator({
      areaDir,
      workspaceId: WORKSPACE_ID,
      ownerId: 'owner-crash',
      hmacKey: KEY,
      scheduler: { now: () => 1_000 },
      intake: { now: () => 1_000 },
      onEvent: (event) => {
        applied.push(event.eventId)
      },
    })
    const originalAppend = coordinator.journal.append.bind(coordinator.journal)
    const journal = coordinator.journal as unknown as {
      append: RuntimeCoordinator['journal']['append']
    }
    journal.append = async (event) => {
      appendStarted.resolve()
      await releaseAppend.promise
      return originalAppend(event)
    }
    try {
      const startedAt = performance.now()
      const submitted = coordinator.submit(eventInput(1, 'evt-delayed-journal-1'))
      expect(performance.now() - startedAt).toBeLessThan(1_000)
      expect(submitted.ok).toBe(true)
      if (!submitted.ok) throw new Error(submitted.message)
      expect(submitted.receipt).toMatchObject({
        status: 'submitted',
        durable: false,
        phase: 'queued',
      })
      await appendStarted.promise
      expect(coordinator.intake.watermarks(AREA)).toMatchObject({
        observedSequence: 1,
        persistedSequence: 0,
        appliedSequence: 0,
      })
      expect(applied).toEqual([])
      releaseAppend.resolve()
      await coordinator.flush()
      expect(applied).toEqual(['evt-delayed-journal-1'])
      expect((await coordinator.journal.records()).map((record) => record.event.eventId)).toEqual([
        'evt-delayed-journal-1',
      ])
      expect(coordinator.journal.watermarks()[AREA]).toEqual({
        observedSequence: 1,
        persistedSequence: 1,
        appliedSequence: 1,
        settledSequence: 1,
      })
    } finally {
      releaseAppend.resolve()
      await coordinator.dispose()
    }
  })

  it('observed/submitted: stays non-durable before journal persistence and replays one mandatory event on restart', async () => {
    const areaDir = await tempDirectory('workflows-crash-observed-')
    const input = eventInput(1, 'evt-observed-1')
    const first = new RuntimeCoordinator({
      areaDir,
      workspaceId: WORKSPACE_ID,
      ownerId: 'owner-crash',
      hmacKey: KEY,
      scheduler: { now: () => 1_000 },
      intake: { now: () => 1_000 },
      onEvent: () => {
        throw new Error('an unpersisted event must not be applied')
      },
    })
    const journal = first.journal as unknown as {
      append: RuntimeCoordinator['journal']['append']
    }
    journal.append = async () => {
      throw new Error('injected crash before journal persistence')
    }
    const submitted = first.submit(input)
    expect(submitted.ok).toBe(true)
    if (!submitted.ok) throw new Error(submitted.message)
    expect(submitted.receipt).toMatchObject({
      status: 'submitted',
      durable: false,
      phase: 'queued',
      mandatory: true,
    })
    expect(first.intake.watermarks(AREA)).toMatchObject({
      observedSequence: 1,
      submittedSequence: 1,
      persistedSequence: 0,
      appliedSequence: 0,
    })
    await first.flush()
    expect(first.metrics().failedEvents).toBeGreaterThanOrEqual(1)
    expect(first.metrics().pendingOutbox).toBeGreaterThanOrEqual(1)
    expect(await readdir(join(areaDir, 'journal'))).toEqual([])
    await first.dispose()
    const emptyJournal = new RuntimeJournal(areaDir, KEY)
    await expect(emptyJournal.open()).resolves.toBeUndefined()
    expect(await emptyJournal.records()).toEqual([])

    const applied: string[] = []
    const restarted = new RuntimeCoordinator({
      areaDir,
      workspaceId: WORKSPACE_ID,
      ownerId: 'owner-crash',
      hmacKey: KEY,
      scheduler: { now: () => 1_100 },
      intake: { now: () => 1_100 },
      onEvent: (event) => {
        applied.push(event.eventId)
      },
    })
    expect(restarted.submit(input).ok).toBe(true)
    await restarted.flush()
    expect(applied).toEqual(['evt-observed-1'])
    const records = await restarted.journal.records()
    expect(records.map((record) => record.event.eventId)).toEqual(['evt-observed-1'])
    expect(records[0]?.event.mandatory).toBe(true)
    expect(restarted.journal.watermarks()[AREA]).toEqual({
      observedSequence: 1,
      persistedSequence: 1,
      appliedSequence: 1,
      settledSequence: 1,
    })
    await restarted.flush()
    expect(applied).toEqual(['evt-observed-1'])
    await restarted.dispose()

    const again = new RuntimeCoordinator({
      areaDir,
      workspaceId: WORKSPACE_ID,
      ownerId: 'owner-crash',
      hmacKey: KEY,
      onEvent: (event) => {
        applied.push(event.eventId)
      },
    })
    await again.start()
    await again.flush()
    expect(applied).toEqual(['evt-observed-1'])
    await again.dispose()
  })

  it('journal persisted/worker applied: replays an unapplied mandatory event exactly once and rejects corrupt HMAC', async () => {
    const areaDir = await tempDirectory('workflows-crash-journal-')
    const failing = new RuntimeCoordinator({
      areaDir,
      workspaceId: WORKSPACE_ID,
      ownerId: 'owner-crash',
      hmacKey: KEY,
      scheduler: { now: () => 2_000 },
      intake: { now: () => 2_000 },
      onEvent: () => {
        throw new Error('injected worker crash before apply completes')
      },
    })
    expect(failing.submit(eventInput(1, 'evt-persisted-1')).ok).toBe(true)
    expect(failing.submit(eventInput(2, 'evt-persisted-2')).ok).toBe(true)
    await failing.flush()
    expect(failing.metrics().failedEvents).toBeGreaterThanOrEqual(1)
    await failing.dispose()

    const persisted = new RuntimeJournal(areaDir, KEY)
    await persisted.open()
    const records = await persisted.records()
    expect(records.map((record) => record.event.eventId)).toEqual([
      'evt-persisted-1',
      'evt-persisted-2',
    ])
    expect(records.every((record) => record.event.mandatory === true)).toBe(true)
    expect(records.every((record) => /^[a-f0-9]{64}$/u.test(record.checksum ?? ''))).toBe(true)
    expect(persisted.watermarks()[AREA]).toEqual({
      observedSequence: 2,
      persistedSequence: 2,
      appliedSequence: 0,
      settledSequence: 0,
    })

    const applied: string[] = []
    const restarted = new RuntimeCoordinator({
      areaDir,
      workspaceId: WORKSPACE_ID,
      ownerId: 'owner-crash',
      hmacKey: KEY,
      onEvent: (event) => {
        applied.push(event.eventId)
      },
    })
    const recoveryStartedAt = performance.now()
    await restarted.start()
    await restarted.flush()
    expect(performance.now() - recoveryStartedAt).toBeLessThan(2_000)
    expect(applied).toEqual(['evt-persisted-1', 'evt-persisted-2'])
    expect(restarted.journal.watermarks()[AREA]).toMatchObject({
      appliedSequence: 2,
      settledSequence: 2,
    })
    await restarted.dispose()
    const third = new RuntimeCoordinator({
      areaDir,
      workspaceId: WORKSPACE_ID,
      ownerId: 'owner-crash',
      hmacKey: KEY,
      onEvent: (event) => {
        applied.push(event.eventId)
      },
    })
    await third.start()
    await third.flush()
    expect(applied).toHaveLength(2)
    await third.dispose()

    await expect(new RuntimeJournal(areaDir, Buffer.alloc(32, 0x6b)).open()).rejects.toBeInstanceOf(
      JournalCorruptionError,
    )
    const segment = (await readdir(join(areaDir, 'journal')))[0]
    if (segment === undefined) throw new Error('expected a persisted journal segment')
    const segmentPath = join(areaDir, 'journal', segment)
    const original = await readFile(segmentPath, 'utf8')
    const tampered = original.replace(/"checksum":"[a-f0-9]/, (match) =>
      match.endsWith('0') ? '"checksum":"1' : '"checksum":"0',
    )
    expect(tampered).not.toBe(original)
    await writeFile(segmentPath, tampered, 'utf8')
    await expect(new RuntimeJournal(areaDir, KEY).open()).rejects.toBeInstanceOf(
      JournalCorruptionError,
    )
  })
})

describe('crash and restart at delivery, preparation, activation and publication boundaries', () => {
  it('host action delivered: replays a durable outbox item idempotently and fences stale worker actions after Stop', async () => {
    const root = await tempDirectory('workflows-crash-actions-')
    const journalDir = join(root, 'journal-area')
    const journal = new RuntimeJournal(journalDir, KEY)
    await journal.open()
    const action = await journal.enqueueOutbox({
      id: 'action-activate-run-1',
      kind: 'reviewer/activate',
      payload: { runId: 'run-1', snapshotKey: 'a'.repeat(64) },
      createdAt: 1_000,
    })
    const effects = new Set<string>()
    const deliver = (entry: OutboxEntry): boolean => {
      if (effects.has(entry.id)) return false
      effects.add(entry.id)
      return true
    }
    // The host side effect runs, then the process crashes before acknowledging the outbox item.
    expect(deliver(action)).toBe(true)
    const restartedJournal = new RuntimeJournal(journalDir, KEY)
    await restartedJournal.open()
    const pending = await restartedJournal.pendingOutbox()
    expect(pending).toEqual([action])
    expect(deliver(pending[0] as OutboxEntry)).toBe(false)
    expect(await restartedJournal.ackOutbox(action.id)).toBe(true)
    expect(effects.size).toBe(1)
    const afterAck = new RuntimeJournal(journalDir, KEY)
    await afterAck.open()
    expect(await afterAck.pendingOutbox()).toEqual([])

    const workerEntry = new URL('../../lib/runtime/worker-entry.js', import.meta.url)
    if (!existsSync(workerEntry)) {
      throw new Error(
        'worker crash-boundary checks need lib/runtime/worker-entry.js; run pnpm build',
      )
    }
    const runtime = new WorkerRuntime({ workerEntry, maxHeavyWorkers: 1 })
    try {
      const actor = runtime.actor('ws-crash-worker')
      const delivered: HostAction[] = []
      runtime.setHostActionHandler((hostAction) => {
        delivered.push(hostAction)
      })
      expect(actor.submit({ eventId: 'evt-stopped', sequence: 0, kind: 'tool/requested' })).toEqual(
        { ok: true },
      )
      actor.stop()
      await actor.ping()
      await runtime.flushHostActions()
      expect(delivered).toEqual([])
      expect(runtime.stats().staleActionsRejected).toBeGreaterThanOrEqual(1)
      expect(actor.beginGeneration()).toBe(2)
      expect(actor.submit({ eventId: 'evt-fresh', sequence: 0, kind: 'tool/requested' })).toEqual({
        ok: true,
      })
      await actor.ping()
      await runtime.flushHostActions()
      expect(delivered.map((hostAction) => hostAction.generation)).toEqual([2])
      expect(delivered[0]?.payload).toMatchObject({ eventId: 'evt-fresh' })
    } finally {
      await runtime.dispose()
    }
  })

  it('review preparing: an invalidated crash cannot publish stale inputs and restart prepares once', async () => {
    const repo = await tempDirectory('workflows-crash-prepare-')
    const git = (...args: string[]): void => {
      execFileSync('git', args, { cwd: repo, stdio: 'ignore' })
    }
    git('init', '-q')
    git('config', 'core.autocrlf', 'false')
    git('config', 'user.name', 'crash-boundary')
    git('config', 'user.email', 'crash-boundary@example.test')
    await writeFile(join(repo, 'app.ts'), 'export const app = 1\n', 'utf8')
    git('add', '-A')
    git('commit', '-qm', 'base')

    const historyStarted = deferred()
    const historyGate = deferred<{ readonly verified: boolean; readonly revision: string }>()
    let firstHistoryCalls = 0
    const firstAdapter = new HostReviewPreparation<{ readonly token: string }>()
    const first = firstAdapter.prepare({
      workspace: repo,
      scopeId: 'review:crash',
      inputDigest: 'digest-1',
      reviewScope: 'task:crash',
      changeDigest: 'c'.repeat(64),
      worktree: repo,
      runGit: defaultGit,
      verifyHistory: () => {
        firstHistoryCalls += 1
        historyStarted.resolve()
        return historyGate.promise
      },
      prepareSnapshotInputs: () => ({ token: 'stale-input' }),
      verifyFreshness: () => true,
    })
    const firstOutcome = first.then(
      () => undefined,
      (error: unknown) => error,
    )
    await historyStarted.promise
    firstAdapter.dispose()
    historyGate.resolve({ verified: true, revision: 'rev-1' })
    expect(await firstOutcome).toMatchObject({ name: 'AbortError' })
    expect(firstHistoryCalls).toBe(1)

    let historyCalls = 0
    let snapshotCalls = 0
    const restarted = new HostReviewPreparation<{ readonly token: string }>()
    const prepared = await restarted.prepare({
      workspace: repo,
      scopeId: 'review:crash',
      inputDigest: 'digest-2',
      reviewScope: 'task:crash',
      changeDigest: 'c'.repeat(64),
      worktree: repo,
      runGit: defaultGit,
      verifyHistory: () => {
        historyCalls += 1
        return { verified: true, revision: 'rev-2' }
      },
      prepareSnapshotInputs: () => {
        snapshotCalls += 1
        return { token: 'fresh-input' }
      },
      verifyFreshness: () => true,
    })
    expect(historyCalls).toBe(1)
    expect(snapshotCalls).toBe(1)
    expect(prepared.history).toEqual({ verified: true, revision: 'rev-2' })
    expect(prepared.inputs.completeness).toBe(true)
    expect(prepared.snapshot).toEqual({ token: 'fresh-input' })
    expect(prepared.snapshotKey).toMatch(/^[a-f0-9]{64}$/u)
  })

  it('snapshot ready/reviewer activation/publication: reuses the durable snapshot, activates once, and never reads a corrupted PASS', async () => {
    const root = await tempDirectory('workflows-crash-activate-')
    const source = join(root, 'source')
    await mkdir(source, { recursive: true })
    await writeFile(join(source, 'tasks.md'), '- [x] 1.1 Task\n', 'utf8')
    await writeFile(join(source, 'design.md'), '# Design\n', 'utf8')
    const keyInput = {
      repositoryIdentity: 'repo-crash',
      worktreeIdentity: 'worktree-crash',
      reviewScope: 'task:crash',
      headOid: 'a'.repeat(40),
      verifiedInputsDigest: 'b'.repeat(64),
      changeDigest: 'c'.repeat(64),
      snapshotFormatVersion: SNAPSHOT_FORMAT_VERSION,
    }
    const cacheDir = join(root, 'cache')
    const cache = new SnapshotCache(cacheDir)
    const snapshot = await cache.create({
      ...keyInput,
      generation: 7,
      sources: [{ directory: source }],
      verify: (captured) => captured,
    })
    expect(cache.stats.builds).toBe(1)
    const restartedCache = new SnapshotCache(cacheDir)
    const lease = await restartedCache.open('task:crash', { ...keyInput, generation: 7 })
    const reused = await lease.ready
    await lease.release()
    expect(reused.key).toBe(snapshot.key)
    expect(restartedCache.stats).toMatchObject({ builds: 0, hits: 1 })
    await expect(restartedCache.verifyManifest(reused.directory, reused.manifest)).resolves.toEqual(
      snapshot.manifest,
    )

    const workspace = join(root, 'workspace')
    await mkdir(workspace, { recursive: true })
    const auth = HostAuth.fromKey(KEY)
    const run = createRun({
      id: 'run-crash-review',
      definition: 'task-review',
      trigger: 'turn.stopping',
      session: 'session-crash',
      workspace,
      context: { name: 'crash' },
      steps: ['review'],
      now: 1_000,
    })
    expect(await writeRun(workspace, run, auth)).toBe(true)
    const journalDir = join(root, 'activation-journal')
    const journal = new RuntimeJournal(journalDir, KEY)
    await journal.open()
    const activation = await journal.enqueueOutbox({
      id: `activate:${run.id}`,
      kind: 'reviewer/activate',
      payload: { runId: run.id, snapshotKey: snapshot.key },
      createdAt: 1_000,
    })
    const activations = new Map<string, number>()
    const activate = (entry: OutboxEntry): boolean => {
      if (activations.has(entry.id)) return false
      activations.set(entry.id, 1)
      return true
    }
    expect(activate(activation)).toBe(true)
    const afterActivationCrash = new RuntimeJournal(journalDir, KEY)
    await afterActivationCrash.open()
    const pending = await afterActivationCrash.pendingOutbox()
    expect(pending).toHaveLength(1)
    expect(activate(pending[0] as OutboxEntry)).toBe(false)
    expect(await afterActivationCrash.ackOutbox(activation.id)).toBe(true)
    expect(activations.size).toBe(1)

    const beforePublish = await readAuthenticatedRun(workspace, run.id, auth)
    expect(beforePublish?.status).toBe('running')
    expect(beforePublish?.steps[0]?.evidence).toBeUndefined()
    const settledRun = settleStep(run, 'review', 'done', {
      at: 2_000,
      evidence: {
        kind: 'record',
        path: '.dsh/workflows/records/task-review/crash/review.json',
        digest: 'd'.repeat(64),
      },
    })
    expect(await writeRun(workspace, settledRun, auth)).toBe(true)
    expect(await readAuthenticatedRun(workspace, run.id, auth)).toMatchObject({
      status: 'running',
      steps: [
        {
          id: 'review',
          state: 'done',
          evidence: {
            kind: 'record',
            path: '.dsh/workflows/records/task-review/crash/review.json',
          },
        },
      ],
    })
    const raw = await readFile(runPath(workspace, run.id), 'utf8')
    const tampered = raw.replace('"state": "done"', '"state": "failed"')
    expect(tampered).not.toBe(raw)
    await writeFile(runPath(workspace, run.id), tampered, 'utf8')
    expect(await readAuthenticatedRun(workspace, run.id, auth)).toBeUndefined()
  })

  it('stale ALLOW/PASS and lease handoff: refuses decisions after boundary movement and fences a stale owner', async () => {
    const boundaries = {
      runtimeEpoch: 1,
      workspaceGeneration: 1,
      definitionsRevision: 'defs-1',
      storeRevision: 'store-1',
      changeRevision: 'change-1',
      evidenceRevision: 'evidence-1',
      ownerFrontier: 5,
      evaluatedThrough: 7,
    }
    const decision: PreparedDecision = {
      scopeId: 'scope-1',
      operation: 'archive',
      verdict: 'ALLOW',
      reason: 'fresh',
      boundaries,
      operationFingerprint: 'op-1',
      expiresAt: 120,
      authorizationId: 'auth-1',
    }
    const store = new ProjectionStore()
    store.applyDelta({
      workspaceId: WORKSPACE_ID,
      runtimeEpoch: 1,
      definitionsRevision: 'defs-1',
      storeRevision: 'store-1',
      definitionsState: { state: 'ready', revision: 'defs-1' },
      decisions: [decision],
    })
    const request: GateRequest = {
      scopeId: 'scope-1',
      operation: 'archive',
      operationFingerprint: 'op-1',
      boundaries,
      now: 100,
    }
    expect(store.lookupDecision(WORKSPACE_ID, request)).toEqual(decision)
    expect(
      preparedDecisionAllows(decision, {
        ...request,
        boundaries: { ...boundaries, storeRevision: 'store-2' },
      }),
    ).toBe(false)
    expect(preparedDecisionAllows(decision, { ...request, now: 120 })).toBe(false)
    store.invalidateScope(WORKSPACE_ID, 'scope-1')
    expect(store.lookupDecision(WORKSPACE_ID, request)).toBeUndefined()

    const executor = new ProtectedExecutor({ now: () => 100, ttlMs: 50 })
    const binding: ProtectedBinding = {
      workspace: 'workspace-crash',
      session: 'session-1',
      turn: 'turn-1',
      generation: 1,
      callId: 'call-1',
      owner: 'owner-a',
      head: 'a'.repeat(40),
      inputDigest: 'digest-1',
      operation: 'archive',
      operationFingerprint: 'op-1',
    }
    const grant = executor.authorize({ binding })
    if (!grant.ok) throw new Error(`expected authorization: ${grant.reason}`)
    const gate = deferred<ProtectedEvidence>()
    let sideEffects = 0
    const inFlight = executor.execute({
      authorizationId: grant.authorizationId,
      binding,
      revalidate: () => gate.promise,
      operation: () => {
        sideEffects += 1
      },
    })
    // Stop/restart revokes the authorization while revalidation is still unresolved.
    executor.revoke({ workspace: binding.workspace }, 'host restarted')
    gate.resolve({ ok: true, binding: { ...binding } })
    expect((await inFlight).ok).toBe(false)
    expect(sideEffects).toBe(0)
    const replay = await executor.execute({
      authorizationId: grant.authorizationId,
      binding,
      revalidate: () => ({ ok: true, binding: { ...binding } }),
      operation: () => {
        sideEffects += 1
      },
    })
    expect(replay.ok).toBe(false)
    expect(sideEffects).toBe(0)

    const leaseDir = await tempDirectory('workflows-crash-lease-')
    let leaseClock = 1_000
    const crashedOwner = new LeaseManager(leaseDir, 'owner-crashed', {
      ttlMs: 50_000,
      now: () => leaseClock,
    })
    const nextOwner = new LeaseManager(leaseDir, 'owner-restarted', {
      ttlMs: 50_000,
      now: () => leaseClock,
    })
    const crashedLease = await crashedOwner.acquire()
    if (crashedLease === undefined) throw new Error('expected the crashed owner lease')
    expect(crashedLease.epoch).toBe(1)
    // The crashed process never releases: the successor waits for the real TTL
    // boundary before taking the handoff epoch.
    expect(await nextOwner.acquire()).toBeUndefined()
    leaseClock += 50_001
    const handoffLease = await nextOwner.acquire()
    expect(handoffLease).toMatchObject({ ownerId: 'owner-restarted', epoch: 2 })
    expect(await crashedOwner.verifyFence(crashedLease)).toBe(false)
    let staleLeaseMutated = false
    await expect(
      crashedOwner.withFence(crashedLease, () => {
        staleLeaseMutated = true
      }),
    ).rejects.toBeInstanceOf(LeaseFenceError)
    expect(staleLeaseMutated).toBe(false)
    if (handoffLease !== undefined) {
      expect(await nextOwner.withFence(handoffLease, () => 'committed')).toBe('committed')
      expect(await nextOwner.release(handoffLease)).toBe(true)
    }
  })
})
