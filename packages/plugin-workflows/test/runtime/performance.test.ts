import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  comparePerformanceReports,
  ENGINE_SLO_RULES,
  ExecutionMetrics,
  evaluateSlo,
  FULL_RUN_BUDGETS,
  fullRunBudget,
  GENERIC_FULL_RUN_BUDGET,
  percentileSummary,
} from '../../src/host/runtime/execution-metrics.ts'
import {
  assertPerformanceGate,
  buildColdMetrics,
  buildCrashRecoveryMetrics,
  buildProcessMatrixMetrics,
  buildSessionMatrixMetrics,
  buildWarmMetrics,
  CLEAN_INTEGRITY,
  createIncidentWorkload,
  createSyntheticMetrics,
  DEFAULT_GENERATED_AT,
  INCIDENT_FILE_COUNT,
  INCIDENT_LOGICAL_BYTES,
  INCIDENT_LOGICAL_MEGABYTES,
  isIsolatedTempWorkspace,
  LOAD_PROCESSES,
  LOAD_SESSIONS,
  type PerformanceReport,
  type ReportIntervalSummary,
  RUN_FIXTURE_SIZES,
  runPerformanceBenchmark,
  type SyntheticRunRecord,
  type SyntheticWorkloadManifest,
  simulateScenario,
  syntheticRunRecords,
} from './performance-harness.ts'

describe('execution metrics', () => {
  it('computes nearest-rank p50/p95/p99/max summaries', () => {
    expect(percentileSummary([])).toEqual({ count: 0, p50Ms: 0, p95Ms: 0, p99Ms: 0, maxMs: 0 })
    expect(percentileSummary([3, 1, 2])).toEqual({
      count: 3,
      p50Ms: 2,
      p95Ms: 3,
      p99Ms: 3,
      maxMs: 3,
    })
    const twenty = Array.from({ length: 20 }, (_, index) => index + 1)
    expect(percentileSummary(twenty)).toEqual({
      count: 20,
      p50Ms: 10,
      p95Ms: 19,
      p99Ms: 20,
      maxMs: 20,
    })
    expect(percentileSummary([100, 200, 300, 400])).toEqual({
      count: 4,
      p50Ms: 200,
      p95Ms: 400,
      p99Ms: 400,
      maxMs: 400,
    })
  })

  it('records per-phase timestamps and deterministic warm budgets', async () => {
    const { metrics, clock } = createSyntheticMetrics(0)
    simulateScenario(metrics, clock, {
      runId: 'phases-1',
      workflowType: 'task-review',
      workload: 'warm',
      delays: {
        admissionMs: 10,
        inputsPreparedMs: 20,
        snapshotPreparedMs: 30,
        activationMs: 40,
        reviewerQueueMs: 50,
        reviewerTtftMs: 60,
        reviewerGenerationMs: 70,
        evidencePublishedMs: 80,
        gateReadyMs: 45,
        nextStepMs: 100,
      },
      cacheHit: true,
      tokens: 1_234,
      toolCalls: 5,
      blocksSdlc: true,
    })
    const report = metrics.report()
    expect(report.phases.admission.p95Ms).toBe(10)
    expect(report.phases.inputsPrepared.p95Ms).toBe(20)
    expect(report.phases.snapshotPrepared.p95Ms).toBe(30)
    expect(report.phases.activation.p95Ms).toBe(40)
    // Reviewer queued -> first token includes provider queue wait plus TTFT.
    expect(report.phases.reviewerTTFT.p95Ms).toBe(110)
    expect(report.phases.reviewerCompleted.p95Ms).toBe(70)
    expect(report.phases.evidencePublished.p95Ms).toBe(80)
    expect(report.phases.gateReady.p95Ms).toBe(45)
    expect(report.phases.nextStep.p95Ms).toBe(100)
    expect(report.triggerToActionableResult.p95Ms).toBe(505)
    expect(report.provider).toMatchObject({
      queueMs: { p95Ms: 50 },
      ttftMs: { p95Ms: 60 },
      generationMs: { p95Ms: 70 },
      totalMs: { p95Ms: 180 },
      tokens: { total: 1_234, average: 1_234, max: 1_234 },
      toolCalls: { total: 5, average: 5, max: 5 },
    })
    expect(report.engineOverheadMs.p95Ms).toBe(325)
    expect(metrics.triggerToActionableResult('phases-1')).toBe(505)
    expect(metrics.sdlcBlockedMs()).toBe(505)
    expect(report.sdlcBlockedMs).toBe(505)
    expect(evaluateSlo(report).pass).toBe(true)
    expect(report.cache).toEqual({ hits: 1, misses: 0, hitRatio: 1, singleFlightJoins: 0 })

    const locked = buildWarmMetrics({
      count: 1,
      locks: [{ phase: 'snapshotPrepared', heldMs: 600 }],
    })
    expect(locked.report().phases.snapshotPrepared.p95Ms).toBe(720)
    expect(locked.report().triggerToActionableResult.p95Ms).toBe(21_490 + 600)
  })

  it('pins the design SLO budgets and admits unknown workflow types under the generic budget', () => {
    expect(FULL_RUN_BUDGETS['task-review']).toEqual({ p95Ms: 45_000, p99Ms: 90_000 })
    expect(FULL_RUN_BUDGETS['lane-review']).toEqual({ p95Ms: 90_000, p99Ms: 180_000 })
    expect(FULL_RUN_BUDGETS['section-review']).toEqual({ p95Ms: 90_000, p99Ms: 180_000 })
    expect(FULL_RUN_BUDGETS['spec-review']).toEqual({ p95Ms: 90_000, p99Ms: 180_000 })
    expect(FULL_RUN_BUDGETS.integration).toEqual({ p95Ms: 180_000, p99Ms: 360_000 })
    expect(FULL_RUN_BUDGETS.verify).toEqual({ p95Ms: 15_000, p99Ms: 30_000 })
    expect(FULL_RUN_BUDGETS.retro).toEqual({ p95Ms: 45_000, p99Ms: 90_000 })
    expect(FULL_RUN_BUDGETS.intent).toEqual({ p95Ms: 300, p99Ms: 1_000 })
    expect(FULL_RUN_BUDGETS.due).toEqual({ p95Ms: 250, p99Ms: 1_000 })
    expect(FULL_RUN_BUDGETS.retry).toEqual({ p95Ms: 500, p99Ms: 2_000 })
    expect(FULL_RUN_BUDGETS.recovery).toEqual({ p95Ms: 2_000, p99Ms: 5_000 })
    const rules = Object.fromEntries(ENGINE_SLO_RULES.map((rule) => [rule.id, rule.budget]))
    expect(rules['engine.admission.warm']).toEqual({ p95Ms: 100 })
    expect(rules['engine.inputsPrepared.warm']).toEqual({ p95Ms: 50 })
    expect(rules['engine.snapshotPrepared.warm']).toEqual({ p95Ms: 500 })
    expect(rules['engine.snapshotPrepared.cold']).toEqual({ p95Ms: 5_000, p99Ms: 10_000 })
    expect(rules['engine.activation.warm']).toEqual({ p95Ms: 500 })
    expect(rules['engine.gateReady.warm']).toEqual({ p95Ms: 50 })
    expect(rules['engine.nextStep.warm']).toEqual({ p95Ms: 100 })
    expect(rules['engine.engineOverheadMs.warm']).toEqual({ p95Ms: 1_500, p99Ms: 4_000 })

    expect(fullRunBudget('task-review')).toEqual(FULL_RUN_BUDGETS['task-review'])
    expect(fullRunBudget('custom-workflow')).toEqual(GENERIC_FULL_RUN_BUDGET)
    const { metrics, clock } = createSyntheticMetrics(0)
    simulateScenario(metrics, clock, {
      runId: 'custom-pass',
      workflowType: 'custom-workflow',
      workload: 'warm',
      delays: {
        admissionMs: 10,
        inputsPreparedMs: 5,
        snapshotPreparedMs: 20,
        activationMs: 10,
        reviewerQueueMs: 0,
        reviewerTtftMs: 0,
        reviewerGenerationMs: 1_000,
        evidencePublishedMs: 5,
        gateReadyMs: 5,
        nextStepMs: 5,
      },
    })
    const passing = evaluateSlo(metrics.report())
    const customCheck = passing.checks.find((check) => check.id === 'full-run.custom-workflow')
    expect(customCheck?.pass).toBe(true)
    expect(customCheck?.budgetSource).toBe('generic')
    expect(customCheck?.observed.p95Ms).toBe(1_060)

    simulateScenario(metrics, clock, {
      runId: 'custom-fail',
      workflowType: 'custom-workflow',
      workload: 'warm',
      delays: {
        admissionMs: 10,
        inputsPreparedMs: 5,
        snapshotPreparedMs: 20,
        activationMs: 10,
        reviewerQueueMs: 0,
        reviewerTtftMs: 0,
        reviewerGenerationMs: 2_000,
        evidencePublishedMs: 5,
        gateReadyMs: 5,
        nextStepMs: 5,
      },
    })
    const failing = evaluateSlo(metrics.report())
    const failedCheck = failing.checks.find((check) => check.id === 'full-run.custom-workflow')
    expect(failedCheck?.pass).toBe(false)
    expect(failedCheck?.budgetSource).toBe('generic')
    expect(failedCheck?.excessMs).toBe(560)
  })

  it('counts cache hits, misses and single-flight joins', () => {
    const { metrics } = createSyntheticMetrics(0)
    metrics.beginRun({ runId: 'cache-1', workflowType: 'task-review' })
    metrics.recordCacheHit('cache-1')
    metrics.recordCacheHit('cache-1')
    metrics.recordCacheHit()
    metrics.recordCacheMiss('cache-1')
    metrics.recordSingleFlightJoin('cache-1')
    metrics.recordSingleFlightJoin()
    expect(metrics.report().cache).toEqual({
      hits: 3,
      misses: 1,
      hitRatio: 0.75,
      singleFlightJoins: 2,
    })
    expect(new ExecutionMetrics().report().cache).toEqual({
      hits: 0,
      misses: 0,
      hitRatio: 0,
      singleFlightJoins: 0,
    })
  })

  it('includes retries, recovery and requeue in trigger-to-actionable-result without resetting it', () => {
    let now = 1_000
    const metrics = new ExecutionMetrics({ now: () => now })
    metrics.beginRun({
      runId: 'retry-1',
      workflowType: 'task-review',
      workload: 'warm',
      blocksSdlc: true,
    })
    expect(metrics.triggerToActionableResult('retry-1')).toBeUndefined()
    now += 100
    metrics.mark('retry-1', 'admission')
    now += 200
    metrics.mark('retry-1', 'inputsPrepared')
    now += 300
    metrics.recordInterruption('retry-1', 'retry', 300)
    metrics.mark('retry-1', 'inputsPrepared')
    now += 100
    metrics.mark('retry-1', 'snapshotPrepared')
    now += 400
    metrics.recordInterruption('retry-1', 'recovery', 400)
    metrics.mark('retry-1', 'snapshotPrepared')
    now += 50
    metrics.mark('retry-1', 'activation')
    now += 500
    metrics.recordInterruption('retry-1', 'requeue', 500)
    now += 100
    metrics.mark('retry-1', 'reviewerQueued')
    now += 10
    metrics.mark('retry-1', 'reviewerTTFT')
    now += 20
    metrics.mark('retry-1', 'reviewerCompleted')
    metrics.recordProvider('retry-1', {
      queueMs: 10,
      ttftMs: 10,
      generationMs: 20,
      tokens: 1_200,
      toolCalls: 3,
    })
    now += 30
    metrics.mark('retry-1', 'evidencePublished')
    now += 40
    metrics.mark('retry-1', 'gateReady')
    now += 50
    metrics.mark('retry-1', 'nextStep')

    const run = metrics.runMetrics('retry-1')
    expect(run?.requestAt).toBe(1_000)
    expect(run?.milestones.snapshotPrepared).toBe(2_100)
    expect(run?.attempts.inputsPrepared).toBe(2)
    expect(run?.attempts.snapshotPrepared).toBe(2)
    expect(run?.interruptions).toEqual({
      retries: 1,
      recoveries: 1,
      requeues: 1,
      retryMs: 300,
      recoveryMs: 400,
      requeueMs: 500,
      totalMs: 1_200,
    })
    // 100 + 200 + 300(retry) + 100 + 400(recovery) + 50 + 500(requeue) + 100 + 10 + 20 + 30 + 40 + 50
    expect(metrics.triggerToActionableResult('retry-1')).toBe(1_900)
    expect(run?.triggerToActionableResultMs).toBe(1_900)
    // Without interruptions the run would be 700 ms; retries/recovery/requeue are never subtracted.
    expect(run?.phaseDurationsMs.inputsPrepared).toBe(500)
    expect(run?.phaseDurationsMs.snapshotPrepared).toBe(500)
    expect(run?.engineMs).toBe(1_860)
    expect(metrics.sdlcBlockedMs()).toBe(1_900)
    expect(metrics.report().triggerToActionableResult.p95Ms).toBe(1_900)
  })

  it('reproduces an injected 555–592 s snapshot delay with phase attribution', async () => {
    for (const delay of [555_000, 592_000]) {
      const result = await runPerformanceBenchmark({ snapshotDelayMs: delay })
      expect(result.pass).toBe(false)
      const coldSnapshot = result.evaluation.failures.find(
        (failure) => failure.id === 'engine.snapshotPrepared.cold',
      )
      expect(coldSnapshot).toBeDefined()
      expect(coldSnapshot?.observed.p95Ms).toBe(delay)
      expect(coldSnapshot?.excessMs).toBe(delay - 5_000)
      expect(coldSnapshot?.attribution.dominantPhase).toBe('snapshotPrepared')
      expect(coldSnapshot?.message).toContain('snapshotPrepared')
      const fullRun = result.evaluation.failures.find(
        (failure) => failure.id === 'full-run.task-review',
      )
      expect(fullRun?.attribution.dominantPhase).toBe('snapshotPrepared')
      expect(fullRun?.message).toContain('dominant phase snapshotPrepared')
      expect(fullRun?.message).toContain('engine')
      expect(result.failMessage).toContain('engine.snapshotPrepared.cold')
      expect(result.report.intervals.cold?.snapshotPrepared).toMatchObject({
        unit: 'ms',
        p95: delay,
        p99: delay,
      })
      expect(result.report.sdlcBlockedMs).toBeGreaterThanOrEqual(delay * 10)
      expect(() => assertPerformanceGate(result)).toThrow(/snapshotPrepared/)
    }
  })

  it('separates provider queue time from engine overhead in attribution', async () => {
    const result = await runPerformanceBenchmark({ providerQueueMs: 50_000 })
    expect(result.pass).toBe(false)
    expect(
      result.evaluation.checks
        .filter((check) => check.group === 'engine')
        .every((check) => check.pass),
    ).toBe(true)
    const fullRun = result.evaluation.failures.find(
      (failure) => failure.id === 'full-run.task-review',
    )
    expect(fullRun?.pass).toBe(false)
    expect(fullRun?.attribution.providerMs).toBeGreaterThan(45_000)
    expect(fullRun?.attribution.engineMs).toBeLessThan(2_000)
    expect(fullRun?.attribution.queueMs).toBeGreaterThan(25_000)
    expect(fullRun?.attribution.providerMs).toBeGreaterThan(
      (fullRun?.attribution.engineMs ?? 0) * 10,
    )
    expect(fullRun?.message).toContain('provider')
    expect(fullRun?.message).toContain(`queue ${fullRun?.attribution.queueMs}ms`)
    expect(result.report.provider.queueMs.p95Ms).toBe(50_000)
    const warmIntervals = result.report.intervals.warm as Record<
      string,
      ReportIntervalSummary | number
    >
    expect(warmIntervals['provider-queue']).toMatchObject({ unit: 'ms', p95: 50_000 })
    expect(warmIntervals['engine-overhead']).toMatchObject({ unit: 'ms', p95: 320 })
    expect(warmIntervals.activation).toMatchObject({ unit: 'ms', p95: 100 })
  })

  it('runs a deterministic warm/cold incident benchmark that meets the SLOs', async () => {
    const result = await runPerformanceBenchmark({ generatedAt: DEFAULT_GENERATED_AT })
    expect(result.pass).toBe(true)
    expect(result.evaluation.pass).toBe(true)
    expect(result.failMessage).toBe('')
    expect(() => assertPerformanceGate(result)).not.toThrow()
    expect(
      result.evaluation.checks.find((check) => check.id === 'engine.admission.warm')?.pass,
    ).toBe(true)
    expect(
      result.evaluation.checks.find((check) => check.id === 'engine.snapshotPrepared.cold')?.pass,
    ).toBe(true)
    expect(result.evaluation.checks.find((check) => check.id === 'full-run.recovery')?.pass).toBe(
      true,
    )
    expect(result.evaluation.checks.find((check) => check.id === 'full-run.retry')?.pass).toBe(true)
    expect(result.report.fixtures.incidentLargeTree).toMatchObject({
      kind: 'incident-large-tree',
      files: INCIDENT_FILE_COUNT,
      snapshotFiles: INCIDENT_FILE_COUNT,
      logicalBytes: INCIDENT_LOGICAL_BYTES,
      logicalMegabytes: INCIDENT_LOGICAL_MEGABYTES,
    })
    expect(result.report.fixtures.incidentOneFile).toMatchObject({
      kind: 'incident-one-file',
      files: INCIDENT_FILE_COUNT,
      snapshotFiles: 1,
      logicalBytes: INCIDENT_LOGICAL_BYTES,
      logicalMegabytes: INCIDENT_LOGICAL_MEGABYTES,
    })
    expect(result.report.fixtures.runs.sizes).toEqual([...RUN_FIXTURE_SIZES])
    expect(result.report.fixtures.sessions).toEqual([...LOAD_SESSIONS])
    expect(result.report.fixtures.processes).toEqual([...LOAD_PROCESSES])
    expect(result.report.fixtures.isolation).toEqual({
      tempDirOnly: true,
      liveProfileTouched: false,
    })
    expect(result.report.intervals['sessions-32']?.runs).toBe(32)
    expect(result.report.intervals['processes-4']?.runs).toBe(4)
    const oneFileIntervals = result.report.intervals['incident-one-file'] as Record<
      string,
      ReportIntervalSummary | number
    >
    expect(oneFileIntervals.snapshotPrepared).toMatchObject({ unit: 'ms', p95: 18 })
    const warmIntervals = result.report.intervals.warm as Record<
      string,
      ReportIntervalSummary | number
    >
    expect(warmIntervals.runs).toBe(20)
    expect(warmIntervals['trigger-to-actionable-result']).toMatchObject({
      unit: 'ms',
      count: 20,
      median: 21_490,
      p95: 21_490,
      p99: 21_490,
      max: 21_490,
    })
    expect(warmIntervals['engine-overhead']).toMatchObject({ unit: 'ms', p95: 320 })
    expect(warmIntervals.activation).toMatchObject({ unit: 'ms', p95: 100 })
    expect(result.report.retryRecovery).toMatchObject({
      retries: 1,
      recoveries: 1,
      retryMs: 150,
      recoveryMs: 400,
    })
    expect(result.report.integrity).toEqual(CLEAN_INTEGRITY)
    expect(result.report.slo.pass).toBe(true)
    const cache = result.report.cache
    expect(cache.singleFlightJoins).toBeGreaterThan(0)
    expect(cache.hitRatio).toBeGreaterThan(0.85)
    expect(cache.hitRatio).toBe(
      Math.round((cache.hits / (cache.hits + cache.misses)) * 1000) / 1000,
    )

    const second = await runPerformanceBenchmark({ generatedAt: DEFAULT_GENERATED_AT })
    expect(JSON.stringify(second.report)).toBe(JSON.stringify(result.report))
  })

  it('includes retry and recovery time in harness runs without resetting the timer', () => {
    const { crashed, retried } = buildCrashRecoveryMetrics()
    const crashedRun = crashed.runs()[0]
    const retriedRun = retried.runs()[0]
    expect(crashedRun?.interruptions.recoveries).toBe(1)
    expect(crashedRun?.interruptions.recoveryMs).toBe(400)
    expect(crashedRun?.triggerToActionableResultMs).toBe(650)
    expect(crashedRun?.engineMs).toBe(570)
    expect(retriedRun?.interruptions.retries).toBe(1)
    expect(retriedRun?.interruptions.retryMs).toBe(150)
    expect(retriedRun?.triggerToActionableResultMs).toBe(400)
    expect(crashed.report().triggerToActionableResult.p95Ms).toBe(650)
    expect(retried.report().triggerToActionableResult.p95Ms).toBe(400)
    expect(
      evaluateSlo(crashed.report()).checks.find((c) => c.id === 'full-run.recovery')?.pass,
    ).toBe(true)
    expect(evaluateSlo(retried.report()).checks.find((c) => c.id === 'full-run.retry')?.pass).toBe(
      true,
    )
    expect(crashed.report().sdlcBlockedMs).toBe(650)
    expect(retried.report().sdlcBlockedMs).toBe(400)
  })

  it('builds warm/cold, session, process and crash/retry matrices', () => {
    const warm = buildWarmMetrics({ count: 3 })
    const warmReport = warm.report()
    expect(warmReport.runCount).toBe(3)
    expect(warmReport.cache).toEqual({ hits: 3, misses: 0, hitRatio: 1, singleFlightJoins: 2 })
    expect(evaluateSlo(warmReport).pass).toBe(true)
    const cold = buildColdMetrics({ count: 2 })
    expect(cold.report().runCount).toBe(2)
    expect(cold.report().phases.snapshotPrepared.p95Ms).toBe(1_200)
    expect(evaluateSlo(cold.report()).pass).toBe(true)

    const sessions = buildSessionMatrixMetrics()
    expect(
      Object.keys(sessions)
        .map(Number)
        .sort((a, b) => a - b),
    ).toEqual([...LOAD_SESSIONS])
    for (const count of LOAD_SESSIONS) {
      expect(sessions[count]?.runs()).toHaveLength(count)
    }
    const processes = buildProcessMatrixMetrics()
    expect(
      Object.keys(processes)
        .map(Number)
        .sort((a, b) => a - b),
    ).toEqual([...LOAD_PROCESSES])
    for (const count of LOAD_PROCESSES) {
      const runs = processes[count]?.runs() ?? []
      expect(runs).toHaveLength(count)
      expect(new Set(runs.map((run) => run.processId)).size).toBe(count)
    }
  })

  it('detects baseline regressions, missing metrics, SLO failures and integrity faults', async () => {
    const baselineResult = await runPerformanceBenchmark()
    const baselineJson = JSON.stringify(baselineResult.report)
    const identical = comparePerformanceReports(baselineJson, baselineResult.report)
    expect(identical.pass).toBe(true)
    expect(identical.comparedMetrics).toBeGreaterThan(10)

    // Slower warm activation stays inside the SLO yet regresses against the baseline.
    const slower = await runPerformanceBenchmark({
      baseline: baselineResult.report,
      warmDelays: { activationMs: 180 },
      regressionOptions: { relativeTolerance: 0, absoluteToleranceMs: 0 },
    })
    expect(slower.evaluation.pass).toBe(true)
    expect(slower.pass).toBe(false)
    expect(slower.failMessage).toContain('regression: warm.activation')
    expect(slower.failMessage).toContain('regression: warm.trigger-to-actionable-result')
    expect(
      slower.comparison?.regressions.some((finding) => finding.path === 'warm.activation'),
    ).toBe(true)

    // Relative tolerance can be widened for noisy real hosts.
    const tolerant = comparePerformanceReports(baselineResult.report, slower.report, {
      relativeTolerance: 1,
    })
    expect(tolerant.pass).toBe(true)

    // An SLO regression also fails the comparison with the original SLO messages.
    const delayed = await runPerformanceBenchmark({
      baseline: baselineResult.report,
      snapshotDelayMs: 592_000,
    })
    expect(delayed.pass).toBe(false)
    expect(delayed.comparison?.regressions.some((finding) => finding.metric === 'slo')).toBe(true)
    expect(delayed.failMessage).toContain('SLO regression: engine.snapshotPrepared.cold')

    // Missing baseline metrics fail coverage instead of being silently ignored.
    const dropped = JSON.parse(baselineJson) as PerformanceReport
    delete (dropped.intervals.warm as Record<string, unknown>).activation
    const coverage = comparePerformanceReports(baselineJson, dropped)
    expect(coverage.pass).toBe(false)
    expect(coverage.failMessage).toContain('missing metric warm.activation')

    // Integrity faults block the gate even when latency SLOs pass.
    const faulty = await runPerformanceBenchmark({ integrity: { duplicateTriggers: 1 } })
    expect(faulty.evaluation.pass).toBe(true)
    expect(faulty.pass).toBe(false)
    expect(faulty.failMessage).toContain('integrity.duplicateTriggers')
  })

  it('builds incident fixtures in an isolated temp workspace without touching the profile', async () => {
    const sentinel = await mkdtemp(join(tmpdir(), 'dsh-workflows-profile-sentinel-'))
    try {
      const markerPath = join(sentinel, 'profile-marker.json')
      await writeFile(markerPath, '{"profile":"untouched"}\n', 'utf8')
      const large = await createIncidentWorkload({
        runs: 12,
        tree: 'large',
        sessions: 32,
        processes: 4,
        materializeRecords: true,
      })
      try {
        expect(isIsolatedTempWorkspace(large.workspaceDir)).toBe(true)
        expect(resolve(large.workspaceDir).startsWith(resolve(tmpdir()))).toBe(true)
        expect(resolve(large.workspaceDir).startsWith(resolve(homedir(), '.dsh'))).toBe(false)
        expect(large.fixture.tree).toMatchObject({
          kind: 'incident-large-tree',
          files: 5_901,
          snapshotFiles: 5_901,
          logicalBytes: 62_800_000,
          logicalMegabytes: 62.8,
          dirtyUntracked: true,
        })
        expect(large.fixture.runs).toMatchObject({ count: 12, materialized: 12 })
        expect(large.materializedRecordPaths).toHaveLength(12)
        const manifest = JSON.parse(
          await readFile(large.manifestPath, 'utf8'),
        ) as SyntheticWorkloadManifest
        expect(manifest).toEqual(large.fixture)
        expect(manifest.tree.files).toBe(INCIDENT_FILE_COUNT)
        expect(manifest.tree.logicalMegabytes).toBe(INCIDENT_LOGICAL_MEGABYTES)
        const runFiles = (
          await readdir(join(large.workspaceDir, '.dsh', 'workflows', 'runs'))
        ).filter((name) => name.startsWith('run-bench-'))
        expect(runFiles).toHaveLength(12)
        const firstPath = large.materializedRecordPaths[0]
        expect(firstPath).toBeDefined()
        const record = JSON.parse(await readFile(firstPath ?? '', 'utf8')) as SyntheticRunRecord
        expect(record.schemaVersion).toBe(1)
        expect(record.id).toBe('run-bench-000000')
        expect(record.signature.algorithm).toBe('synthetic-json-metadata')
        expect(record.signature.digest).toMatch(/^[0-9a-f]{16}$/)
        expect(await readFile(markerPath, 'utf8')).toBe('{"profile":"untouched"}\n')
        expect(await readdir(sentinel)).toEqual(['profile-marker.json'])
      } finally {
        await large.cleanup()
      }
      await expect(readFile(large.manifestPath, 'utf8')).rejects.toThrow()

      const oneFile = await createIncidentWorkload({ runs: 0, tree: 'one-file' })
      try {
        expect(oneFile.fixture.tree).toMatchObject({
          kind: 'incident-one-file',
          files: 5_901,
          snapshotFiles: 1,
          dirtyUntracked: true,
        })
        expect(oneFile.fixture.runs.count).toBe(0)
        expect(oneFile.materializedRecordPaths).toEqual([])
      } finally {
        await oneFile.cleanup()
      }
    } finally {
      await rm(sentinel, { recursive: true, force: true })
    }

    for (const size of RUN_FIXTURE_SIZES) {
      const records = syntheticRunRecords(size)
      expect(records).toHaveLength(size)
      if (size > 0) {
        expect(records[0]?.id).toBe('run-bench-000000')
        expect(records[0]?.signature.algorithm).toBe('synthetic-json-metadata')
        expect(records.at(-1)?.id).toBe(`run-bench-${String(size - 1).padStart(6, '0')}`)
      }
    }
  })
})
