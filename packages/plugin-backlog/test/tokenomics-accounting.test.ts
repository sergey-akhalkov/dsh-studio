import { describe, expect, it } from 'vitest'
import {
  accountExactlyOnce,
  accountModes,
  allocateSubscription,
  assessCohortEffectiveness,
  costPerVerifiedResult,
  estimateComponentCost,
  summarizeObservedUsage,
} from '../src/host/tokenomics-accounting.ts'
import { DAY, syntheticUsage } from './fixtures/tokenomics/index.ts'

const TARIFF = {
  inputPerMillion: 2,
  cacheReadPerMillion: 0.5,
  cacheWritePerMillion: 3,
  outputPerMillion: 8,
  currency: 'SYN',
}

describe('four-component component-level pricing', () => {
  it('prices each component independently and sums once with independent arithmetic', () => {
    const result = estimateComponentCost(syntheticUsage(), TARIFF)
    expect(result).toMatchObject({
      ok: true,
      cost: 6.5,
      currency: 'SYN',
      contributions: { input: 2, cacheRead: 1, cacheWrite: 1.5, output: 2 },
    })
    // Check each component separately against independent arithmetic.
    expect(estimateComponentCost(syntheticUsage({ R: 0, W: 0, O: 0 }), TARIFF)).toMatchObject({
      ok: true,
      cost: 2,
    })
    expect(estimateComponentCost(syntheticUsage({ I: 0, W: 0, O: 0 }), TARIFF)).toMatchObject({
      ok: true,
      cost: 1,
    })
    expect(estimateComponentCost(syntheticUsage({ I: 0, R: 0, O: 0 }), TARIFF)).toMatchObject({
      ok: true,
      cost: 1.5,
    })
    expect(estimateComponentCost(syntheticUsage({ I: 0, R: 0, W: 0 }), TARIFF)).toMatchObject({
      ok: true,
      cost: 2,
    })
  })

  it('ignores totalTokens alone, tolerates a missing total, and agrees when total is inconsistent', () => {
    const missingTotal = estimateComponentCost(syntheticUsage({ T: undefined }), TARIFF)
    const mismatched = estimateComponentCost(syntheticUsage({ T: 1 }), TARIFF)
    expect(missingTotal).toMatchObject({ ok: true, cost: 6.5 })
    expect(mismatched).toMatchObject({ ok: true, cost: 6.5 })
    expect(estimateComponentCost(syntheticUsage({ T: 999_999_999 }), TARIFF)).toEqual(missingTotal)
  })

  it('does not renormalize already-normalized Codex counts or add reasoning to output twice', () => {
    const usage = syntheticUsage({ I: 700_000, R: 2_000_000, W: 100_000, O: 300_000, T: 3_100_000 })
    const cost = estimateComponentCost(usage, TARIFF)
    expect(cost).toMatchObject({ ok: true, cost: 1.4 + 1 + 0.3 + 2.4 })
    expect(estimateComponentCost({ ...usage, reasoningTokens: 100_000 } as never, TARIFF)).toEqual(
      cost,
    )
  })
})

describe('missing usage and unknown prices', () => {
  it('leaves the whole estimate unknown for absent required usage, unknown positive prices, invalid counts, or absent usage', () => {
    const absentComponent = estimateComponentCost(syntheticUsage({ W: undefined }), TARIFF)
    expect(absentComponent).toMatchObject({ ok: false })
    if (!absentComponent.ok) expect(absentComponent.missing).toContain('cacheWriteTokens:absent')
    const unknownPrice = estimateComponentCost(syntheticUsage({ R: 1 }), {
      inputPerMillion: 2,
      cacheWritePerMillion: 3,
      outputPerMillion: 4,
      currency: 'SYN',
    })
    expect(unknownPrice).toMatchObject({ ok: false })
    if (!unknownPrice.ok) expect(unknownPrice.missing).toContain('cacheReadTokens:price')
    expect(estimateComponentCost(syntheticUsage({ I: -1 }), TARIFF)).toMatchObject({ ok: false })
    expect(estimateComponentCost(syntheticUsage({ I: undefined }), TARIFF)).toMatchObject({
      ok: false,
    })
    expect(estimateComponentCost(undefined as never, TARIFF)).toMatchObject({ ok: false })
  })

  it('prices zero consumption without a price and an explicit zero rate as measured zeros', () => {
    expect(
      estimateComponentCost(syntheticUsage({ W: 0 }), {
        inputPerMillion: 2,
        cacheReadPerMillion: 0.5,
        outputPerMillion: 8,
        currency: 'SYN',
      }),
    ).toMatchObject({ ok: true, cost: 5 })
    expect(
      estimateComponentCost(syntheticUsage(), { ...TARIFF, outputPerMillion: 0 }),
    ).toMatchObject({ ok: true, cost: 4.5 })
    const summarized = summarizeObservedUsage([
      syntheticUsage({ W: 0 }),
      syntheticUsage({ I: undefined }),
    ])
    expect(summarized).toMatchObject({ messages: 2, completeMessages: 1 })
  })
})

describe('billed, estimated, and resource accounting', () => {
  it('gives attributable confirmed charges precedence over estimates and counts once', () => {
    const result = accountModes({
      billed: [
        { amount: 10, currency: 'SYN', population: 'pop-a', attributable: true, confirmed: true },
      ],
      estimated: [
        { amount: 5, currency: 'SYN', population: 'pop-a', complete: true },
        { amount: 7, currency: 'SYN', population: 'pop-b', complete: true },
      ],
      resource: [{ amount: 1000, unit: 'tokens', population: 'pop-a' }],
    })
    expect(result.mode).toBe('billed')
    expect(
      result.entries.filter((entry) => entry.population === 'pop-a' && entry.mode === 'estimated'),
    ).toEqual([])
    expect(result.totals).toEqual(
      expect.arrayContaining([
        { population: 'pop-a', mode: 'billed', unit: 'currency', currency: 'SYN', amount: 10 },
        { population: 'pop-b', mode: 'estimated', unit: 'currency', currency: 'SYN', amount: 7 },
        { population: 'pop-a', mode: 'resource', unit: 'tokens', amount: 1000 },
      ]),
    )
  })

  it('keeps mixed currencies, incomplete pricing, incompatible quota units, and additional charges separate without a fabricated total', () => {
    const result = accountModes({
      billed: [
        { amount: 10, currency: 'SYN', population: 'pop-a', attributable: true, confirmed: true },
        {
          amount: 4,
          currency: 'OTHER',
          population: 'pop-a',
          attributable: true,
          confirmed: true,
          additional: true,
        },
      ],
      estimated: [
        { amount: 5, currency: 'SYN', population: 'pop-c', complete: true },
        { complete: false, population: 'pop-d', reason: 'incomplete' },
      ],
      resource: [
        { amount: 500, unit: 'quota-a', population: 'pop-q', kind: 'quota' },
        { amount: 700, unit: 'quota-b', population: 'pop-q', kind: 'quota' },
      ],
    })
    expect(result.compatible).toBe(false)
    expect(result.unknown).toContain('estimate-unknown')
    expect(
      result.entries.some((entry) => entry.mode === 'estimated' && entry.status === 'unknown'),
    ).toBe(true)
    expect(result.totals.filter((entry) => entry.population === 'pop-a')).toHaveLength(2)
    expect(
      result.entries.some(
        (entry) =>
          entry.population === 'pop-a' && entry.additional === true && entry.currency === 'OTHER',
      ),
    ).toBe(true)
    expect(result.totals.some((entry) => entry.unit === 'quota-a')).toBe(true)
    expect(result.totals.some((entry) => entry.unit === 'quota-b')).toBe(true)
    expect(result.totals.every((entry) => entry.unit !== 'blended')).toBe(true)
  })

  it('supports resource-only accounting and refuses unconfirmed billed charges', () => {
    const result = accountModes({
      billed: [{ amount: 1, currency: 'SYN', attributable: true, confirmed: false }],
      resource: [{ amount: 42, unit: 'tokens' }],
    })
    expect(result.mode).toBe('resource')
    expect(result.unknown).toContain('unconfirmed-or-invalid-billed-charge')
    expect(result.totals).toEqual([
      { population: 'default', mode: 'resource', unit: 'tokens', amount: 42 },
    ])
  })
})

describe('private subscription allocation', () => {
  it('allocates only with complete period and basis, keeping fixed payment separate from quota reduction', () => {
    const base = {
      subscriptionAmount: 100,
      currency: 'SYN',
      allocationBasis: 'task-minutes',
      billingPeriodFrom: '2026-12-01T00:00:00Z',
      billingPeriodTo: '2027-01-01T00:00:00Z',
      billingPeriodQuotaUnits: 10_000,
      observedPeriodFrom: '2026-12-01T00:00:00Z',
      observedPeriodTo: '2027-01-01T00:00:00Z',
      taskQuotaUnits: 250,
      taskBasis: 'task-minutes',
      taskUnit: 'quota-units',
      quotaUnit: 'quota-units',
    }
    expect(allocateSubscription(base)).toMatchObject({
      ok: true,
      allocatedCost: 2.5,
      confirmedPaymentSaving: false,
    })
    expect(allocateSubscription({ ...base, taskQuotaUnits: 125 })).toMatchObject({
      ok: true,
      allocatedCost: 1.25,
      confirmedPaymentSaving: false,
    })
    expect(allocateSubscription({ ...base, billingPeriodQuotaUnits: 0 })).toMatchObject({
      ok: false,
    })
    expect(
      allocateSubscription({ ...base, observedPeriodFrom: '2026-12-10T00:00:00Z' }),
    ).toMatchObject({ ok: false, reason: 'incomplete-billing-period' })
    expect(allocateSubscription({ ...base, taskBasis: 'other' })).toMatchObject({ ok: false })
  })
})

describe('exactly-once accounting of unsuccessful attempts and children', () => {
  it('counts failed, retry, cancel, rework, and child contributions once and keeps unresolved categories separate', () => {
    const result = accountExactlyOnce({
      copiedPrefixes: [{ sessionId: 'child', id: 'prefix', cost: 999 }],
      attempts: [
        { id: 'fail-1', episodeId: 'ep', cost: 2, unit: 'SYN', kind: 'independent-delta' },
        { id: 'fail-1', episodeId: 'ep', cost: 2, unit: 'SYN', kind: 'independent-delta' },
        { id: 'retry-1', episodeId: 'ep', cost: 3, unit: 'SYN', kind: 'independent-delta' },
        { id: 'cancel-1', episodeId: 'ep', cost: 4, unit: 'SYN', kind: 'cumulative' },
        { id: 'rework-1', episodeId: 'ep', cost: 5, unit: 'SYN', kind: 'independent-delta' },
        { id: 'known-1', episodeId: 'ep', cost: 6, unit: 'SYN', kind: 'already-represented' },
        { id: 'amb-1', episodeId: 'ep', cost: 7, unit: 'SYN', kind: 'ambiguous' },
        {
          id: 'outside-1',
          episodeId: 'none',
          cost: 8,
          unit: 'SYN',
          kind: 'independent-delta',
          outsideEpisode: true,
        },
        {
          id: 'unlinked-attempt',
          episodeId: 'none',
          cost: 9,
          unit: 'SYN',
          kind: 'independent-delta',
          unlinked: true,
        },
      ],
      children: [
        {
          sessionId: 'child-linked',
          episodeId: 'ep',
          cost: 10,
          unit: 'SYN',
          usage: { inputTokens: 100 },
          attempts: [{ id: 'child-attempt', cost: 11, unit: 'SYN', kind: 'independent-delta' }],
          inheritedUsage: { inputTokens: 5000 },
          inheritedEventCount: 4,
        },
        { sessionId: 'child-linked', episodeId: 'ep', cost: 10, unit: 'SYN' },
        {
          sessionId: 'child-already',
          episodeId: 'ep',
          cost: 20,
          unit: 'SYN',
          alreadyIncluded: true,
        },
        {
          sessionId: 'orphan-child',
          attributed: false,
          cost: 12,
          unit: 'SYN',
          usage: { inputTokens: 50 },
        },
      ],
    })
    expect(result.copiedPrefixesIgnored).toBe(1)
    // 2+3+4+5 + child 10 + child attempt 11 = 35
    expect(result.attributed.costByUnit.SYN).toBe(35)
    expect(result.attributed.usage.inputTokens).toBe(100)
    expect(result.attributed.ids).toEqual(
      expect.arrayContaining([
        'fail-1',
        'retry-1',
        'cancel-1',
        'rework-1',
        'child-linked',
        'child-attempt',
      ]),
    )
    expect(result.attributed.ids).not.toContain('child-already')
    expect(result.alreadyRepresented.costByUnit.SYN).toBe(6)
    expect(result.unresolved.costByUnit.SYN).toBe(7)
    expect(result.outside.costByUnit.SYN).toBe(8)
    expect(result.unlinked.costByUnit.SYN).toBe(9 + 12)
    expect(result.unlinked.usage.inputTokens).toBe(50)
    expect(result.compatible).toBe(true)
  })
})

describe('CostPerVerifiedResult and cohort effectiveness', () => {
  const from = Date.UTC(2026, 11, 1)
  const weekTo = from + 7 * DAY
  const episodes = [
    {
      id: 'e1',
      start: from + DAY,
      completedAt: from + DAY + 1000,
      outcome: 'completed',
      checkpoints: [{ outcome: 'done', verifiedCount: 1 }],
    },
    {
      id: 'e2',
      start: from + 2 * DAY,
      completedAt: from + 2 * DAY + 1000,
      outcome: 'completed',
      checkpoints: [{ outcome: 'done', verifiedCount: 2 }],
    },
    {
      id: 'e3',
      start: from + 3 * DAY,
      completedAt: from + 3 * DAY + 1000,
      outcome: 'completed',
      checkpoints: [{ outcome: 'done', verifiedCount: 1 }],
    },
    {
      id: 'e-unverified',
      start: from + 4 * DAY,
      completedAt: from + 4 * DAY + 1000,
      outcome: 'completed',
      checkpoints: [{ outcome: 'continue', verifiedCount: 1 }],
    },
    {
      id: 'e-failed',
      start: from + 5 * DAY,
      completedAt: from + 5 * DAY + 1000,
      outcome: 'failed',
      checkpoints: [],
    },
  ]
  const attempts = [
    { episodeId: 'e1', cost: 10 },
    { episodeId: 'e2', cost: 15 },
    { episodeId: 'e3', cost: 20 },
    { episodeId: 'e-unverified', cost: 5 },
    { episodeId: 'e-failed', cost: 10 },
  ]

  it('divides all attributable cohort attempts by verified completed results with done verification', () => {
    const result = costPerVerifiedResult({
      episodes,
      attempts,
      cohort: { from, to: weekTo, mode: 'estimated', unit: 'SYN', minimumVerified: 3 },
    })
    expect(result).toMatchObject({
      ok: true,
      value: 20,
      verifiedResults: 3,
      totalCost: 60,
      attempts: 5,
      verifiedEpisodeIds: ['e1', 'e2', 'e3'],
      unverifiedCompleted: ['e-unverified'],
    })
    if (result.ok) {
      expect(result.unverifiedCompleted).toEqual(['e-unverified'])
      expect(result.openEpisodes).toEqual(['e-failed'])
    }
  })

  it('treats zero verified completions as unknown and requires evidence from the same cutoff without later completions', () => {
    expect(
      costPerVerifiedResult({
        episodes: [
          {
            id: 'e1',
            start: from + DAY,
            completedAt: from + DAY + 1000,
            outcome: 'completed',
            checkpoints: [],
          },
        ],
        attempts: [{ episodeId: 'e1', cost: 10 }],
        cohort: { from, to: weekTo, mode: 'resource', unit: 'tokens', minimumVerified: 1 },
      }),
    ).toMatchObject({ ok: false, reason: 'zero-verified-results' })
    const cutoff = from + 2 * DAY + 500
    const result = costPerVerifiedResult({
      episodes,
      attempts: [...attempts, { episodeId: 'e1', cost: 99, cutoff }],
      cohort: {
        from,
        to: cutoff,
        mode: 'estimated',
        unit: 'SYN',
        horizonDays: 7,
        minimumVerified: 2,
      },
    })
    expect(result).toMatchObject({ ok: false, reason: 'insufficient-observations' })
    const later = costPerVerifiedResult({
      episodes: episodes.map((episode) => ({ ...episode, completedAt: weekTo + DAY })),
      attempts,
      cohort: { from, to: weekTo, mode: 'estimated', unit: 'SYN', minimumVerified: 2 },
    })
    expect(later).toMatchObject({ ok: false, reason: 'zero-verified-results' })
  })

  it('rejects insufficient, incompatible, and out-of-horizon cohorts, and supports 7 and 30 day horizons', () => {
    expect(
      costPerVerifiedResult({
        episodes: episodes.slice(0, 2),
        attempts,
        cohort: { from, to: weekTo, mode: 'estimated', unit: 'SYN' },
      }),
    ).toMatchObject({ ok: false, reason: 'insufficient-observations' })
    expect(
      costPerVerifiedResult({
        episodes,
        attempts,
        cohort: { from, to: weekTo, mode: 'estimated', unit: '', minimumVerified: 3 },
      }),
    ).toMatchObject({ ok: false, reason: 'incompatible-or-missing-basis' })
    const incompatibleMode = costPerVerifiedResult({
      episodes,
      attempts: attempts.map((attempt) => ({ ...attempt, mode: 'billed' as const })),
      cohort: { from, to: weekTo, mode: 'estimated', unit: 'SYN', minimumVerified: 3 },
    })
    expect(incompatibleMode).toMatchObject({ ok: false, reason: 'incompatible-measurement-mode' })
    const incompatibleUnit = costPerVerifiedResult({
      episodes,
      attempts: attempts.map((attempt) => ({ ...attempt, unit: 'OTHER' })),
      cohort: { from, to: weekTo, mode: 'estimated', unit: 'SYN', minimumVerified: 3 },
    })
    expect(incompatibleUnit).toMatchObject({ ok: false, reason: 'incompatible-measurement-unit' })
    const seven = costPerVerifiedResult({
      episodes,
      attempts,
      cohort: {
        from,
        to: from + 7 * DAY,
        mode: 'estimated',
        unit: 'SYN',
        horizonDays: 7,
        minimumVerified: 3,
      },
    })
    const thirty = costPerVerifiedResult({
      episodes,
      attempts,
      cohort: {
        from,
        to: from + 30 * DAY,
        mode: 'estimated',
        unit: 'SYN',
        horizonDays: 30,
        minimumVerified: 3,
      },
    })
    expect(seven.ok && seven.horizonDays).toBe(7)
    expect(thirty.ok && thirty.horizonDays).toBe(30)
    expect(
      costPerVerifiedResult({
        episodes,
        attempts,
        cohort: { from, to: from + DAY, mode: 'estimated', unit: 'SYN', minimumVerified: 1 },
      }),
    ).toMatchObject({ ok: false, reason: 'unsupported-horizon' })
  })

  it('refuses an improvement claim when lower expenditure hides a higher cost per verified result or guardrail regression', () => {
    const baseline = costPerVerifiedResult({
      episodes,
      attempts: attempts.map((entry) => ({ ...entry, cost: 5 })),
      cohort: { from, to: weekTo, mode: 'estimated', unit: 'SYN', minimumVerified: 3 },
    })
    // Alternative spends less overall (35 vs 50) but has fewer verified results (2 vs 3).
    const alternativeEpisodes = episodes.map((episode) =>
      episode.id === 'e3' ? { ...episode, checkpoints: [] } : episode,
    )
    const alternativeAttempts = attempts.slice(0, 4).map((entry) => ({ ...entry, cost: 5 }))
    const alternative = costPerVerifiedResult({
      episodes: alternativeEpisodes,
      attempts: alternativeAttempts,
      cohort: { from, to: weekTo, mode: 'estimated', unit: 'SYN', minimumVerified: 2 },
    })
    const verdict = assessCohortEffectiveness({
      baseline,
      alternative,
      lowerExpenditure: true,
      guardrailsPreserved: true,
    })
    expect(verdict).toMatchObject({ improved: false, status: 'not-improved' })
    expect(verdict.reason).toContain('total expenditure fell')
    const regression = assessCohortEffectiveness({
      baseline,
      alternative: baseline,
      guardrailsPreserved: false,
    })
    expect(regression).toMatchObject({ improved: false, status: 'not-improved' })
    const improved = assessCohortEffectiveness({
      baseline,
      alternative: baseline,
      guardrailsPreserved: true,
    })
    expect(improved).toMatchObject({ improved: false })
  })
})

describe('verified result evidence requirement', () => {
  it('does not count a verified flag without a done checkpoint carrying verification', () => {
    const from = Date.UTC(2026, 11, 1)
    const to = from + 7 * DAY
    const flagged = [
      {
        id: 'no-checkpoint',
        start: from + DAY,
        completedAt: from + DAY + 1000,
        outcome: 'completed',
        verifiedResult: true,
        verified: true,
        checkpoints: [],
      },
      {
        id: 'continue-only',
        start: from + 2 * DAY,
        completedAt: from + 2 * DAY + 1000,
        outcome: 'completed',
        verifiedResult: true,
        verified: true,
        checkpoints: [{ outcome: 'continue', verifiedCount: 2 }],
      },
    ]
    const attempts = flagged.map((episode) => ({ episodeId: episode.id, cost: 5 }))
    expect(
      costPerVerifiedResult({
        episodes: flagged,
        attempts,
        cohort: { from, to, mode: 'estimated', unit: 'SYN', minimumVerified: 1 },
      }),
    ).toMatchObject({ ok: false, reason: 'zero-verified-results' })
    const real = {
      id: 'real',
      start: from + 3 * DAY,
      completedAt: from + 3 * DAY + 1000,
      outcome: 'completed',
      checkpoints: [{ outcome: 'done', verifiedCount: 1 }],
    }
    expect(
      costPerVerifiedResult({
        episodes: [real, ...flagged],
        attempts: [...attempts, { episodeId: 'real', cost: 5 }],
        cohort: { from, to, mode: 'estimated', unit: 'SYN', minimumVerified: 2 },
      }),
    ).toMatchObject({ ok: false, reason: 'insufficient-observations' })
  })

  it('keeps incompatible quota units separate and consumes observed usage objects without string concatenation', () => {
    const quota = accountModes({
      resource: [
        { amount: 3, unit: 'quota', quotaUnit: 'requests', kind: 'quota', population: 'plan' },
        { amount: 5, unit: 'quota', quotaUnit: 'minutes', kind: 'quota', population: 'plan' },
      ],
    })
    expect(quota.compatible).toBe(false)
    expect(quota.totals).toHaveLength(2)
    expect(quota.totals.map((entry) => entry.amount).sort()).toEqual([3, 5])
    const observed = accountExactlyOnce({
      attempts: [
        {
          id: 'attempt-1',
          kind: 'independent-delta',
          usage: {
            inputTokens: { status: 'value', value: 10 },
            cacheReadTokens: { status: 'value', value: 2 },
            cacheWriteTokens: { status: 'absent' },
            outputTokens: { status: 'value', value: 3 },
          },
        },
      ],
    })
    expect(observed.attributed.usage).toEqual({
      inputTokens: 10,
      cacheReadTokens: 2,
      cacheWriteTokens: 0,
      outputTokens: 3,
    })
  })

  it('requires confirmed guardrail preservation and distinguishes an observed zero cost from missing attempts', () => {
    const zeroEpisode = {
      id: 'zero',
      start: 1000,
      completedAt: 2000,
      outcome: 'completed',
      checkpoints: [{ outcome: 'done', verifiedCount: 1 }],
      cost: 0,
    }
    const cohort = {
      from: 0,
      to: 7 * 24 * 60 * 60 * 1000,
      mode: 'estimated' as const,
      unit: 'SYN',
      minimumVerified: 1,
    }
    expect(
      costPerVerifiedResult({
        episodes: [{ ...zeroEpisode, start: 5000, completedAt: 6000 }],
        cohort,
      }),
    ).toMatchObject({ ok: true, value: 0, totalCost: 0 })
    expect(costPerVerifiedResult({ episodes: [zeroEpisode], attempts: [], cohort })).toMatchObject({
      ok: false,
      reason: 'unsupported-attempt-cost',
    })
    const ok = {
      ok: true as const,
      value: 10,
      verifiedResults: 3,
      totalCost: 30,
      attempts: 3,
      verifiedEpisodeIds: ['a'],
      unverifiedCompleted: [],
      openEpisodes: [],
      mode: 'estimated' as const,
      unit: 'SYN',
      horizonDays: 7,
      cutoff: 100,
      cohort: { from: 0, to: 100 },
    }
    expect(
      assessCohortEffectiveness({ baseline: ok, alternative: { ...ok, value: 5 } }),
    ).toMatchObject({ improved: false, status: 'incompatible-or-insufficient' })
    expect(
      assessCohortEffectiveness({
        baseline: ok,
        alternative: { ...ok, value: 5 },
        guardrailsPreserved: true,
      }),
    ).toMatchObject({ improved: true, status: 'improved' })
  })
})
