import type { AreaWatermarks, JournalRecord } from './runtime/contracts.js'
import { eventArea } from './runtime/event-intake.js'
import type { OutboxEntry } from './runtime/journal.js'
import {
  compareShadowOutcomes,
  normalizeShadowOutcome,
  type ShadowComparison,
  type ShadowOutcome,
  type ShadowParityReport,
} from './runtime/shadow.js'

/**
 * Host-facing shadow differential observation and downgrade readiness.
 * Evaluators are injected pure functions; this module performs no I/O, never
 * invokes reviewers, never publishes evidence and never mutates authority.
 */

const EMPTY_OUTCOME: ShadowOutcome = Object.freeze({
  triggers: Object.freeze({}),
  decisions: Object.freeze({}),
  obligations: Object.freeze([]),
})
const MAX_FAILURE_MESSAGE = 200

export type ShadowEvaluatorSide = 'legacy' | 'runtime'

export interface ShadowEvaluatorFailure {
  readonly side: ShadowEvaluatorSide
  readonly message: string
}

/** Pure outcome evaluators over one already-normalized event. */
export interface ShadowEvaluators<E> {
  readonly legacy: (event: Readonly<E>) => ShadowOutcome
  readonly runtime: (event: Readonly<E>) => ShadowOutcome
}

export type ShadowObservationPointKind = 'trigger' | 'decision'

export interface ShadowObservationPoint {
  readonly kind: ShadowObservationPointKind
  /** The host trigger or decision point id that produced this observation. */
  readonly id: string
}

export interface ShadowObservationRecord {
  readonly eventId: string
  readonly observedAt: number
  readonly equal: boolean
  readonly comparison: ShadowComparison
  readonly failures: readonly ShadowEvaluatorFailure[]
  readonly point?: ShadowObservationPoint
}

export interface ShadowObservationReport extends ShadowParityReport {
  readonly failed: number
  /** True only after at least one observation with no drift and no evaluator failure. */
  readonly verified: boolean
}

export interface ShadowObserverOptions {
  readonly capacity?: number
  readonly now?: () => number
}

/**
 * Safe wrapper/recorder for shadow mode. Both evaluators receive the same
 * normalized event and must return pure outcomes; evaluator failures are
 * isolated in the record instead of reaching the host path. Records stay in
 * memory within the configured capacity.
 */
export class ShadowObserver {
  private readonly entries: ShadowObservationRecord[] = []
  private readonly capacity: number
  private readonly now: () => number

  constructor(options: ShadowObserverOptions = {}) {
    const requested = options.capacity ?? 256
    this.capacity = Number.isFinite(requested) ? Math.max(1, Math.floor(requested)) : 256
    this.now = options.now ?? (() => Date.now())
  }

  observe<E extends { readonly eventId: string }>(
    event: E,
    evaluators: ShadowEvaluators<E>,
    point?: ShadowObservationPoint,
  ): ShadowObservationRecord {
    const failures: ShadowEvaluatorFailure[] = []
    const evaluate = (side: ShadowEvaluatorSide, evaluator: unknown): ShadowOutcome => {
      try {
        if (typeof evaluator !== 'function') {
          failures.push({ side, message: 'shadow evaluator must be a function' })
          return EMPTY_OUTCOME
        }
        const outcome: unknown = (evaluator as (event: Readonly<E>) => unknown)(event)
        if (isThenable(outcome)) {
          // Contain a rejected thenable so an async evaluator never becomes an unhandled rejection.
          void Promise.resolve(outcome).catch(() => undefined)
          failures.push({ side, message: 'shadow evaluators must be synchronous' })
          return EMPTY_OUTCOME
        }
        if (!isShadowOutcome(outcome)) {
          failures.push({ side, message: 'evaluator returned an invalid shadow outcome' })
          return EMPTY_OUTCOME
        }
        return normalizeShadowOutcome(outcome)
      } catch (error) {
        failures.push({ side, message: failureMessage(error) })
        return EMPTY_OUTCOME
      }
    }
    const supplied: Partial<ShadowEvaluators<E>> =
      typeof evaluators === 'object' && evaluators !== null ? evaluators : {}
    const legacy = evaluate('legacy', supplied.legacy)
    const runtime = evaluate('runtime', supplied.runtime)
    const eventId = readEventId(event)
    const comparison = compareShadowOutcomes(eventId, legacy, runtime)
    const normalizedPoint =
      point !== undefined &&
      (point.kind === 'trigger' || point.kind === 'decision') &&
      typeof point.id === 'string' &&
      point.id.length > 0
        ? Object.freeze({ kind: point.kind, id: point.id })
        : undefined
    const record: ShadowObservationRecord = Object.freeze({
      eventId,
      observedAt: this.now(),
      equal: comparison.equal && failures.length === 0,
      comparison,
      failures: Object.freeze(failures),
      ...(normalizedPoint === undefined ? {} : { point: normalizedPoint }),
    })
    if (this.entries.length >= this.capacity) this.entries.shift()
    this.entries.push(record)
    return record
  }

  records(): readonly ShadowObservationRecord[] {
    return [...this.entries]
  }

  report(): ShadowObservationReport {
    const compared = this.entries.length
    const equal = this.entries.reduce((count, entry) => count + (entry.equal ? 1 : 0), 0)
    const mismatched = compared - equal
    const failed = this.entries.reduce(
      (count, entry) => count + (entry.failures.length > 0 ? 1 : 0),
      0,
    )
    return {
      compared,
      equal,
      mismatched,
      failed,
      parity: compared === 0 ? 1 : equal / compared,
      verified: compared > 0 && equal === compared,
      differences: this.entries.filter((entry) => !entry.equal).map((entry) => entry.comparison),
    }
  }

  clear(): void {
    this.entries.length = 0
  }
}

/** A persisted event whose area has not reached the settled watermark. */
export interface RuntimeObligationEvent {
  readonly eventId: string
  readonly area: string
  readonly sequence: number
  readonly mandatory: boolean
}

/** Read-only durable runtime obligations relevant to rollback/downgrade. */
export interface RuntimeObligationSnapshot {
  readonly pendingEvents: readonly RuntimeObligationEvent[]
  readonly pendingOutbox: readonly string[]
  readonly unresolvedEventIds: readonly string[]
  readonly journalReadable: boolean
}

export interface RuntimeObligationInput {
  readonly records: readonly JournalRecord[]
  readonly watermarks: Readonly<Record<string, AreaWatermarks>>
  readonly pendingOutbox: readonly OutboxEntry[]
  readonly unresolvedEventIds?: readonly string[]
  readonly journalReadable?: boolean
}

/** Derive unfinished durable obligations from journal/projection state without writing. */
export function collectRuntimeObligations(
  input: RuntimeObligationInput,
): RuntimeObligationSnapshot {
  const pendingEvents: RuntimeObligationEvent[] = []
  for (const record of input.records) {
    const { event } = record
    const area = eventArea(event)
    if (event.sequence <= (input.watermarks[area]?.settledSequence ?? 0)) continue
    pendingEvents.push({
      eventId: event.eventId,
      area,
      sequence: event.sequence,
      mandatory: event.mandatory === true,
    })
  }
  pendingEvents.sort(
    (left, right) =>
      left.area.localeCompare(right.area) ||
      left.sequence - right.sequence ||
      left.eventId.localeCompare(right.eventId),
  )
  return {
    pendingEvents,
    pendingOutbox: [...new Set(input.pendingOutbox.map((entry) => entry.id))].sort(),
    unresolvedEventIds: [...new Set(input.unresolvedEventIds ?? [])].sort(),
    journalReadable: input.journalReadable ?? true,
  }
}

export type DowngradeMode = 'normal' | 'controlled-recovery'

export interface DowngradeAssessment {
  readonly mode: DowngradeMode
  /** True only when no unfinished runtime obligation blocks legacy ownership. */
  readonly allowed: boolean
  readonly blockers: readonly string[]
  readonly action: string
}

const NORMAL_DOWNGRADE_ACTION = 'legacy ownership may resume; signed JSON/HMAC runs are unchanged'
const RECOVERY_ACTION =
  'keep legacy ownership paused; reconcile the listed runtime obligations or complete controlled recovery before downgrading'

/**
 * Fail-closed downgrade policy: normal rollback is refused while any durable
 * runtime obligation is unfinished or the journal cannot be proven readable.
 * The obligations are never rewritten or discarded here.
 */
export function assessDowngrade(obligations: RuntimeObligationSnapshot): DowngradeAssessment {
  const blockers: string[] = []
  if (!obligations.journalReadable) blockers.push('journal-unreadable')
  const pendingEvents = new Map<string, boolean>()
  for (const event of obligations.pendingEvents) {
    pendingEvents.set(event.eventId, (pendingEvents.get(event.eventId) ?? false) || event.mandatory)
  }
  for (const [eventId, mandatory] of pendingEvents) {
    blockers.push(`${mandatory ? 'unsettled-mandatory-event' : 'unsettled-event'}:${eventId}`)
  }
  for (const id of new Set(obligations.pendingOutbox)) blockers.push(`outbox:${id}`)
  for (const id of new Set(obligations.unresolvedEventIds)) blockers.push(`unresolved-event:${id}`)
  const allowed = blockers.length === 0
  return {
    mode: allowed ? 'normal' : 'controlled-recovery',
    allowed,
    blockers,
    action: allowed ? NORMAL_DOWNGRADE_ACTION : RECOVERY_ACTION,
  }
}

function isThenable(value: unknown): value is PromiseLike<unknown> {
  return (
    (typeof value === 'object' || typeof value === 'function') &&
    value !== null &&
    typeof (value as { readonly then?: unknown }).then === 'function'
  )
}

function isShadowOutcome(value: unknown): value is ShadowOutcome {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  const record = value as Record<string, unknown>
  return (
    isStringRecord(record.triggers) &&
    isStringRecord(record.decisions) &&
    Array.isArray(record.obligations) &&
    record.obligations.every((entry) => typeof entry === 'string')
  )
}

function isStringRecord(value: unknown): value is Readonly<Record<string, string>> {
  return (
    typeof value === 'object' &&
    value !== null &&
    !Array.isArray(value) &&
    Object.values(value).every((entry) => typeof entry === 'string')
  )
}

function failureMessage(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error)
  return raw.length <= MAX_FAILURE_MESSAGE ? raw : `${raw.slice(0, MAX_FAILURE_MESSAGE - 1)}…`
}

function readEventId(value: unknown): string {
  if (typeof value === 'object' && value !== null) {
    const eventId = (value as { readonly eventId?: unknown }).eventId
    if (typeof eventId === 'string' && eventId.length > 0) return eventId
  }
  return '<invalid-event>'
}
