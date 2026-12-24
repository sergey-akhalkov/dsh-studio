import { describe, expect, it } from 'vitest'
import { summarizeObservedUsage } from '../src/host/tokenomics-accounting.ts'
import { canonicalFindingIdentity, selectNextEligible } from '../src/host/tokenomics-publication.ts'
import {
  currentExposureOf,
  dailySaving,
  evaluateBaseline,
  evaluateGuardrails,
  followUp,
  type GuardrailInput,
  qualifyCandidate,
  rankCandidates,
  rankMeasurementGaps,
  selectFinding,
} from '../src/host/tokenomics-ranking.ts'
import {
  preservedGuardrails,
  SYNTHETIC_HYPOTHESES,
  SYNTHETIC_SCORECARDS,
  syntheticUsage,
  tokenomicsCandidate,
  tokenomicsGap,
} from './fixtures/tokenomics/index.ts'

function guardrailInput(overrides: Partial<GuardrailInput> = {}): GuardrailInput {
  return {
    scorecards: [SYNTHETIC_SCORECARDS[0]],
    hypotheses: [],
    completion: {
      verifiedBefore: 0.5,
      verifiedAfter: 0.5,
      overallBefore: 0.6,
      overallAfter: 0.6,
      failedBefore: 0.1,
      failedAfter: 0.1,
      cutBefore: 0.05,
      cutAfter: 0.05,
    },
    activeTime: { beforeP50: 20, afterP50: 20, beforeP90: 40, afterP90: 40 },
    verificationPreserved: true,
    ownerIntervention: { before: 1, after: 1 },
    processEffort: { before: 3, after: 3 },
    costPerVerifiedResult: { before: 100, after: 100 },
    workloadComparable: true,
    routeComparable: true,
    tariffComparable: true,
    cacheComparable: true,
    mechanismDemonstrated: true,
    ...overrides,
  }
}

describe('attainable baselines and daily saving', () => {
  it('prefers controlled cause removal, then comparable, historical, and only attainable budgets while preserving baseline provenance', () => {
    const baselines = [
      {
        cost: 10,
        unit: 'tokens',
        source: 'budget' as const,
        attainable: false,
        provenance: 'budget-synthetic',
      },
      { cost: 20, unit: 'tokens', source: 'historical' as const, provenance: 'history-synthetic' },
      {
        cost: 30,
        unit: 'tokens',
        source: 'comparable' as const,
        provenance: 'comparable-synthetic',
      },
      {
        cost: 40,
        unit: 'tokens',
        source: 'controlled' as const,
        provenance: 'controlled-synthetic',
      },
    ]
    const selected = evaluateBaseline(baselines)
    expect(selected?.baseline).toMatchObject({
      source: 'controlled',
      cost: 40,
      provenance: 'controlled-synthetic',
    })
    expect(evaluateBaseline([baselines[0]!])).toBeUndefined()
    expect(
      evaluateBaseline([{ cost: 10, unit: 'tokens', source: 'budget', attainable: true }])?.baseline
        .source,
    ).toBe('budget')
    expect(
      evaluateBaseline([{ cost: 0, unit: 'tokens', source: 'comparable' }])?.baseline.cost,
    ).toBe(0)
    expect(
      evaluateBaseline([{ cost: Number.NaN, unit: 'tokens', source: 'controlled' }]),
    ).toBeUndefined()
  })

  it('calculates daily saving over current exposure, preserves negative savings and units, and never blends incompatible units', () => {
    expect(dailySaving({ observedCost: 100, baselineCost: 40, unit: 'tokens' })).toMatchObject({
      saving: 60,
      unit: 'tokens',
      negative: false,
      incompatibleUnits: false,
    })
    expect(dailySaving([{ observedCost: 100, baselineCost: 140, unit: 'tokens' }])).toMatchObject({
      saving: -40,
      unit: 'tokens',
      negative: true,
    })
    const mixed = dailySaving([
      { observedCost: 100, baselineCost: 40, unit: 'tokens' },
      { observedCost: 10, baselineCost: 4, unit: 'quota-units' },
    ])
    expect(mixed).toMatchObject({
      incompatibleUnits: true,
      byUnit: { tokens: 60, 'quota-units': 6 },
    })
    expect(mixed.saving).toBeUndefined()
    // Overlapping records of the same execution or mechanism never add their saving twice.
    expect(
      dailySaving([
        {
          id: 'exec-1',
          observedCost: 100,
          baselineCost: 80,
          unit: 'tokens',
          overlappingMechanism: 'same',
        },
        {
          id: 'exec-1',
          observedCost: 100,
          baselineCost: 80,
          unit: 'tokens',
          overlappingMechanism: 'same',
        },
      ]),
    ).toMatchObject({ saving: 20, unit: 'tokens' })
    expect(
      dailySaving([
        {
          id: 'exec-1',
          observedCost: 100,
          baselineCost: 80,
          unit: 'tokens',
          overlappingMechanism: 'shared',
        },
        {
          id: 'exec-2',
          observedCost: 100,
          baselineCost: 80,
          unit: 'tokens',
          overlappingMechanism: 'shared',
        },
      ]),
    ).toMatchObject({ saving: 20 })
    expect(
      currentExposureOf({ currentOccurrences: 1, historicalOccurrences: 500, unit: 'tokens' }),
    ).toBe(1)
    expect(mixed.unit).toBeUndefined()
    // Changing cache conditions invalidates a comparable candidate's baseline in qualification below.
    expect(
      qualifyCandidate(tokenomicsCandidate({ id: 'cache-changed', cacheCondition: 'different' }))
        .gates,
    ).toContain('baseline-unsupported')
  })
})

describe('evidence register and qualification policy', () => {
  it('distinguishes signal, measured, verified, independent sample thresholds, uncertainty, coverage, and material gaps', () => {
    expect(qualifyCandidate(tokenomicsCandidate({ id: 'verified' }))).toMatchObject({
      level: 'verified',
      gates: [],
    })
    const signal = qualifyCandidate(tokenomicsCandidate({ id: 'signal', baseline: undefined }))
    expect(signal.level).toBe('signal')
    expect(signal.gates).toContain('baseline-absent')
    expect(
      qualifyCandidate(
        tokenomicsCandidate({
          id: 'budget-bad',
          baseline: { cost: 10, unit: 'tokens', source: 'budget', attainable: false },
        }),
      ).gates,
    ).toContain('baseline-unsupported')
    const noExposure = qualifyCandidate(
      tokenomicsCandidate({ id: 'historical', currentExposure: 0 }),
    )
    expect(noExposure.level).toBe('signal')
    expect(noExposure.gates).toContain('no-current-exposure')

    // Hundreds of repeated operations in one execution are one independent sample.
    const repeated = qualifyCandidate(
      tokenomicsCandidate({ id: 'ops', occurrences: 500, independentSamples: 1 }),
    )
    expect(repeated.level).toBe('measured')
    expect(repeated.gates).toContain('insufficient-samples')
    expect(qualifyCandidate(tokenomicsCandidate({ id: 'direct-3' })).gates).not.toContain(
      'insufficient-samples',
    )
    expect(
      qualifyCandidate(tokenomicsCandidate({ id: 'direct-2', independentSamples: 2 })).gates,
    ).toContain('insufficient-samples')

    const comparative = tokenomicsCandidate({
      id: 'comparative',
      claim: 'comparative',
      independentSamples: 10,
      baselineSamples: 9,
    })
    expect(qualifyCandidate(comparative)).toMatchObject({ level: 'measured' })
    expect(qualifyCandidate(comparative).gates).toContain('insufficient-baseline-samples')
    expect(
      qualifyCandidate(
        tokenomicsCandidate({
          id: 'comp-ok',
          claim: 'comparative',
          independentSamples: 10,
          baselineSamples: 10,
        }),
      ).level,
    ).toBe('verified')
    const statistical = tokenomicsCandidate({
      id: 'statistical',
      claim: 'statistical',
      independentSamples: 20,
      baselineSamples: 19,
    })
    expect(qualifyCandidate(statistical).gates).toContain('insufficient-baseline-samples')
    expect(
      qualifyCandidate(
        tokenomicsCandidate({
          id: 'stat-ok',
          claim: 'statistical',
          independentSamples: 20,
          baselineSamples: 20,
        }),
      ).level,
    ).toBe('verified')

    const lowCoverage = qualifyCandidate(tokenomicsCandidate({ id: 'coverage', coverage: 0.79 }))
    expect(lowCoverage.gates).toContain('coverage')
    expect(qualifyCandidate(tokenomicsCandidate({ id: 'coverage-ok', coverage: 0.8 })).level).toBe(
      'verified',
    )
    expect(
      qualifyCandidate(
        tokenomicsCandidate({ id: 'zero-lower', supportedRange: { lower: 0, upper: 10 } }),
      ).gates,
    ).toContain('lower-saving-nonpositive')
    expect(
      qualifyCandidate(
        tokenomicsCandidate({ id: 'negative-lower', supportedRange: { lower: -5, upper: 10 } }),
      ).gates,
    ).toContain('lower-saving-nonpositive')
    const unknownBounds = qualifyCandidate(
      tokenomicsCandidate({ id: 'unknown-bounds', supportedRange: undefined }),
    )
    expect(unknownBounds.gates).toContain('missing-bounds')
    const wide = qualifyCandidate(
      tokenomicsCandidate({ id: 'wide', supportedRange: { lower: 100, upper: 200 } }),
    )
    expect(wide.gates).toContain('uncertainty')
    const gapMaterial = qualifyCandidate(
      tokenomicsCandidate({ id: 'gap-material', gap: tokenomicsGap() }),
    )
    expect(gapMaterial.gates).toContain('material-attribution-gap')
    const missingMechanism = qualifyCandidate(
      tokenomicsCandidate({ id: 'no-mech', mechanismEvidence: '' }),
    )
    expect(missingMechanism.gates).toContain('mechanism-absent')
    const missingVerification = qualifyCandidate(
      tokenomicsCandidate({ id: 'no-verify', verification: '' }),
    )
    expect(missingVerification.gates).toContain('verification-absent')
    expect(missingMechanism.level).toBe('measured')
    expect(missingVerification.level).toBe('measured')
    const missingGuardrail = qualifyCandidate(
      tokenomicsCandidate({
        id: 'guardrail-unknown',
        guardrails: preservedGuardrails().map((entry) =>
          entry.name === 'verification' ? { ...entry, status: 'unknown' } : entry,
        ),
      }),
    )
    expect(missingGuardrail.gates).toContain('guardrail-unknown:verification')

    const bounds = qualifyCandidate(
      tokenomicsCandidate({ id: 'bounds', supportedRange: { lower: 300, upper: 500 } }),
    )
    expect(bounds.estimatedSaving).toBe(400)
    expect(bounds.uncertainty).toBeCloseTo(0.25)
    // Bounds contradicting the measured saving cannot verify an optimization.
    const contradicting = tokenomicsCandidate({
      id: 'negative-actual',
      observedCost: 100,
      baseline: { cost: 120, unit: 'tokens', source: 'controlled', samples: 3 },
      supportedRange: { lower: 20, upper: 20 },
    })
    expect(qualifyCandidate(contradicting).level).not.toBe('verified')
    expect(qualifyCandidate(contradicting).gates).toContain('nonpositive-observed-saving')
    expect(selectFinding({ ranking: rankCandidates([contradicting]) }).outcome).toBe('quiet')
  })
})

describe('deterministic ranking inside comparable populations', () => {
  it('orders by conservative daily saving, evidence, persistence, and stable id independent of input permutation', () => {
    const first = tokenomicsCandidate({
      id: 'b',
      supportedRange: { lower: 400, upper: 600 },
      persistence: 2,
    })
    const second = tokenomicsCandidate({
      id: 'a',
      supportedRange: { lower: 400, upper: 600 },
      persistence: 2,
    })
    const third = tokenomicsCandidate({ id: 'c', supportedRange: { lower: 700, upper: 800 } })
    const forward = rankCandidates([first, second, third])
    const reversed = rankCandidates([third, second, first])
    expect(forward.order.map((entry) => entry.id)).toEqual(['c', 'a', 'b'])
    expect(reversed.order.map((entry) => entry.id)).toEqual(['c', 'a', 'b'])
    expect(forward.globalWinner?.id).toBe('c')
    expect(forward.groups[0]?.order.map((entry) => entry.rank)).toEqual([1, 2, 3])
    const tie = rankCandidates([
      tokenomicsCandidate({
        id: 'tie-2',
        supportedRange: { lower: 400, upper: 600 },
        persistence: 5,
      }),
      tokenomicsCandidate({
        id: 'tie-1',
        supportedRange: { lower: 400, upper: 600 },
        persistence: 5,
      }),
      tokenomicsCandidate({
        id: 'tie-high',
        supportedRange: { lower: 400, upper: 600 },
        persistence: 6,
      }),
    ])
    expect(tie.order.map((entry) => entry.id)).toEqual(['tie-high', 'tie-1', 'tie-2'])
  })

  it('separates currencies, quota, and resource populations, withholds global winners for material contenders, and preserves covered ranks', () => {
    const resource = tokenomicsCandidate({
      id: 'resource',
      mode: 'resource',
      unit: 'tokens',
      supportedRange: { lower: 600, upper: 700 },
    })
    const estimated = tokenomicsCandidate({
      id: 'estimated',
      mode: 'estimated',
      unit: 'currency',
      currency: 'SYN',
      supportedRange: { lower: 10, upper: 12 },
    })
    const quota = tokenomicsCandidate({
      id: 'quota',
      mode: 'resource',
      unit: 'quota-units',
      supportedRange: { lower: 90, upper: 100 },
    })
    const result = rankCandidates([resource, estimated, quota])
    expect(result.groups).toHaveLength(3)
    expect(result.withheldGlobalWinner).toBe(true)
    expect(result.order.map((entry) => entry.id)).toEqual(
      expect.arrayContaining(['resource', 'estimated', 'quota']),
    )
    expect(result.groups.every((group) => group.winner !== undefined)).toBe(true)
    // A material contender in another population prevents a global winner.
    const material = rankCandidates([resource, { ...estimated, material: true }])
    expect(material.globalWinner).toBeUndefined()
    expect(material.withheldGlobalWinner).toBe(true)
    const samePopulation = rankCandidates([
      tokenomicsCandidate({
        id: 'workload-a',
        population: 'workload',
        supportedRange: { lower: 500, upper: 600 },
      }),
      tokenomicsCandidate({
        id: 'workload-b',
        population: 'workload',
        supportedRange: { lower: 900, upper: 1000 },
      }),
    ])
    expect(samePopulation.order.map((entry) => [entry.id, entry.rank])).toEqual([
      ['workload-b', 1],
      ['workload-a', 2],
    ])
    expect(samePopulation.globalWinner?.id).toBe('workload-b')
    expect(samePopulation.withheldGlobalWinner).toBe(false)
    const differentPopulations = rankCandidates([
      tokenomicsCandidate({
        id: 'population-a',
        population: 'workload',
        supportedRange: { lower: 500, upper: 600 },
      }),
      tokenomicsCandidate({
        id: 'population-b',
        population: 'provider/model',
        supportedRange: { lower: 900, upper: 1000 },
      }),
    ])
    expect(differentPopulations.groups).toHaveLength(2)
    expect(differentPopulations.withheldGlobalWinner).toBe(true)
    expect(differentPopulations.globalWinner).toBeUndefined()
    const nonMaterial = rankCandidates([resource, { ...estimated, material: false }])
    expect(nonMaterial.globalWinner?.id).toBe('resource')
    // Covered candidates stay in the ranking with their actual rank.
    const coveredLeader = tokenomicsCandidate({
      id: 'leader',
      covered: true,
      supportedRange: { lower: 900, upper: 1000 },
    })
    const next = tokenomicsCandidate({ id: 'next', supportedRange: { lower: 500, upper: 600 } })
    const ranked = rankCandidates([coveredLeader, next])
    expect(ranked.order.map((entry) => [entry.id, entry.rank])).toEqual([
      ['leader', 1],
      ['next', 2],
    ])
    const selected = selectFinding({ ranking: ranked })
    expect(selected).toMatchObject({ outcome: 'optimization', rank: 2 })
    expect(selected.candidate?.id).toBe('next')
    const withEligible = selectFinding({ ranking: ranked, eligibleIds: ['next'] })
    expect(withEligible).toMatchObject({ outcome: 'optimization', rank: 2 })
    expect(withEligible.candidate?.id).toBe('next')
    // A stale qualification object is recomputed from the current fields.
    const qualified = qualifyCandidate(next)
    expect(qualified.level).toBe('verified')
    const degraded = { ...qualified, currentExposure: 0, coverage: 0.6, independentSamples: 1 }
    const requalified = rankCandidates([degraded])
    expect(requalified.order).toHaveLength(0)
    expect(requalified.signals[0]?.level).toBe('signal')
    expect(requalified.signals[0]?.gates).toContain('no-current-exposure')
    expect(selectFinding({ ranking: requalified }).outcome).toBe('quiet')
  })

  it('never selects an optimization when the global winner is withheld or lies in another population', () => {
    const resource = tokenomicsCandidate({
      id: 'resource-opt',
      supportedRange: { lower: 90, upper: 100 },
    })
    const estimated = tokenomicsCandidate({
      id: 'estimated-opt',
      mode: 'estimated',
      currency: 'USD',
      unit: 'USD',
      baseline: { cost: 200, unit: 'USD', source: 'controlled', samples: 3 },
      observedCost: 400,
      supportedRange: { lower: 80, upper: 100 },
    })
    const withheld = rankCandidates([resource, estimated])
    expect(withheld.withheldGlobalWinner).toBe(true)
    expect(selectFinding({ ranking: withheld }).outcome).toBe('quiet')
    const selectedGap = tokenomicsGap({ id: 'gap-after-withheld' })
    expect(selectFinding({ ranking: withheld, gaps: [selectedGap] }).outcome).toBe(
      'measurement-gap',
    )
    expect(selectNextEligible(withheld, [resource, estimated], [])).toBeUndefined()
    const contextOnly = rankCandidates([resource, { ...estimated, material: false }])
    expect(contextOnly.globalWinner?.id).toBe('resource-opt')
    const selected = selectFinding({ ranking: contextOnly })
    expect(selected.candidate?.id).toBe('resource-opt')
    const eligible = selectNextEligible(
      contextOnly,
      [resource, { ...estimated, material: false }],
      [
        {
          candidateId: 'resource-opt',
          identity: canonicalFindingIdentity({
            type: 'optimization',
            component: resource.component,
            mechanism: resource.mechanism,
          }),
          status: 'full',
          action: 'none',
          coverage: 'full',
          reason: 'covered',
          references: [],
        },
        {
          candidateId: 'estimated-opt',
          identity: canonicalFindingIdentity({
            type: 'optimization',
            component: estimated.component,
            mechanism: estimated.mechanism,
          }),
          status: 'eligible',
          action: 'create',
          coverage: 'none',
          reason: 'eligible context',
          references: [],
        },
      ],
    )
    expect(eligible).toBeUndefined()
  })
})

describe('quality, speed, verification, and autonomy guardrails', () => {
  it('compares matched and relaxed weeks and preserves association-only status', () => {
    const matched = evaluateGuardrails(
      guardrailInput({
        scorecards: [SYNTHETIC_SCORECARDS[0]],
        hypotheses: SYNTHETIC_HYPOTHESES.map((entry) => ({
          ...entry,
          status: 'supported' as const,
        })),
      }),
    )
    expect(matched.preserved).toBe(true)
    expect(matched.associationOnly).toBe(true)
    expect(matched.causeEstablished).toBe(true)
    expect(
      matched.checks
        .filter((entry) => entry.name === 'verified-completion')
        .some((entry) => entry.detail?.includes('week matched')),
    ).toBe(true)
    const relaxed = evaluateGuardrails(
      guardrailInput({ scorecards: [SYNTHETIC_SCORECARDS[1]], relaxedWeekMatching: true }),
    )
    expect(relaxed.preserved).toBe(true)
    expect(
      relaxed.checks
        .filter((entry) => entry.name === 'verified-completion')
        .some((entry) => entry.detail?.includes('relaxed')),
    ).toBe(true)
    const association = evaluateGuardrails(guardrailInput({ mechanismDemonstrated: false }))
    expect(association.associationOnly).toBe(true)
    expect(association.causeEstablished).toBe(false)
    expect(association.reason).toContain('association only')
  })

  it('rejects incomparable workload/route/tariff/cache conditions, lower spend with worse CPVR, abandonment, failures, slower time, intervention, skipped verification, and unknown guardrails', () => {
    for (const field of [
      'workloadComparable',
      'routeComparable',
      'tariffComparable',
      'cacheComparable',
    ] as const) {
      const result = evaluateGuardrails(guardrailInput({ [field]: false }))
      expect(result.preserved).toBe(false)
      expect(result.materialUnknown).toBe(true)
    }
    expect(
      evaluateGuardrails(guardrailInput({ costPerVerifiedResult: { before: 100, after: 120 } }))
        .regressed,
    ).toBe(true)
    const abandonment = evaluateGuardrails(
      guardrailInput({
        completion: {
          verifiedBefore: 0.5,
          verifiedAfter: 0.7,
          overallBefore: 0.6,
          overallAfter: 0.4,
          failedBefore: 0.1,
          failedAfter: 0.1,
          cutBefore: 0.05,
          cutAfter: 0.05,
        },
      }),
    )
    expect(abandonment.regressed).toBe(true)
    expect(abandonment.checks.find((entry) => entry.name === 'overall-completion')?.status).toBe(
      'regressed',
    )
    expect(
      evaluateGuardrails(
        guardrailInput({
          completion: {
            verifiedBefore: 0.5,
            verifiedAfter: 0.5,
            overallBefore: 0.6,
            overallAfter: 0.6,
            failedBefore: 0.1,
            failedAfter: 0.2,
          },
        }),
      ).regressed,
    ).toBe(true)
    expect(
      evaluateGuardrails(
        guardrailInput({
          completion: {
            verifiedBefore: 0.5,
            verifiedAfter: 0.5,
            overallBefore: 0.6,
            overallAfter: 0.6,
            cutBefore: 0.05,
            cutAfter: 0.1,
          },
        }),
      ).regressed,
    ).toBe(true)
    expect(
      evaluateGuardrails(
        guardrailInput({
          activeTime: { beforeP50: 20, afterP50: 25, beforeP90: 40, afterP90: 40 },
        }),
      ).regressed,
    ).toBe(true)
    expect(
      evaluateGuardrails(
        guardrailInput({
          activeTime: { beforeP50: 20, afterP50: 20, beforeP90: 40, afterP90: 45 },
        }),
      ).regressed,
    ).toBe(true)
    expect(
      evaluateGuardrails(guardrailInput({ ownerIntervention: { before: 1, after: 2 } })).regressed,
    ).toBe(true)
    expect(evaluateGuardrails(guardrailInput({ verificationPreserved: false })).regressed).toBe(
      true,
    )
    expect(evaluateGuardrails(guardrailInput({ activeTime: undefined })).preserved).toBe(false)
    expect(evaluateGuardrails(guardrailInput({ activeTime: undefined })).materialUnknown).toBe(true)
    const regressionScorecard = evaluateGuardrails(
      guardrailInput({
        scorecards: [
          {
            ...SYNTHETIC_SCORECARDS[0],
            deltas: { ...SYNTHETIC_SCORECARDS[0].deltas, activeMinutesP50: 5 },
          },
        ],
      }),
    )
    expect(regressionScorecard.regressed).toBe(true)
    expect(
      evaluateGuardrails(
        guardrailInput({ hypotheses: [{ ...SYNTHETIC_HYPOTHESES[0], status: 'collecting' }] }),
      ).materialUnknown,
    ).toBe(true)
    // A missing cut frequency is unknown even when failures are preserved, and vice versa.
    const missingCuts = evaluateGuardrails(
      guardrailInput({
        completion: {
          verifiedBefore: 0.5,
          verifiedAfter: 0.5,
          overallBefore: 0.6,
          overallAfter: 0.6,
          failedBefore: 0.1,
          failedAfter: 0.1,
        },
      }),
    )
    expect(missingCuts.preserved).toBe(false)
    expect(missingCuts.materialUnknown).toBe(true)
    const missingFailures = evaluateGuardrails(
      guardrailInput({
        completion: {
          verifiedBefore: 0.5,
          verifiedAfter: 0.5,
          overallBefore: 0.6,
          overallAfter: 0.6,
          cutBefore: 0.05,
          cutAfter: 0.05,
        },
      }),
    )
    expect(missingFailures.preserved).toBe(false)
    // A refuted hypothesis with a measured guardrail regression blocks preservation.
    const measuredRegression = evaluateGuardrails(
      guardrailInput({
        hypotheses: [
          {
            metric: 'checkpoint-coverage',
            status: 'refuted',
            baseline: 1,
            current: 0.3,
            guardrail: {
              metric: 'checkpoint-coverage',
              regressed: false,
              baseline: 1,
              current: 0.3,
            },
          },
        ],
      }),
    )
    expect(measuredRegression.regressed).toBe(true)
    expect(measuredRegression.preserved).toBe(false)
  })
})

describe('finding selection and actionable measurement gaps', () => {
  it('prefers verified optimization, falls back to a qualifying gap with unknown savings, and completes quiet otherwise', () => {
    const optimization = tokenomicsCandidate({ id: 'verified-opt' })
    const ranking = rankCandidates([optimization])
    const selection = selectFinding({ ranking, gaps: [tokenomicsGap()] })
    expect(selection.outcome).toBe('optimization')
    expect(selection.candidate?.id).toBe('verified-opt')

    const quietRanking = rankCandidates([])
    const gap = tokenomicsGap({ id: 'gap-1', observedExposure: 5000 })
    const gapSelection = selectFinding({ ranking: quietRanking, gaps: [gap] })
    expect(gapSelection).toMatchObject({
      outcome: 'measurement-gap',
      gap: { id: 'gap-1', savings: 'unknown' },
    })
    expect(
      selectFinding({ ranking: quietRanking, gaps: [{ ...gap, observedExposure: 0 }] }).outcome,
    ).toBe('quiet')
    expect(
      selectFinding({ ranking: quietRanking, gaps: [{ ...gap, blockedDecision: '' }] }).outcome,
    ).toBe('quiet')
    expect(
      selectFinding({ ranking: quietRanking, gaps: [{ ...gap, missingMeasurement: '' }] }).outcome,
    ).toBe('quiet')
    expect(
      selectFinding({ ranking: quietRanking, gaps: [{ ...gap, checkedSources: [] }] }).outcome,
    ).toBe('quiet')
    expect(
      selectFinding({ ranking: quietRanking, gaps: [{ ...gap, acceptance: [] }] }).outcome,
    ).toBe('quiet')
    expect(selectFinding({ ranking: quietRanking, gaps: [] }).outcome).toBe('quiet')
    // Missing telemetry or an absent tariff alone has no measured exposure and creates no finding.
    const signalRanking = rankCandidates([
      tokenomicsCandidate({ id: 'signal-only', baseline: undefined }),
    ])
    expect(selectFinding({ ranking: signalRanking }).outcome).toBe('quiet')
  })

  it('ranks qualifying gaps by measured exposure inside comparable units and keeps units separate', () => {
    const ranked = rankMeasurementGaps([
      tokenomicsGap({ id: 'small', observedExposure: 1000 }),
      tokenomicsGap({ id: 'large', observedExposure: 5000 }),
      tokenomicsGap({ id: 'other-unit', observedExposure: 9000, unit: 'quota-units' }),
    ])
    expect(
      ranked.filter((gap) => gap.comparableUnit === 'tokens').map((gap) => [gap.id, gap.rank]),
    ).toEqual([
      ['large', 1],
      ['small', 2],
    ])
    expect(ranked.find((gap) => gap.id === 'other-unit')?.comparableUnit).toBe('quota-units')
    const currentRanked = rankMeasurementGaps([
      tokenomicsGap({ id: 'historical-exposure', observedExposure: 9000, currentExposure: 100 }),
      tokenomicsGap({ id: 'current-exposure', observedExposure: 1000, currentExposure: 500 }),
    ])
    expect(currentRanked.map((gap) => gap.id)).toEqual(['current-exposure', 'historical-exposure'])
    const oneUnit = selectFinding({
      ranking: rankCandidates([]),
      gaps: [
        tokenomicsGap({ id: 'small', observedExposure: 1000 }),
        tokenomicsGap({ id: 'large', observedExposure: 5000 }),
      ],
    })
    expect(oneUnit.gap?.id).toBe('large')
    const mixedUnits = selectFinding({
      ranking: rankCandidates([]),
      gaps: [
        tokenomicsGap({ id: 'tokens-gap', observedExposure: 5000 }),
        tokenomicsGap({ id: 'quota-gap', observedExposure: 9000, unit: 'quota-units' }),
      ],
    })
    expect(mixedUnits.outcome).toBe('quiet')
    expect(mixedUnits.gapsByUnit?.tokens?.[0]?.id).toBe('tokens-gap')
    expect(mixedUnits.gapsByUnit?.['quota-units']?.[0]?.id).toBe('quota-gap')
  })

  it('applies reconciliation eligibility to measurement requests while preserving actual ranks', () => {
    const first = tokenomicsGap({ id: 'request-first', observedExposure: 200 })
    const second = tokenomicsGap({ id: 'request-second', observedExposure: 100 })
    const ranking = rankCandidates([])
    expect(selectFinding({ ranking, gaps: [first, second] })).toMatchObject({
      outcome: 'measurement-gap',
      gap: { id: 'request-first' },
      rank: 1,
    })
    expect(
      selectFinding({ ranking, gaps: [first, second], eligibleIds: ['request-second'] }),
    ).toMatchObject({
      outcome: 'measurement-gap',
      gap: { id: 'request-second' },
      rank: 2,
    })
    expect(selectFinding({ ranking, gaps: [first, second], eligibleIds: [] }).outcome).toBe('quiet')
  })

  it('handles the child-attribution investigation using synthetic counts without treating historical exposure as current or recoverable', () => {
    // Historical synthetic observation values live only in this test fixture.
    const historical = { unlinkedChildren: 53, withUsage: 49, recordedTokens: 252148939 }
    const gap = tokenomicsGap({
      id: 'child-attribution',
      observedExposure: historical.recordedTokens,
      missingMeasurement: 'originating task ownership for unlinked child sessions',
      blockedDecision:
        'decide whether unresolved delegation work is effective for the verified result',
    })
    expect(gap.observedExposure).toBe(252148939)
    // A supported existing relationship removes the measurement-gap candidate; no instrumentation is requested.
    const resolvedOwnership = rankCandidates([
      tokenomicsCandidate({ id: 'attributed-child-work', gap: undefined }),
    ])
    expect(resolvedOwnership.order[0]?.id).toBe('attributed-child-work')
    expect(
      rankCandidates([tokenomicsCandidate({ id: 'attributed-child-work' })]).signals.some(
        (entry) => entry.gap?.id === 'child-attribution',
      ),
    ).toBe(false)
    // Historical exposure alone (no current occurrence/exposure) cannot become a daily finding.
    const historicalOnly = tokenomicsCandidate({
      id: 'historical-child-gap',
      type: 'measurement-gap',
      currentExposure: 0,
      baseline: undefined,
      gap,
      occurrences: historical.unlinkedChildren,
    })
    expect(qualifyCandidate(historicalOnly).level).toBe('signal')
    expect(selectFinding({ ranking: rankCandidates([historicalOnly]), gaps: [] }).outcome).toBe(
      'quiet',
    )
    expect(
      selectFinding({ ranking: rankCandidates([]), gaps: [{ ...gap, currentExposure: 0 }] })
        .outcome,
    ).toBe('quiet')
    // Only the current qualifying gap enters selection, with unresolved ownership named.
    const selected = selectFinding({ ranking: rankCandidates([]), gaps: [gap] })
    expect(selected.outcome).toBe('measurement-gap')
    expect(selected.gap?.blockedDecision).toContain('delegation')
    expect(selected.gap?.acceptance.join(' ')).toContain('adjacent windows')
    expect(selected.gap?.savings).toBe('unknown')
    // Count-only coverage is never multiplied into a token claim.
    const countOnly = tokenomicsGap({ observedExposure: historical.withUsage, unit: 'count' })
    expect(countOnly.observedExposure).toBe(49)
    expect(countOnly.unit).toBe('count')
  })
})

describe('private follow-up verification', () => {
  const target = {
    candidateId: 'candidate-1',
    baselineCost: 100,
    targetCost: 80,
    unit: 'tokens',
    mode: 'resource' as const,
    acceptance: ['compare at least 3 independent observations'],
    guardrails: preservedGuardrails(),
  }
  const observation = {
    comparable: true,
    observedCost: 70,
    samples: 3,
    unit: 'tokens',
    mode: 'resource' as const,
    guardrails: preservedGuardrails(),
  }

  it('distinguishes improvement, missed target, regression, and insufficient follow-up without closing or approval', () => {
    const improved = followUp(target, observation)
    expect(improved).toMatchObject({
      status: 'improved',
      stopRecurrence: true,
      autoClose: false,
      ownerApproval: false,
    })
    const missed = followUp(target, { ...observation, observedCost: 90 })
    expect(missed).toMatchObject({
      status: 'missed-target',
      stopRecurrence: false,
      remainingLoss: 10,
      autoClose: false,
      ownerApproval: false,
    })
    expect(followUp(target, { ...observation, observedCost: 120 })).toMatchObject({
      status: 'regressed',
      stopRecurrence: false,
    })
    expect(
      followUp(target, {
        ...observation,
        guardrails: [{ name: 'active-time-p90', status: 'regressed' }],
      }),
    ).toMatchObject({ status: 'regressed', stopRecurrence: false })
  })

  it('keeps pending after inactive, incomparable, changed route/tariff/workload/cache/horizon, absent observations, or merge without measurement', () => {
    for (const pending of [
      { ...observation, inactive: true },
      { ...observation, comparable: false },
      { ...observation, observedCost: undefined },
      { ...observation, samples: 0 },
      { ...observation, unit: 'quota-units' },
      { ...observation, mode: 'estimated' as const },
      { ...observation, mergedWithoutMeasurement: true },
    ]) {
      const result = followUp(target, pending)
      expect(result).toMatchObject({
        status: 'pending',
        stopRecurrence: false,
        autoClose: false,
        ownerApproval: false,
      })
    }
    // Lower token volume without a cost measurement is not success.
    expect(followUp(target, { ...observation, observedCost: undefined })).toMatchObject({
      status: 'pending',
    })
    expect(followUp(target, { ...observation, guardrails: undefined })).toMatchObject({
      status: 'pending',
      stopRecurrence: false,
    })
    expect(
      followUp(target, {
        ...observation,
        guardrails: preservedGuardrails().map((entry) =>
          entry.name === 'verification' ? { ...entry, status: 'unknown' as const } : entry,
        ),
      }),
    ).toMatchObject({ status: 'pending', stopRecurrence: false })
    expect(followUp(target, { ...observation, samples: 1 })).toMatchObject({
      status: 'pending',
      stopRecurrence: false,
    })
  })
})

describe('usage summary helper', () => {
  it('keeps missing components distinct from zero when summarizing', () => {
    const summary = summarizeObservedUsage([
      syntheticUsage({ W: 0 }),
      syntheticUsage({ I: undefined }),
    ])
    expect(summary.messages).toBe(2)
    expect(summary.completeMessages).toBe(1)
    expect(summary.messagesWithUsage).toBe(2)
  })
})
