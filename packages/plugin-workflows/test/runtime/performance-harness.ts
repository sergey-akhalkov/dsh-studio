/**
 * Deterministic synthetic performance harness for the Workflows execution SLOs.
 * It never reads or writes the live DSH profile: fixtures live in a throwaway
 * OS temp directory, and injected delays advance a fake clock instead of sleeping.
 * Run records carry synthetic signature-like metadata only; no real HMAC is needed.
 * The real plugin-host lifecycle benchmark (actual handlers, HMAC-signed runs,
 * admission lock, scheduler/journal and observed timings) lives in
 * test/runtime/real-lifecycle-benchmark.test.ts.
 */

import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { join, resolve, sep } from 'node:path'
import {
  type CacheMetricsSummary,
  comparePerformanceReports,
  ExecutionMetrics,
  type ExecutionMetricsReport,
  evaluateSlo,
  type InterruptionMetrics,
  PERFORMANCE_INTEGRITY_COUNTERS,
  type PercentileSummary,
  type PerformanceBaselineReport,
  type PerformanceIntegrityCounter,
  type PerformanceReportInput,
  type ProviderMetricsSummary,
  type RegressionComparison,
  type RegressionOptions,
  type RunMetricsSnapshot,
  type SloCheck,
  type SloEvaluation,
  summarizeRuns,
  TIMELINE_PHASES,
  type TimelinePhase,
  type WorkloadKind,
} from '../../src/host/runtime/execution-metrics.ts'

export const INCIDENT_FILE_COUNT = 5_901
export const INCIDENT_LOGICAL_BYTES = 62_800_000
export const INCIDENT_LOGICAL_MEGABYTES = 62.8
export const INCIDENT_ONE_FILE_COUNT = 1
export const RUN_FIXTURE_SIZES = [0, 12, 2_149, 10_000] as const
export const LOAD_SESSIONS = [1, 4, 8, 16, 32] as const
export const LOAD_PROCESSES = [2, 3, 4] as const
export const DEFAULT_GENERATED_AT = '1970-01-01T00:00:00.000Z'

export type IncidentTreeKind = 'large' | 'one-file'

export interface IncidentTreeFixture {
  readonly kind: 'incident-large-tree' | 'incident-one-file'
  /** Dirty/untracked files in the simulated worktree (5,901 for the incident). */
  readonly files: number
  /** Files included in the snapshot (5,901 for the full incident, 1 for the one-file case). */
  readonly snapshotFiles: number
  readonly logicalBytes: number
  readonly logicalMegabytes: number
  readonly snapshotBytes: number
  readonly dirtyUntracked: true
}

export function incidentTreeFixture(kind: IncidentTreeKind): IncidentTreeFixture {
  const snapshotFiles = kind === 'large' ? INCIDENT_FILE_COUNT : INCIDENT_ONE_FILE_COUNT
  return {
    kind: kind === 'large' ? 'incident-large-tree' : 'incident-one-file',
    files: INCIDENT_FILE_COUNT,
    snapshotFiles,
    logicalBytes: INCIDENT_LOGICAL_BYTES,
    logicalMegabytes: INCIDENT_LOGICAL_MEGABYTES,
    snapshotBytes:
      kind === 'large'
        ? INCIDENT_LOGICAL_BYTES
        : Math.round(INCIDENT_LOGICAL_BYTES / INCIDENT_FILE_COUNT),
    dirtyUntracked: true,
  }
}

export interface SyntheticRunRecord {
  readonly schemaVersion: 1
  readonly id: string
  readonly definition: 'task-review' | 'lane-review' | 'spec-review' | 'integration' | 'verify'
  readonly trigger: string
  readonly session: string
  readonly workspace: string
  readonly status: 'completed' | 'crashed' | 'retried'
  readonly admittedAt: number
  readonly updatedAt: number
  readonly steps: readonly { readonly name: string; readonly status: 'done' | 'pending' }[]
  readonly signature: {
    readonly algorithm: 'synthetic-json-metadata'
    readonly keyId: 'bench-synthetic'
    readonly digest: string
  }
}

const RUN_DEFINITIONS = [
  'task-review',
  'lane-review',
  'spec-review',
  'integration',
  'verify',
] as const
const RECORD_BASE_TIME = 1_700_000_000_000

/** Deterministic FNV-1a-style digest used only to make records look signed; not cryptographic. */
export function syntheticDigest(seed: string): string {
  let first = 0x811c9dc5
  for (let index = 0; index < seed.length; index += 1) {
    first ^= seed.charCodeAt(index)
    first = Math.imul(first, 0x01000193) >>> 0
  }
  let second = (0x9e3779b9 ^ first) >>> 0
  for (let index = seed.length - 1; index >= 0; index -= 1) {
    second ^= seed.charCodeAt(index)
    second = Math.imul(second, 0x85ebca6b) >>> 0
  }
  return `${first.toString(16).padStart(8, '0')}${second.toString(16).padStart(8, '0')}`
}

export function syntheticRunRecords(
  count: number,
  workspace = 'synthetic-workspace',
): readonly SyntheticRunRecord[] {
  if (!Number.isInteger(count) || count < 0) {
    throw new Error(`synthetic run count must be a non-negative integer, got ${String(count)}`)
  }
  const records: SyntheticRunRecord[] = []
  for (let index = 0; index < count; index += 1) {
    const id = `run-bench-${String(index).padStart(6, '0')}`
    const definition = RUN_DEFINITIONS[index % RUN_DEFINITIONS.length] ?? 'task-review'
    const status: SyntheticRunRecord['status'] =
      index > 0 && index % 97 === 0
        ? 'crashed'
        : index > 0 && index % 53 === 0
          ? 'retried'
          : 'completed'
    const admittedAt = RECORD_BASE_TIME + index
    records.push({
      schemaVersion: 1,
      id,
      definition,
      trigger: index % 2 === 0 ? 'tool.pre-execute' : 'turn.stopping',
      session: `bench-session-${String(index % 32)}`,
      workspace,
      status,
      admittedAt,
      updatedAt: admittedAt + 3,
      steps: [
        { name: 'requirements', status: 'done' },
        { name: 'review', status: status === 'completed' ? 'done' : 'pending' },
      ],
      signature: {
        algorithm: 'synthetic-json-metadata',
        keyId: 'bench-synthetic',
        digest: syntheticDigest(`${id}:${definition}:${status}:${String(index)}`),
      },
    })
  }
  return records
}

export function isIsolatedTempWorkspace(workspaceDir: string): boolean {
  const tempRoot = resolve(tmpdir())
  const resolved = resolve(workspaceDir)
  if (!(resolved === tempRoot || resolved.startsWith(`${tempRoot}${sep}`))) return false
  const profileRoots = [
    resolve(homedir(), '.dsh'),
    resolve(homedir(), '.pg0'),
    resolve(homedir(), '.hindsight'),
  ]
  return !profileRoots.some((root) => resolved === root || resolved.startsWith(`${root}${sep}`))
}

export interface SyntheticWorkloadOptions {
  readonly runs?: number
  readonly tree?: IncidentTreeKind
  readonly sessions?: number
  readonly processes?: number
  readonly materializeRecords?: boolean
}

export interface SyntheticWorkloadManifest {
  readonly schemaVersion: 1
  readonly synthetic: true
  readonly note: string
  readonly runs: {
    readonly count: number
    readonly materialized: number
    readonly sampleIds: readonly string[]
  }
  readonly tree: IncidentTreeFixture
  readonly sessions: number
  readonly processes: number
}

export interface SyntheticWorkload {
  readonly workspaceDir: string
  readonly manifestPath: string
  readonly records: readonly SyntheticRunRecord[]
  readonly materializedRecordPaths: readonly string[]
  readonly fixture: SyntheticWorkloadManifest
  cleanup(): Promise<void>
}

function nonNegativeInteger(value: number, label: string): number {
  if (!Number.isInteger(value) || value < 0) {
    throw new Error(`${label} must be a non-negative integer, got ${String(value)}`)
  }
  return value
}

export async function createIncidentWorkload(
  options: SyntheticWorkloadOptions = {},
): Promise<SyntheticWorkload> {
  const runCount = nonNegativeInteger(options.runs ?? 0, 'runs')
  const sessions = nonNegativeInteger(options.sessions ?? 1, 'sessions')
  const processes = nonNegativeInteger(options.processes ?? 2, 'processes')
  const tree = incidentTreeFixture(options.tree ?? 'large')
  const records = syntheticRunRecords(runCount)
  const workspaceDir = await mkdtemp(join(tmpdir(), 'dsh-workflows-perf-'))
  if (!isIsolatedTempWorkspace(workspaceDir)) {
    await rm(workspaceDir, { recursive: true, force: true })
    throw new Error('synthetic workload workspace escaped the isolated temp directory')
  }
  const runsDir = join(workspaceDir, '.dsh', 'workflows', 'runs')
  await mkdir(runsDir, { recursive: true })
  const materialize = options.materializeRecords === true
  const materializedRecordPaths: string[] = []
  if (materialize) {
    for (const record of records) {
      const filePath = join(runsDir, `${record.id}.json`)
      await writeFile(filePath, `${JSON.stringify(record, null, 2)}\n`, 'utf8')
      materializedRecordPaths.push(filePath)
    }
  }
  const manifestPath = join(runsDir, 'synthetic-fixture.json')
  const fixture: SyntheticWorkloadManifest = {
    schemaVersion: 1,
    synthetic: true,
    note: 'Synthetic metadata only. No real HMAC, no live profile data, no live writes.',
    runs: {
      count: records.length,
      materialized: materializedRecordPaths.length,
      sampleIds: records.slice(0, 3).map((record) => record.id),
    },
    tree,
    sessions,
    processes,
  }
  await writeFile(manifestPath, `${JSON.stringify(fixture, null, 2)}\n`, 'utf8')
  let cleaned = false
  return {
    workspaceDir,
    manifestPath,
    records,
    materializedRecordPaths,
    fixture,
    async cleanup(): Promise<void> {
      if (cleaned) return
      cleaned = true
      if (!isIsolatedTempWorkspace(workspaceDir)) {
        throw new Error('refusing to clean a synthetic workspace outside the temp directory')
      }
      await rm(workspaceDir, { recursive: true, force: true })
    },
  }
}

export class SyntheticClock {
  private current: number

  constructor(startMs = 0) {
    if (!Number.isFinite(startMs) || startMs < 0) {
      throw new Error('synthetic clock start must be finite and non-negative')
    }
    this.current = startMs
  }

  readonly now = (): number => this.current

  get currentMs(): number {
    return this.current
  }

  advance(ms: number): void {
    if (!Number.isFinite(ms) || ms < 0) {
      throw new Error(`synthetic clock advance must be finite and non-negative, got ${String(ms)}`)
    }
    this.current += ms
  }
}

export function createSyntheticMetrics(startMs = 0): {
  readonly metrics: ExecutionMetrics
  readonly clock: SyntheticClock
} {
  const clock = new SyntheticClock(startMs)
  return { metrics: new ExecutionMetrics({ now: clock.now }), clock }
}

export interface PhaseDelays {
  readonly admissionMs?: number
  readonly inputsPreparedMs?: number
  readonly snapshotPreparedMs?: number
  readonly activationMs?: number
  readonly reviewerQueueMs?: number
  readonly reviewerTtftMs?: number
  readonly reviewerGenerationMs?: number
  readonly evidencePublishedMs?: number
  readonly gateReadyMs?: number
  readonly nextStepMs?: number
}

export const DEFAULT_WARM_DELAYS: Required<PhaseDelays> = {
  admissionMs: 20,
  inputsPreparedMs: 15,
  snapshotPreparedMs: 120,
  activationMs: 100,
  reviewerQueueMs: 50,
  reviewerTtftMs: 120,
  reviewerGenerationMs: 21_000,
  evidencePublishedMs: 15,
  gateReadyMs: 20,
  nextStepMs: 30,
}

export const DEFAULT_COLD_DELAYS: Required<PhaseDelays> = {
  ...DEFAULT_WARM_DELAYS,
  inputsPreparedMs: 60,
  snapshotPreparedMs: 1_200,
}

export const DEFAULT_ONE_FILE_DELAYS: Required<PhaseDelays> = {
  ...DEFAULT_WARM_DELAYS,
  inputsPreparedMs: 40,
  snapshotPreparedMs: 18,
}

const MINIMAL_RECOVERY_DELAYS: Required<PhaseDelays> = {
  admissionMs: 20,
  inputsPreparedMs: 10,
  snapshotPreparedMs: 80,
  activationMs: 30,
  reviewerQueueMs: 10,
  reviewerTtftMs: 20,
  reviewerGenerationMs: 50,
  evidencePublishedMs: 10,
  gateReadyMs: 10,
  nextStepMs: 10,
}

const DELAY_KEYS = [
  'admissionMs',
  'inputsPreparedMs',
  'snapshotPreparedMs',
  'activationMs',
  'reviewerQueueMs',
  'reviewerTtftMs',
  'reviewerGenerationMs',
  'evidencePublishedMs',
  'gateReadyMs',
  'nextStepMs',
] as const

type ResolvedDelays = { -readonly [K in keyof PhaseDelays]-?: number }

const ZERO_DELAYS: ResolvedDelays = {
  admissionMs: 0,
  inputsPreparedMs: 0,
  snapshotPreparedMs: 0,
  activationMs: 0,
  reviewerQueueMs: 0,
  reviewerTtftMs: 0,
  reviewerGenerationMs: 0,
  evidencePublishedMs: 0,
  gateReadyMs: 0,
  nextStepMs: 0,
}

export type SyntheticLockPhase =
  | 'admission'
  | 'inputsPrepared'
  | 'snapshotPrepared'
  | 'activation'
  | 'reviewerQueued'
  | 'evidencePublished'

export interface SyntheticLockDelay {
  readonly phase: SyntheticLockPhase
  readonly heldMs: number
}

function mergeDelays(
  base: Required<PhaseDelays>,
  overrides: PhaseDelays | undefined,
): ResolvedDelays {
  const merged: ResolvedDelays = { ...base }
  if (overrides === undefined) return merged
  for (const key of DELAY_KEYS) {
    const value = overrides[key]
    if (value === undefined) continue
    if (!Number.isFinite(value) || value < 0) {
      throw new Error(`${key} must be finite and non-negative, got ${String(value)}`)
    }
    merged[key] = value
  }
  return merged
}

function resolveDelays(
  overrides: PhaseDelays | undefined,
  locks: readonly SyntheticLockDelay[] | undefined,
): ResolvedDelays {
  const delays = mergeDelays(ZERO_DELAYS, overrides)
  for (const lock of locks ?? []) {
    if (!Number.isFinite(lock.heldMs) || lock.heldMs < 0) {
      throw new Error(`lock heldMs must be finite and non-negative, got ${String(lock.heldMs)}`)
    }
    if (lock.phase === 'admission') delays.admissionMs += lock.heldMs
    else if (lock.phase === 'inputsPrepared') delays.inputsPreparedMs += lock.heldMs
    else if (lock.phase === 'snapshotPrepared') delays.snapshotPreparedMs += lock.heldMs
    else if (lock.phase === 'activation') delays.activationMs += lock.heldMs
    else if (lock.phase === 'reviewerQueued') delays.reviewerQueueMs += lock.heldMs
    else if (lock.phase === 'evidencePublished') delays.evidencePublishedMs += lock.heldMs
    else throw new Error(`unknown lock phase: ${String(lock.phase)}`)
  }
  return delays
}

export interface ScenarioOptions {
  readonly runId?: string
  readonly workflowType?: string
  readonly workload?: WorkloadKind
  readonly requestId?: string
  readonly sessionId?: string
  readonly processId?: number
  readonly delays?: PhaseDelays
  readonly locks?: readonly SyntheticLockDelay[]
  readonly retries?: number
  readonly recoveries?: number
  readonly requeues?: number
  readonly retryMs?: number
  readonly recoveryMs?: number
  readonly requeueMs?: number
  readonly cacheHit?: boolean
  readonly singleFlightJoins?: number
  readonly tokens?: number
  readonly toolCalls?: number
  readonly blocksSdlc?: boolean
}

const scenarioCounters = new WeakMap<ExecutionMetrics, number>()

function nextScenarioRunId(metrics: ExecutionMetrics): string {
  const next = (scenarioCounters.get(metrics) ?? 0) + 1
  scenarioCounters.set(metrics, next)
  return `scenario-run-${String(next)}`
}

function interruptionDuration(value: number | undefined, label: string): number {
  if (value === undefined) return 0
  if (!Number.isFinite(value) || value < 0) {
    throw new Error(`${label} must be finite and non-negative, got ${String(value)}`)
  }
  return value
}

/**
 * Replays one synthetic execution against a fake clock. `delays`/`locks` are
 * injected waits, `retries`/`recoveries`/`requeues` are counted interruptions
 * whose durations advance the same clock, and nothing sleeps in real time.
 */
export function simulateScenario(
  metrics: ExecutionMetrics,
  clock: SyntheticClock,
  options: ScenarioOptions = {},
): RunMetricsSnapshot {
  const runId = options.runId ?? nextScenarioRunId(metrics)
  const delays = resolveDelays(options.delays, options.locks)
  const retries = nonNegativeInteger(options.retries ?? 0, 'retries')
  const recoveries = nonNegativeInteger(options.recoveries ?? 0, 'recoveries')
  const requeues = nonNegativeInteger(options.requeues ?? 0, 'requeues')
  const retryMs = interruptionDuration(options.retryMs, 'retryMs')
  const recoveryMs = interruptionDuration(options.recoveryMs, 'recoveryMs')
  const requeueMs = interruptionDuration(options.requeueMs, 'requeueMs')
  const singleFlightJoins = nonNegativeInteger(options.singleFlightJoins ?? 0, 'singleFlightJoins')
  metrics.beginRun({
    runId,
    workflowType: options.workflowType ?? 'task-review',
    workload: options.workload ?? 'warm',
    ...(options.requestId === undefined ? {} : { requestId: options.requestId }),
    ...(options.sessionId === undefined ? {} : { sessionId: options.sessionId }),
    ...(options.processId === undefined ? {} : { processId: options.processId }),
    ...(options.blocksSdlc === undefined ? {} : { blocksSdlc: options.blocksSdlc }),
    at: clock.currentMs,
  })
  const applyInterruption = (
    kind: 'retry' | 'recovery' | 'requeue',
    count: number,
    totalMs: number,
  ): void => {
    if (count === 0) return
    const perOccurrence = totalMs / count
    for (let index = 0; index < count; index += 1) {
      clock.advance(perOccurrence)
      metrics.recordInterruption(runId, kind, perOccurrence)
    }
  }

  clock.advance(delays.admissionMs)
  metrics.mark(runId, 'admission')
  applyInterruption('recovery', recoveries, recoveryMs)
  clock.advance(delays.inputsPreparedMs)
  metrics.mark(runId, 'inputsPrepared')
  applyInterruption('retry', retries, retryMs)
  clock.advance(delays.snapshotPreparedMs)
  metrics.mark(runId, 'snapshotPrepared')
  clock.advance(delays.activationMs)
  metrics.mark(runId, 'activation')
  applyInterruption('requeue', requeues, requeueMs)
  metrics.mark(runId, 'reviewerQueued')
  clock.advance(delays.reviewerQueueMs + delays.reviewerTtftMs)
  metrics.mark(runId, 'reviewerTTFT')
  clock.advance(delays.reviewerGenerationMs)
  metrics.mark(runId, 'reviewerCompleted')
  metrics.recordProvider(runId, {
    queueMs: delays.reviewerQueueMs,
    ttftMs: delays.reviewerTtftMs,
    generationMs: delays.reviewerGenerationMs,
    tokens: options.tokens ?? 0,
    toolCalls: options.toolCalls ?? 0,
  })
  clock.advance(delays.evidencePublishedMs)
  metrics.mark(runId, 'evidencePublished')
  clock.advance(delays.gateReadyMs)
  metrics.mark(runId, 'gateReady')
  clock.advance(delays.nextStepMs)
  metrics.mark(runId, 'nextStep')
  if (options.cacheHit === true) metrics.recordCacheHit(runId)
  else if (options.cacheHit === false) metrics.recordCacheMiss(runId)
  for (let index = 0; index < singleFlightJoins; index += 1) {
    metrics.recordSingleFlightJoin(runId)
  }
  const snapshot = metrics.runMetrics(runId)
  if (snapshot === undefined) throw new Error(`synthetic scenario did not record ${runId}`)
  return snapshot
}

export interface MetricsBuilderOptions {
  readonly count?: number
  readonly delays?: PhaseDelays
  readonly locks?: readonly SyntheticLockDelay[]
  readonly cacheHit?: boolean
  readonly singleFlightJoins?: number
  readonly tokens?: number
  readonly toolCalls?: number
  readonly workflowType?: string
  readonly blocksSdlc?: boolean
}

export function buildWarmMetrics(options: MetricsBuilderOptions = {}): ExecutionMetrics {
  const { metrics, clock } = createSyntheticMetrics(0)
  const count = nonNegativeInteger(options.count ?? 20, 'count')
  const delays = mergeDelays(DEFAULT_WARM_DELAYS, options.delays)
  for (let index = 0; index < count; index += 1) {
    simulateScenario(metrics, clock, {
      runId: `warm-${String(index + 1)}`,
      workflowType: options.workflowType ?? 'task-review',
      workload: 'warm',
      delays,
      ...(options.locks === undefined ? {} : { locks: options.locks }),
      cacheHit: options.cacheHit ?? true,
      singleFlightJoins: options.singleFlightJoins ?? (index === 0 ? 0 : 1),
      tokens: options.tokens ?? 4_000,
      toolCalls: options.toolCalls ?? 6,
      blocksSdlc: options.blocksSdlc ?? true,
      sessionId: `session-${String((index % 8) + 1)}`,
      processId: (index % 4) + 1,
    })
  }
  return metrics
}

export function buildColdMetrics(options: MetricsBuilderOptions = {}): ExecutionMetrics {
  const { metrics, clock } = createSyntheticMetrics(0)
  const count = nonNegativeInteger(options.count ?? 10, 'count')
  const delays = mergeDelays(DEFAULT_COLD_DELAYS, options.delays)
  for (let index = 0; index < count; index += 1) {
    simulateScenario(metrics, clock, {
      runId: `cold-${String(index + 1)}`,
      workflowType: options.workflowType ?? 'task-review',
      workload: 'cold',
      delays,
      ...(options.locks === undefined ? {} : { locks: options.locks }),
      cacheHit: options.cacheHit ?? false,
      singleFlightJoins: options.singleFlightJoins ?? 0,
      tokens: options.tokens ?? 4_000,
      toolCalls: options.toolCalls ?? 6,
      blocksSdlc: options.blocksSdlc ?? true,
      sessionId: `session-${String((index % 8) + 1)}`,
      processId: (index % 4) + 1,
    })
  }
  return metrics
}

export function buildSessionMatrixMetrics(
  sessions: readonly number[] = LOAD_SESSIONS,
): Record<number, ExecutionMetrics> {
  const result: Record<number, ExecutionMetrics> = {}
  for (const sessionCount of sessions) {
    nonNegativeInteger(sessionCount, 'sessions')
    const { metrics, clock } = createSyntheticMetrics(0)
    for (let index = 0; index < sessionCount; index += 1) {
      simulateScenario(metrics, clock, {
        runId: `session-${String(sessionCount)}-run-${String(index + 1)}`,
        workflowType: 'lane-review',
        workload: 'warm',
        delays: DEFAULT_WARM_DELAYS,
        cacheHit: true,
        singleFlightJoins: index === 0 ? 0 : 1,
        tokens: 4_500,
        toolCalls: 7,
        blocksSdlc: true,
        sessionId: `session-${String(index + 1)}`,
        processId: 2,
      })
    }
    result[sessionCount] = metrics
  }
  return result
}

export function buildProcessMatrixMetrics(
  processes: readonly number[] = LOAD_PROCESSES,
): Record<number, ExecutionMetrics> {
  const result: Record<number, ExecutionMetrics> = {}
  for (const processCount of processes) {
    nonNegativeInteger(processCount, 'processes')
    const { metrics, clock } = createSyntheticMetrics(0)
    for (let index = 0; index < processCount; index += 1) {
      simulateScenario(metrics, clock, {
        runId: `process-${String(processCount)}-run-${String(index + 1)}`,
        workflowType: 'spec-review',
        workload: 'warm',
        delays: DEFAULT_WARM_DELAYS,
        cacheHit: true,
        singleFlightJoins: index === 0 ? 0 : 1,
        tokens: 4_500,
        toolCalls: 7,
        blocksSdlc: true,
        sessionId: `process-${String(index + 1)}`,
        processId: index + 1,
      })
    }
    result[processCount] = metrics
  }
  return result
}

export function buildCrashRecoveryMetrics(): {
  readonly crashed: ExecutionMetrics
  readonly retried: ExecutionMetrics
} {
  const crashedEnv = createSyntheticMetrics(0)
  simulateScenario(crashedEnv.metrics, crashedEnv.clock, {
    runId: 'crash-recovery-1',
    workflowType: 'recovery',
    workload: 'cold',
    requestId: 'req-crash-1',
    delays: MINIMAL_RECOVERY_DELAYS,
    recoveries: 1,
    recoveryMs: 400,
    cacheHit: false,
    tokens: 1_500,
    toolCalls: 2,
    blocksSdlc: true,
    sessionId: 'session-recovery',
    processId: 2,
  })
  const retriedEnv = createSyntheticMetrics(0)
  simulateScenario(retriedEnv.metrics, retriedEnv.clock, {
    runId: 'retry-1',
    workflowType: 'retry',
    workload: 'cold',
    requestId: 'req-retry-1',
    delays: MINIMAL_RECOVERY_DELAYS,
    retries: 1,
    retryMs: 150,
    cacheHit: true,
    tokens: 1_500,
    toolCalls: 2,
    blocksSdlc: true,
    sessionId: 'session-retry',
    processId: 2,
  })
  return { crashed: crashedEnv.metrics, retried: retriedEnv.metrics }
}

export type BenchmarkIntegrity = Readonly<Record<PerformanceIntegrityCounter, number>>

export const CLEAN_INTEGRITY: BenchmarkIntegrity = {
  missingTriggers: 0,
  duplicateTriggers: 0,
  partialSnapshots: 0,
  lostEvidence: 0,
  weakenedReviews: 0,
}

export interface ReportIntervalSummary {
  readonly unit: 'ms'
  readonly count: number
  readonly median: number
  readonly p95: number
  readonly p99: number
  readonly max: number
}

export type ScenarioIntervals = Readonly<Record<string, ReportIntervalSummary | number>>

export interface BenchmarkFixtures {
  readonly incidentLargeTree: IncidentTreeFixture
  readonly incidentOneFile: IncidentTreeFixture
  readonly runs: {
    readonly sizes: readonly number[]
    readonly generatedRecords: number
  }
  readonly sessions: readonly number[]
  readonly processes: readonly number[]
  readonly isolation: {
    readonly tempDirOnly: true
    readonly liveProfileTouched: false
  }
}

export interface PerformanceReport extends PerformanceBaselineReport {
  readonly schemaVersion: 1
  readonly generatedAt: string
  readonly procedure: string
  readonly fixtures: BenchmarkFixtures
  readonly intervals: Readonly<Record<string, ScenarioIntervals>>
  readonly cache: CacheMetricsSummary
  readonly retryRecovery: InterruptionMetrics
  readonly provider: ProviderMetricsSummary
  readonly sdlcBlockedMs: number
  readonly integrity: BenchmarkIntegrity
  readonly slo: {
    readonly pass: boolean
    readonly failures: readonly string[]
    readonly checks: readonly SloCheck[]
  }
}

export interface PerformanceBenchmarkOptions {
  readonly generatedAt?: string
  readonly warmRuns?: number
  readonly coldRuns?: number
  readonly warmDelays?: PhaseDelays
  readonly coldDelays?: PhaseDelays
  readonly oneFileDelays?: PhaseDelays
  readonly warmLocks?: readonly SyntheticLockDelay[]
  readonly coldLocks?: readonly SyntheticLockDelay[]
  /** Injected cold snapshot delay; 555–592 s reproduces the incident attribution. */
  readonly snapshotDelayMs?: number
  /** Injected provider queue delay; stays visible in total while engine overhead stays small. */
  readonly providerQueueMs?: number
  readonly includeOneFile?: boolean
  readonly integrity?: Partial<BenchmarkIntegrity>
  readonly baseline?: PerformanceReportInput
  readonly regressionOptions?: RegressionOptions
}

export interface PerformanceBenchmarkResult {
  readonly report: PerformanceReport
  readonly evaluation: SloEvaluation
  readonly comparison?: RegressionComparison
  readonly integrity: BenchmarkIntegrity
  readonly pass: boolean
  readonly failures: readonly string[]
  readonly failMessage: string
}

function toReportInterval(summary: PercentileSummary): ReportIntervalSummary {
  return {
    unit: 'ms',
    count: summary.count,
    median: summary.p50Ms,
    p95: summary.p95Ms,
    p99: summary.p99Ms,
    max: summary.maxMs,
  }
}

function buildScenarioIntervals(report: ExecutionMetricsReport): ScenarioIntervals {
  const entries: Record<string, ReportIntervalSummary | number> = {
    runs: report.completedRuns,
    'trigger-to-actionable-result': toReportInterval(report.triggerToActionableResult),
    'engine-overhead': toReportInterval(report.engineOverheadMs),
    'provider-total': toReportInterval(report.provider.totalMs),
    'provider-queue': toReportInterval(report.provider.queueMs),
    'provider-ttft': toReportInterval(report.provider.ttftMs),
    'provider-generation': toReportInterval(report.provider.generationMs),
  }
  for (const phase of TIMELINE_PHASES) {
    const summary = report.phases[phase]
    if (summary.count > 0) entries[phase] = toReportInterval(summary)
  }
  return entries
}

/** Runs the deterministic incident-shaped benchmark in an isolated temp workspace. */
export async function runPerformanceBenchmark(
  options: PerformanceBenchmarkOptions = {},
): Promise<PerformanceBenchmarkResult> {
  const workload = await createIncidentWorkload({
    runs: 10_000,
    tree: 'large',
    sessions: 32,
    processes: 4,
    materializeRecords: false,
  })
  try {
    const warm = buildWarmMetrics({
      count: options.warmRuns ?? 20,
      delays: {
        ...DEFAULT_WARM_DELAYS,
        ...(options.warmDelays ?? {}),
        ...(options.providerQueueMs === undefined
          ? {}
          : { reviewerQueueMs: options.providerQueueMs }),
      },
      ...(options.warmLocks === undefined ? {} : { locks: options.warmLocks }),
      cacheHit: true,
      singleFlightJoins: 1,
      blocksSdlc: true,
    })
    const cold = buildColdMetrics({
      count: options.coldRuns ?? 10,
      delays: {
        ...DEFAULT_COLD_DELAYS,
        ...(options.coldDelays ?? {}),
        ...(options.snapshotDelayMs === undefined
          ? {}
          : { snapshotPreparedMs: options.snapshotDelayMs }),
      },
      ...(options.coldLocks === undefined ? {} : { locks: options.coldLocks }),
      cacheHit: false,
      blocksSdlc: true,
    })
    const includeOneFile = options.includeOneFile ?? true
    const oneFile = includeOneFile
      ? buildColdMetrics({
          count: 5,
          delays: { ...DEFAULT_ONE_FILE_DELAYS, ...(options.oneFileDelays ?? {}) },
          cacheHit: true,
          singleFlightJoins: 0,
          blocksSdlc: true,
        })
      : undefined
    const sessionMetrics = buildSessionMatrixMetrics()
    const processMetrics = buildProcessMatrixMetrics()
    const recovery = buildCrashRecoveryMetrics()
    const scenarioRuns: [string, readonly RunMetricsSnapshot[]][] = [
      ['warm', warm.runs()],
      ['cold', cold.runs()],
    ]
    if (oneFile !== undefined) {
      scenarioRuns.push(['incident-one-file', oneFile.runs()])
    }
    for (const sessions of LOAD_SESSIONS) {
      scenarioRuns.push([`sessions-${String(sessions)}`, sessionMetrics[sessions]?.runs() ?? []])
    }
    for (const processes of LOAD_PROCESSES) {
      scenarioRuns.push([`processes-${String(processes)}`, processMetrics[processes]?.runs() ?? []])
    }
    scenarioRuns.push(
      ['crashed-recovery', recovery.crashed.runs()],
      ['retried', recovery.retried.runs()],
    )
    const allRuns = scenarioRuns.flatMap(([, runs]) => runs)
    const combinedReport = summarizeRuns(allRuns)
    const evaluation = evaluateSlo(combinedReport)
    const intervals: Record<string, ScenarioIntervals> = {}
    for (const [scenario, runs] of scenarioRuns) {
      intervals[scenario] = buildScenarioIntervals(summarizeRuns(runs))
    }
    const integrity: BenchmarkIntegrity = {
      ...CLEAN_INTEGRITY,
      ...(options.integrity ?? {}),
    }
    const report: PerformanceReport = {
      schemaVersion: 1,
      generatedAt: options.generatedAt ?? DEFAULT_GENERATED_AT,
      procedure:
        'Synthetic deterministic incident-shaped Workflows execution benchmark; injected delays advance a fake clock without real sleeps and fixtures live only in an isolated OS temp directory.',
      fixtures: {
        incidentLargeTree: workload.fixture.tree,
        incidentOneFile: incidentTreeFixture('one-file'),
        runs: { sizes: [...RUN_FIXTURE_SIZES], generatedRecords: workload.records.length },
        sessions: [...LOAD_SESSIONS],
        processes: [...LOAD_PROCESSES],
        isolation: { tempDirOnly: true, liveProfileTouched: false },
      },
      intervals,
      cache: combinedReport.cache,
      retryRecovery: combinedReport.interruptions,
      provider: combinedReport.provider,
      sdlcBlockedMs: combinedReport.sdlcBlockedMs,
      integrity,
      slo: {
        pass: evaluation.pass,
        failures: evaluation.failureMessages,
        checks: evaluation.checks,
      },
    }
    const comparison =
      options.baseline === undefined
        ? undefined
        : comparePerformanceReports(options.baseline, report, options.regressionOptions)
    const integrityFailures = PERFORMANCE_INTEGRITY_COUNTERS.filter(
      (counter) => integrity[counter] > 0,
    ).map((counter) => `integrity.${counter} failed: ${counter}=${String(integrity[counter])}`)
    const failures = [
      ...new Set([
        ...evaluation.failureMessages,
        ...integrityFailures,
        ...(comparison?.failureMessages ?? []),
      ]),
    ]
    return {
      report,
      evaluation,
      ...(comparison === undefined ? {} : { comparison }),
      integrity,
      pass: failures.length === 0,
      failures,
      failMessage: failures.join('\n'),
    }
  } finally {
    await workload.cleanup()
  }
}

export function assertPerformanceGate(result: PerformanceBenchmarkResult): void {
  if (!result.pass) {
    throw new Error(result.failMessage || 'performance gate failed')
  }
}

export function parsePerformanceReport(json: string): PerformanceReport {
  return JSON.parse(json) as PerformanceReport
}

/** Convenience list of phase names for harness assertions and report shaping. */
export const HARNESS_PHASES: readonly TimelinePhase[] = TIMELINE_PHASES

export { comparePerformanceReports, evaluateSlo, summarizeRuns }
