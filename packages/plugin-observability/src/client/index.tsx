import type { KeyboardEvent, ReactNode } from 'react'
import { useEffect, useState } from 'react'
import type { Range } from '../host/aggregate.js'
import type { EpisodeOutcome } from '../host/episodes.js'
import type { FailureGroup, Report } from '../host/report.js'
import {
  ERRORS_PANEL_ID,
  failureFixPrompt,
  failureOf,
  type GroupActionProps,
  PLUGINS_PANEL_ID,
  type Translate,
} from './detail.js'
import { ErrorsView } from './errors.js'
import type { SubView, TaskSort, TaskSortKey } from './legacy.js'
import { BlindSpots, HypothesesView, OverviewView, TasksView } from './legacy.js'
import { PluginsView } from './plugins.js'

/** The optional Client Workspace navigation the failure actions use. */
interface WorkspaceFacade {
  openSession(sessionId: string): void
  startSession(
    workspaceId?: string,
    options?: { prompt?: string; whenDraftExists?: 'replace' | 'append' | 'keep' },
  ): void
}

/** What the Conversation shell hands to a View entry. */
interface ViewProps {
  readonly sessionId?: string
  /** Focus the registered tool-call inspector on one recorded call. */
  readonly inspectCall?: (callId: string) => void
  /** Select a View and address an opaque focus identity to it. */
  readonly openView?: (view: string, focus: string) => void
}

interface ClientContext {
  effect: (callback: () => () => void) => () => void
  slots: {
    inject: (key: string, callback: () => () => void) => () => void
    register: (
      options: {
        name: string
        id: string
        order?: number
        label?: string | (() => string)
      },
      component: (props: ViewProps) => ReactNode,
    ) => () => void
  }
  locale: {
    register: (namespace: string, locale: string, dictionary: Record<string, string>) => () => void
    bind: (namespace: string) => Translate
  }
  /** Optional service access without declaring a load requirement. */
  reflect?: { get(name: string): unknown }
}

export const inject = ['slots', 'locale']

const NS = 'dsh-studio-observability'

/** Read-only report route served by the Host half. */
export const REPORT_PATH = '/plugins/dsh-studio-observability/report'

const RANGE_OPTIONS: readonly Range[] = ['session', 'day', 'week', 'month', 'all']

/** The legacy analytics behind the More menu, in menu order. */
const LEGACY_VIEWS: readonly SubView[] = ['overview', 'tasks', 'hypotheses']

const LEGACY_KEYS: Record<SubView, string> = {
  overview: 'tab.overview',
  plugins: 'tab.plugins',
  tasks: 'tab.tasks',
  hypotheses: 'tab.hypotheses',
}

/** A short-lived client cache: switching tabs shows the last report at once. */
const REPORT_CACHE_MS = 30_000
const reportCache = new Map<string, { at: number; report: Report }>()

export const EN: Record<string, string> = {
  'view.label': 'Observability',
  'range.label': 'Range',
  'range.session': 'Session',
  'range.day': 'Day',
  'range.week': 'Week',
  'range.month': 'Month',
  'window.events': 'events',
  'window.plugins': 'plugins',
  'kpi.turns': 'Turns',
  'kpi.steps': 'Steps',
  'kpi.toolCalls': 'Tool calls',
  'kpi.failures': 'Failures',
  'kpi.turn': 'turn',
  'kpi.toolCall': 'tool call',
  'kpi.session': 'session',
  'chart.events': 'events',
  'chart.errors': 'errors',
  'legend.events': 'Events',
  'legend.errors': 'Errors',
  'timeline.title': 'Session timeline',
  'timeline.empty': 'No activity in this session.',
  'timeline.laneSteps': 'Steps',
  'timeline.laneTools': 'Tools',
  'timeline.laneHuman': 'Human',
  'timeline.laneErrors': 'Errors',
  'timeline.turn': 'Turn',
  'timeline.step': 'step',
  'timeline.call': 'call',
  'timeline.error': 'error',
  'timeline.humanMessage': 'human message',
  'timeline.minute': 'm',
  'timeline.second': 's',
  'process.title': 'Process',
  'process.empty': 'No episodes in this window.',
  'process.noWorkers': 'No worker was observed; this is not evidence that decomposition ran.',
  'process.noDecomposition': 'No decomposition was observed in this window.',
  'process.activeWorkers': 'Active workers',
  'process.decomposition': 'Decomposition',
  'process.reflection': 'Reflection',
  'process.stepRate': 'Steps per bucket',
  'process.workers': 'workers',
  'process.episodes': 'episodes',
  'process.activations': 'worker activations',
  'process.episodesWithWorker': 'episodes with a worker',
  'process.maxConcurrency': 'maximum concurrent workers',
  'process.timeToFirst': 'time to first worker',
  'process.stepsBetween': 'steps between reflections',
  'process.reflectionsPerEpisode': 'reflections per episode',
  'process.reflectionCoverage': 'reflection coverage',
  'process.stepsSince': 'steps since the previous reflection',
  'process.metric': 'Metric',
  'process.value': 'Value',
  'process.p50': 'p50',
  'process.p90': 'p90',
  'process.n': 'n',
  'process.after': 'after',
  'process.before': 'before',
  'process.comparison': 'Compared with',
  'process.interventionAt': 'Configured intervention date',
  'process.basisIntervention': 'the configured intervention date',
  'series.title': 'Activity in the range',
  'series.empty': 'No activity in this range.',
  'tokens.title': 'Token mix',
  'tokens.cacheRead': 'Cache read',
  'tokens.input': 'Input',
  'tokens.output': 'Output',
  'tokens.empty': 'No tokens recorded in this scope.',
  'section.silent': 'Silent',
  'section.absence': 'No traces in this period; absence is not evidence of a fault.',
  'health.failure': 'failure',
  'health.failures': 'failures',
  'card.never': 'no traces',
  'failure.of': 'of',
  'severity.turnFailure': 'turn failure',
  'severity.turnCut': 'turn cut',
  'severity.toolFailure': 'tool failure',
  'entry.recovered': 'recovered',
  'readiness.mounted': 'mounted',
  'readiness.notMounted': 'not mounted',
  'readiness.unknown': 'readiness unknown',
  'fix.head': 'Investigate and fix these failures recorded by the Observability view.',
  'fix.instructions':
    'Read the events of each session with the session tools, find the root cause of every failure, and fix it. Add a test that would have caught it. Do not simply retry the failed call.',
  'fix.omitted': 'older failures are omitted from this draft.',
  'fix.truncated': '[draft truncated to fit the size bound]',
  'fix.event': 'event',
  'tools.title': 'Tool calls',
  'tools.empty': 'No tool calls in this range.',
  'tools.share': 'failed',
  'signals.title': 'Injected messages and aborts',
  'status.guidance': 'guidance only',
  'status.active': 'active',
  'status.error': 'error',
  'status.silent': 'silent',
  'status.not loaded': 'not loaded',
  'tab.label': 'Sections',
  'tab.overview': 'Dashboard',
  'tab.plugins': 'Plugins',
  'tab.tasks': 'Episodes',
  'tab.hypotheses': 'Hypotheses',
  'findings.title': 'Attention findings',
  'verdict.title': 'Data sufficiency',
  'verdict.insufficient': 'Insufficient data',
  'verdict.partial': 'Partial coverage',
  'verdict.sufficient': 'Sufficient for the observed window',
  'verdict.episodes': 'episodes',
  'verdict.of': 'of',
  'verdict.coverage': 'usage coverage',
  'tiles.title': 'Outcomes',
  'tile.quality': 'Quality',
  'tile.cost': 'Cost',
  'tile.speed': 'Speed',
  'tile.autonomy': 'Autonomy',
  'tile.n': 'n',
  'tile.p50': 'p50',
  'tile.p90': 'p90',
  'tile.verified': 'verified',
  'tile.failed': 'failed',
  'tile.cutoff': 'cutoff',
  'tile.cacheHit': 'cache hit',
  'tile.contextPerStep': 'context / step',
  'baseline.title': 'Compared with',
  'baseline.previousWindow': 'previous equal window',
  'baseline.previousSession': 'previous completed session',
  'baseline.none': 'No baseline data for the previous window.',
  'baseline.n': 'episodes',
  'baseline.current': 'current',
  'baseline.previous': 'baseline',
  'baseline.delta': 'delta',
  'baseline.association': 'association, not proof',
  'baseline.verified': 'verified completions',
  'baseline.failure': 'failure rate',
  'baseline.tokens': 'tokens per episode',
  'baseline.active': 'active minutes',
  'baseline.steps': 'steps per human message',
  'tile.humanMessages': 'human messages',
  'tile.completed': 'completed',
  'cutoff.through': 'through cutoff',
  'cutoff.full': 'full episode',
  'unit.minutes': 'min',
  'unit.tokens': 'tokens',
  'unit.steps': 'steps',
  'dq.title': 'Data quality',
  'dq.steps': 'steps with usage',
  'dq.messages': 'messages with usage',
  'dq.episodes': 'episodes',
  'dq.children': 'linked children',
  'dq.unlinked': 'unlinked children',
  'dq.goals': 'goal events',
  'dq.checkpoints': 'checkpoints',
  'dq.unmapped': 'unmapped closers',
  'dq.comparison': 'comparison sample',
  'dq.partial': 'Partial coverage; the metrics above are lower bounds.',
  'plan.title': 'Checkpoint plan',
  'plan.parallelShare': 'parallel share',
  'plan.blockedLaneRate': 'blocked-lane rate',
  'plan.remedyResolution': 'remedy resolution',
  'plan.dispatches': 'dispatch per checkpoint',
  'plan.notApplicable': 'Not applicable: no checkpoint in this range.',
  'plan.none': '—',
  'scorecards.title': 'Plugin scorecards',
  'scorecards.empty': 'No signal rows are configured.',
  'scorecard.notApplicable': 'not applicable',
  'scorecard.insufficient': 'insufficient data',
  'scorecard.error': 'error',
  'scorecard.silent': 'silent',
  'scorecard.active': 'active',
  'scorecard.goal': 'Goal',
  'scorecard.noGoal': 'No goal declared',
  'scorecard.activation': 'Activation',
  'scorecard.of': 'of',
  'scorecard.eligible': 'eligible',
  'scorecard.firedOutside': 'fired outside eligibility; excluded from activation and cohorts',
  'scorecard.primary': 'Verified completion',
  'scorecard.errorRate': 'error rate',
  'scorecard.primaryNone': 'No completed episodes to compare',
  'scorecard.delta': 'delta',
  'scorecard.unavailable': 'No completed comparison sample',
  'scorecard.matching': 'Matched by tool-call bin and local week',
  'scorecard.relaxed': 'a size bin was compared across weeks',
  'scorecard.points': 'points',
  'scorecard.n': 'n',
  'scorecard.insufficientNote':
    'Below the comparison minimum; no improvement or regression is claimed.',
  'scorecard.noEligibility': 'Eligibility is not declared; every episode is eligible.',
  'scorecard.rowDetail': 'View plugin row',
  'bar.treated': 'treated episodes',
  'bar.control': 'control episodes',
  'tasks.title': 'Tasks',
  'tasks.outcome': 'Outcome',
  'tasks.allOutcomes': 'All outcomes',
  'tasks.plugin': 'Plugin',
  'tasks.allPlugins': 'All plugins',
  'tasks.episodeSpan': 'Episode',
  'tasks.empty': 'No episodes in this range.',
  'tasks.capped': 'Showing the newest',
  'tasks.columnDate': 'Date and title',
  'tasks.columnStepsPerHuman': 'Steps per human message',
  'tasks.columnSteps': 'Steps',
  'tasks.columnTokens': 'Tokens (through cutoff)',
  'tasks.columnActive': 'Active time',
  'tasks.columnOutcome': 'Outcome',
  'tasks.columnVerified': 'Verified',
  'tasks.columnSubagents': 'Subagents',
  'tasks.columnGoal': 'Goal',
  'tasks.columnFailures': 'Failures',
  'tasks.verifiedYes': 'yes',
  'tasks.verifiedNo': 'no',
  'tasks.detail': 'Episode detail',
  'tasks.close': 'Close',
  'tasks.span': 'Span',
  'tasks.tokenPerStep': 'Tokens per step',
  'tasks.throughCutoff': 'Window cost',
  'tasks.fullEpisode': 'Full episode cost',
  'tasks.subagents': 'Subagents',
  'tasks.delegateCalls': 'Delegate calls',
  'tasks.parallelWidth': 'Parallel width',
  'tasks.parentWait': 'Parent wait',
  'tasks.goalsRow': 'Goals',
  'tasks.checkpoints': 'Checkpoints',
  'tasks.checkpointTotal': 'total',
  'tasks.checkpointCloses': 'closes',
  'tasks.checkpointVerified': 'verified',
  'tasks.noChildren': 'No child sessions.',
  'tasks.created': 'created',
  'tasks.completed': 'completed',
  'tasks.rounds': 'rounds',
  'tasks.phase': 'phase',
  'outcome.completed': 'completed',
  'outcome.failed': 'failed',
  'outcome.cut': 'cut',
  'outcome.blocked': 'blocked',
  'outcome.other': 'other',
  'outcome.open': 'open',
  'hypothesis.title': 'Hypotheses',
  'hypothesis.empty': 'No hypotheses are configured.',
  'hypothesis.loading': 'Reading the comparison windows…',
  'hypothesis.copy': 'Copy summary',
  'hypothesis.baseline': 'Baseline',
  'hypothesis.current': 'Current',
  'hypothesis.threshold': 'Threshold',
  'hypothesis.samples': 'Samples',
  'hypothesis.window': 'Window',
  'hypothesis.guardrail': 'Guardrail',
  'hypothesis.regressed': 'guardrail regressed',
  'hypothesis.regressedBlock': 'Guardrail regressed; support is blocked.',
  'hypothesis.collecting': 'Collecting more samples',
  'hypothesis.noBaseline': 'no baseline',
  'hypothesis.association': 'association, not proof',
  'hypothesis.status.collecting': 'collecting',
  'hypothesis.status.supported': 'supported in the observed window',
  'hypothesis.status.refuted': 'refuted in the observed window',
  'hypothesis.status.inconclusive': 'inconclusive in the observed window',
  'hypothesis.metric.verifiedCompletionRate': 'Verified completion rate',
  'hypothesis.metric.tokensPerEpisode': 'Tokens per episode',
  'hypothesis.metric.contextTokensPerStep': 'Context tokens per step',
  'hypothesis.metric.activeMinutesPerEpisode': 'Active minutes per episode',
  'hypothesis.metric.stepsPerHumanMessage': 'Steps per human message',
  'hypothesis.metric.humanMessagesPerCompletedGoal': 'Human messages per completed goal',
  'hypothesis.metric.delegateRate': 'Delegate rate',
  'hypothesis.metric.checkpointCoverage': 'Checkpoint coverage',
  'hypothesis.metric.parallelShare': 'Parallel share',
  'hypothesis.metric.remedyResolution': 'Remedy resolution',
  'hypothesis.metric.failureRate': 'Failure rate',
  'state.loading': 'Reading session logs…',
  'state.empty': 'No sessions recorded activity in this range.',
  'state.error': 'The report could not be loaded.',
  'detail.turn': 'turn',
  'detail.step': 'step',
  'blind.title': 'What this view cannot see',
  'time.minute': 'm ago',
  'time.hour': 'h ago',
  'time.day': 'd ago',
  'time.now': 'just now',

  'range.all': 'All',
  'window.sessions': 'sessions',
  'window.observedOf': 'observed of',
  'window.observed': 'observed',
  'window.installed': 'installed',
  'tab.more': 'More',
  'tab.errors': 'Errors',
  'status.notInstrumented': 'not instrumented',
  'status.notInstalled': 'not installed',
  'owner.unowned': 'Not owned by a plugin',
  'plugins.search': 'Filter plugins…',
  'plugins.searchLabel': 'Filter plugins',
  'plugins.filter.all': 'All',
  'plugins.filter.errors': 'Errors',
  'plugins.filter.silent': 'Silent',
  'plugins.filter.notLoaded': 'Not loaded',
  'plugins.sorted': 'Sorted by errors ↓',
  'plugins.table.label': 'Plugin health',
  'plugins.column.plugin': 'Plugin',
  'plugins.column.status': 'Status',
  'plugins.column.observed': 'Observed',
  'plugins.column.errors': 'Errors',
  'plugins.column.errorRate': 'Error rate',
  'plugins.column.lastError': 'Last error',
  'plugins.column.lastActivity': 'Last activity',
  'plugins.calls': 'calls',
  'plugins.rate.none': '—',
  'plugins.empty': 'No configured plugin row is available for this window.',
  'plugins.filteredEmpty': 'Nothing matches these filters.',
  'plugins.verdict.pluginHasErrors': 'plugin has errors',
  'plugins.verdict.pluginsHaveErrors': 'plugins have errors',
  'plugins.verdict.noPluginErrors': 'No plugin has an unrecovered error',
  'plugins.verdict.error': 'error',
  'plugins.verdict.errors': 'errors',
  'plugins.verdict.in': 'in',
  'plugins.verdict.session': 'session',
  'plugins.verdict.missingTool': 'configured tool is missing',
  'plugins.verdict.missingTools': 'configured tools are missing',
  'plugins.verdict.calm': 'No plugin has an unrecovered error in this window.',
  'plugins.verdict.attention': 'Something needs attention',
  'plugins.verdict.notMounted': 'prompt contribution is not mounted',
  'plugins.verdict.notMountedPlural': 'prompt contributions are not mounted',
  'plugins.verdict.sessions': 'sessions',
  'plugins.verdict.unowned': 'errors not owned by a plugin',
  'plugins.group.event': 'event',
  'plugins.group.events': 'events',
  'plugins.group.session': 'session',
  'plugins.group.sessions': 'sessions',
  'plugins.group.recovered': 'recovered',
  'plugins.group.lastSeen': 'last seen',
  'plugins.detail.in': 'in',
  'plugins.detail.of': 'of',
  'plugins.detail.recovered': 'recovered',
  'plugins.detail.viewInErrors': 'View in Errors',
  'plugins.detail.observedThrough': 'Observed through',
  'plugins.detail.noTools': 'no configured tool',
  'plugins.detail.trigger': 'trigger',
  'plugins.detail.groups': 'Exception groups',
  'plugins.detail.groupHint': 'click a group to see its trace',
  'plugins.detail.noGroups': 'No grouped exception in this window.',
  'plugins.detail.groupsCapped':
    'These groups are beyond the rendered bound; the whole-window counts stay on the row.',
  'plugins.detail.unrecovered': 'unrecovered',
  'plugins.silent.title': 'Silent',
  'plugins.guidance.title': 'Guidance plugins',
  'plugins.guidance.sub': 'prompt-only, no tool calls to fail',
  'plugins.guidance.note':
    'A guidance plugin registers prompt text or skills, so it has no error rate. “Not mounted” means the declared section or skill is missing from the live registries.',
  'plugins.notInstrumented.title': 'Installed, no signal row',
  'plugins.notInstrumented.sub': 'invisible to this view until a row maps them',
  'plugins.notInstrumented.note':
    'Their activity exists in session logs but cannot be attributed to them. A row is declarative config — adding one costs no code.',
  'plugins.unowned.title': 'Not owned by a plugin',
  'plugins.unowned.beyondCap':
    'Their groups are beyond the rendered bound; open Errors for the counts.',
  'plugins.viewInErrors': 'View in Errors →',
  'plugins.unavailable':
    'The installed plugin list is unavailable; only configured rows are shown. Missing plugins are not inferred.',
  'trace.failed': 'failed',
  'trace.completed': 'completed',
  'errors.verdict.group': 'exception group',
  'errors.verdict.groups': 'exception groups',
  'errors.verdict.error': 'error',
  'errors.verdict.errors': 'errors',
  'errors.verdict.in': 'in',
  'errors.verdict.session': 'session',
  'errors.verdict.of': 'of',
  'errors.verdict.recovered': 'fully recovered',
  'errors.verdict.back': 'Back to plugins →',
  'errors.search': 'Filter exceptions…',
  'errors.searchLabel': 'Filter exceptions',
  'errors.filter.plugin': 'Filter by plugin',
  'errors.filter.allPlugins': 'All plugins',
  'errors.filter.cuts': 'Turn cuts',
  'errors.scope.all': 'All',
  'errors.scope.plugin': 'Plugin-owned',
  'errors.scope.none': 'Unattributed',
  'errors.sorted': 'Last seen ↓',
  'errors.bounded': 'Showing the newest',
  'errors.table.label': 'Exception groups',
  'errors.column.exception': 'Exception',
  'errors.column.plugin': 'Plugin',
  'errors.column.events': 'Events',
  'errors.column.sessions': 'Sessions',
  'errors.column.recovered': 'Recovered',
  'errors.column.lastSeen': 'Last seen',
  'errors.empty': 'No failures in this range.',
  'errors.filteredEmpty': 'Nothing matches these filters.',
  'errors.detail.group': 'exception group',
  'errors.detail.event': 'event',
  'errors.detail.events': 'events',
  'errors.detail.sessions': 'sessions',
  'errors.detail.recovered': 'recovered',
  'errors.detail.firstSeen': 'first seen',
  'errors.detail.lastSeen': 'last seen',
  'errors.detail.strip': 'Occurrences in this group over time',
  'errors.detail.occurrence': 'Latest occurrence',
  'errors.detail.sessionsHeader': 'Sessions in this group',
  'errors.detail.selected': 'Selected exception',
  'issue.pluginOwned': 'plugin',
  'detail.session': 'Session',
  'detail.turnStep': 'Turn / step',
  'detail.source': 'Source',
  'detail.tool': 'Tool',
  'detail.call': 'Call',
  'detail.duration': 'Duration',
  'detail.recovered': 'Recovered',
  'detail.recoveredYes': 'yes',
  'detail.recoveredNo': 'no',
  'detail.owner': 'Owner',
  'detail.stack': 'Stack',
  'detail.unknownTool': 'unknown tool',
  'detail.unknownReason': 'unknown',
  'detail.stopNote': 'The turn stopped without completing; the recorded stop reason is',
  'detail.stackNotRecorded': 'not recorded for tool failures',
  'detail.message': 'Message',
  'detail.args': 'Arguments · excerpt',
  'detail.trace': 'Trace · recorded events',
  'detail.events': 'recorded events',
  'detail.traceEmpty': 'No events were recorded around this failure.',
  'detail.truncated':
    'The excerpt was truncated to its bound; the full value is in the session log.',
  'detail.stackNote':
    'Stack trace is not recorded for tool failures. This trace is the session event sequence; open it in Trajectory for the full call.',
  'detail.stackNoteProvider':
    'A provider failure records the failure facts, not a JavaScript stack. The session log carries the turn boundary.',
  'detail.open': 'Open in Trajectory',
  'detail.openSession': 'Open session',
  'detail.fix': 'Fix in new session',
  'detail.copy': 'Copy event',
  'detail.degraded': 'Opening a call or session is unavailable in this client.',
  'state.retry': 'Retry',
}

/** URL of one report request. */
export function reportUrl(range: Range, sessionId?: string, includeHypotheses = false): string {
  const session =
    sessionId === undefined || sessionId === '' ? '' : `&session=${encodeURIComponent(sessionId)}`
  const hypotheses = includeHypotheses ? '&hypotheses=1' : ''
  return `${REPORT_PATH}?range=${range}${session}${hypotheses}`
}

/** Read the optional Workspace service without making it a load requirement. */
function optionalWorkspace(ctx: ClientContext): WorkspaceFacade | undefined {
  try {
    return (ctx.reflect?.get('uiWorkspace') as WorkspaceFacade | undefined) ?? undefined
  } catch {
    return undefined
  }
}

/** Range selector; changing it refetches the report. */
export function RangeSelector({
  range,
  t,
  onRange,
}: {
  range: Range
  t: Translate
  onRange: (range: Range) => void
}): ReactNode {
  return (
    <fieldset className="dsh-obs-ranges" aria-label={t('range.label')}>
      {RANGE_OPTIONS.map((option) => (
        <button
          key={option}
          type="button"
          aria-pressed={option === range}
          onClick={() => onRange(option)}
        >
          {t(`range.${option}`)}
        </button>
      ))}
    </fieldset>
  )
}

/** The window line: sessions, events, and how many installed plugins are observed. */
export function WindowLine({ report, t }: { report: Report; t: Translate }): ReactNode {
  const observed = report.plugins.filter(
    (row) => row.group === 'plugin' || row.group === 'guidance',
  ).length
  // An unavailable enumeration is unknown: name only the known observation
  // count rather than inventing an installed total.
  const installed =
    report.pluginListStatus === 'available'
      ? `${observed} ${t('window.observedOf')} ${String(report.plugins.filter((row) => row.installed === true).length)} ${t('window.installed')}`
      : `${observed} ${t('window.observed')}`
  return (
    <span className="dsh-obs-window">
      {`${report.totals.sessions} ${t('window.sessions')} · ${report.totals.records} ${t('window.events')} · ${installed}`}
    </span>
  )
}

type Tab = 'plugins' | 'errors'

const TAB_KEYS: Record<Tab, string> = { plugins: 'tab.plugins', errors: 'tab.errors' }

/** The Plugins/Errors tab model, with arrow-key navigation and a More menu. */
export function TabBar({
  tab,
  legacy,
  t,
  onTab,
  onLegacy,
}: {
  tab: Tab
  legacy?: SubView
  t: Translate
  onTab: (tab: Tab) => void
  onLegacy: (view: SubView) => void
}): ReactNode {
  const tabs: readonly Tab[] = ['plugins', 'errors']
  const onKeyDown = (event: KeyboardEvent<HTMLButtonElement>, index: number): void => {
    const key = event.key
    let next: number | undefined
    if (key === 'ArrowRight') next = (index + 1) % tabs.length
    else if (key === 'ArrowLeft') next = (index - 1 + tabs.length) % tabs.length
    else if (key === 'Home') next = 0
    else if (key === 'End') next = tabs.length - 1
    if (next === undefined) return
    event.preventDefault()
    const target = tabs[next]
    if (target === undefined) return
    onTab(target)
    if (typeof document !== 'undefined') document.getElementById(`dsh-obs-tab-${target}`)?.focus()
  }
  return (
    <div className="dsh-obs-tabrow">
      <div className="dsh-obs-tabs" role="tablist" aria-label={t('tab.label')}>
        {tabs.map((value, index) => (
          <button
            key={value}
            type="button"
            role="tab"
            id={`dsh-obs-tab-${value}`}
            className="dsh-obs-tab"
            aria-selected={legacy === undefined && tab === value}
            aria-controls={value === 'plugins' ? PLUGINS_PANEL_ID : ERRORS_PANEL_ID}
            // While a More panel is open, the last primary tab stays in the Tab order.
            tabIndex={tab === value ? 0 : -1}
            onClick={() => onTab(value)}
            onKeyDown={(event) => onKeyDown(event, index)}
          >
            {t(TAB_KEYS[value])}
          </button>
        ))}
      </div>
      <details className="dsh-obs-more">
        <summary className="dsh-obs-more-summary">
          {legacy === undefined ? t('tab.more') : t(LEGACY_KEYS[legacy])}
        </summary>
        <ul className="dsh-obs-more-list" aria-label={t('tab.more')}>
          {LEGACY_VIEWS.map((view) => (
            <li key={view}>
              <button
                type="button"
                aria-current={legacy === view ? 'page' : undefined}
                onClick={() => onLegacy(view)}
              >
                {t(LEGACY_KEYS[view])}
              </button>
            </li>
          ))}
        </ul>
      </details>
    </div>
  )
}

/** Presentational body: header, the two tabs, the legacy views, and request states. */
export function ObservabilityPanel({
  range,
  report,
  error,
  t,
  onRange,
  now,
  sessionId,
  workspace,
  inspectCall,
  openView,
  onSubView,
  hypothesesLoading = false,
  onRetry,
}: {
  range: Range
  report: Report | null
  error: string | null
  t: Translate
  onRange: (range: Range) => void
  now: number
  sessionId?: string
  workspace?: WorkspaceFacade
  inspectCall?: (callId: string) => void
  openView?: (view: string, focus: string) => void
  /** Tells the view that a legacy panel was opened; Hypotheses refetches. */
  onSubView?: (view: SubView) => void
  hypothesesLoading?: boolean
  onRetry?: () => void
}): ReactNode {
  const [tab, setTab] = useState<Tab>('plugins')
  const [legacy, setLegacy] = useState<SubView | undefined>(undefined)
  const [errorsPlugin, setErrorsPlugin] = useState<string | undefined>(undefined)
  const [pluginFocus, setPluginFocus] = useState<string | undefined>(undefined)
  const [tasksSort, setTasksSort] = useState<TaskSort>({ key: 'start', direction: -1 })
  const [tasksOutcome, setTasksOutcome] = useState<EpisodeOutcome | 'all'>('all')
  const [tasksPlugin, setTasksPlugin] = useState<string | 'all'>('all')
  const [tasksSelected, setTasksSelected] = useState<string | undefined>(undefined)
  const openTab = (next: Tab): void => {
    setLegacy(undefined)
    setTab(next)
  }
  const openLegacy = (view: SubView): void => {
    setLegacy(view)
    onSubView?.(view)
  }
  const openErrors = (pluginId?: string): void => {
    setErrorsPlugin(pluginId)
    openTab('errors')
    // The control that opened the inbox (a table cell) is gone with the tab
    // switch; hand the keyboard to the Errors tab.
    if (typeof document !== 'undefined') document.getElementById('dsh-obs-tab-errors')?.focus()
  }
  const sortTasks = (key: TaskSortKey): void => {
    setTasksSort((current) =>
      current.key === key
        ? { key, direction: current.direction === 1 ? -1 : 1 }
        : { key, direction: key === 'start' ? -1 : 1 },
    )
  }
  const canOpenCall = inspectCall !== undefined || openView !== undefined
  const canOpen = (group: FailureGroup): boolean =>
    group.latest.sessionId === sessionId && canOpenCall && group.latest.callId !== undefined
      ? true
      : workspace !== undefined && group.latest.sessionId !== sessionId
  const openGroup = (group: FailureGroup): void => {
    if (group.latest.sessionId === sessionId) {
      const callId = group.latest.callId
      if (callId === undefined) return
      if (inspectCall !== undefined) inspectCall(callId)
      else openView?.('trajectory', callId)
      return
    }
    workspace?.openSession(group.latest.sessionId)
  }
  const actions: GroupActionProps = {
    ...(canOpenCall || workspace !== undefined
      ? { onOpen: openGroup, canOpen }
      : { degraded: true }),
    ...(workspace === undefined
      ? {}
      : {
          onFix: (group: FailureGroup) => {
            workspace.startSession(undefined, {
              prompt: failureFixPrompt([failureOf(group)], t),
              whenDraftExists: 'append',
            })
          },
        }),
    openLabel: (group: FailureGroup) =>
      group.latest.sessionId === sessionId ? t('detail.open') : t('detail.openSession'),
  }
  return (
    <div className="dsh-obs">
      <style>{CSS}</style>
      <header className="dsh-obs-header">
        <div className="dsh-obs-title-row">
          <div>
            <h2 className="dsh-obs-title">{t('view.label')}</h2>
            {report === null ? null : <WindowLine report={report} t={t} />}
          </div>
          <RangeSelector range={range} t={t} onRange={onRange} />
        </div>
        <TabBar tab={tab} legacy={legacy} t={t} onTab={openTab} onLegacy={openLegacy} />
      </header>
      {error !== null ? (
        <div className="dsh-obs-error" role="alert">
          <span>{`${t('state.error')} ${error}`}</span>
          {onRetry === undefined ? null : (
            <button type="button" className="dsh-obs-btn" onClick={onRetry}>
              {t('state.retry')}
            </button>
          )}
        </div>
      ) : report === null ? (
        <p className="dsh-obs-loading">{t('state.loading')}</p>
      ) : (
        <>
          {legacy !== undefined ? (
            <section className="dsh-obs-legacy" aria-label={t(LEGACY_KEYS[legacy])}>
              {legacy === 'overview' ? (
                <OverviewView
                  report={report}
                  t={t}
                  onOpenErrors={() => openErrors()}
                  onOpenRow={(rowId) => {
                    setPluginFocus(rowId)
                    openTab('plugins')
                  }}
                />
              ) : legacy === 'tasks' ? (
                <TasksView
                  report={report}
                  t={t}
                  sort={tasksSort}
                  outcome={tasksOutcome}
                  plugin={tasksPlugin}
                  {...(tasksSelected === undefined ? {} : { selectedId: tasksSelected })}
                  onSort={sortTasks}
                  onOutcome={setTasksOutcome}
                  onPlugin={setTasksPlugin}
                  onSelect={setTasksSelected}
                />
              ) : hypothesesLoading ? (
                <p className="dsh-obs-loading">{t('hypothesis.loading')}</p>
              ) : (
                <HypothesesView report={report} t={t} />
              )}
            </section>
          ) : (
            <section
              className="dsh-obs-tabpanel"
              role="tabpanel"
              id={tab === 'plugins' ? PLUGINS_PANEL_ID : ERRORS_PANEL_ID}
              aria-labelledby={`dsh-obs-tab-${tab}`}
            >
              {report.totals.sessions === 0 ? (
                <p className="dsh-obs-empty">{t('state.empty')}</p>
              ) : tab === 'plugins' ? (
                <PluginsView
                  report={report}
                  t={t}
                  now={now}
                  onOpenErrors={openErrors}
                  actions={actions}
                  {...(pluginFocus === undefined ? {} : { focusPlugin: pluginFocus })}
                />
              ) : (
                <ErrorsView
                  report={report}
                  t={t}
                  now={now}
                  {...(errorsPlugin === undefined ? {} : { pluginFilter: errorsPlugin })}
                  onPluginFilter={setErrorsPlugin}
                  actions={actions}
                  onOpenPlugins={() => openTab('plugins')}
                />
              )}
            </section>
          )}
          <BlindSpots report={report} t={t} />
        </>
      )}
    </div>
  )
}

/** The live view: fetch the selected range and render the two tabs. */
export function ObservabilityView({
  t,
  sessionId,
  workspace,
  inspectCall,
  openView,
}: {
  t: Translate
  sessionId?: string
  workspace?: WorkspaceFacade
  inspectCall?: (callId: string) => void
  openView?: (view: string, focus: string) => void
}): ReactNode {
  const [range, setRange] = useState<Range>('session')
  const [report, setReport] = useState<Report | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [now, setNow] = useState(() => Date.now())
  // The Hypotheses panel needs the declared comparison windows; everything else
  // must not pay for that corpus read.
  const [needsHypotheses, setNeedsHypotheses] = useState(false)
  const [hypothesesLoading, setHypothesesLoading] = useState(false)
  const [nonce, setNonce] = useState(0)
  useEffect(() => {
    let active = true
    const key = `${range}|${sessionId ?? ''}|${needsHypotheses ? 'h' : 'v'}`
    const cached = reportCache.get(key)
    // Show the last report for this range at once while the fresh one loads.
    if (cached !== undefined && Date.now() - cached.at < REPORT_CACHE_MS) setReport(cached.report)
    else setReport(null)
    setError(null)
    setNow(Date.now())
    if (needsHypotheses) setHypothesesLoading(true)
    fetch(reportUrl(range, sessionId, needsHypotheses), {
      headers: { accept: 'application/json' },
      credentials: 'same-origin',
    })
      .then(async (response) => {
        if (!response.ok) {
          const body = (await response.json().catch(() => undefined)) as
            | { error?: unknown }
            | undefined
          throw new Error(
            typeof body?.error === 'string'
              ? body.error
              : `The report request failed (${String(response.status)}).`,
          )
        }
        return (await response.json()) as Report
      })
      .then((value) => {
        reportCache.set(key, { at: Date.now(), report: value })
        if (active) {
          setReport(value)
          setHypothesesLoading(false)
        }
      })
      .catch((cause: unknown) => {
        if (active) {
          setError(cause instanceof Error ? cause.message : String(cause))
          setHypothesesLoading(false)
        }
      })
    return () => {
      active = false
    }
  }, [range, sessionId, needsHypotheses, nonce])
  return (
    <ObservabilityPanel
      range={range}
      report={report}
      error={error}
      t={t}
      onRange={setRange}
      now={now}
      {...(sessionId === undefined ? {} : { sessionId })}
      {...(workspace === undefined ? {} : { workspace })}
      {...(inspectCall === undefined ? {} : { inspectCall })}
      {...(openView === undefined ? {} : { openView })}
      hypothesesLoading={hypothesesLoading}
      onRetry={() => setNonce(nonce + 1)}
      onSubView={(view) => {
        if (view === 'hypotheses') setNeedsHypotheses(true)
      }}
    />
  )
}

/** Register the Observability view beside Chat and Trajectory. */
export function apply(ctx: ClientContext): void {
  try {
    ctx.effect(() => ctx.locale.register(NS, 'en', EN))
    const t = ctx.locale.bind(NS)
    ctx.slots.inject('conversation.view', () =>
      ctx.slots.register(
        { name: 'conversation.view', id: 'observability', order: 20, label: () => t('view.label') },
        (props) => {
          const workspace = optionalWorkspace(ctx)
          return (
            <ObservabilityView
              t={t}
              {...(props.sessionId === undefined ? {} : { sessionId: props.sessionId })}
              {...(props.inspectCall === undefined ? {} : { inspectCall: props.inspectCall })}
              {...(props.openView === undefined ? {} : { openView: props.openView })}
              {...(workspace === undefined ? {} : { workspace })}
            />
          )
        },
      ),
    )
  } catch (error) {
    console.error('observability: Client registration failed', error)
  }
}

const CSS = `
.dsh-obs {
  display: flex;
  flex-direction: column;
  gap: 16px;
  padding: 16px 20px 28px;
  overflow: auto;
  color: var(--dsw-alias-label-primary);
  font: inherit;
  font-size: 13px;
}
.dsh-obs-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
}
.dsh-obs-window {
  color: var(--dsw-alias-label-secondary);
  font-variant-numeric: tabular-nums;
}
.dsh-obs-ranges {
  display: flex;
  gap: 6px;
  margin: 0;
  padding: 0;
  border: 0;
}
.dsh-obs-ranges button {
  padding: 4px 12px;
  border: 1px solid var(--dsw-alias-border-l2);
  border-radius: var(--dsw-radius-sm);
  background: transparent;
  color: var(--dsw-alias-label-secondary);
  font: inherit;
  cursor: pointer;
}
.dsh-obs-ranges button[aria-pressed="true"] {
  border-color: var(--dsw-alias-state-business-primary);
  color: var(--dsw-alias-state-business-primary);
}
.dsh-obs-ranges button:focus-visible {
  outline: none;
  box-shadow: 0 0 0 2px var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary));
}
.dsh-obs-findings {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 12px 16px;
  border: 1px solid var(--dsw-alias-border-l2);
  border-left: 4px solid var(--dsw-alias-state-error-primary);
  border-radius: var(--dsw-radius-sm);
}
.dsh-obs-findings h2 {
  margin: 0;
  font-size: 13px;
  font-weight: 600;
}
.dsh-obs-findings ul {
  display: flex;
  flex-direction: column;
  gap: 4px;
  margin: 0;
  padding-left: 18px;
  color: var(--dsw-alias-label-secondary);
}
.dsh-obs-health {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 12px 16px;
  border: 1px solid var(--dsw-alias-border-l2);
  border-left-width: 4px;
  border-left-color: var(--dsw-alias-state-success-primary);
  border-radius: var(--dsw-radius-sm);
}
.dsh-obs-health[data-tone="attention"] {
  border-left-color: var(--dsw-alias-state-error-primary);
}
.dsh-obs-health-dot {
  width: 10px;
  height: 10px;
  flex: none;
  border-radius: 50%;
  background: var(--dsw-alias-state-success-primary);
}
.dsh-obs-health[data-tone="attention"] .dsh-obs-health-dot {
  background: var(--dsw-alias-state-error-primary);
}
.dsh-obs-health-text {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: 10px;
}
.dsh-obs-health-text strong {
  font-size: 15px;
}
.dsh-obs-health-text > span {
  color: var(--dsw-alias-label-secondary);
}
.dsh-obs-kpis {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(130px, 1fr));
  gap: 12px;
}
.dsh-obs-kpi {
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding: 10px 14px;
  border: 1px solid var(--dsw-alias-border-l2);
  border-radius: var(--dsw-radius-sm);
  background: transparent;
  color: inherit;
  font: inherit;
  text-align: left;
}
button.dsh-obs-kpi {
  cursor: pointer;
}
button.dsh-obs-kpi:hover {
  border-color: var(--dsw-alias-state-business-primary);
}
button.dsh-obs-kpi:focus-visible {
  outline: none;
  box-shadow: 0 0 0 2px var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary));
}
.dsh-obs-kpi-label {
  color: var(--dsw-alias-label-secondary);
  font-size: 12px;
}
.dsh-obs-kpi-value {
  font-size: 24px;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
  line-height: 1.1;
}
.dsh-obs-kpi[data-tone="error"] .dsh-obs-kpi-value {
  color: var(--dsw-alias-state-error-primary);
}
.dsh-obs-panel {
  padding: 12px 16px;
  border: 1px solid var(--dsw-alias-border-l2);
  border-radius: var(--dsw-radius-sm);
}
.dsh-obs-panel-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  margin-bottom: 8px;
}
.dsh-obs-panel-head h2,
.dsh-obs-section h2 {
  margin: 0;
  color: var(--dsw-alias-label-primary);
  font-size: 13px;
  font-weight: 600;
}
.dsh-obs-legend {
  display: flex;
  gap: 12px;
  color: var(--dsw-alias-label-secondary);
  font-size: 12px;
}
.dsh-obs-legend-item {
  display: inline-flex;
  align-items: center;
  gap: 5px;
}
.dsh-obs-swatch {
  width: 9px;
  height: 9px;
  border-radius: 2px;
  background: var(--dsw-alias-state-business-primary);
}
.dsh-obs-swatch[data-tone="errors"] {
  background: var(--dsw-alias-state-error-primary);
}
.dsh-obs-axis {
  fill: var(--dsw-alias-label-caption);
  font-size: 11px;
}
.dsh-obs-chart-empty {
  fill: var(--dsw-alias-label-caption);
  font-size: 12px;
}
.dsh-obs-bar[data-tone="events"] {
  fill: var(--dsw-alias-state-business-primary);
  opacity: 0.75;
}
.dsh-obs-bar[data-tone="errors"] {
  fill: var(--dsw-alias-state-error-primary);
}
.dsh-obs-section[data-tone="attention"] h2 {
  color: var(--dsw-alias-state-error-primary);
}
.dsh-obs-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(250px, 1fr));
  gap: 12px;
}
.dsh-obs-section {
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.dsh-obs-card {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 12px 14px;
  border: 1px solid var(--dsw-alias-border-l2);
  border-radius: var(--dsw-radius-sm);
}
.dsh-obs-card[data-status="error"] {
  border-color: var(--dsw-alias-state-error-primary);
}
.dsh-obs-card-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.dsh-obs-card-name {
  font-weight: 600;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.dsh-obs-pill {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  flex: none;
  padding: 1px 8px;
  border: 1px solid var(--dsw-alias-border-l2);
  border-radius: 999px;
  color: var(--dsw-alias-label-secondary);
  font-size: 11px;
  text-transform: lowercase;
}
.dsh-obs-pill::before {
  content: "";
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--dsw-alias-label-caption);
}
.dsh-obs-pill[data-status="active"] {
  color: var(--dsw-alias-state-success-primary);
}
.dsh-obs-pill[data-status="active"]::before {
  background: var(--dsw-alias-state-success-primary);
}
.dsh-obs-pill[data-status="error"],
.dsh-obs-pill[data-readiness="not mounted"] {
  color: var(--dsw-alias-state-error-primary);
}
.dsh-obs-pill[data-status="error"]::before,
.dsh-obs-pill[data-readiness="not mounted"]::before {
  background: var(--dsw-alias-state-error-primary);
}
.dsh-obs-pill[data-status="not loaded"] {
  color: var(--dsw-alias-brand-primary);
}
.dsh-obs-pill[data-status="not loaded"]::before {
  background: var(--dsw-alias-brand-primary);
}
.dsh-obs-card-metrics {
  display: flex;
  align-items: baseline;
  gap: 10px;
  color: var(--dsw-alias-label-secondary);
  font-variant-numeric: tabular-nums;
}
.dsh-obs-card-metrics strong {
  color: var(--dsw-alias-label-primary);
  font-size: 16px;
}
.dsh-obs-spark {
  display: block;
  width: 100%;
  height: 24px;
  color: var(--dsw-alias-state-business-primary);
}
.dsh-obs-spark rect {
  fill: currentColor;
  opacity: 0.7;
}
.dsh-obs-chips {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}
.dsh-obs-chip {
  padding: 1px 8px;
  border: 1px solid var(--dsw-alias-border-l2);
  border-radius: 999px;
  color: var(--dsw-alias-label-secondary);
  font-size: 11px;
}
.dsh-obs-chip[data-tone="errors"] {
  border-color: var(--dsw-alias-state-error-primary);
  color: var(--dsw-alias-state-error-primary);
}
.dsh-obs-more summary {
  color: var(--dsw-alias-label-secondary);
  cursor: pointer;
  font-size: 12px;
}
.dsh-obs-silent {
  display: flex;
  flex-direction: column;
  gap: 4px;
  margin: 0;
  padding: 0;
  list-style: none;
}
.dsh-obs-silent li {
  display: grid;
  grid-template-columns: minmax(120px, 200px) auto 1fr auto;
  align-items: center;
  gap: 10px;
  padding: 3px 0;
  border-bottom: 1px solid var(--dsw-alias-border-l2);
}
.dsh-obs-silent-name {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.dsh-obs-link {
  padding: 0;
  border: 0;
  background: transparent;
  color: var(--dsw-alias-state-business-primary);
  font: inherit;
  cursor: pointer;
  text-decoration: underline;
}
.dsh-obs-link:focus-visible {
  outline: none;
  box-shadow: 0 0 0 2px var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary));
}
.dsh-obs-bars {
  display: flex;
  flex-direction: column;
  gap: 6px;
  margin: 0;
  padding: 0;
  list-style: none;
}
.dsh-obs-bars li {
  display: grid;
  grid-template-columns: minmax(90px, 180px) 1fr auto;
  align-items: center;
  gap: 10px;
}
.dsh-obs-bars-label {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--dsw-alias-label-secondary);
}
.dsh-obs-bars-track {
  height: 8px;
  border-radius: 999px;
  background: var(--dsw-alias-border-l2);
  overflow: hidden;
}
.dsh-obs-bars-fill {
  display: block;
  height: 100%;
  border-radius: inherit;
  background: var(--dsw-alias-state-business-primary);
}
.dsh-obs-bars-fail {
  display: block;
  height: 100%;
  min-width: 1px;
  background: var(--dsw-alias-state-error-primary);
}
.dsh-obs-bars-value {
  font-variant-numeric: tabular-nums;
  color: var(--dsw-alias-label-secondary);
}
.dsh-obs-err {
  color: var(--dsw-alias-state-error-primary);
}
.dsh-obs-muted {
  color: var(--dsw-alias-label-caption);
}
.dsh-obs-blind {
  color: var(--dsw-alias-label-secondary);
}
.dsh-obs-blind summary {
  cursor: pointer;
  font-weight: 600;
}
.dsh-obs-blind ul {
  margin: 8px 0 0;
  padding-left: 18px;
}
.dsh-obs-error {
  color: var(--dsw-alias-state-error-primary);
}
.dsh-obs-timeline-chart {
  display: block;
  width: 100%;
  height: 96px;
}
.dsh-obs-tl-label {
  fill: var(--dsw-alias-label-secondary);
  font-size: 11px;
}
.dsh-obs-tl-bar[data-tone="steps"] {
  fill: var(--dsw-alias-state-business-primary);
  opacity: 0.75;
}
.dsh-obs-tl-bar[data-tone="tools"] {
  fill: var(--dsw-alias-brand-primary);
  opacity: 0.75;
}
.dsh-obs-tl-tick {
  stroke-width: 2;
}
.dsh-obs-tl-tick[data-tone="human"] {
  stroke: var(--dsw-alias-state-success-primary);
}
.dsh-obs-tl-tick[data-tone="errors"] {
  stroke: var(--dsw-alias-state-error-primary);
}
.dsh-obs-process-chart {
  display: block;
  width: 100%;
  height: 170px;
}
.dsh-obs-process-line {
  fill: none;
  stroke: var(--dsw-alias-state-business-primary);
  stroke-width: 2;
  stroke-linejoin: round;
}
.dsh-obs-process-marker[data-tone="decomposition"] {
  stroke: var(--dsw-alias-brand-primary);
  stroke-width: 1.5;
}
.dsh-obs-process-marker[data-tone="reflection"] {
  stroke: var(--dsw-alias-state-success-primary);
  stroke-width: 1.5;
  stroke-dasharray: 3 2;
}
.dsh-obs-process-step {
  fill: var(--dsw-alias-state-business-primary);
  opacity: 0.55;
}
.dsh-obs-swatch[data-tone="workers"] {
  background: var(--dsw-alias-state-business-primary);
}
.dsh-obs-swatch[data-tone="decomposition"] {
  background: var(--dsw-alias-brand-primary);
}
.dsh-obs-swatch[data-tone="reflection"] {
  background: var(--dsw-alias-state-success-primary);
}
.dsh-obs-process-summary {
  margin-top: 8px;
}
.dsh-obs-turn-rows {
  display: flex;
  flex-wrap: wrap;
  gap: 2px 18px;
  margin: 6px 0 0;
  padding: 0;
  list-style: none;
  color: var(--dsw-alias-label-secondary);
  font-size: 12px;
  font-variant-numeric: tabular-nums;
}
.dsh-obs-turn-row {
  display: inline-flex;
  gap: 6px;
}
.dsh-obs-turn-row > span + span::before {
  content: "·";
  margin-right: 6px;
  color: var(--dsw-alias-label-caption);
}
.dsh-obs-turn-row [data-tone="error"] {
  color: var(--dsw-alias-state-error-primary);
}
.dsh-obs-series-chart {
  display: block;
  width: 100%;
  height: 140px;
}
.dsh-obs-token-track {
  border-radius: 999px;
  overflow: hidden;
  background: var(--dsw-alias-border-l2);
}
.dsh-obs-token-bar {
  display: block;
  width: 100%;
}
.dsh-obs-token-bar rect[data-tone="cacheRead"] {
  fill: var(--dsw-alias-state-business-primary);
}
.dsh-obs-token-bar rect[data-tone="input"] {
  fill: var(--dsw-alias-brand-primary);
}
.dsh-obs-token-bar rect[data-tone="output"] {
  fill: var(--dsw-alias-state-success-primary);
}
.dsh-obs-swatch[data-tone="cacheRead"] {
  background: var(--dsw-alias-state-business-primary);
}
.dsh-obs-swatch[data-tone="input"] {
  background: var(--dsw-alias-brand-primary);
}
.dsh-obs-swatch[data-tone="output"] {
  background: var(--dsw-alias-state-success-primary);
}
.dsh-obs-token-caption {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
  margin: 8px 0 0;
  color: var(--dsw-alias-label-secondary);
  font-size: 12px;
}
.dsh-obs-token-key {
  display: inline-flex;
  align-items: center;
  gap: 5px;
}
.dsh-obs-tabs {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
  border-bottom: 1px solid var(--dsw-alias-border-l2);
}
.dsh-obs-tab {
  padding: 6px 12px;
  border: 0;
  border-bottom: 2px solid transparent;
  background: transparent;
  color: var(--dsw-alias-label-secondary);
  font: inherit;
  cursor: pointer;
}
.dsh-obs-tab[aria-selected="true"] {
  border-bottom-color: var(--dsw-alias-state-business-primary);
  color: var(--dsw-alias-state-business-primary);
}
.dsh-obs-tab:focus-visible {
  outline: none;
  box-shadow: 0 0 0 2px var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary));
}
.dsh-obs-tabpanel {
  display: flex;
  flex-direction: column;
  gap: 16px;
}
.dsh-obs-columns {
  columns: 1;
  column-gap: 16px;
}
@media (min-width: 901px) {
  .dsh-obs-columns {
    columns: 2;
  }
}
.dsh-obs-columns > * {
  break-inside: avoid;
  margin: 0 0 16px;
}
.dsh-obs-tiles {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(150px, 1fr));
  gap: 12px;
}
.dsh-obs-tile {
  padding: 10px 14px;
  border: 1px solid var(--dsw-alias-border-l2);
  border-radius: var(--dsw-radius-sm);
  min-width: 0;
}
.dsh-obs-tile-head {
  display: flex;
  justify-content: space-between;
  gap: 8px;
  color: var(--dsw-alias-label-secondary);
}
.dsh-obs-tile dl {
  display: flex;
  flex-wrap: wrap;
  gap: 4px 14px;
  margin: 8px 0 0;
}
.dsh-obs-tile dl div {
  display: flex;
  align-items: baseline;
  gap: 4px;
}
.dsh-obs-tile dt {
  color: var(--dsw-alias-label-caption);
  font-size: 11px;
}
.dsh-obs-tile dd {
  margin: 0;
  font-variant-numeric: tabular-nums;
}
.dsh-obs-tile-note {
  margin: 6px 0 0;
}
.dsh-obs-dq {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(150px, 1fr));
  gap: 4px 16px;
  margin: 0;
  padding: 0;
  list-style: none;
  color: var(--dsw-alias-label-secondary);
  font-variant-numeric: tabular-nums;
}
.dsh-obs-dq li {
  display: flex;
  justify-content: space-between;
  gap: 8px;
  padding: 2px 0;
  border-bottom: 1px solid var(--dsw-alias-border-l2);
}
.dsh-obs-task-controls {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 10px;
  margin-bottom: 8px;
  color: var(--dsw-alias-label-secondary);
}
.dsh-obs-task-controls label {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}
.dsh-obs-task-controls select {
  padding: 2px 6px;
  border: 1px solid var(--dsw-alias-border-l2);
  border-radius: var(--dsw-radius-sm);
  background: transparent;
  color: inherit;
  font: inherit;
}
.dsh-obs-table-wrap {
  overflow-x: auto;
}
.dsh-obs-table {
  width: 100%;
  border-collapse: collapse;
  font-variant-numeric: tabular-nums;
}
.dsh-obs-table th {
  padding: 4px 8px;
  border-bottom: 1px solid var(--dsw-alias-border-l2);
  color: var(--dsw-alias-label-secondary);
  font-weight: 600;
  text-align: left;
  white-space: nowrap;
}
.dsh-obs-table th button {
  padding: 0;
  border: 0;
  background: transparent;
  color: inherit;
  font: inherit;
  cursor: pointer;
}
.dsh-obs-table th button:focus-visible {
  outline: none;
  box-shadow: 0 0 0 2px var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary));
}
.dsh-obs-table td {
  padding: 4px 8px;
  border-bottom: 1px solid var(--dsw-alias-border-l2);
  vertical-align: top;
}
.dsh-obs-table tr[data-selected="true"] td {
  border-bottom-color: var(--dsw-alias-state-business-primary);
}
.dsh-obs-facts {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(150px, 1fr));
  gap: 8px 16px;
  margin: 8px 0 0;
}
.dsh-obs-facts div {
  display: flex;
  flex-direction: column;
  gap: 1px;
  min-width: 0;
}
.dsh-obs-facts dt {
  color: var(--dsw-alias-label-caption);
  font-size: 11px;
}
.dsh-obs-facts dd {
  margin: 0;
  font-variant-numeric: tabular-nums;
}
.dsh-obs-panel h3 {
  margin: 12px 0 4px;
  color: var(--dsw-alias-label-secondary);
  font-size: 12px;
  font-weight: 600;
}
.dsh-obs-score-goal {
  margin: 0;
  color: var(--dsw-alias-label-secondary);
}
.dsh-obs-hypo-list {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(260px, 1fr));
  gap: 12px;
}
.dsh-obs-hypo {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 12px 14px;
  border: 1px solid var(--dsw-alias-border-l2);
  border-radius: var(--dsw-radius-sm);
}
.dsh-obs-hypo[data-status="supported"] {
  border-color: var(--dsw-alias-state-success-primary);
}
.dsh-obs-hypo[data-status="refuted"] {
  border-color: var(--dsw-alias-state-error-primary);
}

.dsh-obs-title-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  flex-wrap: wrap;
}
.dsh-obs-title {
  margin: 0;
  font-size: 18px;
  font-weight: 600;
  color: var(--dsw-alias-label-primary);
}
.dsh-obs-tabrow {
  display: flex;
  align-items: center;
  gap: 12px;
  margin-top: 12px;
}
.dsh-obs-tabrow .dsh-obs-tabs {
  flex: 1;
  border-bottom: 0;
}
.dsh-obs-tabrow {
  border-bottom: 1px solid var(--dsw-alias-border-l2);
}
.dsh-obs-more {
  position: relative;
  margin-left: auto;
  padding-bottom: 4px;
}
.dsh-obs-more-summary {
  list-style: none;
  padding: 4px 8px;
  border-radius: var(--dsw-radius-sm);
}
.dsh-obs-more-summary::-webkit-details-marker {
  display: none;
}
.dsh-obs-more ul {
  position: absolute;
  right: 0;
  top: 100%;
  z-index: 5;
  min-width: 160px;
  margin: 4px 0 0;
  padding: 4px;
  list-style: none;
  background: var(--dsw-alias-surface-primary);
  border: 1px solid var(--dsw-alias-border-l2);
  border-radius: var(--dsw-radius-sm);
}
.dsh-obs-more li button {
  width: 100%;
  padding: 5px 8px;
  border: 0;
  border-radius: var(--dsw-radius-sm);
  background: transparent;
  color: var(--dsw-alias-label-primary);
  font: inherit;
  text-align: left;
  cursor: pointer;
}
.dsh-obs-more li button:hover {
  background: var(--dsw-alias-fill-l2);
}
.dsh-obs-toolbar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  padding: 12px 0 8px;
}
.dsh-obs-search {
  display: flex;
  flex: 1 1 200px;
  max-width: 280px;
  align-items: center;
  gap: 6px;
  padding: 3px 8px;
  border: 1px solid var(--dsw-alias-border-l2);
  border-radius: var(--dsw-radius-sm);
  color: var(--dsw-alias-label-caption);
}
.dsh-obs-search input {
  flex: 1;
  min-width: 0;
  border: 0;
  background: transparent;
  color: var(--dsw-alias-label-primary);
  font: inherit;
  font-size: 12px;
  outline: none;
}
.dsh-obs-search:focus-within {
  border-color: var(--dsw-alias-state-business-primary);
  box-shadow: 0 0 0 2px var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary));
}
.dsh-obs-select {
  font: inherit;
  font-size: 12px;
  color: var(--dsw-alias-label-secondary);
  background: var(--dsw-alias-surface-primary);
  border: 1px solid var(--dsw-alias-border-l2);
  border-radius: var(--dsw-radius-sm);
  padding: 3px 8px;
}
.dsh-obs-fchip {
  padding: 3px 9px;
  border: 1px solid transparent;
  border-radius: 999px;
  background: transparent;
  color: var(--dsw-alias-label-secondary);
  font: inherit;
  font-size: 12px;
  cursor: pointer;
}
.dsh-obs-fchip[aria-pressed="true"] {
  border-color: var(--dsw-alias-border-l2);
  background: var(--dsw-alias-fill-l2);
  color: var(--dsw-alias-label-primary);
}
.dsh-obs-fchip:focus-visible,
.dsh-obs-row-btn:focus-visible,
.dsh-obs-group-btn:focus-visible,
.dsh-obs-issue-btn:focus-visible,
.dsh-obs-btn:focus-visible,
.dsh-obs-select:focus-visible {
  outline: none;
  box-shadow: 0 0 0 2px var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary));
}
.dsh-obs-n {
  margin-left: 5px;
  color: var(--dsw-alias-label-caption);
  font-variant-numeric: tabular-nums;
}
.dsh-obs-sort {
  margin-left: auto;
  color: var(--dsw-alias-label-caption);
  font-size: 12px;
}
.dsh-obs-verdict {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  margin: 14px 0 0;
  padding: 9px 12px;
  border: 1px solid var(--dsw-alias-border-l2);
  border-left: 3px solid var(--dsw-alias-state-success-primary);
  border-radius: var(--dsw-radius-sm);
  color: var(--dsw-alias-label-secondary);
  font-size: 12px;
}
.dsh-obs-verdict[data-tone="attention"] {
  border-left-color: var(--dsw-alias-state-error-primary);
}
.dsh-obs-dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  flex: none;
  background: var(--dsw-alias-state-success-primary);
}
.dsh-obs-verdict[data-tone="attention"] .dsh-obs-dot {
  background: var(--dsw-alias-state-error-primary);
}
.dsh-obs-sep {
  color: var(--dsw-alias-label-caption);
}
.dsh-obs-verdict .dsh-obs-link {
  margin-left: auto;
}
.dsh-obs-num {
  text-align: right;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}
.dsh-obs-row {
  cursor: pointer;
}
.dsh-obs-row:hover td {
  background: var(--dsw-alias-fill-l2);
}
.dsh-obs-row[data-status="error"] td:first-child {
  box-shadow: inset 2px 0 0 var(--dsw-alias-state-error-primary);
}
.dsh-obs-row[data-status="not loaded"] td:first-child {
  box-shadow: inset 2px 0 0 var(--dsw-alias-brand-primary);
}
.dsh-obs-row-btn {
  display: flex;
  align-items: center;
  gap: 9px;
  width: 100%;
  padding: 0;
  border: 0;
  background: transparent;
  color: inherit;
  font: inherit;
  text-align: left;
  cursor: pointer;
}
.dsh-obs-chev {
  flex: none;
  color: var(--dsw-alias-label-caption);
  font-size: 15px;
  line-height: 1;
  transition: transform 0.12s ease;
}
.dsh-obs-row[data-open="true"] .dsh-obs-chev {
  transform: rotate(90deg);
}
.dsh-obs-name {
  font-weight: 500;
  white-space: nowrap;
}
.dsh-obs-sub {
  display: block;
  max-width: 300px;
  margin-top: 1px;
  overflow: hidden;
  color: var(--dsw-alias-label-caption);
  font-size: 11px;
  font-weight: 400;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.dsh-obs-rate {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  justify-content: flex-end;
}
.dsh-obs-bar {
  width: 34px;
  height: 4px;
  overflow: hidden;
  border-radius: 2px;
  background: var(--dsw-alias-border-l2);
}
.dsh-obs-bar i {
  display: block;
  height: 100%;
  background: var(--dsw-alias-state-error-primary);
}
.dsh-obs-detail-row > td {
  padding: 0;
  background: var(--dsw-alias-fill-l1);
}
.dsh-obs-detail-in {
  padding: 12px 14px 16px 30px;
}
.dsh-obs-detail-head {
  display: flex;
  align-items: baseline;
  flex-wrap: wrap;
  gap: 10px;
}
.dsh-obs-detail-head h3 {
  margin: 0;
  font-size: 14px;
  font-weight: 600;
}
.dsh-obs-detail-goal {
  margin: 6px 0 0;
  color: var(--dsw-alias-label-secondary);
}
.dsh-obs-section-line {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 10px;
  margin: 16px 0 6px;
}
.dsh-obs-section-line h4 {
  margin: 0;
  color: var(--dsw-alias-label-secondary);
  font-size: 12px;
  font-weight: 600;
}
.dsh-obs-groups {
  overflow: hidden;
  border: 1px solid var(--dsw-alias-border-l2);
  border-radius: var(--dsw-radius-sm);
}
.dsh-obs-group + .dsh-obs-group {
  border-top: 1px solid var(--dsw-alias-border-l2);
}
.dsh-obs-group-btn {
  display: grid;
  grid-template-columns: minmax(0, 1fr) 62px 70px 86px 92px;
  gap: 10px;
  align-items: center;
  width: 100%;
  padding: 8px 10px;
  border: 0;
  background: transparent;
  color: inherit;
  font: inherit;
  text-align: left;
  cursor: pointer;
}
.dsh-obs-group-btn:hover {
  background: var(--dsw-alias-fill-l2);
}
.dsh-obs-ex {
  min-width: 0;
}
.dsh-obs-ex strong {
  font-weight: 600;
}
.dsh-obs-ex span {
  display: block;
  margin-top: 1px;
  overflow: hidden;
  color: var(--dsw-alias-label-caption);
  font-size: 12px;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.dsh-obs-c {
  color: var(--dsw-alias-label-secondary);
  font-size: 12px;
  font-variant-numeric: tabular-nums;
  text-align: right;
}
.dsh-obs-c small {
  display: block;
  color: var(--dsw-alias-label-caption);
  font-size: 10.5px;
}
.dsh-obs-group-btn[aria-expanded="true"] {
  background: var(--dsw-alias-fill-l2);
  box-shadow: inset 2px 0 0 var(--dsw-alias-state-business-primary);
}
.dsh-obs-group-in {
  padding: 8px 12px 14px;
  border-top: 1px dashed var(--dsw-alias-border-l2);
}
.dsh-obs-occ {
  margin-top: 10px;
  padding: 12px 14px;
  border: 1px solid var(--dsw-alias-border-l2);
  border-radius: var(--dsw-radius-sm);
  background: var(--dsw-alias-surface-primary);
}
.dsh-obs-msg {
  margin: 10px 0 0;
  padding: 8px 10px;
  overflow-wrap: anywhere;
  border: 1px solid var(--dsw-alias-state-error-primary);
  border-radius: var(--dsw-radius-sm);
  color: var(--dsw-alias-state-error-primary);
  font-family: ui-monospace, "Cascadia Code", Consolas, monospace;
  font-size: 11.5px;
}
.dsh-obs-args {
  margin: 6px 0 0;
  padding: 8px 10px;
  overflow-x: auto;
  border: 1px solid var(--dsw-alias-border-l2);
  border-radius: var(--dsw-radius-sm);
  background: var(--dsw-alias-bg-base);
  color: var(--dsw-alias-label-secondary);
  font-family: ui-monospace, "Cascadia Code", Consolas, monospace;
  font-size: 11.5px;
}
.dsh-obs-sec {
  margin: 14px 0 0;
}
.dsh-obs-sec h4 {
  margin: 0 0 6px;
  color: var(--dsw-alias-label-caption);
  font-size: 11px;
  font-weight: 600;
  letter-spacing: 0.03em;
  text-transform: uppercase;
}
.dsh-obs-sec-head {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 10px;
}
.dsh-obs-trace {
  margin: 0;
  padding: 0;
  list-style: none;
  border-left: 1px solid var(--dsw-alias-border-l2);
}
.dsh-obs-trace li {
  position: relative;
  display: grid;
  grid-template-columns: 76px minmax(0, 1fr);
  gap: 8px;
  padding: 3px 0 3px 10px;
  font-size: 11.5px;
}
.dsh-obs-trace li::before {
  content: "";
  position: absolute;
  left: -4px;
  top: 9px;
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: var(--dsw-alias-label-caption);
}
.dsh-obs-trace li[data-fail="true"]::before {
  background: var(--dsw-alias-state-error-primary);
}
.dsh-obs-trace li[data-fail="true"] .dsh-obs-trace-event {
  color: var(--dsw-alias-state-error-primary);
}
.dsh-obs-trace li[data-ok="true"]::before {
  background: var(--dsw-alias-state-success-primary);
}
.dsh-obs-trace-time {
  padding-top: 1px;
  color: var(--dsw-alias-label-caption);
  font-family: ui-monospace, "Cascadia Code", Consolas, monospace;
  font-size: 10.5px;
  font-variant-numeric: tabular-nums;
}
.dsh-obs-trace-event {
  overflow-wrap: anywhere;
  color: var(--dsw-alias-label-secondary);
}
.dsh-obs-note {
  margin: 10px 0 0;
  padding: 7px 9px;
  border-radius: var(--dsw-radius-sm);
  background: var(--dsw-alias-fill-l1);
  color: var(--dsw-alias-label-caption);
  font-size: 11px;
}
.dsh-obs-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  align-items: center;
}
.dsh-obs-btn {
  padding: 4px 10px;
  border: 1px solid var(--dsw-alias-border-l2);
  border-radius: var(--dsw-radius-sm);
  background: transparent;
  color: var(--dsw-alias-label-secondary);
  font: inherit;
  font-size: 12px;
  cursor: pointer;
}
.dsh-obs-btn:hover {
  background: var(--dsw-alias-fill-l2);
  color: var(--dsw-alias-label-primary);
}
.dsh-obs-btn-primary {
  border-color: var(--dsw-alias-label-primary);
  background: var(--dsw-alias-label-primary);
  color: var(--dsw-alias-bg-base);
  font-weight: 500;
}
.dsh-obs-foot-card {
  margin: 14px 0 0;
  padding: 10px 12px;
  border: 1px solid var(--dsw-alias-border-l2);
  border-radius: var(--dsw-radius-sm);
}
.dsh-obs-foot-head {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 10px;
}
.dsh-obs-foot-head h3 {
  margin: 0;
  color: var(--dsw-alias-label-secondary);
  font-size: 12px;
  font-weight: 600;
}
.dsh-obs-foot-head span {
  color: var(--dsw-alias-label-caption);
  font-size: 11.5px;
}
.dsh-obs-foot-card p {
  margin: 6px 0 0;
  color: var(--dsw-alias-label-caption);
  font-size: 12px;
}
.dsh-obs-tags {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  margin-top: 8px;
}
.dsh-obs-tag {
  padding: 1px 8px;
  border: 1px solid var(--dsw-alias-border-l2);
  border-radius: 999px;
  color: var(--dsw-alias-label-secondary);
  font-size: 11px;
}
.dsh-obs-tag[data-readiness="not mounted"] {
  border-color: var(--dsw-alias-state-error-primary);
  color: var(--dsw-alias-state-error-primary);
}
.dsh-obs-split {
  display: grid;
  grid-template-columns: minmax(0, 1fr) 420px;
  gap: 14px;
  align-items: start;
}
.dsh-obs-side {
  position: sticky;
  top: 16px;
}
.dsh-obs-card {
  overflow: hidden;
  border: 1px solid var(--dsw-alias-border-l2);
  border-radius: var(--dsw-radius-sm);
}
.dsh-obs-issue-card {
  overflow: hidden;
  border: 1px solid var(--dsw-alias-border-l2);
  border-radius: var(--dsw-radius-sm);
  background: var(--dsw-alias-surface-primary);
}
.dsh-obs-issue-head {
  padding: 12px 14px 10px;
  border-bottom: 1px solid var(--dsw-alias-border-l2);
}
.dsh-obs-crumb {
  display: flex;
  align-items: center;
  gap: 8px;
  color: var(--dsw-alias-label-caption);
  font-size: 11.5px;
}
.dsh-obs-issue-head h3 {
  margin: 6px 0 0;
  font-size: 14px;
  font-weight: 600;
  line-height: 1.3;
}
.dsh-obs-issue-head .dsh-obs-msg {
  margin: 6px 0 0;
  padding: 0;
  border: 0;
  background: transparent;
  color: var(--dsw-alias-label-secondary);
  font-family: inherit;
  font-size: 12px;
}
.dsh-obs-issue-card > .dsh-obs-actions {
  padding: 10px 14px;
  border-bottom: 1px solid var(--dsw-alias-border-l2);
}
.dsh-obs-issue-body {
  padding: 12px 14px 14px;
}
.dsh-obs-stats {
  display: flex;
  flex-wrap: wrap;
  gap: 4px 14px;
  color: var(--dsw-alias-label-secondary);
  font-size: 12px;
  font-variant-numeric: tabular-nums;
}
.dsh-obs-stats b {
  color: var(--dsw-alias-label-primary);
}
.dsh-obs-issue-row[data-selected="true"] td {
  background: var(--dsw-alias-fill-l2);
}
.dsh-obs-issue-row[data-selected="true"] td:first-child {
  box-shadow: inset 2px 0 0 var(--dsw-alias-state-business-primary);
}
.dsh-obs-issue-btn {
  display: block;
  width: 100%;
  padding: 0;
  border: 0;
  background: transparent;
  color: inherit;
  font: inherit;
  text-align: left;
  cursor: pointer;
}
.dsh-obs-ex-name {
  overflow: hidden;
  font-size: 12px;
  font-weight: 600;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.dsh-obs-ex-msg {
  display: block;
  margin-top: 1px;
  overflow: hidden;
  color: var(--dsw-alias-label-caption);
  font-size: 11.5px;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.dsh-obs-plugin-cell {
  color: var(--dsw-alias-label-secondary);
  font-size: 12px;
  white-space: nowrap;
}
.dsh-obs-plugin-cell small {
  display: block;
  color: var(--dsw-alias-label-caption);
  font-size: 10.5px;
}
.dsh-obs-last {
  color: var(--dsw-alias-label-secondary);
  font-size: 12px;
}
.dsh-obs-also {
  display: flex;
  flex-direction: column;
  gap: 4px;
  margin: 0;
  padding: 0;
  list-style: none;
}
.dsh-obs-also li {
  display: flex;
  justify-content: space-between;
  gap: 8px;
  padding: 3px 0;
  border-bottom: 1px solid var(--dsw-alias-border-l2);
  color: var(--dsw-alias-label-secondary);
  font-size: 12px;
}
.dsh-obs-also li:last-child {
  border-bottom: 0;
}
.dsh-obs-empty,
.dsh-obs-loading {
  padding: 18px 0;
  color: var(--dsw-alias-label-caption);
  font-size: 12px;
}
.dsh-obs-error {
  display: flex;
  align-items: center;
  gap: 10px;
  margin: 12px 0 0;
  padding: 8px 10px;
  border: 1px solid var(--dsw-alias-state-error-primary);
  border-radius: var(--dsw-radius-sm);
  color: var(--dsw-alias-state-error-primary);
  font-size: 12px;
}
.dsh-obs-legacy {
  display: flex;
  flex-direction: column;
  gap: 16px;
}
.dsh-obs-strip {
  margin-top: 10px;
}
.dsh-obs-strip-bars {
  display: flex;
  align-items: flex-end;
  gap: 2px;
  height: 32px;
}
.dsh-obs-strip-bars i {
  flex: 1;
  min-height: 2px;
  border-radius: 1px 1px 0 0;
  background: var(--dsw-alias-state-error-primary);
  opacity: 0.75;
}
.dsh-obs-silent-group {
  margin-top: 10px;
  border: 1px solid var(--dsw-alias-border-l2);
  border-radius: var(--dsw-radius-sm);
  padding: 6px 10px;
}
.dsh-obs-silent-group summary {
  color: var(--dsw-alias-label-secondary);
  font-size: 12px;
  cursor: pointer;
}
.dsh-obs-silent-group ul {
  list-style: none;
  margin: 6px 0 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.dsh-obs-silent-group li {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: 8px;
  padding: 3px 0;
  border-bottom: 1px solid var(--dsw-alias-border-l2);
  font-size: 12px;
}
.dsh-obs-silent-group li:last-child {
  border-bottom: 0;
}
@media (max-width: 1000px) {
  .dsh-obs-split {
    grid-template-columns: 1fr;
  }
  .dsh-obs-side {
    position: static;
  }
}
@media (prefers-reduced-motion: reduce) {
  .dsh-obs-chev {
    transition: none;
  }
}
@media (max-width: 860px) {
  .dsh-obs-group-btn {
    grid-template-columns: minmax(0, 1fr) 54px 64px;
  }
  .dsh-obs-hidable {
    display: none;
  }
  .dsh-obs-sub {
    max-width: 180px;
  }
}
@media (max-width: 600px) {
  .dsh-obs-tabrow {
    flex-wrap: wrap;
  }
  .dsh-obs-toolbar .dsh-obs-search {
    flex-basis: 100%;
    max-width: none;
  }
  .dsh-obs-row .dsh-obs-num {
    white-space: nowrap;
  }
  .dsh-obs-sub {
    max-width: 120px;
  }
}
`

export * from './detail.js'
export * from './errors.js'
export * from './legacy.js'
export * from './plugins.js'
