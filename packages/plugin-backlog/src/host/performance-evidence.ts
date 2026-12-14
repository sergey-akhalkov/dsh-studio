import { statSync } from 'node:fs'
import { isAbsolute, resolve } from 'node:path'
import type { ToolDefinition, ToolRunContext } from '@deepseek-ai/dsh-tools'
import type { BacklogConfig } from './config.js'
import {
  type Baseline,
  type Candidate,
  type CandidateImpact,
  type ClaimKind,
  type Factors,
  type FindingType,
  type ImpactBasis,
  type MeasurementGap,
  type Percentiles,
  type ResourceImpact,
  register,
  type SupportedRange,
  selectBaseline,
  selectRankingMode,
} from './performance-ranking.js'
import { backlogTaskMarker, registryIdOf } from './schedule.js'

/**
 * The read-only `performance_evidence` boundary: window derivation, the
 * four fixed selectors, project-scoped source adapters, critical-path
 * counterfactuals, the three separate impacts, and one bounded bundle. It
 * reads no owner profile, never writes a file, and never invents a zero for a
 * missing sample.
 */

/** The registry id and the required draft label of the performance job. */
export const PERFORMANCE_JOB = 'performance-tuning'

const HOUR_MS = 3_600_000
export const DAY_MS = 24 * HOUR_MS

/** The four observation selectors, anchored to the scheduled occurrence. */
export const WINDOW_LABELS = ['current', 'previous', 'recent', 'historical'] as const
export type WindowLabel = (typeof WINDOW_LABELS)[number]

const WINDOW_SPANS: Readonly<
  Record<WindowLabel, { readonly hours: number; readonly offsetHours: number }>
> = {
  current: { hours: 24, offsetHours: 0 },
  previous: { hours: 24, offsetHours: 24 },
  recent: { hours: 168, offsetHours: 0 },
  historical: { hours: 720, offsetHours: 0 },
}

/** One selectable half-open window around the occurrence instant. */
export function windowBounds(
  instant: number,
  label: WindowLabel,
): { readonly from: number; readonly to: number } {
  const span = WINDOW_SPANS[label]
  const to = instant - span.offsetHours * HOUR_MS
  return { from: to - span.hours * HOUR_MS, to }
}

/** A daily UTC recurrence; the performance job's rrule is the only supported form. */
export interface Recurrence {
  readonly first: number
  readonly intervalMs: number
}

const DTSTART = /^DTSTART:(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/mu

/** Parse the registry rrule into its first instant and fixed daily step. */
export function recurrenceOf(rrule: string): Recurrence | undefined {
  const match = DTSTART.exec(rrule)
  if (match === null || !rrule.includes('FREQ=DAILY')) return undefined
  const [, year, month, day, hour, minute, second] = match
  if (
    year === undefined ||
    month === undefined ||
    day === undefined ||
    hour === undefined ||
    minute === undefined ||
    second === undefined
  ) {
    return undefined
  }
  const first = Date.UTC(
    Number(year),
    Number(month) - 1,
    Number(day),
    Number(hour),
    Number(minute),
    Number(second),
  )
  return Number.isFinite(first) ? { first, intervalMs: DAY_MS } : undefined
}

/** The states of one durable window record; `published` and `quiet` are terminal. */
export type WindowState = 'claimed' | 'pending' | 'published' | 'quiet'

/** One window record read from the automation checkout's private journal. */
export interface PerformanceWindowRecord {
  readonly instant: number
  readonly state: WindowState
  readonly outcome?: 'published' | 'quiet' | 'pending'
  readonly report?: string
}

/** How the run relates to its scheduled recurrence. */
export type DerivationStatus = 'first' | 'resume' | 'next' | 'replay' | 'ambiguous' | 'not-due'

export interface WindowDerivation {
  readonly status: DerivationStatus
  readonly instant: number
  readonly record?: PerformanceWindowRecord
  readonly remedy?: string
}

const AMBIGUOUS_REMEDY =
  'Reconcile the performance schedule with its journal: run `backlog_admin` action "sync", then retry when one recurrence remains unresolved'
const NOT_DUE_REMEDY =
  'Check the performance job recurrence rule: no recurrence has started at or before this run'

function isTerminal(record: PerformanceWindowRecord): boolean {
  return record.state === 'published' || record.state === 'quiet'
}

/**
 * Resolve `T` in the one deterministic order: resume an unfinished window,
 * then the next recurrence after the last completed one, then the first run,
 * then a replay; a missed period is refused instead of shifted.
 */
export function resolveWindowInstant(input: {
  readonly runStart: number
  readonly recurrence: Recurrence
  readonly records: readonly PerformanceWindowRecord[]
}): WindowDerivation {
  const records = [...input.records].sort((a, b) => a.instant - b.instant)
  for (const record of records) {
    if (!isTerminal(record)) return { status: 'resume', instant: record.instant, record }
  }
  const step = input.recurrence.intervalMs
  if (step <= 0)
    return { status: 'not-due', instant: input.recurrence.first, remedy: NOT_DUE_REMEDY }
  const days = Math.floor((input.runStart - input.recurrence.first) / step)
  if (days < 0) {
    return { status: 'not-due', instant: input.recurrence.first, remedy: NOT_DUE_REMEDY }
  }
  const latest = input.recurrence.first + days * step
  const completed = records.filter(isTerminal)
  const last = completed.at(-1)
  if (last === undefined) return { status: 'first', instant: latest }
  if (latest <= last.instant) return { status: 'replay', instant: last.instant, record: last }
  const missed = Math.round((latest - last.instant) / step)
  if (missed > 1) return { status: 'ambiguous', instant: latest, remedy: AMBIGUOUS_REMEDY }
  return { status: 'next', instant: latest }
}

/** The seven read-only sources the investigation combines. */
export const SOURCE_NAMES = [
  'sessions',
  'workflows',
  'reviews',
  'builds',
  'tests',
  'ci',
  'interactions',
] as const
export type SourceName = (typeof SOURCE_NAMES)[number]

/** One project-scoped read; exclusions can only narrow the population. */
export interface EvidenceQuery {
  readonly root: string
  readonly from: number
  readonly to: number
  readonly exclude: readonly string[]
}

/** One measured owner wait; `ownerDecision` waits never become owner savings. */
export interface OwnerWait {
  readonly from: number
  readonly to: number
  readonly recoverableMs: number
  readonly lowerMs?: number
  readonly upperMs?: number
  readonly basis: ImpactBasis
  readonly ownerDecision?: boolean
  readonly refs?: readonly string[]
}

/** One step of an engineering task; a candidate step carries its attainable baseline. */
export interface TaskOperation {
  readonly id: string
  readonly durationMs: number
  readonly dependsOn: readonly string[]
  readonly candidateId?: string
  readonly baselineMs?: number
}

/** One independently identifiable engineering result. */
export interface EngineeringTask {
  readonly id: string
  readonly operations: readonly TaskOperation[]
}

/** One source-normalized measurement group for one candidate identity. */
export interface PerformanceObservation {
  readonly id: string
  readonly component: string
  readonly lossClass: string
  readonly mechanism: string
  readonly source: SourceName
  readonly durations: readonly number[]
  readonly occurrences?: number
  readonly samples?: number
  readonly baselineSamples?: number
  readonly claim?: ClaimKind
  readonly tasks?: readonly string[]
  readonly ownerWaits?: readonly OwnerWait[]
  readonly taskGraphs?: readonly EngineeringTask[]
  readonly baseline?: Baseline
  readonly resources?: readonly ResourceImpact[]
  readonly factors?: Factors
  readonly coverage?: number
  readonly refs?: readonly string[]
  readonly verification?: string
  readonly sharedMechanisms?: readonly string[]
  readonly ownerImpact?: {
    readonly confirmed?: SupportedRange
    readonly estimated?: SupportedRange
  }
  readonly gap?: MeasurementGap
}

export type SourceRead =
  | { readonly ok: true; readonly observations: readonly PerformanceObservation[] }
  | { readonly ok: false; readonly reason: string; readonly remedy?: string }

/** One read-only adapter; `sessions` is always required by the collector. */
export interface PerformanceSource {
  readonly name: SourceName
  readonly required: boolean
  readonly read: (query: EvidenceQuery) => Promise<SourceRead>
}

/** One review record as the review source reads it. */
export interface ReviewRecord {
  readonly id: string
  readonly component: string
  readonly mechanism: string
  readonly requestedAt: number
  readonly publishedAt?: number
  readonly completedAt?: number
  readonly refs?: readonly string[]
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
    durations: completed ? [record.completedAt - record.requestedAt] : [],
    ...(completed ? {} : { coverage: 0 }),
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
}

function intersectRange(
  a: SupportedRange | undefined,
  b: SupportedRange | undefined,
): SupportedRange | undefined {
  if (a === undefined) return b
  if (b === undefined) return a
  const lowerMs = Math.max(a.lowerMs, b.lowerMs)
  const upperMs = Math.min(a.upperMs, b.upperMs)
  return upperMs >= lowerMs ? { lowerMs, upperMs } : undefined
}

function mergeObservations(group: readonly PerformanceObservation[]): MergedObservation {
  const first = group[0]
  if (first === undefined) throw new Error('performance evidence: an empty observation group')
  const durations: number[] = []
  const tasks: string[] = []
  const ownerWaits: OwnerWait[] = []
  const taskGraphs: EngineeringTask[] = []
  const baselines: Baseline[] = []
  const resources: ResourceImpact[] = []
  const refs: string[] = []
  const sharedMechanisms: string[] = []
  const sources: SourceName[] = []
  const factors: Record<string, { score: 0 | 1 | 2 | 3; evidence: string }> = {}
  let occurrences = 0
  let samples = 0
  let baselineSamples: number | undefined
  let coverage: number | undefined
  let verification: string | undefined
  let gap: MeasurementGap | undefined
  let confirmed: SupportedRange | undefined
  let estimated: SupportedRange | undefined
  for (const observation of group) {
    sources.push(observation.source)
    durations.push(...observation.durations)
    occurrences += observation.occurrences ?? observation.durations.length
    samples += observation.samples ?? 1
    tasks.push(...(observation.tasks ?? []))
    ownerWaits.push(...(observation.ownerWaits ?? []))
    taskGraphs.push(...(observation.taskGraphs ?? []))
    baselines.push(...(observation.baseline === undefined ? [] : [observation.baseline]))
    resources.push(...(observation.resources ?? []))
    refs.push(...(observation.refs ?? []))
    sharedMechanisms.push(...(observation.sharedMechanisms ?? []))
    for (const [name, factor] of Object.entries(observation.factors ?? {})) {
      if (factor !== undefined && factors[name] === undefined) factors[name] = factor
    }
    if (observation.baselineSamples !== undefined) {
      baselineSamples = Math.max(baselineSamples ?? 0, observation.baselineSamples)
    }
    if (observation.coverage !== undefined) {
      coverage = Math.min(coverage ?? 1, observation.coverage)
    }
    if (observation.verification !== undefined) verification ??= observation.verification
    if (observation.gap !== undefined) gap ??= observation.gap
    confirmed = intersectRange(confirmed, observation.ownerImpact?.confirmed)
    estimated = intersectRange(estimated, observation.ownerImpact?.estimated)
  }
  const grouped = new Map<string, ResourceImpact>()
  for (const resource of resources) {
    const existing = grouped.get(resource.unit)
    grouped.set(
      resource.unit,
      existing === undefined
        ? resource
        : {
            unit: resource.unit,
            observed: existing.observed + resource.observed,
            optimized: existing.optimized + resource.optimized,
          },
    )
  }
  return {
    first,
    sources: unique(sources),
    durations,
    occurrences,
    samples,
    ...(baselineSamples === undefined ? {} : { baselineSamples }),
    tasks: unique(tasks),
    ownerWaits,
    taskGraphs,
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
  const baseline = selectBaseline(merged.baselines)
  const percentiles = percentilesOf(merged.durations)
  const engineering = engineeringOf(merged.taskGraphs, first.id)
  const observedConfirmed = ownerImpactRange(
    merged.ownerWaits.filter((wait) => wait.basis === 'confirmed'),
  )
  const observedEstimated = ownerImpactRange(
    merged.ownerWaits.filter((wait) => wait.basis === 'estimated'),
  )
  const confirmed = scaledRange(observedConfirmed ?? merged.ownerImpact?.confirmed, perDay)
  const estimated = scaledRange(observedEstimated ?? merged.ownerImpact?.estimated, perDay)
  const impact: CandidateImpact = {
    ...(confirmed === undefined ? {} : { confirmed }),
    ...(estimated === undefined ? {} : { estimated }),
    ...(engineering.engineeringMs === undefined
      ? {}
      : { engineeringMs: engineering.engineeringMs * perDay }),
    ...(merged.resources.length === 0 ? {} : { resources: merged.resources }),
    ...(engineering.unknown.length === 0 ? {} : { unknown: engineering.unknown }),
  }
  const measuredExcessMs =
    percentiles === undefined || baseline === undefined
      ? undefined
      : percentiles.p50 - baseline.durationMs
  const type: FindingType = merged.gap === undefined ? 'optimization' : 'measurement-gap'
  return {
    id: first.id,
    type,
    component: first.component,
    lossClass: first.lossClass,
    mechanism: first.mechanism,
    claim: first.claim ?? 'direct',
    occurrences: merged.occurrences,
    samples: merged.samples,
    ...(merged.baselineSamples === undefined ? {} : { baselineSamples: merged.baselineSamples }),
    tasks: merged.tasks,
    sources: merged.sources,
    ...(percentiles === undefined ? {} : { percentiles }),
    ...(measuredExcessMs === undefined ? {} : { measuredExcessMs }),
    ...(baseline === undefined ? {} : { baseline }),
    impact,
    factors: merged.factors,
    ...(merged.coverage === undefined ? {} : { coverage: merged.coverage }),
    refs: merged.refs,
    ...(merged.verification === undefined ? {} : { verification: merged.verification }),
    ...(merged.sharedMechanisms.length === 0 ? {} : { sharedMechanisms: merged.sharedMechanisms }),
    ...(merged.gap === undefined ? {} : { gap: merged.gap }),
  }
}

/** A candidate with its register level and gate reasons. */
export interface CandidateEvidence extends Candidate {
  readonly level: 'signal' | 'measured' | 'verified'
  readonly gate: readonly string[]
}

export interface SourceStatus {
  readonly source: SourceName
  readonly status: 'read' | 'unavailable'
  readonly observations: number
  readonly reason?: string
}

export interface EvidenceCoverageEntry {
  readonly area: string
  readonly covered: boolean
  readonly note?: string
}

export interface EvidenceMissingEntry {
  readonly area: string
  readonly reason: string
}

export interface PerformanceEvidenceBundle {
  readonly ok: true
  readonly window: { readonly from: number; readonly to: number; readonly label: WindowLabel }
  readonly occurrence: { readonly instant: number; readonly status: DerivationStatus }
  readonly mode: ReturnType<typeof selectRankingMode>
  readonly candidates: readonly CandidateEvidence[]
  readonly sources: readonly SourceStatus[]
  readonly coverage: readonly EvidenceCoverageEntry[]
  readonly missing: readonly EvidenceMissingEntry[]
  readonly omitted?: { readonly candidates: number }
}

export interface PerformanceEvidenceFailure {
  readonly ok: false
  readonly reason: string
  readonly remedy: string
}

export type PerformanceEvidenceResult = PerformanceEvidenceBundle | PerformanceEvidenceFailure

export interface PerformanceEvidenceRequest {
  readonly window?: string
  readonly root?: string
  readonly exclude?: readonly string[]
}

/** Everything the collector needs; the tool wrapper supplies it from the Host seams. */
export interface PerformanceEvidenceDeps {
  readonly boundRoot: string
  readonly automationCheckout: string
  readonly config: BacklogConfig
  readonly callerPrompt: string
  readonly callerSessionId?: string
  readonly now: number
  readonly records: readonly PerformanceWindowRecord[]
  readonly sources: readonly PerformanceSource[]
  readonly researchExclusions?: readonly string[]
  readonly maxBytes?: number
  readonly isDirectory?: (path: string) => boolean
}

const DEFAULT_MAX_BYTES = 64 * 1024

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
  if (resolve(root) !== resolve(deps.boundRoot)) {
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
  const derivation = resolveWindowInstant({
    runStart: deps.now,
    recurrence,
    records: deps.records,
  })
  if (derivation.status === 'ambiguous' || derivation.status === 'not-due') {
    return failure(`window-${derivation.status}`, derivation.remedy ?? NOT_DUE_REMEDY)
  }
  const bounds = windowBounds(derivation.instant, label)
  const windowDays = (bounds.to - bounds.from) / DAY_MS
  const exclude = unique([
    ...(request.exclude ?? []),
    ...(deps.researchExclusions ?? []),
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
      missing.push({ area: name, reason: 'source not configured; its measurements remain unknown' })
      continue
    }
    let read: SourceRead
    try {
      read = await source.read(query)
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
    sources.push({ source: name, status: 'read', observations: read.observations.length })
    coverage.push({ area: name, covered: true })
    observations.push(...read.observations)
  }
  const grouped = new Map<string, PerformanceObservation[]>()
  for (const observation of observations) {
    const group = grouped.get(observation.id)
    if (group === undefined) grouped.set(observation.id, [observation])
    else group.push(observation)
  }
  const candidates = [...grouped.entries()]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([, group]) => candidateOf(mergeObservations(group), windowDays))
  const entries = new Map(register(candidates).map((entry) => [entry.candidate.id, entry] as const))
  const mode = selectRankingMode([...entries.values()])
  const enriched: CandidateEvidence[] = candidates.map((candidate) => {
    const entry = entries.get(candidate.id)
    return { ...candidate, level: entry?.level ?? 'signal', gate: entry?.gate ?? [] }
  })
  for (const candidate of enriched) {
    if (candidate.percentiles === undefined) {
      missing.push({ area: `percentiles:${candidate.id}`, reason: 'no usable sample' })
    }
  }
  const maxBytes = deps.maxBytes ?? DEFAULT_MAX_BYTES
  const kept: CandidateEvidence[] = []
  let bytes = 0
  let omitted = 0
  for (const candidate of enriched) {
    const size = Buffer.byteLength(JSON.stringify(candidate), 'utf8') + 1
    if (bytes + size > maxBytes) {
      omitted = enriched.length - kept.length
      break
    }
    kept.push(candidate)
    bytes += size
  }
  if (omitted > 0) {
    coverage.push({
      area: 'candidate-bundle',
      covered: false,
      note: `${String(omitted)} candidate(s) omitted at the response size cap`,
    })
    missing.push({
      area: 'candidate-bundle',
      reason: `${String(omitted)} candidate(s) omitted at the response size cap`,
    })
  }
  return {
    ok: true,
    window: { from: bounds.from, to: bounds.to, label },
    occurrence: { instant: derivation.instant, status: derivation.status },
    mode,
    candidates: kept,
    sources,
    coverage,
    missing,
    ...(omitted === 0 ? {} : { omitted: { candidates: omitted } }),
  }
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
  readonly researchExclusions?: () => Promise<readonly string[]>
  readonly now: () => number
  readonly maxBytes?: number
  readonly isDirectory?: (path: string) => boolean
}

const JSON_OUTPUT = {
  schema: { type: 'object', additionalProperties: true },
  render: (_args: unknown, value: unknown) => [
    { type: 'text' as const, text: JSON.stringify(value, null, 2) },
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
    },
    output: JSON_OUTPUT,
    async execute(args, exec) {
      const record = argumentRecord(args)
      const callerRoot = seams.resolveRoot(exec)
      const config = seams.readConfig(callerRoot)
      const boundRoot = seams.mainRoot(exec)
      if (boundRoot === undefined) {
        return failure(
          'unbound-project',
          'Run `backlog_admin` action "bootstrap" so the performance job has its bound main project',
        )
      }
      const records = await seams.readWindows(config.checkoutPath)
      const researchExclusions = await (seams.researchExclusions?.() ?? Promise.resolve([]))
      const exclude = Array.isArray(record.exclude)
        ? record.exclude.filter((value): value is string => typeof value === 'string')
        : undefined
      const callerSessionId = seams.callerSessionId?.(exec)
      return collectPerformanceEvidence(
        {
          ...(typeof record.window === 'string' ? { window: record.window } : {}),
          ...(typeof record.root === 'string' ? { root: record.root } : {}),
          ...(exclude === undefined ? {} : { exclude }),
        },
        {
          boundRoot,
          automationCheckout: config.checkoutPath,
          config,
          callerPrompt: seams.callerPrompt(exec) ?? '',
          ...(callerSessionId === undefined ? {} : { callerSessionId }),
          now: seams.now(),
          records,
          sources: seams.sources,
          researchExclusions,
          ...(seams.maxBytes === undefined ? {} : { maxBytes: seams.maxBytes }),
          ...(seams.isDirectory === undefined ? {} : { isDirectory: seams.isDirectory }),
        },
      )
    },
  }
}
