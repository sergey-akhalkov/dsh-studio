import { describe, expect, it } from 'vitest'
import { costPerVerifiedResult } from '../src/host/tokenomics-accounting.ts'
import { TOKENOMICS_POLICY } from '../src/host/tokenomics-contract.ts'
import { qualifyCandidate, selectFinding } from '../src/host/tokenomics-ranking.ts'
import { DAY, tokenomicsCandidate } from './fixtures/tokenomics/index.ts'

describe('tokenomics calibration policy', () => {
  it('keeps the initial 3/10/20, 80%, 25%, 7-30 day, 30 minute, 1 experiment, 3 repetition, and 5 minute values', () => {
    expect(TOKENOMICS_POLICY).toEqual({
      currentObservations: 1,
      directSamples: 3,
      comparativePerSide: 10,
      statisticalPerSide: 20,
      coverage: 0.8,
      uncertainty: 0.25,
      horizonDaysMin: 7,
      horizonDaysMax: 30,
      investigationBudgetMinutes: 30,
      maxExperiments: 1,
      maxRepetitions: 3,
      experimentBudgetMinutes: 5,
    })
  })

  it('retains initial thresholds against representative synthetic fixtures where evidence does not justify a change', () => {
    const directAtBoundary = qualifyCandidate(
      tokenomicsCandidate({ id: 'direct-3', independentSamples: 3 }),
    )
    const directBelow = qualifyCandidate(
      tokenomicsCandidate({ id: 'direct-2', independentSamples: 2 }),
    )
    expect(directAtBoundary.level).toBe('verified')
    expect(directBelow.level).toBe('measured')
    expect(
      qualifyCandidate(
        tokenomicsCandidate({
          id: 'comparative-10',
          claim: 'comparative',
          independentSamples: 10,
          baselineSamples: 10,
        }),
      ).level,
    ).toBe('verified')
    expect(
      qualifyCandidate(
        tokenomicsCandidate({
          id: 'comparative-9',
          claim: 'comparative',
          independentSamples: 10,
          baselineSamples: 9,
        }),
      ).gates,
    ).toContain('insufficient-baseline-samples')
    expect(
      qualifyCandidate(
        tokenomicsCandidate({
          id: 'statistical-20',
          claim: 'statistical',
          independentSamples: 20,
          baselineSamples: 20,
        }),
      ).level,
    ).toBe('verified')
    expect(
      qualifyCandidate(
        tokenomicsCandidate({
          id: 'statistical-19',
          claim: 'statistical',
          independentSamples: 20,
          baselineSamples: 19,
        }),
      ).gates,
    ).toContain('insufficient-baseline-samples')
    expect(qualifyCandidate(tokenomicsCandidate({ id: 'coverage-80', coverage: 0.8 })).level).toBe(
      'verified',
    )
    expect(
      qualifyCandidate(tokenomicsCandidate({ id: 'coverage-79', coverage: 0.79 })).gates,
    ).toContain('coverage')
    expect(
      qualifyCandidate(
        tokenomicsCandidate({ id: 'uncertainty-25', supportedRange: { lower: 300, upper: 500 } }),
      ).level,
    ).toBe('verified')
    expect(
      qualifyCandidate(
        tokenomicsCandidate({ id: 'uncertainty-26', supportedRange: { lower: 290, upper: 510 } }),
      ).gates,
    ).toContain('uncertainty')
    const start = Date.UTC(2026, 11, 1)
    const verifiedEpisodes = [1, 2, 3].map((day) => ({
      id: `e${String(day)}`,
      start: start + day * DAY,
      completedAt: start + day * DAY + 1000,
      outcome: 'completed',
      checkpoints: [{ outcome: 'done', verifiedCount: 1 }],
    }))
    const attempts = verifiedEpisodes.map((episode) => ({
      episodeId: episode.id,
      cost: 10,
      mode: 'resource' as const,
      unit: 'tokens',
    }))
    expect(
      costPerVerifiedResult({
        episodes: verifiedEpisodes,
        attempts,
        cohort: {
          from: start,
          to: start + 7 * DAY,
          mode: 'resource',
          unit: 'tokens',
          horizonDays: 7,
        },
      }),
    ).toMatchObject({ ok: true, horizonDays: 7, value: 10 })
    expect(
      costPerVerifiedResult({
        episodes: verifiedEpisodes,
        attempts,
        cohort: {
          from: start,
          to: start + 30 * DAY,
          mode: 'resource',
          unit: 'tokens',
          horizonDays: 30,
        },
      }),
    ).toMatchObject({ ok: true, horizonDays: 30, value: 10 })
    expect(
      costPerVerifiedResult({
        episodes: verifiedEpisodes,
        attempts,
        cohort: {
          from: start,
          to: start + 2 * DAY,
          mode: 'resource',
          unit: 'tokens',
          minimumVerified: 1,
        },
      }),
    ).toMatchObject({ ok: false, reason: 'unsupported-horizon' })
    // Evidence that does not justify a threshold change leaves the policy unchanged and quiet where unverified.
    expect(
      selectFinding({
        ranking: { groups: [], order: [], signals: [], withheldGlobalWinner: true, reason: 'none' },
      }).outcome,
    ).toBe('quiet')
  })
})
