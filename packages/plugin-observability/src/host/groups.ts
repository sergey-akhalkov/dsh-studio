import { matchesOwnedTool } from './builtins.js'
import { ARGUMENT_EXCERPT_LIMIT, ERROR_MESSAGE_LIMIT, type TraceRecord } from './records.js'
import { boundText, redact } from './redact.js'
import type {
  FailureGroup,
  FailureGroupTotals,
  FailureOccurrence,
  FailureSession,
  FailureSeverity,
  FailureTraceEvent,
} from './report.js'
import type { Row } from './rows.js'

/** How many groups the report carries; the totals stay whole-window. */
export const FAILURE_GROUP_LIMIT = 100

/** How many recorded events one failure trace carries. */
export const FAILURE_TRACE_LIMIT = 8

/** How many sessions one group's occurrence list carries. */
export const FAILURE_SESSION_LIMIT = 20

/** How many occurrence times the bounded strip carries, newest kept. */
export const FAILURE_RECENT_LIMIT = 60

/** The turn reasons the log records as a cut rather than a failure. */
const CUT_KINDS: ReadonlySet<string> = new Set(['max-tokens', 'interrupted'])

/** The severity a record earns by the log's own reason, if it is a failure at all. */
export function failureSeverity(record: TraceRecord): FailureSeverity | undefined {
  if (record.eventType === 'turn/end') {
    if (record.turnEnd === 'error') return 'turn failure'
    return record.turnEnd !== undefined && CUT_KINDS.has(record.turnEnd) ? 'turn cut' : undefined
  }
  if (record.eventType === 'tool/result' && record.failed === true) return 'tool failure'
  return undefined
}

/** The last closer per session and turn, over the full record set. */
export function turnClosers(records: readonly TraceRecord[]): Map<string, Map<number, string>> {
  const closers = new Map<string, Map<number, string>>()
  for (const record of records) {
    if (record.eventType !== 'turn/end' || record.turn === undefined) continue
    let byTurn = closers.get(record.sessionId)
    if (byTurn === undefined) {
      byTurn = new Map()
      closers.set(record.sessionId, byTurn)
    }
    if (record.turnEnd !== undefined) byTurn.set(record.turn, record.turnEnd)
  }
  return closers
}

/** A tool failure is recovered when its turn completed; nothing else can be. */
export function isRecovered(
  record: TraceRecord,
  severity: FailureSeverity,
  closers: ReadonlyMap<string, ReadonlyMap<number, string>>,
): boolean {
  if (severity !== 'tool failure' || record.turn === undefined) return false
  return closers.get(record.sessionId)?.get(record.turn) === 'completed'
}

/**
 * The configured signal row that owns a failed tool result: the first row whose
 * predicate names the tool (and configured argument). A turn failure or cut has
 * no owner, so one row owns each failure and overlapping rows never double-count.
 */
export function failureOwner(record: TraceRecord, configured: readonly Row[]): Row | undefined {
  if (record.eventType !== 'tool/result' || record.failed !== true) return undefined
  return configured.find(
    (row) =>
      row.kind === 'signal' && row.match !== undefined && matchesOwnedTool(record, row.match),
  )
}

/** One in-window failure with its severity, recovery, and single owning row. */
export interface ClassifiedFailure {
  readonly record: TraceRecord
  readonly severity: FailureSeverity
  readonly recovered: boolean
  readonly ownerId?: string
  readonly ownerLabel?: string
}

/** Classify every failure the window holds; the owner is computed exactly once. */
export function classifyFailures(
  records: readonly TraceRecord[],
  configured: readonly Row[],
  inWindow: (record: TraceRecord) => boolean,
): ClassifiedFailure[] {
  const closers = turnClosers(records)
  const failures: ClassifiedFailure[] = []
  for (const record of records) {
    if (!inWindow(record)) continue
    const severity = failureSeverity(record)
    if (severity === undefined) continue
    const owner = failureOwner(record, configured)
    failures.push({
      record,
      severity,
      recovered: isRecovered(record, severity, closers),
      ...(owner === undefined ? {} : { ownerId: owner.id, ownerLabel: owner.label }),
    })
  }
  return failures
}

/**
 * The group identity: one owner, one severity, one recorded error identity.
 * When the log recorded no identity at all, the tool name keeps different tools
 * apart instead of merging them into one opaque unowned group.
 */
export function failureGroupKey(failure: ClassifiedFailure): string {
  const owner = failure.ownerId ?? 'unowned'
  const name = failure.record.errorName ?? ''
  const code = failure.record.errorCode ?? ''
  const fallback =
    name === '' && code === '' && failure.severity === 'tool failure'
      ? (failure.record.tool ?? '')
      : ''
  return `${owner}\u0000${failure.severity}\u0000${name}\u0000${code}\u0000${fallback}`
}

/** The timestamp order two records share. */
function before(left: TraceRecord, right: TraceRecord): number {
  return left.time - right.time || left.seq - right.seq
}

/** One redacted excerpt and whether the bound cut it. */
function excerptOf(
  value: string | undefined,
  limit: number,
): { text?: string; truncated: boolean } {
  if (value === undefined) return { truncated: false }
  const redacted = redact(value)
  const text = boundText(redacted, limit)
  return { text, truncated: text.length < redacted.length }
}

/** One trace event: metadata only, never the message or the arguments. */
function traceEvent(record: TraceRecord, selected: boolean): FailureTraceEvent {
  const outcome: FailureTraceEvent['outcome'] =
    record.eventType === 'tool/result'
      ? record.failed === true
        ? 'failed'
        : 'completed'
      : record.eventType === 'turn/end'
        ? record.turnEnd === 'error' ||
          (record.turnEnd !== undefined && CUT_KINDS.has(record.turnEnd))
          ? 'failed'
          : record.turnEnd === 'completed'
            ? 'completed'
            : undefined
        : undefined
  return {
    time: record.time,
    eventType: record.eventType,
    ...(record.turn === undefined ? {} : { turn: record.turn }),
    ...(record.step === undefined ? {} : { step: record.step }),
    ...(record.tool === undefined ? {} : { tool: record.tool }),
    ...(record.callId === undefined ? {} : { callId: record.callId }),
    ...(record.command === undefined ? {} : { command: record.command }),
    // The marker selects the occurrence this group names; the outcome below
    // keeps an adjacent failed call visibly failed in the same trace.
    ...(selected ? { failed: true as const } : {}),
    ...(outcome === undefined ? {} : { outcome }),
    ...(record.eventType === 'tool/result' && record.failed !== true ? { ok: true as const } : {}),
    ...(record.turnEnd === undefined ? {} : { turnEnd: record.turnEnd }),
    ...(record.turnEnd === 'completed' ? { ok: true as const } : {}),
    ...(record.errorName === undefined ? {} : { errorName: record.errorName }),
    ...(record.errorCode === undefined ? {} : { errorCode: record.errorCode }),
  }
}

/** The session's own records in time order, so a trace never merges sessions. */
function sessionRecords(records: readonly TraceRecord[]): Map<string, TraceRecord[]> {
  const bySession = new Map<string, TraceRecord[]>()
  for (const record of records) {
    const list = bySession.get(record.sessionId) ?? []
    list.push(record)
    bySession.set(record.sessionId, list)
  }
  for (const list of bySession.values()) list.sort(before)
  return bySession
}

/** Up to eight events around the failure, from its own session only. */
function traceAround(
  bySession: ReadonlyMap<string, readonly TraceRecord[]>,
  failed: TraceRecord,
): FailureTraceEvent[] {
  const list = bySession.get(failed.sessionId)
  if (list === undefined) return []
  const index = list.findIndex((record) => record.seq === failed.seq && record.time === failed.time)
  if (index === -1) return []
  const start = Math.max(0, Math.min(index - 3, list.length - FAILURE_TRACE_LIMIT))
  return list
    .slice(start, start + FAILURE_TRACE_LIMIT)
    .map((record, offset) => traceEvent(record, start + offset === index))
}

/** One occurrence as the detail renders it, after a last redaction and bound. */
function occurrence(
  failure: ClassifiedFailure,
  bySession: ReadonlyMap<string, readonly TraceRecord[]>,
  titles: ReadonlyMap<string, string>,
): FailureOccurrence {
  const record = failure.record
  const message = excerptOf(record.errorMessage, ERROR_MESSAGE_LIMIT)
  const argumentsExcerpt = excerptOf(record.argumentsExcerpt, ARGUMENT_EXCERPT_LIMIT)
  const title = titles.get(record.sessionId)
  return {
    sessionId: record.sessionId,
    ...(title === undefined ? {} : { sessionTitle: title }),
    seq: record.seq,
    time: record.time,
    ...(record.turn === undefined ? {} : { turn: record.turn }),
    ...(record.step === undefined ? {} : { step: record.step }),
    ...(record.tool === undefined ? {} : { tool: record.tool }),
    ...(record.callId === undefined ? {} : { callId: record.callId }),
    ...(record.durationMs === undefined ? {} : { durationMs: record.durationMs }),
    ...(record.turnEnd === undefined ? {} : { turnEnd: record.turnEnd }),
    recovered: failure.recovered,
    ...(message.text === undefined ? {} : { message: message.text }),
    ...(argumentsExcerpt.text === undefined ? {} : { argumentsExcerpt: argumentsExcerpt.text }),
    ...(message.truncated ||
    argumentsExcerpt.truncated ||
    record.errorMessageTruncated === true ||
    record.argumentsTruncated === true
      ? { truncated: true as const }
      : {}),
    trace: traceAround(bySession, record),
  }
}

/** One group under construction. */
interface Accrual {
  readonly key: string
  readonly failure: ClassifiedFailure
  events: number
  recovered: number
  firstSeen: number
  lastSeen: number
  latest: ClassifiedFailure
  readonly sessions: Map<string, { events: number; lastSeen: number }>
  readonly times: number[]
}

export interface FailureGroupResult {
  readonly groups: readonly FailureGroup[]
  readonly totals: FailureGroupTotals
}

/**
 * Group the window's failures by owner, severity, and error identity. The
 * whole-window totals are computed here; only the rendered list is bounded.
 */
export function buildFailureGroups(
  failures: readonly ClassifiedFailure[],
  records: readonly TraceRecord[],
  options: {
    readonly titles?: ReadonlyMap<string, string>
    readonly limit?: number
  } = {},
): FailureGroupResult {
  const titles = options.titles ?? new Map<string, string>()
  const limit = options.limit ?? FAILURE_GROUP_LIMIT
  const accruals = new Map<string, Accrual>()
  const sessions = new Set<string>()
  const ownedSessions = new Set<string>()
  let ownedEvents = 0
  let unownedEvents = 0
  let unownedUnrecoveredEvents = 0
  for (const failure of failures) {
    const sessionId = failure.record.sessionId
    sessions.add(sessionId)
    const cut = failure.severity === 'turn cut'
    if (failure.ownerId === undefined) {
      if (!cut) {
        unownedEvents += 1
        if (!failure.recovered) unownedUnrecoveredEvents += 1
      }
    } else {
      ownedEvents += 1
      ownedSessions.add(sessionId)
    }
    const key = failureGroupKey(failure)
    let accrual = accruals.get(key)
    if (accrual === undefined) {
      accrual = {
        key,
        failure,
        events: 0,
        recovered: 0,
        firstSeen: failure.record.time,
        lastSeen: failure.record.time,
        latest: failure,
        sessions: new Map(),
        times: [],
      }
      accruals.set(key, accrual)
    }
    accrual.events += 1
    if (failure.recovered) accrual.recovered += 1
    if (failure.record.time < accrual.firstSeen) accrual.firstSeen = failure.record.time
    if (before(failure.record, accrual.latest.record) > 0) accrual.latest = failure
    if (failure.record.time > accrual.lastSeen) accrual.lastSeen = failure.record.time
    accrual.times.push(failure.record.time)
    const session = accrual.sessions.get(sessionId)
    if (session === undefined) {
      accrual.sessions.set(sessionId, { events: 1, lastSeen: failure.record.time })
    } else {
      session.events += 1
      if (failure.record.time > session.lastSeen) session.lastSeen = failure.record.time
    }
  }
  const bySession = sessionRecords(records)
  const sorted = [...accruals.values()].sort(
    (left, right) => right.lastSeen - left.lastSeen || right.events - left.events,
  )
  const groups = sorted.slice(0, Math.max(0, limit)).map((accrual): FailureGroup => {
    const latest = occurrence(accrual.latest, bySession, titles)
    const sessionList: FailureSession[] = [...accrual.sessions.entries()]
      .sort(([, left], [, right]) => right.lastSeen - left.lastSeen)
      .slice(0, FAILURE_SESSION_LIMIT)
      .map(([sessionId, value]) => {
        const title = titles.get(sessionId)
        return {
          sessionId,
          ...(title === undefined ? {} : { sessionTitle: title }),
          events: value.events,
          lastSeen: value.lastSeen,
        }
      })
    const owner = accrual.failure.ownerId
    const ownerLabel = accrual.failure.ownerLabel
    return {
      id: accrual.key.replaceAll('\u0000', '|'),
      ...(owner === undefined ? {} : { ownerId: owner }),
      ...(ownerLabel === undefined ? {} : { ownerLabel }),
      severity: accrual.failure.severity,
      ...(accrual.failure.record.errorName === undefined
        ? {}
        : { errorName: accrual.failure.record.errorName }),
      ...(accrual.failure.record.errorCode === undefined
        ? {}
        : { errorCode: accrual.failure.record.errorCode }),
      events: accrual.events,
      sessions: accrual.sessions.size,
      recovered: accrual.recovered,
      firstSeen: accrual.firstSeen,
      lastSeen: accrual.lastSeen,
      latest,
      sessionList,
      recent: [...accrual.times].sort((left, right) => left - right).slice(-FAILURE_RECENT_LIMIT),
    }
  })
  return {
    groups,
    totals: {
      groups: accruals.size,
      sessions: sessions.size,
      fullyRecovered: sorted.filter((accrual) => accrual.recovered === accrual.events).length,
      unownedEvents,
      unownedUnrecoveredEvents,
      ownedSessions: ownedSessions.size,
      ownedEvents,
    },
  }
}
