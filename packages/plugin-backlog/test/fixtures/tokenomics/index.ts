import { createHash } from 'node:crypto'
import type { BacklogConfig } from '../../../src/host/config.ts'
import { backlogTaskMarker, registryIdOf } from '../../../src/host/schedule.ts'
import type {
  GuardrailCheck,
  TokenomicsCandidate,
  TokenomicsFrozenIntent,
  TokenomicsWindowRecord,
  UsageComponents,
} from '../../../src/host/tokenomics-contract.ts'
import type { TariffEntry } from '../../../src/host/tokenomics-tariffs.ts'

/** Synthetic tokenomics fixture shapes. No real tariff, path, session, or commercial value is present. */

export const MINUTE = 60_000
export const HOUR = 60 * MINUTE
export const DAY = 24 * HOUR
/** Daily 04:00 UTC occurrence on 2026-12-14. */
export const T = Date.UTC(2026, 11, 14, 4, 0, 0)
export const RECURRENCE = { first: Date.UTC(2026, 0, 1, 4, 0, 0), intervalMs: DAY }

export const BOUND_ROOT = '/synthetic-main'
export const AUTOMATION_CHECKOUT = '/synthetic-automation'

export const TOKENOMICS_CONFIG: BacklogConfig = {
  tracker: 'github',
  checkoutPath: AUTOMATION_CHECKOUT,
  app: { appId: '1001', installationId: '2002', privateKeySecret: 'synthetic/github-app' },
  labels: {
    approval: 'approved for work',
    automation: 'automation',
    dependencies: 'dependencies-updates',
    exploratory: 'exploratory testing',
    refactoring: 'refactoring',
    priorityPrefix: 'priority:',
    explore: 'openspec-explore',
    exploreDone: 'openspec-explore-done',
    propose: 'openspec-propose',
    proposeDone: 'openspec-propose-done',
    changeProposal: 'openspec-change-proposal',
    applyReady: 'openspec-apply-ready',
    apply: 'openspec-apply',
    changeApplying: 'openspec-change-applying',
    applyDone: 'openspec-apply-done',
  },
  jobs: [
    {
      id: 'tokenomics',
      kind: 'discovery',
      skill: 'backlog-tokenomics',
      enabled: true,
      rrule: 'DTSTART:20260101T040000Z\nRRULE:FREQ=DAILY',
      cap: 1,
    },
  ],
}

export function tokenomicsMarker(): string {
  return backlogTaskMarker('tokenomics', AUTOMATION_CHECKOUT, registryIdOf(BOUND_ROOT))
}

export function observedCount(value: number) {
  return { status: 'value' as const, value }
}

export function syntheticUsage(
  overrides: Partial<Record<'I' | 'R' | 'W' | 'O' | 'T', number | null>> = {},
): UsageComponents {
  const present = (key: keyof typeof overrides): boolean => Object.hasOwn(overrides, key)
  const observed = (value: number | null | undefined) =>
    value === null
      ? ({ status: 'invalid', reason: 'synthetic invalid count' } as const)
      : value === undefined
        ? ({ status: 'absent' } as const)
        : observedCount(value)
  const I = present('I') ? overrides.I : 1_000_000
  const R = present('R') ? overrides.R : 2_000_000
  const W = present('W') ? overrides.W : 500_000
  const O = present('O') ? overrides.O : 250_000
  return {
    inputTokens: observed(I),
    cacheReadTokens: observed(R),
    cacheWriteTokens: observed(W),
    outputTokens: observed(O),
    totalTokens: observed(present('T') ? overrides.T : 3_750_000),
  }
}

export const SYNTHETIC_TARIFFS: readonly TariffEntry[] = [
  {
    provider: 'synthetic-provider',
    model: 'synthetic-model',
    billingMode: 'metered',
    currency: 'SYN',
    effectiveFrom: '2026-01-01T00:00:00Z',
    effectiveTo: '2026-11-01T00:00:00Z',
    inputPerMillion: 2,
    cacheReadPerMillion: 0.5,
    cacheWritePerMillion: 3,
    outputPerMillion: 8,
  },
  {
    provider: 'synthetic-provider',
    model: 'synthetic-model',
    billingMode: 'metered',
    currency: 'SYN',
    effectiveFrom: '2026-11-01T00:00:00Z',
    inputPerMillion: 1,
    cacheReadPerMillion: 0.25,
    cacheWritePerMillion: 1.5,
    outputPerMillion: 4,
  },
  {
    provider: 'synthetic-subscription',
    model: 'fixed-plan',
    billingMode: 'subscription',
    currency: 'SYN',
    effectiveFrom: '2026-01-01T00:00:00Z',
    subscriptionAmount: 100,
    quotaUnit: 'quota-units',
    allocationBasis: 'task-minutes',
    billingPeriodFrom: '2026-12-01T00:00:00Z',
    billingPeriodTo: '2027-01-01T00:00:00Z',
    billingPeriodQuotaUnits: 10_000,
  },
]

export const SYNTHETIC_SCORECARDS = [
  {
    rowId: 'row-a',
    label: 'Synthetic treated cohort',
    matched: true,
    weekRelaxed: false,
    insufficient: false,
    deltas: { verifiedShare: 0, tokensP50: -100, activeMinutesP50: -1, stepsPerHumanMessageP50: 0 },
    treated: { n: 10, verifiedShare: 0.6 },
    control: { n: 10, verifiedShare: 0.6 },
    association: 'association, not proof',
  },
  {
    rowId: 'row-b',
    label: 'Relaxed-week cohort',
    matched: true,
    weekRelaxed: true,
    insufficient: false,
    deltas: { verifiedShare: 0, tokensP50: 0, activeMinutesP50: 0 },
    treated: { n: 10, verifiedShare: 0.5 },
    control: { n: 10, verifiedShare: 0.5 },
    association: 'association, not proof',
  },
] as const

export const SYNTHETIC_HYPOTHESES = [
  {
    metric: 'verified-completion-rate',
    direction: 'increase',
    threshold: 0,
    status: 'inconclusive',
    samples: 20,
    minSamples: 20,
    baseline: 0.5,
    current: 0.5,
    guardrail: { metric: 'checkpoint-coverage', regressed: false, baseline: 1, current: 1 },
  },
] as const

export function preservedGuardrails(): readonly GuardrailCheck[] {
  return [
    { name: 'verified-completion', status: 'preserved', before: 0.5, after: 0.5 },
    { name: 'overall-completion', status: 'preserved', before: 0.6, after: 0.6 },
    { name: 'failures-and-cuts', status: 'preserved', before: 0.1, after: 0.1 },
    { name: 'active-time-p50', status: 'preserved', before: 20, after: 18 },
    { name: 'active-time-p90', status: 'preserved', before: 40, after: 38 },
    { name: 'verification', status: 'preserved', before: 1, after: 1 },
    { name: 'owner-autonomy', status: 'preserved', before: 1, after: 1 },
    { name: 'process-effort', status: 'preserved', before: 3, after: 3 },
    { name: 'cost-per-verified-result', status: 'preserved', before: 100, after: 80 },
    { name: 'workload', status: 'preserved' },
    { name: 'route', status: 'preserved' },
    { name: 'tariff', status: 'preserved' },
    { name: 'cache', status: 'preserved' },
  ]
}

export function tokenomicsCandidate(
  overrides: Partial<TokenomicsCandidate> & { readonly id: string },
): TokenomicsCandidate {
  const unit = overrides.unit ?? 'tokens'
  return {
    type: 'optimization',
    component: 'workflows',
    mechanism: `avoid repeated work ${overrides.id}`,
    mode: 'resource',
    unit,
    claim: 'direct',
    occurrences: 5,
    independentSamples: 3,
    baselineSamples: 3,
    currentExposure: 5,
    observedCost: 1000,
    baseline: { cost: 500, unit, source: 'controlled', samples: 3 },
    supportedRange: { lower: 300, upper: 500 },
    coverage: 1,
    mechanismEvidence: 'controlled removal preserves the verified result',
    guardrails: preservedGuardrails(),
    verification: 'compare 3 independent comparable executions in the next seven days',
    persistence: 2,
    acceptance: ['cost per verified result falls without a guardrail regression'],
    ...overrides,
  }
}

export function tokenomicsGap(overrides: Partial<NonNullable<TokenomicsCandidate['gap']>> = {}) {
  return {
    id: 'gap:child-attribution',
    component: 'Observability',
    missingMeasurement: 'originating task ownership for unlinked child sessions',
    blockedDecision: 'decide whether unlinked child consumption is recoverable',
    observedExposure: 5000,
    currentExposure: overrides.observedExposure ?? 5000,
    unit: 'tokens',
    coverage: 0.2,
    checkedSources: ['sessions', 'parent links', 'workflow evidence'],
    acceptance: ['attribute parallel children exactly once across adjacent windows'],
    savings: 'unknown' as const,
    ...overrides,
  }
}

export function frozenTokenomicsIntent(
  overrides: Partial<TokenomicsFrozenIntent> = {},
): TokenomicsFrozenIntent {
  const title =
    overrides.title ?? '[Tokenomics][Optimize] Workflows - avoid repeated context transmission'
  const window = overrides.window ?? { instant: T, from: T - DAY, to: T, label: 'current' }
  const occurrence =
    overrides.occurrence ??
    new Date(window.instant)
      .toISOString()
      .replaceAll('-', '')
      .replaceAll(':', '')
      .replace(/\.\d{3}Z$/u, 'Z')
  const body =
    overrides.body ??
    [
      '## 1. Expected daily impact',
      '',
      '| Impact | Value |',
      '| --- | --- |',
      '| Measurement mode | resource |',
      '| Unit | tokens/day |',
      '| Supported saving / observed exposure | 1200 tokens/day |',
      '',
      '## 2. Selection rationale and anonymized comparison',
      '',
      'Synthetic rationale.',
      '',
      '## 3. Measurement evidence',
      '',
      '- Window: current',
      '- Calculation method: observed resource minus baseline',
      '- Public-safe values: 1200 tokens/day',
      '',
      '## 4. Root cause and reproduction',
      '',
      'Synthetic cause.',
      '',
      '## 5. Proposed optimization direction',
      '',
      'Synthetic direction.',
      '',
      '## 6. Checkable acceptance criteria and independent verification',
      '',
      '- resource cost falls',
      '',
      '## 7. Quality, speed, verification, autonomy, and privacy guardrails',
      '',
      '- guardrails preserved',
      '',
      '## 8. Related issues, pull requests, and active OpenSpec changes',
      '',
      '- None recorded',
    ].join('\n')
  const labels = overrides.labels ?? ['tokenomics']
  const bodyDigest = createHash('sha256').update(body).digest('hex')
  const metadataDigest = createHash('sha256')
    .update(
      JSON.stringify({
        job: 'tokenomics',
        title: title.trim(),
        labels: [...new Set(labels)].sort(),
        occurrence,
      }),
    )
    .digest('hex')
  const fingerprint = createHash('sha256')
    .update(`tokenomics\n${title.trim().replace(/\s+/gu, ' ').toLowerCase()}`)
    .digest('hex')
    .slice(0, 16)
  return {
    window,
    mode: 'resource',
    type: 'optimization',
    candidateId: 'candidate-1',
    title,
    fingerprint,
    occurrence,
    runId: 'run-1',
    intent: 'create',
    body,
    labels,
    bodyDigest,
    metadataDigest,
    ...overrides,
  }
}

export function tokenomicsWindowRecord(
  overrides: Partial<TokenomicsWindowRecord> & { readonly instant: number },
): TokenomicsWindowRecord {
  return { state: 'claimed', ...overrides }
}

export const GITHUB_ONLY_RESPONSES = {
  issueListOpen: [
    {
      number: 42,
      title: '[Tokenomics][Optimize] Workflows - avoid repeated context transmission',
      body: 'Existing synthetic body',
      state: 'OPEN',
      labels: [{ name: 'tokenomics' }],
      author: { login: 'synthetic-app[bot]', type: 'Bot' },
    },
  ],
  issueListClosed: [
    {
      number: 43,
      title: '[Tokenomics][Measure] Observability - attribute unlinked child usage',
      body: 'Existing synthetic measurement body',
      state: 'CLOSED',
      labels: [{ name: 'tokenomics' }],
      author: { login: 'synthetic-app[bot]', type: 'Bot' },
    },
  ],
} as const
