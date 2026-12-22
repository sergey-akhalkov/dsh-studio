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

/**
 * DSH-owned step boundaries the reader accepts from the compatible host's
 * session journal. Their names are part of the shared timing vocabulary; a
 * host that does not emit them simply leaves the phases unmeasured.
 */
export const DSH_PHASE_NAMES = [
  'turn-start-to-first-step',
  'tool-permission',
  'tools-resolve',
  'prompt-assembly',
  'after-recorder',
  'request-to-first-chunk',
] as const

/** The plugin-owned phases shown even when an older step recorded none. */
export const MANDATORY_PHASES = [
  ...PHASE_NAMES,
  ...DSH_PHASE_NAMES,
  'listener:agent/pre-step:workflows:before',
  'listener:agent/pre-step:workflows:after',
] as const

const LISTENER_PHASE =
  /^listener:[a-z0-9][a-z0-9./-]{0,79}(?::[a-z0-9][a-z0-9._/-]{0,63})?:(?:before|after)$/u
const PHASE_NAME = /^[a-z0-9][a-z0-9./:_-]{0,79}$/u
const EXECUTION_ID = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$/u

/** Whether a phase name is one this surface documents or a bounded listener pair. */
export function isKnownPhase(phase: string): boolean {
  return (
    (PHASE_NAMES as readonly string[]).includes(phase) ||
    (DSH_PHASE_NAMES as readonly string[]).includes(phase) ||
    LISTENER_PHASE.test(phase)
  )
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
export function listenerBeforePhase(event: string, listener: string): string {
  return `listener:${event}:${listener}:before`
}

/** The phase a listener's own work after its delegation is recorded under. */
export function listenerAfterPhase(event: string, listener: string): string {
  return `listener:${event}:${listener}:after`
}

/** One measured step reconstructed from DSH-owned session marks. */
export interface DshMeasuredStep {
  readonly turn: number
  readonly step: number
  readonly at: number
  readonly phases: readonly PhaseSpan[]
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function nonNegativeInteger(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : undefined
}

function timestamp(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : undefined
}

/**
 * Pair DSH-owned session marks by execution id inside one turn and step. Start
 * and end marks from separate events or already-paired span records are both
 * accepted; stray fields, unknown phases, and unmatched ends are dropped at
 * this read boundary. A start without its own end stays an unfinished span.
 */
export function measureDshPhases(input: unknown): DshMeasuredStep[] {
  if (!Array.isArray(input)) return []
  interface Bucket {
    readonly turn: number
    readonly step: number
    at: number
    readonly phases: PhaseSpan[]
    readonly open: Map<string, number>
    readonly order: number
  }
  const buckets = new Map<string, Bucket>()
  let order = 0
  let currentTurn: number | undefined
  let currentStep: number | undefined
  const bucketFor = (turn: number, step: number, at: number): Bucket => {
    const key = `${String(turn)}:${String(step)}`
    const existing = buckets.get(key)
    if (existing !== undefined) {
      existing.at = Math.max(existing.at, at)
      return existing
    }
    order += 1
    const created: Bucket = { turn, step, at, phases: [], open: new Map(), order }
    buckets.set(key, created)
    return created
  }
  for (const raw of input) {
    if (!isObject(raw)) continue
    const data = isObject(raw.data) ? raw.data : undefined
    const type = raw.type
    if (data !== undefined && type === 'turn/start') {
      const turn = nonNegativeInteger(data.turn)
      if (turn !== undefined) {
        currentTurn = turn
        currentStep = undefined
      }
      continue
    }
    if (data !== undefined && type === 'step/start') {
      const turn = nonNegativeInteger(data.turn)
      const step = nonNegativeInteger(data.step)
      if (turn !== undefined) currentTurn = turn
      if (step !== undefined) currentStep = step
      continue
    }
    const time = timestamp(raw.time)
    if (time === undefined || data === undefined) continue
    if (type === 'step/phase' || type === 'agent/step-phase') {
      const phase = data.phase
      if (typeof phase !== 'string' || !isKnownPhase(phase)) continue
      const executionId = data.executionId
      if (typeof executionId !== 'string' || !EXECUTION_ID.test(executionId)) continue
      const boundary = data.boundary
      if (boundary !== 'start' && boundary !== 'end') continue
      const turn = nonNegativeInteger(data.turn) ?? currentTurn
      const step = nonNegativeInteger(data.step) ?? currentStep
      if (turn === undefined || step === undefined) continue
      const key = `${phase}\u0000${executionId}`
      if (boundary === 'start') {
        const target = bucketFor(turn, step, time)
        if (target.open.has(key) || target.phases.length >= MAX_PHASE_SPANS) continue
        target.open.set(key, target.phases.length)
        target.phases.push({ phase, start: time })
      } else {
        const target = buckets.get(`${String(turn)}:${String(step)}`)
        if (target === undefined) continue
        const index = target.open.get(key)
        if (index === undefined) continue
        target.at = Math.max(target.at, time)
        target.open.delete(key)
        const span = target.phases[index]
        if (span === undefined || time < span.start) continue
        target.phases[index] = { phase, start: span.start, end: time }
      }
      continue
    }
    if (type === 'step/phases' || type === 'agent/step-phases') {
      const turn = nonNegativeInteger(data.turn) ?? currentTurn
      const step = nonNegativeInteger(data.step) ?? currentStep
      if (turn === undefined || step === undefined) continue
      const target = bucketFor(turn, step, time)
      for (const span of sanitizePhaseSpans(data.phases)) {
        if (target.phases.length >= MAX_PHASE_SPANS) break
        target.phases.push(span)
      }
    }
  }
  return [...buckets.values()]
    .sort((left, right) => left.order - right.order)
    .map(({ turn, step, at, phases }) => ({ turn, step, at, phases }))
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
