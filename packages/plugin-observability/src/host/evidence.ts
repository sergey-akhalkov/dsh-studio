import type { SessionId } from '@deepseek-ai/dsh-session'
import type { SessionRecord } from '@deepseek-ai/dsh-session-query'
import type { SessionCache } from './cache.js'
import type { Episode, EpisodeOutcome } from './episodes.js'
import {
  buildEpisodes,
  clipIntervals,
  DEFAULT_IDLE_GAP_MINUTES,
  episodesOf,
  intervalLength,
} from './episodes.js'
import type { UsageCoverage, Window } from './metrics.js'
import { distribution, episodeWork, percentile, usageCoverage } from './metrics.js'
import { addDescendants, readSessions, type SessionQueryService } from './reader.js'
import { type ArgumentFieldMap, normalizedPath, pathIsWithin } from './records.js'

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

/**
 * A percentile set. An empty sample reports `n` only: a missing sample is
 * unknown, never a zero percentile.
 */
export interface EvidenceDistribution {
  readonly n: number
  readonly p50?: number
  readonly p90?: number
  readonly p95?: number
}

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
  }
  return { ok: true, evidence }
}
