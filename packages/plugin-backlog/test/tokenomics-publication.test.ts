import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { ToolRunContext } from '@deepseek-ai/dsh-tools'
import { afterEach, describe, expect, it } from 'vitest'
import { buildPublishTool } from '../src/host/publisher.ts'
import { backlogTaskMarker, registryIdOf } from '../src/host/schedule.ts'
import { readPublication, writeIdentity } from '../src/host/state.ts'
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
  tokenomicsFrozenLabels,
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
  preservedGuardrails,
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
    callerSessionId: 'session-1',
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
      body: `Synthetic issue body\n\n<!-- dsh-studio:backlog job=tokenomics fingerprint=${tokenomicsFingerprint(title)} -->`,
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
      body: `Synthetic measurement body\n\n<!-- dsh-studio:backlog job=tokenomics fingerprint=${tokenomicsFingerprint(measureTitle)} -->`,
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
      body: `Synthetic optimization body\n\n<!-- dsh-studio:backlog job=tokenomics fingerprint=${tokenomicsFingerprint(
        canonicalTitleFor({
          type: 'optimization',
          component: 'Workflows',
          mechanism: 'avoid repeated work c1',
        }),
      )} -->`,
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

  it('refuses to comment on unmarked or non-canonical issues and prefers implemented work over an older canonical issue', () => {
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
    const marker = `<!-- dsh-studio:backlog job=tokenomics fingerprint=${tokenomicsFingerprint(title)} -->`
    const markedIssue = {
      number: 20,
      title,
      body: `Canonical body\n\n${marker}`,
      appAuthor: true,
      state: 'OPEN' as const,
      labels: ['tokenomics'],
    }
    const unmarked = reconcileExistingWork(candidate, {
      issues: [{ number: 21, title, body: 'No publisher marker', appAuthor: true, state: 'OPEN' }],
    })
    expect(unmarked).toMatchObject({ action: 'none', status: 'full', coverage: 'full' })
    const nonCanonical = reconcileExistingWork(candidate, {
      issues: [
        {
          number: 22,
          title: 'Avoid repeated work c1 in Workflows',
          body: 'mentions workflows and avoid repeated work c1',
          appAuthor: true,
          state: 'OPEN',
        },
      ],
    })
    expect(nonCanonical).toMatchObject({ action: 'none', status: 'full', coverage: 'full' })
    expect(
      reconcileExistingWork(candidate, {
        issues: [markedIssue],
        pullRequests: [{ number: 30, title: `Fix ${title}`, merged: true }],
      }),
    ).toMatchObject({ status: 'implemented', action: 'none' })
    expect(
      reconcileExistingWork(candidate, {
        issues: [markedIssue],
        privateRecords: [
          {
            id: 'impl-private',
            component: 'Workflows',
            mechanism: 'avoid repeated work c1',
            implemented: true,
          },
        ],
      }),
    ).toMatchObject({ status: 'implemented', action: 'none' })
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
    // A proven remainder without its own measurements cannot inherit the source saving or rank.
    const ranking = rankCandidates([candidate])
    expect(selectNextEligible(ranking, [candidate], [partial])).toBeUndefined()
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
    for (const mode of ['estimated', 'billed'] as const) {
      for (const body of [
        'Input fee: 2.50 dollars per 1M tokens.',
        'Input fee: 2.50 per 1M tokens.',
        'Input fee: 2.50 euros per million tokens.',
        'Input fee: 2.50 pounds per 1K tokens.',
        'Input fee: 2.50 USD per 1M tokens.',
      ]) {
        const result = checkTokenomicsDisclosure({
          title: '[Tokenomics][Optimize] Workflows - avoid repeated reads',
          body,
          mode,
        })
        expect(result.ok, `${mode}: ${body}`).toBe(false)
      }
    }
    expect(
      checkTokenomicsDisclosure({
        title: '[Tokenomics][Optimize] Workflows - avoid repeated reads',
        body: `${SAFE_BODY}\nRelative saving 20%; native use 1000000 uncached input tokens/day.`,
        mode: 'estimated',
      }),
    ).toEqual({ ok: true })
    expect(
      checkTokenomicsDisclosure({
        title: '[Tokenomics][Optimize] Workflows - avoid repeated context transmission',
        body: frozenTokenomicsIntent({ mode: 'estimated' }).body,
        mode: 'estimated',
      }),
    ).toEqual({ ok: true })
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
      callerSessionId: 'session-1',
      now: T + 60_000,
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
        callerSessionId: 'session-1',
        now: T + 60_000,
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
        callerSessionId: 'session-1',
        now: T + 60_000,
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
          callerSessionId: 'session-1',
          now: T + 60_000,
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
          callerSessionId: 'session-1',
          now: T + 60_000,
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
        callerSessionId: 'session-1',
        now: T + 60_000,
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
      {
        candidateId: 'c1',
        baselineCost: 100,
        targetCost: 80,
        unit: 'tokens',
        mode: 'resource',
        guardrails: preservedGuardrails(),
      },
      {
        comparable: true,
        observedCost: 70,
        samples: 3,
        unit: 'tokens',
        mode: 'resource',
        guardrails: preservedGuardrails(),
      },
    )
    expect(result).toMatchObject({
      status: 'improved',
      stopRecurrence: true,
      autoClose: false,
      ownerApproval: false,
    })
  })
})

function sessionExec(id: string): ToolRunContext {
  return { signal: new AbortController().signal, agent: { id } } as unknown as ToolRunContext
}

function guardedPublishTool(
  root: string,
  options: {
    readonly now: () => number
    readonly ghRun?: (args: readonly string[]) => {
      exitCode: number
      stdout: string
      stderr: string
    }
  },
) {
  let ghCalls = 0
  let tokenCalls = 0
  const tool = buildPublishTool({
    resolveRoot: () => root,
    gh: {
      run: async (_command, args) => {
        ghCalls += 1
        return (
          options.ghRun?.(args) ?? {
            exitCode: 1,
            stdout: '',
            stderr: 'unexpected GitHub call',
          }
        )
      },
    },
    token: async () => {
      tokenCalls += 1
      return 'ghs_app'
    },
    readConfig: () => TOKENOMICS_CONFIG,
    now: options.now,
    guard: (input) => tokenomicsPublishGuard(input),
    authorizeOperation: (input) => tokenomicsOperationGuard(input),
    draftLabels: (input) => tokenomicsFrozenLabels(input),
    onRejected: async (rejected) => {
      const recorded = await recordTokenomicsRejection({
        checkoutPath: rejected.root,
        ...(rejected.occurrence === undefined ? {} : { occurrence: rejected.occurrence }),
        ...((rejected.logicalRunId ?? rejected.runId) === undefined
          ? {}
          : { runId: rejected.logicalRunId ?? rejected.runId }),
        reason: `sanitizer rejected the frozen draft: ${rejected.rule}`,
      })
      if (!recorded.ok) throw new Error(recorded.remedy)
    },
  })
  return {
    tool,
    ghCalls: () => ghCalls,
    tokenCalls: () => tokenCalls,
  }
}

describe('publisher wiring security regressions', () => {
  it('withholds a monetary draft whose table rows and resource quantities reconstruct a private tariff', async () => {
    const root = await tempRoot()
    const draft = buildPublicDraft({
      type: 'optimization',
      mode: 'estimated',
      unit: 'USD',
      component: 'Workflows',
      mechanism: 'avoid repeated context transmission',
      impact: {
        supportedSaving: 2.5,
        observedExposure: '1000000 uncached input tokens/day',
        affectedResults: 5,
        evidenceQuality: 'measured',
        causeConfidence: 'controlled',
      },
      selection: {
        rationale: 'Synthetic rationale.',
        candidates: [{ label: 'Candidate A', summary: 'repeated context', impact: '2.5' }],
      },
      evidence: {
        window: { from: '2026-12-07T04:00:00Z', to: '2026-12-14T04:00:00Z', label: 'recent' },
        occurrences: 5,
        independentSamples: 3,
        coverage: '100%',
        baseline: 'controlled',
        calculationMethod: 'observed minus baseline',
        publicSafeValues: '1000000 uncached input tokens/day',
      },
      cause: 'Synthetic cause.',
      direction: 'Synthetic direction.',
      acceptance: ['cost per verified result falls'],
      guardrails: ['guardrails preserved'],
    })
    expect(draft.body).toContain('| Unit | USD |')
    expect(draft.body).toContain('| Supported saving / observed exposure | 2.5 |')
    const intent = buildFrozenIntent({
      window: { instant: T, from: T - DAY, to: T, label: 'current' },
      mode: 'estimated',
      type: 'optimization',
      candidateId: 'candidate-estimated',
      title: draft.title,
      runId: 'run-1',
      intent: 'create',
      body: draft.body,
      labels: draft.labels,
    })
    await freezePending(root, intent)
    const wiring = guardedPublishTool(root, { now: () => T + 60_000 })
    await expect(
      wiring.tool.execute(
        {
          job: 'tokenomics',
          title: intent.title,
          body: intent.body,
          labels: ['tokenomics'],
          occurrence: intent.occurrence,
          runId: intent.runId,
        },
        sessionExec('session-1'),
      ),
    ).rejects.toThrow(/reconstructible-disclosure|withheld/u)
    expect(wiring.ghCalls()).toBe(0)
    expect(wiring.tokenCalls()).toBe(0)
    const records = await readTokenomicsWindowRecords(root)
    expect(records[0]).toMatchObject({ state: 'withheld', outcome: 'withheld' })
    expect(records[0]?.rejection).toMatch(/reconstructible-disclosure|commercial-terms|disclosure/u)
  })

  it('withholds an estimated draft that hides an absolute monetary value beside a percentage and resource quantities', async () => {
    const root = await tempRoot()
    const draft = buildPublicDraft({
      type: 'optimization',
      mode: 'estimated',
      unit: 'USD',
      component: 'Workflows',
      mechanism: 'avoid repeated context transmission',
      impact: {
        supportedSaving: '2.5 (5%)',
        observedExposure: '1000000 uncached input tokens/day',
        affectedResults: 5,
        evidenceQuality: 'measured',
        causeConfidence: 'controlled',
      },
      selection: {
        rationale: 'Synthetic rationale.',
        candidates: [{ label: 'Candidate A', summary: 'repeated context', impact: '2.5 (5%)' }],
      },
      evidence: {
        window: { from: '2026-12-07T04:00:00Z', to: '2026-12-14T04:00:00Z', label: 'recent' },
        occurrences: 5,
        independentSamples: 3,
        coverage: '100%',
        baseline: 'controlled',
        calculationMethod: 'observed minus baseline',
        publicSafeValues: '1000000 uncached input tokens/day',
      },
      cause: 'Synthetic cause.',
      direction: 'Synthetic direction.',
      acceptance: ['cost per verified result falls'],
      guardrails: ['guardrails preserved'],
    })
    expect(
      checkTokenomicsDisclosure({
        title: draft.title,
        body: draft.body,
        labels: draft.labels,
        mode: draft.mode,
        type: draft.type,
      }),
    ).toMatchObject({ ok: false, rule: 'reconstructible-disclosure' })
    for (const body of [
      'Note: 2.5 (5%) saving; 1000000 input tokens/day.',
      'Public-safe values: 2.5 (5%) per million tokens.',
    ]) {
      const result = checkTokenomicsDisclosure({
        title: '[Tokenomics][Optimize] Workflows - avoid repeated reads',
        body,
        mode: 'estimated',
      })
      expect(result.ok).toBe(false)
      if (!result.ok) {
        expect(['reconstructible-disclosure', 'commercial-terms']).toContain(result.rule)
      }
    }
    // A disclosure-safe relative improvement with resource quantities stays allowed.
    expect(
      checkTokenomicsDisclosure({
        title: '[Tokenomics][Optimize] Workflows - avoid repeated reads',
        body: `${SAFE_BODY}\n| Unit | USD |\n| Supported saving / observed exposure | 20% relative improvement; 1200 tokens/day |`,
        mode: 'estimated',
      }),
    ).toEqual({ ok: true })
    const intent = buildFrozenIntent({
      window: { instant: T, from: T - DAY, to: T, label: 'current' },
      mode: 'estimated',
      type: 'optimization',
      candidateId: 'candidate-estimated-percent',
      title: draft.title,
      runId: 'run-1',
      intent: 'create',
      body: draft.body,
      labels: draft.labels,
    })
    await freezePending(root, intent)
    const wiring = guardedPublishTool(root, { now: () => T + 60_000 })
    await expect(
      wiring.tool.execute(
        {
          job: 'tokenomics',
          title: intent.title,
          body: intent.body,
          labels: ['tokenomics'],
          occurrence: intent.occurrence,
          runId: intent.runId,
        },
        sessionExec('session-1'),
      ),
    ).rejects.toThrow(/reconstructible-disclosure|withheld/u)
    expect(wiring.ghCalls()).toBe(0)
    expect(wiring.tokenCalls()).toBe(0)
    const records = await readTokenomicsWindowRecords(root)
    expect(records[0]).toMatchObject({ state: 'withheld', outcome: 'withheld' })
  })

  it('binds the frozen logical runId and the owning Host session across takeover and replay', async () => {
    const root = await tempRoot()
    await writeIdentity(root, {
      appLogin: 'synthetic-app[bot]',
      ownerLogin: 'owner',
      monitorLogin: 'synthetic-app[bot]',
    })
    let now = T + 60_000
    const intent = frozenTokenomicsIntent({ runId: 'session-a' })
    const claimed = await executeTokenomicsWindow(
      { action: 'claim', runId: 'session-a', attempt: 'attempt-a', leaseTtlMs: 1000 },
      ctx(root, { callerSessionId: 'session-a', now }),
    )
    expect(claimed.ok).toBe(true)
    now = T + 60_100
    const frozen = await executeTokenomicsWindow(
      { action: 'freeze', runId: 'session-a', attempt: 'attempt-a', intent },
      ctx(root, { callerSessionId: 'session-a', now }),
    )
    expect(frozen.ok).toBe(true)
    // A different logical run id from the owning session cannot reuse the frozen selection.
    const mismatched = guardedPublishTool(root, { now: () => now })
    now = T + 60_200
    await expect(
      mismatched.tool.execute(
        {
          job: 'tokenomics',
          title: intent.title,
          body: intent.body,
          labels: ['tokenomics'],
          occurrence: intent.occurrence,
          runId: 'different-logical-run',
        },
        sessionExec('session-a'),
      ),
    ).rejects.toThrow(/does not match|no frozen/u)
    expect(mismatched.ghCalls()).toBe(0)
    expect(mismatched.tokenCalls()).toBe(0)
    expect((await readTokenomicsWindowRecords(root))[0]?.state).toBe('pending')
  })

  it('never substitutes a caller-supplied runId for the trusted Host session identity', async () => {
    const root = await tempRoot()
    const intent = frozenTokenomicsIntent({ runId: 'session-a' })
    const claimed = await executeTokenomicsWindow(
      { action: 'claim', runId: 'session-a', attempt: 'attempt-a', leaseTtlMs: 60_000 },
      ctx(root, { callerSessionId: 'session-a', now: T + 60_000 }),
    )
    expect(claimed.ok).toBe(true)
    const frozen = await executeTokenomicsWindow(
      { action: 'freeze', runId: 'session-a', attempt: 'attempt-a', intent },
      ctx(root, { callerSessionId: 'session-a', now: T + 60_100 }),
    )
    expect(frozen.ok).toBe(true)
    const wiring = guardedPublishTool(root, { now: () => T + 60_200 })
    await expect(
      wiring.tool.execute(
        {
          job: 'tokenomics',
          title: intent.title,
          body: intent.body,
          labels: ['tokenomics'],
          occurrence: intent.occurrence,
          runId: 'session-a',
        },
        { signal: new AbortController().signal } as unknown as ToolRunContext,
      ),
    ).rejects.toThrow(/trusted caller session/u)
    expect(wiring.ghCalls()).toBe(0)
    expect(wiring.tokenCalls()).toBe(0)
    expect((await readTokenomicsWindowRecords(root))[0]?.state).toBe('pending')
  })

  it('withholds estimated-mode currency names and abbreviated rate units before any GitHub call', async () => {
    const reproducedBody = frozenTokenomicsIntent({ mode: 'estimated' }).body.replace(
      'Synthetic rationale.',
      'Input fee: 2.50 dollars per 1M tokens.',
    )
    const directRoot = await tempRoot()
    const directIntent = await freezePending(
      directRoot,
      frozenTokenomicsIntent({ mode: 'estimated', body: reproducedBody, runId: 'run-1' }),
    )
    const directRefusal = await tokenomicsPublishGuard({
      root: directRoot,
      config: TOKENOMICS_CONFIG,
      jobId: 'tokenomics',
      title: directIntent.title,
      body: reproducedBody,
      labels: ['tokenomics'],
      occurrence: directIntent.occurrence,
      runId: directIntent.runId,
      callerSessionId: 'session-1',
      now: T + 60_000,
    })
    expect(directRefusal).toMatch(/disclosure check rejected|withheld/u)
    expect((await readTokenomicsWindowRecords(directRoot))[0]).toMatchObject({
      state: 'withheld',
      outcome: 'withheld',
    })
    const wiringRoot = await tempRoot()
    const intent = await freezePending(
      wiringRoot,
      frozenTokenomicsIntent({ mode: 'estimated', body: reproducedBody, runId: 'run-1' }),
    )
    const wiring = guardedPublishTool(wiringRoot, { now: () => T + 60_000 })
    await expect(
      wiring.tool.execute(
        {
          job: 'tokenomics',
          title: intent.title,
          body: intent.body,
          labels: ['tokenomics'],
          occurrence: intent.occurrence,
          runId: intent.runId,
        },
        sessionExec('session-1'),
      ),
    ).rejects.toThrow(/disclosure check rejected|withheld/u)
    expect(wiring.ghCalls()).toBe(0)
    expect(wiring.tokenCalls()).toBe(0)
    expect((await readTokenomicsWindowRecords(wiringRoot))[0]).toMatchObject({
      state: 'withheld',
      outcome: 'withheld',
    })
  })

  it('wires structured disclosure inputs and machine-local tariff values into the guard', async () => {
    const tariffRoot = await tempRoot()
    await mkdir(join(tariffRoot, '.dsh'), { recursive: true })
    await writeFile(
      join(tariffRoot, '.dsh', 'tokenomics.json'),
      JSON.stringify({
        tariffs: [
          {
            provider: 'synthetic-provider',
            model: 'synthetic-model',
            billingMode: 'metered',
            currency: 'SYN',
            effectiveFrom: '2026-01-01T00:00:00Z',
            inputPerMillion: 2,
          },
        ],
      }),
    )
    const tariffIntent = await freezePending(
      tariffRoot,
      frozenTokenomicsIntent({
        mode: 'estimated',
        body: 'The route synthetic-provider is disclosed here.',
        runId: 'run-1',
      }),
    )
    const tariffRefusal = await tokenomicsPublishGuard({
      root: tariffRoot,
      config: TOKENOMICS_CONFIG,
      jobId: 'tokenomics',
      title: tariffIntent.title,
      body: tariffIntent.body,
      labels: ['tokenomics'],
      occurrence: tariffIntent.occurrence,
      runId: tariffIntent.runId,
      callerSessionId: 'session-1',
      now: T + 60_000,
    })
    expect(tariffRefusal).toMatch(/private-value|disclosure check rejected|withheld/u)
    expect((await readTokenomicsWindowRecords(tariffRoot))[0]).toMatchObject({
      state: 'withheld',
      outcome: 'withheld',
    })
    const structuredRoot = await tempRoot()
    const structuredBody = 'Resource 1000 tokens/day and 20% relative reduction.'
    const structuredIntent = await freezePending(
      structuredRoot,
      frozenTokenomicsIntent({ mode: 'estimated', body: structuredBody, runId: 'run-1' }),
    )
    const structuredRefusal = await tokenomicsPublishGuard({
      root: structuredRoot,
      config: TOKENOMICS_CONFIG,
      jobId: 'tokenomics',
      title: structuredIntent.title,
      body: structuredBody,
      labels: ['tokenomics'],
      occurrence: structuredIntent.occurrence,
      runId: structuredIntent.runId,
      callerSessionId: 'session-1',
      now: T + 60_000,
      substitutedRates: [2],
      resourceQuantities: [1000],
    })
    expect(structuredRefusal).toMatch(/reconstructible-disclosure|disclosure check rejected/u)
    expect((await readTokenomicsWindowRecords(structuredRoot))[0]).toMatchObject({
      state: 'withheld',
      outcome: 'withheld',
    })
  })

  it('allows safe create, comment, and reopen drafts when a quota tariff unit is an ordinary template word', async () => {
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
      acceptance: ['resource usage per verified result falls over 7 comparable days'],
      guardrails: ['verified completion preserved', 'active time p50 and p90 do not worsen'],
      related: { issues: [9], activeChanges: ['related-change'] },
    }
    const quotaTariff = async (root: string): Promise<void> => {
      await mkdir(join(root, '.dsh'), { recursive: true })
      await writeFile(
        join(root, '.dsh', 'tokenomics.json'),
        JSON.stringify({
          tariffs: [
            {
              provider: 'synthetic-provider',
              model: 'synthetic-model',
              billingMode: 'quota',
              quotaUnit: 'requests',
              effectiveFrom: '2026-01-01T00:00:00Z',
            },
          ],
        }),
      )
    }
    for (const type of ['optimization', 'measurement-gap'] as const) {
      const draft = buildPublicDraft(
        type === 'optimization'
          ? { ...draftInput, type }
          : {
              ...draftInput,
              type,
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
            },
      )
      const recurrence = buildRecurrenceComment({
        type,
        metrics: [
          {
            label: 'Spend',
            previous: '4000 tokens',
            current: '5000 tokens',
            delta: '+1000 tokens',
          },
        ],
        affectedResults: { previous: 3, current: 4, delta: 1 },
        coverageDelta: 'coverage fell from 90% to 85%',
      })
      for (const [intent, body] of [
        ['create', draft.body],
        ['comment', recurrence],
        ['reopen', recurrence],
      ] as const) {
        const root = await tempRoot()
        await quotaTariff(root)
        const frozen = await freezePending(
          root,
          frozenTokenomicsIntent({
            type,
            title: draft.title,
            mode: 'resource',
            body,
            intent,
            runId: 'run-1',
          }),
        )
        expect(
          await tokenomicsPublishGuard({
            root,
            config: TOKENOMICS_CONFIG,
            jobId: 'tokenomics',
            title: frozen.title,
            body: frozen.body,
            labels: ['tokenomics'],
            occurrence: frozen.occurrence,
            runId: frozen.runId,
            callerSessionId: 'session-1',
            now: T + 60_000,
          }),
          `${type} ${intent}`,
        ).toBeUndefined()
        expect((await readTokenomicsWindowRecords(root))[0]?.state).toBe('pending')
      }
    }
    // The same tariff unit remains private when it appears in user-authored content.
    const root = await tempRoot()
    await quotaTariff(root)
    const leaking = buildPublicDraft({
      ...draftInput,
      selection: {
        ...draftInput.selection,
        rationale: 'Synthetic rationale mentioning pull requests in prose.',
      },
    })
    const leaked = await freezePending(
      root,
      frozenTokenomicsIntent({ title: leaking.title, body: leaking.body, runId: 'run-1' }),
    )
    expect(
      await tokenomicsPublishGuard({
        root,
        config: TOKENOMICS_CONFIG,
        jobId: 'tokenomics',
        title: leaked.title,
        body: leaked.body,
        labels: ['tokenomics'],
        occurrence: leaked.occurrence,
        runId: leaked.runId,
        callerSessionId: 'session-1',
        now: T + 60_000,
      }),
    ).toMatch(/private-value|disclosure check rejected|withheld/u)
    expect((await readTokenomicsWindowRecords(root))[0]).toMatchObject({
      state: 'withheld',
      outcome: 'withheld',
    })
  })

  it('allows safe recurrence comments and percentile metrics in monetary modes while refusing unqualified rates', async () => {
    for (const mode of ['estimated', 'billed'] as const) {
      for (const type of ['optimization', 'measurement-gap'] as const) {
        const title =
          type === 'optimization'
            ? '[Tokenomics][Optimize] Workflows - avoid repeated context transmission'
            : '[Tokenomics][Measure] Observability - attribute unlinked child usage'
        const recurrence = buildRecurrenceComment({
          type,
          metrics: [
            {
              label: 'Spend',
              previous: '4000 tokens',
              current: '5000 tokens',
              delta: '+1000 tokens',
            },
          ],
          affectedResults: { previous: 3, current: 4, delta: 1 },
          coverageDelta: 'coverage fell from 90% to 85%',
        })
        const root = await tempRoot()
        const intent = await freezePending(
          root,
          frozenTokenomicsIntent({
            type,
            title,
            mode,
            body: recurrence,
            intent: 'comment',
            runId: 'run-1',
          }),
        )
        expect(
          await tokenomicsPublishGuard({
            root,
            config: TOKENOMICS_CONFIG,
            jobId: 'tokenomics',
            title: intent.title,
            body: intent.body,
            labels: ['tokenomics'],
            occurrence: intent.occurrence,
            runId: intent.runId,
            callerSessionId: 'session-1',
            now: T + 60_000,
          }),
          `${mode} ${type} recurrence`,
        ).toBeUndefined()
        expect((await readTokenomicsWindowRecords(root))[0]?.state).toBe('pending')
      }
      const percentileBody = frozenTokenomicsIntent({ mode }).body.replace(
        '- guardrails preserved',
        '- active time p50 and p90 do not worsen',
      )
      const percentileRoot = await tempRoot()
      const percentileIntent = await freezePending(
        percentileRoot,
        frozenTokenomicsIntent({ mode, body: percentileBody, runId: 'run-1' }),
      )
      expect(
        await tokenomicsPublishGuard({
          root: percentileRoot,
          config: TOKENOMICS_CONFIG,
          jobId: 'tokenomics',
          title: percentileIntent.title,
          body: percentileIntent.body,
          labels: ['tokenomics'],
          occurrence: percentileIntent.occurrence,
          runId: percentileIntent.runId,
          callerSessionId: 'session-1',
          now: T + 60_000,
        }),
        `${mode} percentile`,
      ).toBeUndefined()
      expect((await readTokenomicsWindowRecords(percentileRoot))[0]?.state).toBe('pending')
      const rateRoot = await tempRoot()
      const rateIntent = await freezePending(
        rateRoot,
        frozenTokenomicsIntent({
          mode,
          body: frozenTokenomicsIntent({ mode }).body.replace(
            'Synthetic rationale.',
            'Input fee: 2.50 dollars per 1M tokens.',
          ),
          runId: 'run-1',
        }),
      )
      expect(
        await tokenomicsPublishGuard({
          root: rateRoot,
          config: TOKENOMICS_CONFIG,
          jobId: 'tokenomics',
          title: rateIntent.title,
          body: rateIntent.body,
          labels: ['tokenomics'],
          occurrence: rateIntent.occurrence,
          runId: rateIntent.runId,
          callerSessionId: 'session-1',
          now: T + 60_000,
        }),
        `${mode} rate`,
      ).toMatch(/disclosure check rejected|withheld/u)
      expect((await readTokenomicsWindowRecords(rateRoot))[0]).toMatchObject({
        state: 'withheld',
        outcome: 'withheld',
      })
    }
  })

  it('allows the new owner session to replay the original frozen logical runId after an accepted create with a lost response', async () => {
    const root = await tempRoot()
    await writeIdentity(root, {
      appLogin: 'synthetic-app[bot]',
      ownerLogin: 'owner',
      monitorLogin: 'synthetic-app[bot]',
    })
    const intent = frozenTokenomicsIntent({ runId: 'run-a' })
    let now = T + 60_000
    expect(
      (
        await executeTokenomicsWindow(
          { action: 'claim', runId: 'run-a', attempt: 'attempt-a', leaseTtlMs: 1000 },
          ctx(root, { callerSessionId: 'session-a', now }),
        )
      ).ok,
    ).toBe(true)
    now = T + 60_100
    expect(
      (
        await executeTokenomicsWindow(
          { action: 'freeze', runId: 'run-a', attempt: 'attempt-a', intent },
          ctx(root, { callerSessionId: 'session-a', now }),
        )
      ).ok,
    ).toBe(true)
    const issues: Array<{
      number: number
      title: string
      body: string
      state: string
      labels: Array<{ name: string }>
      author: { login: string; type: string }
      comments: unknown[]
    }> = []
    let creates = 0
    let loseCreate = true
    const ghRun = (args: readonly string[]) => {
      const [area, action] = args
      if (area === 'issue' && action === 'list') {
        const labelIndex = args.indexOf('--label')
        const label = labelIndex === -1 ? undefined : args[labelIndex + 1]
        return {
          exitCode: 0,
          stdout: JSON.stringify(
            issues
              .filter(
                (issue) =>
                  label === undefined || issue.labels.some((entry) => entry.name === label),
              )
              .map((issue) => ({
                number: issue.number,
                title: issue.title,
                body: issue.body,
                state: issue.state,
                labels: issue.labels,
                author: issue.author,
              })),
          ),
          stderr: '',
        }
      }
      if (area === 'issue' && action === 'create') {
        creates += 1
        const title = args[args.indexOf('--title') + 1] ?? ''
        const body = args[args.indexOf('--body') + 1] ?? ''
        const labels: Array<{ name: string }> = []
        for (let index = 0; index < args.length; index += 1) {
          if (args[index] === '--label') labels.push({ name: args[index + 1] ?? '' })
        }
        const issue = {
          number: issues.length + 1,
          title,
          body,
          state: 'OPEN',
          labels,
          author: { login: 'synthetic-app[bot]', type: 'Bot' },
          comments: [],
        }
        issues.push(issue)
        if (loseCreate) {
          loseCreate = false
          return { exitCode: 1, stdout: '', stderr: 'create response lost' }
        }
        return {
          exitCode: 0,
          stdout: `https://github.com/owner/name/issues/${String(issue.number)}\n`,
          stderr: '',
        }
      }
      if (area === 'issue' && action === 'view') {
        const number = Number(args[2])
        const issue = issues.find((entry) => entry.number === number)
        if (issue === undefined) return { exitCode: 1, stdout: '', stderr: 'not found' }
        return {
          exitCode: 0,
          stdout: JSON.stringify({
            number: issue.number,
            title: issue.title,
            body: issue.body,
            state: issue.state,
            labels: issue.labels,
            author: issue.author,
            comments: issue.comments,
          }),
          stderr: '',
        }
      }
      return { exitCode: 1, stdout: '', stderr: `unexpected ${args.join(' ')}` }
    }
    const wiring = guardedPublishTool(root, { now: () => now, ghRun })
    now = T + 60_200
    const call = {
      job: 'tokenomics',
      title: intent.title,
      body: intent.body,
      labels: ['tokenomics'],
      occurrence: intent.occurrence,
      runId: 'run-a',
    }
    await expect(wiring.tool.execute(call, sessionExec('session-a'))).rejects.toThrow(
      /creating the issue failed/u,
    )
    expect(creates).toBe(1)
    // The lease expires and another session legitimately takes over the pending window.
    now = T + 61_500
    const takeover = await executeTokenomicsWindow(
      {
        action: 'claim',
        runId: 'run-b',
        attempt: 'attempt-b',
        leaseTtlMs: 60_000,
      },
      ctx(root, { callerSessionId: 'session-b', now }),
    )
    expect(takeover.ok).toBe(true)
    if (!takeover.ok) return
    expect(takeover.record?.owner).toMatchObject({ sessionId: 'session-b' })
    now = T + 61_600
    const callsBefore = wiring.ghCalls()
    await expect(wiring.tool.execute(call, sessionExec('session-a'))).rejects.toThrow(
      /owned by another session/u,
    )
    expect(wiring.ghCalls()).toBe(callsBefore)
    now = T + 62_000
    const replay = await wiring.tool.execute(call, sessionExec('session-b'))
    expect(replay).toMatchObject({ issue: 1 })
    expect(['created', 'unchanged']).toContain((replay as { action: string }).action)
    expect(creates).toBe(1)
    expect((await readPublication(root, 'tokenomics'))?.pending).toBeUndefined()
    expect((await readPublication(root, 'tokenomics'))?.findings[intent.fingerprint]?.issue).toBe(1)
    const completed = await executeTokenomicsWindow(
      {
        action: 'complete',
        runId: 'run-b',
        attempt: 'attempt-b',
        outcome: 'published',
      },
      ctx(root, { callerSessionId: 'session-b', now: T + 62_100 }),
    )
    expect(completed.ok && completed.record?.state).toBe('published')
  })

  it('withholds a subscription price written with P50 in both monetary modes while keeping scoped measured percentiles', async () => {
    for (const mode of ['estimated', 'billed'] as const) {
      const body = frozenTokenomicsIntent({ mode }).body.replace(
        'Synthetic rationale.',
        'Monthly subscription price (Botswana pula): P50.',
      )
      const root = await tempRoot()
      const intent = await freezePending(
        root,
        frozenTokenomicsIntent({ mode, body, runId: 'run-1' }),
      )
      const wiring = guardedPublishTool(root, { now: () => T + 60_000 })
      await expect(
        wiring.tool.execute(
          {
            job: 'tokenomics',
            title: intent.title,
            body: intent.body,
            labels: ['tokenomics'],
            occurrence: intent.occurrence,
            runId: intent.runId,
          },
          sessionExec('session-1'),
        ),
      ).rejects.toThrow(/disclosure check rejected|withheld/u)
      expect(wiring.ghCalls()).toBe(0)
      expect(wiring.tokenCalls()).toBe(0)
      const records = await readTokenomicsWindowRecords(root)
      expect(records[0]).toMatchObject({
        state: 'withheld',
        outcome: 'withheld',
        selection: intent,
      })
      expect(records[0]?.rejection).toMatch(/disclosure/u)
      for (const rejected of [
        'Monthly subscription price (Botswana pula): P50.',
        'Monthly subscription price (Botswana pula): p50.',
        'active time P50 monthly subscription price.',
      ]) {
        expect(
          checkTokenomicsDisclosure({ title: intent.title, body: rejected, mode }).ok,
          rejected,
        ).toBe(false)
      }
      for (const safe of [
        '- active time p50 and p90 do not worsen',
        '| Active time p50 | 20 minutes | 18 minutes | -2 minutes |',
      ]) {
        expect(checkTokenomicsDisclosure({ title: intent.title, body: safe, mode }).ok, safe).toBe(
          true,
        )
      }
    }
  })
})

describe('follow-up verdict reconciliation and guarded recurrence publication', () => {
  it('persists a confirmed improvement, suppresses routine recurrence, and keeps missed target and regression eligible', async () => {
    const leader = tokenomicsCandidate({
      id: 'leader',
      component: 'Workflows',
      mechanism: 'avoid repeated context transmission',
      supportedRange: { lower: 450, upper: 500 },
    })
    const next = tokenomicsCandidate({
      id: 'next',
      component: 'Observability',
      mechanism: 'avoid repeated child recomputation',
      supportedRange: { lower: 300, upper: 400 },
    })
    const leaderTitle = canonicalTitleFor({
      type: 'optimization',
      component: leader.component,
      mechanism: leader.mechanism,
    })
    const leaderFingerprint = tokenomicsFingerprint(leaderTitle)
    const recurrence = buildRecurrenceComment({
      type: 'optimization',
      metrics: [{ label: 'Tokens/day', previous: '1400', current: '1200', delta: '-200' }],
      affectedResults: { previous: 5, current: 5, delta: 0 },
      coverageDelta: 'unchanged',
    })
    const target = {
      candidateId: leader.id,
      baselineCost: 100,
      targetCost: 80,
      unit: 'tokens',
      mode: 'resource' as const,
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
    const improved = verifyTokenomicsFollowUp(target, observation)
    const missed = verifyTokenomicsFollowUp(target, { ...observation, observedCost: 90 })
    const regressed = verifyTokenomicsFollowUp(target, { ...observation, observedCost: 120 })
    expect(improved).toMatchObject({ status: 'improved', stopRecurrence: true })
    expect(missed).toMatchObject({ status: 'missed-target', stopRecurrence: false })
    expect(regressed).toMatchObject({ status: 'regressed', stopRecurrence: false })

    // The durable window record persists the verdict for a fresh session.
    const savedRoot = await tempRoot()
    expect(
      (
        await executeTokenomicsWindow(
          { action: 'claim', runId: 'run-1', attempt: 'attempt-1' },
          ctx(savedRoot, { now: T + 60_000, runStart: T + 60_000 }),
        )
      ).ok,
    ).toBe(true)
    const saved = await executeTokenomicsWindow(
      {
        action: 'complete',
        runId: 'run-1',
        attempt: 'attempt-1',
        outcome: 'quiet',
        followUps: [
          {
            candidateId: leader.id,
            type: 'optimization',
            component: leader.component,
            mechanism: leader.mechanism,
            issue: 100,
            followUp: improved,
          },
        ],
      },
      ctx(savedRoot, { now: T + 120_000 }),
    )
    expect(saved.ok).toBe(true)
    const storedFollowUps = (await readTokenomicsWindowRecords(savedRoot)).flatMap(
      (record) => record.followUps ?? [],
    )
    expect(storedFollowUps).toHaveLength(1)
    expect(storedFollowUps[0]).toMatchObject({
      component: leader.component,
      mechanism: leader.mechanism,
      issue: 100,
      followUp: { status: 'improved', stopRecurrence: true },
    })

    const issueRecord = (state: 'OPEN' | 'CLOSED') => ({
      number: 100,
      title: leaderTitle,
      body: `Canonical recurrence body.\n\n<!-- dsh-studio:backlog job=tokenomics fingerprint=${leaderFingerprint} -->`,
      appAuthor: true,
      author: 'synthetic-app[bot]',
      state,
      labels: ['tokenomics'],
    })
    const nextReconciled = {
      candidateId: next.id,
      identity: canonicalFindingIdentity({
        type: 'optimization',
        component: next.component,
        mechanism: next.mechanism,
      }),
      status: 'eligible' as const,
      action: 'create' as const,
      coverage: 'none' as const,
      reason: 'no existing work covers this finding',
      references: [],
    }
    const ranking = rankCandidates([leader, next])
    expect(ranking.order.map((entry) => entry.id)).toEqual(['leader', 'next'])
    for (const state of ['OPEN', 'CLOSED'] as const) {
      const improvedReconciled = reconcileExistingWork(leader, {
        issues: [issueRecord(state)],
        followUps: storedFollowUps,
      })
      expect(improvedReconciled).toMatchObject({
        status: 'improved',
        action: 'none',
        canonicalIssue: 100,
      })
      expect(
        reconcileExistingWork(leader, {
          issues: [{ ...issueRecord(state), followUp: improved }],
        }),
      ).toMatchObject({ status: 'improved', action: 'none', canonicalIssue: 100 })
      expect(
        reconcileExistingWork(leader, {
          issues: [issueRecord(state)],
          privateRecords: [
            {
              id: 'private-follow-up',
              component: leader.component,
              mechanism: leader.mechanism,
              issue: 100,
              followUp: improved,
            },
          ],
        }),
      ).toMatchObject({ status: 'improved', action: 'none', canonicalIssue: 100 })
      // The suppressed leader is skipped and the next candidate is selected at its actual rank.
      expect(
        selectNextEligible(ranking, [leader, next], [improvedReconciled, nextReconciled]),
      ).toMatchObject({ candidate: { id: next.id }, rank: 2 })
      expect(
        selectNextEligible(rankCandidates([leader]), [leader], [improvedReconciled]),
      ).toBeUndefined()
    }

    // A missed target or demonstrated regression stays eligible for its canonical recurrence.
    for (const verdict of [missed, regressed]) {
      for (const state of ['OPEN', 'CLOSED'] as const) {
        const reconciled = reconcileExistingWork(leader, {
          issues: [issueRecord(state)],
          followUps: [
            {
              candidateId: leader.id,
              type: 'optimization',
              component: leader.component,
              mechanism: leader.mechanism,
              issue: 100,
              followUp: verdict,
            },
          ],
        })
        expect(reconciled).toMatchObject({
          status: 'full',
          action: state === 'OPEN' ? 'comment' : 'reopen',
          canonicalIssue: 100,
        })
        expect(
          selectNextEligible(ranking, [leader, next], [reconciled, nextReconciled]),
        ).toMatchObject({ candidate: { id: leader.id }, rank: 1 })

        const root = await tempRoot()
        await writeIdentity(root, {
          appLogin: 'synthetic-app[bot]',
          ownerLogin: 'owner',
          monitorLogin: 'synthetic-app[bot]',
        })
        const intent = buildFrozenIntent({
          window: { instant: T, from: T - DAY, to: T, label: 'current' },
          mode: 'resource',
          type: 'optimization',
          candidateId: leader.id,
          title: leaderTitle,
          runId: 'run-1',
          intent: state === 'OPEN' ? 'comment' : 'reopen',
          body: recurrence,
          labels: ['tokenomics'],
        })
        await freezePending(root, intent)
        const githubIssue = {
          number: 100,
          title: leaderTitle,
          body: issueRecord(state).body,
          state,
          labels: ['tokenomics'],
          author: { login: 'synthetic-app[bot]', type: 'Bot' },
          comments: [] as Array<{ body: string; author: { login: string; type: string } }>,
        }
        const wiring = guardedPublishTool(root, {
          now: () => T + 60_000,
          ghRun: (args) => {
            if (args[0] === 'issue' && args[1] === 'list') {
              const labelIndex = args.indexOf('--label')
              const label = labelIndex === -1 ? undefined : args[labelIndex + 1]
              const issues =
                label === undefined || githubIssue.labels.includes(label) ? [githubIssue] : []
              return {
                exitCode: 0,
                stdout: JSON.stringify(
                  issues.map((issue) => ({
                    number: issue.number,
                    title: issue.title,
                    body: issue.body,
                    state: issue.state,
                    labels: issue.labels.map((name) => ({ name })),
                    author: issue.author,
                  })),
                ),
                stderr: '',
              }
            }
            if (args[0] === 'issue' && args[1] === 'view') {
              return {
                exitCode: 0,
                stdout: JSON.stringify({
                  number: githubIssue.number,
                  title: githubIssue.title,
                  body: githubIssue.body,
                  state: githubIssue.state,
                  labels: githubIssue.labels.map((name) => ({ name })),
                  author: githubIssue.author,
                  comments: githubIssue.comments,
                }),
                stderr: '',
              }
            }
            if (args[0] === 'issue' && args[1] === 'comment') {
              githubIssue.comments.push({
                body: args[args.indexOf('--body') + 1] ?? '',
                author: { login: 'synthetic-app[bot]', type: 'Bot' },
              })
              return { exitCode: 0, stdout: 'ok', stderr: '' }
            }
            if (args[0] === 'issue' && args[1] === 'reopen') {
              githubIssue.state = 'OPEN'
              return { exitCode: 0, stdout: 'ok', stderr: '' }
            }
            if (args[0] === 'issue' && args[1] === 'edit') {
              return { exitCode: 0, stdout: 'ok', stderr: '' }
            }
            return { exitCode: 1, stdout: '', stderr: `unexpected ${args.join(' ')}` }
          },
        })
        const published = await wiring.tool.execute(
          {
            job: 'tokenomics',
            title: intent.title,
            body: intent.body,
            labels: ['tokenomics'],
            occurrence: intent.occurrence,
            runId: intent.runId,
          },
          sessionExec('session-1'),
        )
        expect(published).toMatchObject({
          action: state === 'OPEN' ? 'commented' : 'reopened',
          issue: 100,
        })
        expect(githubIssue.comments).toHaveLength(1)
        expect(githubIssue.state).toBe('OPEN')
        expect(wiring.ghCalls()).toBeGreaterThan(0)
      }
    }

    // With no eligible candidate the improved recurrence never freezes; an attempted guarded
    // publication for that occurrence is refused before any GitHub or token call.
    const improvedRoot = await tempRoot()
    await writeIdentity(improvedRoot, {
      appLogin: 'synthetic-app[bot]',
      ownerLogin: 'owner',
      monitorLogin: 'synthetic-app[bot]',
    })
    const improvedWiring = guardedPublishTool(improvedRoot, { now: () => T + 60_000 })
    await expect(
      improvedWiring.tool.execute(
        {
          job: 'tokenomics',
          title: leaderTitle,
          body: recurrence,
          labels: ['tokenomics'],
          occurrence: '20261214T040000Z',
          runId: 'run-1',
        },
        sessionExec('session-1'),
      ),
    ).rejects.toThrow(/no frozen tokenomics publication intent/u)
    expect(improvedWiring.ghCalls()).toBe(0)
    expect(improvedWiring.tokenCalls()).toBe(0)
  })
  it('reconciles the latest confirmed follow-up verdict ahead of merged implementation flags', () => {
    const leader = tokenomicsCandidate({
      id: 'leader',
      component: 'Workflows',
      mechanism: 'avoid repeated context transmission',
      supportedRange: { lower: 450, upper: 500 },
    })
    const leaderTitle = canonicalTitleFor({
      type: 'optimization',
      component: leader.component,
      mechanism: leader.mechanism,
    })
    const closedIssue = {
      number: 100,
      title: leaderTitle,
      body: `Canonical recurrence body.\n\n<!-- dsh-studio:backlog job=tokenomics fingerprint=${tokenomicsFingerprint(leaderTitle)} -->`,
      appAuthor: true,
      author: 'synthetic-app[bot]',
      state: 'CLOSED' as const,
      labels: ['tokenomics'],
    }
    const mergedPr = { number: 42, title: `Implement ${leaderTitle}`, merged: true }
    const target = {
      candidateId: leader.id,
      baselineCost: 100,
      targetCost: 80,
      unit: 'tokens',
      mode: 'resource' as const,
      guardrails: preservedGuardrails(),
    }
    const observation = {
      comparable: true,
      observedCost: 70,
      samples: 10,
      unit: 'tokens',
      mode: 'resource' as const,
      guardrails: preservedGuardrails(),
    }
    const improved = verifyTokenomicsFollowUp(target, observation)
    const missed = verifyTokenomicsFollowUp(target, { ...observation, observedCost: 90 })
    const regressed = verifyTokenomicsFollowUp(target, { ...observation, observedCost: 120 })
    const pending = verifyTokenomicsFollowUp(target, {
      ...observation,
      observedCost: 120,
      samples: 1,
    })
    expect(improved).toMatchObject({ status: 'improved', stopRecurrence: true })
    expect(regressed).toMatchObject({ status: 'regressed', stopRecurrence: false })
    expect(pending).toMatchObject({ status: 'pending', stopRecurrence: false })
    const record = (followUp: typeof improved) => ({
      candidateId: leader.id,
      type: 'optimization' as const,
      component: leader.component,
      mechanism: leader.mechanism,
      issue: 100,
      followUp,
    })
    expect(
      reconcileExistingWork(leader, {
        issues: [closedIssue],
        pullRequests: [mergedPr],
        followUps: [record(improved), record(regressed)],
      }),
    ).toMatchObject({ status: 'full', action: 'reopen', canonicalIssue: 100 })
    expect(
      reconcileExistingWork(leader, {
        issues: [closedIssue],
        pullRequests: [mergedPr],
        followUps: [record(missed)],
      }),
    ).toMatchObject({ status: 'full', action: 'reopen', canonicalIssue: 100 })
    expect(
      reconcileExistingWork(leader, {
        issues: [closedIssue],
        pullRequests: [mergedPr],
        followUps: [record(regressed), record(improved)],
      }),
    ).toMatchObject({ status: 'improved', action: 'none', canonicalIssue: 100 })
    const pendingLatest = reconcileExistingWork(leader, {
      issues: [closedIssue],
      pullRequests: [mergedPr],
      followUps: [record(regressed), record(pending)],
    })
    expect(pendingLatest).toMatchObject({
      status: 'implemented',
      action: 'none',
      canonicalIssue: 100,
    })
    expect(pendingLatest.reason).toMatch(/pending/u)
    const pendingIssue = reconcileExistingWork(leader, {
      issues: [{ ...closedIssue, followUp: pending }],
      pullRequests: [mergedPr],
    })
    expect(pendingIssue).toMatchObject({
      status: 'implemented',
      action: 'none',
      canonicalIssue: 100,
    })
    expect(pendingIssue.reason).toMatch(/pending/u)
    expect(
      reconcileExistingWork(leader, {
        pullRequests: [mergedPr],
        followUps: [record(regressed)],
      }),
    ).toMatchObject({ status: 'eligible', action: 'create' })
  })

  it('selects at most one of two regressed follow-ups eligible in the same window', () => {
    const leader = tokenomicsCandidate({
      id: 'leader',
      component: 'Workflows',
      mechanism: 'avoid repeated context transmission',
      supportedRange: { lower: 450, upper: 500 },
    })
    const next = tokenomicsCandidate({
      id: 'next',
      component: 'Observability',
      mechanism: 'avoid repeated child recomputation',
      supportedRange: { lower: 300, upper: 400 },
    })
    const target = {
      baselineCost: 100,
      targetCost: 80,
      unit: 'tokens',
      mode: 'resource' as const,
      guardrails: preservedGuardrails(),
    }
    const regressed = verifyTokenomicsFollowUp(
      { ...target, candidateId: leader.id },
      {
        comparable: true,
        observedCost: 120,
        samples: 3,
        unit: 'tokens',
        mode: 'resource',
        guardrails: preservedGuardrails(),
      },
    )
    expect(regressed).toMatchObject({ status: 'regressed', stopRecurrence: false })
    const issueOf = (candidate: typeof leader, number: number) => {
      const title = canonicalTitleFor({
        type: 'optimization',
        component: candidate.component,
        mechanism: candidate.mechanism,
      })
      return {
        number,
        title,
        body: `Canonical recurrence body.\n\n<!-- dsh-studio:backlog job=tokenomics fingerprint=${tokenomicsFingerprint(title)} -->`,
        appAuthor: true,
        author: 'synthetic-app[bot]',
        state: 'OPEN' as const,
        labels: ['tokenomics'],
      }
    }
    const reconcile = (
      candidate: typeof leader,
      number: number,
      issue: ReturnType<typeof issueOf>,
    ) =>
      reconcileExistingWork(candidate, {
        issues: [issue],
        followUps: [
          {
            candidateId: candidate.id,
            type: 'optimization',
            component: candidate.component,
            mechanism: candidate.mechanism,
            issue: number,
            followUp: regressed,
          },
        ],
      })
    const leaderIssue = issueOf(leader, 100)
    const nextIssue = issueOf(next, 101)
    const leaderReconciled = reconcile(leader, 100, leaderIssue)
    const nextReconciled = reconcile(next, 101, nextIssue)
    expect(leaderReconciled).toMatchObject({
      status: 'full',
      action: 'comment',
      canonicalIssue: 100,
    })
    expect(nextReconciled).toMatchObject({
      status: 'full',
      action: 'comment',
      canonicalIssue: 101,
    })
    const ranking = rankCandidates([leader, next])
    expect(
      selectNextEligible(ranking, [leader, next], [leaderReconciled, nextReconciled]),
    ).toMatchObject({ candidate: { id: leader.id }, rank: 1 })
    // The losing regression remains recorded and eligible for a later window.
    expect(nextReconciled).toMatchObject({ action: 'comment', canonicalIssue: 101 })
  })
})
