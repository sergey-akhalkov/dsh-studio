import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { backlogTaskMarker, registryIdOf } from '../src/host/schedule.ts'
import {
  assertFrozenSelection,
  buildFrozenIntent,
  buildPublicDraft,
  buildRecurrenceComment,
  canonicalFindingIdentity,
  canonicalTitleFor,
  checkTokenomicsDisclosure,
  tokenomicsPublishGuard as publishGuard,
  reconcileExistingWork,
  selectNextEligible,
  TOKENOMICS_PUBLIC_SECTIONS,
  tokenomicsFingerprint,
  tokenomicsLabelConflictRemedy,
  tokenomicsOperationGuard,
  tokenomicsPublishGuard,
  verifyTokenomicsFollowUp,
} from '../src/host/tokenomics-publication.ts'
import { rankCandidates } from '../src/host/tokenomics-ranking.ts'
import {
  executeTokenomicsWindow,
  readTokenomicsWindowRecords,
  recordTokenomicsRejection,
  type TokenomicsWindowContext,
} from '../src/host/tokenomics-window.ts'
import {
  BOUND_ROOT,
  DAY,
  frozenTokenomicsIntent,
  T,
  TOKENOMICS_CONFIG,
  tokenomicsCandidate,
  tokenomicsGap,
} from './fixtures/tokenomics/index.ts'

const cleanups: Array<() => Promise<void>> = []
afterEach(async () => {
  while (cleanups.length > 0) (await cleanups.pop()?.()) ?? undefined
})

async function tempRoot(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'tokenomics-publication-'))
  cleanups.push(() => rm(root, { recursive: true, force: true }))
  return root
}

function ctx(
  root: string,
  overrides: Partial<TokenomicsWindowContext> = {},
): TokenomicsWindowContext {
  return {
    checkoutPath: root,
    config: TOKENOMICS_CONFIG,
    callerPrompt: `Task ${backlogTaskMarker('tokenomics', root, registryIdOf(BOUND_ROOT))}`,
    boundRoot: BOUND_ROOT,
    now: T + 60_000,
    runStart: T + 60_000,
    ...overrides,
  }
}

async function freezePending(root: string, intent = frozenTokenomicsIntent(), now = T + 60_000) {
  const context = ctx(root, { now })
  const claimed = await executeTokenomicsWindow(
    { action: 'claim', runId: 'run-1', attempt: 'attempt-1' },
    context,
  )
  expect(claimed.ok).toBe(true)
  const frozen = await executeTokenomicsWindow(
    { action: 'freeze', runId: 'run-1', attempt: 'attempt-1', intent },
    context,
  )
  expect(frozen.ok).toBe(true)
  return intent
}

const SAFE_BODY = 'The finding uses measured resource values only.'

describe('canonical identity and existing-work reconciliation', () => {
  it('produces both exact title forms, stable fingerprints, and excludes dates, counts, versions, and measurements', () => {
    const optimize = canonicalTitleFor({
      type: 'optimization',
      component: 'Workflows',
      mechanism: 'avoid repeated transmission of unchanged verification results',
    })
    const measure = canonicalTitleFor({
      type: 'measurement-gap',
      component: 'Observability',
      missingMeasurement: 'attribute child usage to its originating task',
    })
    expect(optimize).toBe(
      '[Tokenomics][Optimize] Workflows - avoid repeated transmission of unchanged verification results',
    )
    expect(measure).toBe(
      '[Tokenomics][Measure] Observability - attribute child usage to its originating task',
    )
    expect(tokenomicsFingerprint(optimize)).toMatch(/^[0-9a-f]{16}$/u)
    expect(tokenomicsFingerprint(optimize)).toBe(
      tokenomicsFingerprint(`  ${optimize.replace('Workflows', 'workflows').toUpperCase()}  `),
    )
    expect(
      canonicalFindingIdentity({
        type: 'optimization',
        component: 'Workflows',
        mechanism: 'avoid repeated transmission',
      }).type,
    ).toBe('optimization')
    expect(() =>
      canonicalTitleFor({ type: 'measurement-gap', component: 'Observability' }),
    ).toThrow()
    // Changing observations, prices, dates, or ranks never enters the title.
    const sameTitle = canonicalTitleFor({
      type: 'optimization',
      component: 'Workflows',
      mechanism: 'avoid repeated transmission of unchanged verification results',
    })
    expect(sameTitle).toBe(optimize)
    expect(optimize).not.toMatch(/\d{4}-|\bv\d|day|%|rank/u)
  })

  it('reconciles open/closed canonical, foreign, full change/PR/private/performance coverage, and mapped measurement links', () => {
    const candidate = tokenomicsCandidate({
      id: 'c1',
      component: 'Workflows',
      mechanism: 'avoid repeated work c1',
    })
    const title = canonicalTitleFor({
      type: 'optimization',
      component: 'Workflows',
      mechanism: 'avoid repeated work c1',
    })
    const baseIssue = {
      number: 10,
      title,
      body: 'Synthetic issue body',
      appAuthor: true,
      labels: ['tokenomics'],
      state: 'OPEN' as const,
    }
    expect(reconcileExistingWork(candidate, { issues: [baseIssue] })).toMatchObject({
      status: 'full',
      action: 'comment',
      canonicalIssue: 10,
      canonicalFingerprint: tokenomicsFingerprint(title),
    })
    expect(
      reconcileExistingWork(candidate, { issues: [{ ...baseIssue, state: 'CLOSED' }] }),
    ).toMatchObject({ status: 'full', action: 'reopen', canonicalIssue: 10 })
    expect(
      reconcileExistingWork(candidate, {
        issues: [{ ...baseIssue, appAuthor: false, author: 'someone-else' }],
      }),
    ).toMatchObject({ status: 'foreign', action: 'none' })
    expect(
      reconcileExistingWork(candidate, {
        issues: [{ ...baseIssue, appAuthor: false }],
        appLogin: 'synthetic-app',
      }),
    ).toMatchObject({ status: 'foreign' })
    expect(
      reconcileExistingWork(candidate, {
        activeChanges: [
          {
            name: 'change-full',
            component: 'Workflows',
            mechanism: 'avoid repeated work c1',
            coverage: 'full',
          },
        ],
      }),
    ).toMatchObject({ status: 'full', action: 'none', coverage: 'full' })
    const partial = reconcileExistingWork(candidate, {
      activeChanges: [
        {
          name: 'change-partial',
          component: 'Workflows',
          mechanism: 'avoid repeated work c1',
          coverage: 'partial',
          remainder: {
            mechanism: 'avoid repeated context copies',
            acceptance: ['verify one uncovered execution'],
            verified: true,
          },
        },
      ],
    })
    expect(partial).toMatchObject({ status: 'partial', action: 'create', coverage: 'partial' })
    expect(partial.uncoveredRemainder?.mechanism).toBe('avoid repeated context copies')
    expect(
      reconcileExistingWork(candidate, {
        pullRequests: [{ number: 3, title: `PR: ${title}`, merged: false }],
      }),
    ).toMatchObject({ status: 'full', action: 'none', references: ['pr:#3'] })
    expect(
      reconcileExistingWork(candidate, {
        pullRequests: [{ number: 3, title: `PR: ${title}`, merged: true }],
      }),
    ).toMatchObject({ status: 'implemented', action: 'none' })
    expect(
      reconcileExistingWork(candidate, {
        privateRecords: [
          {
            id: 'private-1',
            component: 'Workflows',
            mechanism: 'avoid repeated work c1',
            coverage: 'full',
          },
        ],
      }),
    ).toMatchObject({ status: 'full', action: 'none' })
    expect(
      reconcileExistingWork(candidate, {
        performanceFindings: [
          {
            id: 'perf-1',
            title: '[Performance][Optimize] Workflows - avoid repeated work c1',
            job: 'performance-tuning',
            component: 'Workflows',
            mechanism: 'avoid repeated work c1',
          },
        ],
      }),
    ).toMatchObject({ status: 'full', action: 'none' })
  })

  it('keeps measurement and optimization identities distinct, links a later optimization, and selects the next eligible candidate with its actual rank', () => {
    const measureTitle = canonicalTitleFor({
      type: 'measurement-gap',
      component: 'Workflows',
      missingMeasurement: 'avoid repeated work c1',
    })
    const measureCandidate = tokenomicsCandidate({
      id: 'measure',
      type: 'measurement-gap',
      mechanism: 'measure missing attribution',
      missingMeasurement: 'avoid repeated work c1',
      gap: tokenomicsGap({ id: 'gap-c1', missingMeasurement: 'avoid repeated work c1' }),
    })
    const optimizeCandidate = tokenomicsCandidate({
      id: 'optimize',
      component: 'Workflows',
      mechanism: 'avoid repeated work c1',
    })
    expect(
      canonicalFindingIdentity({
        type: 'measurement-gap',
        component: 'Workflows',
        missingMeasurement: 'avoid repeated work c1',
      }),
    ).not.toEqual(
      canonicalFindingIdentity({
        type: 'optimization',
        component: 'Workflows',
        mechanism: 'avoid repeated work c1',
      }),
    )
    const measurementIssue = {
      number: 9,
      title: measureTitle,
      appAuthor: true,
      state: 'OPEN' as const,
    }
    const optimizeReconciliation = reconcileExistingWork(optimizeCandidate, {
      issues: [measurementIssue],
    })
    expect(optimizeReconciliation).toMatchObject({
      status: 'eligible',
      action: 'create',
      relatedMeasurementIssue: 9,
    })
    expect(reconcileExistingWork(measureCandidate, { issues: [measurementIssue] })).toMatchObject({
      status: 'full',
      action: 'comment',
      canonicalIssue: 9,
    })
    // An optimization issue does not satisfy a measurement identity.
    const optimizationIssue = {
      number: 11,
      title: canonicalTitleFor({
        type: 'optimization',
        component: 'Workflows',
        mechanism: 'avoid repeated work c1',
      }),
      appAuthor: true,
      state: 'OPEN' as const,
    }
    expect(reconcileExistingWork(measureCandidate, { issues: [optimizationIssue] })).toMatchObject({
      status: 'eligible',
      action: 'create',
    })
    // Next eligible preserves rank 2 when the leader is covered.
    const leader = tokenomicsCandidate({
      id: 'leader',
      supportedRange: { lower: 900, upper: 1000 },
    })
    const next = tokenomicsCandidate({ id: 'next', supportedRange: { lower: 500, upper: 600 } })
    const ranking = rankCandidates([leader, next])
    const selected = selectNextEligible(
      ranking,
      [leader, next],
      [
        {
          candidateId: 'leader',
          identity: canonicalFindingIdentity({
            type: 'optimization',
            component: leader.component,
            mechanism: leader.mechanism,
          }),
          status: 'full',
          action: 'none',
          coverage: 'full',
          reason: 'covered',
          references: [],
        },
        {
          candidateId: 'next',
          identity: canonicalFindingIdentity({
            type: 'optimization',
            component: next.component,
            mechanism: next.mechanism,
          }),
          status: 'eligible',
          action: 'create',
          coverage: 'none',
          reason: 'none',
          references: [],
        },
      ],
    )
    expect(selected).toMatchObject({ rank: 2, candidate: { id: 'next' } })
    expect(selected?.title).toContain('[Tokenomics][Optimize]')
  })
})

describe('partial performance finding reconciliation', () => {
  it('evaluates the proven uncovered remainder instead of suppressing it as full coverage', () => {
    const candidate = tokenomicsCandidate({
      id: 'c1',
      component: 'Workflows',
      mechanism: 'avoid repeated work c1',
    })
    const title = canonicalTitleFor({
      type: 'optimization',
      component: 'Workflows',
      mechanism: 'avoid repeated work c1',
    })
    const partial = reconcileExistingWork(candidate, {
      performanceFindings: [
        {
          id: 'perf-1',
          title: `[Performance][Optimize] Workflows - avoid repeated work c1`,
          component: 'Workflows',
          mechanism: 'avoid repeated work c1',
          coverage: 'partial',
          remainder: {
            mechanism: 'avoid repeated context copies',
            acceptance: ['verify one uncovered execution'],
            verified: true,
          },
        },
      ],
    })
    expect(partial).toMatchObject({ status: 'partial', action: 'create', coverage: 'partial' })
    expect(partial.uncoveredRemainder?.mechanism).toBe('avoid repeated context copies')
    const unproven = reconcileExistingWork(candidate, {
      performanceFindings: [
        {
          id: 'perf-2',
          title: `[Performance][Optimize] Workflows - avoid repeated work c1`,
          component: 'Workflows',
          mechanism: 'avoid repeated work c1',
          coverage: 'partial',
        },
      ],
    })
    expect(unproven).toMatchObject({ status: 'partial', action: 'none', coverage: 'partial' })
    expect(title).toContain('[Tokenomics][Optimize]')
  })
})

describe('public draft, recurrence comment, and commercial disclosure boundary', () => {
  const draftInput = {
    type: 'optimization' as const,
    mode: 'resource' as const,
    unit: 'tokens/day',
    component: 'Workflows',
    mechanism: 'avoid repeated context transmission',
    impact: {
      supportedSaving: '1200 tokens/day',
      affectedResults: 5,
      rank: 1,
      totalRanked: 3,
      evidenceQuality: 'measured',
      causeConfidence: 'controlled',
    },
    selection: {
      rationale: 'Highest conservative resource saving inside the comparable population.',
      candidates: [
        { label: 'Candidate A', summary: 'repeated context', impact: '1200 tokens/day' },
      ],
    },
    evidence: {
      window: {
        from: '2026-12-07T04:00:00Z',
        to: '2026-12-14T04:00:00Z',
        label: 'recent' as const,
      },
      occurrences: 5,
      independentSamples: 3,
      coverage: '100% of applicable component usage',
      baseline: 'controlled removal',
      baselineProvenance: 'controlled',
      calculationMethod: 'observed resource minus controlled baseline per current execution',
      publicSafeValues: '1200 tokens/day',
    },
    cause: 'Repeated unchanged context was transmitted in observed executions.',
    direction: 'Reuse the verified unchanged context for the next comparable execution.',
    acceptance: ['resource cost per verified result falls over 7 comparable days'],
    guardrails: ['verified completion preserved', 'active time p50 and p90 do not worsen'],
    related: { issues: [9], activeChanges: ['related-change'] },
  }

  it('builds both title forms with eight fixed sections in exact order', () => {
    const draft = buildPublicDraft(draftInput)
    expect(draft.title).toBe(
      '[Tokenomics][Optimize] Workflows - avoid repeated context transmission',
    )
    expect(draft.identity.type).toBe('optimization')
    expect(draft.fingerprint).toBe(tokenomicsFingerprint(draft.title))
    expect(draft.body.indexOf('## 1. Expected daily impact')).toBe(0)
    for (let index = 0; index < TOKENOMICS_PUBLIC_SECTIONS.length; index += 1) {
      const current = draft.body.indexOf(`## ${TOKENOMICS_PUBLIC_SECTIONS[index]}`)
      expect(current).toBeGreaterThanOrEqual(0)
      if (index > 0) {
        const previous = draft.body.indexOf(`## ${TOKENOMICS_PUBLIC_SECTIONS[index - 1]}`)
        expect(current).toBeGreaterThan(previous)
      }
    }
    expect(draft.body).toContain('Measurement mode | resource')
    const measureDraft = buildPublicDraft({
      ...draftInput,
      type: 'measurement-gap',
      mode: 'resource',
      unit: 'tokens',
      mechanism: 'attribute unlinked child work',
      missingMeasurement: 'originating task ownership for unlinked child sessions',
      impact: {
        observedExposure: '5000 tokens',
        affectedResults: 4,
        evidenceQuality: 'observed',
        causeConfidence: 'unknown',
      },
      evidence: { ...draftInput.evidence, observedExposure: '5000 tokens' },
    })
    expect(measureDraft.title).toBe(
      '[Tokenomics][Measure] Workflows - originating task ownership for unlinked child sessions',
    )
    expect(measureDraft.body).toContain('Recoverable savings: unknown')
    const measure = buildRecurrenceComment({
      type: 'measurement-gap',
      metrics: [
        {
          label: 'Observed exposure',
          previous: '4000 tokens',
          current: '5000 tokens',
          delta: '+1000 tokens',
        },
      ],
      affectedResults: { previous: 3, current: 4, delta: 1 },
      coverageDelta: 'coverage fell from 90% to 85%',
    })
    expect(measure.indexOf('## 1.')).toBeLessThan(measure.indexOf('## 2.'))
    expect(measure.indexOf('## 2.')).toBeLessThan(measure.indexOf('## 5.'))
    expect(measure).toContain('| Observed exposure | 4000 tokens | 5000 tokens | +1000 tokens |')
    expect(measure).toContain('Previous: 3, current: 4, delta: 1')
    expect(measure.indexOf('## 6.')).toBeLessThan(measure.indexOf('## 8.'))
  })

  it('allows public-safe resource and relative values and rejects private identifiers, paths, session content, secrets, hidden markers, tariffs, billing, and reconstructible terms', () => {
    expect(
      checkTokenomicsDisclosure({
        title: '[Tokenomics][Optimize] Workflows - avoid repeated reads',
        body: `${SAFE_BODY}\nResource use fell by 20% relative; 1,200 tokens/day; see docs/contributing.md.`,
        mode: 'resource',
      }),
    ).toEqual({ ok: true })
    const bad: Array<[string, string]> = [
      ['sessionId=abcdef123456', 'sessionId=abcdef123456'],
      [
        'session 4f1c2f5e-3a22-4a63-9f13-4a1c7d8e9b0a',
        'session 4f1c2f5e-3a22-4a63-9f13-4a1c7d8e9b0a',
      ],
      ['machine path', ['See ', 'C:', '\\', 'Users', '\\', 'owner', '\\', 'private.md'].join('')],
      ['session quote', 'user: personal session message'],
      ['secret', ['found ', 'sk-', 'A'.repeat(24)].join('')],
      ['hidden marker', '<!-- hidden publisher marker -->'],
      ['tariff configuration key', 'inputPerMillion 2'],
      ['tariff path', 'read .dsh/tokenomics.json for the rates'],
      ['billing record', 'The billing record shows a confirmed provider charge'],
      ['subscription terms', 'Subscription amount 100'],
      ['monetary currency amount', 'The monthly saving is $100'],
      ['substituted rate', '1000 tokens at 2 per million'],
    ]
    for (const [label, body] of bad) {
      const result = checkTokenomicsDisclosure({
        title: '[Tokenomics][Optimize] Workflows - avoid repeated reads',
        body,
        mode: 'resource',
      })
      expect(result.ok, label).toBe(false)
    }
    const reconstructible = checkTokenomicsDisclosure({
      title: '[Tokenomics][Optimize] Workflows - avoid repeated reads',
      body: 'Resource 1000 tokens/day and 20% relative reduction.',
      mode: 'estimated',
      substitutedRates: [2],
      resourceQuantities: [1000],
    })
    expect(reconstructible).toMatchObject({ ok: false, rule: 'reconstructible-disclosure' })
  })
})

describe('frozen selection guard and pre-send rejection', () => {
  it('accepts only a matching pending frozen intent and refuses changed title, body, labels, occurrence, runId, substitutes, quiet windows, and caps', async () => {
    const root = await tempRoot()
    const intent = await freezePending(root) // create intent
    const safeBody = intent.body
    const baseInput = {
      root,
      config: { ...TOKENOMICS_CONFIG, jobs: [{ ...TOKENOMICS_CONFIG.jobs[0]!, cap: 5 }] },
      jobId: 'tokenomics',
      title: intent.title,
      body: safeBody,
      labels: ['tokenomics'],
      occurrence: intent.occurrence,
      runId: intent.runId,
    }
    expect(await tokenomicsPublishGuard(baseInput)).toBeUndefined()
    expect(await assertFrozenSelection(baseInput)).toMatchObject({ ok: true })
    expect(
      await tokenomicsPublishGuard({
        ...baseInput,
        title: '[Tokenomics][Optimize] Workflows - different mechanism',
      }),
    ).toMatch(/does not match/u)
    expect(await tokenomicsPublishGuard({ ...baseInput, body: `${safeBody} changed` })).toMatch(
      /does not match/u,
    )
    expect(await tokenomicsPublishGuard({ ...baseInput, labels: ['tokenomics', 'extra'] })).toMatch(
      /does not match/u,
    )
    expect(
      await tokenomicsPublishGuard({ ...baseInput, labels: ['performance-optimization'] }),
    ).toMatch(/tokenomics/u)
    expect(await tokenomicsPublishGuard({ ...baseInput, occurrence: '20261213T040000Z' })).toMatch(
      /does not match|no frozen/u,
    )
    expect(await tokenomicsPublishGuard({ ...baseInput, runId: 'other-run' })).toMatch(
      /does not match|no frozen/u,
    )
    // A second candidate cannot bypass the frozen intent even with an increased cap.
    expect(
      await tokenomicsPublishGuard({
        ...baseInput,
        title: '[Tokenomics][Optimize] Workflows - other finding',
        body: 'Synthetic other candidate.',
      }),
    ).toMatch(/does not match/u)
    // Concrete operation must agree with the frozen intent kind.
    expect(await tokenomicsOperationGuard({ ...baseInput, operation: 'create' })).toBeUndefined()
    expect(
      await tokenomicsOperationGuard({ ...baseInput, operation: 'confirm-create', issue: 1 }),
    ).toBeUndefined()
    expect(
      await tokenomicsOperationGuard({ ...baseInput, operation: 'comment', issue: 1 }),
    ).toMatch(/does not allow/u)
    // Approval-label collision refuses with the registry configuration remedy.
    const colliding = {
      ...TOKENOMICS_CONFIG,
      labels: { ...TOKENOMICS_CONFIG.labels, approval: 'TOKENOMICS' },
    }
    expect(tokenomicsLabelConflictRemedy(colliding)).toMatch(/labels\.approval/u)
    expect(await tokenomicsPublishGuard({ ...baseInput, config: colliding })).toMatch(
      /labels\.approval|configuration/u,
    )
    // Replay after confirmed published is terminal and refuses all further writes for that occurrence.
    const published = await executeTokenomicsWindow(
      {
        action: 'complete',
        runId: 'run-1',
        attempt: 'attempt-1',
        outcome: 'published',
        report: 'publication-1',
      },
      ctx(root, { now: T + 120_000, confirmed: async () => true }),
    )
    expect(published.ok).toBe(true)
    expect(await tokenomicsPublishGuard(baseInput)).toMatch(
      /no frozen tokenomics publication intent/u,
    )
    const quietRoot = await tempRoot()
    await executeTokenomicsWindow(
      { action: 'claim', runId: 'run-1', attempt: 'attempt-1' },
      ctx(quietRoot),
    )
    await executeTokenomicsWindow(
      { action: 'complete', runId: 'run-1', attempt: 'attempt-1', outcome: 'quiet' },
      ctx(quietRoot, { now: T + 120_000 }),
    )
    expect(
      await tokenomicsPublishGuard({
        ...baseInput,
        root: quietRoot,
        occurrence: '20261214T040000Z',
      }),
    ).toMatch(/no frozen tokenomics publication intent/u)
  })

  it('allows comment and reopen intents, consumes one allowance, and keeps pending after an unconfirmed external result', async () => {
    for (const [kind, state, operation] of [
      ['comment', 'OPEN', 'comment'],
      ['reopen', 'CLOSED', 'reopen'],
    ] as const) {
      const root = await tempRoot()
      const intent = await freezePending(
        root,
        frozenTokenomicsIntent({ intent: kind, runId: 'run-1' }),
      )
      const input = {
        root,
        config: TOKENOMICS_CONFIG,
        jobId: 'tokenomics',
        title: intent.title,
        body: intent.body,
        labels: ['tokenomics'],
        occurrence: intent.occurrence,
        runId: intent.runId,
      }
      expect(await tokenomicsPublishGuard(input)).toBeUndefined()
      expect(await tokenomicsOperationGuard({ ...input, operation })).toBeUndefined()
      const unconfirmed = await executeTokenomicsWindow(
        { action: 'complete', runId: 'run-1', attempt: 'attempt-1', outcome: 'published' },
        ctx(root, { now: T + 120_000, confirmed: async () => false }),
      )
      expect(unconfirmed).toMatchObject({ ok: false, reason: 'unconfirmed' })
      expect((await readTokenomicsWindowRecords(root))[0]?.state).toBe('pending')
      expect(await tokenomicsPublishGuard(input)).toBeUndefined()
      const confirmed = await executeTokenomicsWindow(
        { action: 'complete', runId: 'run-1', attempt: 'attempt-1', outcome: 'published' },
        ctx(root, { now: T + 130_000, confirmed: async () => true }),
      )
      expect(confirmed.ok).toBe(true)
      if (!confirmed.ok) return
      expect(confirmed.record).toMatchObject({ state: 'published', selection: intent })
      expect(await tokenomicsPublishGuard(input)).toMatch(/no frozen/u)
      // Next daily occurrence can be claimed only after the terminal published window.
      const next = await executeTokenomicsWindow(
        { action: 'claim', runId: 'run-next', attempt: 'attempt-next' },
        ctx(root, { now: T + DAY + 60_000, runStart: T + DAY + 60_000 }),
      )
      expect(next.ok && next.record?.instant).toBe(T + DAY)
      expect(state).toBeDefined()
    }
  })

  it('definitively withholds sanitizer and commercial disclosure refusals with no substitute and preserves the frozen candidate', async () => {
    for (const body of ['inputPerMillion: 2', 'user: personal session message']) {
      const root = await tempRoot()
      const intent = await freezePending(root, frozenTokenomicsIntent({ body, runId: 'run-1' }))
      const refusal = await tokenomicsPublishGuard({
        root,
        config: TOKENOMICS_CONFIG,
        jobId: 'tokenomics',
        title: intent.title,
        body,
        labels: ['tokenomics'],
        occurrence: intent.occurrence,
        runId: intent.runId,
      })
      expect(refusal).toMatch(/disclosure check rejected|withheld/u)
      const records = await readTokenomicsWindowRecords(root)
      expect(records[0]).toMatchObject({
        state: 'withheld',
        outcome: 'withheld',
        selection: intent,
      })
      expect(records[0]?.rejection).toMatch(/disclosure|sanitizer/u)
      // The rejected text cannot be retried, and a substitute candidate cannot publish for the occurrence.
      expect(
        await tokenomicsPublishGuard({
          root,
          config: TOKENOMICS_CONFIG,
          jobId: 'tokenomics',
          title: intent.title,
          body,
          labels: ['tokenomics'],
          occurrence: intent.occurrence,
          runId: intent.runId,
        }),
      ).toMatch(/no frozen tokenomics publication intent/u)
      expect(
        await tokenomicsPublishGuard({
          root,
          config: TOKENOMICS_CONFIG,
          jobId: 'tokenomics',
          title: '[Tokenomics][Optimize] Workflows - substitute finding',
          body: SAFE_BODY,
          labels: ['tokenomics'],
          occurrence: intent.occurrence,
          runId: intent.runId,
        }),
      ).toMatch(/no frozen tokenomics publication intent/u)
      const next = await executeTokenomicsWindow(
        { action: 'claim', runId: 'run-next', attempt: 'attempt-next' },
        ctx(root, { now: T + DAY + 5 * 60_000, runStart: T + DAY + 5 * 60_000 }),
      )
      expect(next.ok && next.record?.instant).toBe(T + DAY)
    }
    // Direct sanitizer hook still records withheld and preserves selection.
    const root = await tempRoot()
    const intent = await freezePending(root, frozenTokenomicsIntent({ runId: 'run-1' }))
    const recorded = await recordTokenomicsRejection({
      checkoutPath: root,
      occurrence: intent.occurrence,
      runId: intent.runId,
      reason: 'sanitizer rejected the frozen draft: secret',
      diagnostics: ['secret rule'],
    })
    expect(recorded.ok && recorded.record?.state).toBe('withheld')
  })

  it('builds freeze payloads with exact digests and accepts create/comment/reopen operation semantics', async () => {
    const window = { instant: T, from: T - DAY, to: T, label: 'current' as const }
    const intent = buildFrozenIntent({
      window,
      mode: 'resource',
      type: 'optimization',
      candidateId: 'candidate-1',
      title: '[Tokenomics][Optimize] Workflows - avoid repeated reads',
      runId: 'run-1',
      intent: 'create',
      body: SAFE_BODY,
    })
    expect(intent.occurrence).toBe('20261214T040000Z')
    expect(intent.fingerprint).toBe(tokenomicsFingerprint(intent.title))
    const root = await tempRoot()
    const context = ctx(root)
    await executeTokenomicsWindow(
      { action: 'claim', runId: 'run-1', attempt: 'attempt-1' },
      context,
    )
    const frozen = await executeTokenomicsWindow(
      { action: 'freeze', runId: 'run-1', attempt: 'attempt-1', intent },
      context,
    )
    expect(frozen.ok).toBe(true)
    expect(
      await assertFrozenSelection({
        root,
        config: TOKENOMICS_CONFIG,
        jobId: 'tokenomics',
        title: intent.title,
        body: intent.body,
        labels: ['tokenomics'],
        occurrence: intent.occurrence,
        runId: intent.runId,
      }),
    ).toMatchObject({ ok: true })
    // A foreign job passes the tokenomics guard untouched.
    expect(
      await tokenomicsPublishGuard({
        root,
        config: TOKENOMICS_CONFIG,
        jobId: 'exploratory',
        title: 'Other',
        body: 'Other',
        occurrence: 'x',
      }),
    ).toBeUndefined()
    expect(
      await publishGuard({
        root,
        config: TOKENOMICS_CONFIG,
        jobId: 'performance-tuning',
        title: 'Other',
        body: 'Other',
        occurrence: 'x',
      }),
    ).toBeUndefined()
  })

  it('re-exports private follow-up verification and never closes or grants approval', async () => {
    const result = verifyTokenomicsFollowUp(
      { candidateId: 'c1', baselineCost: 100, targetCost: 80, unit: 'tokens', mode: 'resource' },
      { comparable: true, observedCost: 70, samples: 3, unit: 'tokens', mode: 'resource' },
    )
    expect(result).toMatchObject({
      status: 'improved',
      stopRecurrence: true,
      autoClose: false,
      ownerApproval: false,
    })
  })
})
