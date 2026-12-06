import type { ReactNode } from 'react'
import { useEffect, useState } from 'react'
import type {
  FailureEntry,
  FailureGroup,
  FailureSeverity,
  FailureTraceEvent,
} from '../host/report.js'

export type Translate = (key: string) => string

/** The two primary tab panels; a link to one names its target. */
export const PLUGINS_PANEL_ID = 'dsh-obs-panel-plugins'
export const ERRORS_PANEL_ID = 'dsh-obs-panel-errors'

export const SEVERITY_ORDER: readonly FailureSeverity[] = [
  'turn failure',
  'turn cut',
  'tool failure',
]

export const SEVERITY_KEYS: Record<FailureSeverity, string> = {
  'turn failure': 'severity.turnFailure',
  'turn cut': 'severity.turnCut',
  'tool failure': 'severity.toolFailure',
}

export const READINESS_KEYS: Record<string, string> = {
  mounted: 'readiness.mounted',
  'not mounted': 'readiness.notMounted',
  'readiness unknown': 'readiness.unknown',
}

/** The translated severity word a group without an error identity shows. */
export function severityLabel(severity: FailureSeverity, t: Translate): string {
  return t(SEVERITY_KEYS[severity])
}

/** Characters one fix-session draft may spend on the failure summary. */
export const MAX_FIX_PROMPT_CHARS = 1200

/** Failures one fix-session draft names before it states the omission. */
export const MAX_FIX_PROMPT_ENTRIES = 10

/** Characters one prompt entry may spend on its descriptive fields. */
export const MAX_FIX_ENTRY_CHARS = 300

export function formatTime(time: number): string {
  return new Date(time).toLocaleString()
}

/** The clock with milliseconds, as the recorded trace prints it. */
export function formatClock(time: number): string {
  const date = new Date(time)
  const two = (value: number): string => String(value).padStart(2, '0')
  const ms = String(date.getMilliseconds()).padStart(3, '0')
  return `${two(date.getHours())}:${two(date.getMinutes())}:${two(date.getSeconds())}.${ms}`
}

export function formatAge(time: number, now: number, t: Translate): string {
  const diff = Math.max(0, now - time)
  if (diff < 60_000) return t('time.now')
  if (diff < 3_600_000) return `${String(Math.floor(diff / 60_000))}${t('time.minute')}`
  if (diff < 86_400_000) return `${String(Math.floor(diff / 3_600_000))}${t('time.hour')}`
  return `${String(Math.floor(diff / 86_400_000))}${t('time.day')}`
}

/** The one pluralization helper the dashboard uses for every count. */
export function counted(count: number, one: string, many = `${one}s`): string {
  return `${String(count)} ${count === 1 ? one : many}`
}

/** The measured width, or the deterministic fallback when nothing measured the container. */
export function chartWidth(entryWidth: number | undefined, fallback: number): number {
  return entryWidth !== undefined && Number.isFinite(entryWidth) && entryWidth > 0
    ? entryWidth
    : fallback
}

/** A chart's container width, with a deterministic fallback for tests and first paint. */
export function useChartWidth(fallback = 640): {
  ref: (node: SVGSVGElement | null) => void
  width: number
} {
  const [node, setNode] = useState<SVGSVGElement | null>(null)
  const [width, setWidth] = useState(fallback)
  useEffect(() => {
    if (node === null || typeof ResizeObserver === 'undefined') return undefined
    const observer = new ResizeObserver((entries) => {
      setWidth(chartWidth(entries[0]?.contentRect.width, fallback))
    })
    observer.observe(node)
    return () => observer.disconnect()
  }, [node, fallback])
  return { ref: setNode, width }
}

/** Map a time to an x coordinate inside the width, clamped to its bounds. */
export function timeScale(from: number, to: number, width: number): (time: number) => number {
  if (from === to || width <= 0) return () => 0
  return (time: number) => Math.max(0, Math.min(width, ((time - from) / (to - from)) * width))
}

/** One category's slot, bar width, and centering offset; bars never exceed maxBarWidth. */
export function categoryBand(
  count: number,
  width: number,
  maxBarWidth: number,
): { band: number; bar: number; offset: number } {
  if (count <= 0 || width <= 0) return { band: 0, bar: 0, offset: 0 }
  const band = width / count
  const bar = Math.min(maxBarWidth, band * 0.62)
  return { band, bar, offset: (band - bar) / 2 }
}

/** A session is named by title when known, otherwise by a short id. */
export function sessionLabel(sessionId: string, sessionTitle: string | undefined): string {
  return sessionTitle ?? sessionId.slice(0, 8)
}

function sessionName(failure: FailureEntry): string {
  return sessionLabel(failure.sessionId, failure.sessionTitle)
}

/** The metadata one failure entry shows; never message text or a raw reason. */
export function failureFacts(failure: FailureEntry, t: Translate): string[] {
  const facts = [formatTime(failure.time), t(SEVERITY_KEYS[failure.severity])]
  facts.push(sessionName(failure))
  if (failure.turn !== undefined) facts.push(`${t('detail.turn')} ${String(failure.turn)}`)
  if (failure.step !== undefined) facts.push(`${t('detail.step')} ${String(failure.step)}`)
  if (failure.tool !== undefined) facts.push(failure.tool)
  const identity = [failure.errorName, failure.errorCode]
    .filter((value): value is string => value !== undefined)
    .join('/')
  if (identity !== '') facts.push(identity)
  if (failure.recovered) facts.push(t('entry.recovered'))
  return facts
}

/** Copy output of a failure list: the same metadata, one entry per line. */
export function failureCopyText(failures: readonly FailureEntry[], t: Translate): string {
  return failures.map((failure) => failureFacts(failure, t).join(' · ')).join('\n')
}

/**
 * One prompt entry. The event sequence and session come first, so truncating a
 * long tool name or error identity never removes the event locator.
 */
function fixEntry(failure: FailureEntry, t: Translate): string {
  const locator = `${t('fix.event')} ${String(failure.seq)} · session ${failure.sessionId}`
  const text = `- ${locator} · ${failureFacts(failure, t).join(' · ')}`
  if (text.length <= MAX_FIX_ENTRY_CHARS) return text
  return `${text.slice(0, MAX_FIX_ENTRY_CHARS - 1)}…`
}

/**
 * A self-contained draft for a new session. Bounded in entries and characters;
 * the omitted tail and the closing instructions always survive, and oversized
 * fields are cut inside an entry rather than from the end of the draft. It is a
 * draft: nothing is submitted.
 */
export function failureFixPrompt(failures: readonly FailureEntry[], t: Translate): string {
  const assemble = (shown: readonly FailureEntry[]): string => {
    const lines = [t('fix.head')]
    for (const failure of shown) lines.push(fixEntry(failure, t))
    if (failures.length > shown.length) {
      lines.push(`- ${String(failures.length - shown.length)} ${t('fix.omitted')}`)
    }
    lines.push(t('fix.instructions'))
    return lines.join('\n')
  }
  let shown = failures.slice(0, MAX_FIX_PROMPT_ENTRIES)
  let text = assemble(shown)
  while (text.length > MAX_FIX_PROMPT_CHARS && shown.length > 1) {
    shown = shown.slice(0, -1)
    text = assemble(shown)
  }
  if (text.length <= MAX_FIX_PROMPT_CHARS) return text
  const boundary = MAX_FIX_PROMPT_CHARS - t('fix.truncated').length - 1
  return `${text.slice(0, Math.max(0, boundary))}…${t('fix.truncated')}`
}

/** Clipboard write that does nothing when the browser exposes no clipboard. */
export function copyText(text: string): void {
  const clipboard = typeof navigator === 'undefined' ? undefined : navigator.clipboard
  if (clipboard === undefined) return
  void clipboard.writeText(text).catch(() => {})
}

/** The occurrence as the legacy fix-prompt helper consumes it. */
export function failureOf(group: FailureGroup): FailureEntry {
  const latest = group.latest
  return {
    seq: latest.seq,
    time: latest.time,
    sessionId: latest.sessionId,
    ...(latest.sessionTitle === undefined ? {} : { sessionTitle: latest.sessionTitle }),
    severity: group.severity,
    recovered: latest.recovered,
    ...(latest.turn === undefined ? {} : { turn: latest.turn }),
    ...(latest.step === undefined ? {} : { step: latest.step }),
    ...(latest.tool === undefined ? {} : { tool: latest.tool }),
    ...(latest.callId === undefined ? {} : { callId: latest.callId }),
    ...(group.errorName === undefined ? {} : { errorName: group.errorName }),
    ...(group.errorCode === undefined ? {} : { errorCode: group.errorCode }),
  }
}

/** `Name · CODE`, or the translated severity when the log recorded no identity. */
export function groupTitle(group: FailureGroup, t: Translate): string {
  const identity = [group.errorName, group.errorCode]
    .filter((value): value is string => value !== undefined)
    .join(' · ')
  return identity === '' ? t(SEVERITY_KEYS[group.severity]) : identity
}

/** The owning plugin's label, or the explicit unattributed wording. */
export function groupOwner(group: FailureGroup, t: Translate): string {
  return group.ownerLabel ?? t('owner.unowned')
}

/** The duration as the detail prints it; absent when the call is unknown. */
export function durationText(durationMs: number | undefined): string {
  if (durationMs === undefined) return '—'
  if (durationMs < 1000) return `${String(durationMs)}ms`
  return `${(durationMs / 1000).toFixed(1)}s`
}

/** One trace line's metadata text; never message text or the arguments. */
export function traceEventText(event: FailureTraceEvent, t: Translate): string {
  if (event.eventType === 'tool/call') {
    return `tool/call ${event.tool ?? ''}`.trim()
  }
  if (event.eventType === 'tool/result') {
    if (event.outcome === 'failed') {
      const identity = [event.errorName, event.errorCode]
        .filter((value): value is string => value !== undefined)
        .join(' · ')
      return `tool/result ${identity === '' ? '' : identity} — ${t('trace.failed')}`.trim()
    }
    return `tool/result ${event.tool ?? ''} — ${t('trace.completed')}`.trim()
  }
  if (event.eventType === 'turn/end') {
    // A cut keeps its recorded reason (max-tokens/interrupted); the selected
    // marker and the call outcome stay separate from the reason text.
    if (event.turnEnd === 'max-tokens' || event.turnEnd === 'interrupted') {
      return `turn/end — ${event.turnEnd}`
    }
    return event.outcome === 'failed'
      ? `turn/end — ${t('trace.failed')}`
      : `turn/end — ${event.turnEnd ?? t('trace.completed')}`
  }
  if (event.eventType === 'step/start') {
    return `step/start${event.turn === undefined ? '' : ` · ${t('detail.turn')} ${String(event.turn)}`}${event.step === undefined ? '' : ` · ${t('detail.step')} ${String(event.step)}`}`
  }
  if (event.eventType === 'command/run') return `command/run ${event.command ?? ''}`.trim()
  return event.eventType
}

/** The recorded event trace: at most eight events, the failed one marked. */
export function TraceList({
  events,
  t,
}: {
  events: readonly FailureTraceEvent[]
  t: Translate
}): ReactNode {
  if (events.length === 0) return <p className="dsh-obs-muted">{t('detail.traceEmpty')}</p>
  return (
    <ol className="dsh-obs-trace" aria-label={t('detail.trace')}>
      {events.map((event) => (
        <li
          key={`${String(event.time)}:${event.eventType}:${event.callId ?? ''}`}
          {...(event.failed === true ? { 'data-fail': 'true' } : {})}
          {...(event.ok === true ? { 'data-ok': 'true' } : {})}
        >
          <span className="dsh-obs-trace-time">{formatClock(event.time)}</span>
          <span className="dsh-obs-trace-event">{traceEventText(event, t)}</span>
        </li>
      ))}
    </ol>
  )
}

/** One occurrence block: message, facts, arguments excerpt, and trace. */
export function OccurrenceBlock({
  group,
  t,
  hideMessage = false,
}: {
  group: FailureGroup
  t: Translate
  /** The Errors detail prints the message in its own header. */
  hideMessage?: boolean
}): ReactNode {
  const latest = group.latest
  const toolFailure = group.severity === 'tool failure'
  const cut = group.severity === 'turn cut'
  return (
    <div className="dsh-obs-occ">
      {latest.message === undefined || hideMessage ? null : (
        <p className="dsh-obs-msg">{latest.message}</p>
      )}
      <dl className="dsh-obs-facts">
        <div>
          <dt>{t('detail.session')}</dt>
          <dd>
            {sessionLabel(latest.sessionId, latest.sessionTitle)}
            <br />
            <span className="dsh-obs-muted">{latest.sessionId.slice(0, 8)}</span>
          </dd>
        </div>
        <div>
          <dt>{t('detail.turnStep')}</dt>
          <dd>
            {latest.turn === undefined ? '—' : String(latest.turn)}
            {latest.step === undefined ? '' : ` / ${String(latest.step)}`}
          </dd>
        </div>
        <div>
          <dt>{toolFailure ? t('detail.tool') : t('detail.source')}</dt>
          <dd>{toolFailure ? (latest.tool ?? t('detail.unknownTool')) : 'turn/end'}</dd>
        </div>
        <div>
          <dt>{t('detail.call')}</dt>
          <dd>{latest.callId ?? '—'}</dd>
        </div>
        <div>
          <dt>{t('detail.duration')}</dt>
          <dd>{durationText(latest.durationMs)}</dd>
        </div>
        <div>
          <dt>{t('detail.recovered')}</dt>
          <dd>{latest.recovered ? t('detail.recoveredYes') : t('detail.recoveredNo')}</dd>
        </div>
        <div>
          <dt>{t('detail.owner')}</dt>
          <dd>{groupOwner(group, t)}</dd>
        </div>
        <div>
          <dt>{t('detail.stack')}</dt>
          <dd className="dsh-obs-muted">{t('detail.stackNotRecorded')}</dd>
        </div>
      </dl>
      {latest.argumentsExcerpt === undefined ? null : (
        <section className="dsh-obs-sec">
          <h4>{t('detail.args')}</h4>
          <pre className="dsh-obs-args">{latest.argumentsExcerpt}</pre>
        </section>
      )}
      {latest.truncated === true ? <p className="dsh-obs-muted">{t('detail.truncated')}</p> : null}
      <section className="dsh-obs-sec">
        <div className="dsh-obs-sec-head">
          <h4>{t('detail.trace')}</h4>
          <span className="dsh-obs-muted">{t('detail.events')}</span>
        </div>
        <TraceList events={latest.trace} t={t} />
      </section>
      <p className="dsh-obs-note">
        {toolFailure
          ? t('detail.stackNote')
          : cut
            ? `${t('detail.stopNote')} ${latest.turnEnd ?? t('detail.unknownReason')}`
            : t('detail.stackNoteProvider')}
      </p>
    </div>
  )
}

/** The redacted copy output for one group's newest occurrence. */
export function groupCopyText(group: FailureGroup, t: Translate): string {
  const latest = group.latest
  const lines = [
    groupTitle(group, t),
    `${t('detail.owner')}: ${groupOwner(group, t)}`,
    `${t('detail.session')}: ${sessionLabel(latest.sessionId, latest.sessionTitle)} (${latest.sessionId})`,
    `${t('detail.turn')}: ${latest.turn === undefined ? '—' : String(latest.turn)} · ${t('detail.step')}: ${latest.step === undefined ? '—' : String(latest.step)}`,
    `${t('detail.tool')}: ${latest.tool ?? '—'} · ${t('detail.call')}: ${latest.callId ?? '—'}`,
    `${t('detail.duration')}: ${durationText(latest.durationMs)}`,
    `${t('detail.recovered')}: ${latest.recovered ? t('detail.recoveredYes') : t('detail.recoveredNo')}`,
  ]
  if (latest.message !== undefined) lines.push(`${t('detail.message')}: ${latest.message}`)
  if (latest.argumentsExcerpt !== undefined) {
    lines.push(`${t('detail.args')}: ${latest.argumentsExcerpt}`)
  }
  lines.push(`${t('detail.trace')}:`)
  for (const event of latest.trace) {
    lines.push(`  ${formatClock(event.time)} ${traceEventText(event, t)}`)
  }
  return lines.join('\n')
}

/** How a group's newest occurrence can be acted on in this client. */
export interface GroupActionProps {
  readonly canOpen?: (group: FailureGroup) => boolean
  readonly openLabel?: (group: FailureGroup) => string
  readonly onOpen?: (group: FailureGroup) => void
  readonly onFix?: (group: FailureGroup) => void
  /** Present when the client can neither open a call nor navigate to a session. */
  readonly degraded?: boolean
}

/** The action row of one occurrence: open, fix, and copy with the redacted text. */
export function GroupActionBar({
  group,
  t,
  actions,
}: {
  group: FailureGroup
  t: Translate
  actions: GroupActionProps
}): ReactNode {
  const canOpen = actions.onOpen !== undefined && (actions.canOpen?.(group) ?? true)
  return (
    <div className="dsh-obs-actions">
      {canOpen ? (
        <button
          type="button"
          className="dsh-obs-btn dsh-obs-btn-primary"
          onClick={() => actions.onOpen?.(group)}
        >
          {actions.openLabel?.(group) ?? t('detail.openSession')}
        </button>
      ) : null}
      {actions.onFix === undefined ? null : (
        <button type="button" className="dsh-obs-btn" onClick={() => actions.onFix?.(group)}>
          {t('detail.fix')}
        </button>
      )}
      <button
        type="button"
        className="dsh-obs-btn"
        onClick={() => copyText(groupCopyText(group, t))}
      >
        {t('detail.copy')}
      </button>
      {actions.degraded === true ? (
        <span className="dsh-obs-muted">{t('detail.degraded')}</span>
      ) : null}
    </div>
  )
}
