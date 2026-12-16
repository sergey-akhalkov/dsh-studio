import type { Dirent } from 'node:fs'
import { readdir, readFile } from 'node:fs/promises'
import { isAbsolute, join, relative } from 'node:path'
import type {
  EvidenceQuery,
  Percentiles,
  PerformanceObservation,
  PerformanceSource,
  ProjectEvidenceApi,
  ReviewRecord,
  SourceName,
  SourceRead,
} from './performance-contract.js'
import { reviewCompletionObservation } from './performance-evidence.js'

/**
 * The seven production read-only source adapters of performance evidence.
 * Each adapter reads through an injected API and never writes, never reads a
 * transcript, and never invents a zero for an unavailable measurement.
 */

/** One workflow phase record as the workflow evidence API exposes it. */
export interface WorkflowPhaseRecord {
  readonly id: string
  readonly component: string
  readonly mechanism: string
  readonly lossClass?: string
  readonly startedAt?: number
  readonly completedAt?: number
  readonly runId?: string
  readonly percentiles?: Percentiles
  readonly limitations?: readonly string[]
  readonly occurrences?: number
  readonly samples?: number
  readonly baselineSamples?: number
  readonly claim?: PerformanceObservation['claim']
  readonly tasks?: readonly string[]
  readonly ownerWaits?: PerformanceObservation['ownerWaits']
  readonly taskGraphs?: PerformanceObservation['taskGraphs']
  readonly baseline?: PerformanceObservation['baseline']
  readonly resources?: PerformanceObservation['resources']
  readonly factors?: PerformanceObservation['factors']
  readonly coverage?: number
  readonly refs?: readonly string[]
  readonly verification?: string
  readonly sharedMechanisms?: readonly string[]
  readonly ownerImpact?: PerformanceObservation['ownerImpact']
  readonly gap?: PerformanceObservation['gap']
}

/** One normalized measurement record from a build, test, CI, or interaction API. */
export type MeasurementRecord = Omit<
  PerformanceObservation,
  'source' | 'durations' | 'lossClass'
> & {
  readonly lossClass?: string
  readonly durations?: readonly number[]
}

/** A read model that distinguishes an empty success from skipped unreadable entries. */
export interface SourceEvidence<T> {
  readonly records: readonly T[]
  readonly limitations?: readonly string[]
}

export type EvidenceResult<T> = readonly T[] | SourceEvidence<T> | undefined

/** The read-only APIs the production adapters receive; absent means unavailable. */
export interface PerformanceSourceApis {
  readonly projectEvidence?: ProjectEvidenceApi
  readonly workflowPhases?: (query: EvidenceQuery) => Promise<EvidenceResult<WorkflowPhaseRecord>>
  readonly reviewRecords?: (query: EvidenceQuery) => Promise<EvidenceResult<ReviewRecord>>
  readonly buildMeasurements?: (query: EvidenceQuery) => Promise<EvidenceResult<MeasurementRecord>>
  readonly testMeasurements?: (query: EvidenceQuery) => Promise<EvidenceResult<MeasurementRecord>>
  readonly ciTimings?: (query: EvidenceQuery) => Promise<EvidenceResult<MeasurementRecord>>
  readonly interactionEvidence?: (
    query: EvidenceQuery,
  ) => Promise<EvidenceResult<MeasurementRecord>>
}

function splitEvidence<T>(
  result: EvidenceResult<T>,
): { readonly records: readonly T[]; readonly limitations: readonly string[] } | undefined {
  if (result === undefined) return undefined
  if (Array.isArray(result)) return { records: result, limitations: [] }
  const evidence = result as SourceEvidence<T>
  return { records: evidence.records, limitations: evidence.limitations ?? [] }
}

function unavailable(reason: string, remedy?: string): SourceRead {
  return { ok: false, reason, ...(remedy === undefined ? {} : { remedy }) }
}

function observationOfPhase(
  record: WorkflowPhaseRecord,
  query: EvidenceQuery,
): PerformanceObservation {
  const startedAt =
    record.startedAt === undefined ? undefined : Math.max(record.startedAt, query.from)
  const completedAt =
    record.completedAt === undefined ? undefined : Math.min(record.completedAt, query.to)
  const completed = startedAt !== undefined && completedAt !== undefined && completedAt > startedAt
  const clipped =
    record.completedAt !== undefined &&
    completedAt !== undefined &&
    completedAt !== record.completedAt
  const startedClipped = record.startedAt !== undefined && startedAt !== record.startedAt
  const durations = completed ? [completedAt - startedAt] : []
  const coverage = record.coverage ?? (completed ? 1 : 0)
  const occurrences =
    record.occurrences ??
    (record.startedAt === undefined
      ? 1
      : record.startedAt >= query.from && record.startedAt < query.to
        ? 1
        : 0)
  return {
    id: record.id,
    component: record.component,
    lossClass: record.lossClass ?? 'workflow-phase',
    mechanism: record.mechanism,
    source: 'workflows',
    unit: 'ms',
    durations,
    ...(record.percentiles === undefined ? {} : { percentiles: record.percentiles }),
    ...(record.runId === undefined ? {} : { runId: record.runId }),
    ...(record.limitations === undefined ? {} : { limitations: record.limitations }),
    occurrences,
    ...(record.samples === undefined ? {} : { samples: record.samples }),
    ...(record.baselineSamples === undefined ? {} : { baselineSamples: record.baselineSamples }),
    ...(record.claim === undefined ? {} : { claim: record.claim }),
    ...(record.tasks === undefined ? {} : { tasks: record.tasks }),
    ...(record.ownerWaits === undefined ? {} : { ownerWaits: record.ownerWaits }),
    ...(record.taskGraphs === undefined ? {} : { taskGraphs: record.taskGraphs }),
    ...(record.baseline === undefined ? {} : { baseline: record.baseline }),
    ...(record.resources === undefined ? {} : { resources: record.resources }),
    ...(record.factors === undefined ? {} : { factors: record.factors }),
    ...(coverage === undefined ? {} : { coverage }),
    refs: [
      ...(record.refs ?? []),
      'workflows:phase',
      ...(completed ? ['workflows:completed'] : ['workflows:unfinished']),
      ...(clipped || startedClipped ? ['workflows:clipped-to-window'] : []),
    ],
    ...(record.verification === undefined ? {} : { verification: record.verification }),
    ...(record.sharedMechanisms === undefined ? {} : { sharedMechanisms: record.sharedMechanisms }),
    ...(record.ownerImpact === undefined ? {} : { ownerImpact: record.ownerImpact }),
    ...(record.gap === undefined ? {} : { gap: record.gap }),
  }
}

function observationOfMeasurement(
  record: MeasurementRecord,
  source: SourceName,
): PerformanceObservation {
  const { durations: rawDurations, lossClass, coverage, refs, ...rest } = record
  const durations = rawDurations ?? []
  const effectiveCoverage =
    coverage ?? (durations.length === 0 && record.percentiles === undefined ? 0 : undefined)
  return {
    ...rest,
    source,
    unit: record.unit ?? 'ms',
    lossClass: lossClass ?? source,
    durations,
    ...(effectiveCoverage === undefined ? {} : { coverage: effectiveCoverage }),
    refs: [...(refs ?? []), `${source}:measurement`],
  }
}

function measurementSource(
  name: SourceName,
  reader: ((query: EvidenceQuery) => Promise<EvidenceResult<MeasurementRecord>>) | undefined,
): PerformanceSource {
  return {
    name,
    required: false,
    async read(query) {
      if (reader === undefined) {
        return unavailable(`${name} measurement producer is unavailable in this project`)
      }
      const evidence = splitEvidence(await reader(query))
      if (evidence === undefined) {
        return unavailable(`${name} evidence is unavailable for this window`)
      }
      return {
        ok: true,
        observations: evidence.records.map((record) => observationOfMeasurement(record, name)),
        ...(evidence.limitations.length === 0 ? {} : { limitations: evidence.limitations }),
      }
    },
  }
}

/** Build the seven read-only adapters from injected production APIs. */
export function createPerformanceSources(
  apis: PerformanceSourceApis,
): readonly PerformanceSource[] {
  const sessions: PerformanceSource = {
    name: 'sessions',
    required: true,
    async read(query) {
      const api = apis.projectEvidence
      if (api === undefined) {
        return unavailable(
          'project session evidence API is not configured',
          'Enable the observability evidence service and restart the Host before the performance job runs',
        )
      }
      const result = await api.collectProjectEvidence({
        root: query.root,
        from: query.from,
        to: query.to,
        ...(query.exclude.length === 0 ? {} : { exclude: query.exclude }),
      })
      if (!result.ok) {
        return unavailable(`project session evidence refused: ${result.reason}`, result.remedy)
      }
      const evidence = result.evidence
      const limitations =
        evidence.omittedEpisodes > 0
          ? [
              `${String(evidence.omittedEpisodes)} episode sample(s) omitted from the bounded list; full distributions used`,
            ]
          : []
      const toPercentiles = (
        distribution: (typeof evidence)['durationMinutes'],
        scale: number,
      ): Percentiles | undefined => {
        if (distribution.n === 0) return undefined
        if (
          distribution.p50 === undefined ||
          distribution.p90 === undefined ||
          distribution.p95 === undefined
        ) {
          return undefined
        }
        return {
          p50: distribution.p50 * scale,
          p90: distribution.p90 * scale,
          p95: distribution.p95 * scale,
        }
      }
      const diagnostics: { readonly area: string; readonly reason: string }[] = []
      const makeObservation = (
        id: string,
        mechanism: string,
        lossClass: string,
        distribution: (typeof evidence)['durationMinutes'],
        scale: number,
        ref: string,
        unit: PerformanceObservation['unit'],
        coverage: number,
        durations: readonly number[],
      ): PerformanceObservation | undefined => {
        const percentiles = toPercentiles(distribution, scale)
        if (distribution.n === 0 || percentiles === undefined) {
          diagnostics.push({
            area: id,
            reason:
              distribution.n === 0
                ? 'no observations in this window'
                : 'percentile sample is incomplete or unavailable',
          })
          return undefined
        }
        return {
          id,
          component: 'sessions',
          lossClass,
          mechanism,
          source: 'sessions',
          unit,
          durations: [...durations],
          percentiles,
          occurrences: evidence.episodeStarts ?? distribution.n,
          samples: evidence.executions ?? evidence.episodes?.length ?? evidence.sessions,
          coverage,
          ...(limitations.length === 0 ? {} : { limitations }),
          refs: ['sessions:full-distribution', 'sessions:coverage', ref],
        }
      }
      const durationCoverage = evidence.metricCoverage?.duration ?? 1
      const activeCoverage = evidence.metricCoverage?.active ?? 1
      const resourceCoverage = evidence.metricCoverage?.resources ?? evidence.coverage.coverage
      const toolCoverage = evidence.metricCoverage?.toolCalls ?? 1
      const measuredDurations =
        evidence.measuredDurationMs !== undefined && evidence.durationComplete !== false
          ? [evidence.measuredDurationMs]
          : []
      const measuredActive =
        evidence.measuredActiveMs !== undefined && evidence.activeComplete !== false
          ? [evidence.measuredActiveMs]
          : []
      const observations = [
        makeObservation(
          'sessions:episode-duration',
          'episode-duration',
          'session-activity',
          evidence.durationMinutes,
          60_000,
          'sessions:durationMinutes',
          'ms',
          durationCoverage,
          measuredDurations,
        ),
        makeObservation(
          'sessions:episode-active',
          'episode-active-duration',
          'session-activity',
          evidence.activeMinutes,
          60_000,
          'sessions:activeMinutes',
          'ms',
          activeCoverage,
          measuredActive,
        ),
        makeObservation(
          'sessions:episode-tokens',
          'episode-tokens',
          'session-resource',
          evidence.tokensPerEpisode,
          1,
          'sessions:tokensPerEpisode',
          'tokens',
          resourceCoverage,
          [],
        ),
        makeObservation(
          'sessions:episode-tool-calls',
          'episode-tool-calls',
          'session-activity',
          evidence.toolCallsPerEpisode,
          1,
          'sessions:toolCallsPerEpisode',
          'calls',
          toolCoverage,
          [],
        ),
      ].filter((observation): observation is PerformanceObservation => observation !== undefined)
      return {
        ok: true,
        observations,
        ...(diagnostics.length === 0 ? {} : { diagnostics }),
      }
    },
  }

  const workflows: PerformanceSource = {
    name: 'workflows',
    required: false,
    async read(query) {
      const reader = apis.workflowPhases
      if (reader === undefined)
        return unavailable('workflow phase evidence is unavailable in this project')
      const evidence = splitEvidence(await reader(query))
      if (evidence === undefined) {
        return unavailable('workflow phase evidence is unavailable')
      }
      return {
        ok: true,
        observations: evidence.records.map((record) => observationOfPhase(record, query)),
        ...(evidence.limitations.length === 0 ? {} : { limitations: evidence.limitations }),
      }
    },
  }

  const reviews: PerformanceSource = {
    name: 'reviews',
    required: false,
    async read(query) {
      const reader = apis.reviewRecords
      if (reader === undefined) return unavailable('review evidence is unavailable in this project')
      const evidence = splitEvidence(await reader(query))
      if (evidence === undefined) return unavailable('review evidence is unavailable')
      const observations: PerformanceObservation[] = []
      for (const record of evidence.records) {
        const originalRequestedAt = record.requestedAt
        const completedAt =
          record.completedAt === undefined ? undefined : Math.min(record.completedAt, query.to)
        const requestedAt = Math.max(record.requestedAt, query.from)
        if (completedAt !== undefined) {
          if (completedAt <= requestedAt) continue
        } else if (record.requestedAt < query.from || record.requestedAt >= query.to) {
          continue
        }
        if (record.requestedAt >= query.to) continue
        const base = reviewCompletionObservation({
          ...record,
          requestedAt,
          ...(completedAt === undefined ? {} : { completedAt }),
        })
        observations.push({
          ...base,
          occurrences: originalRequestedAt >= query.from && originalRequestedAt < query.to ? 1 : 0,
        })
      }
      return {
        ok: true,
        observations,
        ...(evidence.limitations.length === 0 ? {} : { limitations: evidence.limitations }),
      }
    },
  }

  return [
    sessions,
    workflows,
    reviews,
    measurementSource('builds', apis.buildMeasurements),
    measurementSource('tests', apis.testMeasurements),
    measurementSource('ci', apis.ciTimings),
    measurementSource('interactions', apis.interactionEvidence),
  ]
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function normalizePhase(value: string): string {
  return value.trim().replace(/\s+/gu, ' ').toLowerCase()
}

function timeValue(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isFinite(value)) return value
  if (typeof value === 'string') {
    const parsed = Date.parse(value)
    if (Number.isFinite(parsed)) return parsed
  }
  return undefined
}

/**
 * Read measured workflow phases from the project's read-only Workflows journal
 * (`.dsh/workflows/events/*.jsonl`). Only paired phase spans are used; no
 * transcript or event payload enters the observation.
 */
function errorCode(error: unknown): string | undefined {
  return (error as NodeJS.ErrnoException | undefined)?.code
}

/**
 * Read measured workflow phases from the project's read-only Workflows journal
 * (`.dsh/workflows/events/*.jsonl`). Only paired phase spans are used; no
 * transcript or event payload enters the observation. Excluded sessions are
 * dropped, and read failures stay distinct from a genuinely empty journal.
 */
export async function readWorkflowPhaseEvidence(
  query: EvidenceQuery,
): Promise<SourceEvidence<WorkflowPhaseRecord>> {
  const directory = join(query.root, '.dsh', 'workflows', 'events')
  let names: string[]
  try {
    names = await readdir(directory)
  } catch (error) {
    if (errorCode(error) === 'ENOENT') return { records: [], limitations: [] }
    throw new Error('workflow journal directory is unreadable')
  }
  const excluded = new Set(query.exclude)
  const records: WorkflowPhaseRecord[] = []
  let skipped = 0
  for (const name of names.filter((entry) => /\.jsonl(?:\.1)?$/u.test(entry)).sort()) {
    let text: string
    try {
      text = await readFile(join(directory, name), 'utf8')
    } catch {
      skipped += 1
      continue
    }
    for (const line of text.split(/\r?\n/u)) {
      if (line.trim() === '') continue
      let parsed: unknown
      try {
        parsed = JSON.parse(line)
      } catch {
        skipped += 1
        continue
      }
      if (!isRecord(parsed) || parsed.kind !== 'agent/step-phases') continue
      if (!Array.isArray(parsed.phases)) continue
      const session =
        typeof parsed.session === 'string' && parsed.session !== '' ? parsed.session : name
      if (excluded.has(session)) continue
      for (const span of parsed.phases) {
        if (!isRecord(span) || typeof span.phase !== 'string') continue
        const start = timeValue(span.start)
        const end = timeValue(span.end)
        if (start === undefined || end === undefined || end <= start) continue
        const clippedStart = Math.max(start, query.from)
        const clippedEnd = Math.min(end, query.to)
        if (clippedEnd <= clippedStart) continue
        const phase = span.phase.trim()
        if (phase === '') continue
        records.push({
          id: `workflows:phase:${normalizePhase(phase)}`,
          component: 'workflows',
          mechanism: phase,
          lossClass: 'workflow-phase',
          startedAt: clippedStart,
          completedAt: clippedEnd,
          runId: session,
          occurrences: start >= query.from && start < query.to ? 1 : 0,
          refs: [
            'workflows:journal:step-phases',
            ...(clippedStart !== start || clippedEnd !== end
              ? ['workflows:clipped-to-window']
              : []),
          ],
        })
      }
    }
  }
  return {
    records,
    ...(skipped === 0
      ? {}
      : {
          limitations: [
            `${String(skipped)} workflow journal record(s) were unreadable and skipped`,
          ],
        }),
  }
}

/** Compatibility wrapper returning only the readable workflow phase records. */
export async function readWorkflowPhaseRecords(
  query: EvidenceQuery,
): Promise<readonly WorkflowPhaseRecord[]> {
  return (await readWorkflowPhaseEvidence(query)).records
}

async function reviewFiles(
  directory: string,
): Promise<{ readonly files: readonly string[]; readonly limitations: readonly string[] }> {
  let entries: Dirent[]
  try {
    entries = await readdir(directory, { withFileTypes: true })
  } catch (error) {
    if (errorCode(error) === 'ENOENT') return { files: [], limitations: [] }
    throw new Error('workflow records directory is unreadable')
  }
  const files: string[] = []
  const limitations: string[] = []
  for (const entry of entries.sort((left, right) => left.name.localeCompare(right.name))) {
    const full = join(directory, entry.name)
    if (entry.isDirectory()) {
      const nested = await reviewFiles(full)
      files.push(...nested.files)
      limitations.push(...nested.limitations)
    } else if (entry.isFile() && entry.name.endsWith('.json')) {
      files.push(full)
    }
  }
  return { files, limitations }
}

interface ReviewRunInfo {
  readonly runId: string
  readonly definition: string
  readonly contextName?: string
  readonly taskId?: string
  readonly reviewKey?: string
  readonly requestedAt?: number
  readonly verdictAt?: number
  readonly settledAt?: number
}

async function reviewRuns(
  query: EvidenceQuery,
): Promise<{ readonly runs: readonly ReviewRunInfo[]; readonly limitations: readonly string[] }> {
  const directory = join(query.root, '.dsh', 'workflows', 'runs')
  let names: string[]
  try {
    names = await readdir(directory)
  } catch (error) {
    if (errorCode(error) === 'ENOENT') return { runs: [], limitations: [] }
    throw new Error('workflow runs directory is unreadable')
  }
  const runs: ReviewRunInfo[] = []
  let skipped = 0
  for (const name of names.filter((entry) => entry.endsWith('.json')).sort()) {
    let parsed: unknown
    try {
      parsed = JSON.parse(await readFile(join(directory, name), 'utf8'))
    } catch {
      skipped += 1
      continue
    }
    if (!isRecord(parsed)) continue
    const definition = isRecord(parsed.definition)
      ? parsed.definition.id
      : typeof parsed.definition === 'string'
        ? parsed.definition
        : undefined
    if (typeof definition !== 'string') continue
    const context = isRecord(parsed.context) ? parsed.context : {}
    let requestedAt: number | undefined
    let verdictAt: number | undefined
    let settledAt: number | undefined
    if (Array.isArray(parsed.steps)) {
      for (const step of parsed.steps) {
        if (!isRecord(step) || !isRecord(step.phases)) continue
        const requested = timeValue(step.phases.requestedAt)
        const verdict = timeValue(step.phases.verdictAt)
        const settled = timeValue(step.phases.settledAt)
        if (requested !== undefined && (requestedAt === undefined || requested < requestedAt)) {
          requestedAt = requested
        }
        if (verdict !== undefined && (verdictAt === undefined || verdict > verdictAt)) {
          verdictAt = verdict
        }
        if (settled !== undefined && (settledAt === undefined || settled > settledAt)) {
          settledAt = settled
        }
      }
    }
    const runId =
      typeof parsed.id === 'string' && parsed.id !== '' ? parsed.id : name.replace(/\.json$/u, '')
    runs.push({
      runId,
      definition,
      ...(typeof context.name === 'string' ? { contextName: context.name } : {}),
      ...(typeof context.taskId === 'string' ? { taskId: context.taskId } : {}),
      ...(typeof parsed.reviewKey === 'string' ? { reviewKey: parsed.reviewKey } : {}),
      ...(requestedAt === undefined ? {} : { requestedAt }),
      ...(verdictAt === undefined ? {} : { verdictAt }),
      ...(settledAt === undefined ? {} : { settledAt }),
    })
  }
  return {
    runs,
    limitations:
      skipped === 0
        ? []
        : [`${String(skipped)} workflow run record(s) were unreadable and skipped`],
  }
}

function reviewRunFor(
  runs: readonly ReviewRunInfo[],
  definition: string,
  change: string | undefined,
  taskId: string | undefined,
  runId: string | undefined,
): ReviewRunInfo | undefined {
  if (runId !== undefined) {
    return runs.find((run) => run.runId === runId && run.definition === definition)
  }
  let best: ReviewRunInfo | undefined
  for (const run of runs) {
    if (run.definition !== definition) continue
    if (run.settledAt === undefined) continue
    const key = run.reviewKey ?? ''
    if (change !== undefined) {
      const matchesChange = run.contextName === change || key.includes(`:${change}:`)
      if (!matchesChange) continue
    }
    if (taskId !== undefined) {
      if (
        run.taskId !== taskId &&
        !key.includes(`:task:${taskId}`) &&
        !key.endsWith(`:${taskId}`)
      ) {
        continue
      }
    } else if (run.taskId !== undefined) {
      continue
    }
    if (best === undefined || (run.settledAt ?? 0) > (best.settledAt ?? 0)) best = run
  }
  return best
}

/**
 * Read review records from the project's read-only Workflows records and runs.
 * The record's own `settledAt` is the publication time; final completion comes
 * only from the matching run step's `phases.settledAt`.
 */
export async function readProjectReviewEvidence(
  query: EvidenceQuery,
): Promise<SourceEvidence<ReviewRecord>> {
  const directory = join(query.root, '.dsh', 'workflows', 'records')
  const { files, limitations: fileLimitations } = await reviewFiles(directory)
  const { runs, limitations: runLimitations } = await reviewRuns(query)
  const excluded = new Set(query.exclude)
  const records: ReviewRecord[] = []
  let skipped = 0
  for (const file of files) {
    let parsed: unknown
    try {
      parsed = JSON.parse(await readFile(file, 'utf8'))
    } catch {
      skipped += 1
      continue
    }
    if (!isRecord(parsed)) continue
    const requestedAt = timeValue(parsed.time ?? parsed.requestedAt ?? parsed.startedAt)
    if (requestedAt === undefined) continue
    const definition =
      typeof parsed.definition === 'string'
        ? parsed.definition
        : typeof parsed.rule === 'string'
          ? parsed.rule
          : 'review'
    const phase =
      typeof parsed.phase === 'string'
        ? parsed.phase
        : typeof parsed.scope === 'string'
          ? parsed.scope
          : 'whole'
    const change = typeof parsed.change === 'string' ? parsed.change : undefined
    const taskId = typeof parsed.taskId === 'string' ? parsed.taskId : undefined
    const raw = relative(directory, file).replaceAll('\\', '/')
    const session = typeof parsed.session === 'string' ? parsed.session : undefined
    const runId =
      typeof parsed.runId === 'string' && parsed.runId !== ''
        ? parsed.runId
        : session !== undefined && session !== ''
          ? session
          : `record:${raw}`
    if (
      excluded.has(runId) ||
      (session !== undefined && excluded.has(session)) ||
      (typeof parsed.ownerSession === 'string' && excluded.has(parsed.ownerSession))
    ) {
      continue
    }
    const parsedRunId =
      typeof parsed.runId === 'string' && parsed.runId.trim() !== ''
        ? parsed.runId.trim()
        : undefined
    const run = reviewRunFor(runs, definition, change, taskId, parsedRunId)
    const publishedAt = timeValue(parsed.settledAt ?? parsed.publishedAt) ?? run?.verdictAt
    const completedAt = run?.settledAt
    records.push({
      id: `reviews:${definition}:${phase}`,
      component: 'workflows',
      mechanism: `${definition}-completion`,
      requestedAt: run?.requestedAt ?? requestedAt,
      ...(completedAt === undefined ? {} : { completedAt }),
      ...(publishedAt === undefined ? {} : { publishedAt }),
      runId,
      refs: [`workflows:record:${raw}`],
    })
  }
  const limitations = [
    ...fileLimitations,
    ...runLimitations,
    ...(skipped === 0 ? [] : [`${String(skipped)} review record(s) were unreadable and skipped`]),
  ]
  return { records, ...(limitations.length === 0 ? {} : { limitations }) }
}

/** Compatibility wrapper returning only the readable review records. */
export async function readProjectReviewRecords(
  query: EvidenceQuery,
): Promise<readonly ReviewRecord[]> {
  return (await readProjectReviewEvidence(query)).records
}

/**
 * Read suite durations from the project's local Vitest JSON report
 * (`.vitest/json/output.json`). Durations are clipped to the window, while the
 * occurrence belongs only to the window containing the suite start.
 */
export async function readVitestMeasurements(
  query: EvidenceQuery,
): Promise<EvidenceResult<MeasurementRecord>> {
  const file = join(query.root, '.vitest', 'json', 'output.json')
  let text: string
  try {
    text = await readFile(file, 'utf8')
  } catch (error) {
    if (errorCode(error) === 'ENOENT') return undefined
    throw new Error('test measurement report could not be read')
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    return { records: [], limitations: ['test measurement report is unreadable'] }
  }
  if (!isRecord(parsed) || !Array.isArray(parsed.testResults)) {
    return { records: [], limitations: ['test measurement report has no test results list'] }
  }
  const originOf = (value: Record<string, unknown>): string | undefined => {
    for (const key of ['sessionId', 'dshSessionId', 'session'] as const) {
      const raw = value[key]
      if (typeof raw === 'string' && raw.trim() !== '') return raw.trim()
    }
    return undefined
  }
  const reportOrigin = originOf(parsed)
  const excluded = new Set(query.exclude)
  const limitations: string[] = []
  if (reportOrigin === undefined) {
    if (excluded.size > 0) {
      return {
        records: [],
        limitations: [
          'test measurement report has no verifiable session origin; excluded sessions could not be ruled out and its timings were skipped',
        ],
      }
    }
    limitations.push(
      'test measurement report has no verifiable session origin; exclusions were not applied',
    )
  }
  const runStart = timeValue(parsed.startTime)
  const reportRunId =
    typeof parsed.runId === 'string' && parsed.runId.trim() !== '' ? parsed.runId.trim() : undefined
  const records: MeasurementRecord[] = []
  let skipped = 0
  for (const entry of parsed.testResults) {
    if (!isRecord(entry)) {
      skipped += 1
      continue
    }
    const entryOrigin = originOf(entry) ?? reportOrigin
    if (entryOrigin !== undefined && excluded.has(entryOrigin)) continue
    const start = timeValue(entry.startTime) ?? runStart
    const end = timeValue(entry.endTime)
    if (start === undefined || end === undefined || end < start) {
      skipped += 1
      continue
    }
    const clippedStart = Math.max(start, query.from)
    const clippedEnd = Math.min(end, query.to)
    if (clippedEnd <= clippedStart) continue
    const name = typeof entry.name === 'string' ? entry.name : 'suite'
    let rel = relative(query.root, name).replaceAll('\\', '/')
    if (rel === '' || rel.startsWith('..') || isAbsolute(rel)) rel = 'suite'
    records.push({
      id: 'tests:vitest',
      component: 'tests',
      lossClass: 'test-runtime',
      mechanism: 'vitest-suite',
      durations: [clippedEnd - clippedStart],
      occurrences: start >= query.from && start < query.to ? 1 : 0,
      runId: reportRunId ?? `vitest:${String(runStart ?? start)}`,
      refs: [
        `tests:vitest:${rel}`,
        ...(clippedStart !== start || clippedEnd !== end ? ['tests:clipped-to-window'] : []),
      ],
    })
  }
  if (skipped > 0) {
    limitations.push(`${String(skipped)} test suite record(s) lacked timing and were skipped`)
  }
  return {
    records,
    ...(limitations.length === 0 ? {} : { limitations }),
  }
}
