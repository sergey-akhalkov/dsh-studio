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
  private readonly spans: { phase: string; start: number; end?: number }[] = []
  private dropped = 0

  constructor(now: () => number) {
    this.now = now
  }

  /** Open one phase; the same name may be opened again after it closed. */
  begin(phase: string): void {
    if (this.spans.length >= MAX_PHASE_SPANS) {
      this.dropped += 1
      return
    }
    this.spans.push({ phase, start: this.now() })
  }

  /** Close the newest unfinished span of one phase; an unopened name is ignored. */
  end(phase: string): void {
    const at = this.now()
    for (let index = this.spans.length - 1; index >= 0; index -= 1) {
      const span = this.spans[index]
      if (span === undefined || span.phase !== phase || span.end !== undefined) continue
      this.spans[index] = { phase: span.phase, start: span.start, end: at }
      return
    }
  }

  /** Pair one phase around work; a throwing or abandoned body still closes it. */
  async measure<T>(phase: string, work: () => Promise<T>): Promise<T> {
    this.begin(phase)
    try {
      return await work()
    } finally {
      this.end(phase)
    }
  }

  /** A phase whose start has no end: the step was cut off before it finished. */
  unfinished(): boolean {
    return this.spans.some((span) => span.end === undefined)
  }

  /** The bounded pairs, plus whether a mark beyond the bound was dropped. */
  snapshot(): { readonly spans: readonly PhaseSpan[]; readonly dropped: boolean } {
    return { spans: this.spans.map((span) => ({ ...span })), dropped: this.dropped > 0 }
  }

  /** How many pairs the trace holds, for the flush's own bound. */
  size(): number {
    return this.spans.length
  }
}
