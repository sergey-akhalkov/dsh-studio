import { statSync } from 'node:fs'
import { isAbsolute } from 'node:path'
import type { ToolDefinition, ToolRunContext } from '@deepseek-ai/dsh-tools'
import { samePath } from './checkout.js'
import { type BacklogConfig, parsePerformanceRrule } from './config.js'
import {
  type Baseline,
  type Candidate,
  type CandidateEvidence,
  type CandidateImpact,
  type ClaimKind,
  DAY_MS,
  type EngineeringTask,
  type EvidenceCoverageEntry,
  type EvidenceMissingEntry,
  type EvidenceQuery,
  type Factors,
  type FindingType,
  type InvestigationConfirmation,
  type MeasurementGap,
  type OwnerWait,
  PERFORMANCE_JOB,
  type Percentiles,
  type PerformanceEvidenceBundle,
  type PerformanceEvidenceFailure,
  type PerformanceEvidenceRequest,
  type PerformanceEvidenceResult,
  type PerformanceObservation,
  type PerformanceSource,
  type PerformanceWindowRecord,
  type Recurrence,
  type ResourceImpact,
  type ReviewRecord,
  SOURCE_NAMES,
  type SourceName,
  type SourceRead,
  type SourceStatus,
  SUBSTANTIVE_GAP_MS,
  type SupportedRange,
  WINDOW_LABELS,
  type WindowBounds,
  type WindowDerivation,
  type WindowLabel,
} from './performance-contract.js'
import {
  applyModeGates,
  register,
  selectBaseline,
  selectRankingMode,
} from './performance-ranking.js'
import { backlogTaskMarker, registryIdOf } from './schedule.js'

export * from './performance-contract.js'

/**
 * The read-only `performance_evidence` boundary: window derivation, the
 * four fixed selectors, project-scoped source adapters, critical-path
 * counterfactuals, the three separate impacts, and one bounded bundle. It
 * reads no owner profile, never writes a file, and never invents a zero for a
 * missing sample.
 */

const HOUR_MS = 3_600_000

const WINDOW_SPANS: Readonly<
  Record<WindowLabel, { readonly hours: number; readonly offsetHours: number }>
> = {
  current: { hours: 24, offsetHours: 0 },
  previous: { hours: 24, offsetHours: 24 },
  recent: { hours: 168, offsetHours: 0 },
  historical: { hours: 720, offsetHours: 0 },
}

/** One selectable half-open window around the occurrence instant. */
export function windowBounds(instant: number, label: WindowLabel): WindowBounds {
  const span = WINDOW_SPANS[label]
  const to = instant - span.offsetHours * HOUR_MS
  return { from: to - span.hours * HOUR_MS, to }
}

/** Parse the registry rrule into its first instant and supported DAILY step. */
export function recurrenceOf(rrule: string): Recurrence | undefined {
  return parsePerformanceRrule(rrule)
}
const AMBIGUOUS_REMEDY =
  'Reconcile the performance schedule with its journal: run `backlog_admin` action "sync", or run performance_window action "recover" to mark the missed periods, then retry'
const NOT_DUE_REMEDY =
  'Check the performance job recurrence rule: no recurrence has started at or before this run'

function isTerminal(record: PerformanceWindowRecord): boolean {
  return record.state === 'published' || record.state === 'quiet' || record.state === 'rejected'
}

function isCursor(record: PerformanceWindowRecord): boolean {
  return isTerminal(record) || record.state === 'discarded'
}

/**
 * Resolve `T` in the one deterministic order: resume an unfinished window,
 * then the next recurrence after the last completed or discarded one, then the
 * first run, then a replay; a missed period is refused instead of shifted.
 */
export function resolveWindowInstant(input: {
  readonly runStart: number
  readonly recurrence: Recurrence
  readonly records: readonly PerformanceWindowRecord[]
}): WindowDerivation {
  const records = [...input.records].sort((a, b) => a.instant - b.instant)
  for (const record of records) {
    if (!isCursor(record)) return { status: 'resume', instant: record.instant, record }
  }
  const step = input.recurrence.intervalMs
  if (step <= 0)
    return { status: 'not-due', instant: input.recurrence.first, remedy: NOT_DUE_REMEDY }
  const days = Math.floor((input.runStart - input.recurrence.first) / step)
  if (days < 0) {
    return { status: 'not-due', instant: input.recurrence.first, remedy: NOT_DUE_REMEDY }
  }
  const latest = input.recurrence.first + days * step
  // The newest boundary across active and previous schedule grids decides
  // whether a recurrence was missed; older grids remain valid history.
  const cursors = records.filter(isCursor)
  const last = cursors.at(-1)
  if (last === undefined) return { status: 'first', instant: latest }
  if (latest <= last.instant) {
    const terminal = records.filter(isTerminal).at(-1)
    const replayed = terminal ?? last
    return { status: 'replay', instant: replayed.instant, record: replayed }
  }
  const boundary =
    last.instant < input.recurrence.first ? input.recurrence.first - step : last.instant
  if (latest - boundary > step) {
    return { status: 'ambiguous', instant: latest, remedy: AMBIGUOUS_REMEDY }
  }
  return { status: 'next', instant: latest }
}

/**
 * Adapt one review record; the publication time is not completion, so an
 * unpublished or unfinished review contributes occurrences and no duration.
 */
export function reviewCompletionObservation(record: ReviewRecord): PerformanceObservation {
  const completed = record.completedAt !== undefined && record.completedAt > record.requestedAt
  return {
    id: record.id,
    component: record.component,
    lossClass: 'review-admission',
    mechanism: record.mechanism,
    source: 'reviews',
    unit: 'ms',
    durations: completed ? [record.completedAt - record.requestedAt] : [],
    ...(record.runId === undefined ? {} : { runId: record.runId }),
    ...(record.limitations === undefined ? {} : { limitations: record.limitations }),
    coverage: completed ? 1 : 0,
    refs: [
      ...(record.refs ?? []),
      'reviews:requested',
      ...(record.publishedAt === undefined ? [] : ['reviews:published']),
      ...(completed ? ['reviews:completed'] : []),
    ],
  }
}

/** The earliest finish of one operation graph, or undefined on a cycle or missing step. */
function pathMs(task: EngineeringTask, patch: ReadonlyMap<string, number>): number | undefined {
  const byId = new Map(task.operations.map((operation) => [operation.id, operation]))
  const finished = new Map<string, number | undefined>()
  const visiting = new Set<string>()
  const finish = (id: string): number | undefined => {
    if (finished.has(id)) return finished.get(id)
    if (visiting.has(id)) return undefined
    const operation = byId.get(id)
    if (operation === undefined) return undefined
    visiting.add(id)
    let start = 0
    let supported = true
    for (const dependency of operation.dependsOn) {
      const dependencyFinish = finish(dependency)
      if (dependencyFinish === undefined) {
        supported = false
        break
      }
      if (dependencyFinish > start) start = dependencyFinish
    }
    visiting.delete(id)
    if (!supported) {
      finished.set(id, undefined)
      return undefined
    }
    const done = start + (patch.get(id) ?? operation.durationMs)
    finished.set(id, done)
    return done
  }
  let critical: number | undefined = 0
  for (const operation of task.operations) {
    const done = finish(operation.id)
    if (done === undefined) return undefined
    critical = Math.max(critical ?? 0, done)
  }
  return critical
}

/** The observed critical-path duration of one engineering task. */
export function criticalPathMs(task: EngineeringTask): number | undefined {
  return pathMs(task, new Map())
}

/** The counterfactual result for one candidate against one task. */
export interface TaskRecovery {
  readonly supported: boolean
  readonly recoverableMs?: number
  readonly reason?: string
}

/**
 * Replace only the candidate's demonstrated work with its attainable baseline
 * and recompute dependent boundaries. An unsupported dependency or baseline
 * yields no saving instead of a guess.
 */
export function taskRecoverableMs(task: EngineeringTask, candidateId: string): TaskRecovery {
  const candidateSteps = task.operations.filter(
    (operation) => operation.candidateId === candidateId,
  )
  if (candidateSteps.length === 0) return { supported: false, reason: 'candidate-not-in-task' }
  const observed = criticalPathMs(task)
  if (observed === undefined) return { supported: false, reason: 'dependency-graph-unsupported' }
  const patch = new Map<string, number>()
  for (const step of candidateSteps) {
    if (step.baselineMs === undefined || step.baselineMs < 0 || step.baselineMs > step.durationMs) {
      return { supported: false, reason: 'baseline-not-attainable' }
    }
    patch.set(step.id, step.baselineMs)
  }
  const optimized = pathMs(task, patch)
  if (optimized === undefined) return { supported: false, reason: 'dependency-graph-unsupported' }
  return { supported: true, recoverableMs: Math.max(0, observed - optimized) }
}

/** Total duration of the merged union of half-open intervals. */
export function unionDuration(
  intervals: readonly { readonly from: number; readonly to: number }[],
): number {
  const sorted = intervals
    .filter((interval) => interval.to > interval.from)
    .sort((a, b) => a.from - b.from)
  let total = 0
  let current: { from: number; to: number } | undefined
  for (const interval of sorted) {
    if (current === undefined) {
      current = { from: interval.from, to: interval.to }
      continue
    }
    if (interval.from <= current.to) {
      if (interval.to > current.to) current.to = interval.to
      continue
    }
    total += current.to - current.from
    current = { from: interval.from, to: interval.to }
  }
  if (current !== undefined) total += current.to - current.from
  return total
}

/**
 * The owner-wait savings over the merged unions: the lower bound trims the
 * least supported recoverable part, the upper bound the most.
 */
export function ownerImpactRange(waits: readonly OwnerWait[]): SupportedRange | undefined {
  const usable = waits.filter((wait) => wait.ownerDecision !== true)
  if (usable.length === 0) return undefined
  const observed = unionDuration(usable)
  const trim = (wait: OwnerWait, cut: number) => ({
    from: wait.from,
    to: Math.max(wait.from, wait.to - cut),
  })
  const least = unionDuration(usable.map((wait) => trim(wait, wait.lowerMs ?? wait.recoverableMs)))
  const most = unionDuration(usable.map((wait) => trim(wait, wait.upperMs ?? wait.recoverableMs)))
  return { lowerMs: Math.max(0, observed - least), upperMs: Math.max(0, observed - most) }
}

/** Native-unit resource savings; a measured increase stays negative. */
export function resourceSavings(
  resources: readonly ResourceImpact[],
): readonly { readonly unit: string; readonly saving: number }[] {
  return resources.map((resource) => ({
    unit: resource.unit,
    saving: resource.observed - resource.optimized,
  }))
}

/** The supported lower and upper bounds of one duration distribution. */
export function percentilesOf(durations: readonly number[]): Percentiles | undefined {
  if (durations.length === 0) return undefined
  const sorted = [...durations].sort((a, b) => a - b)
  const at = (percent: number): number => {
    const index = Math.min(
      sorted.length - 1,
      Math.max(0, Math.ceil((percent / 100) * sorted.length) - 1),
    )
    return sorted[index] ?? 0
  }
  return { p50: at(50), p90: at(90), p95: at(95) }
}

function unique<T extends string>(values: readonly T[]): T[] {
  return [...new Set(values)]
}

interface MergedObservation {
  readonly first: PerformanceObservation
  readonly sources: readonly SourceName[]
  readonly durations: number[]
  readonly percentiles?: Percentiles
  readonly occurrences: number
  readonly samples: number
  readonly baselineSamples?: number
  readonly tasks: readonly string[]
  readonly ownerWaits: readonly OwnerWait[]
  readonly taskGraphs: readonly EngineeringTask[]
  readonly baselines: readonly Baseline[]
  readonly resources: readonly ResourceImpact[]
  readonly factors: Factors
  readonly coverage?: number
  readonly refs: readonly string[]
  readonly verification?: string
  readonly sharedMechanisms: readonly string[]
  readonly ownerImpact?: PerformanceObservation['ownerImpact']
  readonly gap?: MeasurementGap
  readonly claim: ClaimKind
  readonly conflictConfirmed: boolean
  readonly conflictEstimated: boolean
  readonly interval?: string
  readonly acceptance?: readonly string[]
  readonly intervalConflict: boolean
  readonly acceptanceConflict: boolean
}

/** Order-independent range intersection with an explicit conflict state. */
function intersectRange(
  a: SupportedRange | undefined,
  b: SupportedRange | undefined,
  conflicted: boolean,
): { readonly range?: SupportedRange; readonly conflict: boolean } {
  if (conflicted) return { conflict: true }
  if (b === undefined) return { ...(a === undefined ? {} : { range: a }), conflict: false }
  if (a === undefined) return { range: b, conflict: false }
  const lowerMs = Math.max(a.lowerMs, b.lowerMs)
  const upperMs = Math.min(a.upperMs, b.upperMs)
  return upperMs >= lowerMs ? { range: { lowerMs, upperMs }, conflict: false } : { conflict: true }
}

const CLAIM_PRECEDENCE: readonly ClaimKind[] = ['direct', 'comparative', 'statistical']

function mergeObservations(group: readonly PerformanceObservation[]): MergedObservation {
  const first = group[0]
  if (first === undefined) throw new Error('performance evidence: an empty observation group')
  const durations: number[] = []
  const tasks: string[] = []
  const ownerWaits: OwnerWait[] = []
  const taskGraphs = new Map<string, EngineeringTask>()
  const baselines: Baseline[] = []
  const resources: ResourceImpact[] = []
  const refs: string[] = []
  const sharedMechanisms: string[] = []
  const sources: SourceName[] = []
  const factors: Record<string, { score: 0 | 1 | 2 | 3; evidence: string }> = {}
  const runIds = new Set<string>()
  let fallbackSamples = 0
  let occurrences = 0
  let percentiles: Percentiles | undefined
  let coverage: number | undefined
  let verification: string | undefined
  let gap: MeasurementGap | undefined
  let confirmed: SupportedRange | undefined
  let estimated: SupportedRange | undefined
  let conflictConfirmed = false
  let conflictEstimated = false
  let claim: ClaimKind = 'direct'
  let interval: string | undefined
  let acceptance: readonly string[] | undefined
  let intervalConflict = false
  let acceptanceConflict = false
  for (const observation of group) {
    if (observation.interval !== undefined) {
      const normalized = observation.interval.trim().toLowerCase()
      if (interval === undefined) interval = observation.interval
      else if (interval.trim().toLowerCase() !== normalized) intervalConflict = true
    }
    if (observation.acceptance !== undefined) {
      const normalized = JSON.stringify(observation.acceptance.map((value) => value.trim()).sort())
      if (acceptance === undefined) acceptance = observation.acceptance
      else if (JSON.stringify(acceptance.map((value) => value.trim()).sort()) !== normalized) {
        acceptanceConflict = true
      }
    }
    sources.push(observation.source)
    durations.push(...observation.durations)
    if (percentiles === undefined && observation.percentiles !== undefined) {
      percentiles = observation.percentiles
    }
    occurrences += observation.occurrences ?? observation.durations.length
    // Only an execution with a measured duration is a direct sample; an
    // unfinished or published-only event still counts as an occurrence.
    const measured = observation.durations.some(
      (duration) => Number.isFinite(duration) && duration > 0,
    )
    if (observation.runId !== undefined) {
      if (measured) runIds.add(observation.runId)
    } else if (measured) {
      fallbackSamples += observation.samples ?? 1
    }
    const observationClaim = observation.claim ?? 'direct'
    if (CLAIM_PRECEDENCE.indexOf(observationClaim) > CLAIM_PRECEDENCE.indexOf(claim)) {
      claim = observationClaim
    }
    tasks.push(...(observation.tasks ?? []))
    ownerWaits.push(...(observation.ownerWaits ?? []))
    for (const graph of observation.taskGraphs ?? []) {
      if (!taskGraphs.has(graph.id)) taskGraphs.set(graph.id, graph)
    }
    if (observation.baseline !== undefined) {
      baselines.push({
        ...observation.baseline,
        ...(observation.baseline.samples === undefined && observation.baselineSamples !== undefined
          ? { samples: observation.baselineSamples }
          : {}),
      })
    }
    resources.push(...(observation.resources ?? []))
    refs.push(...(observation.refs ?? []))
    sharedMechanisms.push(...(observation.sharedMechanisms ?? []))
    for (const [name, factor] of Object.entries(observation.factors ?? {})) {
      if (factor !== undefined && factors[name] === undefined) factors[name] = factor
    }
    if (observation.coverage !== undefined) {
      coverage = Math.min(coverage ?? 1, observation.coverage)
    }
    if (observation.verification !== undefined) verification ??= observation.verification
    if (observation.gap !== undefined) gap ??= observation.gap
    const nextConfirmed = intersectRange(
      confirmed,
      observation.ownerImpact?.confirmed,
      conflictConfirmed,
    )
    conflictConfirmed = nextConfirmed.conflict
    confirmed = nextConfirmed.range
    const nextEstimated = intersectRange(
      estimated,
      observation.ownerImpact?.estimated,
      conflictEstimated,
    )
    conflictEstimated = nextEstimated.conflict
    estimated = nextEstimated.range
  }
  const grouped = new Map<string, ResourceImpact>()
  for (const resource of resources) {
    const existing = grouped.get(resource.unit)
    grouped.set(
      resource.unit,
      existing === undefined
        ? { ...resource }
        : {
            unit: resource.unit,
            observed: existing.observed + resource.observed,
            optimized: existing.optimized + resource.optimized,
          },
    )
  }
  const samples = runIds.size + fallbackSamples
  return {
    first,
    sources: unique(sources),
    durations,
    ...(percentiles === undefined ? {} : { percentiles }),
    occurrences,
    samples,
    tasks: unique(tasks),
    ownerWaits,
    taskGraphs: [...taskGraphs.values()],
    baselines,
    resources: [...grouped.values()],
    factors: factors as Factors,
    ...(coverage === undefined ? {} : { coverage }),
    refs: unique(refs),
    ...(verification === undefined ? {} : { verification }),
    sharedMechanisms: unique(sharedMechanisms),
    ...(confirmed === undefined && estimated === undefined
      ? {}
      : {
          ownerImpact: {
            ...(confirmed === undefined ? {} : { confirmed }),
            ...(estimated === undefined ? {} : { estimated }),
          },
        }),
    ...(gap === undefined ? {} : { gap }),
    claim,
    conflictConfirmed,
    conflictEstimated,
    ...(interval === undefined ? {} : { interval }),
    ...(acceptance === undefined ? {} : { acceptance }),
    intervalConflict,
    acceptanceConflict,
  }
}

function engineeringOf(
  taskGraphs: readonly EngineeringTask[],
  candidateId: string,
): { readonly engineeringMs?: number; readonly unknown: readonly string[] } {
  const unknown: string[] = []
  let total = 0
  for (const task of taskGraphs) {
    const recovery = taskRecoverableMs(task, candidateId)
    if (!recovery.supported) {
      unknown.push(`task:${task.id}:${recovery.reason ?? 'unsupported'}`)
      continue
    }
    total += recovery.recoverableMs ?? 0
  }
  if (taskGraphs.length === 0 || unknown.length === taskGraphs.length) {
    return { unknown }
  }
  return { engineeringMs: total, unknown }
}

function scaledRange(
  range: SupportedRange | undefined,
  factor: number,
): SupportedRange | undefined {
  return range === undefined
    ? undefined
    : { lowerMs: range.lowerMs * factor, upperMs: range.upperMs * factor }
}

/** One merged candidate with its impacts expressed per day of the window. */
function candidateOf(merged: MergedObservation, windowDays: number): Candidate {
  const { first } = merged
  const perDay = 1 / windowDays
  let baseline = selectBaseline(merged.baselines)
  const percentiles = merged.percentiles ?? percentilesOf(merged.durations)
  const unit = first.unit ?? 'ms'
  if (unit !== 'ms' && percentiles !== undefined) {
    // Resource units are kept separate from latency ranking: tokens and calls
    // never become millisecond exposure or a latency winner.
    return {
      id: first.id,
      type: 'optimization',
      component: first.component,
      lossClass: first.lossClass,
      mechanism: first.mechanism,
      unit,
      claim: merged.claim,
      occurrences: merged.occurrences,
      samples: merged.samples,
      tasks: merged.tasks,
      sources: merged.sources,
      impact: {
        resources: [{ unit, observed: percentiles.p50, optimized: percentiles.p50 }],
        unknown: [`optimized-resource-unknown:${unit}`],
      },
      factors: merged.factors,
      ...(merged.coverage === undefined ? {} : { coverage: merged.coverage }),
      refs: [...merged.refs, `resource:${unit}`],
      ...(merged.sharedMechanisms.length === 0
        ? {}
        : { sharedMechanisms: merged.sharedMechanisms }),
      ...(merged.interval === undefined ? {} : { interval: merged.interval }),
      ...(merged.acceptance === undefined ? {} : { acceptance: merged.acceptance }),
    }
  }
  const engineering = engineeringOf(merged.taskGraphs, first.id)
  const taskById = new Map(merged.taskGraphs.map((task) => [task.id, task] as const))
  const boundedWaits = (
    basis: 'confirmed' | 'estimated',
  ): { readonly waits: OwnerWait[]; readonly unknown: string[] } => {
    const waits: OwnerWait[] = []
    const unknown: string[] = []
    for (const wait of merged.ownerWaits) {
      if (wait.basis !== basis || wait.ownerDecision === true) continue
      if (wait.taskId === undefined) {
        const marker = `owner-wait-unlinked:${basis}`
        if (!unknown.includes(marker)) unknown.push(marker)
        continue
      }
      const task = taskById.get(wait.taskId)
      if (task === undefined) {
        const marker = `owner-wait-task-unresolved:${basis}`
        if (!unknown.includes(marker)) unknown.push(marker)
        continue
      }
      const recovery = taskRecoverableMs(task, first.id)
      if (!recovery.supported) {
        const marker = `owner-wait-unproven:${basis}`
        if (!unknown.includes(marker)) unknown.push(marker)
        continue
      }
      // Bind this wait to its own task's proven critical-path reduction before
      // overlapping intervals are unioned.
      const reduction = Math.max(0, recovery.recoverableMs ?? 0)
      waits.push({
        ...wait,
        recoverableMs: Math.min(wait.recoverableMs, reduction),
        lowerMs: Math.min(wait.lowerMs ?? wait.recoverableMs, reduction),
        upperMs: Math.min(wait.upperMs ?? wait.recoverableMs, reduction),
      })
    }
    return { waits, unknown }
  }
  const confirmedWaits = boundedWaits('confirmed')
  const estimatedWaits = boundedWaits('estimated')
  const observedConfirmed = ownerImpactRange(confirmedWaits.waits)
  const observedEstimated = ownerImpactRange(estimatedWaits.waits)
  // Measured excess over the fastest attained comparable run is recorded as a
  // baseline signal. It never proves an optimization by itself: dependencies,
  // mechanism confidence, critical-path impact and verification still need
  // their own evidence before a candidate can become verified.
  const rawOnly =
    merged.baselines.length === 0 &&
    merged.ownerWaits.length === 0 &&
    merged.taskGraphs.length === 0 &&
    merged.gap === undefined &&
    merged.ownerImpact === undefined &&
    Object.keys(merged.factors).length === 0
  const factors = merged.factors
  const verification = merged.verification
  const coverage = merged.coverage
  const positiveDurations = merged.durations.filter(
    (duration) => Number.isFinite(duration) && duration > 0,
  )
  if (rawOnly && percentiles !== undefined) {
    const fastest = Math.min(...positiveDurations)
    if (
      positiveDurations.length >= 2 &&
      merged.samples >= 3 &&
      Number.isFinite(fastest) &&
      fastest < percentiles.p50
    ) {
      baseline = {
        durationMs: fastest,
        source: 'comparable',
        attainable: true,
        samples: merged.samples,
        conditions: ['observed comparable execution in the same window'],
      }
    }
  }
  const rawConfirmed = merged.conflictConfirmed
    ? undefined
    : scaledRange(observedConfirmed ?? merged.ownerImpact?.confirmed, perDay)
  const estimatedRange = merged.conflictEstimated
    ? undefined
    : scaledRange(observedEstimated ?? merged.ownerImpact?.estimated, perDay)
  // A waiting estimate cannot exceed the proven reduction in time to the result.
  const engineeringPerDay =
    engineering.engineeringMs === undefined ? undefined : engineering.engineeringMs * perDay
  const boundedByCriticalPath = (range: SupportedRange | undefined) =>
    range === undefined || engineeringPerDay === undefined
      ? range
      : {
          lowerMs: Math.min(range.lowerMs, engineeringPerDay),
          upperMs: Math.min(range.upperMs, engineeringPerDay),
        }
  // Confirmed waiting must be tied to the result and cannot exceed the proven
  // critical-path reduction any more than an estimate can.
  const confirmed = boundedByCriticalPath(rawConfirmed)
  const estimated = boundedByCriticalPath(estimatedRange)
  const unknown = [
    ...engineering.unknown,
    ...confirmedWaits.unknown,
    ...estimatedWaits.unknown,
    ...(merged.conflictConfirmed ? ['owner-impact-conflict:confirmed'] : []),
    ...(merged.conflictEstimated ? ['owner-impact-conflict:estimated'] : []),
    ...(merged.intervalConflict ? ['interval-conflict'] : []),
    ...(merged.acceptanceConflict ? ['acceptance-conflict'] : []),
  ]
  const impact: CandidateImpact = {
    ...(confirmed === undefined ? {} : { confirmed }),
    ...(estimated === undefined ? {} : { estimated }),
    ...(engineering.engineeringMs === undefined
      ? {}
      : { engineeringMs: engineering.engineeringMs * perDay }),
    ...(merged.resources.length === 0
      ? {}
      : {
          resources: merged.resources.map((resource) => ({
            ...resource,
            saving: resource.observed - resource.optimized,
          })),
        }),
    ...(unknown.length === 0 ? {} : { unknown }),
  }
  const measuredExcessMs =
    percentiles === undefined || baseline === undefined
      ? undefined
      : percentiles.p50 - baseline.durationMs
  const measuredSum = positiveDurations.reduce((sum, duration) => sum + duration, 0)
  const gap: MeasurementGap | undefined =
    merged.gap === undefined
      ? undefined
      : {
          ...merged.gap,
          ...(measuredSum > 0 ? { exposureMs: measuredSum, knownDurationsMs: measuredSum } : {}),
        }
  const type: FindingType = gap === undefined ? 'optimization' : 'measurement-gap'
  return {
    id: first.id,
    type,
    component: first.component,
    lossClass: first.lossClass,
    mechanism: first.mechanism,
    unit,
    claim: merged.claim,
    occurrences: merged.occurrences,
    samples: merged.samples,
    ...(baseline?.samples === undefined ? {} : { baselineSamples: baseline.samples }),
    tasks: merged.tasks,
    sources: merged.sources,
    ...(percentiles === undefined ? {} : { percentiles }),
    ...(measuredExcessMs === undefined ? {} : { measuredExcessMs }),
    ...(baseline === undefined ? {} : { baseline }),
    impact,
    factors,
    ...(coverage === undefined ? {} : { coverage }),
    refs: merged.refs,
    ...(verification === undefined ? {} : { verification }),
    ...(merged.sharedMechanisms.length === 0 ? {} : { sharedMechanisms: merged.sharedMechanisms }),
    ...(merged.interval === undefined ? {} : { interval: merged.interval }),
    ...(merged.acceptance === undefined ? {} : { acceptance: merged.acceptance }),
    ...(gap === undefined ? {} : { gap }),
  }
}

/** Everything the collector needs; the tool wrapper supplies it from the Host seams. */
export interface PerformanceEvidenceDeps {
  readonly boundRoot: string
  readonly automationCheckout: string
  readonly config: BacklogConfig
  readonly callerPrompt: string
  readonly callerSessionId?: string
  readonly now: number
  /** Session start time for window derivation; defaults to now. */
  readonly runStart?: number
  readonly records?: readonly PerformanceWindowRecord[]
  readonly loadRecords?: () => Promise<readonly PerformanceWindowRecord[]>
  readonly sources: readonly PerformanceSource[]
  /** Confirmed investigation evidence for measured candidates (never a prebuilt candidate). */
  readonly confirmations?: readonly InvestigationConfirmation[]
  readonly researchExclusions?: readonly string[]
  readonly loadResearchExclusions?: () => Promise<readonly string[]>
  readonly maxBytes?: number
  readonly isDirectory?: (path: string) => boolean
}

/** Clip an owner-wait interval and its tail-recoverable part to the window. */
function clipOwnerWait(wait: OwnerWait, bounds: WindowBounds): OwnerWait | undefined {
  const from = Math.max(wait.from, bounds.from)
  const to = Math.min(wait.to, bounds.to)
  if (to <= from) return undefined
  const clipLength = to - from
  const cutFromEnd = Math.max(0, wait.to - bounds.to)
  const clipRecoverable = (ms: number): number =>
    Math.max(0, Math.min(clipLength, ms - Math.min(ms, cutFromEnd)))
  const recoverableMs = clipRecoverable(wait.recoverableMs)
  return {
    ...wait,
    from,
    to,
    recoverableMs,
    ...(wait.lowerMs === undefined ? {} : { lowerMs: clipRecoverable(wait.lowerMs) }),
    ...(wait.upperMs === undefined ? {} : { upperMs: clipRecoverable(wait.upperMs) }),
  }
}

/** Clip observation intervals to the observation window before aggregation. */
function clipObservation(
  observation: PerformanceObservation,
  bounds: WindowBounds,
): PerformanceObservation {
  if (observation.ownerWaits === undefined) return observation
  return {
    ...observation,
    ownerWaits: observation.ownerWaits.flatMap((wait) => {
      const clipped = clipOwnerWait(wait, bounds)
      return clipped === undefined ? [] : [clipped]
    }),
  }
}

const DEFAULT_MAX_BYTES = 64 * 1024
/** Minimum observed cost before a raw observation may become a measurement-gap candidate. */
export const MIN_SUBSTANTIVE_GAP_MS = SUBSTANTIVE_GAP_MS

function isWindowLabel(value: string): value is WindowLabel {
  return (WINDOW_LABELS as readonly string[]).includes(value)
}

function isDirectory(path: string): boolean {
  try {
    return statSync(path).isDirectory()
  } catch {
    return false
  }
}

function failure(reason: string, remedy: string): PerformanceEvidenceFailure {
  return { ok: false, reason, remedy }
}

/** The one serialization used for both the response size check and the model-facing text. */
export function renderPerformanceEvidence(value: unknown): string {
  return JSON.stringify(value)
}

function evidenceBytes(value: unknown): number {
  return Buffer.byteLength(renderPerformanceEvidence(value), 'utf8')
}

/**
 * Collect one bounded evidence bundle for one derived window. Validation runs
 * before any source read; a failed required source returns one remedy and no
 * partial measurements.
 */
export async function collectPerformanceEvidence(
  request: PerformanceEvidenceRequest,
  deps: PerformanceEvidenceDeps,
): Promise<PerformanceEvidenceResult> {
  const label = request.window ?? 'current'
  if (!isWindowLabel(label)) {
    return failure(
      'unsupported-window',
      `Use one of the window selectors: ${WINDOW_LABELS.join(', ')}`,
    )
  }
  const providedRoot = request.root
  if (providedRoot !== undefined && !isAbsolute(providedRoot)) {
    return failure('root', 'Pass the absolute path of the bound main project as "root"')
  }
  const root = providedRoot === undefined ? deps.boundRoot : providedRoot
  if (!samePath(root, deps.boundRoot)) {
    return failure(
      'unrelated-root',
      'Use the main project bound to the performance job; another checkout is not its evidence source',
    )
  }
  if (!(deps.isDirectory ?? isDirectory)(root)) {
    return failure('unreadable-root', 'Restore the bound main project checkout and retry')
  }
  const expectedMarker = backlogTaskMarker(
    PERFORMANCE_JOB,
    deps.automationCheckout,
    registryIdOf(deps.boundRoot),
  )
  if (!deps.callerPrompt.includes(expectedMarker)) {
    return failure(
      'caller',
      'Run this tool from the scheduled performance-tuning session in its automation checkout; an unbound session reads no project evidence',
    )
  }
  const job = deps.config.jobs.find((entry) => entry.id === PERFORMANCE_JOB)
  if (job === undefined || !job.enabled) {
    return failure(
      'disabled',
      `Enable the "${PERFORMANCE_JOB}" job in .dsh/backlog.json and run backlog_admin action "bootstrap"`,
    )
  }
  const recurrence = recurrenceOf(job.rrule)
  if (recurrence === undefined) {
    return failure('recurrence', 'Use a daily UTC recurrence rule for the performance job')
  }
  let records: readonly PerformanceWindowRecord[]
  try {
    records = deps.loadRecords ? await deps.loadRecords() : (deps.records ?? [])
  } catch {
    return failure(
      'window-journal',
      'The performance window journal could not be read; inspect .dsh/backlog/performance/ in the automation checkout and retry',
    )
  }
  const derivation = resolveWindowInstant({
    runStart: deps.runStart ?? deps.now,
    recurrence,
    records,
  })
  if (derivation.status === 'ambiguous' || derivation.status === 'not-due') {
    return failure(`window-${derivation.status}`, derivation.remedy ?? NOT_DUE_REMEDY)
  }
  let researchExclusions: readonly string[]
  try {
    researchExclusions = deps.loadResearchExclusions
      ? await deps.loadResearchExclusions()
      : (deps.researchExclusions ?? [])
  } catch {
    return failure(
      'research-exclusions',
      'The research exclusion list could not be read; retry after restoring the read-only exclusion source',
    )
  }
  const bounds = windowBounds(derivation.instant, label)
  const windowDays = (bounds.to - bounds.from) / DAY_MS
  const exclude = unique([
    ...(request.exclude ?? []),
    ...researchExclusions,
    ...(deps.callerSessionId === undefined ? [] : [deps.callerSessionId]),
  ])
  const query: EvidenceQuery = {
    root: deps.boundRoot,
    from: bounds.from,
    to: bounds.to,
    exclude,
  }
  const configured = new Map(deps.sources.map((source) => [source.name, source]))
  const sources: SourceStatus[] = []
  const coverage: EvidenceCoverageEntry[] = []
  const missing: EvidenceMissingEntry[] = []
  const readSources = async (
    evidenceQuery: EvidenceQuery,
  ): Promise<
    | { readonly ok: true; readonly observations: readonly PerformanceObservation[] }
    | PerformanceEvidenceFailure
  > => {
    const observations: PerformanceObservation[] = []
    for (const name of SOURCE_NAMES) {
      const source = configured.get(name)
      if (source === undefined) {
        if (name === 'sessions') {
          return failure(
            'required-source',
            'Configure the project session source for the performance evidence tool',
          )
        }
        sources.push({
          source: name,
          status: 'unavailable',
          observations: 0,
          reason: 'source not configured',
        })
        coverage.push({ area: name, covered: false, note: 'source not configured' })
        missing.push({
          area: name,
          reason: 'source not configured; its measurements remain unknown',
        })
        continue
      }
      let read: SourceRead
      try {
        read = await source.read(evidenceQuery)
      } catch (error) {
        read = { ok: false, reason: error instanceof Error ? error.message : String(error) }
      }
      if (!read.ok) {
        if (name === 'sessions' || source.required) {
          return failure(
            'required-source',
            read.remedy ??
              `Restore the required "${name}" source and retry; the bundle is never built from a failed required source`,
          )
        }
        sources.push({ source: name, status: 'unavailable', observations: 0, reason: read.reason })
        coverage.push({ area: name, covered: false, note: read.reason })
        missing.push({ area: name, reason: read.reason })
        continue
      }
      const limitations = unique([
        ...(read.limitations ?? []),
        ...read.observations.flatMap((observation) => observation.limitations ?? []),
      ])
      sources.push({ source: name, status: 'read', observations: read.observations.length })
      coverage.push({
        area: name,
        covered: true,
        ...(limitations.length === 0 ? {} : { note: limitations.join('; ').slice(0, 400) }),
      })
      for (const diagnostic of read.diagnostics ?? []) {
        coverage.push({ area: diagnostic.area, covered: false, note: diagnostic.reason })
        missing.push({
          area: diagnostic.area,
          reason: diagnostic.reason.slice(0, 300),
        })
      }
      observations.push(...read.observations)
    }
    return { ok: true, observations }
  }
  const primary = await readSources(query)
  if (!primary.ok) return primary
  const grouped = new Map<string, PerformanceObservation[]>()
  for (const rawObservation of primary.observations) {
    const observation = clipObservation(rawObservation, bounds)
    const group = grouped.get(observation.id)
    if (group === undefined) grouped.set(observation.id, [observation])
    else group.push(observation)
  }
  // The current daily ranking keeps today's frequency and impact while taking
  // independent direct repeatability samples from the seven-day window.
  const repeatGroups = new Map<string, readonly PerformanceObservation[]>()
  if (label === 'current') {
    const recent = windowBounds(derivation.instant, 'recent')
    const savedSources = [...sources]
    const savedCoverage = [...coverage]
    const savedMissing = [...missing]
    sources.length = 0
    coverage.length = 0
    missing.length = 0
    const repeat = await readSources({ ...query, from: recent.from, to: recent.to })
    sources.length = 0
    coverage.length = 0
    missing.length = 0
    sources.push(...savedSources)
    coverage.push(...savedCoverage)
    missing.push(...savedMissing)
    if (repeat.ok) {
      const repeated = new Map<string, PerformanceObservation[]>()
      for (const observation of repeat.observations) {
        const group = repeated.get(observation.id)
        if (group === undefined) repeated.set(observation.id, [observation])
        else group.push(observation)
      }
      for (const [id, group] of repeated) repeatGroups.set(id, group)
    }
  }
  const comparableBaseline = (left: Baseline | undefined, right: Baseline | undefined): boolean => {
    if (left === undefined || right === undefined) return left === right
    return (
      left.source === right.source &&
      left.durationMs === right.durationMs &&
      left.attainable === right.attainable &&
      JSON.stringify(left.conditions ?? []) === JSON.stringify(right.conditions ?? [])
    )
  }
  const confirmationsById = new Map(
    (deps.confirmations ?? []).map(
      (confirmation) => [confirmation.candidateId, confirmation] as const,
    ),
  )
  for (const confirmation of deps.confirmations ?? []) {
    if (grouped.has(confirmation.candidateId)) continue
    missing.push({
      area: `confirmation:${confirmation.candidateId}`,
      reason: 'investigation confirmation did not match any measured source observation',
    })
    coverage.push({
      area: `confirmation:${confirmation.candidateId}`,
      covered: false,
      note: 'investigation confirmation did not match any measured source observation',
    })
  }
  const candidates = [...grouped.entries()]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([id, group]) => {
      const confirmation = confirmationsById.get(id)
      const firstObservation = group[0]
      const confirmationObservation =
        confirmation === undefined || firstObservation === undefined
          ? undefined
          : {
              id: firstObservation.id,
              component: firstObservation.component,
              lossClass: firstObservation.lossClass,
              mechanism: firstObservation.mechanism,
              source: firstObservation.source,
              unit: firstObservation.unit,
              durations: [],
              occurrences: 0,
              samples: 0,
              ...(confirmation.claim === undefined ? {} : { claim: confirmation.claim }),
              ...(confirmation.baseline === undefined ? {} : { baseline: confirmation.baseline }),
              ...(confirmation.baselineSamples === undefined
                ? {}
                : { baselineSamples: confirmation.baselineSamples }),
              ...(confirmation.ownerWaits === undefined
                ? {}
                : { ownerWaits: confirmation.ownerWaits }),
              ...(confirmation.taskGraphs === undefined
                ? {}
                : { taskGraphs: confirmation.taskGraphs }),
              ...(confirmation.factors === undefined ? {} : { factors: confirmation.factors }),
              ...(confirmation.verification === undefined
                ? {}
                : { verification: confirmation.verification }),
              ...(confirmation.coverage === undefined ? {} : { coverage: confirmation.coverage }),
              ...(confirmation.tasks === undefined ? {} : { tasks: confirmation.tasks }),
              ...(confirmation.interval === undefined ? {} : { interval: confirmation.interval }),
              ...(confirmation.acceptance === undefined
                ? {}
                : { acceptance: confirmation.acceptance }),
              ...(confirmation.resources === undefined
                ? {}
                : { resources: confirmation.resources }),
              ...(confirmation.gap === undefined
                ? {}
                : { gap: { ...confirmation.gap, exposureMs: 0, knownDurationsMs: 0 } }),
              refs: [`investigation:${id}`],
            }
      const clippedConfirmation =
        confirmationObservation === undefined
          ? undefined
          : clipObservation(confirmationObservation, bounds)
      const computed = candidateOf(
        mergeObservations(
          clippedConfirmation === undefined ? group : [...group, clippedConfirmation],
        ),
        windowDays,
      )
      const candidate =
        confirmation === undefined
          ? computed
          : {
              ...computed,
              ...(confirmation.interval === undefined ? {} : { interval: confirmation.interval }),
              ...(confirmation.acceptance === undefined
                ? {}
                : { acceptance: confirmation.acceptance }),
            }
      if (candidate.claim !== 'direct') return candidate
      const repeated = repeatGroups.get(id) ?? []
      const confirmedBaseline = confirmation?.baseline ?? clippedConfirmation?.baseline
      const comparable = repeated.filter((observation) => {
        if ((observation.claim ?? 'direct') !== 'direct') return false
        if (comparableBaseline(observation.baseline, candidate.baseline)) return true
        return (
          confirmedBaseline !== undefined &&
          observation.baseline === undefined &&
          comparableBaseline(candidate.baseline, confirmedBaseline)
        )
      })
      if (comparable.length === 0) return candidate
      return { ...candidate, samples: mergeObservations(comparable).samples }
    })
  const entries = new Map(register(candidates).map((entry) => [entry.candidate.id, entry] as const))
  const mode = selectRankingMode([...entries.values()])
  const gated = new Map(
    applyModeGates([...entries.values()], mode).map(
      (entry) => [entry.candidate.id, entry] as const,
    ),
  )
  const enriched: CandidateEvidence[] = candidates.map((candidate) => {
    const entry = gated.get(candidate.id)
    return { ...candidate, level: entry?.level ?? 'signal', gate: entry?.gate ?? [] }
  })
  const baseCoverage = [...coverage]
  const baseMissing = [...missing]
  const bundleWith = (
    keptCandidates: readonly CandidateEvidence[],
    omitted: number,
  ): PerformanceEvidenceBundle => {
    const bundleCoverage = [...baseCoverage]
    const bundleMissing = [
      ...baseMissing,
      ...keptCandidates.flatMap((candidate) =>
        candidate.percentiles === undefined
          ? [{ area: `percentiles:${candidate.id}`, reason: 'no usable sample' }]
          : [],
      ),
    ]
    if (omitted > 0) {
      bundleCoverage.push({
        area: 'candidate-bundle',
        covered: false,
        note: `${String(omitted)} candidate(s) omitted at the response size cap`,
      })
      bundleMissing.push({
        area: 'candidate-bundle',
        reason: `${String(omitted)} candidate(s) omitted at the response size cap`,
      })
    }
    return {
      ok: true,
      window: { from: bounds.from, to: bounds.to, label },
      occurrence: { instant: derivation.instant, status: derivation.status },
      mode,
      candidates: keptCandidates,
      sources,
      coverage: bundleCoverage,
      missing: bundleMissing,
      ...(omitted === 0 ? {} : { omitted: { candidates: omitted } }),
    }
  }
  const maxBytes = deps.maxBytes ?? DEFAULT_MAX_BYTES
  let kept: CandidateEvidence[] = []
  for (let index = 0; index < enriched.length; index += 1) {
    const candidate = enriched[index]
    if (candidate === undefined) continue
    const trial = [...kept, candidate]
    const trialBundle = bundleWith(trial, enriched.length - trial.length)
    if (evidenceBytes(trialBundle) <= maxBytes) {
      kept = trial
    } else {
      break
    }
  }
  let result = bundleWith(kept, enriched.length - kept.length)
  while (evidenceBytes(result) > maxBytes && kept.length > 0) {
    kept = kept.slice(0, -1)
    result = bundleWith(kept, enriched.length - kept.length)
  }
  if (evidenceBytes(result) <= maxBytes) return result
  // No candidate fits, or the diagnostics alone exceed the cap: shorten them,
  // then fall back to the minimal diagnostic shape that still names the cap.
  const omitted = enriched.length
  const compact: PerformanceEvidenceBundle = {
    ...result,
    sources: sources.map((entry) => ({
      source: entry.source,
      status: entry.status,
      observations: entry.observations,
      ...(entry.reason === undefined ? {} : { reason: entry.reason.slice(0, 80) }),
    })),
    coverage: result.coverage.map((entry) => ({
      area: entry.area,
      covered: entry.covered,
      ...(entry.note === undefined ? {} : { note: entry.note.slice(0, 80) }),
    })),
    missing: result.missing.map((entry) => ({
      area: entry.area,
      reason: entry.reason.slice(0, 80),
    })),
  }
  if (evidenceBytes(compact) <= maxBytes) return compact
  const minimal: PerformanceEvidenceBundle = {
    ok: true,
    window: result.window,
    occurrence: result.occurrence,
    mode: result.mode,
    candidates: [],
    sources: [],
    coverage: [],
    missing: [
      {
        area: omitted > 0 ? 'candidate-bundle' : 'response-size',
        reason:
          omitted > 0
            ? `${String(omitted)} candidate(s) omitted at the size cap`
            : 'response exceeded the size cap',
      },
    ],
    ...(omitted === 0 ? {} : { omitted: { candidates: omitted } }),
  }
  return minimal
}

/** The Host seams the registered tool is wired to; tests replace them. */
export interface PerformanceEvidenceSeams {
  readonly resolveRoot: (exec: ToolRunContext) => string
  readonly readConfig: (root: string) => BacklogConfig
  readonly mainRoot: (exec: ToolRunContext) => string | undefined
  readonly callerPrompt: (exec: ToolRunContext) => string | undefined
  readonly callerSessionId?: (exec: ToolRunContext) => string | undefined
  readonly readWindows: (checkoutPath: string) => Promise<readonly PerformanceWindowRecord[]>
  readonly sources: readonly PerformanceSource[]
  readonly researchExclusions?: (exec: ToolRunContext) => Promise<readonly string[]>
  readonly now: () => number
  /** Session start time for window derivation; defaults to now(). */
  readonly runStart?: (exec: ToolRunContext) => number
  readonly maxBytes?: number
  readonly isDirectory?: (path: string) => boolean
}

const JSON_OUTPUT = {
  schema: { type: 'object', additionalProperties: true },
  render: (_args: unknown, value: unknown) => [
    { type: 'text' as const, text: renderPerformanceEvidence(value) },
  ],
} satisfies ToolDefinition['output']

function argumentRecord(args: unknown): Record<string, unknown> {
  return typeof args === 'object' && args !== null ? (args as Record<string, unknown>) : {}
}

/**
 * The read-only `performance_evidence` Host tool: one bounded aggregate bundle
 * for the derived window of the bound main project, or a failure with one
 * remedy. Registration starts nothing.
 */
export function buildPerformanceEvidenceTool(seams: PerformanceEvidenceSeams): ToolDefinition {
  return {
    name: 'performance_evidence',
    description:
      'Collect the bounded, read-only performance evidence bundle for one observation window of the bound main project. Returns the derived window, the ranking mode, candidate measurements with their impacts and evidence references, source coverage, and explicit unknowns. It reads no transcript, never writes, and refuses a caller that is not the scheduled performance-tuning job. Omit "root" to use the bound main project.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        window: {
          type: 'string',
          enum: [...WINDOW_LABELS],
          description:
            'Observation window anchored to the scheduled occurrence: current, previous, recent, or historical.',
        },
        root: {
          type: 'string',
          description:
            'Absolute path of the bound main project. Omit in the scheduled job; the bound project is used.',
        },
        exclude: {
          type: 'array',
          items: { type: 'string' },
          description:
            'Additional session ids to exclude; exclusions can only narrow the population.',
        },
        confirmations: {
          type: 'array',
          description:
            'Evidence fragments confirmed by the read-only investigation for measured candidate ids: baseline, owner waits, task dependency graphs, evidence-referenced factors, verification, coverage, interval/acceptance, resources, or explicit D8 gap justification. The Host still computes impacts, gates, ranking, and titles.',
          items: {
            type: 'object',
            additionalProperties: false,
            properties: {
              candidateId: { type: 'string' },
              claim: { type: 'string', enum: ['direct', 'comparative', 'statistical'] },
              baseline: { type: 'object', additionalProperties: true },
              baselineSamples: { type: 'integer' },
              ownerWaits: { type: 'array', items: { type: 'object', additionalProperties: true } },
              taskGraphs: { type: 'array', items: { type: 'object', additionalProperties: true } },
              factors: { type: 'object', additionalProperties: true },
              verification: { type: 'string' },
              coverage: { type: 'number' },
              tasks: { type: 'array', items: { type: 'string' } },
              interval: { type: 'string' },
              acceptance: { type: 'array', items: { type: 'string' } },
              resources: { type: 'array', items: { type: 'object', additionalProperties: true } },
              gap: { type: 'object', additionalProperties: true },
            },
            required: ['candidateId'],
          },
        },
      },
      required: [],
    },
    output: JSON_OUTPUT,
    async execute(args, exec) {
      const record = argumentRecord(args)
      try {
        const callerRoot = seams.resolveRoot(exec)
        const config = seams.readConfig(callerRoot)
        const boundRoot = seams.mainRoot(exec)
        if (boundRoot === undefined) {
          return failure(
            'unbound-project',
            'Run `backlog_admin` action "bootstrap" so the performance job has its bound main project',
          )
        }
        const exclude = Array.isArray(record.exclude)
          ? record.exclude.filter((value): value is string => typeof value === 'string')
          : undefined
        const callerSessionId = seams.callerSessionId?.(exec)
        return await collectPerformanceEvidence(
          {
            ...(typeof record.window === 'string' ? { window: record.window } : {}),
            ...(typeof record.root === 'string' ? { root: record.root } : {}),
            ...(exclude === undefined ? {} : { exclude }),
          },
          {
            boundRoot,
            automationCheckout: callerRoot,
            config,
            callerPrompt: seams.callerPrompt(exec) ?? '',
            ...(callerSessionId === undefined ? {} : { callerSessionId }),
            now: seams.now(),
            ...(seams.runStart === undefined ? {} : { runStart: seams.runStart(exec) }),
            loadRecords: () => seams.readWindows(callerRoot),
            ...(seams.researchExclusions === undefined
              ? {}
              : {
                  loadResearchExclusions: () =>
                    seams.researchExclusions?.(exec) ?? Promise.resolve([]),
                }),
            sources: seams.sources,
            ...(Array.isArray(record.confirmations)
              ? { confirmations: record.confirmations as InvestigationConfirmation[] }
              : {}),
            ...(seams.maxBytes === undefined ? {} : { maxBytes: seams.maxBytes }),
            ...(seams.isDirectory === undefined ? {} : { isDirectory: seams.isDirectory }),
          },
        )
      } catch {
        return failure(
          'host-input',
          'The performance evidence inputs could not be read; restore the Host configuration and retry',
        )
      }
    },
  }
}
