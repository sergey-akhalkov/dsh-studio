/**
 * Paired phase timing for one recorded step. Every mark shares the journal's
 * clock and one bounded journal record per step carries the pairs, so a reader
 * can tell waiting from work and an unfinished phase stays visibly unfinished
 * instead of reading as a fast one.
 */

/** One paired mark; `end` is absent while the phase is unfinished. */
export interface PhaseSpan {
  readonly phase: string
  readonly start: number
  readonly end?: number
}

/** Spans one step record keeps; a later mark is counted, never summarized. */
export const MAX_PHASE_SPANS = 32

/** Phase names the Workflows plugin journals and the surface documents. */
export const PHASE_NAMES = [
  'queue-wait',
  'history-seeding',
  'history-verification',
  'shared-wait',
  'shared-hold',
  'intent',
  'fingerprint',
  'recorder',
] as const

/** The plugin-owned phases shown even when an older step recorded none. */
export const MANDATORY_PHASES = [
  ...PHASE_NAMES,
  'listener:agent/pre-step:before',
  'listener:agent/pre-step:after',
] as const

const LISTENER_PHASE = /^listener:[a-z0-9][a-z0-9./-]{0,79}:(?:before|after)$/u
const PHASE_NAME = /^[a-z0-9][a-z0-9./:_-]{0,79}$/u

/** Whether a phase name is one this surface documents or a bounded listener pair. */
export function isKnownPhase(phase: string): boolean {
  return (PHASE_NAMES as readonly string[]).includes(phase) || LISTENER_PHASE.test(phase)
}

/**
 * Keep only bounded, documented phase pairs. Unknown names, stray fields, and
 * non-finite marks are dropped at the read boundary, never rendered.
 */
export function sanitizePhaseSpans(input: unknown): PhaseSpan[] {
  if (!Array.isArray(input)) return []
  const spans: PhaseSpan[] = []
  for (const raw of input) {
    if (spans.length >= MAX_PHASE_SPANS) break
    if (typeof raw !== 'object' || raw === null) continue
    const value = raw as Record<string, unknown>
    if (typeof value.phase !== 'string' || !PHASE_NAME.test(value.phase)) continue
    if (!isKnownPhase(value.phase)) continue
    if (typeof value.start !== 'number' || !Number.isFinite(value.start) || value.start < 0) {
      continue
    }
    if (value.end !== undefined) {
      if (typeof value.end !== 'number' || !Number.isFinite(value.end) || value.end < value.start) {
        continue
      }
      spans.push({ phase: value.phase, start: value.start, end: value.end })
    } else {
      spans.push({ phase: value.phase, start: value.start })
    }
  }
  return spans
}

/** The phase a listener's own work before its delegation is recorded under. */
export function listenerBeforePhase(event: string): string {
  return `listener:${event}:before`
}

/** The phase a listener's own work after its delegation is recorded under. */
export function listenerAfterPhase(event: string): string {
  return `listener:${event}:after`
}

/**
 * The mutable pairs of one step. A trace is started by the step's own listener
 * and closed by the flush that journals it; work recorded after the flush is
 * dropped rather than mixed into another step.
 */
export class PhaseTrace {
  private readonly now: () => number
  private readonly spans: { id: number; phase: string; start: number; end?: number }[] = []
  private nextId = 1
  private dropped = 0

  constructor(now: () => number) {
    this.now = now
  }

  /**
   * Open one phase and return its operation id. Closing by id pairs the exact
   * operation even when two operations of one phase overlap.
   */
  begin(phase: string): number {
    const id = this.nextId
    this.nextId += 1
    if (this.spans.length >= MAX_PHASE_SPANS) {
      this.dropped += 1
      return id
    }
    this.spans.push({ id, phase, start: this.now() })
    return id
  }

  /** Close one operation by id, or the newest unfinished span of a phase name. */
  end(target: string | number): void {
    const at = this.now()
    if (typeof target === 'number') {
      const index = this.spans.findIndex((span) => span.id === target && span.end === undefined)
      if (index === -1) return
      const span = this.spans[index]
      if (span === undefined) return
      this.spans[index] = { id: span.id, phase: span.phase, start: span.start, end: at }
      return
    }
    for (let index = this.spans.length - 1; index >= 0; index -= 1) {
      const span = this.spans[index]
      if (span === undefined || span.phase !== target || span.end !== undefined) continue
      this.spans[index] = { id: span.id, phase: span.phase, start: span.start, end: at }
      return
    }
  }

  /** Pair one phase around work; a throwing or abandoned body still closes it. */
  async measure<T>(phase: string, work: () => Promise<T>): Promise<T> {
    const operation = this.begin(phase)
    try {
      return await work()
    } finally {
      this.end(operation)
    }
  }

  /** A phase whose start has no end: the step was cut off before it finished. */
  unfinished(): boolean {
    return this.spans.some((span) => span.end === undefined)
  }

  /** The bounded pairs, plus whether a mark beyond the bound was dropped. */
  snapshot(): { readonly spans: readonly PhaseSpan[]; readonly dropped: boolean } {
    return {
      spans: this.spans.map((span) => ({
        phase: span.phase,
        start: span.start,
        ...(span.end === undefined ? {} : { end: span.end }),
      })),
      dropped: this.dropped > 0,
    }
  }

  /** How many pairs the trace holds, for the flush's own bound. */
  size(): number {
    return this.spans.length
  }
}
