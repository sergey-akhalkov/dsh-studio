import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { allocateSubscription } from '../src/host/tokenomics-accounting.ts'
import {
  loadTokenomicsConfig,
  parseTokenomicsConfig,
  resolveTariff,
  type TariffEntry,
} from '../src/host/tokenomics-tariffs.ts'

const cleanups: Array<() => Promise<void>> = []
afterEach(async () => {
  while (cleanups.length > 0) (await cleanups.pop()?.()) ?? undefined
})

function tariff(overrides: Partial<TariffEntry> = {}): TariffEntry {
  return {
    provider: 'synthetic-provider',
    model: 'synthetic-model',
    billingMode: 'metered',
    currency: 'SYN',
    effectiveFrom: '2026-01-01T00:00:00Z',
    inputPerMillion: 2,
    cacheReadPerMillion: 0.5,
    cacheWritePerMillion: 3,
    outputPerMillion: 8,
    ...overrides,
  }
}

describe('optional tokenomics tariff configuration', () => {
  it('treats absent configuration as a resource-only success', async () => {
    const root = await mkdtemp(join(tmpdir(), 'tokenomics-tariff-'))
    cleanups.push(() => rm(root, { recursive: true, force: true }))
    await expect(loadTokenomicsConfig(root)).resolves.toEqual({
      ok: true,
      present: false,
      entries: [],
      diagnostics: [],
    })
    expect(parseTokenomicsConfig(undefined)).toMatchObject({
      ok: true,
      present: false,
      entries: [],
    })
  })

  it('parses valid synthetic tariffs with all optional fields', () => {
    const parsed = parseTokenomicsConfig(
      JSON.stringify({
        tariffs: [
          tariff(),
          tariff({
            provider: 'other',
            model: 'other-model',
            inputPerMillion: 0,
            subscriptionAmount: 10,
            billingPeriodFrom: '2026-01-01T00:00:00Z',
            billingPeriodTo: '2026-02-01T00:00:00Z',
            billingPeriodQuotaUnits: 100,
            allocationBasis: 'task-minutes',
            quotaUnit: 'units',
          }),
        ],
      }),
    )
    expect(parsed.ok).toBe(true)
    expect(parsed.diagnostics).toEqual([])
    expect(parsed.entries).toHaveLength(2)
    expect(parsed.entries[1]?.inputPerMillion).toBe(0)
  })

  it('reports malformed JSON and root shape without exposing private values', () => {
    const secret = 'PRIVATE-CONFIG-VALUE'
    const malformed = parseTokenomicsConfig(`{"tariffs": [${secret}`)
    expect(malformed.ok).toBe(false)
    expect(malformed.diagnostics[0]?.path).toBe('tariffs')
    expect(JSON.stringify(malformed)).not.toContain(secret)
    expect(parseTokenomicsConfig('[]')).toMatchObject({ ok: false, entries: [] })
    expect(parseTokenomicsConfig(JSON.stringify({ tariffs: {}, [secret]: true }))).toMatchObject({
      ok: false,
    })
  })

  it('validates mode, timestamps, currency, rates, amounts, quota units, and unknown keys with field paths only', () => {
    const secret = 'SECRET-COMMERCIAL-VALUE'
    const text = JSON.stringify({
      tariffs: [
        {
          ...tariff({ provider: secret, model: 'model-x' }),
          billingMode: 'free-forever',
          currency: '',
          effectiveFrom: 'not-a-date',
          effectiveTo: '2025-01-01T00:00:00Z',
          inputPerMillion: -1,
          cacheReadPerMillion: secret,
          subscriptionAmount: -5,
          quotaUnit: '',
          allocationBasis: '',
          billingPeriodFrom: 'bad',
          billingPeriodTo: 'bad',
          billingPeriodQuotaUnits: 0,
          unknownPrivateKey: secret,
        },
      ],
    })
    const parsed = parseTokenomicsConfig(text)
    expect(parsed.ok).toBe(false)
    const paths = parsed.diagnostics.map((entry) => entry.path)
    expect(paths).toEqual(
      expect.arrayContaining([
        'tariffs[0].unknownPrivateKey',
        'tariffs[0].billingMode',
        'tariffs[0].currency',
        'tariffs[0].effectiveFrom',
        'tariffs[0].inputPerMillion',
        'tariffs[0].cacheReadPerMillion',
        'tariffs[0].subscriptionAmount',
        'tariffs[0].quotaUnit',
        'tariffs[0].allocationBasis',
        'tariffs[0].billingPeriodFrom',
        'tariffs[0].billingPeriodQuotaUnits',
      ]),
    )
    expect(parsed.entries).toEqual([])
    expect(JSON.stringify(parsed)).not.toContain(secret)
  })

  it('rejects monetary values without currency and inverted effective intervals', () => {
    const missingCurrency = parseTokenomicsConfig(
      JSON.stringify({ tariffs: [{ ...tariff(), currency: undefined }] }),
    )
    expect(missingCurrency.ok).toBe(false)
    expect(missingCurrency.diagnostics.some((entry) => entry.path.endsWith('.currency'))).toBe(true)
    const inverted = parseTokenomicsConfig(
      JSON.stringify({
        tariffs: [
          tariff({ effectiveFrom: '2026-02-01T00:00:00Z', effectiveTo: '2026-01-01T00:00:00Z' }),
        ],
      }),
    )
    expect(inverted.ok).toBe(false)
    expect(inverted.diagnostics[0]?.path).toBe('tariffs[0].effectiveTo')
  })
})

describe('tariff resolution by provider, model, and consumption time', () => {
  const entries = [
    tariff({
      effectiveFrom: '2026-01-01T00:00:00Z',
      effectiveTo: '2026-02-01T00:00:00Z',
      inputPerMillion: 1,
    }),
    tariff({
      effectiveFrom: '2026-02-01T00:00:00Z',
      effectiveTo: '2026-03-01T00:00:00Z',
      inputPerMillion: 2,
    }),
    tariff({ effectiveFrom: '2026-03-01T00:00:00Z', inputPerMillion: 3 }),
    tariff({
      provider: 'other-provider',
      model: 'synthetic-model',
      effectiveFrom: '2026-01-01T00:00:00Z',
      inputPerMillion: 99,
    }),
    tariff({
      provider: 'synthetic-provider',
      model: 'other-model',
      effectiveFrom: '2026-01-01T00:00:00Z',
      inputPerMillion: 88,
    }),
  ]
  const route = { provider: 'synthetic-provider', model: 'synthetic-model' }

  it('uses inclusive starts, exclusive ends, exact adjacent boundaries, and open-ended historical intervals', () => {
    const before = resolveTariff(entries, route, Date.parse('2026-01-01T00:00:00Z'))
    expect(before.ok && before.tariff.inputPerMillion).toBe(1)
    const end = resolveTariff(entries, route, Date.parse('2026-02-01T00:00:00Z') - 1)
    expect(end.ok && end.tariff.inputPerMillion).toBe(1)
    const boundary = resolveTariff(entries, route, Date.parse('2026-02-01T00:00:00Z'))
    expect(boundary.ok && boundary.tariff.inputPerMillion).toBe(2)
    const open = resolveTariff(entries, route, Date.parse('2027-01-01T00:00:00Z'))
    expect(open.ok && open.tariff.inputPerMillion).toBe(3)
  })

  it('does not let a route inherit another provider or model rate, and leaves unmatched or sentinel routes unknown', () => {
    expect(
      resolveTariff(
        entries,
        { provider: 'unknown-provider', model: 'synthetic-model' },
        Date.parse('2026-02-10T00:00:00Z'),
      ),
    ).toEqual({ ok: false, reason: 'unmatched' })
    expect(
      resolveTariff(
        entries,
        { provider: 'synthetic-provider', model: 'unknown-model' },
        Date.parse('2026-02-10T00:00:00Z'),
      ),
    ).toEqual({ ok: false, reason: 'unmatched' })
    expect(
      resolveTariff(
        entries,
        { provider: 'codex', model: 'codex-default' },
        Date.parse('2026-02-10T00:00:00Z'),
      ),
    ).toEqual({ ok: false, reason: 'unmatched' })
    // An explicit owner tariff covering the sentinel route is allowed.
    expect(
      resolveTariff(
        [tariff({ provider: 'codex', model: 'codex-default', inputPerMillion: 7 })],
        { provider: 'codex', model: 'codex-default' },
        Date.parse('2026-02-10T00:00:00Z'),
      ),
    ).toMatchObject({ ok: true, tariff: { inputPerMillion: 7 } })
  })

  it('rejects overlapping intervals with a field diagnostic and refuses inverted intervals', () => {
    const overlapping = parseTokenomicsConfig(
      JSON.stringify({
        tariffs: [
          tariff({ effectiveFrom: '2026-01-01T00:00:00Z', effectiveTo: '2026-03-01T00:00:00Z' }),
          tariff({ effectiveFrom: '2026-02-01T00:00:00Z' }),
        ],
      }),
    )
    expect(overlapping.ok).toBe(false)
    expect(overlapping.diagnostics.some((entry) => entry.path === 'tariffs[1].effectiveFrom')).toBe(
      true,
    )
    const resolved = resolveTariff(overlapping.entries, route, Date.parse('2026-02-15T00:00:00Z'))
    expect(resolved.ok).toBe(false)
    if (!resolved.ok) expect(resolved.reason).toBe('ambiguous')
    const inverted = [
      { ...tariff(), effectiveFrom: '2026-02-01T00:00:00Z', effectiveTo: '2026-01-01T00:00:00Z' },
    ]
    expect(resolveTariff(inverted, route, Date.parse('2026-01-15T00:00:00Z'))).toMatchObject({
      ok: false,
      reason: 'invalid',
    })
    expect(resolveTariff(entries, route, Number.NaN)).toMatchObject({
      ok: false,
      reason: 'invalid',
    })
  })
})

describe('subscription allocation from owner tariff configuration', () => {
  const input = {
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

  it('loads a subscription tariff and allocates exactly Amount*TaskQuotaUnits/PeriodQuotaUnits', async () => {
    const root = await mkdtemp(join(tmpdir(), 'tokenomics-sub-'))
    cleanups.push(() => rm(root, { recursive: true, force: true }))
    await mkdir(join(root, '.dsh'), { recursive: true })
    await writeFile(
      join(root, '.dsh', 'tokenomics.json'),
      JSON.stringify({
        tariffs: [
          {
            provider: 'synthetic-subscription',
            model: 'fixed-plan',
            billingMode: 'subscription',
            effectiveFrom: '2026-01-01T00:00:00Z',
            currency: input.currency,
            subscriptionAmount: input.subscriptionAmount,
            allocationBasis: input.allocationBasis,
            billingPeriodFrom: input.billingPeriodFrom,
            billingPeriodTo: input.billingPeriodTo,
            billingPeriodQuotaUnits: input.billingPeriodQuotaUnits,
            quotaUnit: input.quotaUnit,
          },
        ],
      }),
    )
    const loaded = await loadTokenomicsConfig(root)
    expect(loaded.ok).toBe(true)
    const entry = loaded.entries[0]
    expect(entry).toBeDefined()
    const allocated = allocateSubscription({
      ...input,
      subscriptionAmount: entry?.subscriptionAmount,
      allocationBasis: entry?.allocationBasis,
      billingPeriodFrom: entry?.billingPeriodFrom,
      billingPeriodTo: entry?.billingPeriodTo,
      billingPeriodQuotaUnits: entry?.billingPeriodQuotaUnits,
      quotaUnit: entry?.quotaUnit,
      currency: entry?.currency,
    })
    expect(allocated).toMatchObject({
      ok: true,
      allocatedCost: 2.5,
      isAllocation: true,
      confirmedPaymentSaving: false,
    })
  })

  it('returns unknown for each missing field, zero denominator, incomplete period, and incompatible units', () => {
    for (const missing of [
      'subscriptionAmount',
      'allocationBasis',
      'billingPeriodFrom',
      'billingPeriodTo',
      'billingPeriodQuotaUnits',
      'taskQuotaUnits',
      'observedPeriodFrom',
      'observedPeriodTo',
    ] as const) {
      expect(allocateSubscription({ ...input, [missing]: undefined })).toMatchObject({ ok: false })
    }
    expect(allocateSubscription({ ...input, billingPeriodQuotaUnits: 0 })).toMatchObject({
      ok: false,
    })
    expect(
      allocateSubscription({ ...input, observedPeriodTo: '2026-12-15T00:00:00Z' }),
    ).toMatchObject({ ok: false, reason: 'incomplete-billing-period' })
    expect(allocateSubscription({ ...input, taskBasis: 'other-basis' })).toMatchObject({
      ok: false,
      reason: 'incompatible-allocation-basis',
    })
    expect(allocateSubscription({ ...input, taskUnit: 'other-unit' })).toMatchObject({
      ok: false,
      reason: 'incompatible-allocation-units',
    })
    expect(allocateSubscription({ ...input, taskBasis: undefined })).toMatchObject({
      ok: false,
      reason: 'incompatible-allocation-basis',
    })
    expect(allocateSubscription({ ...input, taskUnit: undefined })).toMatchObject({
      ok: false,
      reason: 'incompatible-allocation-units',
    })
    expect(
      allocateSubscription({ ...input, billingPeriodFrom: '2026-02-31T00:00:00Z' }),
    ).toMatchObject({ ok: false, reason: 'missing-or-invalid-billing-period' })
  })

  it('never turns a quota reduction into a confirmed fixed-payment saving', () => {
    const reduced = allocateSubscription({ ...input, taskQuotaUnits: 100 })
    expect(reduced).toMatchObject({
      ok: true,
      allocatedCost: 1,
      isAllocation: true,
      confirmedPaymentSaving: false,
    })
    expect(JSON.stringify(reduced)).not.toContain('paymentSaved')
    expect(input.subscriptionAmount).toBe(100)
  })
})

describe('calendar validation for tariff intervals', () => {
  it('rejects nonexistent calendar dates while accepting a real leap day', () => {
    const base = {
      provider: 'synthetic-provider',
      model: 'synthetic-model',
      billingMode: 'metered',
      currency: 'SYN',
      inputPerMillion: 1,
    }
    for (const effectiveFrom of [
      '2026-02-31T00:00:00Z',
      '2026-02-29T00:00:00Z',
      '2026-04-31T00:00:00Z',
      '2026-13-01T00:00:00Z',
      '2026-12-01T24:00:00Z',
    ]) {
      expect(
        parseTokenomicsConfig(JSON.stringify({ tariffs: [{ ...base, effectiveFrom }] })).ok,
      ).toBe(false)
    }
    expect(
      parseTokenomicsConfig(
        JSON.stringify({ tariffs: [{ ...base, effectiveFrom: '2024-02-29T00:00:00Z' }] }),
      ).ok,
    ).toBe(true)
  })
})
