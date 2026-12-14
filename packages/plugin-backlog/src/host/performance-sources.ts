import { readdir, readFile } from 'node:fs/promises'
import { join, relative } from 'node:path'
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

/** The read-only APIs the production adapters receive; absent means unavailable. */
export interface PerformanceSourceApis {
  readonly projectEvidence?: ProjectEvidenceApi
  readonly workflowPhases?: (
    query: EvidenceQuery,
  ) => Promise<readonly WorkflowPhaseRecord[] | undefined>
  readonly reviewRecords?: (query: EvidenceQuery) => Promise<readonly ReviewRecord[] | undefined>
  readonly buildMeasurements?: (
    query: EvidenceQuery,
  ) => Promise<readonly MeasurementRecord[] | undefined>
  readonly testMeasurements?: (
    query: EvidenceQuery,
  ) => Promise<readonly MeasurementRecord[] | undefined>
  readonly ciTimings?: (query: EvidenceQuery) => Promise<readonly MeasurementRecord[] | undefined>
  readonly interactionEvidence?: (
    query: EvidenceQuery,
  ) => Promise<readonly MeasurementRecord[] | undefined>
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
  const coverage = record.coverage ?? (completed ? undefined : 0)
  return {
    id: record.id,
    component: record.component,
    lossClass: record.lossClass ?? 'workflow-phase',
    mechanism: record.mechanism,
    source: 'workflows',
    durations,
    ...(record.percentiles === undefined ? {} : { percentiles: record.percentiles }),
    ...(record.runId === undefined ? {} : { runId: record.runId }),
    ...(record.limitations === undefined ? {} : { limitations: record.limitations }),
    ...(record.occurrences === undefined ? {} : { occurrences: record.occurrences }),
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
    lossClass: lossClass ?? source,
    durations,
    ...(effectiveCoverage === undefined ? {} : { coverage: effectiveCoverage }),
    refs: [...(refs ?? []), `${source}:measurement`],
  }
}

function measurementSource(
  name: SourceName,
  reader: ((query: EvidenceQuery) => Promise<readonly MeasurementRecord[] | undefined>) | undefined,
): PerformanceSource {
  return {
    name,
    required: false,
    async read(query) {
      if (reader === undefined) {
        return unavailable(`${name} evidence API is not configured`)
      }
      const records = await reader(query)
      if (records === undefined) {
        return unavailable(`${name} evidence is unavailable for this window`)
      }
      return {
        ok: true,
        observations: records.map((record) => observationOfMeasurement(record, name)),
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
      const makeObservation = (
        id: string,
        mechanism: string,
        lossClass: string,
        distribution: (typeof evidence)['durationMinutes'],
        scale: number,
        ref: string,
      ): PerformanceObservation | undefined => {
        const percentiles = toPercentiles(distribution, scale)
        if (distribution.n === 0 || percentiles === undefined) return undefined
        return {
          id,
          component: 'sessions',
          lossClass,
          mechanism,
          source: 'sessions',
          durations: [],
          percentiles,
          occurrences: distribution.n,
          samples: evidence.sessions,
          coverage: evidence.coverage.coverage,
          ...(limitations.length === 0 ? {} : { limitations }),
          refs: ['sessions:full-distribution', 'sessions:coverage', ref],
        }
      }
      const observations = [
        makeObservation(
          'sessions:episode-duration',
          'episode-duration',
          'session-activity',
          evidence.durationMinutes,
          60_000,
          'sessions:durationMinutes',
        ),
        makeObservation(
          'sessions:episode-active',
          'episode-active-duration',
          'session-activity',
          evidence.activeMinutes,
          60_000,
          'sessions:activeMinutes',
        ),
        makeObservation(
          'sessions:episode-tokens',
          'episode-tokens',
          'session-resource',
          evidence.tokensPerEpisode,
          1,
          'sessions:tokensPerEpisode',
        ),
        makeObservation(
          'sessions:episode-tool-calls',
          'episode-tool-calls',
          'session-activity',
          evidence.toolCallsPerEpisode,
          1,
          'sessions:toolCallsPerEpisode',
        ),
      ].filter((observation): observation is PerformanceObservation => observation !== undefined)
      return { ok: true, observations }
    },
  }

  const workflows: PerformanceSource = {
    name: 'workflows',
    required: false,
    async read(query) {
      const reader = apis.workflowPhases
      if (reader === undefined) return unavailable('workflow phase evidence API is not configured')
      const records = await reader(query)
      if (records === undefined) return unavailable('workflow phase evidence is unavailable')
      return { ok: true, observations: records.map((record) => observationOfPhase(record, query)) }
    },
  }

  const reviews: PerformanceSource = {
    name: 'reviews',
    required: false,
    async read(query) {
      const reader = apis.reviewRecords
      if (reader === undefined) return unavailable('review evidence API is not configured')
      const records = await reader(query)
      if (records === undefined) return unavailable('review evidence is unavailable')
      const observations: PerformanceObservation[] = []
      for (const record of records) {
        const completedAt =
          record.completedAt === undefined ? undefined : Math.min(record.completedAt, query.to)
        const requestedAt = Math.max(record.requestedAt, query.from)
        if (completedAt !== undefined) {
          if (completedAt <= requestedAt) continue
        } else if (record.requestedAt < query.from || record.requestedAt >= query.to) {
          continue
        }
        if (record.requestedAt >= query.to) continue
        observations.push(
          reviewCompletionObservation({
            ...record,
            requestedAt,
            ...(completedAt === undefined ? {} : { completedAt }),
          }),
        )
      }
      return { ok: true, observations }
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
export async function readWorkflowPhaseRecords(
  query: EvidenceQuery,
): Promise<readonly WorkflowPhaseRecord[]> {
  const directory = join(query.root, '.dsh', 'workflows', 'events')
  let names: string[]
  try {
    names = await readdir(directory)
  } catch {
    return []
  }
  const records: WorkflowPhaseRecord[] = []
  for (const name of names.filter((entry) => /\.jsonl(?:\.1)?$/u.test(entry)).sort()) {
    let text: string
    try {
      text = await readFile(join(directory, name), 'utf8')
    } catch {
      continue
    }
    for (const line of text.split(/\r?\n/u)) {
      if (line.trim() === '') continue
      let parsed: unknown
      try {
        parsed = JSON.parse(line)
      } catch {
        continue
      }
      if (!isRecord(parsed) || parsed.kind !== 'agent/step-phases') continue
      if (!Array.isArray(parsed.phases)) continue
      const session =
        typeof parsed.session === 'string' && parsed.session !== '' ? parsed.session : name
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
  return records
}

async function reviewFiles(directory: string): Promise<string[]> {
  let entries
  try {
    entries = await readdir(directory, { withFileTypes: true })
  } catch {
    return []
  }
  const files: string[] = []
  for (const entry of entries.sort((left, right) => left.name.localeCompare(right.name))) {
    const full = join(directory, entry.name)
    if (entry.isDirectory()) files.push(...(await reviewFiles(full)))
    else if (entry.isFile() && entry.name.endsWith('.json')) files.push(full)
  }
  return files
}

/**
 * Read review records from the project's read-only Workflows records
 * (`.dsh/workflows/records/**`). Completion uses the recorded settle time, not
 * a publication time; an unfinished record contributes no duration.
 */
export async function readProjectReviewRecords(
  query: EvidenceQuery,
): Promise<readonly ReviewRecord[]> {
  const directory = join(query.root, '.dsh', 'workflows', 'records')
  const files = await reviewFiles(directory)
  const records: ReviewRecord[] = []
  for (const file of files) {
    let parsed: unknown
    try {
      parsed = JSON.parse(await readFile(file, 'utf8'))
    } catch {
      continue
    }
    if (!isRecord(parsed)) continue
    const requestedAt = timeValue(parsed.time ?? parsed.requestedAt ?? parsed.startedAt)
    if (requestedAt === undefined) continue
    const completedAt = timeValue(parsed.settledAt ?? parsed.completedAt ?? parsed.finishedAt)
    const publishedAt = timeValue(parsed.publishedAt)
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
    const raw = relative(directory, file).replaceAll('\\', '/')
    const runId =
      typeof parsed.runId === 'string' && parsed.runId !== ''
        ? parsed.runId
        : typeof parsed.session === 'string' && parsed.session !== ''
          ? parsed.session
          : `record:${raw}`
    records.push({
      id: `reviews:${definition}:${phase}`,
      component: 'workflows',
      mechanism: `${definition}-completion`,
      requestedAt,
      ...(completedAt === undefined ? {} : { completedAt }),
      ...(publishedAt === undefined ? {} : { publishedAt }),
      runId,
      refs: [`workflows:record:${raw}`],
    })
  }
  return records
}
