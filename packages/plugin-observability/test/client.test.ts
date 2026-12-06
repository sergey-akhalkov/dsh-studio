import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { SessionEvent } from '@deepseek-ai/dsh-session'
import { buildSync } from 'esbuild'
import { describe, expect, it, vi } from 'vitest'
import type { HypothesisResult } from '../src/host/hypotheses.ts'
import type { InstalledPluginRead } from '../src/host/plugins.ts'
import { extractRecords } from '../src/host/records.ts'
import type {
  EpisodeReport,
  FailureEntry,
  ProcessComparison,
  ProcessSummary,
  ProcessTimelineData,
} from '../src/host/report.ts'
import { buildReport, type Report } from '../src/host/report.ts'
import { parseRows } from '../src/host/rows.ts'
import type { Scorecard } from '../src/host/scorecards.ts'
import type { ReadinessSources } from '../src/host/status.ts'
import { failureGroup, occurrence } from './fixtures/contract.ts'

const packageDir = fileURLToPath(new URL('..', import.meta.url))

const NOW = new Date(2026, 9, 31, 12, 30).getTime()
const MINUTE = 60_000
const SECRET = 'SECRET-TOKEN-123'

/** An installed plugin set for the fixtures; the label is the id unless overridden. */
function installedPlugins(
  ...plugins: Array<{ id: string; label?: string } | string>
): InstalledPluginRead {
  return {
    status: 'available',
    plugins: plugins.map((plugin) => {
      const id = typeof plugin === 'string' ? plugin : plugin.id
      const label = typeof plugin === 'string' ? plugin : (plugin.label ?? plugin.id)
      return { packageName: `@dsh-studio/plugin-${id}`, id, label }
    }),
  }
}

let seq = 0

function event(type: string, data: Record<string, unknown>, time: number): SessionEvent {
  seq += 1
  return { type, seq, time, data } as unknown as SessionEvent
}

function fixtureReport(range: 'session' | 'week' = 'session'): Report {
  const records = extractRecords('session-1', [
    event('turn/start', { turn: 1 }, NOW - 7 * MINUTE),
    event('step/start', { turn: 1, step: 1 }, NOW - 6 * MINUTE),
    event(
      'user/message',
      {
        role: 'user',
        id: 'm0',
        content: [{ type: 'text', text: SECRET }],
        source: { kind: 'user' },
      },
      NOW - 5 * MINUTE,
    ),
    event(
      'tool/call',
      { turn: 1, step: 1, callId: 'c1', name: 'delegate', arguments: '{}' },
      NOW - 4 * MINUTE,
    ),
    event(
      'tool/call',
      { turn: 1, step: 1, callId: 'c2', name: 'write', arguments: '{"path":"notes.md"}' },
      NOW - 3 * MINUTE,
    ),
    event(
      'tool/result',
      {
        turn: 1,
        step: 1,
        message: {
          role: 'tool',
          id: 'm1',
          content: [],
          source: { kind: 'tool', callId: 'c2' },
          toolCallId: 'c2',
          isError: true,
        },
      },
      NOW - 2 * MINUTE,
    ),
    event('turn/end', { turn: 1, reason: { kind: 'completed' } }, NOW - MINUTE),
  ])
  const configured = parseRows({
    rows: [
      { id: 'delegation', label: 'Delegation', kind: 'signal', match: [{ tool: 'delegate' }] },
      {
        id: 'silent-signal',
        label: 'Silent plugin',
        kind: 'signal',
        trigger: 'a progress note is recorded',
        match: [{ tool: 'task_progress' }],
      },
      {
        id: 'missing-signal',
        label: 'Missing plugin',
        kind: 'signal',
        match: [{ tool: 'retired_tool' }],
      },
      { id: 'writes', label: 'Writes', kind: 'signal', match: [{ tool: 'write' }] },
      {
        id: 'tool-failures',
        label: 'Tool failures',
        kind: 'signal',
        match: [{ eventType: 'tool/result' }],
      },
      { id: 'prompt-only', label: 'Prompt-only plugin', kind: 'guidance' },
    ],
  })
  return buildReport({
    range,
    now: NOW,
    records,
    configured,
    registry: new Set(['delegate', 'task_progress', 'write']),
    installed: installedPlugins(
      'delegation',
      'writes',
      'silent-signal',
      'missing-signal',
      'prompt-only',
      { id: 'telegram', label: 'Telegram' },
    ),
  })
}

/** 22 failures: 20 tool failures, one turn failure, and one cut turn. */
function failureReport(): Report {
  const events: SessionEvent[] = [event('turn/start', { turn: 1 }, NOW - 40 * MINUTE)]
  const tools = ['edit', 'write', 'read', 'delegate']
  for (let index = 0; index < 20; index += 1) {
    const callId = `c${String(index)}`
    const time = NOW - (30 - index) * MINUTE
    events.push(
      event(
        'tool/call',
        { turn: 1, step: 1, callId, name: tools[index % tools.length], arguments: '{}' },
        time,
      ),
      event(
        'tool/result',
        {
          turn: 1,
          step: 1,
          message: {
            role: 'tool',
            id: `m${String(index)}`,
            content: [],
            source: { kind: 'tool', callId },
            toolCallId: callId,
            isError: true,
          },
          error: { name: 'ToolError', code: `E_${String(index)}`, reason: SECRET },
        },
        time + 1000,
      ),
    )
  }
  events.push(
    event(
      'turn/end',
      { turn: 1, reason: { kind: 'error', error: { message: SECRET, code: 'E_LLM' } } },
      NOW - 2 * MINUTE,
    ),
    event('turn/start', { turn: 2 }, NOW - 90_000),
    event('turn/end', { turn: 2, reason: { kind: 'max-tokens' } }, NOW - MINUTE),
  )
  return buildReport({
    range: 'session',
    now: NOW,
    records: extractRecords('session-1', events),
    configured: parseRows({
      rows: [
        { id: 'delegation', label: 'Delegation', kind: 'signal', match: [{ tool: 'delegate' }] },
      ],
    }),
    registry: new Set(['delegate', 'edit', 'write', 'read']),
    installed: installedPlugins({ id: 'delegation', label: 'Delegation' }),
  })
}

/** A window whose only failure is recovered by a completed turn. */
/** A configured tool whose only failure was recovered by a completed turn. */
/** Two sessions of activity, so the session denominator must count both. */
/** A configured tool with two unrecovered failures; the newer identity must win. */
function errorCardReport(): Report {
  const records = extractRecords('session-1', [
    event('turn/start', { turn: 1 }, NOW - 5 * MINUTE),
    event(
      'tool/call',
      { turn: 1, step: 1, callId: 'c1', name: 'write', arguments: '{}' },
      NOW - 4 * MINUTE,
    ),
    event(
      'tool/result',
      {
        turn: 1,
        step: 1,
        message: {
          role: 'tool',
          id: 'm1',
          content: [],
          source: { kind: 'tool', callId: 'c1' },
          toolCallId: 'c1',
          isError: true,
        },
        error: { name: 'OldError', code: 'E_OLD' },
      },
      NOW - 3 * MINUTE,
    ),
    event(
      'tool/call',
      { turn: 1, step: 1, callId: 'c2', name: 'write', arguments: '{}' },
      NOW - 2 * MINUTE,
    ),
    event(
      'tool/result',
      {
        turn: 1,
        step: 1,
        message: {
          role: 'tool',
          id: 'm2',
          content: [],
          source: { kind: 'tool', callId: 'c2' },
          toolCallId: 'c2',
          isError: true,
        },
        error: { name: 'NewError', code: 'E_NEW' },
      },
      NOW - MINUTE,
    ),
  ])
  return buildReport({
    range: 'session',
    now: NOW,
    records,
    configured: parseRows({
      rows: [{ id: 'writes', label: 'Writes', kind: 'signal', match: [{ tool: 'write' }] }],
    }),
    registry: new Set(['write']),
    installed: installedPlugins('writes'),
  })
}

/** 179 calls with 17 failures, so a bar must draw a partial failing share. */
/** One session-range report over an explicit event and row set. */
function windowReport(options: {
  readonly events?: SessionEvent[]
  readonly rows?: unknown[]
  readonly registry?: string[]
  readonly readiness?: ReadinessSources
  readonly installed?: InstalledPluginRead
}): Report {
  return buildReport({
    range: 'session',
    now: NOW,
    records: extractRecords('session-1', options.events ?? []),
    configured: parseRows({ rows: options.rows ?? [] }),
    registry: new Set(options.registry ?? []),
    readiness: options.readiness,
    installed: options.installed,
  })
}

/** One report with a guidance row whose declared section is checked against `sources`. */
function readinessReport(sources: ReadinessSources): Report {
  return buildReport({
    range: 'session',
    now: NOW,
    records: [],
    configured: parseRows({
      rows: [
        {
          id: 'ponytail',
          label: 'Ponytail',
          kind: 'guidance',
          mounted: { section: 'dsh-studio:ponytail', skill: 'ponytail' },
        },
      ],
    }),
    registry: new Set(),
    readiness: sources,
    installed: installedPlugins('ponytail'),
  })
}

/** A hand-made entry so component tests can pin one field at a time. */
function entry(overrides: Partial<FailureEntry> = {}): FailureEntry {
  return {
    seq: 1,
    time: NOW - MINUTE,
    sessionId: 'session-1',
    severity: 'tool failure',
    recovered: false,
    turn: 1,
    step: 1,
    tool: 'edit',
    callId: 'c1',
    ...overrides,
  }
}

/** One unrecovered tool failure in the given session. */
/** One failed write whose message and arguments carry secret-like values. */
function detailReport(): Report {
  const events = [
    event('turn/start', { turn: 1 }, NOW - 6 * MINUTE),
    event(
      'tool/call',
      {
        turn: 1,
        step: 1,
        callId: 'd1',
        name: 'write',
        arguments: '{"path":"notes.md","password":"hunter2"}',
      },
      NOW - 5 * MINUTE,
    ),
    event(
      'tool/result',
      {
        turn: 1,
        step: 1,
        message: {
          role: 'tool',
          id: 'md',
          content: [{ type: 'text', text: 'the write failed with token=SUPERSECRETVALUE' }],
          source: { kind: 'tool', callId: 'd1' },
          toolCallId: 'd1',
          isError: true,
        },
        error: { name: 'WriteError', code: 'E_WRITE' },
      },
      NOW - 4 * MINUTE,
    ),
    event('turn/end', { turn: 1, reason: { kind: 'completed' } }, NOW - 3 * MINUTE),
  ]
  return buildReport({
    range: 'session',
    now: NOW,
    records: extractRecords('session-1', events),
    configured: parseRows({
      rows: [{ id: 'writes', label: 'Writes', kind: 'signal', match: [{ tool: 'write' }] }],
    }),
    registry: new Set(['write']),
    installed: installedPlugins('writes'),
  })
}

/** A window holding only a cut turn, no error. */
function cutOnlyReport(): Report {
  return buildReport({
    range: 'session',
    now: NOW,
    records: extractRecords('session-1', [
      event('turn/end', { turn: 1, reason: { kind: 'max-tokens' } }, NOW - MINUTE),
    ]),
    configured: [],
    registry: new Set(),
  })
}

/** A window holding a failed edit and then a cut turn, in one session. */
function cutAfterFailureReport(): Report {
  return buildReport({
    range: 'session',
    now: NOW,
    records: extractRecords('session-1', [
      event('turn/start', { turn: 1 }, NOW - 5 * MINUTE),
      event(
        'tool/call',
        { turn: 1, step: 1, callId: 'e1', name: 'edit', arguments: '{}' },
        NOW - 4 * MINUTE,
      ),
      event(
        'tool/result',
        {
          turn: 1,
          step: 1,
          message: {
            role: 'tool',
            id: 'me',
            content: [],
            source: { kind: 'tool', callId: 'e1' },
            toolCallId: 'e1',
            isError: true,
          },
          error: { name: 'EditError', code: 'E_EDIT' },
        },
        NOW - 3 * MINUTE,
      ),
      event('turn/end', { turn: 1, reason: { kind: 'max-tokens' } }, NOW - 2 * MINUTE),
    ]),
    configured: [],
    registry: new Set(['edit']),
  })
}

/** A window holding one provider turn failure with its recorded message. */
function turnFailureReport(): Report {
  return buildReport({
    range: 'session',
    now: NOW,
    records: extractRecords('session-1', [
      event('turn/start', { turn: 1 }, NOW - 3 * MINUTE),
      event('assistant/message', { turn: 1, step: 1 }, NOW - 2 * MINUTE),
      event(
        'turn/end',
        {
          turn: 1,
          reason: {
            kind: 'error',
            error: {
              name: 'LlmFailure',
              code: 'MALFORMED_RESPONSE',
              message: 'the provider returned an unparseable response',
            },
          },
        },
        NOW - MINUTE,
      ),
    ]),
    configured: [],
    registry: new Set(),
  })
}

/** A window with a guidance row and no signal row at all. */
function guidanceOnlyReport(): Report {
  return windowReport({
    rows: [{ id: 'ponytail', label: 'Ponytail', kind: 'guidance' }],
    installed: installedPlugins('ponytail'),
  })
}

/** A window whose installed plugin set cannot be enumerated. */
function unavailableReport(): Report {
  return windowReport({
    events: [
      event('turn/start', { turn: 1 }, NOW - 2 * MINUTE),
      event(
        'tool/call',
        { turn: 1, step: 1, callId: 'u1', name: 'delegate', arguments: '{}' },
        NOW - MINUTE,
      ),
    ],
    rows: [
      { id: 'delegation', label: 'Delegation', kind: 'signal', match: [{ tool: 'delegate' }] },
    ],
    registry: ['delegate'],
  })
}

type Element = { type: unknown; props: Record<string, unknown> }

const Fragment = Symbol('Fragment')
function jsx(type: unknown, props: Record<string, unknown> | null): Element {
  return { type, props: props ?? {} }
}

/** Expand function components so tests inspect the rendered tree, not descriptors. */
function renderTree(node: unknown): unknown {
  if (node === null || typeof node !== 'object') return node
  if (Array.isArray(node)) return node.map(renderTree)
  const element = node as Element
  if (typeof element.type === 'function') {
    return renderTree((element.type as (props: Record<string, unknown>) => unknown)(element.props))
  }
  const props: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(element.props)) {
    props[key] = key === 'children' ? renderTree(value) : value
  }
  return { type: element.type, props }
}

function elements(node: unknown, found: Element[] = []): Element[] {
  if (node === null || typeof node !== 'object') return found
  if (Array.isArray(node)) {
    for (const child of node) elements(child, found)
    return found
  }
  const element = node as Element
  if (element.type !== undefined && element.props !== undefined) {
    found.push(element)
    for (const value of Object.values(element.props)) elements(value, found)
  }
  return found
}

/** Visible text only: children, never attribute values. */
function childText(node: unknown): string {
  if (typeof node === 'string') return node
  if (typeof node === 'number' || typeof node === 'boolean') return String(node)
  if (node === null || typeof node !== 'object') return ''
  if (Array.isArray(node)) return node.map(childText).join('')
  return childText((node as Element).props?.children)
}

interface LoadedModule {
  inject?: string[]
  EN?: Record<string, string>
  apply?: (ctx: unknown) => void
  reportUrl?: (range: string, sessionId?: string, includeHypotheses?: boolean) => string
  counted?: (count: number, one: string, many?: string) => string
  chartWidth?: (entryWidth: number | undefined, fallback: number) => number
  useChartWidth?: (fallback?: number) => { ref: unknown; width: number }
  timeScale?: (from: number, to: number, width: number) => (time: number) => number
  categoryBand?: (
    count: number,
    width: number,
    maxBarWidth: number,
  ) => { band: number; bar: number; offset: number }
  SessionTimeline?: (props: Record<string, unknown>) => unknown
  RangeSeries?: (props: Record<string, unknown>) => unknown
  TokenMix?: (props: Record<string, unknown>) => unknown
  failureFacts?: (failure: FailureEntry, t: (key: string) => string) => string[]
  failureCopyText?: (failures: readonly FailureEntry[], t: (key: string) => string) => string
  failureFixPrompt?: (failures: readonly FailureEntry[], t: (key: string) => string) => string
  MAX_FIX_PROMPT_CHARS?: number
  ERRORS_PANEL_ID?: string
  PLUGINS_PANEL_ID?: string
  KpiStrip?: (props: Record<string, unknown>) => unknown
  ToolsPanel?: (props: Record<string, unknown>) => unknown
  BlindSpots?: (props: Record<string, unknown>) => unknown
  RangeSelector?: (props: Record<string, unknown>) => unknown
  WindowLine?: (props: Record<string, unknown>) => unknown
  TabBar?: (props: Record<string, unknown>) => unknown
  ObservabilityPanel?: (props: Record<string, unknown>) => unknown
  ObservabilityView?: (props: Record<string, unknown>) => unknown
  PluginsView?: (props: Record<string, unknown>) => unknown
  PluginsVerdict?: (props: Record<string, unknown>) => unknown
  PluginTable?: (props: Record<string, unknown>) => unknown
  PluginDetail?: (props: Record<string, unknown>) => unknown
  PluginStatusPill?: (props: Record<string, unknown>) => unknown
  ErrorsView?: (props: Record<string, unknown>) => unknown
  ErrorsVerdict?: (props: Record<string, unknown>) => unknown
  ErrorsDetail?: (props: Record<string, unknown>) => unknown
  OccurrenceStrip?: (props: Record<string, unknown>) => unknown
  OCCURRENCE_BUCKETS?: number
  OccurrenceBlock?: (props: Record<string, unknown>) => unknown
  TraceList?: (props: Record<string, unknown>) => unknown
  GroupActionBar?: (props: Record<string, unknown>) => unknown
  groupCopyText?: (group: unknown, t: (key: string) => string) => string
  groupTitle?: (group: unknown, t: (key: string) => string) => string
  groupOwner?: (group: unknown, t: (key: string) => string) => string
  durationText?: (durationMs: number | undefined) => string
  SUB_VIEWS?: readonly string[]
  MIN_EPISODES?: number
  EPISODE_TABLE_LIMIT?: number
  SubViewTabs?: (props: Record<string, unknown>) => unknown
  sufficiency?: (report: Report) => string
  DataSufficiency?: (props: Record<string, unknown>) => unknown
  OutcomeTiles?: (props: Record<string, unknown>) => unknown
  ActivityPanel?: (props: Record<string, unknown>) => unknown
  ProcessTimeline?: (props: Record<string, unknown>) => unknown
  ProcessSummaryTable?: (props: Record<string, unknown>) => unknown
  ProcessPanel?: (props: Record<string, unknown>) => unknown
  DataQualityStrip?: (props: Record<string, unknown>) => unknown
  PlanPanel?: (props: Record<string, unknown>) => unknown
  scorecardStatus?: (card: Scorecard) => string
  BaselineStrip?: (props: Record<string, unknown>) => unknown
  ScorecardCard?: (props: Record<string, unknown>) => unknown
  ScorecardList?: (props: Record<string, unknown>) => unknown
  visibleEpisodes?: (
    episodes: readonly EpisodeReport[],
    outcome: string,
    plugin: string,
    sort: unknown,
  ) => EpisodeReport[]
  TasksView?: (props: Record<string, unknown>) => unknown
  EpisodeDetail?: (props: Record<string, unknown>) => unknown
  HypothesesView?: (props: Record<string, unknown>) => unknown
  hypothesisCopyText?: (results: readonly HypothesisResult[], t: (key: string) => string) => string
  OverviewView?: (props: Record<string, unknown>) => unknown
  FindingsStrip?: (props: Record<string, unknown>) => unknown
}

interface LoaderRegistration {
  id: string
  factory: (require: (id: string) => unknown) => LoadedModule
}

function evaluateBundle(code: string, required: string[]): LoadedModule {
  let registration: LoaderRegistration | undefined
  const window = {
    __ModuleLoader__: {
      load(value: LoaderRegistration): void {
        registration = value
      },
    },
  }
  new Function('window', code)(window)
  if (registration === undefined) throw new Error('the client bundle did not register a module')
  return registration.factory((id) => {
    required.push(id)
    if (id === 'react/jsx-runtime') return { jsx, jsxs: jsx, Fragment }
    if (id === 'react') {
      return {
        useEffect: () => {},
        useState: (initial: unknown) => [
          typeof initial === 'function' ? (initial as () => unknown)() : initial,
          () => {},
        ],
      }
    }
    return {}
  })
}

function loadBundle(required: string[] = []): { module: LoadedModule; required: string[] } {
  const file = join(packageDir, 'lib', 'client.js')
  if (!existsSync(file)) throw new Error('run `pnpm build` before this test')
  return { module: evaluateBundle(readFileSync(file, 'utf8'), required), required }
}

/** Bundle the client source so a source edit is exercised without rebuilding lib. */
function loadSourceBundle(required: string[] = []): { module: LoadedModule; required: string[] } {
  const result = buildSync({
    entryPoints: [join(packageDir, 'src', 'client', 'index.tsx')],
    bundle: true,
    write: false,
    format: 'cjs',
    platform: 'browser',
    target: 'es2022',
    jsx: 'automatic',
    external: [
      'react',
      'react-dom',
      'react-dom/client',
      'react/jsx-runtime',
      'react/jsx-dev-runtime',
    ],
    logLevel: 'silent',
  })
  const output = result.outputFiles?.[0]
  if (output === undefined) throw new Error('the client source did not bundle')
  const code = `window.__ModuleLoader__.load({
  id: 'dsh-studio-plugin-observability-source',
  factory: (require) => {
    var module = { exports: {} };
    var exports = module.exports;
${output.text}
    return module.exports;
  },
});
`
  return { module: evaluateBundle(code, required), required }
}

function translate(key: string): string {
  return key
}

function findButton(tree: unknown, label: string): Element | undefined {
  return elements(tree).find((element) => element.type === 'button' && childText(element) === label)
}

function nodesOf(tree: unknown, type: string, predicate?: (element: Element) => boolean) {
  return elements(tree).filter(
    (element) => element.type === type && (predicate === undefined || predicate(element)),
  )
}

/** A stateful renderer for one bundle component, backed by a React double. */
function statefulComponent(name: keyof LoadedModule): (props: Record<string, unknown>) => unknown {
  const file = join(packageDir, 'lib', 'client.js')
  let registration: LoaderRegistration | undefined
  const window = {
    __ModuleLoader__: {
      load(value: LoaderRegistration): void {
        registration = value
      },
    },
  }
  new Function('window', readFileSync(file, 'utf8'))(window)
  if (registration === undefined) throw new Error('the client bundle did not register a module')
  const states: unknown[] = []
  let cursor = 0
  const react = {
    useState(initial: unknown) {
      const index = cursor
      cursor += 1
      if (!(index in states)) {
        states[index] = typeof initial === 'function' ? (initial as () => unknown)() : initial
      }
      const set = (next: unknown): void => {
        states[index] =
          typeof next === 'function' ? (next as (value: unknown) => unknown)(states[index]) : next
      }
      return [states[index], set]
    },
    useEffect: () => {},
  }
  const module = registration.factory((id) => {
    if (id === 'react/jsx-runtime') return { jsx, jsxs: jsx, Fragment }
    if (id === 'react') return react
    return {}
  }) as LoadedModule
  const component = module[name] as ((props: Record<string, unknown>) => unknown) | undefined
  return (props) => {
    cursor = 0
    return renderTree(component?.(props))
  }
}

/** A stateful ObservabilityPanel renderer. */
function statefulPanel(): (props: Record<string, unknown>) => unknown {
  return statefulComponent('ObservabilityPanel')
}

describe('Observability Client half', () => {
  it('registers the conversation view with id, order, and a localized label', () => {
    const { module } = loadBundle()
    const registrations: Array<{ options: Record<string, unknown>; component: unknown }> = []
    const locales: Array<{ namespace: string; dictionary: Record<string, string> }> = []
    module.apply?.({
      effect(callback: () => () => void) {
        callback()
        return () => {}
      },
      locale: {
        register(namespace: string, _locale: string, dictionary: Record<string, string>) {
          locales.push({ namespace, dictionary })
          return () => {}
        },
        bind() {
          return translate
        },
      },
      slots: {
        inject(_key: string, callback: () => () => void) {
          callback()
          return () => {}
        },
        register(options: Record<string, unknown>, component: unknown) {
          registrations.push({ options, component })
          return () => {}
        },
      },
    })
    expect(module.inject).toEqual(['slots', 'locale'])
    expect(locales[0]?.namespace).toBe('dsh-studio-observability')
    expect(locales[0]?.dictionary['view.label']).toBe('Observability')
    expect(registrations).toHaveLength(1)
    const options = registrations[0]?.options ?? {}
    expect(options.name).toBe('conversation.view')
    expect(options.id).toBe('observability')
    expect(options.order).toBe(20)
    const label = options.label
    expect(typeof label).toBe('function')
    expect((label as () => string)()).toBe('view.label')
    expect(typeof registrations[0]?.component).toBe('function')
  })

  it('builds the report URL with the range and open session', () => {
    const { module } = loadBundle()
    expect(module.reportUrl?.('week', 'session-1')).toBe(
      '/plugins/dsh-studio-observability/report?range=week&session=session-1',
    )
    expect(module.reportUrl?.('day')).toBe('/plugins/dsh-studio-observability/report?range=day')
    expect(module.reportUrl?.('week', 'session-1', true)).toBe(
      '/plugins/dsh-studio-observability/report?range=week&session=session-1&hypotheses=1',
    )
  })

  it('renders the KPI strip from the whole-window totals and points the failure count at Errors', () => {
    const { module } = loadBundle()
    const opened: boolean[] = []
    const rendered = renderTree(
      module.KpiStrip?.({
        report: failureReport(),
        t: translate,
        onRevealFailures: () => opened.push(true),
      }),
    )
    const control = elements(rendered).find(
      (element) => element.type === 'button' && element.props['data-kpi'] === 'failures',
    )
    expect(control).toBeDefined()
    expect(control?.props['aria-controls']).toBe(module.ERRORS_PANEL_ID)
    expect(childText(control)).toContain('22')
    ;(control?.props.onClick as (() => void) | undefined)?.()
    expect(opened).toHaveLength(1)
    // The flat failure list is gone; no client export remains.
    expect('FailureList' in (module as Record<string, unknown>)).toBe(false)
  })

  it('counts with one pluralization helper', () => {
    const { module } = loadBundle()
    expect(module.counted?.(0, 'entry')).toBe('0 entrys')
    expect(module.counted?.(1, 'entry')).toBe('1 entry')
    expect(module.counted?.(2, 'entry', 'entries')).toBe('2 entries')
  })

  it('bounds the fix prompt, keeping identifiers, the omitted tail, and the instructions', () => {
    const { module } = loadBundle()
    const failures = Array.from({ length: 40 }, (_unused, index) =>
      entry({
        seq: index + 1,
        time: NOW - index * MINUTE,
        sessionId: `session-${String(index)}`,
        tool: `tool_${'x'.repeat(80)}_${String(index)}`,
        errorName: 'ToolError',
        errorCode: `E_${String(index)}`,
      }),
    )
    const prompt = module.failureFixPrompt?.(failures, translate) ?? ''
    expect(prompt.length).toBeLessThanOrEqual(module.MAX_FIX_PROMPT_CHARS ?? 0)
    expect(prompt).toContain('fix.head')
    expect(prompt).toContain('fix.instructions')
    expect(prompt).toContain('fix.omitted')
    expect(prompt).toContain('event 1 · session session-0')
  })

  it('opens on the Plugins tab with Errors one tab away', () => {
    const render = statefulPanel()
    const tree = render(panelProps(detailReport()))
    const tabs = nodesOf(tree, 'button', (element) => element.props.role === 'tab')
    expect(tabs.map(childText)).toEqual(['tab.plugins', 'tab.errors'])
    expect(tabs[0]?.props['aria-selected']).toBe(true)
    expect(tabs[1]?.props['aria-selected']).toBe(false)
    const panel = nodesOf(tree, 'section', (element) => element.props.role === 'tabpanel')[0]
    expect(panel?.props.id).toBe('dsh-obs-panel-plugins')
    expect(panel?.props['aria-labelledby']).toBe('dsh-obs-tab-plugins')
    expect(childText(tree)).toContain('plugins.column.plugin')
  })

  it('moves between the primary tabs with the arrow keys, Home, and End', () => {
    const render = statefulPanel()
    const view = (): unknown => render(panelProps(detailReport()))
    const tabs = (tree: unknown): Element[] =>
      nodesOf(tree, 'button', (element) => element.props.role === 'tab')
    const press = (tree: unknown, index: number, key: string): void => {
      const handler = tabs(tree)[index]?.props.onKeyDown as
        | ((event: { key: string; preventDefault: () => void }) => void)
        | undefined
      handler?.({ key, preventDefault: () => {} })
    }
    press(view(), 0, 'ArrowRight')
    let tree = view()
    expect(tabs(tree)[1]?.props['aria-selected']).toBe(true)
    expect(
      nodesOf(tree, 'section', (element) => element.props.role === 'tabpanel')[0]?.props.id,
    ).toBe('dsh-obs-panel-errors')
    press(tree, 1, 'ArrowRight')
    tree = view()
    expect(tabs(tree)[0]?.props['aria-selected']).toBe(true)
    press(tree, 0, 'End')
    tree = view()
    expect(tabs(tree)[1]?.props['aria-selected']).toBe(true)
    press(tree, 1, 'Home')
    tree = view()
    expect(tabs(tree)[0]?.props['aria-selected']).toBe(true)
  })

  it('renders one plugin row per plugin with status words and the seven columns', () => {
    const { module } = loadBundle()
    const rendered = renderTree(
      module.PluginsView?.({
        report: fixtureReport(),
        t: translate,
        now: NOW,
        onOpenErrors: () => {},
        actions: {},
      }),
    )
    const headers = nodesOf(rendered, 'th')
    expect(headers.map(childText)).toEqual([
      'plugins.column.plugin',
      'plugins.column.status',
      'plugins.column.observed',
      'plugins.column.errors',
      'plugins.column.errorRate',
      'plugins.column.lastError',
      'plugins.column.lastActivity',
    ])
    expect(headers.every((header) => header.props.scope === 'col')).toBe(true)
    const text = childText(rendered)
    expect(text).toContain('Delegation')
    expect(text).toContain('Writes')
    expect(text).toContain('Silent plugin')
    expect(text).toContain('Missing plugin')
    // Status is written, not colour alone; a recovered-only failure stays active.
    expect(text).toContain('status.active')
    expect(text).toContain('status.silent')
    expect(text).toContain('status.not loaded')
    expect(text).not.toContain('status.error')
    // One joined row per plugin, never a duplicate.
    expect((text.match(/Delegation/g) ?? []).length).toBe(1)

    const failing = renderTree(
      module.PluginsView?.({
        report: errorCardReport(),
        t: translate,
        now: NOW,
        onOpenErrors: () => {},
        actions: {},
      }),
    )
    expect(childText(failing)).toContain('status.error')
    expect(childText(failing)).toContain('2 plugins.calls')
  })

  it('filters the plugin table by status chip and by text', () => {
    const props = (report: Report): Record<string, unknown> => ({
      report,
      t: translate,
      now: NOW,
      onOpenErrors: () => {},
      actions: {},
    })
    const chip = (tree: unknown, label: string): Element | undefined =>
      elements(tree).find(
        (element) =>
          element.type === 'button' &&
          element.props['aria-pressed'] !== undefined &&
          childText(element).startsWith(label),
      )
    const filtered = statefulComponent('PluginsView')
    let tree = filtered(props(fixtureReport()))
    ;(chip(tree, 'plugins.filter.errors')?.props.onClick as (() => void) | undefined)?.()
    tree = filtered(props(fixtureReport()))
    // A recovered-only failure window has no error row.
    expect(childText(tree)).toContain('plugins.filteredEmpty')

    const failing = statefulComponent('PluginsView')
    let failingTree = failing(props(errorCardReport()))
    ;(chip(failingTree, 'plugins.filter.errors')?.props.onClick as (() => void) | undefined)?.()
    failingTree = failing(props(errorCardReport()))
    expect(childText(failingTree)).toContain('Writes')
    expect(childText(failingTree)).not.toContain('plugins.filteredEmpty')

    const searched = statefulComponent('PluginsView')
    let searchTree = searched(props(fixtureReport()))
    const search = nodesOf(searchTree, 'input', (element) => element.props.type === 'search')[0]
    ;(search?.props.onChange as ((event: unknown) => void) | undefined)?.({
      currentTarget: { value: 'silent' },
    })
    searchTree = searched(props(fixtureReport()))
    expect(childText(searchTree)).toContain('Silent plugin')
    expect(childText(searchTree)).not.toContain('Delegation')
  })

  it('opens the Errors tab filtered by plugin from a row error count', () => {
    const render = statefulPanel()
    let tree = render(panelProps(detailReport()))
    const errorButton = elements(tree).find(
      (element) =>
        element.type === 'button' &&
        String(element.props.className ?? '').includes('dsh-obs-err') &&
        childText(element) === '1',
    )
    expect(errorButton).toBeDefined()
    ;(errorButton?.props.onClick as (() => void) | undefined)?.()
    tree = render(panelProps(detailReport()))
    const select = elements(tree).find((element) => element.type === 'select')
    expect(select?.props.value).toBe('writes')
    expect(childText(tree)).toContain('errors.column.exception')
    expect(childText(tree)).toContain('WriteError · E_WRITE')
    expect(childText(tree)).toContain('Writes')
  })

  it('expands a plugin into its exception groups and the newest occurrence', () => {
    const render = statefulComponent('PluginsView')
    const props = {
      report: detailReport(),
      t: translate,
      now: NOW,
      onOpenErrors: () => {},
      actions: { onOpen: () => {}, canOpen: () => true },
    }
    let tree = render(props)
    const rowButton = elements(tree).find(
      (element) =>
        element.type === 'button' && String(element.props.className ?? '') === 'dsh-obs-row-btn',
    )
    expect(rowButton?.props['aria-expanded']).toBe(false)
    expect(String(rowButton?.props['aria-controls'] ?? '')).toContain('dsh-obs-plugin-writes')
    ;(rowButton?.props.onClick as (() => void) | undefined)?.()
    tree = render(props)
    expect(childText(tree)).toContain('plugins.detail.groups')
    expect(childText(tree)).toContain('WriteError · E_WRITE')
    expect(childText(tree)).toContain('plugins.detail.groupHint')
    // The detail row carries the id the row control addresses.
    const detail = elements(tree).find(
      (element) => String(element.props.id ?? '') === 'dsh-obs-plugin-writes',
    )
    expect(detail).toBeDefined()
    expect(childText(tree)).toContain('detail.stackNote')
    expect(childText(tree)).toContain('detail.stackNotRecorded')
    const groupButton = elements(tree).find(
      (element) =>
        element.type === 'button' && String(element.props.className ?? '') === 'dsh-obs-group-btn',
    )
    expect(groupButton?.props['aria-expanded']).toBe(true)
    ;(groupButton?.props.onClick as (() => void) | undefined)?.()
    tree = render(props)
    expect(childText(tree)).not.toContain('detail.stackNote')
  })

  it('shows guidance readiness, not-instrumented plugins, and unowned failures separately', () => {
    const { module } = loadBundle()
    const report = fixtureReport()
    const rendered = renderTree(
      module.PluginsView?.({
        report,
        t: translate,
        now: NOW,
        onOpenErrors: () => {},
        actions: {},
      }),
    )
    const text = childText(rendered)
    expect(text).toContain('plugins.guidance.title · 1')
    expect(text).toContain('Prompt-only plugin · status.guidance')
    expect(text).toContain('plugins.notInstrumented.title · 1')
    expect(text).toContain('Telegram')
    // A guidance entry is never also an installed-but-not-instrumented entry.
    expect((text.match(/Prompt-only plugin/g) ?? []).length).toBe(1)
    const unowned = renderTree(
      module.PluginsView?.({
        report: failureReport(),
        t: translate,
        now: NOW,
        onOpenErrors: () => {},
        actions: {},
      }),
    )
    expect(childText(unowned)).toContain('plugins.unowned.title')

    const readiness = renderTree(
      module.PluginsView?.({
        report: readinessReport({
          skillsComplete: true,
          sections: new Set(['dsh-studio:ponytail']),
          skills: new Set(['ponytail']),
        }),
        t: translate,
        now: NOW,
        onOpenErrors: () => {},
        actions: {},
      }),
    )
    expect(childText(readiness)).toContain('readiness.mounted')
  })

  it('covers the Plugins states without a false healthy claim', () => {
    const { module } = loadBundle()
    const render = statefulComponent('PluginsView')
    const empty = renderTree(
      module.PluginsView?.({
        report: windowReport({}),
        t: translate,
        now: NOW,
        onOpenErrors: () => {},
        actions: {},
      }),
    )
    expect(childText(empty)).toContain('plugins.empty')
    expect(childText(empty)).toContain('plugins.verdict.calm')

    const props = {
      report: fixtureReport(),
      t: translate,
      now: NOW,
      onOpenErrors: () => {},
      actions: {},
    }
    let tree = render(props)
    const search = nodesOf(tree, 'input', (element) => element.props.type === 'search')[0]
    ;(search?.props.onChange as ((event: unknown) => void) | undefined)?.({
      currentTarget: { value: 'nothing-matches-this' },
    })
    tree = render(props)
    expect(childText(tree)).toContain('plugins.filteredEmpty')

    const unavailable = renderTree(
      module.PluginsView?.({
        report: unavailableReport(),
        t: translate,
        now: NOW,
        onOpenErrors: () => {},
        actions: {},
      }),
    )
    expect(childText(unavailable)).toContain('plugins.unavailable')
    expect(nodesOf(unavailable, 'table')).toHaveLength(1)

    const guidance = renderTree(
      module.PluginsView?.({
        report: guidanceOnlyReport(),
        t: translate,
        now: NOW,
        onOpenErrors: () => {},
        actions: {},
      }),
    )
    expect(childText(guidance)).toContain('plugins.guidance.title · 1')
    expect(childText(guidance)).toContain('plugins.verdict.calm')
  })

  it('covers the report error state with a retry and a local tab switch', () => {
    const { module } = loadBundle()
    const render = statefulPanel()
    let retried = 0
    let tree = render({
      ...panelProps(fixtureReport()),
      report: null,
      error: 'the report request failed',
      onRetry: () => {
        retried += 1
      },
    })
    const alert = nodesOf(tree, 'div', (element) => element.props.role === 'alert')[0]
    expect(alert).toBeDefined()
    expect(childText(alert)).toContain('state.error the report request failed')
    const retry = findButton(alert, 'state.retry')
    expect(retry).toBeDefined()
    ;(retry?.props.onClick as (() => void) | undefined)?.()
    expect(retried).toBe(1)
    // A local tab switch needs no report and no refetch.
    ;(
      nodesOf(tree, 'button', (element) => element.props.role === 'tab')[1]?.props.onClick as
        | (() => void)
        | undefined
    )?.()
    tree = render({
      ...panelProps(fixtureReport()),
      report: null,
      error: 'the report request failed',
      onRetry: () => {},
    })
    expect(
      nodesOf(tree, 'button', (element) => element.props.role === 'tab')[1]?.props['aria-selected'],
    ).toBe(true)

    const loading = renderTree(
      module.ObservabilityPanel?.({ ...panelProps(fixtureReport()), report: null, error: null }),
    )
    expect(childText(loading)).toContain('state.loading')
    const noSessions = renderTree(module.ObservabilityPanel?.({ ...panelProps(windowReport({})) }))
    expect(childText(noSessions)).toContain('state.empty')
  })

  it('opens a prefilled fix draft with append mode from the Errors tab', () => {
    const { module } = loadBundle()
    const report = detailReport()
    const group = report.failureGroups[0]
    if (group === undefined) return
    const started: Array<{ prompt?: string; whenDraftExists?: string }> = []
    const rendered = renderTree(
      module.ErrorsDetail?.({
        group,
        t: translate,
        now: NOW,
        actions: {
          onFix: () => {
            started.push({ prompt: 'draft', whenDraftExists: 'append' })
          },
        },
      }),
    )
    const fix = findButton(rendered, 'detail.fix')
    ;(fix?.props.onClick as (() => void) | undefined)?.()
    expect(started).toEqual([{ prompt: 'draft', whenDraftExists: 'append' }])

    // The shell builds the actual bounded draft and appends it to an existing one.
    const render = statefulPanel()
    let tree = render(panelProps(report))
    const errorsTab = nodesOf(tree, 'button', (element) => element.props.role === 'tab')[1]
    ;(errorsTab?.props.onClick as (() => void) | undefined)?.()
    const sessions: Array<Record<string, unknown>> = []
    const workspace = {
      openSession: () => {},
      startSession: (_workspaceId?: string, options?: Record<string, unknown>) => {
        sessions.push(options ?? {})
      },
    }
    tree = render({ ...panelProps(report), workspace })
    const fixButton = findButton(tree, 'detail.fix')
    expect(fixButton).toBeDefined()
    ;(fixButton?.props.onClick as (() => void) | undefined)?.()
    expect(sessions).toHaveLength(1)
    expect(sessions[0]?.whenDraftExists).toBe('append')
    expect(String(sessions[0]?.prompt)).toContain('fix.head')
    expect(String(sessions[0]?.prompt)).toContain('WriteError')
  })

  it('keeps status words, table semantics, focus rings, and reduced motion in the styles', () => {
    const render = statefulPanel()
    const tree = render(panelProps(detailReport()))
    const table = nodesOf(tree, 'table')[0]
    expect(table?.props['aria-label']).toBe('plugins.table.label')
    const style = nodesOf(tree, 'style')[0]
    const css = String(childText(style))
    expect(css).toContain(':focus-visible')
    expect(css).toContain('prefers-reduced-motion')
    expect(css).toContain('.dsh-obs-pill')
    // The flat failure list control is gone from the shell.
    expect(
      elements(tree).find((element) => String(element.props.id ?? '') === 'dsh-obs-failures'),
    ).toBeUndefined()
  })

  it('lists grouped exceptions newest first with their owner, events, and sessions', () => {
    const { module } = loadBundle()
    const report = failureReport()
    const rendered = renderTree(
      module.ErrorsView?.({
        report,
        t: translate,
        now: NOW,
        onPluginFilter: () => {},
        actions: {},
        onOpenPlugins: () => {},
      }),
    )
    const rows = nodesOf(rendered, 'tr', (element) =>
      String(element.props.className ?? '').includes('dsh-obs-issue-row'),
    )
    expect(rows.length).toBe(report.failureGroups.length)
    // The cut turn is the newest group and sorts first; it is a cut, not an error.
    expect(childText(rows[0])).toContain('severity.turnCut')
    const text = childText(rendered)
    expect(text).toContain('errors.column.exception')
    expect(text).toContain('owner.unowned')
    expect(text).toContain('Delegation')
    // The verdict counts groups and errors separately and excludes cuts.
    expect(text).toContain('errors.verdict.groups')
    expect(text).toContain('errors.verdict.errors')
    const detail = nodesOf(
      rendered,
      'aside',
      (element) => element.props['aria-label'] === 'errors.detail.selected',
    )
    expect(detail).toHaveLength(1)
  })

  it('restores focus to the selected exception row', () => {
    const { module } = loadBundle()
    const focused: string[] = []
    const globalDoc = globalThis as { document?: unknown }
    const original = globalDoc.document
    globalDoc.document = {
      getElementById: (id: string) => ({ focus: () => focused.push(id) }),
    }
    try {
      const rendered = renderTree(
        module.ErrorsView?.({
          report: failureReport(),
          t: translate,
          now: NOW,
          onPluginFilter: () => {},
          actions: {},
          onOpenPlugins: () => {},
        }),
      )
      const rows = nodesOf(rendered, 'tr', (element) =>
        String(element.props.className ?? '').includes('dsh-obs-issue-row'),
      )
      const rowButton = nodesOf(rows[1] ?? rows[0], 'button')[0]
      ;(rowButton?.props.onClick as (() => void) | undefined)?.()
      expect(focused).toHaveLength(1)
      expect(focused[0]).toContain('dsh-obs-issue-')
    } finally {
      if (original === undefined) delete globalDoc.document
      else globalDoc.document = original
    }
  })

  it('filters exceptions by plugin, scope, text, and turn cuts', () => {
    const { module } = loadBundle()
    const base = {
      report: failureReport(),
      t: translate,
      now: NOW,
      onPluginFilter: () => {},
      actions: {},
      onOpenPlugins: () => {},
    }
    // The plugin filter is controlled by the shell; a filter prop narrows the list.
    const ownerRows = (tree: unknown): string =>
      nodesOf(tree, 'tr', (element) =>
        String(element.props.className ?? '').includes('dsh-obs-issue-row'),
      )
        .map(childText)
        .join('|')
    const unownedOnly = renderTree(module.ErrorsView?.({ ...base, pluginFilter: 'none' }))
    expect(ownerRows(unownedOnly)).toContain('owner.unowned')
    expect(ownerRows(unownedOnly)).not.toContain('Delegation')
    const ownedOnly = renderTree(module.ErrorsView?.({ ...base, pluginFilter: 'delegation' }))
    expect(ownerRows(ownedOnly)).toContain('Delegation')
    expect(ownerRows(ownedOnly)).not.toContain('owner.unowned')

    const render = statefulComponent('ErrorsView')
    let tree = render(base)
    const chip = (label: string): Element | undefined =>
      elements(tree).find(
        (element) =>
          element.type === 'button' &&
          element.props['aria-pressed'] !== undefined &&
          childText(element).startsWith(label),
      )
    ;(chip('errors.filter.cuts')?.props.onClick as (() => void) | undefined)?.()
    tree = render(base)
    const rows = nodesOf(tree, 'tr', (element) =>
      String(element.props.className ?? '').includes('dsh-obs-issue-row'),
    )
    expect(rows).toHaveLength(1)
    expect(childText(rows[0])).toContain('severity.turnCut')
    const search = nodesOf(tree, 'input', (element) => element.props.type === 'search')[0]
    ;(search?.props.onChange as ((event: unknown) => void) | undefined)?.({
      currentTarget: { value: 'nothing-matches' },
    })
    tree = render(base)
    expect(childText(tree)).toContain('errors.filteredEmpty')
  })

  it('renders a tool failure detail with message, facts, arguments, and trace', () => {
    const { module } = loadBundle()
    const report = detailReport()
    const group = report.failureGroups[0]
    expect(group).toBeDefined()
    if (group === undefined) return
    expect(group.latest.message).toContain('[redacted]')
    expect(group.latest.argumentsExcerpt).toContain('[redacted]')
    const rendered = renderTree(
      module.ErrorsDetail?.({
        group,
        t: translate,
        now: NOW,
        actions: { onOpen: () => {}, canOpen: () => true },
      }),
    )
    const text = childText(rendered)
    expect(text).toContain('WriteError · E_WRITE')
    expect(text).toContain('detail.session')
    expect(text).toContain('detail.turnStep')
    expect(text).toContain('detail.call')
    expect(text).toContain('detail.duration')
    expect(text).toContain('detail.recoveredYes')
    expect(text).toContain('detail.args')
    expect(text).toContain('detail.trace')
    expect(text).toContain('detail.stackNotRecorded')
    expect(text).not.toContain('SUPERSECRETVALUE')
    expect(text).not.toContain('hunter2')
    const trace = nodesOf(rendered, 'li', (element) => element.props['data-fail'] === 'true')
    expect(trace).toHaveLength(1)
  })

  it('renders a cut detail with the stop reason, no arguments, and no provider claim', () => {
    const { module } = loadBundle()
    const report = cutOnlyReport()
    const group = report.failureGroups[0]
    if (group === undefined) return
    const rendered = renderTree(
      module.ErrorsDetail?.({ group, t: translate, now: NOW, actions: {} }),
    )
    const text = childText(rendered)
    expect(text).toContain('detail.stopNote')
    expect(text).toContain('max-tokens')
    expect(text).toContain('detail.source')
    expect(text).toContain('turn/end')
    expect(text).not.toContain('detail.stackNoteProvider')
    expect(text).not.toContain('detail.args')
    expect(text).toContain('severity.turnCut')
    // The cut event itself is the marked trace entry.
    const marked = nodesOf(rendered, 'li', (element) => element.props['data-fail'] === 'true')
    expect(marked).toHaveLength(1)
    expect(childText(marked[0])).toContain('turn/end')
  })

  it('keeps an adjacent failed call failed in the selected cut trace', () => {
    const { module } = loadBundle()
    const report = cutAfterFailureReport()
    const cut = report.failureGroups.find((group) => group.severity === 'turn cut')
    expect(cut).toBeDefined()
    if (cut === undefined) return
    const rendered = renderTree(
      module.ErrorsDetail?.({ group: cut, t: translate, now: NOW, actions: {} }),
    )
    const lines = nodesOf(rendered, 'li')
    const toolLine = lines.find((line) => childText(line).includes('EditError · E_EDIT'))
    // The adjacent failure keeps its recorded outcome; only the cut is selected.
    expect(childText(toolLine)).toContain('trace.failed')
    expect(toolLine?.props['data-fail']).toBeUndefined()
    const cutLine = lines.find((line) => childText(line).includes('turn/end'))
    // A cut keeps its recorded reason instead of the generic failure word.
    expect(childText(cutLine)).toContain('max-tokens')
    expect(cutLine?.props['data-fail']).toBe('true')
    expect(nodesOf(rendered, 'li', (line) => line.props['data-fail'] === 'true')).toHaveLength(1)
  })

  it('opens the edit group and names the following max-tokens cut in its trace', () => {
    const { module } = loadBundle()
    const report = cutAfterFailureReport()
    const edit = report.failureGroups.find((group) => group.severity === 'tool failure')
    expect(edit).toBeDefined()
    if (edit === undefined) return
    const rendered = renderTree(
      module.ErrorsDetail?.({ group: edit, t: translate, now: NOW, actions: {} }),
    )
    const lines = nodesOf(rendered, 'li')
    const editLine = lines.find((line) => childText(line).includes('EditError · E_EDIT'))
    expect(childText(editLine)).toContain('trace.failed')
    expect(editLine?.props['data-fail']).toBe('true')
    const cutLine = lines.find((line) => childText(line).includes('turn/end'))
    expect(childText(cutLine)).toContain('max-tokens')
    expect(childText(cutLine)).not.toContain('trace.failed')
    expect(cutLine?.props['data-fail']).toBeUndefined()
    expect(nodesOf(rendered, 'li', (line) => line.props['data-fail'] === 'true')).toHaveLength(1)
  })

  it('renders a provider turn failure card with its message and marked turn end', () => {
    const { module } = loadBundle()
    const report = turnFailureReport()
    const group = report.failureGroups[0]
    expect(group?.severity).toBe('turn failure')
    if (group === undefined) return
    expect(group.latest.message).toBe('the provider returned an unparseable response')
    const rendered = renderTree(
      module.ErrorsDetail?.({ group, t: translate, now: NOW, actions: {} }),
    )
    const text = childText(rendered)
    expect(text).toContain('severity.turnFailure')
    expect(text).toContain('detail.source')
    expect(text).toContain('turn/end')
    expect(text).toContain('detail.stackNoteProvider')
    expect(text).toContain('the provider returned an unparseable response')
    const marked = nodesOf(rendered, 'li', (element) => element.props['data-fail'] === 'true')
    expect(marked).toHaveLength(1)
    expect(childText(marked[0])).toContain('turn/end')
  })

  it('attributes an unknown-tool failure to the tool failure, not a provider turn', () => {
    const { module } = loadBundle()
    const group = failureGroup({
      severity: 'tool failure',
      errorName: 'ToolError',
      errorCode: 'E_NO_TOOL',
      latest: occurrence({ tool: undefined, callId: 'c-unknown' }),
    })
    const text = childText(
      renderTree(module.ErrorsDetail?.({ group, t: translate, now: NOW, actions: {} })),
    )
    expect(text).toContain('detail.tool')
    expect(text).toContain('detail.unknownTool')
    expect(text).toContain('detail.stackNote')
    expect(text).not.toContain('detail.stackNoteProvider')
    expect(text).not.toContain('turn/end')
  })

  it('renders an absent trace and arguments excerpt without inventing them', () => {
    const { module } = loadBundle()
    const rendered = renderTree(
      module.ErrorsDetail?.({
        group: failureGroup({
          ownerId: 'writes',
          ownerLabel: 'Writes',
          errorName: 'ToolError',
          errorCode: 'E_EMPTY',
          latest: occurrence({ tool: 'write', callId: 'c9', durationMs: undefined }),
        }),
        t: translate,
        now: NOW,
        actions: {},
      }),
    )
    const text = childText(rendered)
    expect(text).toContain('detail.traceEmpty')
    expect(text).not.toContain('detail.args')
  })

  it('wires the actions with availability rules and a redacted copy text', async () => {
    const { module } = loadBundle()
    const report = detailReport()
    const group = report.failureGroups[0]
    if (group === undefined) return
    const opened: string[] = []
    const fixes: string[] = []
    const copied: string[] = []
    const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'navigator')
    Object.defineProperty(globalThis, 'navigator', {
      configurable: true,
      value: {
        clipboard: {
          writeText: async (value: string) => {
            copied.push(value)
          },
        },
      },
    })
    try {
      const rendered = renderTree(
        module.ErrorsDetail?.({
          group,
          t: translate,
          now: NOW,
          actions: {
            onOpen: () => opened.push('open'),
            canOpen: () => true,
            openLabel: () => 'detail.open',
            onFix: () => fixes.push('fix'),
          },
        }),
      )
      const openButton = findButton(rendered, 'detail.open')
      expect(openButton).toBeDefined()
      ;(openButton?.props.onClick as (() => void) | undefined)?.()
      expect(opened).toEqual(['open'])
      const fixButton = findButton(rendered, 'detail.fix')
      ;(fixButton?.props.onClick as (() => void) | undefined)?.()
      expect(fixes).toEqual(['fix'])
      const copyButton = findButton(rendered, 'detail.copy')
      ;(copyButton?.props.onClick as (() => void) | undefined)?.()
      await new Promise((resolve) => setTimeout(resolve, 0))
      expect(copied).toHaveLength(1)
      expect(copied[0]).toContain('WriteError · E_WRITE')
      expect(copied[0]).toContain('[redacted]')
      expect(copied[0]).not.toContain('SUPERSECRETVALUE')
      expect(copied[0]).not.toContain('hunter2')

      // A group outside this client's reach hides the primary action only.
      const unreachable = renderTree(
        module.ErrorsDetail?.({
          group,
          t: translate,
          now: NOW,
          actions: { canOpen: () => false, onOpen: () => {} },
        }),
      )
      expect(findButton(unreachable, 'detail.open')).toBeUndefined()
      expect(findButton(unreachable, 'detail.copy')).toBeDefined()
      const degraded = renderTree(
        module.ErrorsDetail?.({
          group,
          t: translate,
          now: NOW,
          actions: { degraded: true },
        }),
      )
      expect(childText(degraded)).toContain('detail.degraded')
      expect(findButton(degraded, 'detail.openSession')).toBeUndefined()
    } finally {
      if (descriptor === undefined) delete (globalThis as { navigator?: unknown }).navigator
      else Object.defineProperty(globalThis, 'navigator', descriptor)
    }
  })

  it('covers the Errors states, including a cut-only window that is not an error', () => {
    const { module } = loadBundle()
    const empty = renderTree(
      module.ErrorsView?.({
        report: windowReport({ events: [event('turn/start', { turn: 1 }, NOW - MINUTE)] }),
        t: translate,
        now: NOW,
        onPluginFilter: () => {},
        actions: {},
        onOpenPlugins: () => {},
      }),
    )
    expect(childText(empty)).toContain('errors.empty')
    const cut = cutOnlyReport()
    const cutView = renderTree(
      module.ErrorsView?.({
        report: cut,
        t: translate,
        now: NOW,
        onPluginFilter: () => {},
        actions: {},
        onOpenPlugins: () => {},
      }),
    )
    const cutText = childText(cutView)
    expect(cutText).toContain('0 errors')
    expect(cutText).toContain('severity.turnCut')
    // The verdict counts the whole window, not the rendered groups, and a
    // bounded list says so.
    const bounded: Report = {
      ...failureReport(),
      failureGroupTotals: {
        groups: 250,
        sessions: 17,
        fullyRecovered: 3,
        unownedEvents: 0,
        unownedUnrecoveredEvents: 0,
        ownedSessions: 17,
        ownedEvents: 21,
      },
    }
    const boundedView = renderTree(
      module.ErrorsView?.({
        report: bounded,
        t: translate,
        now: NOW,
        onPluginFilter: () => {},
        actions: {},
        onOpenPlugins: () => {},
      }),
    )
    const boundedText = childText(boundedView)
    expect(boundedText).toContain('250 errors.verdict.groups')
    expect(boundedText).toContain('21 errors.verdict.errors')
    expect(boundedText).toContain('3 errors.verdict.of 250 errors.verdict.recovered')
    expect(boundedText).toContain('errors.bounded 22 errors.verdict.of 250')
  })
  it('refetches the report when the range changes', async () => {
    loadBundle()
    const urls: string[] = []
    const originalFetch = globalThis.fetch
    globalThis.fetch = (async (input: string) => {
      urls.push(input)
      return { ok: true, status: 200, json: async () => fixtureReport() }
    }) as unknown as typeof fetch
    const states: unknown[] = []
    let cursor = 0
    let effectCursor = 0
    let effects: Array<{ run: () => void; deps: readonly unknown[] | undefined; ran: boolean }> = []
    const react = {
      useState(initial: unknown) {
        const index = cursor
        cursor += 1
        if (!(index in states)) {
          states[index] = typeof initial === 'function' ? (initial as () => unknown)() : initial
        }
        const set = (next: unknown): void => {
          states[index] =
            typeof next === 'function' ? (next as (value: unknown) => unknown)(states[index]) : next
        }
        return [states[index], set]
      },
      useEffect(run: () => void, deps?: readonly unknown[]) {
        const index = effectCursor
        effectCursor += 1
        const previous = effects[index]
        const changed =
          previous === undefined ||
          deps === undefined ||
          previous.deps === undefined ||
          deps.length !== previous.deps.length ||
          deps.some((value, at) => value !== previous.deps?.[at])
        if (changed) effects[index] = { run, deps, ran: false }
      },
    }
    const file = join(packageDir, 'lib', 'client.js')
    let registration: LoaderRegistration | undefined
    const window = {
      __ModuleLoader__: {
        load(value: LoaderRegistration): void {
          registration = value
        },
      },
    }
    new Function('window', readFileSync(file, 'utf8'))(window)
    if (registration === undefined) throw new Error('bundle missing')
    const hooked = registration.factory((id) => {
      if (id === 'react/jsx-runtime') return { jsx, jsxs: jsx, Fragment }
      if (id === 'react') return react
      return {}
    })
    const flush = (): void => {
      for (const effect of effects) {
        if (!effect.ran) {
          effect.ran = true
          effect.run()
        }
      }
    }
    const render = (): unknown => {
      cursor = 0
      effectCursor = 0
      return renderTree(hooked.ObservabilityView?.({ t: translate, sessionId: 'session-1' }))
    }
    try {
      effects = []
      let tree = render()
      flush()
      await new Promise((resolve) => setTimeout(resolve, 0))
      tree = render()
      const weekButton = findButton(tree, 'range.week')
      expect(weekButton).toBeDefined()
      ;(weekButton?.props.onClick as (() => void) | undefined)?.()
      tree = render()
      flush()
      await new Promise((resolve) => setTimeout(resolve, 0))
      expect(urls).toEqual([
        '/plugins/dsh-studio-observability/report?range=session&session=session-1',
        '/plugins/dsh-studio-observability/report?range=week&session=session-1',
      ])
      expect(tree).not.toBeNull()
    } finally {
      globalThis.fetch = originalFetch
    }
  })

  describe('chart foundation and sub-views', () => {
    const T0 = NOW - 12 * MINUTE
    const T1 = NOW - MINUTE
    const at = (minutes: number): number => T0 + minutes * MINUTE

    it('maps time and category geometry for 320 px and 1400 px containers', () => {
      const { module } = loadBundle()
      const narrow = module.timeScale?.(0, 100, 320)
      expect(narrow?.(0)).toBe(0)
      expect(narrow?.(50)).toBe(160)
      expect(narrow?.(100)).toBe(320)
      expect(narrow?.(120)).toBe(320)
      expect(narrow?.(-10)).toBe(0)
      const wide = module.timeScale?.(0, 100, 1400)
      expect(wide?.(25)).toBe(350)
      expect(wide?.(100)).toBe(1400)
      const flat = module.timeScale?.(T0, T0, 320)
      expect(flat?.(T0 - MINUTE)).toBe(0)
      expect(flat?.(T0)).toBe(0)
      expect(flat?.(T0 + MINUTE)).toBe(0)
      const wideBand = module.categoryBand?.(2, 1400, 24)
      expect(wideBand?.band).toBe(700)
      expect(wideBand?.bar).toBe(24)
      expect(wideBand?.offset).toBe((700 - 24) / 2)
      const narrowBand = module.categoryBand?.(24, 320, 24)
      expect(narrowBand?.band).toBeCloseTo(320 / 24)
      expect(narrowBand?.bar).toBeLessThanOrEqual(24)
      expect(narrowBand?.bar).toBeGreaterThan(0)
      expect(narrowBand?.offset).toBeGreaterThanOrEqual(0)
      expect(module.categoryBand?.(1, 1400, 24)?.bar).toBe(24)
      expect(module.categoryBand?.(0, 320, 24)).toEqual({ band: 0, bar: 0, offset: 0 })
    })

    it('keeps a deterministic fallback width without a ResizeObserver', () => {
      const { module } = loadBundle()
      expect(module.chartWidth?.(undefined, 640)).toBe(640)
      expect(module.chartWidth?.(0, 640)).toBe(640)
      expect(module.chartWidth?.(Number.NaN, 640)).toBe(640)
      expect(module.chartWidth?.(320, 640)).toBe(320)
      expect(module.chartWidth?.(1400, 640)).toBe(1400)
      const measured = module.useChartWidth?.()
      expect(measured?.width).toBe(640)
      expect(typeof measured?.ref).toBe('function')
      expect(module.useChartWidth?.(320)?.width).toBe(320)
      const fallback = renderTree(
        module.SessionTimeline?.({ from: T0, to: T1, turns: [], t: translate }),
      )
      const svg = nodesOf(fallback, 'svg')[0]
      expect(svg?.props.viewBox).toBe('0 0 640 96')
      expect(svg?.props.preserveAspectRatio).toBeUndefined()
      const narrow = renderTree(
        module.SessionTimeline?.({ from: T0, to: T1, turns: [], width: 320, t: translate }),
      )
      expect(nodesOf(narrow, 'svg')[0]?.props.viewBox).toBe('0 0 320 96')
      const wide = renderTree(
        module.SessionTimeline?.({ from: T0, to: T1, turns: [], width: 1400, t: translate }),
      )
      expect(nodesOf(wide, 'svg')[0]?.props.viewBox).toBe('0 0 1400 96')
    })

    it('measures a rendered chart with ResizeObserver and keeps the fallback without one', () => {
      // A hook-running React double: effects are collected and can be flushed.
      const file = join(packageDir, 'lib', 'client.js')
      let registration: LoaderRegistration | undefined
      const window = {
        __ModuleLoader__: {
          load(value: LoaderRegistration): void {
            registration = value
          },
        },
      }
      new Function('window', readFileSync(file, 'utf8'))(window)
      if (registration === undefined) throw new Error('the client bundle did not register a module')
      const states: unknown[] = []
      let cursor = 0
      const effects: Array<() => undefined | (() => void)> = []
      const react = {
        useState(initial: unknown) {
          const index = cursor
          cursor += 1
          if (!(index in states)) {
            states[index] = typeof initial === 'function' ? (initial as () => unknown)() : initial
          }
          const set = (next: unknown): void => {
            states[index] =
              typeof next === 'function'
                ? (next as (value: unknown) => unknown)(states[index])
                : next
          }
          return [states[index], set]
        },
        useEffect(effect: () => undefined | (() => void)) {
          effects.push(effect)
        },
      }
      const module = registration.factory((id: string) => {
        if (id === 'react/jsx-runtime') return { jsx, jsxs: jsx, Fragment }
        if (id === 'react') return react
        return {}
      }) as LoadedModule
      const render = (): ReturnType<typeof renderTree> => {
        cursor = 0
        return renderTree(
          module.RangeSeries?.({
            labels: ['a', 'b'],
            counts: [1, 2],
            errors: [0, 0],
            t: translate,
          }),
        )
      }
      const observer = class FakeResizeObserver {
        static latest: FakeResizeObserver | undefined
        readonly callback: (entries: Array<{ contentRect: { width: number } }>) => void
        node: unknown
        constructor(callback: (entries: Array<{ contentRect: { width: number } }>) => void) {
          this.callback = callback
          FakeResizeObserver.latest = this
        }
        observe(node: unknown): void {
          this.node = node
        }
        disconnect(): void {}
        notify(width: number): void {
          this.callback([{ contentRect: { width } }])
        }
      }
      const globalWithObserver = globalThis as { ResizeObserver?: unknown }
      const original = globalWithObserver.ResizeObserver
      const attach = (tree: unknown): void => {
        const svg = nodesOf(tree, 'svg')[0]
        const ref = svg?.props.ref
        expect(ref).toEqual(expect.any(Function))
        if (typeof ref === 'function') ref({})
      }
      try {
        globalWithObserver.ResizeObserver = observer
        let tree = render()
        attach(tree)
        tree = render()
        for (const effect of effects) effect()
        expect(observer.latest).toBeDefined()
        observer.latest?.notify(320)
        tree = render()
        expect(nodesOf(tree, 'svg')[0]?.props.viewBox).toBe('0 0 320 140')
        observer.latest?.notify(1400)
        tree = render()
        expect(nodesOf(tree, 'svg')[0]?.props.viewBox).toBe('0 0 1400 140')

        // Without ResizeObserver, mounting and the effect stay on the fallback.
        delete globalWithObserver.ResizeObserver
        effects.length = 0
        states.length = 0
        cursor = 0
        tree = render()
        attach(tree)
        tree = render()
        for (const effect of effects) expect(() => effect()).not.toThrow()
        tree = render()
        expect(nodesOf(tree, 'svg')[0]?.props.viewBox).toBe('0 0 640 140')
      } finally {
        if (original === undefined) delete globalWithObserver.ResizeObserver
        else globalWithObserver.ResizeObserver = original
      }
    })

    it('counts an unfinished step and a pending call from the recorded counters', () => {
      const { module } = loadBundle()
      const tree = renderTree(
        module.SessionTimeline?.({
          from: T0,
          to: T1,
          turns: [
            {
              turn: 1,
              start: at(0),
              end: at(10),
              steps: [],
              tools: [],
              human: [],
              errors: [],
              stepsCount: 1,
              callsCount: 1,
            },
          ],
          t: translate,
        }),
      )
      const text = childText(tree)
      expect(text).toContain('1 timeline.step')
      expect(text).toContain('1 timeline.call')
      expect(text).not.toContain('timeline.empty')
    })

    it('draws a one-turn session with four labelled lanes and a turn row', () => {
      const { module } = loadBundle()
      const turns = [
        {
          turn: 1,
          start: at(0),
          end: at(10),
          steps: [{ from: at(1), to: at(2) }],
          tools: [
            { from: at(2), to: at(3) },
            { from: at(3), to: at(4) },
          ],
          human: [at(5)],
          errors: [at(7)],
        },
      ]
      const rendered = renderTree(
        module.SessionTimeline?.({ from: T0, to: T1, turns, t: translate }),
      )
      const svg = nodesOf(rendered, 'svg')[0]
      expect(svg?.props.role).toBe('img')
      expect(svg?.props['aria-label']).toBe('timeline.title')
      expect(svg?.props.preserveAspectRatio).toBeUndefined()
      const lanes = nodesOf(
        rendered,
        'text',
        (element) => String(element.props.className ?? '') === 'dsh-obs-tl-label',
      ).map(childText)
      expect(lanes).toEqual([
        'timeline.laneSteps',
        'timeline.laneTools',
        'timeline.laneHuman',
        'timeline.laneErrors',
      ])
      const bars = nodesOf(
        rendered,
        'rect',
        (element) => String(element.props.className ?? '') === 'dsh-obs-tl-bar',
      )
      expect(bars.map((bar) => bar.props['data-tone'])).toEqual(['steps', 'tools', 'tools'])
      expect(bars.every((bar) => Number(bar.props.width) >= 1)).toBe(true)
      const ticks = nodesOf(
        rendered,
        'line',
        (element) => String(element.props.className ?? '') === 'dsh-obs-tl-tick',
      )
      expect(ticks.map((tick) => tick.props['data-tone'])).toEqual(['human', 'errors'])
      const titles = nodesOf(rendered, 'title').map(childText)
      expect(titles).toHaveLength(5)
      expect(titles.join(' ')).toContain('timeline.step')
      expect(titles.join(' ')).toContain('timeline.call')
      expect(titles.join(' ')).toContain('timeline.humanMessage')
      expect(titles.join(' ')).toContain('timeline.error')
      expect(titles.join(' ')).not.toContain(SECRET)
      const rows = nodesOf(rendered, 'li')
      expect(rows).toHaveLength(1)
      expect(rows[0]?.props['data-turn']).toBe(1)
      const rowText = childText(rows[0])
      expect(rowText).toContain('timeline.turn 1')
      expect(rowText).toContain('10timeline.minute')
      expect(rowText).toContain('1 timeline.step')
      expect(rowText).toContain('2 timeline.calls')
      expect(rowText).toContain('1 timeline.error')
      expect(childText(rendered)).not.toContain('timeline.empty')
      const axis = nodesOf(
        rendered,
        'text',
        (element) => String(element.props.className ?? '') === 'dsh-obs-axis',
      )
      expect(axis).toHaveLength(3)
    })

    it('draws every turn of a multi-turn session in order', () => {
      const { module } = loadBundle()
      const turns = [
        {
          turn: 1,
          start: at(0),
          end: at(4),
          steps: [
            { from: at(1), to: at(2) },
            { from: at(2), to: at(3) },
          ],
          tools: [{ from: at(3), to: at(4) }],
          human: [at(0)],
          errors: [],
        },
        {
          turn: 2,
          start: at(5),
          end: at(9),
          steps: [{ from: at(6), to: at(7) }],
          tools: [{ from: at(8), to: at(9) }],
          human: [],
          errors: [at(7), at(8)],
        },
      ]
      const rendered = renderTree(
        module.SessionTimeline?.({ from: T0, to: T1, turns, t: translate }),
      )
      const rows = nodesOf(rendered, 'li')
      expect(rows.map((row) => row.props['data-turn'])).toEqual([1, 2])
      const bars = nodesOf(
        rendered,
        'rect',
        (element) => String(element.props.className ?? '') === 'dsh-obs-tl-bar',
      )
      expect(bars).toHaveLength(5)
      const errors = nodesOf(rows[1], 'span', (element) => element.props['data-tone'] === 'error')
      expect(errors).toHaveLength(1)
      expect(nodesOf(rendered, 'title')).toHaveLength(8)
    })

    it('gives human markers and error ticks time-only tooltips', () => {
      const { module } = loadBundle()
      const turns = [
        {
          turn: 1,
          start: at(0),
          end: at(9),
          steps: [],
          tools: [],
          human: [at(2), at(4)],
          errors: [at(6)],
          text: SECRET,
        },
      ]
      const rendered = renderTree(
        module.SessionTimeline?.({ from: T0, to: T1, turns, t: translate }),
      )
      const ticks = nodesOf(
        rendered,
        'line',
        (element) => String(element.props.className ?? '') === 'dsh-obs-tl-tick',
      )
      expect(ticks.map((tick) => tick.props['data-tone'])).toEqual(['human', 'human', 'errors'])
      const titles = nodesOf(rendered, 'title').map(childText)
      expect(titles).toHaveLength(3)
      expect(titles[0]).toContain('timeline.humanMessage')
      expect(titles[2]).toContain('timeline.error')
      expect(titles.join(' ')).not.toContain(SECRET)
    })

    it('states no activity when a session turn has no spans', () => {
      const { module } = loadBundle()
      const turns = [
        { turn: 1, start: at(0), end: at(4), steps: [], tools: [], human: [], errors: [] },
      ]
      const rendered = renderTree(
        module.SessionTimeline?.({ from: T0, to: T1, turns, t: translate }),
      )
      expect(childText(rendered)).toContain('timeline.empty')
      expect(
        nodesOf(
          rendered,
          'rect',
          (element) => String(element.props.className ?? '') === 'dsh-obs-tl-bar',
        ),
      ).toHaveLength(0)
      expect(nodesOf(rendered, 'line')).toHaveLength(0)
      const row = nodesOf(rendered, 'li')[0]
      expect(childText(row)).toContain('0 timeline.steps')
      expect(childText(row)).toContain('0 timeline.calls')
      expect(childText(row)).toContain('0 timeline.errors')
    })

    it('never renders message text or tool arguments from a turn', () => {
      const { module } = loadBundle()
      const turns = [
        {
          turn: 1,
          start: at(0),
          end: at(5),
          steps: [{ from: at(1), to: at(2), text: SECRET }],
          tools: [{ from: at(2), to: at(3), arguments: SECRET }],
          human: [at(3)],
          errors: [],
          message: SECRET,
        },
      ]
      const rendered = renderTree(
        module.SessionTimeline?.({ from: T0, to: T1, turns, t: translate }),
      )
      expect(childText(rendered)).not.toContain(SECRET)
      expect(JSON.stringify(rendered)).not.toContain(SECRET)
    })

    it('draws 24 hourly, 7 daily, and 30 daily buckets with three to five labels', () => {
      const { module } = loadBundle()
      for (const buckets of [24, 7, 30]) {
        const labels = Array.from({ length: buckets }, (_unused, index) => `b${String(index)}`)
        const counts = labels.map((_label, index) => (index === 1 ? 5 : 0))
        const errors = labels.map(() => 0)
        const rendered = renderTree(module.RangeSeries?.({ labels, counts, errors, t: translate }))
        const bars = nodesOf(
          rendered,
          'rect',
          (element) => String(element.props.className ?? '') === 'dsh-obs-bar',
        )
        expect(bars).toHaveLength(1)
        expect(Number(bars[0]?.props.width)).toBeGreaterThan(0)
        expect(Number(bars[0]?.props.width)).toBeLessThanOrEqual(24)
        const axis = nodesOf(
          rendered,
          'text',
          (element) => String(element.props.className ?? '') === 'dsh-obs-axis',
        )
        expect(axis.length).toBeGreaterThanOrEqual(3)
        expect(axis.length).toBeLessThanOrEqual(5)
        expect(nodesOf(rendered, 'title')).toHaveLength(buckets)
      }
    })

    it('stacks the error share on top of a single non-zero bucket', () => {
      const { module } = loadBundle()
      const labels = ['a', 'b', 'c', 'd', 'e', 'f', 'g']
      const counts = [0, 0, 0, 4, 0, 0, 0]
      const errors = [0, 0, 0, 1, 0, 0, 0]
      const rendered = renderTree(module.RangeSeries?.({ labels, counts, errors, t: translate }))
      const bars = nodesOf(
        rendered,
        'rect',
        (element) => String(element.props.className ?? '') === 'dsh-obs-bar',
      )
      expect(bars).toHaveLength(2)
      const events = bars.find((bar) => bar.props['data-tone'] === 'events')
      const failures = bars.find((bar) => bar.props['data-tone'] === 'errors')
      expect(events).toBeDefined()
      expect(failures).toBeDefined()
      expect(Number(failures?.props.y)).toBeLessThan(Number(events?.props.y))
      expect(Number(failures?.props.width)).toBeLessThanOrEqual(24)
      expect(
        nodesOf(rendered, 'title')
          .map(childText)
          .some((text) => text.includes('4 chart.events') && text.includes('1 chart.errors')),
      ).toBe(true)
    })

    it('states that a zero range has no activity', () => {
      const { module } = loadBundle()
      const labels = ['Mon', 'Tue', 'Wed']
      const rendered = renderTree(
        module.RangeSeries?.({ labels, counts: [0, 0, 0], errors: [0, 0, 0], t: translate }),
      )
      expect(childText(rendered)).toContain('series.empty')
      expect(nodesOf(rendered, 'rect')).toHaveLength(0)
      expect(nodesOf(rendered, 'svg')[0]?.props['aria-label']).toBe('series.title')
    })

    it('labels the series and token charts for assistive technology', () => {
      const { module } = loadBundle()
      const series = renderTree(
        module.RangeSeries?.({ labels: ['Mon'], counts: [1], errors: [0], t: translate }),
      )
      const svg = nodesOf(series, 'svg')[0]
      expect(svg?.props.role).toBe('img')
      expect(svg?.props['aria-label']).toBe('series.title')
      expect(svg?.props.preserveAspectRatio).toBeUndefined()
      expect(svg?.props.viewBox).toBe('0 0 640 140')
      expect(childText(series)).toContain('legend.events')
      expect(childText(series)).toContain('legend.errors')
      const mix = renderTree(module.TokenMix?.({ cacheRead: 2, input: 1, output: 1, t: translate }))
      const bar = nodesOf(mix, 'svg')[0]
      expect(bar?.props.role).toBe('img')
      expect(bar?.props['aria-label']).toContain('tokens.title')
      expect(bar?.props['aria-label']).toContain('50%')
      expect(bar?.props.preserveAspectRatio).toBeUndefined()
    })

    it('stacks cache read, input, and output tokens with a caption of each share', () => {
      const { module } = loadBundle()
      const rendered = renderTree(
        module.TokenMix?.({ cacheRead: 700, input: 200, output: 100, t: translate }),
      )
      const segments = nodesOf(rendered, 'rect')
      expect(segments.map((segment) => segment.props['data-tone'])).toEqual([
        'cacheRead',
        'input',
        'output',
      ])
      expect(segments.map((segment) => segment.props.width)).toEqual(['70%', '20%', '10%'])
      expect(segments.map((segment) => segment.props.x)).toEqual(['0%', '70%', '90%'])
      const text = childText(rendered)
      expect(text).toContain('tokens.cacheRead 70%')
      expect(text).toContain('tokens.input 20%')
      expect(text).toContain('tokens.output 10%')
      expect(text).not.toContain('tokens.empty')
    })

    it('renders a zero token mix with zero shares and no segments', () => {
      const { module } = loadBundle()
      const rendered = renderTree(
        module.TokenMix?.({ cacheRead: 0, input: 0, output: 0, t: translate }),
      )
      expect(nodesOf(rendered, 'rect')).toHaveLength(0)
      const text = childText(rendered)
      expect(text).toContain('tokens.empty')
      expect(text.match(/0%/g) ?? []).toHaveLength(3)
    })
  })
})

/** One assistant message that recorded usage; the text is a fixture secret. */
function usageEvent(time: number, input: number, output: number, cacheRead = 0): SessionEvent {
  return event(
    'assistant/message',
    {
      turn: 1,
      step: 1,
      usage: {
        inputTokens: input,
        outputTokens: output,
        cacheReadTokens: cacheRead,
        cacheWriteTokens: 0,
        totalTokens: input + output + cacheRead,
      },
      content: [{ type: 'text', text: SECRET }],
      text: SECRET,
    },
    time,
  )
}

/** A parent, a child, usage, a checkpoint, a goal, and secret-like text everywhere. */
function richRecords(): {
  records: ReturnType<typeof extractRecords>
  sessions: Array<{
    id: string
    parentSession?: string
    origin?: string
    delegationDepth?: number
  }>
} {
  const from = NOW - 30 * MINUTE
  const parent = extractRecords('session-1', [
    event(
      'user/message',
      {
        role: 'user',
        id: 'm0',
        content: [{ type: 'text', text: SECRET }],
        source: { kind: 'user' },
      },
      from,
    ),
    event(
      'goal/change',
      {
        operation: 'create',
        goal: { id: 'g1', phase: 'active' },
        roundsStarted: 1,
        objective: SECRET,
      },
      from + MINUTE,
    ),
    event('turn/start', { turn: 1 }, from + 2 * MINUTE),
    event('step/start', { turn: 1, step: 1 }, from + 3 * MINUTE),
    usageEvent(from + 4 * MINUTE, 100, 20, 300),
    event(
      'tool/call',
      {
        turn: 1,
        step: 1,
        callId: 'd1',
        name: 'delegate',
        arguments: JSON.stringify({ prompt: SECRET }),
      },
      from + 5 * MINUTE,
    ),
    event(
      'tool/result',
      {
        turn: 1,
        step: 1,
        message: {
          role: 'tool',
          id: 'm1',
          content: [],
          source: { kind: 'tool', callId: 'd1' },
          toolCallId: 'd1',
        },
      },
      from + 6 * MINUTE,
    ),
    event(
      'tool/call',
      {
        turn: 1,
        step: 1,
        callId: 'c1',
        name: 'work_checkpoint',
        arguments: JSON.stringify({
          outcome: 'done',
          verified: [SECRET],
          next: SECRET,
        }),
      },
      from + 7 * MINUTE,
    ),
    event(
      'tool/result',
      {
        turn: 1,
        step: 1,
        message: {
          role: 'tool',
          id: 'm2',
          content: [],
          source: { kind: 'tool', callId: 'c1' },
          toolCallId: 'c1',
        },
      },
      from + 8 * MINUTE,
    ),
    event(
      'tool/call',
      {
        turn: 1,
        step: 1,
        callId: 'c2',
        name: 'edit',
        arguments: JSON.stringify({ path: `${SECRET}.md` }),
      },
      from + 9 * MINUTE,
    ),
    event(
      'tool/result',
      {
        turn: 1,
        step: 1,
        message: {
          role: 'tool',
          id: 'm3',
          content: [],
          source: { kind: 'tool', callId: 'c2' },
          toolCallId: 'c2',
        },
      },
      from + 10 * MINUTE,
    ),
    event(
      'goal/change',
      {
        operation: 'complete',
        goal: { id: 'g1', phase: 'completed' },
        roundsStarted: 2,
        objective: SECRET,
      },
      from + 11 * MINUTE,
    ),
    event('step/end', { turn: 1, step: 1 }, from + 12 * MINUTE),
    event('turn/end', { turn: 1, reason: { kind: 'completed' } }, from + 13 * MINUTE),
  ])
  const child = extractRecords('child-1', [
    event(
      'user/message',
      {
        role: 'user',
        id: 'c0',
        content: [{ type: 'text', text: SECRET }],
        source: { kind: 'user' },
      },
      from + 4 * MINUTE,
    ),
    usageEvent(from + 5 * MINUTE, 10, 5, 20),
    event('turn/end', { turn: 1, reason: { kind: 'completed' } }, from + 9 * MINUTE),
  ])
  return {
    records: [...parent, ...child],
    sessions: [
      { id: 'session-1' },
      { id: 'child-1', parentSession: 'session-1', origin: 'delegate', delegationDepth: 1 },
    ],
  }
}

/** A report whose input carried secret-like text the report must not keep. */
function richReport(range: 'session' | 'week' = 'session'): Report {
  const { records, sessions } = richRecords()
  return buildReport({
    range,
    now: NOW,
    records,
    configured: parseRows({
      rows: [
        {
          id: 'goal-continuity',
          label: 'Goal continuity',
          kind: 'signal',
          goal: 'Keep one goal across human messages',
          eligible: [{ tool: 'edit' }],
          match: [{ tool: 'work_checkpoint' }],
        },
        {
          id: 'never',
          label: 'Never fired',
          kind: 'signal',
          trigger: 'a progress note is recorded',
          match: [{ tool: 'task_progress' }],
        },
      ],
    }),
    registry: new Set(['work_checkpoint', 'edit', 'delegate', 'task_progress']),
    sessions,
    config: {
      idleGapMinutes: 30,
      minEpisodes: 10,
      hypotheses: [
        {
          metric: 'checkpoint-coverage',
          direction: 'increase',
          threshold: 0.1,
          window: 'session',
          minSamples: 1,
          guardrail: 'failure-rate',
        },
      ],
    },
    baseline: {
      kind: 'previous completed session',
      records: [],
      from: NOW - 120 * MINUTE,
      to: NOW - 60 * MINUTE,
      sessions: [],
    },
  })
}

function episodeFixture(overrides: Partial<EpisodeReport> = {}): EpisodeReport {
  const start = NOW - 60 * MINUTE
  return {
    id: 'session-1#1',
    sessionId: 'session-1',
    start,
    end: start + 10 * MINUTE,
    durationMs: 10 * MINUTE,
    steps: 4,
    toolCalls: 5,
    turns: 1,
    commands: 0,
    humanMessages: 1,
    machineMessages: 0,
    outcome: 'completed',
    verified: true,
    failures: 0,
    substantive: true,
    activeMs: 8 * MINUTE,
    activeMsFull: 8 * MINUTE,
    usage: { input: 600, output: 200, cacheRead: 1000, cacheWrite: 0, total: 1800 },
    fullUsage: { input: 600, output: 200, cacheRead: 1000, cacheWrite: 0, total: 1800 },
    throughCutoffUsage: { input: 600, output: 200, cacheRead: 1000, cacheWrite: 0, total: 1800 },
    costBasis: 'through cutoff',
    goals: { created: 1, paused: 0, resumed: 0, completed: 1, rounds: 1, phase: 'completed' },
    checkpoints: { total: 1, closes: 1, verified: 1 },
    delegateCalls: 1,
    parallelWidth: 1,
    parentWaitMs: 2 * MINUTE,
    children: [],
    firedRows: [],
    timeline: {
      from: start,
      to: start + 10 * MINUTE,
      steps: [],
      tools: [],
      human: [],
      errors: [],
      stepsCount: 0,
      callsCount: 0,
    },
    ...overrides,
    // The through-cutoff cost follows an overridden window usage unless set.
    ...(overrides.throughCutoffUsage === undefined && overrides.usage !== undefined
      ? { throughCutoffUsage: overrides.usage }
      : {}),
  }
}

/** A session report whose episode list the Tasks tests control. */
function tasksReport(episodes: readonly EpisodeReport[], timeline?: Report['timeline']): Report {
  const base = fixtureReport()
  const reportTimeline = timeline === undefined ? base.timeline : timeline
  return {
    ...base,
    episodes,
    episodeCount: episodes.length,
    ...(reportTimeline === undefined ? {} : { timeline: reportTimeline }),
  }
}

function cohortMetrics(overrides: Partial<Scorecard['treated']> = {}): Scorecard['treated'] {
  return {
    n: 6,
    verifiedShare: 0.5,
    tokens: { p50: 1000, p90: 2000, n: 6 },
    activeMinutes: { p50: 10, p90: 20, n: 6 },
    stepsPerHumanMessage: { p50: 3, p90: 5, n: 6 },
    ...overrides,
  }
}

function scorecardFixture(overrides: Partial<Scorecard> = {}): Scorecard {
  return {
    rowId: 'goal-continuity',
    label: 'Goal continuity',
    goal: 'Keep one goal across human messages',
    eligibilityDeclared: true,
    eligible: 12,
    fired: 6,
    firedOutside: 0,
    activation: 0.5,
    errorRate: 0,
    treated: cohortMetrics({ n: 6, verifiedShare: 0.8 }),
    control: cohortMetrics({ n: 6, verifiedShare: 0.5 }),
    deltas: {
      verifiedShare: 0.3,
      tokensP50: 120,
      activeMinutesP50: -2,
      stepsPerHumanMessageP50: 1,
    },
    matched: true,
    weekRelaxed: false,
    insufficient: false,
    association: 'association, not proof',
    ...overrides,
  }
}

function hypothesisFixture(overrides: Partial<HypothesisResult> = {}): HypothesisResult {
  return {
    index: 0,
    metric: 'checkpoint-coverage',
    direction: 'increase',
    threshold: 0.1,
    window: 'week',
    minSamples: 20,
    samples: 40,
    baselineSamples: 15,
    baseline: 0.5,
    current: 0.8,
    status: 'supported',
    label: 'supported in the observed window',
    observed: 'association, not proof',
    ...overrides,
  }
}

function panelProps(report: Report, extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    range: 'session',
    report,
    error: null,
    t: translate,
    onRange: () => {},
    now: NOW,
    sessionId: 'session-1',
    ...extra,
  }
}

function pillText(element: Element | undefined): string {
  return childText(
    nodesOf(
      element,
      'span',
      (candidate) => String(candidate.props.className ?? '') === 'dsh-obs-pill',
    )[0],
  )
}

describe('sub-views, outcome tiles, tasks, and hypotheses', () => {
  it('opens the legacy Dashboard, Episodes, and Hypotheses from the More menu', () => {
    const render = statefulPanel()
    const opened: string[] = []
    const base = {
      ...panelProps(fixtureReport()),
      onSubView: (view: string) => opened.push(view),
    }
    let tree = render(base)
    const menuItem = (label: string): Element | undefined =>
      elements(tree).find((element) => element.type === 'button' && childText(element) === label)
    expect(menuItem('tab.overview')).toBeDefined()
    expect(menuItem('tab.tasks')).toBeDefined()
    expect(menuItem('tab.hypotheses')).toBeDefined()
    ;(menuItem('tab.overview')?.props.onClick as (() => void) | undefined)?.()
    tree = render(base)
    // The legacy Dashboard is the former Overview, behind More.
    expect(childText(tree)).toContain('verdict.insufficient')
    expect(childText(tree)).toContain('kpi.turns')
    expect(nodesOf(tree, 'button', (element) => element.props.role === 'tab')).toHaveLength(2)
    ;(
      nodesOf(tree, 'button', (element) => element.props.role === 'tab')[0]?.props.onClick as
        | (() => void)
        | undefined
    )?.()
    tree = render(base)
    expect(childText(tree)).toContain('plugins.column.plugin')
    // Episodes is the former Tasks.
    ;(menuItem('tab.tasks')?.props.onClick as (() => void) | undefined)?.()
    tree = render(base)
    expect(childText(tree)).toContain('tasks.title')
    ;(menuItem('tab.hypotheses')?.props.onClick as (() => void) | undefined)?.()
    expect(opened).toEqual(['overview', 'tasks', 'hypotheses'])
  })

  it('opens the matching plugin row from a scorecard link', () => {
    const { module } = loadBundle()
    const render = statefulPanel()
    const base = panelProps(fixtureReport())
    let tree = render(base)
    const dashboard = elements(tree).find(
      (element) => element.type === 'button' && childText(element) === 'tab.overview',
    )
    ;(dashboard?.props.onClick as (() => void) | undefined)?.()
    tree = render(base)
    const rowLink = elements(tree).find(
      (element) => element.type === 'button' && childText(element) === 'scorecard.rowDetail',
    )
    expect(rowLink).toBeDefined()
    // The row a scorecard link names opens expanded on the Plugins tab.
    const focused = renderTree(
      module.PluginsView?.({
        report: fixtureReport(),
        t: translate,
        now: NOW,
        onOpenErrors: () => {},
        actions: {},
        focusPlugin: 'delegation',
      }),
    )
    expect(childText(focused)).toContain('plugins.detail.groups')
    expect(childText(focused)).toContain('Delegation')
  })

  it('opens the weekly hypothesis window on first open while Day is selected', async () => {
    const report: Report = {
      ...fixtureReport(),
      hypotheses: [
        {
          index: 0,
          description: 'A weekly hypothesis',
          metric: 'failure-rate',
          direction: 'decrease',
          threshold: 0.1,
          window: 'week',
          minSamples: 5,
          samples: 12,
          current: 0.2,
          baseline: 0.3,
          status: 'supported',
          label: 'supported in the observed window',
          observed: 'association, not proof',
        },
      ],
    }
    const urls: string[] = []
    const originalFetch = globalThis.fetch
    globalThis.fetch = (async (input: string) => {
      urls.push(input)
      return { ok: true, status: 200, json: async () => report }
    }) as unknown as typeof fetch
    const states: unknown[] = []
    let cursor = 0
    let effectCursor = 0
    const effects: Array<{ run: () => void; deps?: readonly unknown[]; ran: boolean }> = []
    const react = {
      useState(initial: unknown) {
        const index = cursor
        cursor += 1
        if (!(index in states)) {
          states[index] = typeof initial === 'function' ? (initial as () => unknown)() : initial
        }
        const set = (next: unknown): void => {
          states[index] =
            typeof next === 'function' ? (next as (value: unknown) => unknown)(states[index]) : next
        }
        return [states[index], set]
      },
      useEffect(run: () => void, deps?: readonly unknown[]) {
        const index = effectCursor
        effectCursor += 1
        const previous = effects[index]
        const changed =
          previous === undefined ||
          deps === undefined ||
          previous.deps === undefined ||
          deps.length !== previous.deps.length ||
          deps.some((value, at) => value !== previous.deps?.[at])
        if (changed) effects[index] = { run, ...(deps === undefined ? {} : { deps }), ran: false }
      },
    }
    const file = join(packageDir, 'lib', 'client.js')
    let registration: LoaderRegistration | undefined
    const window = {
      __ModuleLoader__: {
        load(value: LoaderRegistration): void {
          registration = value
        },
      },
    }
    new Function('window', readFileSync(file, 'utf8'))(window)
    if (registration === undefined) throw new Error('bundle missing')
    const hooked = registration.factory((id) => {
      if (id === 'react/jsx-runtime') return { jsx, jsxs: jsx, Fragment }
      if (id === 'react') return react
      return {}
    })
    const flush = (): void => {
      for (const effect of effects) {
        if (!effect.ran) {
          effect.ran = true
          effect.run()
        }
      }
    }
    const render = (): unknown => {
      cursor = 0
      effectCursor = 0
      return renderTree(hooked.ObservabilityView?.({ t: translate, sessionId: 'session-1' }))
    }
    const settle = async (): Promise<unknown> => {
      let tree = render()
      flush()
      await new Promise((resolve) => setTimeout(resolve, 0))
      tree = render()
      return tree
    }
    try {
      let tree = await settle()
      const dayButton = findButton(tree, 'range.day')
      ;(dayButton?.props.onClick as (() => void) | undefined)?.()
      tree = await settle()
      const hypotheses = elements(tree).find(
        (element) => element.type === 'button' && childText(element) === 'tab.hypotheses',
      )
      ;(hypotheses?.props.onClick as (() => void) | undefined)?.()
      tree = await settle()
      expect(urls).toEqual([
        '/plugins/dsh-studio-observability/report?range=session&session=session-1',
        '/plugins/dsh-studio-observability/report?range=day&session=session-1',
        '/plugins/dsh-studio-observability/report?range=day&session=session-1&hypotheses=1',
      ])
      const text = childText(tree)
      expect(text).toContain('A weekly hypothesis')
      expect(text).toContain('hypothesis.metric.failureRate')
      expect(text).toContain('hypothesis.status.supported')
    } finally {
      globalThis.fetch = originalFetch
    }
  })
  it('moves keyboard focus to the selected tab', () => {
    const { module } = loadBundle()
    const focused: string[] = []
    const globalDoc = globalThis as { document?: unknown }
    const original = globalDoc.document
    globalDoc.document = {
      getElementById: (id: string) => ({ focus: () => focused.push(id) }),
    }
    try {
      const views: string[] = []
      const tree = renderTree(
        module.SubViewTabs?.({
          view: 'overview',
          t: translate,
          onView: (view: string) => views.push(view),
        }),
      )
      const selected = nodesOf(
        tree,
        'button',
        (element) => element.props.role === 'tab' && element.props['aria-selected'] === true,
      )[0]
      const press = (key: string): void => {
        const handler = selected?.props.onKeyDown as
          | ((event: { key: string; preventDefault: () => void }) => void)
          | undefined
        handler?.({ key, preventDefault: () => {} })
      }
      press('ArrowRight')
      expect(views).toContain('plugins')
      expect(focused).toContain('dsh-obs-tab-plugins')
      press('End')
      expect(focused).toContain('dsh-obs-tab-hypotheses')
      press('Home')
      expect(focused).toContain('dsh-obs-tab-overview')
    } finally {
      if (original === undefined) delete globalDoc.document
      else globalDoc.document = original
    }
  })

  it('never calls thin data sufficient and states the sample and coverage', () => {
    const { module } = loadBundle()
    const thin = renderTree(module.DataSufficiency?.({ report: fixtureReport(), t: translate }))
    const section = nodesOf(
      thin,
      'section',
      (element) => element.props['data-sufficiency'] !== undefined,
    )[0]
    expect(section?.props['data-sufficiency']).toBe('insufficient')
    const text = childText(thin)
    expect(text).toContain('verdict.insufficient')
    expect(text).toContain('verdict.episodes')
    expect(text).toContain('verdict.of')
    expect(text).not.toContain('verdict.sufficient')
    expect(text).not.toContain('health.ok')
    expect(module.sufficiency?.(fixtureReport())).toBe('insufficient')
    expect(module.sufficiency?.(richReport())).toBe('insufficient')
    const rich = richReport()
    const covered = {
      ...rich,
      quality: { ...rich.quality, episodes: 12 },
      dataQuality: {
        ...rich.dataQuality,
        steps: 1,
        stepsWithUsage: 1,
        messages: 1,
        messagesWithUsage: 1,
        unlinkedChildren: 0,
        unmappedClosers: 0,
      },
    }
    expect(module.sufficiency?.(covered)).toBe('sufficient')
  })

  it('renders four outcome tiles with n, p50/p90, and the cost cutoff', () => {
    const { module } = loadBundle()
    const report = richReport()
    const rendered = renderTree(module.OutcomeTiles?.({ report, t: translate }))
    const tiles = nodesOf(
      rendered,
      'article',
      (element) => element.props['data-tile'] !== undefined,
    )
    expect(tiles.map((tile) => tile.props['data-tile'])).toEqual([
      'quality',
      'cost',
      'speed',
      'autonomy',
    ])
    const text = tiles.map(childText).join('\n')
    expect(text).toContain('tile.quality')
    expect(text).toContain('tile.cost')
    expect(text).toContain('tile.speed')
    expect(text).toContain('tile.autonomy')
    expect(text).toContain('tile.n')
    expect(text).toContain('tile.p50')
    expect(text).toContain('tile.p90')
    expect(text).toContain('100%')
    const cost = tiles.find((tile) => tile.props['data-tile'] === 'cost')
    expect(childText(cost)).toContain('tile.cutoff')
    expect(childText(cost)).toContain('cutoff.full')
    expect(childText(cost)).toContain('455')

    const week = fixtureReport('week')
    const weekTiles = renderTree(module.OutcomeTiles?.({ report: week, t: translate }))
    const weekCost = nodesOf(
      weekTiles,
      'article',
      (element) => element.props['data-tile'] === 'cost',
    )[0]
    expect(childText(weekCost)).toContain('cutoff.through')
  })

  it('renders the Overview with token mix, activity, scorecards, silent rows, and data quality', () => {
    const { module } = loadBundle()
    const report = richReport()
    const rendered = renderTree(
      module.OverviewView?.({
        report,
        t: translate,
        failuresOpen: false,
        onToggleFailures: () => {},
        onRevealFailures: () => {},
        onClearFilter: () => {},
      }),
    )
    const text = childText(rendered)
    expect(text).toContain('tokens.title')
    expect(text).toContain('timeline.title')
    expect(text).toContain('scorecards.title')
    expect(text).toContain('scorecard.activation')
    expect(text).toContain('dq.title')
    expect(text).toContain('section.silent')
    expect(text).toContain('Never fired')
    expect(text).toContain('a progress note is recorded')
    expect(text).toContain('status.silent')
    expect(
      nodesOf(rendered, 'svg', (element) => element.props['aria-label'] === 'timeline.title'),
    ).toHaveLength(1)
    expect(
      nodesOf(rendered, 'ul', (element) => element.props.className === 'dsh-obs-dq').length,
    ).toBeGreaterThan(0)
  })

  it('states partial usage and never reports it as complete', () => {
    const { module } = loadBundle()
    const report = windowReport({
      events: [
        event(
          'user/message',
          { role: 'user', id: 'm0', content: [], source: { kind: 'user' } },
          NOW - 10 * MINUTE,
        ),
        event('step/start', { turn: 1, step: 1 }, NOW - 9 * MINUTE),
        usageEvent(NOW - 8 * MINUTE, 10, 2),
        event('assistant/message', { content: [] }, NOW - 7 * MINUTE),
        event('step/end', { turn: 1, step: 1 }, NOW - 6 * MINUTE),
        event('turn/end', { turn: 1, reason: { kind: 'completed' } }, NOW - 5 * MINUTE),
      ],
    })
    expect(report.dataQuality.messages).toBe(2)
    expect(report.dataQuality.messagesWithUsage).toBe(1)
    expect(report.dataQuality.usageCoverage).toBe(0.5)
    const strip = renderTree(module.DataQualityStrip?.({ report, t: translate }))
    const text = childText(strip)
    expect(text).toContain('dq.partial')
    expect(text).toContain('1/2')
    expect(text).toContain('dq.unlinked')
    expect(module.sufficiency?.(report)).toBe('insufficient')
  })

  it('keeps failure access on the Overview and opens the Errors tab instead of a list', () => {
    const { module } = loadBundle()
    const report = failureReport()
    const opened: boolean[] = []
    const rendered = renderTree(
      module.OverviewView?.({
        report,
        t: translate,
        onOpenErrors: () => opened.push(true),
      }),
    )
    const control = elements(rendered).find(
      (element) => element.type === 'button' && element.props['data-kpi'] === 'failures',
    )
    expect(control).toBeDefined()
    expect(childText(control)).toContain('22')
    expect(control?.props['aria-controls']).toBe(module.ERRORS_PANEL_ID)
    ;(control?.props.onClick as (() => void) | undefined)?.()
    expect(opened).toEqual([true])
    // No flat failure list and no old failure section remain.
    expect(
      nodesOf(rendered, 'section', (element) => element.props.id === 'dsh-obs-failures'),
    ).toHaveLength(0)
    expect(childText(rendered)).not.toContain('failure.title')
    expect(childText(rendered)).toContain('verdict.insufficient')
  })

  it('draws the session timeline for the session range and a time series for a wider range', () => {
    const { module } = loadBundle()
    const session = fixtureReport()
    const sessionView = renderTree(module.ActivityPanel?.({ report: session, t: translate }))
    const timeline = nodesOf(
      sessionView,
      'svg',
      (element) => element.props['aria-label'] === 'timeline.title',
    )
    expect(timeline).toHaveLength(1)
    expect(timeline[0]?.props.role).toBe('img')
    expect(timeline[0]?.props.preserveAspectRatio).toBeUndefined()
    const lanes = nodesOf(
      sessionView,
      'text',
      (element) => String(element.props.className ?? '') === 'dsh-obs-tl-label',
    ).map(childText)
    expect(lanes).toEqual([
      'timeline.laneSteps',
      'timeline.laneTools',
      'timeline.laneHuman',
      'timeline.laneErrors',
    ])
    expect(
      nodesOf(
        sessionView,
        'text',
        (element) => String(element.props.className ?? '') === 'dsh-obs-axis',
      ).length,
    ).toBeGreaterThan(0)

    const week = fixtureReport('week')
    const weekView = renderTree(module.ActivityPanel?.({ report: week, t: translate }))
    const series = nodesOf(
      weekView,
      'svg',
      (element) => element.props['aria-label'] === 'series.title',
    )[0]
    expect(series).toBeDefined()
    expect(nodesOf(series, 'title')).toHaveLength(week.bucketLabels.length)
    expect(childText(weekView)).toContain('legend.events')
    expect(childText(weekView)).toContain('legend.errors')
  })

  it('renders a declared-eligibility scorecard with goal, activation, comparison, and row link', () => {
    const { module } = loadBundle()
    const opened: string[] = []
    const rendered = renderTree(
      module.ScorecardCard?.({
        card: scorecardFixture(),
        t: translate,
        onOpenRow: (rowId: string) => opened.push(rowId),
      }),
    )
    const text = childText(rendered)
    expect(text).toContain('Goal continuity')
    expect(text).toContain('Keep one goal across human messages')
    expect(text).toContain('scorecard.activation 50%')
    expect(text).toContain('6 scorecard.of 12 scorecard.eligible')
    expect(text).toContain('scorecard.primary')
    expect(text).toContain('80% scorecard.of 50%')
    expect(text).toContain('+30 scorecard.points')
    expect(text).toContain('scorecard.n 6 scorecard.treated · 6 scorecard.control')
    expect(text).toContain('association, not proof')
    expect(text).not.toContain('scorecard.noEligibility')
    expect(text).not.toContain('scorecard.insufficientNote')
    expect(pillText(nodesOf(rendered, 'article')[0])).toBe('scorecard.active')
    const spark = nodesOf(
      rendered,
      'svg',
      (element) => String(element.props.className ?? '') === 'dsh-obs-spark',
    )[0]
    expect(nodesOf(spark, 'title')).toHaveLength(2)
    expect(nodesOf(spark, 'title').map(childText).join(' ')).toContain('bar.treated')
    const link = elements(rendered).find(
      (element) => element.type === 'button' && childText(element) === 'scorecard.rowDetail',
    )
    ;(link?.props.onClick as (() => void) | undefined)?.()
    expect(opened).toEqual(['goal-continuity'])
  })

  it('formats a negative delta once and words an unavailable comparison', () => {
    const { module } = loadBundle()
    const negative = renderTree(
      module.ScorecardCard?.({
        card: scorecardFixture({
          treated: cohortMetrics({ n: 6, verifiedShare: 0.5 }),
          control: cohortMetrics({ n: 6, verifiedShare: 0.8 }),
        }),
        t: translate,
      }),
    )
    expect(childText(negative)).toContain('scorecard.delta −30 scorecard.points')
    const absent = renderTree(
      module.ScorecardCard?.({
        card: scorecardFixture({
          treated: cohortMetrics({ n: 0, verifiedShare: undefined }),
          control: cohortMetrics({ n: 0, verifiedShare: undefined }),
        }),
        t: translate,
      }),
    )
    expect(childText(absent)).toContain('scorecard.unavailable')
    expect(childText(absent)).toContain('scorecard.primaryNone')
    // The matching rule and the relaxed-week fallback are disclosed.
    const relaxed = renderTree(
      module.ScorecardCard?.({
        card: scorecardFixture({ weekRelaxed: true }),
        t: translate,
      }),
    )
    expect(childText(relaxed)).toContain('scorecard.matching')
    expect(childText(relaxed)).toContain('scorecard.relaxed')
  })

  it('words undeclared eligibility, silence, insufficiency, error, and firing outside eligibility', () => {
    const { module } = loadBundle()
    const card = (overrides: Partial<Scorecard>): unknown =>
      renderTree(module.ScorecardCard?.({ card: scorecardFixture(overrides), t: translate }))
    const undeclared = card({ eligibilityDeclared: false })
    expect(childText(undeclared)).toContain('scorecard.noEligibility')
    const silent = card({ fired: 0, activation: 0, errorRate: undefined })
    expect(childText(silent)).toContain('scorecard.silent')
    expect(childText(silent)).toContain('scorecard.activation 0%')
    const insufficient = card({ insufficient: true })
    expect(childText(insufficient)).toContain('scorecard.insufficient')
    expect(childText(insufficient)).toContain('scorecard.insufficientNote')
    const failed = card({ errorRate: 0.5 })
    expect(childText(failed)).toContain('scorecard.error')
    expect(childText(failed)).toContain('scorecard.errorRate 50%')
    const outside = card({ fired: 12, firedOutside: 2, activation: 1 })
    expect(childText(outside)).toContain('2 scorecard.firedOutside')
    expect(childText(outside)).toContain('scorecard.activation 100%')
    expect(module.scorecardStatus?.(scorecardFixture({ eligible: 0 }))).toBe('not applicable')
    expect(module.scorecardStatus?.(scorecardFixture({ insufficient: true }))).toBe('insufficient')
    expect(module.scorecardStatus?.(scorecardFixture({ fired: 0, activation: 0 }))).toBe('silent')
    expect(module.scorecardStatus?.(scorecardFixture({ errorRate: 0.5 }))).toBe('error')
  })

  it('renders a mixed task table, sorts it, filters by outcome, and opens a detail', () => {
    const { module } = loadBundle()
    const episodes = [
      episodeFixture({
        id: 'session-1#1',
        sessionTitle: 'Fix the parser',
        start: NOW - 60 * MINUTE,
        end: NOW - 50 * MINUTE,
        firedRows: ['goal-continuity'],
      }),
      episodeFixture({
        id: 'session-1#2',
        sessionTitle: 'Retry the build',
        start: NOW - 40 * MINUTE,
        end: NOW - 30 * MINUTE,
        steps: 6,
        humanMessages: 2,
        usage: { input: 800, output: 200, cacheRead: 1400, cacheWrite: 0, total: 2400 },
        fullUsage: { input: 800, output: 200, cacheRead: 1400, cacheWrite: 0, total: 2400 },
        outcome: 'failed',
        verified: false,
        failures: 2,
        firedRows: ['never'],
      }),
      episodeFixture({
        id: 'session-1#3',
        sessionId: 'abcdef12-3456-7890',
        start: NOW - 20 * MINUTE,
        end: NOW - 10 * MINUTE,
        usage: { input: 200, output: 100, cacheRead: 300, cacheWrite: 0, total: 600 },
        fullUsage: { input: 200, output: 100, cacheRead: 300, cacheWrite: 0, total: 600 },
        outcome: 'cut',
        verified: false,
        failures: 0,
      }),
    ]
    const report = tasksReport(episodes)
    const sorted: string[] = []
    const outcomes: string[] = []
    const plugins: string[] = []
    const selected: Array<string | undefined> = []
    const render = (sort: unknown, outcome: string, plugin = 'all', selectedId?: string): unknown =>
      renderTree(
        module.TasksView?.({
          report,
          t: translate,
          sort,
          outcome,
          plugin,
          ...(selectedId === undefined ? {} : { selectedId }),
          onSort: (key: string) => sorted.push(key),
          onOutcome: (value: string) => outcomes.push(value),
          onPlugin: (value: string) => plugins.push(value),
          onSelect: (id: string | undefined) => selected.push(id),
        }),
      )
    let tree = render({ key: 'start', direction: -1 }, 'all')
    const rowIds = (current: unknown): unknown[] =>
      nodesOf(current, 'tr', (element) => element.props['data-episode'] !== undefined).map(
        (row) => row.props['data-episode'],
      )
    expect(rowIds(tree)).toEqual(['session-1#3', 'session-1#2', 'session-1#1'])
    const text = childText(tree)
    for (const key of [
      'tasks.columnDate',
      'tasks.columnStepsPerHuman',
      'tasks.columnSteps',
      'tasks.columnTokens',
      'tasks.columnActive',
      'tasks.columnOutcome',
      'tasks.columnVerified',
      'tasks.columnSubagents',
      'tasks.columnGoal',
      'tasks.columnFailures',
    ]) {
      expect(text).toContain(key)
    }
    expect(text).toContain('Fix the parser')
    expect(text).toContain('abcdef12')
    expect(text).not.toContain('abcdef12-3456-7890')
    expect(text).toContain('outcome.failed')
    expect(text).toContain('tasks.verifiedNo')
    expect(
      nodesOf(tree, 'th', (element) => element.props['aria-sort'] === 'descending'),
    ).toHaveLength(1)

    const tokensHeader = findButton(tree, 'tasks.columnTokens')
    ;(tokensHeader?.props.onClick as (() => void) | undefined)?.()
    expect(sorted).toEqual(['tokens'])
    tree = render({ key: 'tokens', direction: 1 }, 'all')
    expect(rowIds(tree)).toEqual(['session-1#3', 'session-1#1', 'session-1#2'])

    const selects = nodesOf(tree, 'select')
    const outcomeSelect = selects[0]
    ;(
      outcomeSelect?.props.onChange as
        | ((event: { currentTarget: { value: string } }) => void)
        | undefined
    )?.({ currentTarget: { value: 'failed' } })
    expect(outcomes).toEqual(['failed'])
    tree = render({ key: 'start', direction: -1 }, 'failed')
    expect(rowIds(tree)).toEqual(['session-1#2'])

    // The plugin filter reads the episode's fired row ids.
    const pluginSelect = nodesOf(tree, 'select')[1]
    ;(
      pluginSelect?.props.onChange as
        | ((event: { currentTarget: { value: string } }) => void)
        | undefined
    )?.({ currentTarget: { value: 'goal-continuity' } })
    expect(plugins).toEqual(['goal-continuity'])
    tree = render({ key: 'start', direction: -1 }, 'all', 'goal-continuity')
    expect(rowIds(tree)).toEqual(['session-1#1'])

    const firstRowButton = nodesOf(nodesOf(tree, 'tbody')[0], 'button')[0]
    ;(firstRowButton?.props.onClick as (() => void) | undefined)?.()
    expect(selected).toEqual(['session-1#1'])
    tree = render({ key: 'start', direction: -1 }, 'all', 'goal-continuity', 'session-1#1')
    expect(childText(tree)).toContain('tasks.detail')
    expect(childText(tree)).toContain('tasks.tokenPerStep')
  })

  it('states an empty task window', () => {
    const { module } = loadBundle()
    const rendered = renderTree(
      module.TasksView?.({
        report: tasksReport([]),
        t: translate,
        sort: { key: 'start', direction: -1 },
        outcome: 'all',
        plugin: 'all',
        onSort: () => {},
        onOutcome: () => {},
        onPlugin: () => {},
        onSelect: () => {},
      }),
    )
    expect(childText(rendered)).toContain('tasks.empty')
    expect(nodesOf(rendered, 'tbody')).toHaveLength(0)
  })

  it('caps the task table at 200 episodes', () => {
    const { module } = loadBundle()
    const episodes = Array.from({ length: 205 }, (_unused, index) =>
      episodeFixture({
        id: `session-1#${String(index + 1)}`,
        start: NOW - (300 - index) * MINUTE,
        end: NOW - (290 - index) * MINUTE,
      }),
    )
    const rendered = renderTree(
      module.TasksView?.({
        report: tasksReport(episodes),
        t: translate,
        sort: { key: 'start', direction: -1 },
        outcome: 'all',
        plugin: 'all',
        onSort: () => {},
        onOutcome: () => {},
        onPlugin: () => {},
        onSelect: () => {},
      }),
    )
    const rows = nodesOf(rendered, 'tr', (element) => element.props['data-episode'] !== undefined)
    expect(rows).toHaveLength(200)
    expect(childText(rendered)).toContain('tasks.capped')
    expect(childText(rendered)).toContain('200 failure.of 205')
    expect(module.EPISODE_TABLE_LIMIT).toBe(200)
  })

  it('labels a spanning episode cost through the cutoff and over the full episode', () => {
    const { module } = loadBundle()
    const spanning = episodeFixture({
      id: 'session-1#9',
      steps: 2,
      usage: { input: 100, output: 20, cacheRead: 0, cacheWrite: 0, total: 120 },
      throughCutoffUsage: { input: 300, output: 100, cacheRead: 0, cacheWrite: 0, total: 400 },
      fullUsage: { input: 400, output: 100, cacheRead: 0, cacheWrite: 0, total: 500 },
      activeMs: 5 * MINUTE,
      activeMsFull: 20 * MINUTE,
    })
    const report = tasksReport([spanning])
    const table = renderTree(
      module.TasksView?.({
        report,
        t: translate,
        sort: { key: 'start', direction: -1 },
        outcome: 'all',
        plugin: 'all',
        onSort: () => {},
        onOutcome: () => {},
        onPlugin: () => {},
        onSelect: () => {},
      }),
    )
    expect(childText(table)).toContain('400')
    // The token header states the cost basis, from the registered dictionary.
    expect(module.EN?.['tasks.columnTokens']).toBe('Tokens (through cutoff)')
    const unfinished = renderTree(
      module.EpisodeDetail?.({
        episode: episodeFixture({
          timeline: {
            from: NOW - 10 * MINUTE,
            to: NOW,
            steps: [],
            tools: [],
            human: [],
            errors: [],
            stepsCount: 1,
            callsCount: 1,
          },
        }),
        t: translate,
        onClose: () => {},
      }),
    )
    expect(childText(unfinished)).toContain('1 timeline.step')
    expect(childText(unfinished)).toContain('1 timeline.call')
    const detail = renderTree(
      module.EpisodeDetail?.({ episode: spanning, t: translate, onClose: () => {} }),
    )
    const text = childText(detail)
    expect(text).toContain('tasks.throughCutoff')
    expect(text).toContain('(cutoff.through)')
    expect(text).toContain('400')
    expect(text).toContain('tasks.fullEpisode')
    expect(text).toContain('(cutoff.full)')
    expect(text).toContain('500')
    expect(text).toContain('tasks.tokenPerStep')
    expect(text).toContain('60')
    expect(text).toContain('tasks.checkpoints')
    expect(text).toContain('tasks.noChildren')
    expect(text).toContain('tasks.episodeSpan')
    expect(
      nodesOf(
        detail,
        'svg',
        (element) => String(element.props.className ?? '') === 'dsh-obs-timeline-chart',
      ),
    ).toHaveLength(1)
  })

  it('renders an episode detail with subagents, goals, checkpoints, and no fixture text', () => {
    const { module } = loadBundle()
    const episode = {
      ...episodeFixture({
        id: 'session-1#4',
        start: NOW - 10 * MINUTE,
        end: NOW - 2 * MINUTE,
        children: [
          {
            sessionId: 'child-1',
            sessionTitle: 'Child session',
            origin: 'delegate',
            delegationDepth: 1,
            outcome: 'completed',
            verified: true,
            usage: { input: 10, output: 5, cacheRead: 20, cacheWrite: 0, total: 35 },
            toolCalls: 1,
          },
        ],
      }),
      objective: SECRET,
      arguments: `${SECRET}.md`,
      checkpointVerifiedList: [SECRET],
      message: SECRET,
    } as unknown as EpisodeReport
    const report = tasksReport([episode])
    const rendered = renderTree(
      module.TasksView?.({
        report,
        t: translate,
        sort: { key: 'start', direction: -1 },
        outcome: 'all',
        plugin: 'all',
        selectedId: 'session-1#4',
        onSort: () => {},
        onOutcome: () => {},
        onPlugin: () => {},
        onSelect: () => {},
      }),
    )
    const text = childText(rendered)
    expect(text).toContain('Child session')
    expect(text).toContain('tasks.subagents')
    expect(text).toContain('tasks.goalsRow')
    expect(text).toContain('tasks.checkpoints')
    expect(text).toContain('tasks.created')
    expect(text).toContain('timeline.title')
    expect(text).not.toContain(SECRET)
    expect(JSON.stringify(rendered)).not.toContain(SECRET)
  })

  it('renders supported hypotheses with baseline, current, threshold, samples, and a copy summary', () => {
    const { module } = loadBundle()
    const results = [hypothesisFixture()]
    const report = { ...fixtureReport(), hypotheses: results }
    const rendered = renderTree(module.HypothesesView?.({ report, t: translate }))
    const text = childText(rendered)
    expect(text).toContain('hypothesis.metric.checkpointCoverage')
    expect(text).toContain('hypothesis.status.supported')
    expect(text).toContain('hypothesis.baseline')
    expect(text).toContain('hypothesis.current')
    expect(text).toContain('hypothesis.threshold')
    expect(text).toContain('hypothesis.samples')
    expect(text).toContain('40/20')
    // The baseline sample count is shown beside the current one.
    expect(text).toContain('15/20')
    expect(text).toContain('hypothesis.window')
    expect(text).toContain('range.week')
    expect(text).toContain('hypothesis.association')
    // The card names the actual numbers, not only the labels.
    expect(text).toContain('50')
    expect(text).toContain('80')
    expect(text).toContain('10')
    const card = nodesOf(
      rendered,
      'article',
      (element) => element.props['data-status'] !== undefined,
    )[0]
    expect(card?.props['data-status']).toBe('supported')
    expect(pillText(card)).toBe('hypothesis.status.supported')
    expect(childText(rendered)).toContain('hypothesis.copy')
    const copy = module.hypothesisCopyText?.(results, translate) ?? ''
    expect(copy).toContain('hypothesis.metric.checkpointCoverage')
    expect(copy).toContain('hypothesis.status.supported')
    expect(copy).toContain('hypothesis.samples 40/20')
    expect(copy).toContain('50')
    expect(copy).toContain('80')
    expect(copy).toContain('10')
    expect(copy).not.toContain(SECRET)
  })

  it('words collecting, inconclusive, and refuted hypotheses', () => {
    const { module } = loadBundle()
    const results = [
      hypothesisFixture({ index: 0, status: 'refuted', current: 0.1, threshold: 0.1 }),
      hypothesisFixture({ index: 1, status: 'inconclusive' }),
      hypothesisFixture({ index: 2, status: 'collecting', samples: 3, minSamples: 20 }),
    ]
    const rendered = renderTree(
      module.HypothesesView?.({
        report: { ...fixtureReport(), hypotheses: results },
        t: translate,
      }),
    )
    const text = childText(rendered)
    expect(text).toContain('hypothesis.status.refuted')
    expect(text).toContain('hypothesis.status.inconclusive')
    expect(text).toContain('hypothesis.status.collecting')
    expect(text).toContain('hypothesis.collecting')
    expect(text).toContain('3 verdict.of 20')
    expect(text).not.toContain('hypothesis.status.supported')
    const cards = nodesOf(
      rendered,
      'article',
      (element) => element.props['data-status'] !== undefined,
    )
    expect(cards.map((card) => card.props['data-status'])).toEqual([
      'refuted',
      'inconclusive',
      'collecting',
    ])
  })

  it('blocks support when a guardrail regresses', () => {
    const { module } = loadBundle()
    const guarded = hypothesisFixture({
      status: 'inconclusive',
      guardrail: { metric: 'failure-rate', baseline: 0.1, current: 0.2, regressed: true },
    })
    const rendered = renderTree(
      module.HypothesesView?.({
        report: { ...fixtureReport(), hypotheses: [guarded] },
        t: translate,
      }),
    )
    const text = childText(rendered)
    expect(text).toContain('hypothesis.guardrail')
    expect(text).toContain('hypothesis.metric.failureRate')
    expect(text).toContain('hypothesis.regressedBlock')
    expect(text).toContain('hypothesis.regressed')
    expect(text).not.toContain('hypothesis.status.supported')
    expect(
      nodesOf(rendered, 'p', (element) =>
        String(element.props.className ?? '').includes('dsh-obs-err'),
      ).length,
    ).toBeGreaterThan(0)
  })

  it('states an empty hypotheses tab', () => {
    const { module } = loadBundle()
    const rendered = renderTree(module.HypothesesView?.({ report: fixtureReport(), t: translate }))
    expect(childText(rendered)).toContain('hypothesis.empty')
  })

  it('renders no fixture text on any sub-view and keeps status words visible', () => {
    loadBundle()
    const render = statefulPanel()
    const base = panelProps(richReport())
    const scanned = richReport()
    expect(JSON.stringify(scanned)).not.toContain(SECRET)
    let tree = render(base)
    // The default Plugins tab writes each status as a word.
    expect(childText(tree)).toContain('status.silent')
    expect(JSON.stringify(tree)).not.toContain(SECRET)
    const tab = (label: string): Element | undefined =>
      nodesOf(
        tree,
        'button',
        (element) => element.props.role === 'tab' && childText(element) === label,
      )[0]
    const menuItem = (label: string): Element | undefined =>
      elements(tree).find((element) => element.type === 'button' && childText(element) === label)
    ;(tab('tab.errors')?.props.onClick as (() => void) | undefined)?.()
    tree = render(base)
    expect(childText(tree)).not.toContain(SECRET)
    expect(JSON.stringify(tree)).not.toContain(SECRET)
    ;(menuItem('tab.overview')?.props.onClick as (() => void) | undefined)?.()
    tree = render(base)
    expect(childText(tree)).toContain('scorecard.insufficient')
    expect(JSON.stringify(tree)).not.toContain(SECRET)
    ;(menuItem('tab.tasks')?.props.onClick as (() => void) | undefined)?.()
    tree = render(base)
    const rowButton = nodesOf(nodesOf(tree, 'tbody')[0], 'button')[0]
    ;(rowButton?.props.onClick as (() => void) | undefined)?.()
    tree = render(base)
    expect(childText(tree)).toContain('tasks.detail')
    expect(childText(tree)).not.toContain(SECRET)
    expect(JSON.stringify(tree)).not.toContain(SECRET)
    ;(menuItem('tab.hypotheses')?.props.onClick as (() => void) | undefined)?.()
    tree = render(base)
    expect(childText(tree)).toContain('hypothesis.title')
    expect(JSON.stringify(tree)).not.toContain(SECRET)
  })

  it('keeps two columns above 900px, one below, and uses theme tokens only', () => {
    const { module } = loadBundle()
    const rendered = renderTree(module.ObservabilityPanel?.(panelProps(fixtureReport())))
    const css = childText(nodesOf(rendered, 'style')[0])
    expect(css).toContain('@media (min-width: 901px)')
    expect(css).toContain('columns: 2')
    expect(css).toContain('columns: 1')
    for (const token of [
      '--dsw-alias-label-primary',
      '--dsw-alias-label-secondary',
      '--dsw-alias-border-l2',
      '--dsw-alias-state-success-primary',
      '--dsw-alias-state-error-primary',
      '--dsw-focus-ring-color',
    ]) {
      expect(css).toContain(`var(${token}`)
    }
    expect(css).not.toMatch(/#[0-9a-f]{3,8}\b/i)
  })
})

describe('attention findings', () => {
  const FINDING = {
    id: 'serial-long-run',
    severity: 'attention' as const,
    title: 'A long run carried the work on one stream',
    evidence:
      '1 long episode ran with a parallel width of at most one; the longest (session-1#1) recorded 41 steps, 21 active minutes, and a width of 0.',
    episodeIds: ['session-1#1'],
    nextAction:
      'Name two to four independent streams and their files, or record why the work must stay serial.',
  }

  it('renders the title, evidence, and next action of a finding', () => {
    const { module } = loadBundle()
    const rendered = renderTree(module.FindingsStrip?.({ findings: [FINDING], t: translate }))
    const text = childText(rendered)
    expect(text).toContain(FINDING.title)
    expect(text).toContain('41 steps')
    expect(text).toContain(FINDING.nextAction)
    expect(text).not.toContain('SECRET-TOKEN-123')
    expect(nodesOf(rendered, 'section')).toHaveLength(1)
  })

  it('renders nothing when there is no finding', () => {
    const { module } = loadBundle()
    expect(renderTree(module.FindingsStrip?.({ findings: [], t: translate }))).toBeNull()
  })

  it('shows the attention strip above the Overview tiles', () => {
    const { module } = loadBundle()
    const report = { ...richReport(), findings: [FINDING] }
    const rendered = renderTree(module.OverviewView?.(panelProps(report)))
    const text = childText(rendered)
    expect(text).toContain(FINDING.title)
    // Rendered text order: the finding precedes the quality tile.
    expect(text.indexOf(FINDING.title)).toBeGreaterThanOrEqual(0)
    expect(text.indexOf(FINDING.title)).toBeLessThan(text.indexOf('tile.quality'))
  })
})

describe('overview details', () => {
  it('shows the previous window beside the current metrics, with both samples', () => {
    const { module } = loadBundle()
    const base = richReport()
    const baseline = {
      kind: 'previous equal window' as const,
      from: 0,
      to: 1,
      episodes: 7,
      quality: { ...base.quality, verifiedShare: 0.4 },
      cost: { ...base.cost, tokensPerEpisode: { p50: 50, p90: 60, n: 7 } },
      speed: { ...base.speed, activeMinutes: { p50: 2, p90: 3, n: 7 } },
      autonomy: { ...base.autonomy, stepsPerHumanMessage: { p50: 1.5, p90: 2, n: 7 } },
      subagents: base.subagents,
      metrics: {},
    }
    const text = childText(
      renderTree(module.BaselineStrip?.({ report: { ...base, baseline }, t: translate })),
    )
    expect(text).toContain('baseline.previousWindow')
    expect(text).toContain('baseline.association')
    expect(text).toContain('baseline.n')
    expect(text).toContain('7')
    expect(text).toContain('scorecard.insufficientNote')
    expect(text).toContain('baseline.delta')
    expect(text).toContain('40%')
    expect(text).toContain('50')
    const absent = childText(
      renderTree(
        module.BaselineStrip?.({ report: { ...base, baseline: undefined }, t: translate }),
      ),
    )
    expect(absent).toContain('baseline.none')
  })

  it('shows the cache hit ratio and context per step on the cost tile', () => {
    const { module } = loadBundle()
    const base = richReport()
    const report = {
      ...base,
      cost: { ...base.cost, cacheHitRatio: 0.25, contextPerStep: 424242 },
    }
    const text = childText(renderTree(module.OutcomeTiles?.({ report, t: translate })))
    expect(text).toContain('tile.cacheHit')
    expect(text).toContain('25%')
    expect(text).toContain('tile.contextPerStep')
    expect(text).toContain('424242')
  })

  it('uses the configured episode minimum for the sufficiency verdict', () => {
    const { module } = loadBundle()
    const base = richReport()
    const complete = {
      ...base,
      minEpisodes: 5,
      quality: { ...base.quality, episodes: 12 },
      dataQuality: {
        ...base.dataQuality,
        steps: 2,
        stepsWithUsage: 2,
        messages: 2,
        messagesWithUsage: 2,
        unlinkedChildren: 0,
        unmappedClosers: 0,
      },
    }
    expect(module.sufficiency?.(complete)).toBe('sufficient')
    expect(module.sufficiency?.({ ...complete, minEpisodes: 20 })).toBe('insufficient')
    // A silent plugin whose declared eligibility matched no episode is not sufficient.
    const silentRow = {
      id: 'quiet',
      label: 'Quiet plugin',
      kind: 'signal' as const,
      group: 'plugin' as const,
      status: 'silent' as const,
      note: 'No traces in this period.',
      eligibilityDeclared: true,
      traces: 0,
      errors: 0,
      unrecoveredErrors: 0,
      counts: [],
      tools: [],
      details: [],
    }
    const emptyEligibility = {
      ...complete,
      rows: [...complete.rows, silentRow],
      scorecards: [scorecardFixture({ rowId: 'quiet', label: 'Quiet plugin', eligible: 0 })],
    }
    expect(module.sufficiency?.(emptyEligibility)).toBe('insufficient')
    const banner = renderTree(
      module.DataSufficiency?.({ report: { ...complete, minEpisodes: 20 }, t: translate }),
    )
    expect(childText(banner)).toContain('20')
  })

  it('shows a percentile on the quality tile', () => {
    const { module } = loadBundle()
    const base = richReport()
    const report = {
      ...base,
      quality: { ...base.quality, stepsToCompletion: { p50: 3, p90: 9, n: 4 } },
    }
    const text = childText(renderTree(module.OutcomeTiles?.({ report, t: translate })))
    expect(text).toContain('3 unit.steps')
    expect(text).toContain('9 unit.steps')
    expect(text).toContain('tile.n 4 tile.completed')
    // An empty completed distribution reads unavailable, not zero.
    const empty = {
      ...report,
      quality: { ...base.quality, stepsToCompletion: { p50: 0, p90: 0, n: 0 } },
    }
    const emptyText = childText(renderTree(module.OutcomeTiles?.({ report: empty, t: translate })))
    expect(emptyText).toContain('tile.n 0 tile.completed')
    expect((emptyText.match(/—/g) ?? []).length).toBeGreaterThanOrEqual(2)
  })

  it('shows the through-cutoff cost and label on the cost tile', () => {
    const { module } = loadBundle()
    const base = richReport()
    const report = {
      ...base,
      cutoffLabel: 'through cutoff' as const,
      cost: {
        ...base.cost,
        cutoffLabel: 'through cutoff' as const,
        tokensPerEpisode: { p50: 111, p90: 222, n: 2 },
        fullTokensPerEpisode: { p50: 999, p90: 888, n: 2 },
      },
    }
    const text = childText(renderTree(module.OutcomeTiles?.({ report, t: translate })))
    expect(text).toContain('111')
    expect(text).toContain('222')
    expect(text).not.toContain('999')
    expect(text).toContain('cutoff.through')
  })

  it('keeps a silent plugin in the compact group, not as a scorecard', () => {
    const { module } = loadBundle()
    const base = richReport()
    const quiet = {
      id: 'quiet',
      label: 'Quiet plugin',
      kind: 'signal' as const,
      group: 'plugin' as const,
      status: 'silent' as const,
      note: 'No traces in this period.',
      eligibilityDeclared: false,
      traces: 0,
      errors: 0,
      unrecoveredErrors: 0,
      counts: [],
      tools: [],
      details: [],
    }
    const report = {
      ...base,
      rows: [...base.rows, quiet],
      scorecards: [
        scorecardFixture({ rowId: 'quiet', label: 'Quiet plugin', activation: 0, fired: 0 }),
      ],
    }
    const tree = renderTree(module.OverviewView?.(panelProps(report)))
    // One compact row only; the scorecard is not expanded beside it.
    expect((childText(tree).match(/Quiet plugin/g) ?? []).length).toBe(1)
    // The compact row keeps its eligibility context.
    expect(childText(tree)).toContain('0 scorecard.of 12 scorecard.eligible')
    const undeclared = {
      ...report,
      rows: [...base.rows, { ...quiet, id: 'unknown-eligibility', label: 'Undeclared plugin' }],
      scorecards: [
        scorecardFixture({
          rowId: 'quiet',
          label: 'Quiet plugin',
          activation: 0,
          fired: 0,
        }),
        scorecardFixture({
          rowId: 'unknown-eligibility',
          label: 'Undeclared plugin',
          eligibilityDeclared: false,
          activation: 0,
          fired: 0,
        }),
      ],
    }
    const undeclaredText = childText(renderTree(module.OverviewView?.(panelProps(undeclared))))
    expect(undeclaredText).toContain('scorecard.noEligibility')
  })
})

/** The process panel's bucket labels; the strip reads them in order. */
const PROCESS_LABELS = ['a', 'b', 'c', 'd']

/** Turn buckets carry no epoch bounds, so the strip keeps the even index layout. */
function turnBuckets(steps: readonly number[]): ProcessTimelineData['stepRate'] {
  return steps.map((value) => ({ from: 0, to: 0, steps: value }))
}

/** One process summary with stable sample sizes; override one field per test. */
function processSummaryFixture(overrides: Partial<ProcessSummary> = {}): ProcessSummary {
  return {
    episodes: 2,
    workers: 2,
    episodesWithWorker: 1,
    activations: 2,
    maxConcurrency: 2,
    timeToFirstWorker: { p50: MINUTE, p90: 3 * MINUTE, n: 1 },
    reflections: 2,
    stepsBetweenReflections: { p50: 12, p90: 20, n: 2 },
    reflectionsPerEpisode: 1,
    reflectionCoverage: 0.5,
    decompositionObserved: true,
    ...overrides,
  }
}

/** One process timeline; two workers overlap at the same instant. */
function processDataFixture(overrides: Partial<ProcessTimelineData> = {}): ProcessTimelineData {
  const from = NOW - 10 * MINUTE
  const to = NOW
  return {
    from,
    to,
    workers: [
      {
        sessionId: 'child-1',
        episodeId: 'session-1#1',
        from: from + MINUTE,
        to: from + 4 * MINUTE,
      },
      {
        sessionId: 'child-2',
        episodeId: 'session-1#1',
        from: from + 2 * MINUTE,
        to: from + 6 * MINUTE,
      },
    ],
    concurrency: [
      { time: from, active: 0 },
      { time: from + MINUTE, active: 1 },
      { time: from + 2 * MINUTE, active: 2 },
      { time: from + 4 * MINUTE, active: 1 },
      { time: from + 6 * MINUTE, active: 0 },
    ],
    decomposition: [{ time: from + MINUTE, episodeId: 'session-1#1', workers: 2 }],
    reflections: [
      { time: from + 5 * MINUTE, episodeId: 'session-1#1', outcome: 'done', stepsSince: 12 },
    ],
    stepRate: turnBuckets([1, 2, 0, 3]),
    summary: processSummaryFixture(),
    ...overrides,
  }
}

/** A window that holds no episode, so the panel shows its empty state. */
function emptyProcessFixture(): ProcessTimelineData {
  return processDataFixture({
    from: NOW - 5 * MINUTE,
    to: NOW - 5 * MINUTE,
    workers: [],
    concurrency: [],
    decomposition: [],
    reflections: [],
    stepRate: turnBuckets([0, 0, 0, 0]),
    summary: processSummaryFixture({
      episodes: 0,
      workers: 0,
      episodesWithWorker: 0,
      activations: 0,
      maxConcurrency: 0,
      timeToFirstWorker: { p50: 0, p90: 0, n: 0 },
      reflections: 0,
      stepsBetweenReflections: { p50: 0, p90: 0, n: 0 },
      reflectionsPerEpisode: 0,
      reflectionCoverage: 0,
      decompositionObserved: false,
    }),
  })
}

/** A report whose process section the process tests control. */
function processReport(overrides: Partial<ProcessTimelineData> = {}): Report {
  return {
    ...richReport(),
    bucketLabels: PROCESS_LABELS,
    process: processDataFixture(overrides),
  }
}

describe('process timeline and its Overview panel', () => {
  function comparisonFixture(overrides: Partial<ProcessComparison> = {}): ProcessComparison {
    return {
      basis: 'intervention date',
      interventionAt: NOW - 5 * MINUTE,
      before: {
        summary: processSummaryFixture({ episodes: 4, workers: 0, decompositionObserved: false }),
      },
      after: { summary: processSummaryFixture({ episodes: 6 }) },
      status: 'association',
      label: 'association, not proof',
      minEpisodes: 10,
      ...overrides,
    }
  }

  it('draws the concurrency step line, the markers, and the step-rate strip on one axis', () => {
    const { module } = loadBundle()
    const rendered = renderTree(
      module.ProcessTimeline?.({
        process: processDataFixture(),
        labels: PROCESS_LABELS,
        t: translate,
      }),
    )
    const svg = nodesOf(rendered, 'svg')[0]
    expect(svg?.props.role).toBe('img')
    expect(svg?.props['aria-label']).toBe('process.title')
    expect(svg?.props.preserveAspectRatio).toBeUndefined()
    expect(
      nodesOf(rendered, 'path', (element) => element.props.className === 'dsh-obs-process-line'),
    ).toHaveLength(1)
    const steps = nodesOf(
      rendered,
      'rect',
      (element) => element.props.className === 'dsh-obs-process-step',
    )
    expect(steps.map(childText)).toEqual([
      'a: 1 unit.steps',
      'b: 2 unit.steps',
      'c: 0 unit.steps',
      'd: 3 unit.steps',
    ])
    expect(
      nodesOf(rendered, 'text', (element) => element.props.className === 'dsh-obs-axis'),
    ).toHaveLength(3)
  })

  it('places step-rate buckets on the time scale so a step and a marker align', () => {
    const { module } = loadBundle()
    const day = 24 * 60 * MINUTE
    const windowFrom = new Date(2026, 9, 20, 0, 0, 0).getTime()
    const dayStart = (index: number): number => windowFrom + index * day
    // A week truncated at 00:30: the last bucket is half an hour, not a full day.
    const windowTo = dayStart(6) + 30 * MINUTE
    const buckets = Array.from({ length: 7 }, (_unused, index) => ({
      from: dayStart(index),
      to: index === 6 ? windowTo : dayStart(index + 1),
      steps: index === 6 ? 2 : index === 5 ? 1 : 0,
    }))
    const reflectionTime = dayStart(5) + 18 * 60 * MINUTE
    const process = processDataFixture({
      from: windowFrom,
      to: windowTo,
      reflections: [
        { time: reflectionTime, episodeId: 'session-1#1', outcome: 'done', stepsSince: 4 },
      ],
      stepRate: buckets,
    })
    const rendered = renderTree(
      module.ProcessTimeline?.({
        process,
        labels: ['0', '1', '2', '3', '4', '5', '6'],
        t: translate,
      }),
    )
    const axis = nodesOf(rendered, 'text', (element) => element.props.className === 'dsh-obs-axis')
    const axisFrom = Number(axis[0]?.props.x)
    const axisTo = Number(axis[axis.length - 1]?.props.x)
    const expectedX = (time: number): number =>
      axisFrom + ((time - windowFrom) / (windowTo - windowFrom)) * (axisTo - axisFrom)
    const bars = nodesOf(
      rendered,
      'rect',
      (element) => element.props.className === 'dsh-obs-process-step',
    )
    expect(bars).toHaveLength(7)
    // The bars carry the calendar bounds on the markers' own scale.
    expect(Number(bars[5]?.props.x)).toBeCloseTo(expectedX(dayStart(5)), 3)
    expect(Number(bars[6]?.props.x)).toBeCloseTo(expectedX(dayStart(6)), 3)
    expect(Number(bars[6]?.props.width)).toBeCloseTo(
      expectedX(windowTo) - expectedX(dayStart(6)) - 1,
      3,
    )
    // The truncated bucket is far narrower than an even index share.
    expect(Number(bars[6]?.props.width)).toBeLessThan((axisTo - axisFrom) / 7 / 2)
    // The 18:00 reflection falls inside its own step bucket, not an even band.
    const reflection = nodesOf(
      rendered,
      'line',
      (element) => element.props['data-tone'] === 'reflection',
    )[0]
    const markerX = Number(reflection?.props.x1)
    expect(markerX).toBeCloseTo(expectedX(reflectionTime), 3)
    expect(markerX).toBeGreaterThan(Number(bars[5]?.props.x))
    expect(markerX).toBeLessThan(Number(bars[5]?.props.x) + Number(bars[5]?.props.width))
  })

  it('reads two active workers at the same instant and marks the burst start once', () => {
    const { module } = loadBundle()
    const rendered = renderTree(
      module.ProcessPanel?.({
        process: processDataFixture(),
        labels: PROCESS_LABELS,
        t: translate,
      }),
    )
    const line = nodesOf(
      rendered,
      'path',
      (element) => element.props.className === 'dsh-obs-process-line',
    )[0]
    const levels = [...String(line?.props.d).matchAll(/V ([\d.]+)/g)].map((match) => match[1])
    // The step line reaches 0, 1, and 2 active workers.
    expect(new Set(levels).size).toBe(3)
    const markers = nodesOf(
      rendered,
      'line',
      (element) => element.props.className === 'dsh-obs-process-marker',
    )
    const decomposition = markers.filter((marker) => marker.props['data-tone'] === 'decomposition')
    expect(decomposition).toHaveLength(1)
    expect(childText(decomposition[0])).toContain('2 process.workers')
    expect(childText(decomposition[0])).toContain('session-1#1')
    const row = nodesOf(
      rendered,
      'tr',
      (element) => element.props['data-process-metric'] === 'maxConcurrency',
    )[0]
    expect(childText(row)).toBe('process.maxConcurrency2')
  })

  it('labels the concurrency chart with absolute worker counts', () => {
    const { module } = loadBundle()
    const from = NOW - 10 * MINUTE
    const spanning = (active: number): ProcessTimelineData =>
      processDataFixture({
        workers: Array.from({ length: active }, (_unused, index) => ({
          sessionId: `child-${String(index + 1)}`,
          episodeId: 'session-1#1',
          from,
          to: NOW,
        })),
        concurrency: [
          { time: from, active },
          { time: NOW, active: 0 },
        ],
        // No in-window decomposition marker: only the series' values differ.
        decomposition: [],
        reflections: [],
        summary: processSummaryFixture({ workers: active, maxConcurrency: active }),
      })
    const one = renderTree(
      module.ProcessTimeline?.({ process: spanning(1), labels: PROCESS_LABELS, t: translate }),
    )
    const two = renderTree(
      module.ProcessTimeline?.({ process: spanning(2), labels: PROCESS_LABELS, t: translate }),
    )
    const ticks = (tree: unknown): string[] =>
      nodesOf(tree, 'text', (element) =>
        String(element.props.className ?? '').includes('dsh-obs-process-tick'),
      ).map(childText)
    expect(ticks(one)).toEqual(['0', '1'])
    expect(ticks(two)).toEqual(['0', '1', '2'])
    const lineTitle = (tree: unknown): string =>
      childText(
        nodesOf(tree, 'path', (element) => element.props.className === 'dsh-obs-process-line')[0],
      )
    expect(lineTitle(one)).toContain('process.maxConcurrency 1')
    expect(lineTitle(two)).toContain('process.maxConcurrency 2')
    // The readable values differ with no decomposition marker on either chart.
    expect(
      nodesOf(one, 'line', (element) => element.props['data-tone'] === 'decomposition'),
    ).toHaveLength(0)
    expect(
      nodesOf(two, 'line', (element) => element.props['data-tone'] === 'decomposition'),
    ).toHaveLength(0)
  })

  it('places decomposition and reflection markers with times and counts only', () => {
    const { module } = loadBundle()
    const from = NOW - 10 * MINUTE
    const process = {
      ...processDataFixture(),
      decomposition: [
        { time: from + MINUTE, episodeId: 'session-1#1', workers: 2, message: SECRET },
      ],
      reflections: [
        {
          time: from + 5 * MINUTE,
          episodeId: 'session-1#1',
          outcome: 'done',
          stepsSince: 12,
          arguments: SECRET,
        },
      ],
    } as unknown as ProcessTimelineData
    const rendered = renderTree(
      module.ProcessTimeline?.({ process, labels: PROCESS_LABELS, t: translate }),
    )
    const titles = nodesOf(rendered, 'title').map(childText)
    const decomposition = titles.find((text) => text.includes('process.decomposition')) ?? ''
    expect(decomposition).toContain(new Date(from + MINUTE).toLocaleString())
    expect(decomposition).toContain('2 process.workers')
    expect(decomposition).toContain('session-1#1')
    const reflection = titles.find((text) => text.includes('process.reflection')) ?? ''
    expect(reflection).toContain(new Date(from + 5 * MINUTE).toLocaleString())
    expect(reflection).toContain('done')
    expect(reflection).toContain('12 process.stepsSince')
    expect(JSON.stringify(rendered)).not.toContain(SECRET)
  })

  it('summarizes a single worker with its counts, percentiles, and sample sizes', () => {
    const { module } = loadBundle()
    const from = NOW - 10 * MINUTE
    const process = processDataFixture({
      workers: [
        {
          sessionId: 'child-1',
          episodeId: 'session-1#1',
          from: from + MINUTE,
          to: from + 3 * MINUTE,
        },
      ],
      concurrency: [
        { time: from, active: 0 },
        { time: from + MINUTE, active: 1 },
        { time: from + 3 * MINUTE, active: 0 },
      ],
      decomposition: [{ time: from + MINUTE, episodeId: 'session-1#1', workers: 1 }],
      reflections: [],
      stepRate: turnBuckets([2, 0, 0, 0]),
      summary: processSummaryFixture({
        episodes: 1,
        workers: 1,
        episodesWithWorker: 1,
        activations: 1,
        maxConcurrency: 1,
        timeToFirstWorker: { p50: MINUTE, p90: MINUTE, n: 1 },
        reflections: 0,
        stepsBetweenReflections: { p50: 0, p90: 0, n: 0 },
        reflectionsPerEpisode: 0,
        reflectionCoverage: 0,
        decompositionObserved: true,
      }),
    })
    const rendered = renderTree(
      module.ProcessPanel?.({ process, labels: PROCESS_LABELS, t: translate }),
    )
    const row = (key: string): string =>
      childText(
        nodesOf(rendered, 'tr', (element) => element.props['data-process-metric'] === key)[0],
      )
    expect(row('workers')).toBe('process.workers1')
    expect(row('episodesWithWorker')).toBe('process.episodesWithWorker1')
    expect(row('activations')).toBe('process.activations1')
    expect(row('maxConcurrency')).toBe('process.maxConcurrency1')
    expect(row('timeToFirst')).toContain('p50 1.0 unit.minutes')
    expect(row('timeToFirst')).toContain('p90 1.0 unit.minutes')
    expect(row('timeToFirst')).toContain('n 1')
    expect(row('stepsBetween')).toContain('—')
    expect(row('reflectionCoverage')).toBe('process.reflectionCoverage0%')
    const text = childText(rendered)
    expect(text).toContain('process.value (1 process.episodes)')
    expect(text).not.toContain('process.noWorkers')
  })

  it('states that no worker was observed and never claims decomposition ran', () => {
    const { module } = loadBundle()
    const process = processDataFixture({
      workers: [],
      concurrency: [],
      decomposition: [],
      reflections: [],
      stepRate: turnBuckets([3, 2, 1, 0]),
      summary: processSummaryFixture({
        episodes: 3,
        workers: 0,
        episodesWithWorker: 0,
        activations: 0,
        maxConcurrency: 0,
        timeToFirstWorker: { p50: 0, p90: 0, n: 0 },
        reflections: 0,
        stepsBetweenReflections: { p50: 0, p90: 0, n: 0 },
        reflectionsPerEpisode: 0,
        reflectionCoverage: 0,
        decompositionObserved: false,
      }),
    })
    const rendered = renderTree(
      module.ProcessPanel?.({ process, labels: PROCESS_LABELS, t: translate }),
    )
    const text = childText(rendered)
    expect(text).toContain('process.noWorkers')
    expect(text).toContain('process.noDecomposition')
    expect(
      nodesOf(rendered, 'line', (element) => element.props.className === 'dsh-obs-process-marker'),
    ).toHaveLength(0)
    expect(
      nodesOf(rendered, 'path', (element) => element.props.className === 'dsh-obs-process-line'),
    ).toHaveLength(0)
    const row = nodesOf(
      rendered,
      'tr',
      (element) => element.props['data-process-metric'] === 'workers',
    )[0]
    expect(childText(row)).toBe('process.workers0')
    expect(text).not.toContain('improvement')
  })

  it('renders the empty state and no marker when the window holds no episode', () => {
    const { module } = loadBundle()
    const rendered = renderTree(
      module.ProcessPanel?.({ process: emptyProcessFixture(), labels: [], t: translate }),
    )
    const text = childText(rendered)
    expect(text).toContain('process.empty')
    expect(nodesOf(rendered, 'svg')).toHaveLength(0)
    expect(nodesOf(rendered, 'line')).toHaveLength(0)
    expect(nodesOf(rendered, 'rect')).toHaveLength(0)
    expect(nodesOf(rendered, 'table')).toHaveLength(0)
  })

  it('reads an insufficient comparison instead of an improvement', () => {
    const { module } = loadBundle()
    const comparison = comparisonFixture({
      before: { summary: processSummaryFixture({ episodes: 3 }) },
      after: { summary: processSummaryFixture({ episodes: 4 }) },
      status: 'insufficient',
      label: 'insufficient data',
      minEpisodes: 10,
    })
    const rendered = renderTree(
      module.ProcessPanel?.({
        process: processDataFixture({ comparison }),
        labels: PROCESS_LABELS,
        t: translate,
      }),
    )
    const text = childText(rendered)
    expect(text).toContain('insufficient data')
    expect(text).toContain('process.after (4 process.episodes)')
    expect(text).toContain('process.before (3 process.episodes)')
    expect(nodesOf(rendered, 'table')[0]?.props['data-insufficient']).toBe('true')
    const status = nodesOf(
      rendered,
      'p',
      (element) => element.props['data-process-status'] !== undefined,
    )[0]
    expect(status?.props['data-process-status']).toBe('insufficient')
    expect(text).toContain(
      `process.interventionAt: ${new Date(NOW - 5 * MINUTE).toLocaleDateString()}`,
    )
    expect(text).not.toContain('improvement')
  })

  it('renders the process panel beside the activity chart and prints the date', () => {
    const { module } = loadBundle()
    const report = processReport({ comparison: comparisonFixture() })
    const rendered = renderTree(module.OverviewView?.(panelProps(report)))
    const text = childText(rendered)
    expect(text).toContain('timeline.title')
    expect(text).toContain('process.title')
    expect(text.indexOf('timeline.title')).toBeLessThan(text.indexOf('process.title'))
    expect(text).toContain('process.interventionAt')
    expect(text).toContain(new Date(NOW - 5 * MINUTE).toLocaleDateString())
    expect(text).toContain('process.after (6 process.episodes)')
    expect(text).toContain('process.before (4 process.episodes)')
    // The strip is labelled from the report's own buckets.
    expect(text).toContain('a: 1 unit.steps')
    // Existing Overview pieces are unchanged.
    expect(text).toContain('tokens.title')
    expect(text).toContain('scorecards.title')
    expect(text).toContain('section.silent')
  })

  it('renders the process empty state in the Overview', () => {
    const { module } = loadBundle()
    const report = processReport({ ...emptyProcessFixture() })
    const text = childText(renderTree(module.OverviewView?.(panelProps(report))))
    expect(text).toContain('process.empty')
    expect(text).toContain('timeline.title')
    expect(text).toContain('tokens.title')
    expect(text).toContain('scorecards.title')
  })

  it('prints the configured intervention date in the empty state', () => {
    const { module } = loadBundle()
    const report = processReport({
      ...emptyProcessFixture(),
      comparison: comparisonFixture(),
    })
    const rendered = renderTree(module.OverviewView?.(panelProps(report)))
    const text = childText(rendered)
    expect(text).toContain('process.empty')
    expect(text).toContain(
      `process.interventionAt: ${new Date(NOW - 5 * MINUTE).toLocaleDateString()}`,
    )
    expect(
      nodesOf(rendered, 'p', (element) => element.props['data-process-intervention'] === 'true'),
    ).toHaveLength(1)
  })
})

describe('checkpoint plan rendering', () => {
  /** Three checkpoints: one parallel plan, one blocked lane, one unresolved remedy. */
  function planReport(): Report {
    const checkpoint = (callId: string, at: number, plan: Record<string, unknown>): SessionEvent =>
      event(
        'tool/call',
        { turn: 1, step: 1, callId, name: 'work_checkpoint', arguments: JSON.stringify(plan) },
        at,
      )
    const records = extractRecords('session-1', [
      event(
        'user/message',
        { role: 'user', content: [], source: { kind: 'user' } },
        NOW - 12 * MINUTE,
      ),
      event('turn/start', { turn: 1 }, NOW - 12 * MINUTE),
      checkpoint('cp1', NOW - 10 * MINUTE, {
        outcome: 'continue',
        verified: [],
        lanes: [
          { id: 'a', owner: `lead-${SECRET}`, scope: [`./${SECRET}/src`], state: 'running' },
          { id: 'b', owner: `worker-${SECRET}`, scope: [`${SECRET}/docs`], state: 'running' },
        ],
        bottleneck: {
          id: 'n',
          owner: `lead-${SECRET}`,
          action: 'worker_start',
          blockingLanes: ['b'],
        },
        next: `keep ${SECRET}`,
      }),
      event(
        'tool/call',
        { turn: 1, step: 1, callId: 'w1', name: 'subagent', arguments: '{}' },
        NOW - 9 * MINUTE,
      ),
      event(
        'tool/result',
        {
          turn: 1,
          step: 1,
          message: {
            role: 'tool',
            content: [],
            source: { kind: 'tool', callId: 'w1' },
            isError: false,
          },
        },
        NOW - 8 * MINUTE,
      ),
      checkpoint('cp2', NOW - 6 * MINUTE, {
        outcome: 'continue',
        verified: [],
        lanes: [
          { id: 'a', owner: `lead-${SECRET}`, scope: [`${SECRET}/src`], state: 'running' },
          { id: 'b', owner: `worker-${SECRET}`, scope: [`${SECRET}/docs`], state: 'blocked' },
        ],
        bottleneck: {
          id: 'n',
          owner: `worker-${SECRET}`,
          action: 'lead_action',
          blockingLanes: ['b'],
          targets: [`${SECRET}/target.ts`],
        },
        next: `edit ${SECRET}`,
      }),
      checkpoint('cp3', NOW - 4 * MINUTE, {
        outcome: 'done',
        verified: [`checked ${SECRET}`],
        lanes: [{ id: 'a', owner: `lead-${SECRET}`, scope: [`${SECRET}/src`], state: 'done' }],
        next: `done ${SECRET}`,
      }),
      event('turn/end', { turn: 1, reason: { kind: 'completed' } }, NOW - 3 * MINUTE),
    ])
    return buildReport({
      range: 'day',
      now: NOW,
      records,
      configured: [],
      registry: new Set(),
    })
  }

  it('renders the four plan counters with exact values on the Overview', () => {
    const { module } = loadSourceBundle()
    const report = planReport()
    expect(report.plan?.parallelShare).toBeCloseTo(1 / 3)
    expect(JSON.stringify(report)).not.toContain(SECRET)
    const text = childText(renderTree(module.OverviewView?.(panelProps(report))))
    expect(text).toContain('plan.title')
    expect(text).toContain('plan.parallelShare')
    expect(text).toContain('1/3 (33%)')
    expect(text).toContain('1/5 (20%)')
    expect(text).toContain('1/2 (50%)')
    expect(text).toContain('0, 1, 0')
    expect(text).not.toContain(SECRET)
  })

  it('reads not applicable when the window holds no checkpoint', () => {
    const { module } = loadSourceBundle()
    const report = fixtureReport()
    expect(report.plan).toBeUndefined()
    const text = childText(renderTree(module.PlanPanel?.({ report, t: translate })))
    expect(text).toContain('plan.title')
    expect(text).toContain('plan.notApplicable')
    expect(text).not.toContain('%')
  })
})

describe('review regressions', () => {
  it('registers the tab and health labels in the English dictionary', () => {
    const { module } = loadBundle()
    expect(module.EN?.['tab.errors']).toBe('Errors')
    expect(module.EN?.['health.failure']).toBe('failure')
    expect(module.EN?.['health.failures']).toBe('failures')
    const registered = (key: string): string => module.EN?.[key] ?? key
    const tree = renderTree(
      module.ObservabilityPanel?.(panelProps(fixtureReport(), { t: registered })),
    )
    expect(childText(tree)).toContain('Plugins')
    expect(childText(tree)).toContain('Errors')
    expect(childText(tree)).not.toContain('tab.plugins')
    expect(childText(tree)).not.toContain('tab.errors')
  })

  it('keeps the verdict calm for a recovered unowned failure', () => {
    const { module } = loadBundle()
    const report = windowReport({
      events: [
        event(
          'tool/call',
          { turn: 1, step: 1, callId: 'u1', name: 'edit', arguments: '{}' },
          NOW - 3 * MINUTE,
        ),
        event(
          'tool/result',
          {
            turn: 1,
            step: 1,
            message: {
              role: 'tool',
              id: 'mu',
              content: [],
              source: { kind: 'tool', callId: 'u1' },
              toolCallId: 'u1',
              isError: true,
            },
            error: { name: 'ToolError', code: 'E_U' },
          },
          NOW - 2 * MINUTE,
        ),
        event('turn/end', { turn: 1, reason: { kind: 'completed' } }, NOW - MINUTE),
      ],
    })
    expect(report.failureGroupTotals.unownedEvents).toBe(1)
    expect(report.failureGroupTotals.unownedUnrecoveredEvents).toBe(0)
    const rendered = renderTree(
      module.PluginsVerdict?.({ report, t: translate, onOpenErrors: () => {} }),
    )
    expect(rendered && (rendered as Element).props['data-tone']).toBe('ok')
    expect(childText(rendered)).toContain('plugins.verdict.calm')
    expect(childText(rendered)).not.toContain('plugins.verdict.unowned')
  })

  it('treats a not-mounted guidance contribution as attention', () => {
    const { module } = loadBundle()
    const report = windowReport({
      rows: [
        {
          id: 'ponytail',
          label: 'Ponytail',
          kind: 'guidance',
          mounted: { section: 'ponytail' },
        },
      ],
      readiness: { skillsComplete: true, sections: new Set() },
      installed: installedPlugins('ponytail'),
    })
    const rendered = renderTree(
      module.PluginsVerdict?.({ report, t: translate, onOpenErrors: () => {} }),
    )
    expect(rendered && (rendered as Element).props['data-tone']).toBe('attention')
    expect(childText(rendered)).toContain('plugins.verdict.notMounted')
  })

  it('keeps a not-loaded row with an unrecovered error in the error sentence', () => {
    const { module } = loadBundle()
    const base = fixtureReport()
    const writes = base.plugins.find((row) => row.id === 'writes')
    expect(writes).toBeDefined()
    if (writes === undefined) return
    const report: Report = {
      ...base,
      plugins: [{ ...writes, status: 'not loaded', errors: 1, unrecoveredErrors: 1 }],
      failureGroupTotals: {
        ...base.failureGroupTotals,
        ownedEvents: 1,
        ownedSessions: 1,
      },
    }
    const rendered = renderTree(
      module.PluginsVerdict?.({ report, t: translate, onOpenErrors: () => {} }),
    )
    expect(rendered && (rendered as Element).props['data-tone']).toBe('attention')
    const text = childText(rendered)
    expect(text).toContain('plugins.verdict.pluginHasErrors')
    expect(text).toContain('plugins.verdict.error')
    expect(text).not.toContain('plugins.verdict.noPluginErrors')
  })

  it('never calls a turn cut an unowned error', () => {
    const { module } = loadBundle()
    const report = cutOnlyReport()
    expect(report.failureGroupTotals.unownedEvents).toBe(0)
    const rendered = renderTree(
      module.PluginsVerdict?.({ report, t: translate, onOpenErrors: () => {} }),
    )
    expect(rendered && (rendered as Element).props['data-tone']).toBe('ok')
    expect(childText(rendered)).not.toContain('plugins.verdict.unowned')
  })

  it('shows known installed counts only when the installed list is available', () => {
    const { module } = loadBundle()
    const unavailable = childText(
      renderTree(module.WindowLine?.({ report: unavailableReport(), t: translate })),
    )
    expect(unavailable).not.toContain('window.observedOf')
    expect(unavailable).toContain('window.observed')

    const emptyInstalled = windowReport({
      events: [
        event(
          'tool/call',
          { turn: 1, step: 1, callId: 'w1', name: 'delegate', arguments: '{}' },
          NOW - MINUTE,
        ),
      ],
      rows: [
        { id: 'delegation', label: 'Delegation', kind: 'signal', match: [{ tool: 'delegate' }] },
      ],
      registry: ['delegate'],
      installed: installedPlugins(),
    })
    expect(emptyInstalled.pluginListStatus).toBe('available')
    const available = childText(
      renderTree(module.WindowLine?.({ report: emptyInstalled, t: translate })),
    )
    expect(available).toContain('1 window.observedOf 0 window.installed')
  })

  it('shows the empty range only on the primary tabs, never on More panels', () => {
    const render = statefulPanel()
    const zero = windowReport({
      rows: [
        { id: 'delegation', label: 'Delegation', kind: 'signal', match: [{ tool: 'delegate' }] },
      ],
      registry: ['delegate'],
      installed: installedPlugins('delegation'),
    })
    expect(zero.totals.sessions).toBe(0)
    let tree = render(panelProps(zero))
    expect(childText(tree)).toContain('state.empty')
    const dashboard = elements(tree).find(
      (element) => element.type === 'button' && childText(element) === 'tab.overview',
    )
    ;(dashboard?.props.onClick as (() => void) | undefined)?.()
    tree = render(panelProps(zero))
    // The More panels still render over an empty window.
    expect(childText(tree)).toContain('verdict.insufficient')
    expect(childText(tree)).not.toContain('state.empty')
  })

  it('counts a plugin session once across its groups', () => {
    const { module } = loadBundle()
    const report = errorCardReport()
    const row = report.plugins.find((entry) => entry.id === 'writes')
    expect(row).toMatchObject({ errors: 2, sessions: 1, groups: 2 })
    if (row === undefined) return
    const rendered = renderTree(
      module.PluginDetail?.({
        row,
        report,
        t: translate,
        now: NOW,
        actions: {},
        onOpenErrors: () => {},
      }),
    )
    const text = childText(rendered)
    expect(text).toContain('2 plugins.group.events plugins.detail.in 1 plugins.group.session')
    expect(text).not.toContain('2 plugins.group.sessions')
  })

  it('states the group cap and keeps a capped plugin selectable in Errors', () => {
    const { module } = loadBundle()
    const base = fixtureReport()
    const writes = base.plugins.find((row) => row.id === 'writes')
    if (writes === undefined) return
    const report: Report = {
      ...base,
      failureGroups: [],
      plugins: [{ ...writes, errors: 5, groups: 120, sessions: 2 }],
      failureGroupTotals: {
        ...base.failureGroupTotals,
        groups: 120,
        ownedEvents: 5,
        ownedSessions: 2,
      },
    }
    const detail = renderTree(
      module.PluginDetail?.({
        row: report.plugins[0],
        report,
        t: translate,
        now: NOW,
        actions: {},
        onOpenErrors: () => {},
      }),
    )
    expect(childText(detail)).toContain('plugins.detail.groupsCapped')
    expect(childText(detail)).toContain('5 plugins.group.events')
    const errors = renderTree(
      module.ErrorsView?.({
        report,
        t: translate,
        now: NOW,
        pluginFilter: 'writes',
        onPluginFilter: () => {},
        actions: {},
        onOpenPlugins: () => {},
      }),
    )
    const options = elements(errors).filter((element) => element.type === 'option')
    expect(options.some((option) => option.props.value === 'writes')).toBe(true)
    expect(childText(errors)).toContain('errors.empty')
  })

  it('keeps not-installed rows in their group and words not instrumented', () => {
    const { module } = loadBundle()
    const report = windowReport({
      events: [
        event(
          'tool/call',
          { turn: 1, step: 1, callId: 'd1', name: 'delegate', arguments: '{}' },
          NOW - MINUTE,
        ),
      ],
      rows: [
        { id: 'delegation', label: 'Delegation', kind: 'signal', match: [{ tool: 'delegate' }] },
        { id: 'ponytail', label: 'Ponytail', kind: 'guidance' },
      ],
      registry: ['delegate'],
      installed: installedPlugins('telegram'),
    })
    const rendered = renderTree(
      module.PluginsView?.({
        report,
        t: translate,
        now: NOW,
        onOpenErrors: () => {},
        actions: {},
      }),
    )
    const text = childText(rendered)
    expect(text).toContain('status.notInstalled')
    expect(module.EN?.['plugins.notInstrumented.title']).toBe('Installed, no signal row')
    expect(text).toContain('plugins.notInstrumented.title')
    expect(text).toContain('status.notInstrumented')
    expect(text).toContain('Ponytail · status.guidance · status.notInstalled')
  })

  it('groups silent signals after the observed table with their triggers', () => {
    const { module } = loadBundle()
    const report = windowReport({
      events: [
        event(
          'tool/call',
          { turn: 1, step: 1, callId: 'd1', name: 'delegate', arguments: '{}' },
          NOW - MINUTE,
        ),
      ],
      rows: [
        { id: 'delegation', label: 'Delegation', kind: 'signal', match: [{ tool: 'delegate' }] },
        {
          id: 'quiet-one',
          label: 'Quiet one',
          kind: 'signal',
          trigger: 'the first trigger fires',
          match: [{ tool: 'quiet-one' }],
        },
        {
          id: 'quiet-two',
          label: 'Quiet two',
          kind: 'signal',
          trigger: 'the second trigger fires',
          match: [{ tool: 'quiet-two' }],
        },
      ],
      registry: ['delegate', 'quiet-one', 'quiet-two'],
      installed: installedPlugins('delegation', 'quiet-one', 'quiet-two'),
    })
    const rendered = renderTree(
      module.PluginsView?.({
        report,
        t: translate,
        now: NOW,
        onOpenErrors: () => {},
        actions: {},
      }),
    )
    const silent = nodesOf(rendered, 'details', (element) =>
      String(element.props.className ?? '').includes('dsh-obs-silent-group'),
    )
    expect(silent).toHaveLength(1)
    const text = childText(silent[0])
    expect(text).toContain('plugins.silent.title · 2')
    expect(text).toContain('the first trigger fires')
    expect(text).toContain('the second trigger fires')
    // The observed row stays in the table, the silent ones do not.
    expect(childText(rendered)).toContain('plugins.column.plugin')
  })

  it('names command predicates in the observed-through line', () => {
    const { module } = loadBundle()
    const base = fixtureReport()
    const writes = base.plugins.find((row) => row.id === 'writes')
    if (writes === undefined) return
    const rendered = renderTree(
      module.PluginDetail?.({
        row: { ...writes, tools: ['admin-shortcut', 'admin-restart'] },
        report: base,
        t: translate,
        now: NOW,
        actions: {},
        onOpenErrors: () => {},
      }),
    )
    expect(childText(rendered)).toContain('admin-shortcut, admin-restart')
  })

  it('keeps one primary tab in the Tab order while More is open', () => {
    const render = statefulPanel()
    const base = panelProps(fixtureReport())
    let tree = render(base)
    const dashboard = elements(tree).find(
      (element) => element.type === 'button' && childText(element) === 'tab.overview',
    )
    ;(dashboard?.props.onClick as (() => void) | undefined)?.()
    tree = render(base)
    const tabs = nodesOf(tree, 'button', (element) => element.props.role === 'tab')
    expect(tabs.filter((tab) => tab.props.tabIndex === 0)).toHaveLength(1)
    expect(tabs.every((tab) => tab.props['aria-selected'] === false)).toBe(true)
  })

  it('moves focus to the Errors tab when the failure count opens the inbox', () => {
    const { module } = loadBundle()
    const focused: string[] = []
    const globalDoc = globalThis as { document?: unknown }
    const original = globalDoc.document
    globalDoc.document = {
      getElementById: (id: string) => {
        focused.push(id)
        return { focus: () => {} }
      },
    }
    try {
      const render = statefulPanel()
      let tree = render(panelProps(detailReport()))
      const errorButton = elements(tree).find(
        (element) =>
          element.type === 'button' &&
          String(element.props.className ?? '').includes('dsh-obs-err') &&
          childText(element) === '1',
      )
      ;(errorButton?.props.onClick as (() => void) | undefined)?.()
      tree = render(panelProps(detailReport()))
      expect(focused).toContain('dsh-obs-tab-errors')
    } finally {
      if (original === undefined) delete globalDoc.document
      else globalDoc.document = original
    }
    expect(module.EN?.['tab.errors']).toBe('Errors')
  })

  it('draws a visible focus ring for the search field', () => {
    const render = statefulPanel()
    const tree = render(panelProps(fixtureReport()))
    const css = childText(nodesOf(tree, 'style')[0])
    expect(css).toContain('.dsh-obs-search:focus-within')
    expect(css).toContain('.dsh-obs-fchip[aria-pressed="true"]')
  })

  it('offers the All range and filters by Silent, Not loaded, and All', () => {
    const { module } = loadBundle()
    const selector = renderTree(
      module.RangeSelector?.({ range: 'all', t: translate, onRange: () => {} }),
    )
    const all = elements(selector).find(
      (element) => element.type === 'button' && childText(element) === 'range.all',
    )
    expect(all?.props['aria-pressed']).toBe(true)

    const props = {
      report: fixtureReport(),
      t: translate,
      now: NOW,
      onOpenErrors: () => {},
      actions: {},
    }
    const render = statefulComponent('PluginsView')
    let tree = render(props)
    const chip = (label: string): Element | undefined =>
      elements(tree).find(
        (element) =>
          element.type === 'button' &&
          String(element.props.className ?? '') === 'dsh-obs-fchip' &&
          childText(element).startsWith(label),
      )
    ;(chip('plugins.filter.silent')?.props.onClick as (() => void) | undefined)?.()
    tree = render(props)
    expect(chip('plugins.filter.silent')?.props['aria-pressed']).toBe(true)
    expect(childText(tree)).toContain('Silent plugin')
    ;(chip('plugins.filter.notLoaded')?.props.onClick as (() => void) | undefined)?.()
    tree = render(props)
    expect(childText(tree)).toContain('Missing plugin')
    expect(childText(tree)).not.toContain('Silent plugin')
    ;(chip('plugins.filter.all')?.props.onClick as (() => void) | undefined)?.()
    tree = render(props)
    expect(childText(tree)).toContain('Delegation')
  })

  it('adds a Recovered column to the exception table', () => {
    const { module } = loadBundle()
    const base = fixtureReport()
    const partial = failureGroup({
      events: 2,
      sessions: 1,
      recovered: 1,
      recent: [NOW - 2 * MINUTE, NOW - MINUTE],
      latest: occurrence({ time: NOW - MINUTE }),
    })
    const report: Report = {
      ...base,
      failureGroups: [partial],
      failureGroupTotals: { ...base.failureGroupTotals, groups: 1, fullyRecovered: 0 },
    }
    const rendered = renderTree(
      module.ErrorsView?.({
        report,
        t: translate,
        now: NOW,
        onPluginFilter: () => {},
        actions: {},
        onOpenPlugins: () => {},
      }),
    )
    const text = childText(rendered)
    expect(text).toContain('errors.column.recovered')
    expect(text).toContain('1 / 2')
  })

  it('draws the occurrence strip in two buckets for two occurrences', () => {
    const { module } = loadBundle()
    const group = failureGroup({
      firstSeen: NOW - 10 * MINUTE,
      lastSeen: NOW,
      recent: [NOW - 10 * MINUTE, NOW],
    })
    const rendered = renderTree(module.OccurrenceStrip?.({ group, t: translate, now: NOW }))
    const bars = nodesOf(rendered, 'i')
    expect(bars).toHaveLength(module.OCCURRENCE_BUCKETS ?? 12)
    expect(bars.filter((bar) => Number(bar.props['data-count']) > 0).length).toBeGreaterThanOrEqual(
      2,
    )
  })

  it('shows first and last seen relative to now for a week-old group', () => {
    const { module } = loadBundle()
    const week = 7 * 86_400_000
    const group = failureGroup({
      firstSeen: NOW - week,
      lastSeen: NOW - week + 60_000,
      recent: [NOW - week],
      sessionList: [{ sessionId: 'session-old', events: 1, lastSeen: NOW - week + 60_000 }],
      latest: occurrence({ time: NOW - week, sessionId: 'session-old' }),
    })
    const text = childText(
      renderTree(module.ErrorsDetail?.({ group, t: translate, now: NOW, actions: {} })),
    )
    expect(text).toContain('errors.detail.lastSeen')
    expect(text).toContain('7time.day')
    expect(text).toContain('1 errors.detail.event · 6time.day')
  })

  it('activates each scope filter and returns to All', () => {
    const { module } = loadBundle()
    const report = failureReport()
    const expected = (scope: 'all' | 'plugin' | 'none'): number =>
      report.failureGroups.filter(
        (group) =>
          scope === 'all' ||
          (scope === 'plugin' ? group.ownerId !== undefined : group.ownerId === undefined),
      ).length
    const render = statefulComponent('ErrorsView')
    const props = {
      report,
      t: translate,
      now: NOW,
      onPluginFilter: () => {},
      actions: {},
      onOpenPlugins: () => {},
    }
    let tree = render(props)
    const rows = (): number =>
      nodesOf(tree, 'tr', (element) =>
        String(element.props.className ?? '').includes('dsh-obs-issue-row'),
      ).length
    expect(rows()).toBe(expected('all'))
    const scope = (label: string): Element | undefined =>
      elements(tree).find(
        (element) =>
          element.type === 'button' &&
          String(element.props.className ?? '') === 'dsh-obs-fchip' &&
          childText(element).startsWith(label),
      )
    ;(scope('errors.scope.plugin')?.props.onClick as (() => void) | undefined)?.()
    tree = render(props)
    expect(rows()).toBe(expected('plugin'))
    ;(scope('errors.scope.none')?.props.onClick as (() => void) | undefined)?.()
    tree = render(props)
    expect(rows()).toBe(expected('none'))
    ;(scope('errors.scope.all')?.props.onClick as (() => void) | undefined)?.()
    tree = render(props)
    expect(rows()).toBe(expected('all'))
    expect(module.EN?.['errors.scope.all']).toBe('All')
  })

  it('navigates through the shell: inspector, openView, workspace, and no services', () => {
    const inspect = vi.fn()
    const openView = vi.fn()
    const render = statefulPanel()
    let tree = render({ ...panelProps(detailReport()), inspectCall: inspect })
    const errorsTab = nodesOf(tree, 'button', (element) => element.props.role === 'tab')[1]
    ;(errorsTab?.props.onClick as (() => void) | undefined)?.()
    tree = render({ ...panelProps(detailReport()), inspectCall: inspect })
    const open = findButton(tree, 'detail.open')
    expect(open).toBeDefined()
    ;(open?.props.onClick as (() => void) | undefined)?.()
    expect(inspect).toHaveBeenCalledWith('d1')

    const renderOpenView = statefulPanel()
    let openViewTree = renderOpenView({ ...panelProps(detailReport()), openView })
    ;(
      nodesOf(openViewTree, 'button', (element) => element.props.role === 'tab')[1]?.props
        .onClick as (() => void) | undefined
    )?.()
    openViewTree = renderOpenView({ ...panelProps(detailReport()), openView })
    ;(findButton(openViewTree, 'detail.open')?.props.onClick as (() => void) | undefined)?.()
    expect(openView).toHaveBeenCalledWith('trajectory', 'd1')

    const openSession = vi.fn()
    const renderRemote = statefulPanel()
    const remote = singleFailureReport('other-session')
    let remoteTree = renderRemote({
      ...panelProps(remote),
      workspace: { openSession, startSession: () => {} },
    })
    ;(
      nodesOf(remoteTree, 'button', (element) => element.props.role === 'tab')[1]?.props.onClick as
        | (() => void)
        | undefined
    )?.()
    remoteTree = renderRemote({
      ...panelProps(remote),
      workspace: { openSession, startSession: () => {} },
    })
    ;(findButton(remoteTree, 'detail.openSession')?.props.onClick as (() => void) | undefined)?.()
    expect(openSession).toHaveBeenCalledWith('other-session')

    const renderDegraded = statefulPanel()
    let degradedTree = renderDegraded(panelProps(detailReport()))
    ;(
      nodesOf(degradedTree, 'button', (element) => element.props.role === 'tab')[1]?.props
        .onClick as (() => void) | undefined
    )?.()
    degradedTree = renderDegraded(panelProps(detailReport()))
    expect(childText(degradedTree)).toContain('detail.degraded')
  })

  it('keeps the responsive layout for 900 and 600 px', () => {
    const render = statefulPanel()
    const tree = render(panelProps(fixtureReport()))
    const css = childText(nodesOf(tree, 'style')[0])
    expect(css).toContain('@media (max-width: 1000px)')
    expect(css).toContain('grid-template-columns: 1fr')
    expect(css).toContain('@media (max-width: 600px)')
    expect(css).toContain('.dsh-obs-row .dsh-obs-num')
  })
})

/** One unrecovered tool failure in the given session. */
function singleFailureReport(sessionId: string): Report {
  return buildReport({
    range: 'session',
    now: NOW,
    records: extractRecords(sessionId, [
      event(
        'tool/call',
        { turn: 1, step: 1, callId: 'x1', name: 'edit', arguments: '{}' },
        NOW - 2 * MINUTE,
      ),
      event(
        'tool/result',
        {
          turn: 1,
          step: 1,
          message: {
            role: 'tool',
            id: 'mx',
            content: [],
            source: { kind: 'tool', callId: 'x1' },
            toolCallId: 'x1',
            isError: true,
          },
          error: { name: 'ToolError', code: 'E_X' },
        },
        NOW - MINUTE,
      ),
    ]),
    configured: [],
    registry: new Set(['edit']),
  })
}
