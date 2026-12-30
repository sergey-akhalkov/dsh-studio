import { createHash } from 'node:crypto'
import type { Frequency } from './config.js'

/** Acceptance window after a scheduled occurrence instant. */
export const ACCEPTANCE_WINDOW_MS = 15 * 60 * 1000

export type ScheduleTiming =
  | {
      readonly kind: 'weekly'
      readonly weekly: {
        readonly weekdays: readonly number[]
        readonly time: string
        readonly time_zone: string
      }
    }
  | { readonly kind: 'rrule'; readonly rrule: string }

interface LocalParts {
  readonly year: number
  readonly month: number
  readonly day: number
  readonly hour: number
  readonly minute: number
  readonly second: number
}

interface LocalDate {
  readonly year: number
  readonly month: number
  readonly day: number
}

const formatters = new Map<string, Intl.DateTimeFormat>()

function formatterFor(timeZone: string): Intl.DateTimeFormat {
  const cached = formatters.get(timeZone)
  if (cached !== undefined) return cached
  const formatter = new Intl.DateTimeFormat('en-US', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  })
  formatters.set(timeZone, formatter)
  return formatter
}

export function isValidTimeZone(timeZone: string): boolean {
  if (typeof timeZone !== 'string' || timeZone.trim() === '') return false
  try {
    new Intl.DateTimeFormat('en-US', { timeZone }).format(0)
    return true
  } catch {
    return false
  }
}

export function localTimeZone(): string {
  try {
    const zone = Intl.DateTimeFormat().resolvedOptions().timeZone
    if (typeof zone === 'string' && isValidTimeZone(zone)) return zone
  } catch {
    // Fall through to UTC when the runtime cannot resolve a zone.
  }
  return 'UTC'
}

export function zonedParts(date: Date, timeZone: string): LocalParts {
  const parts = formatterFor(timeZone).formatToParts(date)
  let year = 0
  let month = 0
  let day = 0
  let hour = 0
  let minute = 0
  let second = 0
  for (const part of parts) {
    if (part.type === 'year') year = Number(part.value)
    else if (part.type === 'month') month = Number(part.value)
    else if (part.type === 'day') day = Number(part.value)
    else if (part.type === 'hour') hour = Number(part.value)
    else if (part.type === 'minute') minute = Number(part.value)
    else if (part.type === 'second') second = Number(part.value)
  }
  return { year, month, day, hour: hour === 24 ? 0 : hour, minute, second }
}

function localDateTimeToUtc(
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number,
  second: number,
  timeZone: string,
): Date {
  const desired = Date.UTC(year, month - 1, day, hour, minute, second)
  let guess = desired
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const parts = zonedParts(new Date(guess), timeZone)
    const actual = Date.UTC(
      parts.year,
      parts.month - 1,
      parts.day,
      parts.hour,
      parts.minute,
      parts.second,
    )
    const difference = desired - actual
    if (difference === 0) break
    guess += difference
  }
  return new Date(guess)
}

function addDays(date: LocalDate, days: number): LocalDate {
  const value = new Date(Date.UTC(date.year, date.month - 1, date.day + days))
  return {
    year: value.getUTCFullYear(),
    month: value.getUTCMonth() + 1,
    day: value.getUTCDate(),
  }
}

function daysBetween(from: LocalDate, to: LocalDate): number {
  return Math.round(
    (Date.UTC(to.year, to.month - 1, to.day) - Date.UTC(from.year, from.month - 1, from.day)) /
      86_400_000,
  )
}

function isoWeekday(date: LocalDate): number {
  const day = new Date(Date.UTC(date.year, date.month - 1, date.day)).getUTCDay()
  return day === 0 ? 7 : day
}

function localDateOf(instantMs: number, timeZone: string): LocalDate {
  const parts = zonedParts(new Date(instantMs), timeZone)
  return { year: parts.year, month: parts.month, day: parts.day }
}

function mondayAtNine(date: LocalDate, timeZone: string): Date {
  return localDateTimeToUtc(date.year, date.month, date.day, 9, 0, 0, timeZone)
}

function firstMondayOfMonth(year: number, month: number): LocalDate {
  const first: LocalDate = { year, month, day: 1 }
  const offset = (1 - isoWeekday(first) + 7) % 7
  return addDays(first, offset)
}

function nextMondayAtNine(afterMs: number, timeZone: string): Date {
  const start = localDateOf(afterMs, timeZone)
  for (let offset = 0; offset < 8; offset += 1) {
    const candidate = addDays(start, offset)
    if (isoWeekday(candidate) !== 1) continue
    const instant = mondayAtNine(candidate, timeZone)
    if (instant.getTime() > afterMs) return instant
  }
  throw new Error('dependencies: could not compute the next Monday occurrence')
}

function nextFirstMondayAtNine(afterMs: number, timeZone: string): Date {
  const start = localDateOf(afterMs, timeZone)
  const base = start.year * 12 + (start.month - 1)
  for (let offset = 0; offset < 14; offset += 1) {
    const total = base + offset
    const year = Math.floor(total / 12)
    const month = (((total % 12) + 12) % 12) + 1
    const date = firstMondayOfMonth(year, month)
    const instant = mondayAtNine(date, timeZone)
    if (instant.getTime() > afterMs) return instant
  }
  throw new Error('dependencies: could not compute the next first-Monday occurrence')
}

function parseInstantMs(value: string | number | Date | undefined): number | undefined {
  if (value === undefined) return undefined
  if (value instanceof Date) {
    const ms = value.getTime()
    return Number.isNaN(ms) ? undefined : ms
  }
  if (typeof value === 'number') return Number.isFinite(value) ? value : undefined
  if (typeof value !== 'string' || value.trim() === '') return undefined
  const ms = Date.parse(value)
  return Number.isNaN(ms) ? undefined : ms
}

function pad2(value: number): string {
  return String(value).padStart(2, '0')
}

/**
 * Build the Schedule timing for a frequency at Monday 09:00 local PC time.
 * Weekly uses the native weekly rule; biweekly and monthly use anchored RRULEs.
 */
export function buildTiming(
  frequency: Frequency,
  timeZone: string,
  anchorAt: string | number | Date,
): ScheduleTiming {
  if (frequency === 'weekly') {
    return {
      kind: 'weekly',
      weekly: { weekdays: [1], time: '09:00:00', time_zone: timeZone },
    }
  }
  const anchorMs = parseInstantMs(anchorAt)
  if (anchorMs === undefined) {
    throw new Error('dependencies: rrule timing requires a valid anchor occurrence')
  }
  const parts = zonedParts(new Date(anchorMs), timeZone)
  const date = `${String(parts.year).padStart(4, '0')}${pad2(parts.month)}${pad2(parts.day)}`
  const rule =
    frequency === 'biweekly'
      ? 'FREQ=WEEKLY;INTERVAL=2;BYDAY=MO'
      : 'FREQ=MONTHLY;BYDAY=MO;BYSETPOS=1'
  return { kind: 'rrule', rrule: `DTSTART;TZID=${timeZone}:${date}T090000\nRRULE:${rule}` }
}

/** First occurrence strictly after `after` for the frequency and optional binding anchor. */
export function nextOccurrence(
  frequency: Frequency,
  timeZone: string,
  anchorAt: string | number | Date | undefined,
  after: string | number | Date,
): Date {
  const afterMs = parseInstantMs(after)
  if (afterMs === undefined) throw new Error('dependencies: invalid "after" instant')
  const anchorMs = parseInstantMs(anchorAt)
  if (anchorMs === undefined) {
    return frequency === 'monthly'
      ? nextFirstMondayAtNine(afterMs, timeZone)
      : nextMondayAtNine(afterMs, timeZone)
  }
  if (afterMs < anchorMs) return new Date(anchorMs)
  const anchorDate = localDateOf(anchorMs, timeZone)
  if (frequency === 'monthly') {
    const anchorIndex = anchorDate.year * 12 + (anchorDate.month - 1)
    const afterDate = localDateOf(afterMs, timeZone)
    const afterIndex = afterDate.year * 12 + (afterDate.month - 1)
    let offset = Math.max(0, afterIndex - anchorIndex)
    for (let attempt = 0; attempt < 24; attempt += 1) {
      const total = anchorIndex + offset
      const year = Math.floor(total / 12)
      const month = (((total % 12) + 12) % 12) + 1
      const instant = mondayAtNine(firstMondayOfMonth(year, month), timeZone).getTime()
      if (instant > afterMs) return new Date(instant)
      offset += 1
    }
    throw new Error('dependencies: could not compute the next monthly occurrence')
  }
  const stepDays = frequency === 'weekly' ? 7 : 14
  const afterDate = localDateOf(afterMs, timeZone)
  let step = Math.max(0, Math.floor(daysBetween(anchorDate, afterDate) / stepDays))
  for (let attempt = 0; attempt < 4; attempt += 1) {
    const date = addDays(anchorDate, step * stepDays)
    const instant = mondayAtNine(date, timeZone).getTime()
    if (instant > afterMs) return new Date(instant)
    step += 1
  }
  throw new Error('dependencies: could not compute the next anchored occurrence')
}

/** Occurrences from the binding anchor through `to`, keeping only the latest `limit`. */
export function occurrencesUpTo(
  frequency: Frequency,
  timeZone: string,
  anchorAt: string | number | Date,
  to: string | number | Date,
  limit = 32,
): Date[] {
  const toMs = parseInstantMs(to)
  const anchorMs = parseInstantMs(anchorAt)
  if (toMs === undefined || anchorMs === undefined || anchorMs > toMs) return []
  const bound = Math.max(1, Math.floor(limit))
  const anchorDate = localDateOf(anchorMs, timeZone)
  const instants: number[] = []
  if (frequency === 'monthly') {
    const anchorIndex = anchorDate.year * 12 + (anchorDate.month - 1)
    const toDate = localDateOf(toMs, timeZone)
    const toIndex = toDate.year * 12 + (toDate.month - 1)
    const instantAt = (offset: number): number => {
      const total = anchorIndex + offset
      const year = Math.floor(total / 12)
      const month = (((total % 12) + 12) % 12) + 1
      return mondayAtNine(firstMondayOfMonth(year, month), timeZone).getTime()
    }
    let maxOffset = Math.max(0, toIndex - anchorIndex)
    while (maxOffset > 0 && instantAt(maxOffset) > toMs) maxOffset -= 1
    const startOffset = Math.max(0, maxOffset - bound + 1)
    for (let offset = startOffset; offset <= maxOffset; offset += 1) {
      const instant = instantAt(offset)
      if (instant >= anchorMs && instant <= toMs) instants.push(instant)
    }
  } else {
    const stepDays = frequency === 'weekly' ? 7 : 14
    const toDate = localDateOf(toMs, timeZone)
    const instantAt = (step: number): number =>
      mondayAtNine(addDays(anchorDate, step * stepDays), timeZone).getTime()
    let maxStep = Math.max(0, Math.floor(daysBetween(anchorDate, toDate) / stepDays))
    while (maxStep > 0 && instantAt(maxStep) > toMs) maxStep -= 1
    const startStep = Math.max(0, maxStep - bound + 1)
    for (let step = startStep; step <= maxStep; step += 1) {
      const instant = instantAt(step)
      if (instant >= anchorMs && instant <= toMs) instants.push(instant)
    }
  }
  return instants.map((instant) => new Date(instant))
}

/** True when the instant is an occurrence of the binding's rule at or after its anchor. */
export function isExpectedOccurrence(
  frequency: Frequency,
  timeZone: string,
  anchorAt: string | number | Date,
  instant: string | number | Date,
): boolean {
  const instantMs = parseInstantMs(instant)
  const anchorMs = parseInstantMs(anchorAt)
  if (instantMs === undefined || anchorMs === undefined || instantMs < anchorMs) return false
  if (instantMs % 1000 !== 0) return false
  const parts = zonedParts(new Date(instantMs), timeZone)
  if (parts.hour !== 9 || parts.minute !== 0 || parts.second !== 0) return false
  const date: LocalDate = { year: parts.year, month: parts.month, day: parts.day }
  if (isoWeekday(date) !== 1) return false
  const anchorDate = localDateOf(anchorMs, timeZone)
  const difference = daysBetween(anchorDate, date)
  if (difference < 0) return false
  if (frequency === 'weekly') return true
  if (frequency === 'biweekly') return difference % 14 === 0
  const first = firstMondayOfMonth(date.year, date.month)
  return first.year === date.year && first.month === date.month && first.day === date.day
}

/** Stable revision hash for a binding's frequency, time zone, and anchor. */
export function scheduleRevision(
  frequency: Frequency,
  timeZone: string,
  anchorAt: string | number | Date,
): string {
  const normalized =
    typeof anchorAt === 'string'
      ? anchorAt
      : parseInstantMs(anchorAt) === undefined
        ? String(anchorAt)
        : new Date(parseInstantMs(anchorAt) as number).toISOString()
  return createHash('sha256')
    .update(`${frequency}|${timeZone}|${normalized}`)
    .digest('hex')
    .slice(0, 24)
}
