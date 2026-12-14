import type {
  EvidenceQuery,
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

function observationOfPhase(record: WorkflowPhaseRecord): PerformanceObservation {
  const completed =
    record.startedAt !== undefined &&
    record.completedAt !== undefined &&
    record.completedAt > record.startedAt
  const durations = completed ? [(record.completedAt as number) - (record.startedAt as number)] : []
  const coverage = record.coverage ?? (completed ? undefined : 0)
  return {
    id: record.id,
    component: record.component,
    lossClass: record.lossClass ?? 'workflow-phase',
    mechanism: record.mechanism,
    source: 'workflows',
    durations,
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
  const effectiveCoverage = coverage ?? (durations.length === 0 ? 0 : undefined)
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
      const episodes = evidence.episodes
      const base = {
        component: 'sessions',
        lossClass: 'session-activity',
        mechanism: 'episode-duration',
        source: 'sessions' as const,
        occurrences: evidence.durationMinutes.n,
        samples: evidence.sessions,
        coverage: evidence.coverage.coverage,
        refs: ['sessions:episodes', 'sessions:coverage', 'sessions:durationMinutes'],
      }
      return {
        ok: true,
        observations: [
          {
            ...base,
            id: 'sessions:episode-duration',
            durations: episodes.map((episode) => episode.durationMs),
          },
          {
            ...base,
            id: 'sessions:episode-active',
            mechanism: 'episode-active-duration',
            durations: episodes.map((episode) => episode.activeMs),
            refs: ['sessions:episodes', 'sessions:coverage', 'sessions:activeMinutes'],
          },
        ],
      }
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
      return { ok: true, observations: records.map(observationOfPhase) }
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
      return { ok: true, observations: records.map(reviewCompletionObservation) }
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
