/**
 * Job-neutral observation-window and publication-decision vocabulary shared by
 * independent discovery jobs. Job modules supply their own job id, label,
 * record directory, policy, and rejection recording without duplicating the
 * occurrence grid or frozen-intent rules.
 */

export const PUBLICATION_WINDOW_LABELS = ['current', 'previous', 'recent', 'historical'] as const
export type PublicationWindowLabel = (typeof PUBLICATION_WINDOW_LABELS)[number]

export const PUBLICATION_DAY_MS = 24 * 60 * 60_000

export interface PublicationWindowBounds {
  readonly from: number
  readonly to: number
}

export interface PublicationRecurrence {
  readonly first: number
  readonly intervalMs: number
}

export type PublicationTerminalOutcome = 'published' | 'quiet' | 'withheld'
export type PublicationWindowState = 'claimed' | 'pending' | PublicationTerminalOutcome
export type PublicationIntentKind = 'create' | 'comment' | 'reopen'

export interface PublicationOwner {
  readonly runId: string
  readonly attempt: string
  readonly sessionId?: string
}

export interface PublicationWindowBase {
  readonly instant: number
  readonly state: PublicationWindowState
  readonly outcome?: PublicationTerminalOutcome | 'pending'
  readonly report?: string
  readonly owner?: PublicationOwner
  readonly leaseExpiresAt?: number
  readonly frozenAt?: string
  readonly updatedAt?: string
  readonly rejection?: string
  readonly researchSessions?: readonly string[]
  readonly schedule?: PublicationRecurrence
}

export interface FrozenSelectionBase {
  readonly window: {
    readonly instant: number
    readonly from: number
    readonly to: number
    readonly label: PublicationWindowLabel
  }
  readonly mode: string
  readonly type: string
  readonly candidateId: string
  readonly title: string
  readonly fingerprint: string
  readonly occurrence: string
  readonly runId: string
  readonly intent: PublicationIntentKind
  readonly bodyDigest: string
  readonly metadataDigest: string
  readonly body: string
  readonly labels: readonly string[]
}

/** The filesystem-safe UTC key of one scheduled instant (`20261214T040000Z`). */
export function publicationWindowKey(instant: number): string {
  if (!Number.isFinite(instant)) throw new Error('publication window: invalid instant')
  return new Date(instant)
    .toISOString()
    .replaceAll('-', '')
    .replaceAll(':', '')
    .replace(/\.\d{3}Z$/u, 'Z')
}

/** The half-open fixed bounds for one selector anchored to a UTC instant. */
export function publicationWindowBounds(
  instant: number,
  label: PublicationWindowLabel,
): PublicationWindowBounds {
  switch (label) {
    case 'current':
      return { from: instant - PUBLICATION_DAY_MS, to: instant }
    case 'previous':
      return { from: instant - 2 * PUBLICATION_DAY_MS, to: instant - PUBLICATION_DAY_MS }
    case 'recent':
      return { from: instant - 7 * PUBLICATION_DAY_MS, to: instant }
    case 'historical':
      return { from: instant - 30 * PUBLICATION_DAY_MS, to: instant }
  }
}

export type PublicationWindowDerivationStatus =
  | 'first'
  | 'resume'
  | 'next'
  | 'replay'
  | 'ambiguous'
  | 'not-due'

export interface PublicationWindowDerivation<TRecord extends PublicationWindowBase> {
  readonly status: PublicationWindowDerivationStatus
  readonly instant: number
  readonly record?: TRecord
  readonly remedy?: string
}

const PUBLICATION_DTSTART = /^DTSTART:(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/mu

/** Parse one registry rrule into its first instant and supported DAILY step. */
export function publicationRecurrenceOf(rrule: string): PublicationRecurrence | undefined {
  const lines = rrule
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line !== '')
  if (lines.length !== 2) return undefined
  const start = lines.find((line) => line.startsWith('DTSTART:'))
  const rule = lines.find((line) => line.startsWith('RRULE:'))
  if (start === undefined || rule === undefined) return undefined
  const match = PUBLICATION_DTSTART.exec(start)
  if (match === null) return undefined
  const params = new Map<string, string>()
  for (const part of rule.slice('RRULE:'.length).split(';')) {
    const separator = part.indexOf('=')
    if (separator <= 0) return undefined
    const key = part.slice(0, separator).toUpperCase()
    const value = part.slice(separator + 1).toUpperCase()
    if (params.has(key)) return undefined
    params.set(key, value)
  }
  if (params.get('FREQ') !== 'DAILY') return undefined
  if ([...params.keys()].some((key) => key !== 'FREQ' && key !== 'INTERVAL')) return undefined
  const intervalText = params.get('INTERVAL') ?? '1'
  if (!/^[1-9]\d{0,2}$/u.test(intervalText)) return undefined
  const interval = Number(intervalText)
  if (!Number.isSafeInteger(interval) || interval < 1) return undefined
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
  return Number.isFinite(first) ? { first, intervalMs: PUBLICATION_DAY_MS * interval } : undefined
}

export function isTerminalPublicationState(state: PublicationWindowState): boolean {
  return state === 'published' || state === 'quiet' || state === 'withheld'
}

function recordBelongsToSchedule(
  record: PublicationWindowBase,
  recurrence: PublicationRecurrence,
): boolean {
  if (record.schedule !== undefined) {
    return (
      record.schedule.first === recurrence.first &&
      record.schedule.intervalMs === recurrence.intervalMs
    )
  }
  const offset = record.instant - recurrence.first
  return offset >= 0 && offset % recurrence.intervalMs === 0
}

/**
 * Resolve the scheduled occurrence in the shared deterministic order: resume
 * an unfinished record, then replay a terminal occurrence, then the first or
 * next recurrence; several missed recurrence periods are ambiguous.
 */
export function derivePublicationWindow<TRecord extends PublicationWindowBase>(input: {
  readonly runStart: number
  readonly recurrence: PublicationRecurrence
  readonly records: readonly TRecord[]
  readonly jobName: string
}): PublicationWindowDerivation<TRecord> {
  const records = [...input.records].sort((a, b) => a.instant - b.instant)
  for (const record of records) {
    if (record.state === 'claimed' || record.state === 'pending') {
      return { status: 'resume', instant: record.instant, record }
    }
  }
  const step = input.recurrence.intervalMs
  if (!(step > 0)) {
    return {
      status: 'not-due',
      instant: input.recurrence.first,
      remedy: `Check the ${input.jobName} recurrence rule: its interval is not positive`,
    }
  }
  const days = Math.floor((input.runStart - input.recurrence.first) / step)
  if (days < 0) {
    return {
      status: 'not-due',
      instant: input.recurrence.first,
      remedy: `Check the ${input.jobName} recurrence rule: no recurrence has started at or before this run`,
    }
  }
  const latest = input.recurrence.first + days * step
  const cursors = records.filter(
    (record) =>
      isTerminalPublicationState(record.state) && recordBelongsToSchedule(record, input.recurrence),
  )
  const last = cursors.at(-1)
  if (last === undefined) return { status: 'first', instant: latest }
  if (latest <= last.instant) {
    const terminal = [...records]
      .reverse()
      .find((record) => isTerminalPublicationState(record.state))
    const replayed = terminal ?? last
    return { status: 'replay', instant: replayed.instant, record: replayed }
  }
  const missed = Math.round((latest - last.instant) / step)
  if (missed > 1) {
    return {
      status: 'ambiguous',
      instant: latest,
      remedy: `Reconcile the ${input.jobName} schedule with its journal: run backlog_admin action "sync" and recover the missed recurrence periods, then retry`,
    }
  }
  return { status: 'next', instant: latest }
}
