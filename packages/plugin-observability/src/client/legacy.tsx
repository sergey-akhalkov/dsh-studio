import type { ReactNode } from 'react'
import type { EpisodeOutcome } from '../host/episodes.js'
import type { HypothesisMetric, HypothesisStatus } from '../host/hypotheses.js'
import type {
  EpisodeReport,
  Finding,
  HypothesisResult,
  ProcessComparison,
  ProcessSummary,
  ProcessTimelineData,
  Report,
  ReportRow,
  Scorecard,
} from '../host/report.js'
import {
  categoryBand,
  counted,
  ERRORS_PANEL_ID,
  formatTime,
  type Translate,
  timeScale,
  useChartWidth,
} from './detail.js'

export const SUB_VIEWS = ['overview', 'plugins', 'tasks', 'hypotheses'] as const

/** One section of the view; the Conversation view stays the only top-level tab. */
export type SubView = (typeof SUB_VIEWS)[number]

/** Episodes the Tasks table renders; the report is capped at the same bound. */
export const EPISODE_TABLE_LIMIT = 200

// shortcut: the report carries no configured minEpisodes; 10 matches the shipped default,
// upgrade once the report exposes the configured minimum.
export const MIN_EPISODES = 10

/** A short-lived client cache: switching tabs shows the last report at once. */
const _REPORT_CACHE_MS = 30_000
const _reportCache = new Map<string, { at: number; report: Report }>()

const SUB_VIEW_KEYS: Record<SubView, string> = {
  overview: 'tab.overview',
  plugins: 'tab.plugins',
  tasks: 'tab.tasks',
  hypotheses: 'tab.hypotheses',
}

const OUTCOME_KEYS: Record<EpisodeOutcome, string> = {
  completed: 'outcome.completed',
  failed: 'outcome.failed',
  cut: 'outcome.cut',
  blocked: 'outcome.blocked',
  other: 'outcome.other',
  open: 'outcome.open',
}

type ScorecardStatus = 'not applicable' | 'insufficient' | 'error' | 'silent' | 'active'

const SCORECARD_STATUS_KEYS: Record<ScorecardStatus, string> = {
  'not applicable': 'scorecard.notApplicable',
  insufficient: 'scorecard.insufficient',
  error: 'scorecard.error',
  silent: 'scorecard.silent',
  active: 'scorecard.active',
}

const METRIC_KEYS: Record<HypothesisMetric, string> = {
  'verified-completion-rate': 'hypothesis.metric.verifiedCompletionRate',
  'tokens-per-episode': 'hypothesis.metric.tokensPerEpisode',
  'context-tokens-per-step': 'hypothesis.metric.contextTokensPerStep',
  'active-minutes-per-episode': 'hypothesis.metric.activeMinutesPerEpisode',
  'steps-per-human-message': 'hypothesis.metric.stepsPerHumanMessage',
  'human-messages-per-completed-goal': 'hypothesis.metric.humanMessagesPerCompletedGoal',
  'delegate-rate': 'hypothesis.metric.delegateRate',
  'checkpoint-coverage': 'hypothesis.metric.checkpointCoverage',
  'parallel-share': 'hypothesis.metric.parallelShare',
  'remedy-resolution': 'hypothesis.metric.remedyResolution',
  'failure-rate': 'hypothesis.metric.failureRate',
}

const HYPOTHESIS_STATUS_KEYS: Record<HypothesisStatus, string> = {
  collecting: 'hypothesis.status.collecting',
  supported: 'hypothesis.status.supported',
  refuted: 'hypothesis.status.refuted',
  inconclusive: 'hypothesis.status.inconclusive',
}

export function KpiStrip({
  report,
  t,
  onRevealFailures,
}: {
  report: Report
  t: Translate
  onRevealFailures?: () => void
}): ReactNode {
  const cards: ReadonlyArray<{ key: string; value: number; tone?: 'error' }> = [
    { key: 'turns', value: report.totals.turns },
    { key: 'steps', value: report.totals.steps },
    { key: 'toolCalls', value: report.totals.toolCalls },
    {
      key: 'failures',
      value: report.failureTotals.total,
      ...(report.failureTotals.total > 0 ? { tone: 'error' as const } : {}),
    },
  ]
  return (
    <section className="dsh-obs-kpis">
      {cards.map((card) => {
        const content = (
          <>
            <span className="dsh-obs-kpi-label">{t(`kpi.${card.key}`)}</span>
            <span className="dsh-obs-kpi-value">{card.value}</span>
          </>
        )
        return card.key === 'failures' && onRevealFailures !== undefined ? (
          <button
            key={card.key}
            type="button"
            className="dsh-obs-kpi"
            data-kpi={card.key}
            data-tone={card.tone}
            aria-controls={ERRORS_PANEL_ID}
            onClick={onRevealFailures}
          >
            {content}
          </button>
        ) : (
          <div key={card.key} className="dsh-obs-kpi" data-kpi={card.key} data-tone={card.tone}>
            {content}
          </div>
        )
      })}
    </section>
  )
}

/** One span of activity inside a turn. */
export interface TimelineSpan {
  readonly from: number
  readonly to: number
}

/** One turn as the session timeline receives it. */
export interface TimelineTurn {
  readonly turn: number
  readonly start: number
  readonly end: number
  readonly steps: readonly TimelineSpan[]
  readonly tools: readonly TimelineSpan[]
  readonly human: readonly number[]
  readonly errors: readonly number[]
  /** Recorded step starts, including a step that has not ended yet. */
  readonly stepsCount?: number
  /** Recorded tool calls, including a call whose result has not arrived. */
  readonly callsCount?: number
  /** Overrides the compact row's "Turn n" label for an episode-wide lane set. */
  readonly rowLabel?: string
}

/** Compact wall clock for the time axis and chart tooltips. */
function clock(time: number): string {
  return new Date(time).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
}

/** Turn length as minutes and seconds, never as a raw millisecond count. */
function formatDuration(ms: number, t: Translate): string {
  const total = Math.max(0, Math.round(ms / 1000))
  const minutes = Math.floor(total / 60)
  const seconds = total % 60
  return minutes === 0
    ? `${String(seconds)}${t('timeline.second')}`
    : `${String(minutes)}${t('timeline.minute')} ${String(seconds)}${t('timeline.second')}`
}

/**
 * Session activity against time: steps, tools, human messages, and errors on
 * four lanes, then one compact row per turn. Bars carry time and counts only.
 */
export function SessionTimeline({
  from,
  to,
  turns,
  width,
  t,
}: {
  from: number
  to: number
  turns: readonly TimelineTurn[]
  width?: number
  t: Translate
}): ReactNode {
  const measured = useChartWidth()
  const chartWidthPx = width ?? measured.width
  const height = 96
  const pad = { left: 46, right: 8, top: 4, bottom: 18 }
  const plotWidth = Math.max(0, chartWidthPx - pad.left - pad.right)
  const laneHeight = (height - pad.top - pad.bottom) / 4
  const scale = timeScale(from, to, plotWidth)
  const at = (time: number): number => pad.left + scale(time)
  const laneY = (index: number): number => pad.top + laneHeight * (index + 0.5)
  const visible = (span: TimelineSpan): boolean => span.to >= from && span.from <= to
  const barLength = (span: TimelineSpan): number => Math.max(1, at(span.to) - at(span.from))
  const timeVisible = (time: number): boolean => time >= from && time <= to
  const laneLabels = [
    t('timeline.laneSteps'),
    t('timeline.laneTools'),
    t('timeline.laneHuman'),
    t('timeline.laneErrors'),
  ]
  const ticks = [...new Set([from, from + (to - from) / 2, to])]
  const activity = turns.some(
    (turn) =>
      turn.steps.length > 0 ||
      turn.tools.length > 0 ||
      turn.human.length > 0 ||
      turn.errors.length > 0 ||
      (turn.stepsCount ?? 0) > 0 ||
      (turn.callsCount ?? 0) > 0,
  )
  return (
    <section className="dsh-obs-panel">
      <header className="dsh-obs-panel-head">
        <h2>{t('timeline.title')}</h2>
      </header>
      <svg
        ref={width === undefined ? measured.ref : undefined}
        className="dsh-obs-timeline-chart"
        viewBox={`0 0 ${String(chartWidthPx)} ${String(height)}`}
        role="img"
        aria-label={t('timeline.title')}
      >
        {laneLabels.map((label, index) => (
          <text
            key={`lane-${String(index)}`}
            className="dsh-obs-tl-label"
            x={2}
            y={laneY(index) + 4}
          >
            {label}
          </text>
        ))}
        {turns.flatMap((turn, turnIndex) => [
          ...turn.steps.filter(visible).map((span, index) => (
            <rect
              key={`${String(turnIndex)}:step:${String(index)}`}
              className="dsh-obs-tl-bar"
              data-tone="steps"
              x={at(span.from)}
              y={laneY(0) - 3}
              width={barLength(span)}
              height={6}
            >
              <title>{`${clock(span.from)}–${clock(span.to)} · ${counted(1, t('timeline.step'))}`}</title>
            </rect>
          )),
          ...turn.tools.filter(visible).map((span, index) => (
            <rect
              key={`${String(turnIndex)}:tool:${String(index)}`}
              className="dsh-obs-tl-bar"
              data-tone="tools"
              x={at(span.from)}
              y={laneY(1) - 3}
              width={barLength(span)}
              height={6}
            >
              <title>{`${clock(span.from)}–${clock(span.to)} · ${counted(1, t('timeline.call'))}`}</title>
            </rect>
          )),
          ...turn.human.filter(timeVisible).map((time, index) => (
            <line
              key={`${String(turnIndex)}:human:${String(index)}`}
              className="dsh-obs-tl-tick"
              data-tone="human"
              x1={at(time)}
              x2={at(time)}
              y1={laneY(2) - 5}
              y2={laneY(2) + 5}
            >
              <title>{`${clock(time)} · ${counted(1, t('timeline.humanMessage'))}`}</title>
            </line>
          )),
          ...turn.errors.filter(timeVisible).map((time, index) => (
            <line
              key={`${String(turnIndex)}:error:${String(index)}`}
              className="dsh-obs-tl-tick"
              data-tone="errors"
              x1={at(time)}
              x2={at(time)}
              y1={laneY(3) - 5}
              y2={laneY(3) + 5}
            >
              <title>{`${clock(time)} · ${counted(1, t('timeline.error'))}`}</title>
            </line>
          )),
        ])}
        {ticks.map((time, index) => (
          <text
            key={`axis-${String(time)}`}
            className="dsh-obs-axis"
            x={at(time)}
            y={height - 5}
            textAnchor={index === 0 ? 'start' : index === ticks.length - 1 ? 'end' : 'middle'}
          >
            {clock(time)}
          </text>
        ))}
        {activity ? null : (
          <text
            className="dsh-obs-chart-empty"
            x={pad.left + plotWidth / 2}
            y={laneY(1.5)}
            textAnchor="middle"
          >
            {t('timeline.empty')}
          </text>
        )}
      </svg>
      <ol className="dsh-obs-turn-rows">
        {turns.map((turn, index) => (
          <li
            key={`${String(turn.turn)}:${String(index)}`}
            className="dsh-obs-turn-row"
            data-turn={turn.turn}
          >
            <span>{turn.rowLabel ?? `${t('timeline.turn')} ${String(turn.turn)}`}</span>
            <span>{formatDuration(turn.end - turn.start, t)}</span>
            <span>{counted(turn.stepsCount ?? turn.steps.length, t('timeline.step'))}</span>
            <span>{counted(turn.callsCount ?? turn.tools.length, t('timeline.call'))}</span>
            <span {...(turn.errors.length > 0 ? { 'data-tone': 'error' } : {})}>
              {counted(turn.errors.length, t('timeline.error'))}
            </span>
          </li>
        ))}
      </ol>
    </section>
  )
}

/** Event and error counts per range bucket, at most 24 px per bar. */
export function RangeSeries({
  labels,
  counts,
  errors,
  t,
}: {
  labels: readonly string[]
  counts: readonly number[]
  errors: readonly number[]
  t: Translate
}): ReactNode {
  const { ref: measureRef, width } = useChartWidth()
  const height = 140
  const pad = { left: 28, right: 10, top: 10, bottom: 22 }
  const plotWidth = Math.max(0, width - pad.left - pad.right)
  const plotHeight = height - pad.top - pad.bottom
  const baseline = pad.top + plotHeight
  const values = counts.map((count) => Math.max(0, count))
  const max = Math.max(1, ...values)
  const { band, bar, offset } = categoryBand(values.length, plotWidth, 24)
  const labelIndexes = [
    ...new Set([0, Math.floor((labels.length - 1) / 2), labels.length - 1]),
  ].filter((index) => index >= 0 && index < labels.length)
  const empty = values.length === 0 || values.every((value) => value === 0)
  return (
    <section className="dsh-obs-panel">
      <header className="dsh-obs-panel-head">
        <h2>{t('series.title')}</h2>
        <div className="dsh-obs-legend">
          <span className="dsh-obs-legend-item">
            <i className="dsh-obs-swatch" data-tone="events" aria-hidden="true" />
            {t('legend.events')}
          </span>
          <span className="dsh-obs-legend-item">
            <i className="dsh-obs-swatch" data-tone="errors" aria-hidden="true" />
            {t('legend.errors')}
          </span>
        </div>
      </header>
      <svg
        ref={measureRef}
        className="dsh-obs-series-chart"
        viewBox={`0 0 ${String(width)} ${String(height)}`}
        role="img"
        aria-label={t('series.title')}
      >
        {values.map((count, index) => {
          const failed = Math.min(count, Math.max(0, errors[index] ?? 0))
          const totalHeight = (count / max) * plotHeight
          const errorHeight = (failed / max) * plotHeight
          const label = labels[index] ?? String(index + 1)
          const x = pad.left + index * band + offset
          return (
            <g key={`${label}:${String(index)}`}>
              <title>{`${label}: ${String(count)} ${t('chart.events')} · ${String(failed)} ${t('chart.errors')}`}</title>
              {count > failed ? (
                <rect
                  className="dsh-obs-bar"
                  data-tone="events"
                  x={x}
                  y={baseline - totalHeight + errorHeight}
                  width={bar}
                  height={totalHeight - errorHeight}
                />
              ) : null}
              {errorHeight > 0 ? (
                <rect
                  className="dsh-obs-bar"
                  data-tone="errors"
                  x={x}
                  y={baseline - totalHeight}
                  width={bar}
                  height={errorHeight}
                />
              ) : null}
            </g>
          )
        })}
        {labelIndexes.map((index) => (
          <text
            key={`label-${String(index)}`}
            className="dsh-obs-axis"
            x={pad.left + index * band + band / 2}
            y={height - 6}
            textAnchor={index === 0 ? 'start' : index === values.length - 1 ? 'end' : 'middle'}
          >
            {labels[index] ?? ''}
          </text>
        ))}
        {empty ? (
          <text
            className="dsh-obs-chart-empty"
            x={pad.left + plotWidth / 2}
            y={pad.top + plotHeight / 2}
            textAnchor="middle"
          >
            {t('series.empty')}
          </text>
        ) : null}
      </svg>
    </section>
  )
}

/** One line of the process summary table. */
interface ProcessMetricRow {
  readonly key: string
  readonly label: string
  readonly value: (summary: ProcessSummary) => string
}

/** A percentile pair with its sample size; an empty sample reads absent, never zero. */
function processDistributionText(
  distribution: ProcessSummary['timeToFirstWorker'],
  kind: 'minutes' | 'steps',
  t: Translate,
): string {
  if (distribution.n === 0) return '—'
  const show = (value: number): string =>
    kind === 'minutes'
      ? minutesText(value / 60_000, t)
      : `${String(Math.round(value))} ${t('unit.steps')}`
  return `${t('process.p50')} ${show(distribution.p50)} · ${t('process.p90')} ${show(distribution.p90)} · ${t('process.n')} ${String(distribution.n)}`
}

/** The summary's metrics in table order. */
function processMetricRows(t: Translate): readonly ProcessMetricRow[] {
  return [
    {
      key: 'workers',
      label: 'process.workers',
      value: (summary) => String(summary.workers),
    },
    {
      key: 'episodesWithWorker',
      label: 'process.episodesWithWorker',
      value: (summary) => String(summary.episodesWithWorker),
    },
    {
      key: 'activations',
      label: 'process.activations',
      value: (summary) => String(summary.activations),
    },
    {
      key: 'maxConcurrency',
      label: 'process.maxConcurrency',
      value: (summary) => String(summary.maxConcurrency),
    },
    {
      key: 'timeToFirst',
      label: 'process.timeToFirst',
      value: (summary) => processDistributionText(summary.timeToFirstWorker, 'minutes', t),
    },
    {
      key: 'stepsBetween',
      label: 'process.stepsBetween',
      value: (summary) => processDistributionText(summary.stepsBetweenReflections, 'steps', t),
    },
    {
      key: 'reflectionsPerEpisode',
      label: 'process.reflectionsPerEpisode',
      value: (summary) =>
        summary.reflectionsPerEpisode === undefined
          ? '—'
          : summary.reflectionsPerEpisode.toFixed(1),
    },
    {
      key: 'reflectionCoverage',
      label: 'process.reflectionCoverage',
      value: (summary) =>
        summary.reflectionCoverage === undefined ? '—' : percent(summary.reflectionCoverage),
    },
  ]
}

/** The comparison's source, named rather than implied. */
function processBasisLabel(basis: ProcessComparison['basis'], t: Translate): string {
  if (basis === 'intervention date') return t('process.basisIntervention')
  return t(
    basis === 'previous equal window' ? 'baseline.previousWindow' : 'baseline.previousSession',
  )
}

/** The declared intervention date, as the reader configured it. */
function formatIntervention(time: number): string {
  return new Date(time).toLocaleDateString()
}

/**
 * Worker concurrency over time as a step line, with decomposition and
 * reflection markers on the same axis and the step-rate strip below. Titles
 * carry time and counts only.
 */
export function ProcessTimeline({
  process,
  labels,
  t,
}: {
  process: ProcessTimelineData
  labels: readonly string[]
  t: Translate
}): ReactNode {
  const measured = useChartWidth()
  const width = measured.width
  const height = 170
  const pad = { left: 44, right: 8, top: 8, bottom: 18 }
  const plotWidth = Math.max(0, width - pad.left - pad.right)
  const scale = timeScale(process.from, process.to, plotWidth)
  const at = (time: number): number => pad.left + scale(time)
  const concurrencyTop = pad.top
  const concurrencyBottom = 98
  const stripTop = 116
  const stripBottom = 140
  // The scale may be normalised, but the axis and the line's title state the
  // absolute worker count so one worker never looks like two.
  const peak = Math.max(0, ...process.concurrency.map((point) => point.active))
  const maxActive = Math.max(1, peak)
  const activeY = (active: number): number =>
    concurrencyBottom - (Math.max(0, active) / maxActive) * (concurrencyBottom - concurrencyTop)
  const ordered = [...process.concurrency].sort((left, right) => left.time - right.time)
  const stepPath =
    ordered.length === 0
      ? undefined
      : `M ${String(at(process.from))} ${String(activeY(0))}${ordered
          .map((point) => ` H ${String(at(point.time))} V ${String(activeY(point.active))}`)
          .join('')} H ${String(at(process.to))}`
  const maxSteps = Math.max(1, ...process.stepRate.map((bucket) => bucket.steps))
  const band = process.stepRate.length === 0 ? 0 : plotWidth / process.stepRate.length
  const ticks = [
    ...new Set([process.from, process.from + (process.to - process.from) / 2, process.to]),
  ]
  return (
    <svg
      ref={measured.ref}
      className="dsh-obs-process-chart"
      viewBox={`0 0 ${String(width)} ${String(height)}`}
      role="img"
      aria-label={t('process.title')}
    >
      <text className="dsh-obs-tl-label" x={2} y={concurrencyTop + 10}>
        {t('process.activeWorkers')}
      </text>
      <text className="dsh-obs-tl-label" x={2} y={stripTop + 16}>
        {t('process.stepRate')}
      </text>
      {Array.from({ length: peak + 1 }, (_unused, workers) => (
        <text
          key={`workers-${String(workers)}`}
          className="dsh-obs-axis dsh-obs-process-tick"
          x={pad.left - 4}
          y={activeY(workers) + 4}
          textAnchor="end"
        >
          {String(workers)}
        </text>
      ))}
      {stepPath === undefined ? null : (
        <path className="dsh-obs-process-line" d={stepPath}>
          <title>
            {`${t('process.activeWorkers')}: ${t('process.maxConcurrency')} ${String(peak)}`}
          </title>
        </path>
      )}
      {process.decomposition.map((marker, index) => (
        <line
          key={`decomposition-${String(index)}`}
          className="dsh-obs-process-marker"
          data-tone="decomposition"
          x1={at(marker.time)}
          x2={at(marker.time)}
          y1={concurrencyTop}
          y2={concurrencyBottom}
        >
          <title>
            {`${formatTime(marker.time)} · ${t('process.decomposition')} · ${String(marker.workers)} ${t('process.workers')} · ${marker.episodeId}`}
          </title>
        </line>
      ))}
      {process.reflections.map((marker, index) => (
        <line
          key={`reflection-${String(index)}`}
          className="dsh-obs-process-marker"
          data-tone="reflection"
          x1={at(marker.time)}
          x2={at(marker.time)}
          y1={concurrencyTop}
          y2={concurrencyBottom}
        >
          <title>
            {`${formatTime(marker.time)} · ${t('process.reflection')} · ${marker.outcome} · ${String(marker.stepsSince)} ${t('process.stepsSince')} · ${marker.episodeId}`}
          </title>
        </line>
      ))}
      {process.stepRate.map((bucket, index) => {
        // Calendar buckets carry their real bounds and share the markers' time
        // scale; turn buckets (0/0) keep the even index layout.
        const timed = bucket.from > 0 && bucket.to > 0
        const x = timed ? at(bucket.from) : pad.left + index * band
        const width = timed ? Math.max(1, at(bucket.to) - x - 1) : Math.max(1, band - 1)
        const top = stripBottom - (Math.max(0, bucket.steps) / maxSteps) * (stripBottom - stripTop)
        return (
          <rect
            key={`bucket-${String(index)}`}
            className="dsh-obs-process-step"
            x={x}
            y={top}
            width={width}
            height={stripBottom - top}
          >
            <title>{`${labels[index] ?? String(index + 1)}: ${String(bucket.steps)} ${t('unit.steps')}`}</title>
          </rect>
        )
      })}
      {ticks.map((time, index) => (
        <text
          key={`axis-${String(time)}`}
          className="dsh-obs-axis"
          x={at(time)}
          y={height - 5}
          textAnchor={index === 0 ? 'start' : index === ticks.length - 1 ? 'end' : 'middle'}
        >
          {clock(time)}
        </text>
      ))}
      {process.summary.workers === 0 ? (
        <text
          className="dsh-obs-chart-empty"
          x={pad.left + plotWidth / 2}
          y={(concurrencyTop + concurrencyBottom) / 2}
          textAnchor="middle"
        >
          {t('process.noWorkers')}
        </text>
      ) : null}
    </svg>
  )
}

/** The compact process summary: one row per metric, before/after when compared. */
export function ProcessSummaryTable({
  process,
  t,
}: {
  process: ProcessTimelineData
  t: Translate
}): ReactNode {
  const comparison = process.comparison
  const rows = processMetricRows(t)
  const episodes = (summary: ProcessSummary): string =>
    `${String(summary.episodes)} ${t('process.episodes')}`
  return (
    <table
      className="dsh-obs-table dsh-obs-process-summary"
      data-insufficient={comparison?.status === 'insufficient' ? 'true' : undefined}
    >
      <thead>
        <tr>
          <th>{t('process.metric')}</th>
          {comparison === undefined ? (
            <th>{`${t('process.value')} (${episodes(process.summary)})`}</th>
          ) : (
            <>
              <th>{`${t('process.after')} (${episodes(comparison.after.summary)})`}</th>
              <th>{`${t('process.before')} (${episodes(comparison.before.summary)})`}</th>
            </>
          )}
        </tr>
      </thead>
      <tbody>
        {rows.map((row) => (
          <tr key={row.key} data-process-metric={row.key}>
            <td>{t(row.label)}</td>
            {comparison === undefined ? (
              <td>{row.value(process.summary)}</td>
            ) : (
              <>
                <td>{row.value(comparison.after.summary)}</td>
                <td>{row.value(comparison.before.summary)}</td>
              </>
            )}
          </tr>
        ))}
      </tbody>
    </table>
  )
}

/** The Overview's Process panel: one time axis, its markers, and the summary. */
export function ProcessPanel({
  process,
  labels,
  t,
}: {
  process: ProcessTimelineData
  labels: readonly string[]
  t: Translate
}): ReactNode {
  const comparison = process.comparison
  // The configured date is printed whenever present, including the empty state.
  const intervention =
    comparison?.interventionAt === undefined ? null : (
      <p className="dsh-obs-muted" data-process-intervention="true">
        {`${t('process.interventionAt')}: ${formatIntervention(comparison.interventionAt)}`}
      </p>
    )
  if (process.summary.episodes === 0) {
    return (
      <section className="dsh-obs-panel" aria-label={t('process.title')} data-process="empty">
        <header className="dsh-obs-panel-head">
          <h2>{t('process.title')}</h2>
        </header>
        <p className="dsh-obs-muted">{t('process.empty')}</p>
        {intervention}
      </section>
    )
  }
  return (
    <section className="dsh-obs-panel" aria-label={t('process.title')} data-process="timeline">
      <header className="dsh-obs-panel-head">
        <h2>{t('process.title')}</h2>
        <div className="dsh-obs-legend">
          <span className="dsh-obs-legend-item">
            <i className="dsh-obs-swatch" data-tone="workers" aria-hidden="true" />
            {t('process.activeWorkers')}
          </span>
          <span className="dsh-obs-legend-item">
            <i className="dsh-obs-swatch" data-tone="decomposition" aria-hidden="true" />
            {t('process.decomposition')}
          </span>
          <span className="dsh-obs-legend-item">
            <i className="dsh-obs-swatch" data-tone="reflection" aria-hidden="true" />
            {t('process.reflection')}
          </span>
        </div>
      </header>
      <ProcessTimeline process={process} labels={labels} t={t} />
      {comparison === undefined ? null : (
        <p
          className="dsh-obs-muted"
          data-process-comparison={comparison.basis}
          data-process-status={comparison.status}
        >
          {`${t('process.comparison')} ${processBasisLabel(comparison.basis, t)} · ${comparison.label}`}
        </p>
      )}
      {intervention}
      <ProcessSummaryTable process={process} t={t} />
      {process.summary.decompositionObserved ? null : (
        <p className="dsh-obs-muted">{t('process.noDecomposition')}</p>
      )}
    </section>
  )
}

/** One stacked inline SVG bar for the cache-read, input, and output token mix. */
export function TokenMix({
  cacheRead,
  input,
  output,
  t,
}: {
  cacheRead: number
  input: number
  output: number
  t: Translate
}): ReactNode {
  const parts = [
    { key: 'cacheRead', label: t('tokens.cacheRead'), value: Math.max(0, cacheRead) },
    { key: 'input', label: t('tokens.input'), value: Math.max(0, input) },
    { key: 'output', label: t('tokens.output'), value: Math.max(0, output) },
  ]
  const total = parts.reduce((sum, part) => sum + part.value, 0)
  const share = (value: number): number => (total === 0 ? 0 : (value * 100) / total)
  let filled = 0
  const segments = parts.map((part) => {
    const before = filled
    filled += share(part.value)
    return { ...part, x: before, width: share(part.value) }
  })
  const caption = parts
    .map((part) => `${part.label} ${String(Math.round(share(part.value)))}%`)
    .join(' · ')
  return (
    <section className="dsh-obs-panel">
      <header className="dsh-obs-panel-head">
        <h2>{t('tokens.title')}</h2>
      </header>
      <div className="dsh-obs-token-track">
        <svg
          className="dsh-obs-token-bar"
          height={10}
          role="img"
          aria-label={`${t('tokens.title')}: ${caption}`}
        >
          {segments.map((segment) =>
            segment.width > 0 ? (
              <rect
                key={segment.key}
                data-tone={segment.key}
                x={`${String(segment.x)}%`}
                y={0}
                width={`${String(segment.width)}%`}
                height={10}
              />
            ) : null,
          )}
        </svg>
      </div>
      <p className="dsh-obs-token-caption">
        {parts.map((part, index) => (
          <span key={part.key} className="dsh-obs-token-key">
            {index > 0 ? ' · ' : ''}
            <i className="dsh-obs-swatch" data-tone={part.key} aria-hidden="true" />
            {`${part.label} ${String(Math.round(share(part.value)))}%`}
          </span>
        ))}
      </p>
      {total === 0 ? <p className="dsh-obs-muted">{t('tokens.empty')}</p> : null}
    </section>
  )
}

const EPISODE_OUTCOMES: readonly EpisodeOutcome[] = [
  'completed',
  'failed',
  'cut',
  'blocked',
  'other',
  'open',
]

function shortSessionId(sessionId: string): string {
  return sessionId.slice(0, 8)
}

function percent(value: number | undefined): string {
  return value === undefined ? '—' : `${String(Math.round(value * 100))}%`
}

function minutesText(value: number, t: Translate): string {
  return `${value.toFixed(1)} ${t('unit.minutes')}`
}

/** The section tabs: one Conversation view, four selectable bodies. */
export function SubViewTabs({
  view,
  t,
  onView,
}: {
  view: SubView
  t: Translate
  onView: (view: SubView) => void
}): ReactNode {
  const index = SUB_VIEWS.indexOf(view)
  const select = (next: number): void => {
    const option = SUB_VIEWS[(next + SUB_VIEWS.length) % SUB_VIEWS.length]
    if (option === undefined) return
    onView(option)
    // Roving focus: the newly selected tab keeps the arrow-key session alive.
    if (typeof document !== 'undefined') document.getElementById(`dsh-obs-tab-${option}`)?.focus()
  }
  return (
    <div className="dsh-obs-tabs" role="tablist" aria-label={t('tab.label')}>
      {SUB_VIEWS.map((option) => (
        <button
          key={option}
          type="button"
          role="tab"
          id={`dsh-obs-tab-${option}`}
          className="dsh-obs-tab"
          aria-selected={option === view}
          aria-controls={`dsh-obs-panel-${option}`}
          tabIndex={option === view ? 0 : -1}
          onClick={() => onView(option)}
          onKeyDown={(event) => {
            if (event.key === 'ArrowRight' || event.key === 'ArrowDown') {
              event.preventDefault()
              select(index + 1)
            } else if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') {
              event.preventDefault()
              select(index - 1)
            } else if (event.key === 'Home') {
              event.preventDefault()
              select(0)
            } else if (event.key === 'End') {
              event.preventDefault()
              select(SUB_VIEWS.length - 1)
            }
          }}
        >
          {t(SUB_VIEW_KEYS[option])}
        </button>
      ))}
    </div>
  )
}

/**
 * The data-sufficiency verdict. Thin data, missing usage, or an unknown
 * comparison never reads sufficient, and the view never says healthy here.
 */
export function sufficiency(report: Report): 'insufficient' | 'partial' | 'sufficient' {
  const data = report.dataQuality
  if (report.quality.episodes < report.minEpisodes) return 'insufficient'
  // A declared-eligible plugin that matched no episode is not sufficient.
  const silent = report.rows.filter((row) => row.group === 'plugin' && row.status === 'silent')
  const emptyEligibility = silent.some((row) => {
    const card = report.scorecards.find((entry) => entry.rowId === row.id)
    return card?.eligibilityDeclared && card.eligible === 0
  })
  if (emptyEligibility) return 'insufficient'
  if (data.steps === 0 || data.messages === 0) return 'partial'
  if (data.stepsWithUsage < data.steps || data.messagesWithUsage < data.messages) return 'partial'
  if (data.unlinkedChildren > 0 || data.unmappedClosers > 0) return 'partial'
  return 'sufficient'
}

/** The verdict banner: a word first, colour second. */
export function DataSufficiency({ report, t }: { report: Report; t: Translate }): ReactNode {
  const status = sufficiency(report)
  const data = report.dataQuality
  return (
    <section
      className="dsh-obs-health"
      data-tone={status === 'sufficient' ? 'ok' : 'attention'}
      data-sufficiency={status}
      aria-label={t('verdict.title')}
    >
      <span className="dsh-obs-health-dot" aria-hidden="true" />
      <div className="dsh-obs-health-text">
        <strong>{t(`verdict.${status}`)}</strong>
        <span>
          {`${String(report.quality.episodes)} ${t('verdict.episodes')} ${t('verdict.of')} ${String(report.minEpisodes)}`}
        </span>
        <span>{`${String(Math.round(data.usageCoverage * 100))}% ${t('verdict.coverage')}`}</span>
        <span>
          {counted(report.failureTotals.total, t('health.failure'), t('health.failures'))}
        </span>
      </div>
    </section>
  )
}

interface Tile {
  readonly key: string
  readonly label: string
  readonly n: number
  readonly values: ReadonlyArray<{ readonly label: string; readonly value: string }>
  readonly note?: string
}

/** Quality, cost, speed, and autonomy with their sample size and p50/p90. */
export function OutcomeTiles({ report, t }: { report: Report; t: Translate }): ReactNode {
  const quality = report.quality
  const cost = report.cost
  const speed = report.speed
  const autonomy = report.autonomy
  const tiles: readonly Tile[] = [
    {
      key: 'quality',
      label: t('tile.quality'),
      n: quality.episodes,
      values: [
        { label: t('tile.verified'), value: percent(quality.verifiedShare) },
        { label: t('tile.failed'), value: percent(quality.failureRate) },
        { label: t('tile.completed'), value: String(quality.completed) },
        {
          label: t('tile.p50'),
          value:
            quality.stepsToCompletion.n === 0
              ? '—'
              : `${String(Math.round(quality.stepsToCompletion.p50))} ${t('unit.steps')}`,
        },
        {
          label: t('tile.p90'),
          value:
            quality.stepsToCompletion.n === 0
              ? '—'
              : `${String(Math.round(quality.stepsToCompletion.p90))} ${t('unit.steps')}`,
        },
      ],
      note: `${t('tile.n')} ${String(quality.stepsToCompletion.n)} ${t('tile.completed')}`,
    },
    {
      key: 'cost',
      label: t('tile.cost'),
      n: cost.tokensPerEpisode.n,
      values: [
        { label: t('tile.p50'), value: String(Math.round(cost.tokensPerEpisode.p50)) },
        { label: t('tile.p90'), value: String(Math.round(cost.tokensPerEpisode.p90)) },
        { label: t('tile.cacheHit'), value: percent(cost.cacheHitRatio) },
        { label: t('tile.contextPerStep'), value: String(Math.round(cost.contextPerStep)) },
      ],
      note: `${t('tile.cutoff')}: ${t(cost.cutoffLabel === 'through cutoff' ? 'cutoff.through' : 'cutoff.full')}`,
    },
    {
      key: 'speed',
      label: t('tile.speed'),
      n: speed.n,
      values: [
        { label: t('tile.p50'), value: minutesText(speed.activeMinutes.p50, t) },
        { label: t('tile.p90'), value: minutesText(speed.activeMinutes.p90, t) },
      ],
    },
    {
      key: 'autonomy',
      label: t('tile.autonomy'),
      n: autonomy.episodes,
      values: [
        {
          label: t('tile.p50'),
          value: `${autonomy.stepsPerHumanMessage.p50.toFixed(1)} ${t('unit.steps')}`,
        },
        {
          label: t('tile.p90'),
          value: `${autonomy.stepsPerHumanMessage.p90.toFixed(1)} ${t('unit.steps')}`,
        },
      ],
      note: `${String(autonomy.humanMessages)} ${t('tile.humanMessages')}`,
    },
  ]
  return (
    <section className="dsh-obs-section" aria-label={t('tiles.title')}>
      <h2>{t('tiles.title')}</h2>
      <div className="dsh-obs-tiles">
        {tiles.map((tile) => (
          <article key={tile.key} className="dsh-obs-tile" data-tile={tile.key}>
            <header className="dsh-obs-tile-head">
              <span>{tile.label}</span>
              <span className="dsh-obs-muted">{`${t('tile.n')} ${String(tile.n)}`}</span>
            </header>
            <dl>
              {tile.values.map((value) => (
                <div key={value.label}>
                  <dt>{value.label}</dt>
                  <dd>{value.value}</dd>
                </div>
              ))}
            </dl>
            {tile.note === undefined ? null : (
              <p className="dsh-obs-muted dsh-obs-tile-note">{tile.note}</p>
            )}
          </article>
        ))}
      </div>
    </section>
  )
}

/** The previous window or session beside the current outcome metrics. */
export function BaselineStrip({ report, t }: { report: Report; t: Translate }): ReactNode {
  const baseline = report.baseline
  const format = (
    value: number | undefined,
    kind: 'percent' | 'number' | 'minutes' | 'decimal',
  ): string => {
    if (value === undefined) return '—'
    if (kind === 'percent') return percent(value)
    if (kind === 'minutes') return minutesText(value, t)
    if (kind === 'decimal') return value.toFixed(1)
    return String(Math.round(value))
  }
  if (baseline === undefined) {
    return (
      <section className="dsh-obs-panel" aria-label={t('baseline.title')} data-baseline="none">
        <header className="dsh-obs-panel-head">
          <h2>{t('baseline.title')}</h2>
        </header>
        <p className="dsh-obs-muted">{t('baseline.none')}</p>
      </section>
    )
  }
  const rows = [
    {
      key: 'verified',
      label: t('baseline.verified'),
      current: report.quality.verifiedShare,
      previous: baseline.quality.verifiedShare,
      kind: 'percent' as const,
    },
    {
      key: 'failure',
      label: t('baseline.failure'),
      current: report.quality.failureRate,
      previous: baseline.quality.failureRate,
      kind: 'percent' as const,
    },
    {
      key: 'tokens',
      label: t('baseline.tokens'),
      current: report.cost.tokensPerEpisode.p50,
      previous: baseline.cost.tokensPerEpisode.p50,
      kind: 'number' as const,
    },
    {
      key: 'active',
      label: t('baseline.active'),
      current: report.speed.activeMinutes.p50,
      previous: baseline.speed.activeMinutes.p50,
      kind: 'minutes' as const,
    },
    {
      key: 'steps',
      label: t('baseline.steps'),
      current: report.autonomy.stepsPerHumanMessage.p50,
      previous: baseline.autonomy.stepsPerHumanMessage.p50,
      kind: 'decimal' as const,
    },
  ]
  const insufficient =
    report.quality.episodes < report.minEpisodes || baseline.episodes < report.minEpisodes
  const deltaText = (row: (typeof rows)[number]): string | undefined => {
    if (row.current === undefined || row.previous === undefined) return undefined
    const diff = row.current - row.previous
    const sign = diff >= 0 ? '+' : '−'
    const value =
      row.kind === 'percent'
        ? `${sign}${String(Math.round(Math.abs(diff) * 100))} ${t('scorecard.points')}`
        : row.kind === 'number'
          ? `${sign}${String(Math.round(Math.abs(diff)))}`
          : row.kind === 'minutes'
            ? `${sign}${Math.abs(diff).toFixed(1)} ${t('unit.minutes')}`
            : `${sign}${Math.abs(diff).toFixed(1)}`
    return `${t('baseline.delta')} ${value}`
  }
  return (
    <section
      className="dsh-obs-panel"
      aria-label={t('baseline.title')}
      data-baseline={baseline.kind}
      data-insufficient={insufficient ? 'true' : undefined}
    >
      <header className="dsh-obs-panel-head">
        <h2>{t('baseline.title')}</h2>
        <span className="dsh-obs-muted">
          {t(
            baseline.kind === 'previous equal window'
              ? 'baseline.previousWindow'
              : 'baseline.previousSession',
          )}
        </span>
      </header>
      <p className="dsh-obs-muted">
        {`${t('baseline.n')} ${String(report.quality.episodes)} ${t('baseline.current')} · ${String(baseline.episodes)} ${t('baseline.previous')}`}
      </p>
      <dl className="dsh-obs-compare">
        {rows.map((row) => {
          const delta = deltaText(row)
          return (
            <div key={row.key}>
              <dt>{row.label}</dt>
              <dd>
                {`${format(row.current, row.kind)} ${t('baseline.current')} · ${format(row.previous, row.kind)} ${t('baseline.previous')}${delta === undefined ? '' : ` · ${delta}`}`}
              </dd>
            </div>
          )
        })}
      </dl>
      {insufficient ? <p className="dsh-obs-muted">{t('scorecard.insufficientNote')}</p> : null}
      <p className="dsh-obs-muted">{t('baseline.association')}</p>
    </section>
  )
}

/** The session range draws against time; wider ranges draw their time buckets. */
export function ActivityPanel({ report, t }: { report: Report; t: Translate }): ReactNode {
  if (report.range === 'session' && report.timeline !== undefined) {
    const timeline = report.timeline
    return (
      <SessionTimeline
        from={timeline.from}
        to={timeline.to}
        turns={timeline.turns.map((turn) => ({
          turn: turn.turn,
          start: turn.start,
          end: turn.end,
          steps: turn.steps,
          tools: turn.tools,
          human: turn.human,
          errors: turn.errors,
          stepsCount: turn.stepsCount,
          callsCount: turn.callsCount,
        }))}
        t={t}
      />
    )
  }
  return (
    <RangeSeries
      labels={report.bucketLabels}
      counts={report.activity}
      errors={report.errorSeries}
      t={t}
    />
  )
}

/** The coverage behind every metric, stated rather than hidden. */
export function DataQualityStrip({ report, t }: { report: Report; t: Translate }): ReactNode {
  const data = report.dataQuality
  const facts: ReadonlyArray<{ readonly label: string; readonly value: string }> = [
    { label: t('dq.steps'), value: `${String(data.stepsWithUsage)}/${String(data.steps)}` },
    {
      label: t('dq.messages'),
      value: `${String(data.messagesWithUsage)}/${String(data.messages)}`,
    },
    { label: t('dq.episodes'), value: String(data.episodes) },
    { label: t('dq.children'), value: String(data.linkedChildren) },
    { label: t('dq.unlinked'), value: String(data.unlinkedChildren) },
    { label: t('dq.goals'), value: String(data.goalEvents) },
    { label: t('dq.checkpoints'), value: String(data.checkpoints) },
    { label: t('dq.unmapped'), value: String(data.unmappedClosers) },
    { label: t('dq.comparison'), value: String(data.comparisonSample) },
  ]
  const partial =
    data.stepsWithUsage < data.steps ||
    data.messagesWithUsage < data.messages ||
    data.unlinkedChildren > 0 ||
    data.unmappedClosers > 0
  return (
    <section className="dsh-obs-panel" aria-label={t('dq.title')}>
      <header className="dsh-obs-panel-head">
        <h2>{t('dq.title')}</h2>
      </header>
      <ul className="dsh-obs-dq">
        {facts.map((fact) => (
          <li key={fact.label}>
            <span>{fact.label}</span>
            <span>{fact.value}</span>
          </li>
        ))}
      </ul>
      {partial ? <p className="dsh-obs-muted">{t('dq.partial')}</p> : null}
    </section>
  )
}

/** The checkpoint plan counters; a window without a checkpoint is not applicable. */
export function PlanPanel({ report, t }: { report: Report; t: Translate }): ReactNode {
  const plan = report.plan
  if (plan === undefined) {
    return (
      <section className="dsh-obs-panel" aria-label={t('plan.title')} data-plan="not-applicable">
        <header className="dsh-obs-panel-head">
          <h2>{t('plan.title')}</h2>
        </header>
        <p className="dsh-obs-muted">{t('plan.notApplicable')}</p>
      </section>
    )
  }
  const share = (value: number | undefined): string =>
    value === undefined ? t('plan.none') : `${String(Math.round(value * 100))}%`
  const facts: ReadonlyArray<{
    readonly key: string
    readonly label: string
    readonly value: string
  }> = [
    {
      key: 'parallel-share',
      label: t('plan.parallelShare'),
      value: `${String(plan.parallelCheckpoints)}/${String(plan.checkpoints)} (${share(plan.parallelShare)})`,
    },
    {
      key: 'blocked-lane-rate',
      label: t('plan.blockedLaneRate'),
      value:
        plan.blockedLaneRate === undefined
          ? t('plan.none')
          : `${String(plan.blockedLanes)}/${String(plan.lanes)} (${share(plan.blockedLaneRate)})`,
    },
    {
      key: 'remedy-resolution',
      label: t('plan.remedyResolution'),
      value:
        plan.remedyResolution === undefined
          ? t('plan.none')
          : `${String(plan.resolvedContinue)}/${String(plan.continueCheckpoints)} (${share(plan.remedyResolution)})`,
    },
    {
      key: 'dispatch',
      label: t('plan.dispatches'),
      value: plan.dispatches.length === 0 ? t('plan.none') : plan.dispatches.join(', '),
    },
  ]
  return (
    <section className="dsh-obs-panel" aria-label={t('plan.title')} data-plan="present">
      <header className="dsh-obs-panel-head">
        <h2>{t('plan.title')}</h2>
      </header>
      <dl className="dsh-obs-facts">
        {facts.map((fact) => (
          <div key={fact.key} data-plan-metric={fact.key}>
            <dt>{fact.label}</dt>
            <dd>{fact.value}</dd>
          </div>
        ))}
      </dl>
    </section>
  )
}

/** The scorecard's one-word state; a zero eligible set is not applicable, not silent. */
export function scorecardStatus(card: Scorecard): ScorecardStatus {
  if (card.eligible === 0) return 'not applicable'
  if (card.fired === 0) return 'silent'
  if ((card.errorRate ?? 0) > 0) return 'error'
  if (card.insufficient) return 'insufficient'
  return 'active'
}

/** A two-bar treated/control comparison; the scorecard has no time series. */
function ScoreBars({
  treated,
  control,
  t,
}: {
  treated: number | undefined
  control: number | undefined
  t: Translate
}): ReactNode {
  // An undefined share is unavailable, never a zero-percent result.
  if (treated === undefined || control === undefined) {
    return <p className="dsh-obs-muted">{t('scorecard.unavailable')}</p>
  }
  const values = [control, treated]
  const labels = [t('bar.control'), t('bar.treated')]
  const max = Math.max(1, ...values)
  return (
    <svg
      className="dsh-obs-spark"
      viewBox="0 0 120 24"
      role="img"
      aria-label={t('scorecard.primary')}
    >
      {values.map((value, index) => (
        <g key={labels[index] ?? String(index)}>
          <title>{`${labels[index] ?? ''}: ${percent(value)}`}</title>
          <rect
            x={index * 60 + 8}
            y={24 - (value / max) * 22}
            width={44}
            height={(value / max) * 22}
          />
        </g>
      ))}
    </svg>
  )
}

/** One plugin scorecard: goal, state, activation, comparison, samples, association. */
export function ScorecardCard({
  card,
  t,
  onOpenRow,
}: {
  card: Scorecard
  t: Translate
  onOpenRow?: (rowId: string) => void
}): ReactNode {
  const status = scorecardStatus(card)
  const treated = card.treated.verifiedShare
  const control = card.control.verifiedShare
  const delta = treated === undefined || control === undefined ? undefined : treated - control
  const activation = card.activation === undefined ? '—' : percent(card.activation)
  return (
    <article className="dsh-obs-card" data-card={card.rowId} data-status={status}>
      <header className="dsh-obs-card-head">
        <span className="dsh-obs-card-name">{card.label}</span>
        <span className="dsh-obs-pill" data-status={status}>
          {t(SCORECARD_STATUS_KEYS[status])}
        </span>
      </header>
      <p className="dsh-obs-score-goal">{`${t('scorecard.goal')}: ${card.goal ?? t('scorecard.noGoal')}`}</p>
      <div className="dsh-obs-card-metrics">
        <span>{`${t('scorecard.activation')} ${activation}`}</span>
        <span>
          {`${String(card.fired)} ${t('scorecard.of')} ${String(card.eligible)} ${t('scorecard.eligible')}`}
        </span>
        {card.errorRate === undefined ? null : (
          <span className="dsh-obs-err">
            {`${t('scorecard.errorRate')} ${percent(card.errorRate)}`}
          </span>
        )}
      </div>
      {card.firedOutside > 0 ? (
        <p className="dsh-obs-err">
          {`${String(card.firedOutside)} ${t('scorecard.firedOutside')}`}
        </p>
      ) : null}
      <div className="dsh-obs-card-metrics">
        <span>{t('scorecard.primary')}</span>
        <span>
          {treated === undefined
            ? t('scorecard.primaryNone')
            : `${percent(treated)} ${t('scorecard.of')} ${percent(control)}`}
        </span>
        {delta === undefined ? null : (
          <span>{`${t('scorecard.delta')} ${delta >= 0 ? '+' : '−'}${String(Math.round(Math.abs(delta) * 100))} ${t('scorecard.points')}`}</span>
        )}
      </div>
      <ScoreBars treated={treated} control={control} t={t} />
      <p className="dsh-obs-muted">
        {`${t('scorecard.n')} ${String(card.treated.n)} ${t('scorecard.treated')} · ${String(card.control.n)} ${t('scorecard.control')}`}
      </p>
      <p className="dsh-obs-muted">
        {`${t('scorecard.matching')}${card.weekRelaxed ? ` · ${t('scorecard.relaxed')}` : ''}`}
      </p>
      {card.insufficient ? (
        <p className="dsh-obs-muted">{t('scorecard.insufficientNote')}</p>
      ) : null}
      {card.eligibilityDeclared ? null : (
        <p className="dsh-obs-muted">{t('scorecard.noEligibility')}</p>
      )}
      <p className="dsh-obs-muted">{card.association}</p>
      {onOpenRow === undefined ? null : (
        <button type="button" className="dsh-obs-link" onClick={() => onOpenRow(card.rowId)}>
          {t('scorecard.rowDetail')}
        </button>
      )}
    </article>
  )
}

/** Every configured signal row's scorecard. */
export function ScorecardList({
  scorecards,
  t,
  onOpenRow,
}: {
  scorecards: readonly Scorecard[]
  t: Translate
  onOpenRow?: (rowId: string) => void
}): ReactNode {
  if (scorecards.length === 0) {
    return (
      <section className="dsh-obs-section">
        <h2>{t('scorecards.title')}</h2>
        <p className="dsh-obs-muted">{t('scorecards.empty')}</p>
      </section>
    )
  }
  return (
    <section className="dsh-obs-section" aria-label={t('scorecards.title')}>
      <h2>{t('scorecards.title')}</h2>
      <div className="dsh-obs-grid">
        {scorecards.map((card) => (
          <ScorecardCard key={card.rowId} card={card} t={t} onOpenRow={onOpenRow} />
        ))}
      </div>
    </section>
  )
}

/** The columns the Tasks table sorts by. */
export type TaskSortKey =
  | 'start'
  | 'stepsPerHuman'
  | 'steps'
  | 'tokens'
  | 'active'
  | 'outcome'
  | 'verified'
  | 'subagents'
  | 'goal'
  | 'failures'

/** The current Tasks table order. */
export interface TaskSort {
  readonly key: TaskSortKey
  readonly direction: 1 | -1
}

const TASK_COLUMNS: ReadonlyArray<{ readonly key: TaskSortKey; readonly label: string }> = [
  { key: 'start', label: 'tasks.columnDate' },
  { key: 'stepsPerHuman', label: 'tasks.columnStepsPerHuman' },
  { key: 'steps', label: 'tasks.columnSteps' },
  { key: 'tokens', label: 'tasks.columnTokens' },
  { key: 'active', label: 'tasks.columnActive' },
  { key: 'outcome', label: 'tasks.columnOutcome' },
  { key: 'verified', label: 'tasks.columnVerified' },
  { key: 'subagents', label: 'tasks.columnSubagents' },
  { key: 'goal', label: 'tasks.columnGoal' },
  { key: 'failures', label: 'tasks.columnFailures' },
]

function stepsPerHuman(episode: EpisodeReport): number {
  return episode.humanMessages === 0 ? 0 : episode.steps / episode.humanMessages
}

function taskSortValue(episode: EpisodeReport, key: TaskSortKey): number | string {
  switch (key) {
    case 'stepsPerHuman':
      return stepsPerHuman(episode)
    case 'steps':
      return episode.steps
    case 'tokens':
      return episode.throughCutoffUsage.total
    case 'active':
      return episode.activeMs
    case 'outcome':
      return episode.outcome
    case 'verified':
      return episode.verified ? 1 : 0
    case 'subagents':
      return episode.children.length
    case 'goal':
      return episode.goals.created
    case 'failures':
      return episode.failures
    default:
      return episode.start
  }
}

/** Sort, filter, and cap the episode list; the table never renders more than its bound. */
export function visibleEpisodes(
  episodes: readonly EpisodeReport[],
  outcome: EpisodeOutcome | 'all',
  plugin: string | 'all',
  sort: TaskSort,
): EpisodeReport[] {
  const filtered = episodes
    .filter((episode) => outcome === 'all' || episode.outcome === outcome)
    .filter((episode) => plugin === 'all' || episode.firedRows.includes(plugin))
  filtered.sort((left, right) => {
    const a = taskSortValue(left, sort.key)
    const b = taskSortValue(right, sort.key)
    const order =
      typeof a === 'string' && typeof b === 'string' ? a.localeCompare(b) : Number(a) - Number(b)
    return order * sort.direction || left.start - right.start
  })
  return filtered.slice(0, EPISODE_TABLE_LIMIT)
}

/** One episode's metadata, its whole cost labelled, and its own lane timeline. */
export function EpisodeDetail({
  episode,
  t,
  onClose,
}: {
  episode: EpisodeReport
  t: Translate
  onClose: () => void
}): ReactNode {
  const lane = episode.timeline
  const turns: readonly TimelineTurn[] = [
    {
      turn: 1,
      start: lane.from,
      end: lane.to,
      steps: lane.steps,
      tools: lane.tools,
      human: lane.human,
      errors: lane.errors,
      stepsCount: lane.stepsCount,
      callsCount: lane.callsCount,
      rowLabel: t('tasks.episodeSpan'),
    },
  ]
  const perStep =
    episode.steps === 0 ? 0 : Math.round(episode.usage.total / Math.max(1, episode.steps))
  return (
    <section
      className="dsh-obs-panel"
      aria-label={t('tasks.detail')}
      data-episode-detail={episode.id}
    >
      <header className="dsh-obs-panel-head">
        <h2>{`${t('tasks.detail')} · ${episode.sessionTitle ?? shortSessionId(episode.sessionId)}`}</h2>
        <button type="button" className="dsh-obs-link" onClick={onClose}>
          {t('tasks.close')}
        </button>
      </header>
      <p className="dsh-obs-muted">
        {`${formatTime(episode.start)} – ${formatTime(episode.end)} · ${formatDuration(episode.durationMs, t)}`}
      </p>
      <dl className="dsh-obs-facts">
        <div>
          <dt>{t('tasks.span')}</dt>
          <dd>{formatDuration(episode.durationMs, t)}</dd>
        </div>
        <div>
          <dt>{t('tasks.tokenPerStep')}</dt>
          <dd>{String(perStep)}</dd>
        </div>
        <div>
          <dt>{`${t('tasks.throughCutoff')} (${t('cutoff.through')})`}</dt>
          <dd>{String(episode.throughCutoffUsage.total)}</dd>
        </div>
        <div>
          <dt>{`${t('tasks.fullEpisode')} (${t('cutoff.full')})`}</dt>
          <dd>{String(episode.fullUsage.total)}</dd>
        </div>
        <div>
          <dt>{t('tasks.delegateCalls')}</dt>
          <dd>{String(episode.delegateCalls)}</dd>
        </div>
        <div>
          <dt>{t('tasks.parallelWidth')}</dt>
          <dd>{String(episode.parallelWidth)}</dd>
        </div>
        <div>
          <dt>{t('tasks.parentWait')}</dt>
          <dd>{formatDuration(episode.parentWaitMs, t)}</dd>
        </div>
        <div>
          <dt>{t('tasks.goalsRow')}</dt>
          <dd>
            {`${String(episode.goals.created)} ${t('tasks.created')} · ${String(episode.goals.completed)} ${t('tasks.completed')} · ${String(episode.goals.rounds)} ${t('tasks.rounds')}${episode.goals.phase === undefined ? '' : ` · ${episode.goals.phase}`}`}
          </dd>
        </div>
        <div>
          <dt>{t('tasks.checkpoints')}</dt>
          <dd>
            {`${String(episode.checkpoints.total)} ${t('tasks.checkpointTotal')} · ${String(episode.checkpoints.closes)} ${t('tasks.checkpointCloses')} · ${String(episode.checkpoints.verified)} ${t('tasks.checkpointVerified')}`}
          </dd>
        </div>
      </dl>
      <h3>{t('tasks.subagents')}</h3>
      {episode.children.length === 0 ? (
        <p className="dsh-obs-muted">{t('tasks.noChildren')}</p>
      ) : (
        <ul className="dsh-obs-dq">
          {episode.children.map((child) => (
            <li key={child.sessionId}>
              <span>
                {`${child.sessionTitle ?? shortSessionId(child.sessionId)} · ${t(OUTCOME_KEYS[child.outcome])}${child.verified ? ` · ${t('tasks.verifiedYes')}` : ''}`}
              </span>
              <span>
                {`${String(child.toolCalls)} ${t('kpi.toolCall')} · ${String(child.usage.total)} ${t('unit.tokens')}`}
              </span>
            </li>
          ))}
        </ul>
      )}
      <SessionTimeline from={lane.from} to={lane.to} turns={turns} t={t} />
    </section>
  )
}

/** The Tasks tab: a sortable episode table, its filters, and one selected detail. */
export function TasksView({
  report,
  t,
  sort,
  outcome,
  plugin,
  selectedId,
  onSort,
  onOutcome,
  onPlugin,
  onSelect,
}: {
  report: Report
  t: Translate
  sort: TaskSort
  outcome: EpisodeOutcome | 'all'
  plugin: string | 'all'
  selectedId?: string
  onSort: (key: TaskSortKey) => void
  onOutcome: (outcome: EpisodeOutcome | 'all') => void
  onPlugin: (rowId: string | 'all') => void
  onSelect: (id: string | undefined) => void
}): ReactNode {
  const rows = visibleEpisodes(report.episodes, outcome, plugin, sort)
  const selected =
    selectedId === undefined
      ? undefined
      : report.episodes.find((episode) => episode.id === selectedId)
  return (
    <>
      <section className="dsh-obs-panel" aria-label={t('tasks.title')}>
        <header className="dsh-obs-panel-head">
          <h2>{t('tasks.title')}</h2>
          {report.episodes.length > EPISODE_TABLE_LIMIT ||
          report.episodeCount > EPISODE_TABLE_LIMIT ? (
            <span className="dsh-obs-muted">
              {`${t('tasks.capped')} ${String(rows.length)} ${t('failure.of')} ${String(report.episodeCount)}`}
            </span>
          ) : (
            <span className="dsh-obs-muted">
              {`${String(rows.length)} ${t('failure.of')} ${String(report.episodeCount)}`}
            </span>
          )}
        </header>
        <div className="dsh-obs-task-controls">
          <label>
            {t('tasks.outcome')}
            <select
              value={outcome}
              onChange={(event) => onOutcome(event.currentTarget.value as EpisodeOutcome | 'all')}
            >
              <option value="all">{t('tasks.allOutcomes')}</option>
              {EPISODE_OUTCOMES.map((option) => (
                <option key={option} value={option}>
                  {t(OUTCOME_KEYS[option])}
                </option>
              ))}
            </select>
          </label>
          <label>
            {t('tasks.plugin')}
            <select value={plugin} onChange={(event) => onPlugin(event.currentTarget.value)}>
              <option value="all">{t('tasks.allPlugins')}</option>
              {report.scorecards.map((card) => (
                <option key={card.rowId} value={card.rowId}>
                  {card.label}
                </option>
              ))}
            </select>
          </label>
        </div>
        {rows.length === 0 ? (
          <p className="dsh-obs-muted">{t('tasks.empty')}</p>
        ) : (
          <div className="dsh-obs-table-wrap">
            <table className="dsh-obs-table">
              <thead>
                <tr>
                  {TASK_COLUMNS.map((column) => (
                    <th
                      key={column.key}
                      aria-sort={
                        sort.key === column.key
                          ? sort.direction === 1
                            ? 'ascending'
                            : 'descending'
                          : 'none'
                      }
                    >
                      <button type="button" onClick={() => onSort(column.key)}>
                        {t(column.label)}
                      </button>
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {rows.map((episode) => (
                  <tr
                    key={episode.id}
                    data-episode={episode.id}
                    data-outcome={episode.outcome}
                    data-selected={selectedId === episode.id ? 'true' : undefined}
                  >
                    <td>
                      <button
                        type="button"
                        className="dsh-obs-link"
                        onClick={() => onSelect(episode.id)}
                      >
                        {`${new Date(episode.start).toLocaleDateString()} · ${episode.sessionTitle ?? shortSessionId(episode.sessionId)}`}
                      </button>
                    </td>
                    <td>{stepsPerHuman(episode).toFixed(1)}</td>
                    <td>{String(episode.steps)}</td>
                    <td>{String(episode.throughCutoffUsage.total)}</td>
                    <td>{minutesText(episode.activeMs / 60_000, t)}</td>
                    <td>{t(OUTCOME_KEYS[episode.outcome])}</td>
                    <td>{episode.verified ? t('tasks.verifiedYes') : t('tasks.verifiedNo')}</td>
                    <td>{String(episode.children.length)}</td>
                    <td>
                      {episode.goals.created === 0
                        ? '—'
                        : `${String(episode.goals.created)} · ${episode.goals.phase ?? t('tasks.phase')}`}
                    </td>
                    <td>{String(episode.failures)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
      {selected === undefined ? null : (
        <EpisodeDetail episode={selected} t={t} onClose={() => onSelect(undefined)} />
      )}
    </>
  )
}

function metricText(metric: HypothesisMetric, value: number | undefined, t: Translate): string {
  if (value === undefined) return '—'
  switch (metric) {
    case 'verified-completion-rate':
    case 'delegate-rate':
    case 'checkpoint-coverage':
    case 'parallel-share':
    case 'remedy-resolution':
    case 'failure-rate':
      return `${String(Math.round(value * 100))}%`
    case 'active-minutes-per-episode':
      return minutesText(value, t)
    case 'tokens-per-episode':
    case 'context-tokens-per-step':
      return String(Math.round(value))
    default:
      return value.toFixed(1)
  }
}

/** Copy output of the Hypotheses tab: one metadata line per hypothesis. */
export function hypothesisCopyText(results: readonly HypothesisResult[], t: Translate): string {
  return results
    .map((result) => {
      const parts = [
        t(METRIC_KEYS[result.metric]),
        t(HYPOTHESIS_STATUS_KEYS[result.status]),
        `${t('hypothesis.baseline')} ${metricText(result.metric, result.baseline, t)}`,
        `${t('hypothesis.current')} ${metricText(result.metric, result.current, t)}`,
        `${t('hypothesis.threshold')} ${metricText(result.metric, result.threshold, t)}`,
        `${t('hypothesis.samples')} ${String(result.samples)}/${String(result.minSamples)}`,
        `${t('hypothesis.window')} ${t(`range.${result.window}`)}`,
      ]
      if (result.guardrail !== undefined) {
        parts.push(
          `${t('hypothesis.guardrail')} ${t(METRIC_KEYS[result.guardrail.metric])}${result.guardrail.regressed ? ` · ${t('hypothesis.regressed')}` : ''}`,
        )
      }
      parts.push(t('hypothesis.association'))
      return parts.join(' · ')
    })
    .join('\n')
}

/** One hypothesis result as a card; nothing here executes its text. */
function HypothesisCard({ result, t }: { result: HypothesisResult; t: Translate }): ReactNode {
  const guardrail = result.guardrail
  return (
    <article className="dsh-obs-hypo" data-status={result.status} data-hypothesis={result.index}>
      <header className="dsh-obs-card-head">
        <span className="dsh-obs-card-name">
          {result.description ?? t(METRIC_KEYS[result.metric])}
        </span>
        <span className="dsh-obs-pill" data-status={result.status}>
          {t(HYPOTHESIS_STATUS_KEYS[result.status])}
        </span>
      </header>
      {result.description === undefined ? null : (
        <p className="dsh-obs-muted">{t(METRIC_KEYS[result.metric])}</p>
      )}
      <dl className="dsh-obs-facts">
        <div>
          <dt>{t('hypothesis.baseline')}</dt>
          <dd>
            {result.baseline === undefined
              ? t('hypothesis.noBaseline')
              : metricText(result.metric, result.baseline, t)}
          </dd>
        </div>
        <div>
          <dt>{t('hypothesis.current')}</dt>
          <dd>{metricText(result.metric, result.current, t)}</dd>
        </div>
        <div>
          <dt>{t('hypothesis.threshold')}</dt>
          <dd>{metricText(result.metric, result.threshold, t)}</dd>
        </div>
        <div>
          <dt>{t('hypothesis.samples')}</dt>
          <dd>{`${String(result.samples)}/${String(result.minSamples)}`}</dd>
        </div>
        {result.baselineSamples === undefined ? null : (
          <div>
            <dt>{`${t('hypothesis.samples')} (${t('baseline.previous')})`}</dt>
            <dd>{`${String(result.baselineSamples)}/${String(result.minSamples)}`}</dd>
          </div>
        )}
        <div>
          <dt>{t('hypothesis.window')}</dt>
          <dd>{t(`range.${result.window}`)}</dd>
        </div>
        {guardrail === undefined ? null : (
          <div>
            <dt>{t('hypothesis.guardrail')}</dt>
            <dd>
              {`${t(METRIC_KEYS[guardrail.metric])} ${metricText(guardrail.metric, guardrail.current, t)}${guardrail.regressed ? ` · ${t('hypothesis.regressed')}` : ''}`}
            </dd>
          </div>
        )}
      </dl>
      {result.status === 'collecting' ? (
        <p className="dsh-obs-muted">
          {`${t('hypothesis.collecting')} · ${String(result.samples)} ${t('verdict.of')} ${String(result.minSamples)}`}
        </p>
      ) : null}
      {guardrail?.regressed === true ? (
        <p className="dsh-obs-err">{t('hypothesis.regressedBlock')}</p>
      ) : null}
      <p className="dsh-obs-muted">{t('hypothesis.association')}</p>
    </article>
  )
}

/** The Hypotheses tab: declarative results with their samples and window. */
export function HypothesesView({ report, t }: { report: Report; t: Translate }): ReactNode {
  const results = report.hypotheses
  if (results.length === 0) {
    return (
      <section className="dsh-obs-panel" aria-label={t('hypothesis.title')}>
        <header className="dsh-obs-panel-head">
          <h2>{t('hypothesis.title')}</h2>
        </header>
        <p className="dsh-obs-muted">{t('hypothesis.empty')}</p>
      </section>
    )
  }
  return (
    <section className="dsh-obs-section" aria-label={t('hypothesis.title')}>
      <header className="dsh-obs-panel-head">
        <h2>{t('hypothesis.title')}</h2>
        <button
          type="button"
          className="dsh-obs-link"
          onClick={() => copyText(hypothesisCopyText(results, t))}
        >
          {t('hypothesis.copy')}
        </button>
      </header>
      <div className="dsh-obs-hypo-list">
        {results.map((result) => (
          <HypothesisCard key={result.index} result={result} t={t} />
        ))}
      </div>
    </section>
  )
}

/** Attention findings: what happened and the next action. Never a health claim. */
export function FindingsStrip({
  findings,
  t,
}: {
  findings: readonly Finding[]
  t: Translate
}): ReactNode {
  if (findings.length === 0) return null
  return (
    <section className="dsh-obs-findings" aria-label={t('findings.title')}>
      <h2>{t('findings.title')}</h2>
      <ul>
        {findings.map((finding) => (
          <li key={finding.id} data-finding={finding.id}>
            <strong>{finding.title}</strong>
            <span>{finding.evidence}</span>
            <span className="dsh-obs-muted">{finding.nextAction}</span>
          </li>
        ))}
      </ul>
    </section>
  )
}

function SilentRows({
  rows,
  report,
  t,
}: {
  rows: readonly ReportRow[]
  report: Report
  t: Translate
}): ReactNode {
  if (rows.length === 0) return null
  const byRow = new Map(report.scorecards.map((card) => [card.rowId, card]))
  return (
    <section className="dsh-obs-section">
      <h2>{`${t('section.silent')} (${String(rows.length)})`}</h2>
      <p className="dsh-obs-muted">{t('section.absence')}</p>
      <ul className="dsh-obs-silent">
        {rows.map((row) => {
          const card = byRow.get(row.id)
          return (
            <li key={row.id} data-status="silent">
              <span className="dsh-obs-silent-name">{row.label}</span>
              <span className="dsh-obs-pill" data-status="silent">
                {t('status.silent')}
              </span>
              <span className="dsh-obs-muted">{row.trigger ?? t('card.never')}</span>
              <span className="dsh-obs-muted">
                {card === undefined || !card.eligibilityDeclared
                  ? t('scorecard.noEligibility')
                  : `${String(card.fired)} ${t('scorecard.of')} ${String(card.eligible)} ${t('scorecard.eligible')}`}
              </span>
              <span className="dsh-obs-muted">
                {`0 ${t('failure.of')} ${counted(report.totals.turns, t('kpi.turn'))} · 0 ${t('failure.of')} ${counted(report.totals.toolCalls, t('kpi.toolCall'))} · 0 ${t('failure.of')} ${counted(report.totals.sessions, t('kpi.session'))}`}
              </span>
            </li>
          )
        })}
      </ul>
    </section>
  )
}

export function ToolsPanel({
  outcomes,
  t,
}: {
  outcomes: readonly ToolOutcome[]
  t: Translate
}): ReactNode {
  const max = Math.max(1, ...outcomes.map((outcome) => outcome.calls))
  return (
    <section className="dsh-obs-panel">
      <header className="dsh-obs-panel-head">
        <h2>{t('tools.title')}</h2>
      </header>
      {outcomes.length === 0 ? (
        <p className="dsh-obs-muted">{t('tools.empty')}</p>
      ) : (
        <ul className="dsh-obs-bars">
          {outcomes.map((outcome) => {
            const percent =
              outcome.calls === 0 ? 0 : Math.round((outcome.failed / outcome.calls) * 100)
            return (
              <li key={outcome.tool}>
                <span className="dsh-obs-bars-label">{outcome.tool}</span>
                <span className="dsh-obs-bars-track">
                  <span
                    className="dsh-obs-bars-fill"
                    style={{ width: `${String((outcome.calls / max) * 100)}%` }}
                  >
                    {outcome.failed > 0 ? (
                      <span
                        className="dsh-obs-bars-fail"
                        style={{ width: `${String(percent)}%` }}
                        title={`${String(outcome.failed)} ${t('tools.share')}`}
                      />
                    ) : null}
                  </span>
                </span>
                <span className="dsh-obs-bars-value">
                  {`${String(outcome.failed)} ${t('failure.of')} ${String(outcome.calls)} · ${String(percent)}%`}
                </span>
              </li>
            )
          })}
        </ul>
      )}
    </section>
  )
}

export function SignalsPanel({ rows, t }: { rows: readonly ReportRow[]; t: Translate }): ReactNode {
  const signals = rows.filter((row) => row.group === 'sources' || row.group === 'aborts')
  if (signals.length === 0) return null
  return (
    <section className="dsh-obs-panel">
      <header className="dsh-obs-panel-head">
        <h2>{t('signals.title')}</h2>
      </header>
      <div className="dsh-obs-chips">
        {signals.map((row) => (
          <span
            key={row.id}
            className="dsh-obs-chip"
            data-tone={row.errors > 0 ? 'errors' : undefined}
          >
            {`${row.label} · ${String(row.traces)}`}
          </span>
        ))}
      </div>
    </section>
  )
}

/** Collapsed statement of what the view cannot observe. */
export function BlindSpots({ report, t }: { report: Report; t: Translate }): ReactNode {
  return (
    <details className="dsh-obs-blind">
      <summary>{t('blind.title')}</summary>
      <ul>
        {report.blindSpots.map((text) => (
          <li key={text}>{text}</li>
        ))}
      </ul>
    </details>
  )
}
/** The Dashboard (former Overview): verdict, tiles, charts, scorecards, and failure access. */
export function OverviewView({
  report,
  t,
  onOpenErrors,
  onOpenRow,
}: {
  report: Report
  t: Translate
  onOpenErrors: () => void
  onOpenRow?: (rowId: string) => void
}): ReactNode {
  const silent = report.rows.filter((row) => row.group === 'plugin' && row.status === 'silent')
  const silentIds = new Set(silent.map((row) => row.id))
  return (
    <>
      <DataSufficiency report={report} t={t} />
      <FindingsStrip findings={report.findings} t={t} />
      <KpiStrip
        report={report}
        t={t}
        onRevealFailures={report.failureTotals.total === 0 ? undefined : onOpenErrors}
      />
      <div className="dsh-obs-columns">
        <OutcomeTiles report={report} t={t} />
        <BaselineStrip report={report} t={t} />
        <TokenMix
          cacheRead={report.cost.cacheRead}
          input={report.cost.input}
          output={report.cost.output}
          t={t}
        />
        <ActivityPanel report={report} t={t} />
        <ProcessPanel process={report.process} labels={report.bucketLabels} t={t} />
        <DataQualityStrip report={report} t={t} />
        <PlanPanel report={report} t={t} />
        <ScorecardList
          scorecards={report.scorecards.filter((card) => !silentIds.has(card.rowId))}
          t={t}
          {...(onOpenRow === undefined ? {} : { onOpenRow })}
        />
        <SilentRows rows={silent} report={report} t={t} />
        <ToolsPanel outcomes={report.toolOutcomes} t={t} />
        <SignalsPanel rows={report.rows} t={t} />
      </div>
    </>
  )
}
