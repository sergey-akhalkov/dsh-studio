import { describe, expect, it } from 'vitest'
import {
  type Candidate,
  type CandidateEntry,
  costOf,
  estimateImpact,
  evaluateCandidate,
  type FactorName,
  type FactorScore,
  type Factors,
  type MeasurementGap,
  measurementGapQualifies,
  rankCandidates,
  rankMeasurementGaps,
  register,
  type SupportedRange,
  selectBaseline,
} from '../src/host/performance-ranking.ts'

const MINUTE = 60_000

function score(value: 0 | 1 | 2 | 3): FactorScore {
  return { score: value, evidence: `evidence-${String(value)}` }
}

const FULL_FACTORS: Factors = {
  Q: score(3),
  A: score(3),
  S: score(2),
  G: score(1),
  E: score(1),
  R: score(1),
  F: score(1),
}

function withoutFactors(...names: readonly FactorName[]): Factors {
  const copy: Partial<Record<FactorName, FactorScore>> = {}
  for (const name of Object.keys(FULL_FACTORS) as FactorName[]) {
    if (!names.includes(name)) {
      const value = FULL_FACTORS[name]
      if (value !== undefined) copy[name] = value
    }
  }
  return copy
}

function range(lowerMinutes: number, upperMinutes: number): SupportedRange {
  return { lowerMs: lowerMinutes * MINUTE, upperMs: upperMinutes * MINUTE }
}

function candidate(overrides: Partial<Candidate> & { readonly id: string }): Candidate {
  return {
    type: 'optimization',
    component: 'workflows',
    lossClass: 'owner-wait',
    mechanism: `mechanism-${overrides.id}`,
    claim: 'direct',
    occurrences: 5,
    samples: 3,
    tasks: ['task-1'],
    sources: ['sessions'],
    percentiles: { p50: 10 * MINUTE, p90: 11 * MINUTE, p95: 12 * MINUTE },
    baseline: { durationMs: 5 * MINUTE, source: 'controlled' },
    impact: { confirmed: range(5, 5), engineeringMs: 100 * MINUTE },
    factors: FULL_FACTORS,
    coverage: 1,
    refs: ['evidence'],
    verification: 'compare the next comparable window',
    ...overrides,
  }
}

function entryFor(entries: readonly CandidateEntry[], id: string): CandidateEntry {
  const entry = entries.find((candidateEntry) => candidateEntry.candidate.id === id)
  if (entry === undefined) throw new Error(`missing register entry ${id}`)
  return entry
}

function permutations<T>(items: readonly T[]): T[][] {
  if (items.length <= 1) return [[...items]]
  return items.flatMap((item, index) =>
    permutations([...items.slice(0, index), ...items.slice(index + 1)]).map((rest) => [
      item,
      ...rest,
    ]),
  )
}

describe('performance evidence thresholds', () => {
  it('enforces the direct, comparative, and statistical sample thresholds', () => {
    expect(evaluateCandidate(candidate({ id: 'direct' })).level).toBe('verified')
    const directShort = evaluateCandidate(candidate({ id: 'direct-short', samples: 2 }))
    expect(directShort.level).toBe('signal')
    expect(directShort.gate).toContain('insufficient-samples')

    const comparative = candidate({
      id: 'comparative',
      claim: 'comparative',
      occurrences: 10,
      samples: 10,
      baselineSamples: 10,
    })
    expect(evaluateCandidate(comparative).level).toBe('verified')
    const asymmetric = evaluateCandidate({
      ...comparative,
      id: 'comparative-asymmetric',
      samples: 40,
      baselineSamples: 6,
    })
    expect(asymmetric.level).toBe('signal')
    expect(asymmetric.gate).toContain('insufficient-baseline-samples')

    const statistical = candidate({
      id: 'statistical',
      claim: 'statistical',
      occurrences: 20,
      samples: 20,
      baselineSamples: 20,
    })
    expect(evaluateCandidate(statistical).level).toBe('verified')
    const statisticalShort = evaluateCandidate({
      ...statistical,
      id: 'statistical-short',
      samples: 19,
    })
    expect(statisticalShort.gate).toContain('insufficient-samples')
  })

  it('counts repeated operations as occurrences, not independent runs', () => {
    const repeated = evaluateCandidate(candidate({ id: 'repeated', occurrences: 500, samples: 1 }))
    expect(repeated.level).toBe('signal')
    expect(repeated.gate).toContain('insufficient-samples')
    const independent = evaluateCandidate(
      candidate({ id: 'independent', occurrences: 500, samples: 3 }),
    )
    expect(independent.level).toBe('verified')
  })

  it('withholds a candidate below 80% coverage or above 25% uncertainty', () => {
    expect(evaluateCandidate(candidate({ id: 'covered', coverage: 0.8 })).level).toBe('verified')
    const partial = evaluateCandidate(candidate({ id: 'partial', coverage: 0.79 }))
    expect(partial.level).toBe('measured')
    expect(partial.gate).toContain('coverage')

    expect(estimateImpact(range(9, 15))?.uncertainty).toBeCloseTo(0.25)
    const edge = evaluateCandidate(
      candidate({
        id: 'uncertainty-edge',
        impact: { confirmed: range(9, 15), engineeringMs: 10 * MINUTE },
      }),
    )
    expect(edge.level).toBe('verified')
    const wide = evaluateCandidate(
      candidate({
        id: 'uncertainty-wide',
        impact: { confirmed: range(9, 16), engineeringMs: 10 * MINUTE },
      }),
    )
    expect(wide.level).toBe('measured')
    expect(wide.gate).toContain('uncertainty')
    expect(estimateImpact(range(0, 0))).toBeUndefined()
  })

  it('ranks an unattainable budget below a controlled baseline', () => {
    const budget = { durationMs: MINUTE, source: 'budget' as const }
    const unsupported = evaluateCandidate(candidate({ id: 'budget', baseline: budget }))
    expect(unsupported.level).toBe('signal')
    expect(unsupported.gate).toContain('baseline-unsupported')

    const attainable = { ...budget, attainable: true }
    expect(
      evaluateCandidate(candidate({ id: 'budget-attainable', baseline: attainable })).level,
    ).toBe('verified')
    expect(
      selectBaseline([attainable, { durationMs: 2 * MINUTE, source: 'controlled' }])?.source,
    ).toBe('controlled')
  })

  it('keeps a candidate short of the publication gate when a factor has no evidence', () => {
    const withoutQuality = evaluateCandidate(
      candidate({ id: 'no-quality', factors: withoutFactors('Q') }),
    )
    expect(withoutQuality.level).toBe('measured')
    expect(withoutQuality.gate).toContain('quality')

    const withoutCause = evaluateCandidate(
      candidate({ id: 'no-cause', factors: withoutFactors('A') }),
    )
    expect(withoutCause.gate).toContain('cause-confidence')

    const noVerification = evaluateCandidate({
      ...candidate({ id: 'no-verification' }),
      verification: undefined,
    })
    expect(noVerification.gate).toContain('verification')

    expect(costOf(candidate({ id: 'full-cost' }))).toBe(6)
    expect(costOf(candidate({ id: 'no-cost', factors: withoutFactors('E') }))).toBeUndefined()

    const background = evaluateCandidate(
      candidate({ id: 'background', impact: { engineeringMs: 10 * MINUTE } }),
    )
    expect(background.level).toBe('measured')
    expect(background.gate).toContain('owner-unmeasured')
  })

  it('requires non-empty evidence for every factor value', () => {
    const emptyCause = evaluateCandidate(
      candidate({
        id: 'empty-cause',
        factors: { ...FULL_FACTORS, A: { score: 3, evidence: '   ' } },
      }),
    )
    expect(emptyCause.gate).toContain('cause-confidence')
    expect(emptyCause.level).not.toBe('verified')
    const emptyCost = candidate({
      id: 'empty-cost',
      factors: { ...FULL_FACTORS, E: { score: 1, evidence: '' } },
    })
    expect(costOf(emptyCost)).toBeUndefined()
  })

  it('counts a shared mechanism once and keeps the rejected symptom', () => {
    const low = candidate({ id: 'low', mechanism: 'shared', impact: { confirmed: range(2, 2) } })
    const high = candidate({ id: 'high', mechanism: 'shared', impact: { confirmed: range(9, 9) } })
    const entries = register([low, high])
    expect(entryFor(entries, 'high').representative).toBe(true)
    expect(entryFor(entries, 'high').sharedWith).toEqual(['low'])
    expect(entryFor(entries, 'low').representative).toBe(false)
    expect(entryFor(entries, 'low').gate).toContain('shared-cause')

    const ranking = rankCandidates(entries)
    expect(ranking.band).toEqual(['high'])
    expect(ranking.order).toHaveLength(1)
    expect(ranking.winner?.candidate.id).toBe('high')
  })

  it('never lets an unmeasured symptom displace a measured representative', () => {
    const signal = candidate({
      id: 'signal',
      mechanism: 'shared',
      baseline: undefined,
      impact: { confirmed: range(50, 50) },
    })
    const measured = candidate({ id: 'measured', mechanism: 'shared' })
    const entries = register([signal, measured])
    expect(entryFor(entries, 'measured').representative).toBe(true)
    expect(entryFor(entries, 'signal').representative).toBe(false)
  })
})

describe('performance ranking', () => {
  it('selects confirmed mode when every material contender has direct evidence', () => {
    const entries = register([
      candidate({ id: 'small', impact: { confirmed: range(5, 5) } }),
      candidate({ id: 'large', impact: { confirmed: range(9, 9) } }),
    ])
    const ranking = rankCandidates(entries)
    expect(ranking.mode).toBe('confirmed')
    expect(ranking.winner?.candidate.id).toBe('large')
  })

  it('uses estimated mode for the whole comparison and keeps confirmed values visible', () => {
    const withConfirmed = candidate({
      id: 'both',
      impact: { confirmed: range(5, 5), estimated: range(9, 9) },
    })
    const estimatedOnly = candidate({ id: 'estimated', impact: { estimated: range(7, 7) } })
    const entries = register([withConfirmed, estimatedOnly])
    const ranking = rankCandidates(entries)
    expect(ranking.mode).toBe('estimated')
    expect(ranking.winner?.candidate.id).toBe('both')
    expect(entryFor(entries, 'both').candidate.impact?.confirmed).toEqual(range(5, 5))
  })

  it('refuses to rank when the material contenders use different owner metrics', () => {
    const entries = register([
      candidate({ id: 'confirmed', impact: { confirmed: range(10, 10) } }),
      candidate({ id: 'estimated', impact: { estimated: range(10, 10) } }),
    ])
    const ranking = rankCandidates(entries)
    expect(ranking.mode).toBe('insufficient')
    expect(ranking.order).toEqual([])
    expect(ranking.winner).toBeUndefined()
  })

  it('uses the supported bounds symmetrically when one candidate cannot affect the winner', () => {
    const measured = candidate({ id: 'measured', impact: { confirmed: range(3, 3) } })
    const cheap = candidate({
      id: 'cheap',
      impact: { estimated: range(9, 9) },
      factors: {
        Q: score(3),
        A: score(3),
        S: score(2),
        G: score(1),
        E: score(0),
        R: score(0),
        F: score(0),
      },
    })
    const ranking = rankCandidates(register([measured, cheap]))
    expect(ranking.mode).toBe('estimated')
    expect(ranking.winner?.candidate.id).toBe('cheap')
  })

  it('does not let a weak confirmed-only candidate block the mode of comparable leaders', () => {
    const both = candidate({
      id: 'both',
      impact: { confirmed: range(20, 20), estimated: range(20, 20) },
    })
    const estimatedLeader = candidate({ id: 'estimated', impact: { estimated: range(20, 20) } })
    const weak = candidate({ id: 'weak', impact: { confirmed: range(1, 1) } })
    const ranking = rankCandidates(register([both, estimatedLeader, weak]))
    expect(ranking.mode).toBe('estimated')
    expect(ranking.winner?.candidate.id).toBe('both')
    expect(ranking.order.map((entry) => entry.candidate.id)).not.toContain('weak')
  })

  it('ignores an immaterial estimated-only candidate when direct evidence covers the material leader', () => {
    const leader = candidate({
      id: 'leader',
      impact: { confirmed: range(20, 20), estimated: range(20, 20) },
    })
    const minor = candidate({ id: 'minor', impact: { estimated: range(1, 1) } })
    const ranking = rankCandidates(register([leader, minor]))
    expect(ranking.mode).toBe('confirmed')
    expect(ranking.winner?.candidate.id).toBe('leader')
    const directLeader = candidate({
      id: 'direct-leader',
      impact: { confirmed: range(20, 20) },
    })
    const directRanking = rankCandidates(register([directLeader, minor]))
    expect(directRanking.mode).toBe('confirmed')
    expect(directRanking.winner?.candidate.id).toBe('direct-leader')
  })

  it('keeps every measured candidate in a full deterministic order beyond the band', () => {
    const leader = candidate({ id: 'leader', impact: { confirmed: range(20, 20) } })
    const second = candidate({ id: 'second', impact: { confirmed: range(5, 5) } })
    const ranking = rankCandidates(register([second, leader]))
    expect(ranking.band).toEqual(['leader'])
    expect(ranking.fullOrder.map((entry) => entry.candidate.id)).toEqual(['leader', 'second'])
  })

  it('refuses an optimization when the selected estimated range breaks the uncertainty gate', () => {
    const wide = candidate({
      id: 'wide',
      impact: {
        confirmed: range(10, 10),
        estimated: range(10, 110),
        engineeringMs: 200 * MINUTE,
      },
    })
    const narrow = candidate({
      id: 'narrow',
      impact: { estimated: range(9, 11), engineeringMs: 200 * MINUTE },
    })
    const entries = register([wide, narrow])
    const ranking = rankCandidates(entries)
    expect(ranking.mode).toBe('estimated')
    const wideEntry = ranking.fullOrder.find((entry) => entry.candidate.id === 'wide')
    expect(wideEntry?.level).toBe('measured')
    expect(wideEntry?.gate).toContain('uncertainty')
  })

  it('separates the owner ordering from the throughput ordering', () => {
    const ownerLeader = candidate({
      id: 'owner',
      impact: { confirmed: range(9, 9), engineeringMs: 10 * MINUTE },
    })
    const engineeringLeader = candidate({
      id: 'engineering',
      impact: { confirmed: range(5, 5), engineeringMs: 200 * MINUTE },
    })
    const ranking = rankCandidates(register([ownerLeader, engineeringLeader]))
    expect(ranking.winner?.candidate.id).toBe('owner')
    expect(ranking.throughputWinner?.candidate.id).toBe('engineering')
  })

  it.each(permutations(['a', 'b', 'c']).map((order) => [order]))(
    'selects the same band winner for the input order %j',
    (order) => {
      const impacts: Readonly<Record<string, [number, number]>> = {
        a: [8, 12],
        b: [11, 15],
        c: [14, 18],
      }
      const candidates = order.map((id) => {
        const bounds = impacts[id]
        if (bounds === undefined) throw new Error(`missing bounds for ${id}`)
        return candidate({ id, impact: { confirmed: range(bounds[0], bounds[1]) } })
      })
      const ranking = rankCandidates(register(candidates))
      expect(ranking.winner?.candidate.id).toBe('c')
      expect(ranking.band).toEqual(['c', 'b'])
    },
  )

  it('breaks a complete tie by the stable candidate identity', () => {
    const left = candidate({ id: 'a' })
    const right = candidate({ id: 'b' })
    for (const order of permutations([left, right])) {
      expect(rankCandidates(register(order)).winner?.candidate.id).toBe('a')
    }
  })

  it('sorts an unknown optional factor after a measured value', () => {
    const known = candidate({ id: 'known' })
    const unknown = candidate({ id: 'unknown', factors: withoutFactors('G') })
    for (const order of permutations([known, unknown])) {
      expect(rankCandidates(register(order)).winner?.candidate.id).toBe('known')
    }
    const cheapUnknown = candidate({
      id: 'cheap-unknown',
      factors: withoutFactors('E'),
      impact: { confirmed: range(5, 5) },
    })
    expect(rankCandidates(register([cheapUnknown, known])).winner?.candidate.id).toBe('known')
  })

  it('keeps ROI as supporting evidence behind owner impact', () => {
    const cheap = candidate({
      id: 'cheap',
      impact: { confirmed: range(9, 10) },
      factors: {
        Q: score(3),
        A: score(3),
        S: score(2),
        G: score(1),
        E: score(0),
        R: score(0),
        F: score(0),
      },
    })
    const impactful = candidate({
      id: 'impactful',
      impact: { confirmed: range(10, 10) },
      factors: {
        Q: score(3),
        A: score(3),
        S: score(2),
        G: score(1),
        E: score(1),
        R: score(1),
        F: score(1),
      },
    })
    const ranking = rankCandidates(register([cheap, impactful]))
    expect(ranking.winner?.candidate.id).toBe('impactful')
    const cheapEntry = ranking.order.find((entry) => entry.candidate.id === 'cheap')
    const impactfulEntry = ranking.winner
    expect(cheapEntry?.ownerRoi).toBeGreaterThan(impactfulEntry?.ownerRoi ?? 0)
  })
})

describe('measurement gap ranking', () => {
  const baseGap: MeasurementGap = {
    id: 'gap',
    exposureMs: 100 * MINUTE,
    blockedDecision: 'decide the review admission target',
    missingMeasurement: 'review request-to-admission latency',
    checkedSources: ['reviews', 'sessions'],
    acceptance: ['record the admission timestamp for one window'],
  }

  it('ranks duration-weighted coverage by unobserved exposure', () => {
    const ranked = rankMeasurementGaps([
      { ...baseGap, id: 'duration', coverage: { kind: 'duration', value: 0.8 } },
      {
        ...baseGap,
        id: 'count',
        coverage: { kind: 'count', value: 0.5 },
        knownDurationsMs: 40 * MINUTE,
      },
    ])
    expect(ranked.map((entry) => entry.id)).toEqual(['count', 'duration'])
    expect(ranked[0]?.unmeasuredExposureMs).toBe(40 * MINUTE)
    expect(ranked[1]?.unmeasuredExposureMs).toBeCloseTo(20 * MINUTE)
    expect(ranked[1]?.basis).toBe('duration-weighted')
    expect('recoverableMs' in (ranked[0] ?? {})).toBe(false)
  })

  it('drops a gap without observed cost or a bounded acceptance test', () => {
    expect(measurementGapQualifies(baseGap)).toBe(true)
    expect(measurementGapQualifies({ ...baseGap, exposureMs: 0 })).toBe(false)
    expect(measurementGapQualifies({ ...baseGap, acceptance: [] })).toBe(false)
    expect(measurementGapQualifies({ ...baseGap, blockedDecision: ' ' })).toBe(false)
    expect(rankMeasurementGaps([{ ...baseGap, acceptance: [] }])).toEqual([])
    expect(rankMeasurementGaps([baseGap])).toEqual([])
  })

  it('keeps the identity decisive for equal exposure', () => {
    const coverage = { kind: 'duration' as const, value: 0.5 }
    const ranked = rankMeasurementGaps([
      { ...baseGap, id: 'b', coverage },
      { ...baseGap, id: 'a', coverage },
    ])
    expect(ranked.map((entry) => entry.id)).toEqual(['a', 'b'])
  })
})
