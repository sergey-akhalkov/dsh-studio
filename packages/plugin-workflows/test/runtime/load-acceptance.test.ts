import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { defaultGit, type GitRunner } from '../../src/host/git.ts'
import { HostAuth } from '../../src/host/host-auth.ts'
import {
  SNAPSHOT_FORMAT_VERSION,
  SnapshotCache,
  SnapshotIntegrityError,
  SnapshotStaleError,
  snapshotKey,
} from '../../src/host/review/snapshot-cache.ts'
import { WorktreeIndex } from '../../src/host/review/worktree-index.ts'
import {
  createRun,
  listAuthenticatedRunsReporting,
  readAuthenticatedRun,
  verifiedSnapshotPath,
  writeRun,
} from '../../src/host/runs.ts'
import { PRIORITY } from '../../src/host/runtime/contracts.ts'
import { LeaseBusyError, LeaseFenceError, LeaseManager } from '../../src/host/runtime/leases.ts'
import { RuntimeScheduler } from '../../src/host/runtime/scheduler.ts'
import {
  ACCEPTANCE_EVENT_LOOP_LAG_CEILING_MS,
  ACCEPTANCE_INJECTED_DELAYS_MS,
  ACCEPTANCE_SNAPSHOT_STATES,
  createIncidentWorkload,
  DEFAULT_GENERATED_AT,
  isIsolatedTempWorkspace,
  type LiveProfileFingerprint,
  LOAD_ACCEPTANCE_EVENT_BYTES,
  LOAD_ACCEPTANCE_EVENT_MEGABYTES,
  LOAD_ACCEPTANCE_LOCK_DURATIONS_MS,
  LOAD_ACCEPTANCE_LOCK_KINDS,
  LOAD_ACCEPTANCE_PROCESSES,
  LOAD_ACCEPTANCE_RUN_SIZES,
  LOAD_ACCEPTANCE_SESSIONS,
  LOAD_ACCEPTANCE_SNAPSHOT_BYTES,
  liveProfileFingerprint,
  runLoadAcceptanceMatrix,
  syntheticDigest,
} from './performance-harness.ts'

/**
 * Isolated load acceptance: the first test reports the deterministic synthetic
 * matrix; the remaining tests exercise real HMAC-signed runs, real Git digests,
 * real snapshot files, real leases and real scheduler priority without sleeping
 * for the 5 s/60 s/10 min lock durations. The 1,000-run real signed workload is
 * materialized and timed in acceptance-report.test.ts.
 */

const directories: string[] = []
const KEY = Buffer.alloc(32, 0x33)
let previousDshHome: string | undefined
let liveBefore: LiveProfileFingerprint | undefined

beforeEach(async () => {
  previousDshHome = process.env.DSH_HOME
  liveBefore = await liveProfileFingerprint()
  process.env.DSH_HOME = await tempDirectory('workflows-load-home-')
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
    throw new Error('acceptance fixture escaped the isolated temp directory')
  }
  directories.push(directory)
  return directory
}

function deferred<T = void>() {
  let resolve!: (value: T | PromiseLike<T>) => void
  const promise = new Promise<T>((done) => {
    resolve = done
  })
  return { promise, resolve }
}

function sha256(value: string | Buffer): string {
  return createHash('sha256').update(value).digest('hex')
}

function git(cwd: string, args: readonly string[]): string {
  return execFileSync('git', [...args], { cwd, encoding: 'utf8' })
}

describe('isolated load acceptance matrix', () => {
  it('reports the deterministic fake-clock matrix over all run, session, process, snapshot and lock shapes', () => {
    const report = runLoadAcceptanceMatrix({ generatedAt: DEFAULT_GENERATED_AT })
    expect(report.pass).toBe(true)
    expect(report.failures).toEqual([])
    expect(report.synthetic).toBe(true)
    expect(report.isolation).toEqual({ tempDirOnly: true, liveProfileTouched: false })
    expect(report.matrix).toMatchObject({
      runSizes: [...LOAD_ACCEPTANCE_RUN_SIZES],
      sessions: [...LOAD_ACCEPTANCE_SESSIONS],
      processes: [...LOAD_ACCEPTANCE_PROCESSES],
      eventBytes: LOAD_ACCEPTANCE_EVENT_BYTES,
      eventMegabytes: LOAD_ACCEPTANCE_EVENT_MEGABYTES,
      snapshots: [...ACCEPTANCE_SNAPSHOT_STATES],
      lockKinds: [...LOAD_ACCEPTANCE_LOCK_KINDS],
      lockDurationsMs: [...LOAD_ACCEPTANCE_LOCK_DURATIONS_MS],
    })
    expect(LOAD_ACCEPTANCE_RUN_SIZES).toEqual([0, 1_000, 10_000, 100_000])
    expect(LOAD_ACCEPTANCE_EVENT_BYTES).toBe(52_000_000)
    expect(LOAD_ACCEPTANCE_LOCK_DURATIONS_MS).toEqual([5_000, 60_000, 600_000])
    expect(report.rows.every((row) => row.real === false && row.syntheticMetadata === true)).toBe(
      true,
    )
    expect(report.rows.some((row) => row.runs === 100_000)).toBe(true)
    expect(report.rows.some((row) => row.lock?.heldMs === 600_000)).toBe(true)
    expect(report.rows.every((row) => row.eventBytes === LOAD_ACCEPTANCE_EVENT_BYTES)).toBe(true)
    expect(
      report.rows.every(
        (row) =>
          row.injectedDelaysMs.gitMs === ACCEPTANCE_INJECTED_DELAYS_MS.gitMs &&
          row.injectedDelaysMs.digestMs === ACCEPTANCE_INJECTED_DELAYS_MS.digestMs &&
          row.injectedDelaysMs.journalMs === ACCEPTANCE_INJECTED_DELAYS_MS.journalMs &&
          row.injectedDelaysMs.snapshotMs > 0,
      ),
    ).toBe(true)
    expect(report.rows.every((row) => row.handlerMs.p95 <= 2 && row.handlerMs.max <= 10)).toBe(true)
    expect(
      report.rows.every(
        (row) =>
          row.mutationReceiptMs.p95 <= 2 &&
          row.mutationReceiptMs.p99 <= 5 &&
          row.mutationReceiptMs.max <= 20,
      ),
    ).toBe(true)
    expect(
      report.rows.every((row) => row.eventLoopLagMs.max <= ACCEPTANCE_EVENT_LOOP_LAG_CEILING_MS),
    ).toBe(true)
    expect(report.summary).toMatchObject({
      staleAllows: 0,
      stalePasses: 0,
      missedTriggers: 0,
      duplicateTriggers: 0,
      totalHandlerRunReads: 0,
    })
    expect(report.summary.maxRecoveryMs).toBeLessThanOrEqual(2_000)
    expect(report.summary.totalFullVerifications).toBe(report.rows.length)
    expect(report.slo.pass).toBe(true)
    expect(report.slo.failures).toEqual([])
    const staleOrCorrupt = report.rows.filter(
      (row) => row.snapshot === 'stale' || row.snapshot === 'corrupt',
    )
    expect(staleOrCorrupt.length).toBeGreaterThanOrEqual(2)
    expect(staleOrCorrupt.every((row) => row.snapshotBytes === 0 && !row.snapshotCacheHit)).toBe(
      true,
    )
    const valid = report.rows.filter((row) => row.snapshot === 'valid')
    expect(valid.every((row) => row.snapshotCacheHit)).toBe(true)
    expect(
      valid.every(
        (row) =>
          row.snapshotBytes === LOAD_ACCEPTANCE_SNAPSHOT_BYTES && row.snapshotStageMs.copyMs > 0,
      ),
    ).toBe(true)
    const second = runLoadAcceptanceMatrix({ generatedAt: DEFAULT_GENERATED_AT })
    expect(JSON.stringify(second)).toBe(JSON.stringify(report))
  })

  it('materializes 16 real HMAC-signed runs and keeps 10,000/100,000-run / 52 MB shapes synthetic', async () => {
    const workspace = await tempDirectory('workflows-load-signed-')
    const auth = HostAuth.fromKey(KEY)
    const definitions = ['task-review', 'lane-review', 'spec-review', 'integration', 'verify']
    const realRuns = 16
    const baseTime = 1_700_000_000_000
    const created = []
    for (let index = 0; index < realRuns; index += 1) {
      const run = createRun({
        id: `run-real-load-${String(index).padStart(3, '0')}`,
        definition: definitions[index % definitions.length] ?? 'verify',
        trigger: index % 2 === 0 ? 'turn.stopping' : 'fs.change',
        session: `session-${String((index % 8) + 1)}`,
        workspace,
        context: {
          name: `load-${String(index)}`,
          incident: { files: 5_901, logicalBytes: 62_800_000, materialized: false },
        },
        steps: ['requirements', 'review'],
        now: baseTime + index,
      })
      expect(await writeRun(workspace, run, auth)).toBe(true)
      created.push(run)
    }

    let fullVerifications = 0
    const verifyOnce = () => {
      fullVerifications += 1
    }
    const first = await listAuthenticatedRunsReporting(workspace, auth, {
      onFullVerification: verifyOnce,
    })
    expect(first.complete).toBe(true)
    expect(first.runs).toHaveLength(realRuns)
    expect(fullVerifications).toBe(1)
    for (const run of created) {
      expect(await readAuthenticatedRun(workspace, run.id, auth)).toEqual(run)
    }
    const cached = await listAuthenticatedRunsReporting(workspace, auth, {
      onFullVerification: verifyOnce,
    })
    expect(cached.runs).toHaveLength(realRuns)
    expect(fullVerifications).toBe(1)

    const extra = createRun({
      id: 'run-real-load-extra',
      definition: 'verify',
      trigger: 'turn.stopping',
      session: 'session-8',
      workspace,
      context: { name: 'load-extra' },
      steps: ['requirements'],
      now: baseTime + realRuns,
    })
    expect(await writeRun(workspace, extra, auth)).toBe(true)
    const staleRevision = await listAuthenticatedRunsReporting(workspace, auth, {
      onFullVerification: verifyOnce,
    })
    expect(staleRevision.runs).toHaveLength(realRuns + 1)
    expect(fullVerifications).toBe(2)

    const snapshotFile = verifiedSnapshotPath(workspace)
    const corrupted = JSON.parse(await readFile(snapshotFile, 'utf8')) as {
      readonly runs: Array<{ readonly id: string }>
      readonly signature: string
    }
    expect(corrupted.runs[0]?.id).toBe(created[0]?.id)
    await writeFile(
      snapshotFile,
      `${JSON.stringify({ ...corrupted, signature: 'f'.repeat(64) })}\n`,
      'utf8',
    )
    const recovered = await listAuthenticatedRunsReporting(workspace, auth, {
      onFullVerification: verifyOnce,
    })
    expect(recovered.runs).toHaveLength(realRuns + 1)
    expect(fullVerifications).toBe(3)
    expect(
      await listAuthenticatedRunsReporting(workspace, auth, { onFullVerification: verifyOnce }),
    ).toMatchObject({ complete: true })
    expect(fullVerifications).toBe(3)
    const wrongKey = HostAuth.fromKey(Buffer.alloc(32, 0x44))
    expect((await listAuthenticatedRunsReporting(workspace, wrongKey)).runs).toEqual([])
    expect(isIsolatedTempWorkspace(workspace)).toBe(true)

    for (const runs of LOAD_ACCEPTANCE_RUN_SIZES) {
      const workload = await createIncidentWorkload({
        runs,
        sessions: 8,
        processes: 2,
        materializeRecords: false,
      })
      try {
        expect(isIsolatedTempWorkspace(workload.workspaceDir)).toBe(true)
        expect(workload.fixture).toMatchObject({
          schemaVersion: 1,
          synthetic: true,
          mode: 'synthetic-metadata-only',
          runs: { count: runs, materialized: 0 },
          events: {
            logicalBytes: LOAD_ACCEPTANCE_EVENT_BYTES,
            synthetic: true,
          },
          sessions: 8,
          processes: 2,
        })
        expect(workload.materializedRecordPaths).toEqual([])
        expect(workload.records).toHaveLength(runs)
        if (runs > 0) {
          const first = workload.records[0]
          expect(first?.signature.algorithm).toBe('synthetic-json-metadata')
          expect(first?.signature.digest).toBe(
            syntheticDigest(`${first?.id}:${first?.definition}:${first?.status}:0`),
          )
        }
        const manifest = JSON.parse(await readFile(workload.manifestPath, 'utf8')) as {
          readonly events: { readonly logicalBytes: number }
          readonly runs: { readonly count: number; readonly materialized: number }
        }
        expect(manifest.events.logicalBytes).toBe(52_000_000)
        expect(manifest.runs).toMatchObject({ count: runs, materialized: 0 })
        const runFiles = await readdir(join(workload.workspaceDir, '.dsh', 'workflows', 'runs'))
        expect(runFiles).toEqual(['synthetic-fixture.json'])
      } finally {
        await workload.cleanup()
      }
    }
  })

  it('reuses real valid snapshots after restart and rejects stale or corrupt snapshots', async () => {
    const root = await tempDirectory('workflows-load-snapshots-')
    const source = join(root, 'source')
    await mkdir(join(source, 'nested'), { recursive: true })
    await writeFile(join(source, 'a.txt'), 'alpha\n', 'utf8')
    await writeFile(join(source, 'nested', 'b.txt'), 'beta\n', 'utf8')
    const baseKey = {
      repositoryIdentity: 'repo-load',
      worktreeIdentity: 'worktree-load',
      reviewScope: 'task:load-1',
      headOid: 'a'.repeat(40),
      verifiedInputsDigest: 'b'.repeat(64),
      changeDigest: 'c'.repeat(64),
      snapshotFormatVersion: SNAPSHOT_FORMAT_VERSION,
    }
    const cacheDir = join(root, 'cache-cold')
    const coldCache = new SnapshotCache(cacheDir)
    const cold = await coldCache.create({
      ...baseKey,
      generation: 1,
      sources: [{ directory: source }],
      verify: () => true,
    })
    expect(cold.key).toBe(snapshotKey(baseKey))
    expect(cold.manifest.files.map((file) => file.path)).toEqual(['a.txt', 'nested/b.txt'])
    expect(coldCache.stats.builds).toBe(1)
    await expect(coldCache.verifyManifest(cold.directory, cold.manifest)).resolves.toEqual(
      cold.manifest,
    )

    const restarted = new SnapshotCache(cacheDir)
    const lease = await restarted.open('task:load-1', { ...baseKey, generation: 1 })
    const reused = await lease.ready
    await lease.release()
    expect(reused.key).toBe(cold.key)
    expect(restarted.stats).toMatchObject({ builds: 0, hits: 1 })
    const reviewerCopy = join(root, 'reviewer-copy')
    await restarted.materializeWritable(reused, reviewerCopy)
    await writeFile(join(reviewerCopy, 'a.txt'), 'reviewer edit\n', 'utf8')
    expect(await readFile(join(cold.directory, 'a.txt'), 'utf8')).toBe('alpha\n')

    await writeFile(join(cold.directory, 'a.txt'), 'tampered snapshot\n', 'utf8')
    const corrupt = new SnapshotCache(cacheDir)
    await expect(corrupt.open('task:load-1', { ...baseKey, generation: 1 })).rejects.toBeInstanceOf(
      SnapshotIntegrityError,
    )
    await corrupt.evict(cold.key)
    const recovered = await corrupt.create({
      ...baseKey,
      generation: 1,
      sources: [{ directory: source }],
      verify: () => true,
    })
    expect(await readFile(join(recovered.directory, 'a.txt'), 'utf8')).toBe('alpha\n')
    await expect(corrupt.verifyManifest(recovered.directory, recovered.manifest)).resolves.toEqual(
      recovered.manifest,
    )

    const staleKey = { ...baseKey, reviewScope: 'task:load-stale' }
    const staleCache = new SnapshotCache(join(root, 'cache-stale'))
    const verificationStarted = deferred()
    const releaseVerification = deferred()
    const pending = staleCache.create({
      ...staleKey,
      generation: 1,
      sources: [{ directory: source }],
      verify: async (captured) => {
        verificationStarted.resolve()
        await releaseVerification.promise
        return { ...captured, verifiedInputsDigest: 'd'.repeat(64) }
      },
    })
    const rejection = expect(pending).rejects.toBeInstanceOf(SnapshotStaleError)
    await verificationStarted.promise
    // Concurrent external write while verification is held: the captured generation is stale.
    await writeFile(join(source, 'a.txt'), 'external change during preparation\n', 'utf8')
    releaseVerification.resolve()
    await rejection
    expect(staleCache.stats.stale).toBe(1)
    expect(await readdir(staleCache.snapshotsDir).catch(() => [])).not.toContain(
      snapshotKey(staleKey),
    )
  })

  it('detects concurrent external writes while Git status is delayed and rehashes only invalidated inputs', async () => {
    const repo = await tempDirectory('workflows-load-git-')
    git(repo, ['init', '-q'])
    git(repo, ['config', 'core.autocrlf', 'false'])
    git(repo, ['config', 'user.name', 'load-acceptance'])
    git(repo, ['config', 'user.email', 'load-acceptance@example.test'])
    await writeFile(join(repo, 'committed.txt'), 'base\n', 'utf8')
    git(repo, ['add', '-A'])
    git(repo, ['commit', '-qm', 'base'])
    const statusStarted = deferred()
    const releaseStatus = deferred()
    let statusCalls = 0
    const delayedGit: GitRunner = async (args, cwd, signal, env, stdin) => {
      if (args[0] === 'status') {
        statusCalls += 1
        statusStarted.resolve()
        await releaseStatus.promise
      }
      return defaultGit(args, cwd, signal, env, stdin)
    }
    const index = new WorktreeIndex(repo, delayedGit)
    const refreshing = index.refresh()
    await statusStarted.promise
    await writeFile(join(repo, 'external.txt'), 'first external content\n', 'utf8')
    releaseStatus.resolve()
    await refreshing
    expect(index.completeness).toBe(true)
    expect(index.untrackedEntries.get('external.txt')).toMatchObject({
      type: 'file',
      sha256: sha256('first external content\n'),
    })
    const firstDigest = index.canonicalDigest()
    expect(statusCalls).toBe(1)

    await writeFile(join(repo, 'external.txt'), 'second external content\n', 'utf8')
    index.invalidate(['external.txt'])
    await index.refresh()
    expect(index.completeness).toBe(true)
    expect(index.untrackedEntries.get('external.txt')?.sha256).toBe(
      sha256('second external content\n'),
    )
    expect(index.canonicalDigest()).not.toBe(firstDigest)
    expect(statusCalls).toBe(2)
  })

  it('keeps held-lock retries at lower priority on a fake clock and hands off expired leases without stale mutation', async () => {
    let fakeNow = 1_000
    const scheduler = new RuntimeScheduler({ maxHeavy: 1, now: () => fakeNow })
    const order: string[] = []
    const blockerGate = deferred()
    const blocker = scheduler.submit({
      id: 'p4-lock-holder',
      priority: PRIORITY.reconciliationOrRetention,
      workspaceId: 'workspace-load',
      run: async () => {
        order.push('lock-holder')
        await blockerGate.promise
      },
    })
    if (!blocker.ok) throw new Error(`blocker rejected: ${blocker.reason}`)
    const light = scheduler.submit({
      id: 'p0-light',
      priority: PRIORITY.requiredEvent,
      workspaceId: 'workspace-load',
      heavy: false,
      run: () => {
        order.push('light-p0')
      },
    })
    if (!light.ok) throw new Error(`light job rejected: ${light.reason}`)
    const queuedSpecs = [
      ['stale-lock-retry', PRIORITY.reconciliationOrRetention],
      ['snapshot-refresh', PRIORITY.snapshotOrDigest],
      ['admission', PRIORITY.admissionOrPublish],
      ['gate-cancel', PRIORITY.gateOrCancel],
      ['required-persist', PRIORITY.requiredEvent],
    ] as const
    const queued = queuedSpecs.map(([id, priority]) => {
      const result = scheduler.submit({
        id,
        priority,
        workspaceId: 'workspace-load',
        run: () => {
          order.push(id)
        },
      })
      if (!result.ok) throw new Error(`${id} rejected: ${result.reason}`)
      return result
    })
    await light.promise
    fakeNow += 600_000
    blockerGate.resolve()
    await Promise.all([blocker.promise, ...queued.map((entry) => entry.promise)])
    expect(order).toEqual([
      'lock-holder',
      'light-p0',
      'required-persist',
      'gate-cancel',
      'admission',
      'snapshot-refresh',
      'stale-lock-retry',
    ])
    expect(scheduler.stats().waitByPriority[PRIORITY.reconciliationOrRetention].maxMs).toBe(600_000)
    expect(scheduler.stats().waitByPriority[PRIORITY.requiredEvent].maxMs).toBe(600_000)

    const root = await tempDirectory('workflows-load-leases-')
    const leaseDir = join(root, 'handoff')
    let leaseClock = 1_000
    const ownerA = new LeaseManager(leaseDir, 'owner-a', {
      ttlMs: 100,
      now: () => leaseClock,
    })
    const ownerB = new LeaseManager(leaseDir, 'owner-b', {
      ttlMs: 100,
      now: () => leaseClock,
    })
    const leaseA = await ownerA.acquire()
    if (leaseA === undefined) throw new Error('expected owner-a lease')
    expect(leaseA.epoch).toBe(1)
    leaseClock += 600_000
    let staleMutated = false
    await expect(
      ownerA.withFence(leaseA, () => {
        staleMutated = true
      }),
    ).rejects.toBeInstanceOf(LeaseFenceError)
    expect(staleMutated).toBe(false)
    const leaseB = await ownerB.acquire()
    expect(leaseB).toMatchObject({ ownerId: 'owner-b', epoch: 2 })
    await expect(
      ownerA.withFence(leaseA, () => {
        staleMutated = true
      }),
    ).rejects.toBeInstanceOf(LeaseFenceError)
    expect(staleMutated).toBe(false)
    if (leaseB !== undefined) expect(await ownerB.release(leaseB)).toBe(true)

    const busyDir = join(root, 'busy')
    const holder = new LeaseManager(busyDir, 'owner-busy', {
      ttlMs: 600_000,
      now: () => leaseClock,
      lockWaitMs: 0,
    })
    const contender = new LeaseManager(busyDir, 'owner-busy', {
      ttlMs: 600_000,
      now: () => leaseClock,
      lockWaitMs: 0,
    })
    const heldLease = await holder.acquire()
    if (heldLease === undefined) throw new Error('expected busy lock holder lease')
    const entered = deferred()
    const holdGate = deferred()
    const holding = holder.withFence(heldLease, async () => {
      entered.resolve()
      await holdGate.promise
      return 'committed'
    })
    await entered.promise
    let contenderMutated = false
    const busy = await contender
      .withFence(heldLease, () => {
        contenderMutated = true
      })
      .catch((error: unknown) => error)
    expect(busy).toBeInstanceOf(LeaseBusyError)
    expect((busy as LeaseBusyError).retryable).toBe(true)
    expect(contenderMutated).toBe(false)
    holdGate.resolve()
    expect(await holding).toBe('committed')
  })
})
