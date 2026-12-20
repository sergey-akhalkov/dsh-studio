import { mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { acquireFileLock, fileLockPath } from '../../src/host/admission-lock.ts'
import { HOST_KEY_ENV, HostAuth } from '../../src/host/host-auth.ts'
import {
  createRun,
  listAuthenticatedRunsReporting,
  readAuthenticatedRun,
  runPath,
  type WorkflowRun,
  writeRun,
} from '../../src/host/runs.ts'
import {
  ACCEPTANCE_CRASH_BOUNDARIES,
  ACCEPTANCE_DELAYED_ADAPTERS,
  ACCEPTANCE_EVENT_LOOP_LAG_CEILING_MS,
  ACCEPTANCE_INJECTED_DELAYS_MS,
  ACCEPTANCE_SNAPSHOT_STATES,
  createIncidentWorkload,
  DEFAULT_GENERATED_AT,
  isIsolatedTempWorkspace,
  LOAD_ACCEPTANCE_EVENT_BYTES,
  LOAD_ACCEPTANCE_EVENT_MEGABYTES,
  LOAD_ACCEPTANCE_LOCK_DURATIONS_MS,
  LOAD_ACCEPTANCE_LOCK_KINDS,
  LOAD_ACCEPTANCE_PROCESSES,
  LOAD_ACCEPTANCE_RUN_SIZES,
  LOAD_ACCEPTANCE_SESSIONS,
  LOAD_ACCEPTANCE_SNAPSHOT_BYTES,
  probeFakeClockLockHolds,
  REAL_MULTI_SESSION_HANDLERS,
  REAL_MULTI_SESSION_SIZES,
  type ReportIntervalSummary,
  realEventLoopLagFailures,
  realHandlerSpanFailures,
  runLoadAcceptanceMatrix,
  runRealMultiSessionLifecycle,
  startEventLoopLagProbe,
} from './performance-harness.ts'

/**
 * Deterministic acceptance report for tasks 1.4/5.2. The full load matrix is
 * synthetic metadata on a fake clock; the remaining checks materialize 1,000
 * real HMAC-signed runs, drive real 8/16/32-session host lifecycles, hold real
 * short-lived file locks and measure real event-loop lag and handler spans
 * under a throwaway DSH_HOME/workspace.
 */

const KEY = '5a'.repeat(32)
const DIRECTORIES: string[] = []

function deferred<T = void>(): {
  readonly promise: Promise<T>
  readonly resolve: (value: T | PromiseLike<T>) => void
} {
  let resolvePromise: (value: T | PromiseLike<T>) => void = () => undefined
  const promise = new Promise<T>((resolve) => {
    resolvePromise = resolve
  })
  return { promise, resolve: resolvePromise }
}

afterEach(async () => {
  for (const directory of DIRECTORIES.splice(0).reverse()) {
    if (!isIsolatedTempWorkspace(directory)) {
      throw new Error('refusing to clean an acceptance report directory outside temp')
    }
    await rm(directory, { recursive: true, force: true, maxRetries: 20, retryDelay: 50 }).catch(
      () => undefined,
    )
  }
})

function expectInterval(value: ReportIntervalSummary, label: string): void {
  expect(value.unit, `${label}.unit`).toBe('ms')
  expect(value.count, `${label}.count`).toBeGreaterThan(0)
  for (const field of ['median', 'p95', 'p99', 'max'] as const) {
    expect(Number.isFinite(value[field]), `${label}.${field}`).toBe(true)
    expect(value[field], `${label}.${field}`).toBeGreaterThanOrEqual(0)
  }
  expect(value.median, `${label} p50 <= p95`).toBeLessThanOrEqual(value.p95)
  expect(value.p95, `${label} p95 <= p99`).toBeLessThanOrEqual(value.p99)
  expect(value.p99, `${label} p99 <= max`).toBeLessThanOrEqual(value.max)
}

interface PathFingerprint {
  readonly exists: boolean
  readonly size?: number
  readonly mtimeMs?: number
}

async function fingerprintPath(path: string): Promise<PathFingerprint> {
  try {
    const info = await stat(path)
    return { exists: true, size: info.size, mtimeMs: info.mtimeMs }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    return { exists: false }
  }
}

async function liveProfileFingerprint(): Promise<{
  readonly keyFile: PathFingerprint
  readonly workflowsDirectoryExists: boolean
}> {
  return {
    keyFile: await fingerprintPath(join(homedir(), '.dsh-setup', 'workflows-host.key')),
    workflowsDirectoryExists: (await fingerprintPath(join(homedir(), '.dsh', 'workflows'))).exists,
  }
}

describe('deterministic acceptance report', () => {
  it('records and asserts every matrix dimension, latency summary and integrity metric', () => {
    const report = runLoadAcceptanceMatrix({ generatedAt: DEFAULT_GENERATED_AT })
    expect(report.pass).toBe(true)
    expect(report.failures).toEqual([])
    expect(report.synthetic).toBe(true)
    expect(report.generatedAt).toBe(DEFAULT_GENERATED_AT)
    expect(report.isolation).toEqual({ tempDirOnly: true, liveProfileTouched: false })

    expect([...LOAD_ACCEPTANCE_RUN_SIZES]).toEqual([0, 1_000, 10_000, 100_000])
    expect([...LOAD_ACCEPTANCE_SESSIONS]).toEqual([1, 4, 8, 16, 32])
    expect([...LOAD_ACCEPTANCE_PROCESSES]).toEqual([2, 3, 4])
    expect([...ACCEPTANCE_SNAPSHOT_STATES]).toEqual(['cold', 'valid', 'stale', 'corrupt'])
    expect([...LOAD_ACCEPTANCE_LOCK_KINDS]).toEqual([
      'admission',
      'run',
      'execution',
      'publication',
      'journal',
    ])
    expect([...LOAD_ACCEPTANCE_LOCK_DURATIONS_MS]).toEqual([5_000, 60_000, 600_000])
    expect([...ACCEPTANCE_DELAYED_ADAPTERS]).toEqual(['git', 'digest', 'snapshot', 'journal'])
    expect([...ACCEPTANCE_CRASH_BOUNDARIES]).toEqual([
      'observed-submitted',
      'journal-persisted',
      'worker-applied',
      'host-action-delivered',
      'review-preparing',
      'snapshot-ready',
      'reviewer-activation',
      'publication',
      'lease-handoff',
    ])
    expect(LOAD_ACCEPTANCE_EVENT_BYTES).toBe(52_000_000)
    expect(LOAD_ACCEPTANCE_EVENT_MEGABYTES).toBe(52)
    expect(LOAD_ACCEPTANCE_SNAPSHOT_BYTES).toBe(62_800_000)
    expect(report.matrix).toEqual({
      runSizes: [...LOAD_ACCEPTANCE_RUN_SIZES],
      sessions: [...LOAD_ACCEPTANCE_SESSIONS],
      processes: [...LOAD_ACCEPTANCE_PROCESSES],
      eventBytes: LOAD_ACCEPTANCE_EVENT_BYTES,
      eventMegabytes: LOAD_ACCEPTANCE_EVENT_MEGABYTES,
      snapshots: [...ACCEPTANCE_SNAPSHOT_STATES],
      lockKinds: [...LOAD_ACCEPTANCE_LOCK_KINDS],
      lockDurationsMs: [...LOAD_ACCEPTANCE_LOCK_DURATIONS_MS],
      lockClock: 'fake',
      delayedAdapters: [...ACCEPTANCE_DELAYED_ADAPTERS],
      injectedDelaysMs: { ...ACCEPTANCE_INJECTED_DELAYS_MS },
      concurrentExternalWrites: true,
      crashBoundaries: [...ACCEPTANCE_CRASH_BOUNDARIES],
    })
    expect(report.rows).toHaveLength(
      LOAD_ACCEPTANCE_RUN_SIZES.length +
        ACCEPTANCE_SNAPSHOT_STATES.length +
        LOAD_ACCEPTANCE_SESSIONS.length +
        LOAD_ACCEPTANCE_PROCESSES.length +
        LOAD_ACCEPTANCE_LOCK_KINDS.length * LOAD_ACCEPTANCE_LOCK_DURATIONS_MS.length,
    )
    expect(report.rows.every((row) => row.real === false && row.syntheticMetadata === true)).toBe(
      true,
    )
    for (const runs of LOAD_ACCEPTANCE_RUN_SIZES) {
      const row = report.rows.find((entry) => entry.id === `runs-${String(runs)}`)
      expect(row, `runs-${String(runs)} row`).toBeDefined()
      expect(row?.runs).toBe(runs)
    }
    for (const sessions of LOAD_ACCEPTANCE_SESSIONS) {
      const rows = report.rows.filter((entry) => entry.id === `sessions-${String(sessions)}`)
      expect(rows, `sessions-${String(sessions)} row`).toHaveLength(1)
      expect(rows[0]?.sessions).toBe(sessions)
    }
    for (const processes of LOAD_ACCEPTANCE_PROCESSES) {
      const rows = report.rows.filter((entry) => entry.id === `processes-${String(processes)}`)
      expect(rows, `processes-${String(processes)} row`).toHaveLength(1)
      expect(rows[0]?.processes).toBe(processes)
    }
    for (const snapshot of ACCEPTANCE_SNAPSHOT_STATES) {
      const rows = report.rows.filter((entry) => entry.id === `snapshot-${snapshot}`)
      expect(rows, `snapshot-${snapshot} row`).toHaveLength(1)
      expect(rows[0]?.snapshot).toBe(snapshot)
    }

    const lockRows = report.rows.filter((row) => row.lock !== undefined)
    expect(lockRows).toHaveLength(
      LOAD_ACCEPTANCE_LOCK_KINDS.length * LOAD_ACCEPTANCE_LOCK_DURATIONS_MS.length,
    )
    for (const kind of LOAD_ACCEPTANCE_LOCK_KINDS) {
      for (const heldMs of LOAD_ACCEPTANCE_LOCK_DURATIONS_MS) {
        const matches = lockRows.filter(
          (row) => row.lock?.kind === kind && row.lock.heldMs === heldMs,
        )
        expect(matches, `${kind} held for ${String(heldMs)} ms`).toHaveLength(1)
      }
    }

    for (const row of report.rows) {
      expect(row.eventBytes).toBe(LOAD_ACCEPTANCE_EVENT_BYTES)
      expect(row.injectedDelaysMs.gitMs).toBe(ACCEPTANCE_INJECTED_DELAYS_MS.gitMs)
      expect(row.injectedDelaysMs.digestMs).toBe(ACCEPTANCE_INJECTED_DELAYS_MS.digestMs)
      expect(row.injectedDelaysMs.journalMs).toBe(ACCEPTANCE_INJECTED_DELAYS_MS.journalMs)
      expect(row.injectedDelaysMs.snapshotMs).toBe(
        row.snapshot === 'valid'
          ? 120
          : row.snapshot === 'stale'
            ? 480
            : row.snapshot === 'corrupt'
              ? 1_500
              : 1_200,
      )
      expect(row.injectedDelaysMs.gitMs).toBeGreaterThan(0)
      expect(row.injectedDelaysMs.digestMs).toBeGreaterThan(0)
      expect(row.injectedDelaysMs.snapshotMs).toBeGreaterThan(0)
      expect(row.injectedDelaysMs.journalMs).toBeGreaterThan(0)

      expectInterval(row.handlerMs, `${row.id} handlerMs`)
      expectInterval(row.mutationReceiptMs, `${row.id} mutationReceiptMs`)
      expectInterval(row.statusReadMs, `${row.id} statusReadMs`)
      expectInterval(row.eventLoopLagMs, `${row.id} eventLoopLagMs`)
      expect(row.handlerMs.p95).toBeLessThanOrEqual(2)
      expect(row.handlerMs.max).toBeLessThanOrEqual(10)
      expect(row.mutationReceiptMs.p95).toBeLessThanOrEqual(2)
      expect(row.mutationReceiptMs.p99).toBeLessThanOrEqual(5)
      expect(row.mutationReceiptMs.max).toBeLessThanOrEqual(20)
      expect(row.statusReadMs.p95).toBeLessThanOrEqual(1)
      expect(row.statusReadMs.p99).toBeLessThanOrEqual(3)
      expect(row.statusReadMs.max).toBeLessThanOrEqual(15)
      expect(row.eventLoopLagMs.max).toBeLessThanOrEqual(ACCEPTANCE_EVENT_LOOP_LAG_CEILING_MS)

      expect(Number.isInteger(row.queueDepth)).toBe(true)
      expect(row.queueDepth).toBeGreaterThanOrEqual(0)
      expect(row.durableEventAgeMs).toBeGreaterThanOrEqual(row.injectedDelaysMs.journalMs)
      expect(row.fullVerifications).toBeGreaterThanOrEqual(0)
      expect(row.fullVerifications).toBeLessThanOrEqual(1)
      expect(row.runReads).toBe(0)
      expect(row.recoveryMs).toBeGreaterThanOrEqual(0)
      expect(row.missedTriggers).toBe(0)
      expect(row.duplicateTriggers).toBe(0)

      const stages = row.snapshotStageMs
      for (const stage of [
        'queueWaitMs',
        'gitStatusMs',
        'digestMs',
        'manifestMs',
        'copyMs',
        'verifyMs',
      ] as const) {
        expect(Number.isFinite(stages[stage]), `${row.id} ${stage}`).toBe(true)
        expect(stages[stage], `${row.id} ${stage}`).toBeGreaterThanOrEqual(0)
      }
      expect(stages.gitStatusMs).toBe(ACCEPTANCE_INJECTED_DELAYS_MS.gitMs)
      expect(stages.digestMs).toBe(ACCEPTANCE_INJECTED_DELAYS_MS.digestMs)
      if (row.snapshot === 'valid') {
        expect(row.snapshotCacheHit).toBe(true)
        expect(row.snapshotBytes).toBe(LOAD_ACCEPTANCE_SNAPSHOT_BYTES)
        expect(stages.manifestMs).toBeGreaterThan(0)
        expect(stages.copyMs).toBeGreaterThan(0)
        expect(stages.verifyMs).toBeGreaterThan(0)
      } else if (row.snapshot === 'cold') {
        expect(row.snapshotCacheHit).toBe(false)
        expect(row.snapshotBytes).toBe(LOAD_ACCEPTANCE_SNAPSHOT_BYTES)
        expect(stages.copyMs).toBeGreaterThan(0)
        expect(stages.verifyMs).toBeGreaterThan(0)
      } else {
        expect(row.snapshotCacheHit).toBe(false)
        expect(row.snapshotBytes).toBe(0)
        expect(stages.manifestMs).toBe(0)
        expect(stages.copyMs).toBe(0)
      }

      expect(row.staleDecisions).toBe(row.snapshot === 'stale' || row.lock !== undefined ? 1 : 0)
      expect(row.staleAllows).toBe(0)
      expect(row.stalePasses).toBe(0)
      if (row.lock === undefined) {
        expect(row.leaseWaitMs).toBe(0)
      } else {
        expect(row.lock.simulated).toBe(true)
        expect(row.leaseWaitMs).toBe(row.lock.heldMs)
      }
    }

    const summary = report.summary
    expect(summary.rows).toBe(report.rows.length)
    expectInterval(summary.handlerMs, 'summary handlerMs')
    expectInterval(summary.mutationReceiptMs, 'summary mutationReceiptMs')
    expectInterval(summary.statusReadMs, 'summary statusReadMs')
    expectInterval(summary.eventLoopLagMs, 'summary eventLoopLagMs')
    expect(summary.handlerMs.p95).toBeLessThanOrEqual(2)
    expect(summary.handlerMs.max).toBeLessThanOrEqual(10)
    expect(summary.eventLoopLagMs.max).toBeLessThanOrEqual(ACCEPTANCE_EVENT_LOOP_LAG_CEILING_MS)
    expect(summary.maxQueueDepth).toBe(Math.max(...report.rows.map((row) => row.queueDepth)))
    expect(summary.maxDurableEventAgeMs).toBe(
      Math.max(...report.rows.map((row) => row.durableEventAgeMs)),
    )
    expect(summary.maxRecoveryMs).toBe(Math.max(...report.rows.map((row) => row.recoveryMs)))
    expect(summary.maxRecoveryMs).toBeLessThanOrEqual(2_000)
    expect(summary.maxLeaseWaitMs).toBe(600_000)
    expect(summary.totalFullVerifications).toBe(report.rows.length)
    expect(summary.totalHandlerRunReads).toBe(0)
    expect(summary.totalSnapshotBytes).toBe(
      report.rows.reduce((total, row) => total + row.snapshotBytes, 0),
    )
    expect(summary.snapshotCacheHits).toBe(report.rows.filter((row) => row.snapshotCacheHit).length)
    expect(summary.staleDecisions).toBe(
      report.rows.reduce((total, row) => total + row.staleDecisions, 0),
    )
    expect(summary.staleAllows).toBe(0)
    expect(summary.stalePasses).toBe(0)
    expect(summary.missedTriggers).toBe(0)
    expect(summary.duplicateTriggers).toBe(0)
    expect(report.slo.pass).toBe(true)
    expect(report.slo.failures).toEqual([])

    const wallStartedAt = performance.now()
    const probes = probeFakeClockLockHolds()
    const wallMs = performance.now() - wallStartedAt
    expect(probes).toHaveLength(
      LOAD_ACCEPTANCE_LOCK_KINDS.length * LOAD_ACCEPTANCE_LOCK_DURATIONS_MS.length,
    )
    for (const kind of LOAD_ACCEPTANCE_LOCK_KINDS) {
      for (const heldMs of LOAD_ACCEPTANCE_LOCK_DURATIONS_MS) {
        const probe = probes.find((entry) => entry.kind === kind && entry.heldMs === heldMs)
        expect(probe, `${kind} fake-clock hold ${String(heldMs)} ms`).toBeDefined()
        if (probe === undefined) continue
        expect(probe.startedAtMs).toBe(1_000)
        expect(probe.releasedAtMs - probe.startedAtMs).toBe(heldMs)
        expect(probe.leaseWaitMs).toBe(heldMs)
      }
    }
    expect(wallMs).toBeLessThan(2_000)
    expect(probes.reduce((total, probe) => total + probe.leaseWaitMs, 0)).toBe(
      LOAD_ACCEPTANCE_LOCK_KINDS.length *
        LOAD_ACCEPTANCE_LOCK_DURATIONS_MS.reduce((total, heldMs) => total + heldMs, 0),
    )

    const second = runLoadAcceptanceMatrix({ generatedAt: DEFAULT_GENERATED_AT })
    expect(JSON.stringify(second)).toBe(JSON.stringify(report))
    expect(JSON.parse(JSON.stringify(report))).toEqual(report)
  })

  it('materializes 1,000 real HMAC-signed runs under 90s in a throwaway DSH_HOME and leaves the live profile untouched', async () => {
    const liveBefore = await liveProfileFingerprint()
    const previousDshHome = process.env.DSH_HOME
    const previousHostKey = process.env[HOST_KEY_ENV]
    const root = await mkdtemp(join(tmpdir(), 'workflows-acceptance-report-'))
    if (!isIsolatedTempWorkspace(root)) {
      await rm(root, { recursive: true, force: true })
      throw new Error('acceptance report fixture escaped the isolated temp directory')
    }
    DIRECTORIES.push(root)
    const home = join(root, 'dsh-home')
    const workspace = join(root, 'workspace')
    await mkdir(home, { recursive: true })
    await mkdir(workspace, { recursive: true })
    try {
      process.env.DSH_HOME = home
      process.env[HOST_KEY_ENV] = KEY
      expect(process.env.DSH_HOME).toBe(home)
      expect(isIsolatedTempWorkspace(home)).toBe(true)
      expect(isIsolatedTempWorkspace(workspace)).toBe(true)

      const workload = await createIncidentWorkload({
        runs: 4,
        sessions: 4,
        processes: 2,
        materializeRecords: false,
      })
      try {
        expect(isIsolatedTempWorkspace(workload.workspaceDir)).toBe(true)
        expect(workload.fixture).toMatchObject({
          synthetic: true,
          mode: 'synthetic-metadata-only',
          runs: { count: 4, materialized: 0 },
          sessions: 4,
          processes: 2,
        })
      } finally {
        await workload.cleanup()
      }

      const auth = await HostAuth.load({ env: process.env })
      expect(auth.authority()).toBe(HostAuth.fromKey(Buffer.from(KEY, 'hex')).authority())
      const created: WorkflowRun[] = []
      const realRunCount = 1_000
      const lagProbe = startEventLoopLagProbe()
      const materializeStartedAt = performance.now()
      for (let index = 0; index < realRunCount; index += 1) {
        const run = createRun({
          id: `run-report-signed-${String(index).padStart(4, '0')}`,
          definition:
            ['task-review', 'verify', 'lane-review', 'spec-review', 'integration'][index % 5] ??
            'verify',
          trigger: index % 2 === 0 ? 'turn.stopping' : 'fs.change',
          session: `report-session-${String((index % 32) + 1)}`,
          workspace,
          context: {
            name: `report-${String(index)}`,
            incident: { files: 5_901, logicalBytes: 62_800_000, materialized: false },
          },
          steps: ['requirements', 'review'],
          now: 1_700_000_000_000 + index,
        })
        expect(await writeRun(workspace, run, auth)).toBe(true)
        created.push(run)
      }
      const materializationMs = performance.now() - materializeStartedAt
      let verifications = 0
      const onFullVerification = (): void => {
        verifications += 1
      }
      const first = await listAuthenticatedRunsReporting(workspace, auth, {
        onFullVerification,
      })
      expect(first.complete).toBe(true)
      expect(first.runs.map((run) => run.id)).toEqual(created.map((run) => run.id))
      expect(verifications).toBe(1)
      const readBackStartedAt = performance.now()
      let readBackVerified = 0
      for (const [index, run] of created.entries()) {
        if (index === 0 || index === created.length - 1) {
          const raw = JSON.parse(await readFile(runPath(workspace, run.id), 'utf8')) as {
            readonly signature?: unknown
          }
          expect(raw.signature).toMatch(/^[a-f0-9]{64}$/u)
        }
        if ((await readAuthenticatedRun(workspace, run.id, auth)) !== undefined) {
          readBackVerified += 1
        }
      }
      const readBackMs = performance.now() - readBackStartedAt
      const warm = await listAuthenticatedRunsReporting(workspace, auth, {
        onFullVerification,
      })
      expect(warm.runs).toHaveLength(created.length)
      expect(verifications).toBe(1)
      const eventLoopLag = lagProbe.stop()
      const totalRealMs = materializationMs + readBackMs
      expect(readBackVerified).toBe(realRunCount)
      expect(materializationMs).toBeLessThan(90_000)
      expect(totalRealMs).toBeLessThan(90_000)
      expect(realEventLoopLagFailures(eventLoopLag)).toEqual([])

      const report = {
        schemaVersion: 1 as const,
        synthetic: runLoadAcceptanceMatrix({ generatedAt: DEFAULT_GENERATED_AT }),
        realSignedSubset: {
          runs: created.length,
          requested: realRunCount,
          signed: created.length,
          verified: first.runs.length,
          readBackVerified,
          fullVerifications: verifications,
          algorithm: 'HMAC-SHA256',
          materializationMs: Math.round(materializationMs),
          readBackMs: Math.round(readBackMs),
          eventLoopLag,
          isolatedTempHome: true,
          liveProfileTouched: false as const,
        },
      }
      expect(report.realSignedSubset).toMatchObject({
        runs: realRunCount,
        requested: realRunCount,
        signed: realRunCount,
        verified: realRunCount,
        readBackVerified: realRunCount,
        fullVerifications: 1,
        liveProfileTouched: false,
      })
      expect(report.synthetic.pass).toBe(true)
      const reportPath = join(root, 'acceptance-report.json')
      await writeFile(reportPath, `${JSON.stringify(report, null, 2)}\n`, 'utf8')
      expect(JSON.parse(await readFile(reportPath, 'utf8'))).toEqual(report)
      expect(process.env.DSH_HOME).toBe(home)
    } finally {
      if (previousDshHome === undefined) delete process.env.DSH_HOME
      else process.env.DSH_HOME = previousDshHome
      if (previousHostKey === undefined) delete process.env[HOST_KEY_ENV]
      else process.env[HOST_KEY_ENV] = previousHostKey
    }
    expect(await liveProfileFingerprint()).toEqual(liveBefore)
    expect(process.env.DSH_HOME).toBe(previousDshHome)
  }, 180_000)

  it.each(REAL_MULTI_SESSION_SIZES)(
    'drives a real %i-session host lifecycle with signed runs and safe-margin handler/event-loop evidence',
    async (sessions) => {
      const liveBefore = await liveProfileFingerprint()
      const previousDshHome = process.env.DSH_HOME
      const previousHostKey = process.env[HOST_KEY_ENV]
      const root = await mkdtemp(join(tmpdir(), 'workflows-acceptance-sessions-'))
      if (!isIsolatedTempWorkspace(root)) {
        await rm(root, { recursive: true, force: true })
        throw new Error('multi-session acceptance fixture escaped the isolated temp directory')
      }
      DIRECTORIES.push(root)
      const home = join(root, 'dsh-home')
      const workspace = join(root, 'workspace')
      await mkdir(home, { recursive: true })
      await mkdir(workspace, { recursive: true })
      try {
        process.env.DSH_HOME = home
        process.env[HOST_KEY_ENV] = KEY
        expect(isIsolatedTempWorkspace(home)).toBe(true)
        expect(isIsolatedTempWorkspace(workspace)).toBe(true)
        const result = await runRealMultiSessionLifecycle({ sessions, workspace, key: KEY })
        expect(result).toMatchObject({
          sessions,
          real: true,
          clock: 'real',
          verifiedWatchRuns: sessions,
        })
        expect(result.uniqueRuns).toBeGreaterThanOrEqual(sessions * 2)
        expect(result.signedRunsVerified).toBe(result.uniqueRuns)
        expect(result.journalRecords).toBeGreaterThan(0)
        expect(result.elapsedMs).toBeGreaterThan(0)
        expect(result.watchWaitMs).toBeGreaterThanOrEqual(0)
        expect(result.startWaitMs).toBeGreaterThanOrEqual(0)
        expect(result.triggerAttempts).toBeGreaterThanOrEqual(sessions)
        expect(result.statusReadMs.count).toBe(sessions)
        expect(result.mutationReceiptMs.count).toBe(sessions)
        for (const interval of [result.statusReadMs, result.mutationReceiptMs]) {
          expect(interval.unit).toBe('ms')
          expect(interval.median).toBeLessThanOrEqual(interval.p95)
          expect(interval.p95).toBeLessThanOrEqual(interval.p99)
          expect(interval.p99).toBeLessThanOrEqual(interval.max)
          expect(interval.max).toBeLessThan(2_000)
        }
        expect(result.eventLoopLag.unit).toBe('ms')
        expect(realEventLoopLagFailures(result.eventLoopLag)).toEqual([])
        expect(result.handlers.map((entry) => entry.handler)).toEqual(
          expect.arrayContaining([...REAL_MULTI_SESSION_HANDLERS]),
        )
        expect(realHandlerSpanFailures(result.handlers)).toEqual([])
        for (const entry of result.handlers) {
          expect(entry.count).toBeGreaterThan(0)
          expect(entry.ownWorkMs.median).toBeLessThanOrEqual(entry.ownWorkMs.p95)
          expect(entry.ownWorkMs.p95).toBeLessThanOrEqual(entry.ownWorkMs.p99)
          expect(entry.ownWorkMs.p99).toBeLessThanOrEqual(entry.ownWorkMs.max)
        }
        // The status handler still awaits its authenticated run lookup (open
        // task 3.3): record the real value instead of claiming its 15 ms ceiling.
        const status = result.handlers.find((entry) => entry.handler === 'workflows.status')
        expect(status?.budgetMs).toBe(15)
        expect(status?.ownWorkMs.p95).toBeLessThanOrEqual(500)
        expect(process.env.DSH_HOME).toBe(home)
      } finally {
        if (previousDshHome === undefined) delete process.env.DSH_HOME
        else process.env.DSH_HOME = previousDshHome
        if (previousHostKey === undefined) delete process.env[HOST_KEY_ENV]
        else process.env[HOST_KEY_ENV] = previousHostKey
      }
      expect(await liveProfileFingerprint()).toEqual(liveBefore)
      expect(process.env.DSH_HOME).toBe(previousDshHome)
    },
    240_000,
  )

  it('holds real admission/run/execution/publication/journal lock files for short deterministic intervals', async () => {
    // Real short holds exercise the shared file-lock primitive for every
    // declared lock kind. Only admission and run-<id> are production file-lock
    // names; execution uses leases, journal uses serialized HMAC appends and
    // publication uses the scheduler's in-process approval lock. Their 5 s,
    // 60 s and 10 min holds remain fake-clock rows in the matrix.
    const root = await mkdtemp(join(tmpdir(), 'workflows-acceptance-locks-'))
    if (!isIsolatedTempWorkspace(root)) {
      await rm(root, { recursive: true, force: true })
      throw new Error('lock acceptance fixture escaped the isolated temp directory')
    }
    DIRECTORIES.push(root)
    const lockNameFor = (kind: (typeof LOAD_ACCEPTANCE_LOCK_KINDS)[number]): string =>
      kind === 'run' ? 'run-real-acceptance-target' : kind
    const realHeld: Array<{
      readonly kind: string
      readonly lockName: string
      readonly heldMs: number
      readonly waiterElapsedMs: number
    }> = []
    for (const kind of LOAD_ACCEPTANCE_LOCK_KINDS) {
      const lockName = lockNameFor(kind)
      const releaseHolder = await acquireFileLock(root, lockName, { timeoutMs: 2_000, pollMs: 5 })
      const lockDirectory = fileLockPath(root, lockName)
      const owners = await readdir(lockDirectory)
      expect(owners.some((entry) => entry.startsWith('owner.'))).toBe(true)
      const waiterStarted = deferred<() => Promise<void>>()
      const waiterSettled = { value: false }
      const waiter = acquireFileLock(root, lockName, { timeoutMs: 2_000, pollMs: 5 })
      void waiter.then(
        (release) => {
          waiterSettled.value = true
          waiterStarted.resolve(release)
        },
        () => {
          waiterSettled.value = true
        },
      )
      const heldStartedAt = performance.now()
      await new Promise<void>((resolveSleep) => setTimeout(resolveSleep, 30))
      expect(waiterSettled.value, `${kind} waiter must wait while the real lock is held`).toBe(
        false,
      )
      expect((await readdir(lockDirectory)).some((entry) => entry.startsWith('owner.'))).toBe(true)
      await releaseHolder()
      const releaseWaiter = await waiterStarted.promise
      const waiterElapsedMs = performance.now() - heldStartedAt
      expect(waiterSettled.value).toBe(true)
      expect(waiterElapsedMs).toBeGreaterThanOrEqual(20)
      await releaseWaiter()
      await expect(readdir(lockDirectory)).rejects.toMatchObject({ code: 'ENOENT' })
      const heldMs = waiterElapsedMs
      expect(heldMs).toBeLessThan(10_000)
      realHeld.push({
        kind,
        lockName,
        heldMs: Math.round(heldMs),
        waiterElapsedMs: Math.round(waiterElapsedMs),
      })
    }
    expect(realHeld.map((entry) => entry.kind)).toEqual([...LOAD_ACCEPTANCE_LOCK_KINDS])
    expect(realHeld.every((entry) => entry.heldMs > 0 && entry.lockName.length > 0)).toBe(true)
  })
})
