/**
 * Side-effect-free shadow comparison of legacy and runtime decisions on the
 * same normalized event. Outcomes must be pure values; reviewers/evidence/
 * authority are never invoked here.
 */
export interface ShadowOutcome {
  readonly triggers: Readonly<Record<string, string>>
  readonly decisions: Readonly<Record<string, string>>
  readonly obligations: readonly string[]
}

export interface ShadowDifference {
  readonly section: 'triggers' | 'decisions' | 'obligations'
  readonly key: string
  readonly legacy?: string
  readonly runtime?: string
}

export interface ShadowComparison {
  readonly eventId: string
  readonly equal: boolean
  readonly differences: readonly ShadowDifference[]
  readonly legacy: ShadowOutcome
  readonly runtime: ShadowOutcome
}

export interface ShadowParityReport {
  readonly compared: number
  readonly equal: number
  readonly mismatched: number
  readonly parity: number
  readonly differences: readonly ShadowComparison[]
}

export function normalizeShadowOutcome(outcome: ShadowOutcome): ShadowOutcome {
  const sorted = (record: Readonly<Record<string, string>>): Readonly<Record<string, string>> => {
    const result: Record<string, string> = {}
    for (const key of Object.keys(record).sort()) result[key] = String(record[key])
    return Object.freeze(result)
  }
  return Object.freeze({
    triggers: sorted(outcome.triggers),
    decisions: sorted(outcome.decisions),
    obligations: Object.freeze([...new Set(outcome.obligations.map(String))].sort()),
  })
}

export function compareShadowOutcomes(
  eventId: string,
  legacy: ShadowOutcome,
  runtime: ShadowOutcome,
): ShadowComparison {
  const left = normalizeShadowOutcome(legacy)
  const right = normalizeShadowOutcome(runtime)
  const differences: ShadowDifference[] = []
  for (const section of ['triggers', 'decisions'] as const) {
    const keys = new Set([...Object.keys(left[section]), ...Object.keys(right[section])])
    for (const key of [...keys].sort()) {
      const a = left[section][key]
      const b = right[section][key]
      if (a !== b) {
        differences.push({
          section,
          key,
          ...(a === undefined ? {} : { legacy: a }),
          ...(b === undefined ? {} : { runtime: b }),
        })
      }
    }
  }
  const obligations = new Set([...left.obligations, ...right.obligations])
  for (const item of [...obligations].sort()) {
    const a = left.obligations.includes(item)
    const b = right.obligations.includes(item)
    if (a !== b) {
      differences.push({
        section: 'obligations',
        key: item,
        legacy: String(a),
        runtime: String(b),
      })
    }
  }
  return Object.freeze({
    eventId,
    equal: differences.length === 0,
    differences: Object.freeze(differences.map((difference) => Object.freeze(difference))),
    legacy: left,
    runtime: right,
  })
}

export class ShadowComparisonRecorder {
  private readonly entries: ShadowComparison[] = []
  private readonly capacity: number

  constructor(options: { readonly capacity?: number } = {}) {
    const requested = options.capacity ?? 256
    this.capacity = Number.isFinite(requested) ? Math.max(1, Math.floor(requested)) : 256
  }

  /** Compare pure outcomes; never executes legacy or runtime effects. */
  observe(eventId: string, legacy: ShadowOutcome, runtime: ShadowOutcome): ShadowComparison {
    const comparison = compareShadowOutcomes(eventId, legacy, runtime)
    if (this.entries.length >= this.capacity) this.entries.shift()
    this.entries.push(comparison)
    return comparison
  }

  report(): ShadowParityReport {
    const compared = this.entries.length
    const equal = this.entries.reduce((count, entry) => count + (entry.equal ? 1 : 0), 0)
    const mismatched = compared - equal
    return {
      compared,
      equal,
      mismatched,
      parity: compared === 0 ? 1 : equal / compared,
      differences: this.entries.filter((entry) => !entry.equal),
    }
  }

  clear(): void {
    this.entries.length = 0
  }
}
