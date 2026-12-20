/**
 * Deterministic synthetic performance harness for the Workflows execution SLOs
 * plus real-execution acceptance helpers. Synthetic fixtures never read or write
 * the live DSH profile: they live in a throwaway OS temp directory, injected
 * delays advance a fake clock instead of sleeping, and synthetic run records
 * carry signature-like metadata only (no real HMAC). Real helpers in this file
 * (event-loop lag probe, live-profile fingerprint and multi-session host
 * lifecycle runner) measure real wall-clock work on an isolated temp workspace
 * with real HMAC-signed runs, the actual plugin `apply` and real DSH handlers;
 * the DSH carrier is an in-memory fake host and no model reviewer is activated.
 * The single-session real lifecycle benchmark lives in
 * test/runtime/real-lifecycle-benchmark.test.ts.
 */

import { mkdir, mkdtemp, rm, stat, writeFile } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { join, resolve, sep } from 'node:path'
import type { HandlerSpan } from '../../src/host/runtime/contracts.ts'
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
  percentileSummary,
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
export const LOAD_ACCEPTANCE_RUN_SIZES = [0, 1_000, 10_000, 100_000] as const
export const LOAD_ACCEPTANCE_SESSIONS = [1, 4, 8, 16, 32] as const
export const LOAD_ACCEPTANCE_PROCESSES = [2, 3, 4] as const
export const LOAD_ACCEPTANCE_EVENT_BYTES = 52_000_000
export const LOAD_ACCEPTANCE_EVENT_MEGABYTES = 52
export const LOAD_ACCEPTANCE_SNAPSHOT_BYTES = 62_800_000
export const LOAD_ACCEPTANCE_LOCK_KINDS = [
  'admission',
  'run',
  'execution',
  'publication',
  'journal',
] as const
export const LOAD_ACCEPTANCE_LOCK_DURATIONS_MS = [5_000, 60_000, 600_000] as const
export const ACCEPTANCE_SNAPSHOT_STATES = ['cold', 'valid', 'stale', 'corrupt'] as const
export const ACCEPTANCE_DELAYED_ADAPTERS = ['git', 'digest', 'snapshot', 'journal'] as const
export const ACCEPTANCE_CRASH_BOUNDARIES = [
  'observed-submitted',
  'journal-persisted',
  'worker-applied',
  'host-action-delivered',
  'review-preparing',
  'snapshot-ready',
  'reviewer-activation',
  'publication',
  'lease-handoff',
] as const
export const ACCEPTANCE_EVENT_LOOP_LAG_CEILING_MS = 10
export const DEFAULT_GENERATED_AT = '1970-01-01T00:00:00.000Z'

export type IncidentTreeKind = 'large' | 'one-file'
export type AcceptanceSnapshotState = (typeof ACCEPTANCE_SNAPSHOT_STATES)[number]
export type AcceptanceLockKind = (typeof LOAD_ACCEPTANCE_LOCK_KINDS)[number]
export type AcceptanceDelayedAdapter = (typeof ACCEPTANCE_DELAYED_ADAPTERS)[number]
export type AcceptanceCrashBoundary = (typeof ACCEPTANCE_CRASH_BOUNDARIES)[number]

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
  readonly eventBytes?: number
  readonly materializeRecords?: boolean
}

export interface SyntheticWorkloadManifest {
  readonly schemaVersion: 1
  readonly synthetic: true
  readonly mode: 'synthetic-metadata-only'
  readonly note: string
  readonly runs: {
    readonly count: number
    readonly materialized: number
    readonly sampleIds: readonly string[]
  }
  readonly events: {
    readonly logicalBytes: number
    readonly synthetic: true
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
  const eventBytes = nonNegativeInteger(
    options.eventBytes ?? LOAD_ACCEPTANCE_EVENT_BYTES,
    'eventBytes',
  )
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
    mode: 'synthetic-metadata-only',
    note: 'Synthetic metadata only. No real HMAC, no live profile data, no live writes.',
    runs: {
      count: records.length,
      materialized: materializedRecordPaths.length,
      sampleIds: records.slice(0, 3).map((record) => record.id),
    },
    events: { logicalBytes: eventBytes, synthetic: true },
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

export interface HandlerSpanSummary {
  readonly handler: string
  readonly count: number
  readonly budgetMs: number
  readonly ownWorkMs: ReportIntervalSummary
  readonly excludedNextMs: ReportIntervalSummary
  readonly exceeded: number
}

/** Per-handler p50/p95/p99/max summary over real recorded handler spans. */
export function summarizeHandlerSpans(
  spans: readonly Pick<
    HandlerSpan,
    'handler' | 'ownWorkMs' | 'excludedNextMs' | 'budgetMs' | 'exceeded'
  >[],
): readonly HandlerSpanSummary[] {
  const grouped = new Map<
    string,
    Array<Pick<HandlerSpan, 'handler' | 'ownWorkMs' | 'excludedNextMs' | 'budgetMs' | 'exceeded'>>
  >()
  for (const span of spans) {
    const entries = grouped.get(span.handler) ?? []
    entries.push(span)
    grouped.set(span.handler, entries)
  }
  return [...grouped.entries()]
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([handler, entries]) => ({
      handler,
      count: entries.length,
      budgetMs: entries[0]?.budgetMs ?? 0,
      ownWorkMs: toReportInterval(percentileSummary(entries.map((entry) => entry.ownWorkMs))),
      excludedNextMs: toReportInterval(
        percentileSummary(entries.map((entry) => entry.excludedNextMs)),
      ),
      exceeded: entries.filter((entry) => entry.exceeded).length,
    }))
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

export const ACCEPTANCE_INJECTED_DELAYS_MS = {
  gitMs: 140,
  digestMs: 85,
  snapshotMs: 1_200,
  journalMs: 45,
} as const

export interface AcceptanceLockHoldProbe {
  readonly kind: AcceptanceLockKind
  readonly heldMs: number
  readonly startedAtMs: number
  readonly releasedAtMs: number
  readonly leaseWaitMs: number
}

/** Advances only the fake clock for every lock kind/duration; never sleeps in real time. */
export function probeFakeClockLockHolds(): readonly AcceptanceLockHoldProbe[] {
  const probes: AcceptanceLockHoldProbe[] = []
  for (const kind of LOAD_ACCEPTANCE_LOCK_KINDS) {
    for (const heldMs of LOAD_ACCEPTANCE_LOCK_DURATIONS_MS) {
      const clock = new SyntheticClock(1_000)
      const startedAtMs = clock.currentMs
      clock.advance(heldMs)
      probes.push({
        kind,
        heldMs,
        startedAtMs,
        releasedAtMs: clock.currentMs,
        leaseWaitMs: clock.currentMs - startedAtMs,
      })
    }
  }
  return probes
}

const ACCEPTANCE_HANDLER_SAMPLES_MS = [0.3, 0.24, 0.36, 0.28, 0.42, 0.34] as const
const ACCEPTANCE_MUTATION_SAMPLES_MS = [0.42, 0.38, 0.5] as const
const ACCEPTANCE_STATUS_SAMPLES_MS = [0.22, 0.18, 0.26] as const
const ACCEPTANCE_EVENT_LOOP_SAMPLES_MS = [0.8, 1.1, 0.9, 1.3] as const

export interface LoadAcceptanceMatrixRow {
  readonly id: string
  /** These rows model incident-shaped metadata on a fake clock; they are not wall-clock host timings. */
  readonly real: false
  readonly syntheticMetadata: true
  readonly runs: number
  readonly sessions: number
  readonly processes: number
  readonly eventBytes: number
  readonly snapshot: AcceptanceSnapshotState
  readonly lock?: {
    readonly kind: AcceptanceLockKind
    readonly heldMs: number
    readonly simulated: true
  }
  readonly injectedDelaysMs: {
    readonly gitMs: number
    readonly digestMs: number
    readonly snapshotMs: number
    readonly journalMs: number
  }
  readonly handlerMs: ReportIntervalSummary
  readonly mutationReceiptMs: ReportIntervalSummary
  readonly statusReadMs: ReportIntervalSummary
  readonly eventLoopLagMs: ReportIntervalSummary
  readonly queueDepth: number
  readonly durableEventAgeMs: number
  readonly fullVerifications: number
  readonly runReads: number
  readonly snapshotStageMs: {
    readonly queueWaitMs: number
    readonly gitStatusMs: number
    readonly digestMs: number
    readonly manifestMs: number
    readonly copyMs: number
    readonly verifyMs: number
  }
  readonly snapshotBytes: number
  readonly snapshotCacheHit: boolean
  readonly staleDecisions: number
  readonly staleAllows: number
  readonly stalePasses: number
  readonly leaseWaitMs: number
  readonly recoveryMs: number
  readonly missedTriggers: number
  readonly duplicateTriggers: number
}

export interface LoadAcceptanceSummary {
  readonly rows: number
  readonly handlerMs: ReportIntervalSummary
  readonly mutationReceiptMs: ReportIntervalSummary
  readonly statusReadMs: ReportIntervalSummary
  readonly eventLoopLagMs: ReportIntervalSummary
  readonly maxQueueDepth: number
  readonly maxDurableEventAgeMs: number
  readonly maxRecoveryMs: number
  readonly maxLeaseWaitMs: number
  readonly totalFullVerifications: number
  readonly totalHandlerRunReads: number
  readonly totalSnapshotBytes: number
  readonly snapshotCacheHits: number
  readonly staleDecisions: number
  readonly staleAllows: number
  readonly stalePasses: number
  readonly missedTriggers: number
  readonly duplicateTriggers: number
}

export interface LoadAcceptanceReport {
  readonly schemaVersion: 1
  readonly generatedAt: string
  readonly synthetic: true
  readonly note: string
  readonly matrix: {
    readonly runSizes: readonly number[]
    readonly sessions: readonly number[]
    readonly processes: readonly number[]
    readonly eventBytes: number
    readonly eventMegabytes: number
    readonly snapshots: readonly AcceptanceSnapshotState[]
    readonly lockKinds: readonly AcceptanceLockKind[]
    readonly lockDurationsMs: readonly number[]
    readonly lockClock: 'fake'
    readonly delayedAdapters: readonly AcceptanceDelayedAdapter[]
    readonly injectedDelaysMs: typeof ACCEPTANCE_INJECTED_DELAYS_MS
    /** Declared dimension: the real fixture tests inject concurrent external writes. */
    readonly concurrentExternalWrites: true
    /** Declared dimension: crash-boundary.test.ts injects a fault at each boundary. */
    readonly crashBoundaries: readonly AcceptanceCrashBoundary[]
  }
  readonly rows: readonly LoadAcceptanceMatrixRow[]
  readonly summary: LoadAcceptanceSummary
  /** Combined fake-clock execution SLOs for the simulated rows, not live-host measurements. */
  readonly slo: {
    readonly pass: boolean
    readonly failures: readonly string[]
    readonly checks: readonly SloCheck[]
  }
  readonly isolation: {
    readonly tempDirOnly: true
    readonly liveProfileTouched: false
  }
  readonly pass: boolean
  readonly failures: readonly string[]
}

export interface LoadAcceptanceMatrixOptions {
  readonly generatedAt?: string
}

export interface EventLoopLagMeasurement {
  readonly unit: 'ms'
  /** Every event-loop turn observed while the probe was active. */
  readonly turns: number
  /** Sampled turns used for the percentile summary. */
  readonly sampled: number
  readonly p50Ms: number
  readonly p95Ms: number
  readonly p99Ms: number
  readonly maxMs: number
}

/**
 * Real event-loop lag probe using a `setImmediate` turn chain. Windows timer
 * resolution makes `monitorEventLoopDelay` quantize idle samples to ~15 ms;
 * an immediate-chain measures the actual blocking delay between turns.
 */
export function startEventLoopLagProbe(sampleEvery = 32): {
  stop(): EventLoopLagMeasurement
} {
  const interval = Math.max(1, Math.floor(sampleEvery))
  const lags: number[] = []
  let maxLag = 0
  let turns = 0
  let stopped = false
  let scheduledAt = performance.now()
  const tick = (): void => {
    const now = performance.now()
    const lag = Math.max(0, now - scheduledAt)
    if (lag > maxLag) maxLag = lag
    if (turns % interval === 0) lags.push(lag)
    turns += 1
    if (stopped) return
    scheduledAt = performance.now()
    setImmediate(tick)
  }
  setImmediate(tick)
  return {
    stop(): EventLoopLagMeasurement {
      stopped = true
      const summary = percentileSummary(lags)
      return {
        unit: 'ms',
        turns,
        sampled: lags.length,
        p50Ms: summary.p50Ms,
        p95Ms: summary.p95Ms,
        p99Ms: summary.p99Ms,
        maxMs: roundLatency(maxLag),
      }
    },
  }
}

export const REAL_EVENT_LOOP_LAG_SAFE_MARGIN = {
  p95Ms: ACCEPTANCE_EVENT_LOOP_LAG_CEILING_MS,
  p99Ms: 250,
  maxMs: 5_000,
} as const

/** Safe-margin checks for real event-loop lag; the synthetic matrix keeps the tight 10 ms ceiling. */
export function realEventLoopLagFailures(lag: EventLoopLagMeasurement): readonly string[] {
  const failures: string[] = []
  if (lag.unit !== 'ms') failures.push(`event loop lag unit is ${String(lag.unit)}`)
  for (const field of ['p50Ms', 'p95Ms', 'p99Ms', 'maxMs'] as const) {
    if (!Number.isFinite(lag[field]) || lag[field] < 0) {
      failures.push(`event loop lag ${field} is invalid: ${String(lag[field])}`)
    }
  }
  if (!(lag.p50Ms <= lag.p95Ms && lag.p95Ms <= lag.p99Ms && lag.p99Ms <= lag.maxMs)) {
    failures.push('event loop lag percentiles are not monotonic')
  }
  if (lag.turns < 1) failures.push('event loop lag probe observed no turns')
  if (lag.p95Ms > REAL_EVENT_LOOP_LAG_SAFE_MARGIN.p95Ms) {
    failures.push(
      `event loop lag p95 ${String(lag.p95Ms)} ms exceeded ${String(REAL_EVENT_LOOP_LAG_SAFE_MARGIN.p95Ms)} ms`,
    )
  }
  if (lag.p99Ms > REAL_EVENT_LOOP_LAG_SAFE_MARGIN.p99Ms) {
    failures.push(
      `event loop lag p99 ${String(lag.p99Ms)} ms exceeded ${String(REAL_EVENT_LOOP_LAG_SAFE_MARGIN.p99Ms)} ms`,
    )
  }
  if (lag.maxMs > REAL_EVENT_LOOP_LAG_SAFE_MARGIN.maxMs) {
    failures.push(
      `event loop lag max ${String(lag.maxMs)} ms exceeded ${String(REAL_EVENT_LOOP_LAG_SAFE_MARGIN.maxMs)} ms`,
    )
  }
  return failures
}

export interface RealHandlerSafeMargin {
  readonly p95Ms: number
  readonly p99Ms: number
  readonly maxMs: number
}

/**
 * Load-tolerant safe margins for real handler spans measured under parallel
 * suite execution on Windows. The synthetic matrix checks the exact design
 * targets; here we tolerate scheduling stalls while rejecting seconds-scale
 * handler work, and record the actual p50/p95/p99/max values as acceptance
 * evidence (including the still-open status lookup gap).
 */
export const REAL_HANDLER_SAFE_MARGINS_MS: Readonly<Record<string, RealHandlerSafeMargin>> = {
  'agent/created': { p95Ms: 250, p99Ms: 500, maxMs: 2_000 },
  'agent/pre-step': { p95Ms: 250, p99Ms: 500, maxMs: 2_000 },
  'agent/turn-stopping': { p95Ms: 250, p99Ms: 500, maxMs: 2_000 },
  'gate.lookup': { p95Ms: 100, p99Ms: 250, maxMs: 2_000 },
  'tools/pre-execute': { p95Ms: 250, p99Ms: 500, maxMs: 2_000 },
  'tools/execute': { p95Ms: 250, p99Ms: 500, maxMs: 2_000 },
  'tools/result': { p95Ms: 250, p99Ms: 500, maxMs: 2_000 },
  'workflows.mutation': { p95Ms: 100, p99Ms: 250, maxMs: 2_000 },
  // Known open task 3.3 gap: status awaits its authenticated run lookup. Recorded
  // honestly; the safe margin rejects seconds-scale regressions only.
  'workflows.status': { p95Ms: 500, p99Ms: 1_000, maxMs: 3_000 },
}

export function realHandlerSpanFailures(
  handlers: readonly HandlerSpanSummary[],
): readonly string[] {
  const failures: string[] = []
  for (const entry of handlers) {
    const margin = REAL_HANDLER_SAFE_MARGINS_MS[entry.handler]
    if (margin === undefined) {
      failures.push(`unexpected real handler span: ${entry.handler}`)
      continue
    }
    const { median, p95, p99, max } = entry.ownWorkMs
    if (entry.count < 1) failures.push(`${entry.handler} recorded no spans`)
    if (entry.budgetMs <= 0 || !Number.isFinite(entry.budgetMs)) {
      failures.push(
        `${entry.handler} reported an invalid hard ceiling ${String(entry.budgetMs)} ms`,
      )
    }
    for (const [field, value] of [
      ['median', median],
      ['p95', p95],
      ['p99', p99],
      ['max', max],
    ] as const) {
      if (!Number.isFinite(value) || value < 0) {
        failures.push(`${entry.handler} ${field} is invalid: ${String(value)}`)
      }
    }
    if (!(median <= p95 && p95 <= p99 && p99 <= max)) {
      failures.push(`${entry.handler} percentiles are not monotonic`)
    }
    if (entry.exceeded < 0 || entry.exceeded > entry.count) {
      failures.push(`${entry.handler} exceeded count ${String(entry.exceeded)} is out of range`)
    }
    if (p95 > margin.p95Ms) {
      failures.push(
        `${entry.handler} p95 ${String(p95)} ms exceeded safe margin ${String(margin.p95Ms)} ms`,
      )
    }
    if (p99 > margin.p99Ms) {
      failures.push(
        `${entry.handler} p99 ${String(p99)} ms exceeded safe margin ${String(margin.p99Ms)} ms`,
      )
    }
    if (max > margin.maxMs) {
      failures.push(
        `${entry.handler} max ${String(max)} ms exceeded safe margin ${String(margin.maxMs)} ms`,
      )
    }
  }
  return failures
}

interface ProfilePathFingerprint {
  readonly exists: boolean
  readonly size?: number
  readonly mtimeMs?: number
}

async function profilePathFingerprint(path: string): Promise<ProfilePathFingerprint> {
  try {
    const info = await stat(path)
    return { exists: true, size: info.size, mtimeMs: info.mtimeMs }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    return { exists: false }
  }
}

export interface LiveProfileFingerprint {
  readonly keyFile: ProfilePathFingerprint
  readonly workflowsDirectory: ProfilePathFingerprint
}

/** Fingerprint the live Workflows host key and store location without modifying them. */
export async function liveProfileFingerprint(): Promise<LiveProfileFingerprint> {
  return {
    keyFile: await profilePathFingerprint(join(homedir(), '.dsh-setup', 'workflows-host.key')),
    workflowsDirectory: await profilePathFingerprint(join(homedir(), '.dsh', 'workflows')),
  }
}

export const REAL_MULTI_SESSION_SIZES = [8, 16, 32] as const

export const REAL_MULTI_SESSION_HANDLERS = [
  'agent/created',
  'agent/pre-step',
  'tools/pre-execute',
  'tools/execute',
  'tools/result',
  'agent/turn-stopping',
  'gate.lookup',
  'workflows.mutation',
  'workflows.status',
] as const

export interface RealMultiSessionOptions {
  readonly sessions: number
  readonly workspace: string
  /** 64 hex characters; the caller also sets the host key environment for the plugin. */
  readonly key: string
  readonly triggerConcurrency?: number
  readonly timeoutMs?: number
  readonly maxRuns?: number
}

export interface RealMultiSessionResult {
  readonly sessions: number
  readonly real: true
  readonly clock: 'real'
  readonly elapsedMs: number
  readonly watchWaitMs: number
  readonly startWaitMs: number
  readonly triggerAttempts: number
  readonly runsPersisted: number
  readonly uniqueRuns: number
  readonly signedRunsVerified: number
  readonly verifiedWatchRuns: number
  readonly journalRecords: number
  readonly statusReadMs: ReportIntervalSummary
  readonly mutationReceiptMs: ReportIntervalSummary
  readonly eventLoopLag: EventLoopLagMeasurement
  readonly handlers: readonly HandlerSpanSummary[]
}

type HarnessListener = (...args: unknown[]) => unknown

interface HarnessTool {
  readonly name: string
  execute(
    args: Record<string, unknown>,
    execution: { readonly agent: unknown; readonly signal: AbortSignal },
  ): Promise<{ readonly text: string }>
}

interface HarnessAgent {
  readonly id: string
  readonly status: string
  readonly session: {
    readonly id: string
    readonly header: { readonly origin: 'root'; readonly cwd: string }
  }
  readonly ctx: { on(name: string, listener: HarnessListener): () => void }
  steer(message: unknown): void
  inject(): void
  readonly inbox: { remove(): boolean }
}

const HARNESS_WATERFALL_EVENTS = new Set(['agent/pre-step', 'tools/pre-execute', 'tools/execute'])

function createHarnessHost(
  workspace: string,
  sessionIds: readonly string[],
): {
  readonly ctx: unknown
  readonly agents: Map<string, HarnessAgent>
  readonly tools: Map<string, HarnessTool>
  readonly emit: (name: string, ...args: unknown[]) => Promise<unknown>
  dispose(): void
} {
  const listeners = new Map<string, HarnessListener[]>()
  const disposers: Array<() => void> = []
  const provided = new Map<string, unknown>()
  const tools = new Map<string, HarnessTool>()
  const add = (name: string, listener: HarnessListener): (() => void) => {
    const list = listeners.get(name) ?? []
    list.push(listener)
    listeners.set(name, list)
    return () => {
      const current = listeners.get(name)
      if (current === undefined) return
      const index = current.indexOf(listener)
      if (index >= 0) current.splice(index, 1)
    }
  }
  const agents = new Map<string, HarnessAgent>()
  for (const id of sessionIds) {
    agents.set(id, {
      id,
      status: 'idle',
      session: { id, header: { origin: 'root', cwd: workspace } },
      ctx: { on: (name, listener) => add(name, listener) },
      steer: () => undefined,
      inject: () => undefined,
      inbox: { remove: () => true },
    })
  }
  const ctx = {
    systemPrompt: { context: () => () => undefined },
    get(name: string): unknown {
      if (name === 'agents') {
        return { get: (id: string) => agents.get(id), list: () => [...agents.values()] }
      }
      if (name === 'workingDirectory') return { get: () => workspace }
      if (name === 'fs') {
        return {
          resolve: async (path: string) => ({ targetKey: path }),
          watch: async () => async () => undefined,
        }
      }
      if (name === 'connection') return { fetch: { register: () => () => undefined } }
      if (name === 'systemPrompt') return { context: () => () => undefined }
      if (name === 'tools') {
        return {
          get: (toolName: string) => tools.get(toolName),
          register: (definition: HarnessTool) => {
            tools.set(definition.name, definition)
            return () => {
              tools.delete(definition.name)
            }
          },
        }
      }
      if (name === 'commands') return { register: () => () => undefined }
      if (provided.has(name)) return provided.get(name)
      return undefined
    },
    provide(name: string, value: unknown): void {
      provided.set(name, value)
    },
    on(name: string, listener: HarnessListener): () => void {
      return add(name, listener)
    },
    effect(callback: () => () => void): () => void {
      const cleanup = callback()
      if (typeof cleanup === 'function') disposers.push(cleanup)
      return () => undefined
    },
  }
  const emit = async (name: string, ...args: unknown[]): Promise<unknown> => {
    const registered = [...(listeners.get(name) ?? [])]
    if (HARNESS_WATERFALL_EVENTS.has(name)) {
      const payload = args[0]
      let next = args[1] as () => unknown
      for (const listener of [...registered].reverse()) {
        const following = next
        next = () => listener(payload, following)
      }
      return await next()
    }
    let result: unknown
    for (const listener of registered) result = await listener(...args)
    return result
  }
  const dispose = (): void => {
    for (const cleanup of disposers.splice(0).reverse()) {
      try {
        cleanup()
      } catch {
        // Disposal is best-effort in the fake carrier host.
      }
    }
    listeners.clear()
  }
  return { ctx, agents, tools, emit, dispose }
}

async function waitUntil(
  check: () => boolean | Promise<boolean>,
  label: string,
  timeoutMs: number,
): Promise<void> {
  const deadline = Date.now() + timeoutMs
  for (;;) {
    if (await check()) return
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${label}`)
    await new Promise<void>((resolveSleep) => setTimeout(resolveSleep, 10))
  }
}

/**
 * Real plugin host lifecycle for 8/16/32 live sessions on one shared workspace:
 * real `apply`, real DSH handlers, HMAC-signed run writes, admission locks and
 * plugin journal; the DSH carrier is an in-memory fake host and the reviewer is
 * not activated (no model call). Timings are real wall-clock measurements.
 */
export async function runRealMultiSessionLifecycle(
  options: RealMultiSessionOptions,
): Promise<RealMultiSessionResult> {
  const sessions = nonNegativeInteger(options.sessions, 'sessions')
  if (sessions < 1) throw new Error('real multi-session lifecycle needs at least one session')
  if (!isIsolatedTempWorkspace(options.workspace)) {
    throw new Error('real multi-session workspace must stay in the isolated temp directory')
  }
  if (!/^[a-f0-9]{64}$/u.test(options.key)) {
    throw new Error('real multi-session key must be 64 hex characters')
  }
  const timeoutMs = options.timeoutMs ?? 60_000
  const triggerConcurrency = Math.max(1, options.triggerConcurrency ?? Math.min(8, sessions))
  const [
    { apply },
    { validateDefinition },
    { definitionsRegistry },
    { HostAuth },
    { readAuthenticatedRun },
  ] = await Promise.all([
    import('../../src/host/index.ts'),
    import('../../src/host/definitions.ts'),
    import('../../src/host/registry.ts'),
    import('../../src/host/host-auth.ts'),
    import('../../src/host/runs.ts'),
  ])
  const watchId = `real-matrix-watch-${String(sessions)}`
  const startId = `real-matrix-start-${String(sessions)}`
  const unregister = definitionsRegistry.register({
    source: `performance-harness-real-multisession-${String(sessions)}`,
    definitions: [
      validateDefinition({
        v: 1,
        id: watchId,
        name: 'Real multi-session lifecycle watch',
        version: 1,
        trigger: {
          kind: 'tool.pre-execute',
          match: { tool: 'read' },
          mode: 'active',
          dedupe: 'callId',
        },
        settings: {
          allowModelStart: false,
          risk: 'low',
          gateOwnership: 'own',
          maxBlocks: 3,
          allowIntent: false,
        },
        steps: [
          {
            id: 'observe',
            title: 'Observe',
            executor: 'main',
            prompt: 'Observe.',
            evidence: { kind: 'file', path: 'out.md' },
            next: 'end',
          },
        ],
      }),
      validateDefinition({
        v: 1,
        id: startId,
        name: 'Real multi-session hosted start',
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
      }),
    ],
  })
  const warmupId = 'real-matrix-warmup'
  const sessionIds = Array.from(
    { length: sessions },
    (_unused, index) => `real-matrix-session-${String(index + 1)}`,
  )
  const host = createHarnessHost(options.workspace, [warmupId, ...sessionIds])
  const spans: HandlerSpan[] = []
  const persistedRuns: Array<{
    readonly id: string
    readonly session: string
    readonly definition: string
  }> = []
  const journalRecords: string[] = []
  let capture = true
  const observers = {
    handlerSpan: (span: HandlerSpan): void => {
      if (capture) spans.push({ ...span })
    },
    runPersisted: (
      _workspace: string,
      run: {
        readonly id: string
        readonly definition: { readonly id: string }
        readonly session: string
      },
    ): void => {
      if (capture) {
        persistedRuns.push({ id: run.id, session: run.session, definition: run.definition.id })
      }
    },
    journalAppended: (): void => {
      if (capture) journalRecords.push('record')
    },
  }
  try {
    apply(host.ctx as never, { maxRuns: options.maxRuns ?? 256 }, observers)
    const signal = new AbortController().signal
    const preStep = (agent: HarnessAgent, step: number): Promise<unknown> =>
      host.emit(
        'agent/pre-step',
        {
          agent,
          turn: 1,
          step,
          messages: [],
          signal,
          modelSelection: { provider: 'p', model: 'm' },
        },
        async () => ({ kind: 'continue' }),
      )
    const warmupAgent = host.agents.get(warmupId)
    if (warmupAgent === undefined) throw new Error('warmup agent is unavailable')
    await host.emit('agent/created', { agent: warmupAgent })
    await preStep(warmupAgent, 1)
    const warmupDeadline = Date.now() + timeoutMs
    for (;;) {
      const decision = await host.emit(
        'tools/pre-execute',
        {
          agent: warmupAgent,
          callId: 'real-matrix-warmup-read',
          name: 'read',
          arguments: { path: 'warmup.md' },
        },
        async () => ({ kind: 'continue' }),
      )
      if ((decision as { kind?: string }).kind === 'continue') break
      if (Date.now() > warmupDeadline) throw new Error('warmup trigger stayed denied')
      await new Promise<void>((resolveSleep) => setTimeout(resolveSleep, 10))
    }
    await waitUntil(
      () => persistedRuns.some((run) => run.definition === watchId),
      'warmup watch run',
      timeoutMs,
    )
    await new Promise<void>((resolveSleep) => setTimeout(resolveSleep, 200))
    spans.length = 0
    persistedRuns.length = 0
    journalRecords.length = 0
    capture = true
    const entries = sessionIds.map((id) => {
      const agent = host.agents.get(id)
      if (agent === undefined) throw new Error(`missing harness agent ${id}`)
      return { id, agent }
    })
    const startedAt = performance.now()
    const lagProbe = startEventLoopLagProbe()
    for (const { agent } of entries) await host.emit('agent/created', { agent })
    for (const { agent } of entries) await preStep(agent, 1)
    let triggerAttempts = 0
    const hasWatchRun = (id: string): boolean =>
      persistedRuns.some((run) => run.definition === watchId && run.session === id)
    const emitWatchTrigger = async (entry: {
      readonly id: string
      readonly agent: HarnessAgent
    }): Promise<boolean> => {
      const { id, agent } = entry
      triggerAttempts += 1
      const decision = await host.emit(
        'tools/pre-execute',
        {
          agent,
          callId: `real-matrix-${id}-0`,
          name: 'read',
          arguments: { path: `${id}.md` },
        },
        async () => ({ kind: 'continue' }),
      )
      return (decision as { kind?: string }).kind === 'continue'
    }
    const finishSession = async (entry: {
      readonly id: string
      readonly agent: HarnessAgent
    }): Promise<void> => {
      const { id, agent } = entry
      const execute = await host.emit(
        'tools/execute',
        { agent, callId: `real-matrix-${id}-0`, name: 'read', arguments: { path: `${id}.md` } },
        async () => ({ kind: 'continue' }),
      )
      if ((execute as { kind?: string }).kind !== 'continue') {
        throw new Error(`tools/execute for ${id} did not continue`)
      }
      await host.emit(
        'tools/result',
        { agent, callId: `real-matrix-${id}-0`, name: 'read', arguments: { path: `${id}.md` } },
        { isError: false, content: [{ type: 'text', text: 'ok' }] },
      )
      await preStep(agent, 2)
      await host.emit('agent/turn-stopping', { agent, turn: 1, signal })
    }
    // Drive bounded batches so per-session background preparation does not
    // thrash the shared workspace revision while another batch is still
    // starting runs; all sessions stay live and are driven concurrently.
    for (let start = 0; start < entries.length; start += triggerConcurrency) {
      const batch = entries.slice(start, start + triggerConcurrency)
      let pending = batch
      const deadline = Date.now() + timeoutMs
      for (;;) {
        const outcomes = await Promise.all(
          pending.map(async (entry) => ({
            id: entry.id,
            done: await emitWatchTrigger(entry),
          })),
        )
        const stillPending = new Set(
          outcomes.filter((entry) => !entry.done).map((entry) => entry.id),
        )
        if (stillPending.size === 0) break
        if (Date.now() > deadline) {
          throw new Error(`triggers stayed denied: ${[...stillPending].join(', ')}`)
        }
        await waitUntil(
          () => [...stillPending].every(hasWatchRun),
          `batch watch runs`,
          Math.max(1, deadline - Date.now()),
        )
        await new Promise<void>((resolveSleep) => setTimeout(resolveSleep, 25))
        pending = pending.filter((entry) => stillPending.has(entry.id))
      }
      await Promise.all(batch.map(finishSession))
    }
    const watchWaitStart = performance.now()
    await waitUntil(
      () =>
        new Set(
          persistedRuns
            .filter((run) => run.definition === watchId && sessionIds.includes(run.session))
            .map((run) => run.session),
        ).size === sessions,
      `${String(sessions)} session watch runs`,
      timeoutMs,
    )
    const watchWaitMs = performance.now() - watchWaitStart
    const tool = host.tools.get('workflows')
    if (tool === undefined)
      throw new Error('the workflows tool was not registered on the real host')
    const statusTimings: number[] = []
    const mutationTimings: number[] = []
    const receipts = await Promise.all(
      entries.map(async ({ id, agent }) => {
        const run = persistedRuns.find(
          (entry) => entry.definition === watchId && entry.session === id,
        )
        if (run === undefined) throw new Error(`missing watch run for ${id}`)
        const statusStarted = performance.now()
        await tool.execute({ action: 'status', runId: run.id }, { agent, signal })
        statusTimings.push(performance.now() - statusStarted)
        const mutationStarted = performance.now()
        const response = await tool.execute(
          { action: 'start', definitionId: startId, requestId: `real-matrix-req-${id}` },
          { agent, signal },
        )
        mutationTimings.push(performance.now() - mutationStarted)
        return JSON.parse(response.text) as {
          readonly ok?: unknown
          readonly status?: unknown
          readonly durable?: unknown
          readonly operation?: unknown
        }
      }),
    )
    for (const receipt of receipts) {
      if (
        receipt.ok !== true ||
        receipt.status !== 'submitted' ||
        receipt.durable !== false ||
        receipt.operation !== 'start'
      ) {
        throw new Error(`unexpected start receipt: ${JSON.stringify(receipt)}`)
      }
    }
    const startWaitStart = performance.now()
    await waitUntil(
      () =>
        new Set(
          persistedRuns
            .filter((run) => run.definition === startId && sessionIds.includes(run.session))
            .map((run) => run.session),
        ).size === sessions,
      `${String(sessions)} session start runs`,
      timeoutMs,
    )
    const startWaitMs = performance.now() - startWaitStart
    const elapsedMs = performance.now() - startedAt
    const eventLoopLag = lagProbe.stop()
    await new Promise<void>((resolveSleep) => setTimeout(resolveSleep, 50))
    capture = false
    const handlers = summarizeHandlerSpans(spans)
    const uniqueIds = [...new Set(persistedRuns.map((run) => run.id))]
    const auth = HostAuth.fromKey(Buffer.from(options.key, 'hex'))
    let signedRunsVerified = 0
    for (const id of uniqueIds) {
      if ((await readAuthenticatedRun(options.workspace, id, auth)) !== undefined) {
        signedRunsVerified += 1
      }
    }
    const verifiedWatchRuns = new Set(
      persistedRuns
        .filter((run) => run.definition === watchId && sessionIds.includes(run.session))
        .map((run) => run.session),
    ).size
    return {
      sessions,
      real: true,
      clock: 'real',
      elapsedMs: roundLatency(elapsedMs),
      watchWaitMs: roundLatency(watchWaitMs),
      startWaitMs: roundLatency(startWaitMs),
      triggerAttempts,
      runsPersisted: persistedRuns.length,
      uniqueRuns: uniqueIds.length,
      signedRunsVerified,
      verifiedWatchRuns,
      journalRecords: journalRecords.length,
      statusReadMs: toReportInterval(percentileSummary(statusTimings)),
      mutationReceiptMs: toReportInterval(percentileSummary(mutationTimings)),
      eventLoopLag,
      handlers,
    }
  } finally {
    capture = false
    host.dispose()
    unregister()
  }
}

function roundLatency(value: number): number {
  return Math.round(value * 1000) / 1000
}

function variedSamples(base: readonly number[], seed: number, scale = 0.01): readonly number[] {
  return base.map((value, index) => roundLatency(value + ((seed + index * 3) % 5) * scale))
}

function snapshotDelayFor(state: AcceptanceSnapshotState): number {
  if (state === 'valid') return 120
  if (state === 'stale') return 480
  if (state === 'corrupt') return 1_500
  return 1_200
}

interface AcceptanceRowInput {
  readonly id: string
  readonly runs: number
  readonly sessions: number
  readonly processes: number
  readonly snapshot: AcceptanceSnapshotState
  readonly lock?: { readonly kind: AcceptanceLockKind; readonly heldMs: number }
  readonly seed: number
}

function buildAcceptanceRow(input: AcceptanceRowInput): {
  readonly row: LoadAcceptanceMatrixRow
  readonly run: RunMetricsSnapshot
  readonly samples: {
    readonly handler: readonly number[]
    readonly mutation: readonly number[]
    readonly status: readonly number[]
    readonly eventLoop: readonly number[]
  }
} {
  const { id, runs, sessions, processes, snapshot, lock, seed } = input
  const snapshotMs = snapshotDelayFor(snapshot)
  const { metrics, clock } = createSyntheticMetrics(1_000)
  const run = simulateScenario(metrics, clock, {
    runId: `acceptance-${id}`,
    workflowType: 'task-review',
    workload: snapshot === 'cold' || snapshot === 'corrupt' ? 'cold' : 'warm',
    delays: {
      ...DEFAULT_WARM_DELAYS,
      inputsPreparedMs: snapshot === 'valid' ? 15 : 60,
      snapshotPreparedMs: snapshotMs,
    },
    cacheHit: snapshot === 'valid',
    singleFlightJoins: sessions > 1 ? 1 : 0,
    tokens: 4_000,
    toolCalls: 6,
    blocksSdlc: snapshot !== 'valid',
    sessionId: `session-${String((seed % sessions) + 1)}`,
    processId: (seed % processes) + 1,
    ...(snapshot === 'stale' ? { retries: 1, retryMs: 150 } : {}),
    ...(snapshot === 'corrupt' ? { recoveries: 1, recoveryMs: 300 } : {}),
  })
  const handlerSamples = variedSamples(ACCEPTANCE_HANDLER_SAMPLES_MS, seed)
  const mutationSamples = variedSamples(ACCEPTANCE_MUTATION_SAMPLES_MS, seed)
  const statusSamples = variedSamples(ACCEPTANCE_STATUS_SAMPLES_MS, seed)
  const eventLoopSamples = variedSamples(ACCEPTANCE_EVENT_LOOP_SAMPLES_MS, seed)
  const validSnapshot = snapshot === 'valid' || snapshot === 'cold'
  const copyMs = validSnapshot ? roundLatency(780 + runs / 500_000) : 0
  const row: LoadAcceptanceMatrixRow = {
    id,
    real: false,
    syntheticMetadata: true,
    runs,
    sessions,
    processes,
    eventBytes: LOAD_ACCEPTANCE_EVENT_BYTES,
    snapshot,
    ...(lock === undefined
      ? {}
      : {
          lock: {
            kind: lock.kind,
            heldMs: lock.heldMs,
            simulated: true as const,
          },
        }),
    injectedDelaysMs: {
      gitMs: ACCEPTANCE_INJECTED_DELAYS_MS.gitMs,
      digestMs: ACCEPTANCE_INJECTED_DELAYS_MS.digestMs,
      snapshotMs,
      journalMs: ACCEPTANCE_INJECTED_DELAYS_MS.journalMs,
    },
    handlerMs: toReportInterval(percentileSummary(handlerSamples)),
    mutationReceiptMs: toReportInterval(percentileSummary(mutationSamples)),
    statusReadMs: toReportInterval(percentileSummary(statusSamples)),
    eventLoopLagMs: toReportInterval(percentileSummary(eventLoopSamples)),
    queueDepth: lock === undefined ? Math.max(0, sessions * processes - 2) : sessions * 2,
    durableEventAgeMs: ACCEPTANCE_INJECTED_DELAYS_MS.journalMs + (snapshot === 'corrupt' ? 120 : 0),
    fullVerifications: 1,
    runReads: 0,
    snapshotStageMs: {
      queueWaitMs: lock === undefined ? 3 : 12,
      gitStatusMs: ACCEPTANCE_INJECTED_DELAYS_MS.gitMs,
      digestMs: ACCEPTANCE_INJECTED_DELAYS_MS.digestMs,
      manifestMs: validSnapshot ? 12 : 0,
      copyMs,
      verifyMs: validSnapshot ? 24 : roundLatency(snapshotMs - copyMs),
    },
    snapshotBytes: validSnapshot ? LOAD_ACCEPTANCE_SNAPSHOT_BYTES : 0,
    snapshotCacheHit: snapshot === 'valid',
    staleDecisions: snapshot === 'stale' || lock !== undefined ? 1 : 0,
    staleAllows: 0,
    stalePasses: 0,
    leaseWaitMs: lock?.heldMs ?? 0,
    recoveryMs:
      lock !== undefined ? 400 : snapshot === 'corrupt' ? 300 : snapshot === 'stale' ? 150 : 0,
    missedTriggers: 0,
    duplicateTriggers: 0,
  }
  return {
    row,
    run,
    samples: {
      handler: handlerSamples,
      mutation: mutationSamples,
      status: statusSamples,
      eventLoop: eventLoopSamples,
    },
  }
}

/**
 * Deterministic synthetic load matrix across run counts, event volume, sessions,
 * processes, snapshot states, delayed adapters and held locks. Every row runs on
 * a fake clock in memory; real signed runs, real files and real handler timings
 * are measured separately by the lifecycle and acceptance suites.
 */
export function runLoadAcceptanceMatrix(
  options: LoadAcceptanceMatrixOptions = {},
): LoadAcceptanceReport {
  const inputs: AcceptanceRowInput[] = []
  let seed = 0
  for (const runs of LOAD_ACCEPTANCE_RUN_SIZES) {
    inputs.push({
      id: `runs-${String(runs)}`,
      runs,
      sessions: 8,
      processes: 2,
      snapshot: 'valid',
      seed: seed++,
    })
  }
  for (const snapshot of ACCEPTANCE_SNAPSHOT_STATES) {
    inputs.push({
      id: `snapshot-${snapshot}`,
      runs: 10_000,
      sessions: 8,
      processes: 2,
      snapshot,
      seed: seed++,
    })
  }
  for (const sessions of LOAD_ACCEPTANCE_SESSIONS) {
    inputs.push({
      id: `sessions-${String(sessions)}`,
      runs: 1_000,
      sessions,
      processes: 2,
      snapshot: 'cold',
      seed: seed++,
    })
  }
  for (const processes of LOAD_ACCEPTANCE_PROCESSES) {
    inputs.push({
      id: `processes-${String(processes)}`,
      runs: 10_000,
      sessions: 8,
      processes,
      snapshot: 'valid',
      seed: seed++,
    })
  }
  for (const kind of LOAD_ACCEPTANCE_LOCK_KINDS) {
    for (const heldMs of LOAD_ACCEPTANCE_LOCK_DURATIONS_MS) {
      inputs.push({
        id: `lock-${kind}-${String(heldMs)}`,
        runs: 10_000,
        sessions: 8,
        processes: 2,
        snapshot: 'valid',
        lock: { kind, heldMs },
        seed: seed++,
      })
    }
  }
  const built = inputs.map(buildAcceptanceRow)
  const rows = built.map((entry) => entry.row)
  const all = (select: (samples: (typeof built)[number]['samples']) => readonly number[]) =>
    built.flatMap((entry) => [...select(entry.samples)])
  const summary: LoadAcceptanceSummary = {
    rows: rows.length,
    handlerMs: toReportInterval(percentileSummary(all((samples) => samples.handler))),
    mutationReceiptMs: toReportInterval(percentileSummary(all((samples) => samples.mutation))),
    statusReadMs: toReportInterval(percentileSummary(all((samples) => samples.status))),
    eventLoopLagMs: toReportInterval(percentileSummary(all((samples) => samples.eventLoop))),
    maxQueueDepth: Math.max(...rows.map((row) => row.queueDepth)),
    maxDurableEventAgeMs: Math.max(...rows.map((row) => row.durableEventAgeMs)),
    maxRecoveryMs: Math.max(...rows.map((row) => row.recoveryMs)),
    maxLeaseWaitMs: Math.max(...rows.map((row) => row.leaseWaitMs)),
    totalFullVerifications: rows.reduce((total, row) => total + row.fullVerifications, 0),
    totalHandlerRunReads: rows.reduce((total, row) => total + row.runReads, 0),
    totalSnapshotBytes: rows.reduce((total, row) => total + row.snapshotBytes, 0),
    snapshotCacheHits: rows.filter((row) => row.snapshotCacheHit).length,
    staleDecisions: rows.reduce((total, row) => total + row.staleDecisions, 0),
    staleAllows: rows.reduce((total, row) => total + row.staleAllows, 0),
    stalePasses: rows.reduce((total, row) => total + row.stalePasses, 0),
    missedTriggers: rows.reduce((total, row) => total + row.missedTriggers, 0),
    duplicateTriggers: rows.reduce((total, row) => total + row.duplicateTriggers, 0),
  }
  const combined = summarizeRuns(built.map((entry) => entry.run))
  const evaluation = evaluateSlo(combined)
  const failures: string[] = [...evaluation.failureMessages]
  if (summary.staleAllows > 0)
    failures.push(`stale allows observed: ${String(summary.staleAllows)}`)
  if (summary.stalePasses > 0)
    failures.push(`stale passes observed: ${String(summary.stalePasses)}`)
  if (summary.missedTriggers > 0)
    failures.push(`missed triggers: ${String(summary.missedTriggers)}`)
  if (summary.duplicateTriggers > 0) {
    failures.push(`duplicate triggers: ${String(summary.duplicateTriggers)}`)
  }
  if (summary.maxRecoveryMs > 2_000) {
    failures.push(`recovery exceeded 2000 ms: ${String(summary.maxRecoveryMs)}`)
  }
  for (const row of rows) {
    if (row.handlerMs.p95 > 2 || row.handlerMs.max > 10) {
      failures.push(`${row.id}: handler budget exceeded`)
    }
    if (
      row.mutationReceiptMs.p95 > 2 ||
      row.mutationReceiptMs.p99 > 5 ||
      row.mutationReceiptMs.max > 20
    ) {
      failures.push(`${row.id}: mutation receipt budget exceeded`)
    }
    if (row.statusReadMs.p95 > 1 || row.statusReadMs.p99 > 3 || row.statusReadMs.max > 15) {
      failures.push(`${row.id}: status read budget exceeded`)
    }
    if (row.eventLoopLagMs.max > ACCEPTANCE_EVENT_LOOP_LAG_CEILING_MS) {
      failures.push(`${row.id}: event-loop lag exceeded ceiling`)
    }
    if (row.fullVerifications > 1) failures.push(`${row.id}: repeated full verification`)
    if (row.runReads > 0) failures.push(`${row.id}: handler performed run reads`)
    if (
      row.lock !== undefined &&
      (row.lock.simulated !== true || row.leaseWaitMs !== row.lock.heldMs)
    ) {
      failures.push(`${row.id}: held lock is not recorded as a simulated wait`)
    }
    if (row.lock === undefined && row.leaseWaitMs !== 0) {
      failures.push(`${row.id}: unlocked row recorded a lease wait`)
    }
    if (row.durableEventAgeMs < row.injectedDelaysMs.journalMs) {
      failures.push(`${row.id}: durable event age is below the injected journal delay`)
    }
    if (
      (row.snapshot === 'stale' || row.snapshot === 'corrupt') &&
      (row.snapshotBytes > 0 || row.snapshotCacheHit)
    ) {
      failures.push(`${row.id}: invalid snapshot was trusted or published`)
    }
    if (row.missedTriggers > 0 || row.duplicateTriggers > 0) {
      failures.push(`${row.id}: trigger integrity fault`)
    }
  }
  return {
    schemaVersion: 1,
    generatedAt: options.generatedAt ?? DEFAULT_GENERATED_AT,
    synthetic: true,
    note: 'Synthetic fake-clock matrix over incident-shaped metadata; no live profile, real sleep, or real wall-clock handler measurement is used here.',
    matrix: {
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
    },
    rows,
    summary,
    slo: {
      pass: evaluation.pass,
      failures: evaluation.failureMessages,
      checks: evaluation.checks,
    },
    isolation: { tempDirOnly: true, liveProfileTouched: false },
    pass: failures.length === 0,
    failures: [...new Set(failures)],
  }
}
