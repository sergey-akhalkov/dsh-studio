import type { SessionId } from '@deepseek-ai/dsh-session'
import type { SessionRecord } from '@deepseek-ai/dsh-session-query'
import { builtinRows, testableRow } from './builtins.js'
import type { SessionCache } from './cache.js'
import { DEFAULT_MIN_EPISODES } from './config.js'
import type { Episode, EpisodeOutcome } from './episodes.js'
import {
  buildEpisodes,
  checkpointEvidence,
  clipIntervals,
  DEFAULT_IDLE_GAP_MINUTES,
  episodesOf,
  intervalLength,
  outcomeOf,
} from './episodes.js'
import type {
  AttemptUsageObservation,
  AttemptUsageSummary,
  EvidenceCheckpoint,
  EvidenceCoverage,
  EvidenceDistribution,
  EvidenceOutcomeSummary,
  Observed,
  ProjectUsageEpisode,
  ProjectUsageEvidence,
  ProjectUsageResult,
  RecordedUsage,
  RecordedUsageTotals,
  RouteConsumption,
  RouteUsage,
  UnlinkedChildEvidence,
} from './evidence-types.js'
import type { UsageCoverage, Window } from './metrics.js'
import { distribution, episodeWork, percentile, startsIn, usageCoverage } from './metrics.js'
import { addDescendants, readSessions, type SessionQueryService } from './reader.js'
import { type ArgumentFieldMap, normalizedPath, pathIsWithin } from './records.js'
import type { Row } from './rows.js'
import { scorecards as buildScorecards, type DetailedScorecard } from './scorecards.js'

export { activeIntervals, checkpointEvidence, outcomeOf } from './episodes.js'
export * from './evidence-types.js'
export { evaluateHypotheses, metricValue, parseHypotheses } from './hypotheses.js'
export { distribution, episodeWork, percentile, usageCoverage } from './metrics.js'
export { scorecards, toolBin, weekStart } from './scorecards.js'

/**
 * A project-scoped, read-only evidence source for internal integration.
 *
 * It reuses the trajectory reader and the episode, interval, distribution and
 * coverage calculations of the report, but never the report route, its cache,
 * or its configuration: a caller names one grounded project root and one
 * explicit half-open window, and receives bounded aggregates only.
 */

const HOUR_MS = 3_600_000
const DAY_MS = 24 * HOUR_MS

/** The fixed observation windows of the performance investigation. */
export const EVIDENCE_WINDOWS = ['current', 'previous', 'recent', 'historical'] as const

/** One fixed observation window selector. */
export type EvidenceWindowLabel = (typeof EVIDENCE_WINDOWS)[number]

/** Whether a value is one of the accepted window selectors. */
export function isEvidenceWindow(value: unknown): value is EvidenceWindowLabel {
  return typeof value === 'string' && (EVIDENCE_WINDOWS as readonly string[]).includes(value)
}

/** A resolved half-open observation window; `to` is exclusive. */
export interface EvidenceWindow {
  readonly label: EvidenceWindowLabel
  readonly from: number
  readonly to: number
}

/**
 * The fixed window for one scheduled UTC instant: current `[T-24h, T)`,
 * previous `[T-48h, T-24h)`, recent `[T-7d, T)`, historical `[T-30d, T)`.
 */
export function evidenceWindow(label: EvidenceWindowLabel, instant: number): EvidenceWindow {
  switch (label) {
    case 'current':
      return { label, from: instant - DAY_MS, to: instant }
    case 'previous':
      return { label, from: instant - 2 * DAY_MS, to: instant - DAY_MS }
    case 'recent':
      return { label, from: instant - 7 * DAY_MS, to: instant }
    case 'historical':
      return { label, from: instant - 30 * DAY_MS, to: instant }
  }
}

/** How many episode samples one response carries; aggregates stay whole-window. */
export const EVIDENCE_EPISODE_LIMIT = 200

/** Bounded scorecard comparisons carried per response. */
export const EVIDENCE_COMPARISON_LIMIT = 20

/** The p50/p90/p95 of a value list, or unknown percentiles when it is empty. */
export function evidenceDistribution(values: readonly number[]): EvidenceDistribution {
  const { n, p50, p90 } = distribution(values)
  if (n === 0) return { n }
  return { n, p50, p90, p95: percentile(values, 0.95) }
}

/** One episode's work clipped to the observation window. */
export interface ProjectEpisodeSample {
  readonly id: string
  readonly sessionId: string
  readonly start: number
  readonly end: number
  /** The episode's span inside the window, clipped and merged. */
  readonly durationMs: number
  readonly activeMs: number
  readonly steps: number
  readonly toolCalls: number
  readonly tokens: number
  readonly children: number
  readonly outcome: EpisodeOutcome
  readonly verified: boolean
  readonly failures: number
}

/** The measured material one project window exposes to its internal consumer. */
export interface ProjectEvidence {
  /** The normalized root the population was validated against. */
  readonly root: string
  /** The explicit half-open bounds the caller supplied. */
  readonly window: Window
  /** Sessions contributing an in-window record after exclusions. */
  readonly sessions: number
  /** Project sessions removed by the caller's research exclusion, descendants included. */
  readonly excluded: number
  /** Descendants whose parent chain leaves the read corpus; reported, never dropped. */
  readonly unlinkedChildren: number
  /** Newest first, bounded by {@link EVIDENCE_EPISODE_LIMIT}. */
  readonly episodes: readonly ProjectEpisodeSample[]
  readonly omittedEpisodes: number
  readonly activeMinutes: EvidenceDistribution
  readonly durationMinutes: EvidenceDistribution
  readonly tokensPerEpisode: EvidenceDistribution
  readonly toolCallsPerEpisode: EvidenceDistribution
  /** Usage coverage of the in-window records behind the measurements. */
  readonly coverage: UsageCoverage
  /** Independent root/episode executions after joining child work; one result with children counts once. */
  readonly executions: number
  /** Episodes whose own start lies in the half-open window. */
  readonly episodeStarts: number
  /** Exact sum of clipped measured episode spans; available even when the sample list is bounded. */
  readonly measuredDurationMs: number
  /** Exact sum of clipped measured active time. */
  readonly measuredActiveMs: number
  /** Whether every in-window episode contributed a measured duration. */
  readonly durationComplete: boolean
  /** Whether every in-window episode contributed a measured active duration. */
  readonly activeComplete: boolean
  /** Coverage independent of token usage: temporal durations/activity, resources, tool calls. */
  readonly metricCoverage: {
    readonly duration: number
    readonly active: number
    readonly resources: number
    readonly toolCalls: number
  }
}

/** Why a collection was refused; the reason names no session population. */
export interface ProjectEvidenceRefusal {
  readonly ok: false
  readonly reason: 'invalid root' | 'unrelated root' | 'invalid window'
  /** One actionable remedy line. */
  readonly remedy: string
}

/** A successful collection or a refusal; a refusal reads no session population. */
export type ProjectEvidenceResult =
  | { readonly ok: true; readonly evidence: ProjectEvidence }
  | ProjectEvidenceRefusal

/** The call shape of the optional read-only integration service. */
export interface ProjectEvidenceQuery {
  readonly root: string
  readonly from: number
  readonly to: number
  readonly exclude?: readonly string[]
}

/** The optional Cordis service observability provides for internal consumers. */
export interface ProjectEvidenceApi {
  collectProjectEvidence(query: ProjectEvidenceQuery): Promise<ProjectEvidenceResult>
}

/** The Cordis service name observability provides and backlog reads optionally. */
export const PROJECT_EVIDENCE_SERVICE = 'observabilityEvidence'

/** What one collection reads; nothing here is written anywhere. */
export interface ProjectEvidenceOptions {
  readonly query: SessionQueryService
  /** The bound main-project root; a relative or empty root is refused. */
  readonly root: string
  readonly from: number
  readonly to: number
  /** Research sessions to remove, with every descendant; unknown ids are ignored. */
  readonly exclude?: readonly string[]
  readonly idleGapMinutes?: number
  readonly cache?: SessionCache
  readonly concurrency?: number
  readonly argumentFields?: ArgumentFieldMap
}

function refusal(reason: ProjectEvidenceRefusal['reason'], remedy: string): ProjectEvidenceRefusal {
  return { ok: false, reason, remedy }
}

interface ProjectScope {
  readonly root: string
  readonly ids: ReadonlySet<SessionId>
  readonly excluded: number
}

type ScopeResolution = { readonly ok: true; readonly scope: ProjectScope } | ProjectEvidenceRefusal

/**
 * Resolve the grounded project population: sessions recorded in the root or
 * beneath it, their descendants, then the caller's research exclusions and
 * their descendants removed. A refusal never falls back to every workspace.
 */
function resolveProjectScope(
  listed: readonly SessionRecord[],
  rootInput: string,
  exclude: readonly string[],
): ScopeResolution {
  if (rootInput.trim() === '') {
    return refusal(
      'invalid root',
      'Pass the absolute main-project root the backlog registry binds.',
    )
  }
  // A drive-relative Windows path such as "D:" is not absolute; normalizedPath
  // would turn it into a root-like form and broaden the population.
  if (/^[A-Za-z]:(?:$|[^\\/])/u.test(rootInput.trim())) {
    return refusal('invalid root', 'Extend the root to an absolute path with its separators.')
  }
  const root = normalizedPath(rootInput)
  if (!root.startsWith('/')) {
    return refusal('invalid root', 'Extend the root to an absolute path.')
  }
  const ids = new Set<SessionId>()
  for (const record of listed) {
    const cwd = record.header.cwd
    if (cwd === undefined || cwd.trim() === '') continue
    if (pathIsWithin(normalizedPath(cwd), root)) ids.add(record.header.id)
  }
  if (ids.size === 0) {
    return refusal(
      'unrelated root',
      'Bind the root the bootstrap registry names; no recorded session ran under that bound project root.',
    )
  }
  addDescendants(listed, ids)
  const excludedSeeds = new Set<SessionId>(exclude.map((id) => id as SessionId))
  addDescendants(listed, excludedSeeds)
  let excluded = 0
  for (const id of excludedSeeds) {
    if (ids.delete(id)) excluded += 1
  }
  return { ok: true, scope: { root, ids, excluded } }
}

/** One episode's span inside the window, clipped and merged. */
function clippedSpanMs(episode: Episode, window: Window): number {
  return intervalLength(
    clipIntervals([{ from: episode.start, to: episode.end }], window.from, window.to),
  )
}

/** Collect one project window through the existing reader and episode calculations. */
export async function collectProjectEvidence(
  options: ProjectEvidenceOptions,
): Promise<ProjectEvidenceResult> {
  const { root, from, to } = options
  if (!Number.isFinite(from) || !Number.isFinite(to) || from >= to) {
    return refusal('invalid window', 'Pass finite half-open bounds with from before to.')
  }
  const listed = await options.query.listSessions()
  const resolved = resolveProjectScope(listed, root, options.exclude ?? [])
  if (!resolved.ok) return resolved
  const { scope } = resolved
  const read = await readSessions({
    query: options.query,
    // Any wider range reads the grounded scope; the explicit window bounds it.
    range: 'day',
    now: to,
    window: { from, to },
    scope: scope.ids,
    ...(options.cache === undefined ? {} : { cache: options.cache }),
    ...(options.concurrency === undefined ? {} : { concurrency: options.concurrency }),
    ...(options.argumentFields === undefined ? {} : { argumentFields: options.argumentFields }),
  })
  const index = buildEpisodes(
    episodesOf(read.records, read.sessions),
    (options.idleGapMinutes ?? DEFAULT_IDLE_GAP_MINUTES) * 60_000,
  )
  const window = { from, to }
  const allWork = index.episodes.map((episode) => episodeWork(episode, window))
  // Keep attributed child work inside the window even when the parent episode
  // ended before it; drop episodes that merely touch the window boundary with
  // only closing events and no active interval, child span, or child work.
  const boundaryClosers: ReadonlySet<string> = new Set([
    'step/end',
    'turn/end',
    'tool/result',
    'turn/start',
  ])
  const hasInWindowWork = (entry: (typeof allWork)[number]): boolean => {
    if (clippedSpanMs(entry.episode, window) > 0) return true
    if (entry.activeMs > 0 || entry.childRecords.length > 0 || entry.children.length > 0) {
      return true
    }
    return entry.ownRecords.some(
      (record) => record.time > from || !boundaryClosers.has(record.eventType),
    )
  }
  const work = allWork
    .filter(hasInWindowWork)
    .sort((left, right) => right.episode.start - left.episode.start)
  const sessions = new Set<string>()
  for (const record of read.records) {
    if (record.time >= from && record.time < to) sessions.add(record.sessionId)
  }
  const attributed = allWork.flatMap((entry) => [...entry.ownRecords, ...entry.childRecords])
  const measuredUsage = work.filter((entry) =>
    [...entry.ownRecords, ...entry.childRecords].some((record) => record.usage !== undefined),
  )
  const evidence: ProjectEvidence = {
    root: scope.root,
    window,
    sessions: sessions.size,
    excluded: scope.excluded,
    unlinkedChildren: index.unlinked.length,
    episodes: work.slice(0, EVIDENCE_EPISODE_LIMIT).map((entry) => ({
      id: entry.episode.id,
      sessionId: entry.episode.sessionId,
      start: entry.episode.start,
      end: entry.episode.end,
      durationMs: clippedSpanMs(entry.episode, window),
      activeMs: entry.activeMs,
      steps: entry.steps,
      toolCalls: entry.toolCalls,
      tokens: entry.usage.total,
      children: entry.children.length,
      outcome: entry.outcome,
      verified: entry.verified,
      failures: entry.failures,
    })),
    omittedEpisodes: Math.max(0, work.length - EVIDENCE_EPISODE_LIMIT),
    activeMinutes: evidenceDistribution(work.map((entry) => entry.activeMs / 60_000)),
    durationMinutes: evidenceDistribution(
      work
        .filter((entry) => clippedSpanMs(entry.episode, window) > 0)
        .map((entry) => clippedSpanMs(entry.episode, window) / 60_000),
    ),
    tokensPerEpisode: evidenceDistribution(measuredUsage.map((entry) => entry.usage.total)),
    toolCallsPerEpisode: evidenceDistribution(work.map((entry) => entry.toolCalls)),
    coverage: usageCoverage(attributed, window),
    executions: work.length,
    episodeStarts: work.filter((entry) => entry.episode.start >= from && entry.episode.start < to)
      .length,
    measuredDurationMs: work.reduce((sum, entry) => sum + clippedSpanMs(entry.episode, window), 0),
    measuredActiveMs: work.reduce((sum, entry) => sum + entry.activeMs, 0),
    durationComplete:
      work.length > 0 &&
      work.filter((entry) => clippedSpanMs(entry.episode, window) > 0).length === work.length,
    activeComplete:
      work.length > 0 &&
      work.every((entry) => Number.isFinite(entry.activeMs) && entry.activeMs >= 0),
    metricCoverage: {
      duration:
        work.length === 0
          ? 0
          : work.filter((entry) => clippedSpanMs(entry.episode, window) > 0).length / work.length,
      active: work.length > 0 && work.every((entry) => entry.activeMs >= 0) ? 1 : 0,
      resources: usageCoverage(attributed, window).coverage,
      toolCalls: work.length > 0 && work.every((entry) => entry.toolCalls >= 0) ? 1 : 0,
    },
  }
  return { ok: true, evidence }
}

/** Options for the neutral presence-aware usage collector. */
export interface ProjectUsageOptions extends Omit<ProjectEvidenceOptions, 'exclude'> {
  readonly include?: readonly string[]
  readonly exclude?: readonly string[]
  readonly kind?: 'workload' | 'research'
  readonly rows?: readonly Row[]
  readonly minEpisodes?: number
}

function emptyTotals(): RecordedUsageTotals {
  return {
    inputTokens: 0,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    outputTokens: 0,
    totalTokens: 0,
    messages: 0,
    messagesWithUsage: 0,
    completeMessages: 0,
  }
}

function observedNumber(observed: Observed<number>): number {
  return observed.status === 'value' ? observed.value : 0
}

function isCompleteUsage(usage: RecordedUsage): boolean {
  return [
    usage.inputTokens,
    usage.cacheReadTokens,
    usage.cacheWriteTokens,
    usage.outputTokens,
  ].every((entry) => entry.status === 'value')
}

function addRecordedUsage(
  total: RecordedUsageTotals,
  usage: RecordedUsage | undefined,
): RecordedUsageTotals {
  if (usage === undefined) return total
  return {
    inputTokens: total.inputTokens + observedNumber(usage.inputTokens),
    cacheReadTokens: total.cacheReadTokens + observedNumber(usage.cacheReadTokens),
    cacheWriteTokens: total.cacheWriteTokens + observedNumber(usage.cacheWriteTokens),
    outputTokens: total.outputTokens + observedNumber(usage.outputTokens),
    totalTokens: total.totalTokens + observedNumber(usage.totalTokens),
    messages: total.messages + 1,
    messagesWithUsage: total.messagesWithUsage + (usage.present ? 1 : 0),
    completeMessages: total.completeMessages + (isCompleteUsage(usage) ? 1 : 0),
  }
}

function sumRecorded(
  records: readonly import('./records.js').TraceRecord[],
  select: (record: import('./records.js').TraceRecord) => RecordedUsage | undefined = (record) =>
    record.usageObservation,
): RecordedUsageTotals {
  let total = emptyTotals()
  for (const record of records) {
    const usage = select(record)
    if (usage !== undefined) total = addRecordedUsage(total, usage)
  }
  return total
}

function attemptUsageOf(attempt: AttemptUsageObservation): RecordedUsage | undefined {
  return attempt.usage
}

function summarizeAttempts(records: readonly import('./records.js').TraceRecord[]): {
  readonly attributed: RecordedUsageTotals
  readonly unresolved: RecordedUsageTotals
  readonly summary: AttemptUsageSummary
} {
  let attributed = emptyTotals()
  let unresolved = emptyTotals()
  let independentDeltas = 0
  let cumulativeSnapshots = 0
  let alreadyRepresented = 0
  let ambiguous = 0
  for (const record of records) {
    for (const attempt of record.attempts ?? []) {
      if (attempt.kind === 'already-represented') {
        alreadyRepresented += 1
        continue
      }
      if (attempt.kind === 'ambiguous') {
        ambiguous += 1
        unresolved = addRecordedUsage(unresolved, attemptUsageOf(attempt))
        continue
      }
      if (attempt.kind === 'cumulative') cumulativeSnapshots += 1
      else independentDeltas += 1
      attributed = addRecordedUsage(attributed, attemptUsageOf(attempt))
    }
  }
  return {
    attributed,
    unresolved,
    summary: {
      attributed,
      unresolved,
      independentDeltas,
      cumulativeSnapshots,
      alreadyRepresented,
      ambiguous,
    },
  }
}

function allAttempts(
  records: readonly import('./records.js').TraceRecord[],
): AttemptUsageObservation[] {
  return records.flatMap((record) => record.attempts ?? [])
}

function routeKey(record: import('./records.js').TraceRecord): string {
  const provider = record.route?.provider.status === 'value' ? record.route.provider.value : ''
  const model = record.route?.model.status === 'value' ? record.route.model.value : ''
  return `${provider}\u0000${model}`
}

function usageOfRoute(
  records: readonly import('./records.js').TraceRecord[],
  key: string,
): RouteUsage {
  const matching = records.filter((record) => routeKey(record) === key)
  const sample = matching[0]
  const provider = sample?.route?.provider
  const model = sample?.route?.model
  const consumption: RouteConsumption[] = matching
    .filter((record) => record.usageObservation !== undefined)
    .sort((left, right) => left.time - right.time || left.seq - right.seq)
    .map((record) => ({
      time: record.time,
      usage: record.usageObservation as RecordedUsage,
    }))
  return {
    ...(provider?.status === 'value' ? { provider: provider.value } : {}),
    ...(model?.status === 'value' ? { model: model.value } : {}),
    resolved: sample?.route?.resolved === true,
    usage: sumRecorded(matching),
    attempts: matching.reduce((sum, record) => sum + (record.attempts?.length ?? 0), 0),
    consumption,
  }
}

function hasInWindowWork(
  entry: ReturnType<typeof episodeWork>,
  window: Window,
  boundaryClosers: ReadonlySet<string>,
): boolean {
  if (clippedSpanMs(entry.episode, window) > 0) return true
  if (entry.activeMs > 0 || entry.childRecords.length > 0 || entry.children.length > 0) return true
  return entry.ownRecords.some(
    (record) => record.time > window.from || !boundaryClosers.has(record.eventType),
  )
}

function episodeOf(entry: ReturnType<typeof episodeWork>, window: Window): ProjectUsageEpisode {
  const attributedRecords = [...entry.ownRecords, ...entry.childRecords]
  const cutoffRecords = entry.episode.records.filter((record) => record.time < window.to)
  const checkpoints: EvidenceCheckpoint[] = cutoffRecords
    .filter((record) => record.checkpointOutcome !== undefined)
    .map((record) => ({
      at: record.time,
      outcome: record.checkpointOutcome === 'done' ? ('done' as const) : ('continue' as const),
      verifiedCount: record.checkpointVerifiedCount ?? 0,
    }))
  const final = outcomeOf(entry.episode.records)
  const finalCheckpoints = checkpointEvidence(entry.episode.records)
  const verified = entry.verified
  return {
    id: entry.episode.id,
    sessionId: entry.episode.sessionId,
    start: entry.episode.start,
    end: entry.episode.end,
    durationMs: clippedSpanMs(entry.episode, window),
    activeMs: entry.activeMs,
    steps: entry.steps,
    toolCalls: entry.toolCalls,
    outcome: entry.outcome,
    verified,
    verifiedResult: entry.outcome === 'completed' && verified,
    checkpoints,
    humanMessages: entry.episode.humanMessages,
    failures: entry.failures,
    children: entry.children.map((child) => child.sessionId),
    usage: sumRecorded(attributedRecords),
    finalOutcome: final.outcome,
    finalVerified: finalCheckpoints.verified > 0,
    finalVerifiedResult: final.outcome === 'completed' && finalCheckpoints.verified > 0,
  }
}

function summarizeOutcomes(
  episodes: readonly ProjectUsageEpisode[],
  outsideWindow: number,
): EvidenceOutcomeSummary {
  const counts = {
    completed: 0,
    verified: 0,
    verifiedResult: 0,
    unverifiedCompleted: 0,
    failed: 0,
    cut: 0,
    blocked: 0,
    other: 0,
    open: 0,
    total: episodes.length,
  }
  for (const episode of episodes) {
    switch (episode.outcome) {
      case 'completed':
        counts.completed += 1
        if (episode.verifiedResult) counts.verifiedResult += 1
        else counts.unverifiedCompleted += 1
        if (episode.verified) counts.verified += 1
        break
      case 'failed':
        counts.failed += 1
        break
      case 'cut':
        counts.cut += 1
        break
      case 'blocked':
        counts.blocked += 1
        break
      case 'open':
        counts.open += 1
        break
      default:
        counts.other += 1
        break
    }
  }
  return {
    ...counts,
    outsideWindow,
    activeMinutes: evidenceDistribution(episodes.map((episode) => episode.activeMs / 60_000)),
    durationMinutes: evidenceDistribution(episodes.map((episode) => episode.durationMs / 60_000)),
    tokensPerEpisode: evidenceDistribution(
      episodes
        .filter((episode) => episode.usage.messagesWithUsage > 0)
        .map(
          (episode) =>
            episode.usage.inputTokens +
            episode.usage.cacheReadTokens +
            episode.usage.cacheWriteTokens +
            episode.usage.outputTokens,
        ),
    ),
  }
}

function inWindowRecord(record: import('./records.js').TraceRecord, window: Window): boolean {
  return record.time >= window.from && record.time < window.to
}

/**
 * Collect presence-aware usage, route, attempt, episode, and coverage evidence
 * for one explicitly bounded project population. The reader, episode ownership,
 * and metrics are shared with the public report; nothing is written.
 */
export async function collectProjectUsageEvidence(
  options: ProjectUsageOptions,
): Promise<ProjectUsageResult> {
  const { root, from, to } = options
  if (!Number.isFinite(from) || !Number.isFinite(to) || from >= to) {
    return {
      ok: false,
      reason: 'invalid window',
      remedy: 'Pass finite half-open bounds with from before to.',
    }
  }
  const listed = await options.query.listSessions()
  const allScope = resolveProjectScope(listed, root, [])
  if (!allScope.ok) return allScope
  const authorized = allScope.scope
  const kind = options.kind ?? 'workload'
  let selected = new Set(authorized.ids)
  if (options.include !== undefined) {
    if (kind !== 'research' || options.include.length === 0) {
      return {
        ok: false,
        reason: 'invalid population',
        remedy: 'Supply an include set only for a confirmed research binding.',
      }
    }
    const include = new Set<string>()
    for (const id of options.include) {
      if (!authorized.ids.has(id as SessionId)) {
        return {
          ok: false,
          reason: 'invalid population',
          remedy: 'The research binding includes a session outside the bound checkout scope.',
        }
      }
      include.add(id)
    }
    const includeIds = new Set([...include] as SessionId[])
    addDescendants(listed, includeIds)
    selected = new Set([...includeIds].filter((id) => authorized.ids.has(id)))
    if (selected.size === 0) {
      return {
        ok: false,
        reason: 'invalid population',
        remedy: 'The confirmed research binding resolved no sessions in the bound checkout scope.',
      }
    }
  }
  const excludedSeeds = new Set([...(options.exclude ?? [])] as SessionId[])
  addDescendants(listed, excludedSeeds)
  let excluded = 0
  for (const id of excludedSeeds) {
    if (selected.delete(id)) excluded += 1
  }
  const read = await readSessions({
    query: options.query,
    range: 'day',
    now: to,
    window: { from, to },
    scope: selected,
    ...(options.cache === undefined ? {} : { cache: options.cache as SessionCache }),
    ...(options.concurrency === undefined ? {} : { concurrency: options.concurrency }),
    ...(options.argumentFields === undefined ? {} : { argumentFields: options.argumentFields }),
  })
  const index = buildEpisodes(
    episodesOf(read.records, read.sessions),
    (options.idleGapMinutes ?? DEFAULT_IDLE_GAP_MINUTES) * 60_000,
  )
  const window = { from, to }
  const boundaryClosers: ReadonlySet<string> = new Set([
    'step/end',
    'turn/end',
    'tool/result',
    'turn/start',
  ])
  const allWork = index.episodes.map((episode) => episodeWork(episode, window))
  const work = allWork.filter((entry) => hasInWindowWork(entry, window, boundaryClosers))
  const attributedRecords = work.flatMap((entry) => [...entry.ownRecords, ...entry.childRecords])
  const attributedKeys = new Set(
    attributedRecords.map((record) => `${record.sessionId}\u0000${String(record.seq)}`),
  )
  const unlinkedIds = new Set(index.unlinked.map((entry) => entry.sessionId))
  const unlinkedRecords = read.records.filter(
    (record) => inWindowRecord(record, window) && unlinkedIds.has(record.sessionId),
  )
  const outsideRecords = read.records.filter(
    (record) =>
      inWindowRecord(record, window) &&
      !attributedKeys.has(`${record.sessionId}\u0000${String(record.seq)}`) &&
      !unlinkedIds.has(record.sessionId),
  )
  const attributedUsage = sumRecorded(attributedRecords)
  const ownUsage = sumRecorded(work.flatMap((entry) => entry.ownRecords))
  const childUsage = sumRecorded(work.flatMap((entry) => entry.childRecords))
  const outsideBySession = new Map<string, import('./records.js').TraceRecord[]>()
  for (const record of outsideRecords) {
    const list = outsideBySession.get(record.sessionId) ?? []
    list.push(record)
    outsideBySession.set(record.sessionId, list)
  }
  const unlinkedBySession = new Map<string, import('./records.js').TraceRecord[]>()
  for (const record of unlinkedRecords) {
    const list = unlinkedBySession.get(record.sessionId) ?? []
    list.push(record)
    unlinkedBySession.set(record.sessionId, list)
  }
  const unlinked: UnlinkedChildEvidence[] = index.unlinked
    .filter((entry) => unlinkedBySession.has(entry.sessionId))
    .map((entry) => {
      const records = unlinkedBySession.get(entry.sessionId) ?? []
      return {
        sessionId: entry.sessionId,
        parentSession: entry.parentSession,
        usage: sumRecorded(records),
        attempts: allAttempts(records),
      }
    })
  const attemptSummary = summarizeAttempts(attributedRecords)
  const attributedAttempts = allAttempts(attributedRecords)
  const unresolvedAttempts = attributedAttempts.filter((attempt) => attempt.kind === 'ambiguous')
  const attributableAttempts = attributedAttempts.filter(
    (attempt) => attempt.kind === 'independent-delta' || attempt.kind === 'cumulative',
  )
  const assistantRecords = attributedRecords.filter(
    (record) => record.eventType === 'assistant/message',
  )
  const routeKeys = [...new Set(assistantRecords.map(routeKey))].sort()
  const routes = routeKeys.map((key) => usageOfRoute(assistantRecords, key))
  const coverageBase = usageCoverage(attributedRecords, window)
  const messages = assistantRecords.length
  const complete = assistantRecords.filter(
    (record) => record.usageObservation !== undefined && isCompleteUsage(record.usageObservation),
  ).length
  const resolvedRoutes = assistantRecords.filter((record) => record.route?.resolved === true).length
  const attempted = attributableAttempts.length + unresolvedAttempts.length
  const sortedWork = [...work].sort((left, right) => right.episode.start - left.episode.start)
  const cohortWork = work.filter((entry) => startsIn(entry.episode, window))
  const allEpisodes = [...cohortWork]
    .sort((left, right) => right.episode.start - left.episode.start)
    .map((entry) => episodeOf(entry, window))
  const episodes = allEpisodes.slice(0, EVIDENCE_EPISODE_LIMIT)
  const outcomes = summarizeOutcomes(
    allEpisodes,
    sortedWork.filter((entry) => !startsIn(entry.episode, window)).length,
  )
  const cohortRecords = cohortWork.flatMap((entry) => [...entry.ownRecords, ...entry.childRecords])
  const cohortAssistant = cohortRecords.filter((record) => record.eventType === 'assistant/message')
  const cohortRoutes = [...new Set(cohortAssistant.map(routeKey))]
    .sort()
    .map((key) => usageOfRoute(cohortAssistant, key))
  const cohortComplete = cohortAssistant.filter(
    (record) => record.usageObservation !== undefined && isCompleteUsage(record.usageObservation),
  ).length
  const cohortUsage = {
    usage: sumRecorded(cohortRecords),
    routes: cohortRoutes,
    attempts: summarizeAttempts(cohortRecords).summary,
    componentCoverage: cohortAssistant.length === 0 ? 0 : cohortComplete / cohortAssistant.length,
  }
  const configured = options.rows ?? []
  const configuredRows = configured.map(testableRow)
  const seenRows = new Set<string>()
  const rowSource = configured.length > 0 ? configuredRows : builtinRows(read.records)
  const signalRows = rowSource.filter((entry) => {
    if (seenRows.has(entry.row.id)) return false
    seenRows.add(entry.row.id)
    return true
  })
  const scored = buildScorecards(
    signalRows,
    cohortWork,
    options.minEpisodes ?? DEFAULT_MIN_EPISODES,
    { cohorts: true },
  )
  const rankedComparisons = [...scored].sort((left, right) => {
    const leftReady = left.matched && !left.insufficient ? 0 : 1
    const rightReady = right.matched && !right.insufficient ? 0 : 1
    return (
      leftReady - rightReady || (left.rowId < right.rowId ? -1 : left.rowId > right.rowId ? 1 : 0)
    )
  })
  const comparisons: DetailedScorecard[] = rankedComparisons.slice(0, EVIDENCE_COMPARISON_LIMIT)
  const omittedComparisons = Math.max(0, rankedComparisons.length - comparisons.length)
  const coverage: EvidenceCoverage = {
    steps: coverageBase.steps,
    stepsWithUsage: coverageBase.stepsWithUsage,
    messages: coverageBase.messages,
    messagesWithUsage: coverageBase.messagesWithUsage,
    stepCoverage: coverageBase.stepCoverage,
    messageCoverage: coverageBase.messageCoverage,
    componentCoverage: messages === 0 ? 0 : complete / messages,
    routeCoverage: messages === 0 ? 0 : resolvedRoutes / messages,
    attemptCoverage: attempted === 0 ? 0 : attributableAttempts.length / attempted,
    outcomeCoverage:
      allEpisodes.length === 0
        ? 0
        : allEpisodes.filter((episode) => episode.outcome !== 'open').length / allEpisodes.length,
    coverage: Math.min(coverageBase.coverage, messages === 0 ? 0 : complete / messages),
  }
  const sessions = new Set(
    read.records
      .filter((record) => inWindowRecord(record, window))
      .map((record) => record.sessionId),
  )
  const evidence: ProjectUsageEvidence = {
    root: authorized.root,
    window,
    population: {
      root: authorized.root,
      from,
      to,
      ...(options.include === undefined ? {} : { include: [...options.include] }),
      ...(options.exclude === undefined ? {} : { exclude: [...options.exclude] }),
      kind,
    },
    sessions: sessions.size,
    excluded,
    unlinkedChildren: index.unlinked.length,
    episodes,
    omittedEpisodes: Math.max(0, cohortWork.length - EVIDENCE_EPISODE_LIMIT),
    usage: {
      attributed: attributedUsage,
      own: ownUsage,
      children: childUsage,
      outsideEpisodes: sumRecorded(outsideRecords),
      unlinked: sumRecorded(unlinkedRecords),
      attempts: attemptSummary.summary,
    },
    routes,
    comparisons,
    omittedComparisons,
    outcomes,
    cohort: cohortUsage,
    attempts: attributableAttempts.concat(unresolvedAttempts),
    unlinked,
    outsideEpisodes: [...outsideBySession.entries()]
      .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
      .map(([sessionId, records]) => ({ sessionId, usage: sumRecorded(records) })),
    coverage,
    sessionsWithUsage: sessions.size,
  }
  return { ok: true, evidence }
}
