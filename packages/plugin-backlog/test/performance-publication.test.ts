import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { ToolRunContext } from '@deepseek-ai/dsh-tools'
import { afterEach, describe, expect, it } from 'vitest'
import type { CommandRunner } from '../src/host/command.ts'
import { parseBacklogConfig } from '../src/host/config.ts'
import type {
  Candidate,
  FrozenPublicationIntent,
  MeasurementGap,
} from '../src/host/performance-contract.ts'
import {
  canonicalFindingIdentity,
  canonicalTitleFor,
  formatPerformanceBody,
  formatRecurrenceComment,
  performanceFingerprint,
  performancePublishGuard,
  publicationDigests,
  reconcilePerformanceCandidate,
  selectPerformanceFinding,
  verifyFollowUp,
} from '../src/host/performance-publication.ts'
import { rankCandidates, rankMeasurementGaps, register } from '../src/host/performance-ranking.ts'
import { executePerformanceWindow } from '../src/host/performance-window.ts'
import {
  buildPublishTool,
  fingerprintOf,
  publishDraft,
  sanitizePublicContent,
} from '../src/host/publisher.ts'
import { backlogTaskMarker, registryIdOf } from '../src/host/schedule.ts'
import { readPublication, writeIdentity } from '../src/host/state.ts'
import {
  BOUND_ROOT,
  frozenIntent,
  HOUR,
  MINUTE,
  performanceCandidate,
  performanceGap,
  T,
} from './fixtures/performance/index.ts'

const cleanups: Array<() => Promise<void>> = []

afterEach(async () => {
  while (cleanups.length > 0) {
    const cleanup = cleanups.pop()
    if (cleanup !== undefined) await cleanup()
  }
})

async function tempRoot(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'performance-publish-'))
  cleanups.push(async () => {
    await rm(root, { recursive: true, force: true })
  })
  return root
}

function verified(id: string, minutes: number, overrides: Partial<Candidate> = {}): Candidate {
  return performanceCandidate({
    id,
    impact: {
      confirmed: { lowerMs: minutes * MINUTE, upperMs: minutes * MINUTE },
      engineeringMs: minutes * 10 * MINUTE,
    },
    ...overrides,
  })
}

function ranked(candidates: readonly Candidate[]) {
  const entries = register(candidates)
  return { entries, ranking: rankCandidates(entries) }
}

describe('canonical identity, titles, and fingerprints', () => {
  it('uses both stable title forms without interpolating changing data', () => {
    const optimize = canonicalTitleFor({
      type: 'optimization',
      component: 'Workflows',
      mechanism: 'eliminate repeated history verification',
    })
    expect(optimize).toBe(
      '[Performance][Optimize] Workflows - eliminate repeated history verification',
    )
    const measure = canonicalTitleFor({
      type: 'measurement-gap',
      component: 'Workflows',
      missingMeasurement: 'measure review request-to-admission latency',
    })
    expect(measure).toBe(
      '[Performance][Measure] Workflows - measure review request-to-admission latency',
    )
    expect(performanceFingerprint(optimize)).toBe(fingerprintOf('performance-tuning', optimize))
    // Changing dates, counts, ranks, and versions in the body leaves the title,
    // identity, and fingerprint unchanged.
    const day1 = formatPerformanceBody({
      type: 'optimization',
      impact: {
        ownerConfirmed: { lowerMs: 5 * MINUTE, upperMs: 8 * MINUTE },
        rank: 1,
        totalRanked: 4,
        quality: '3',
      },
      selection: {
        rationale: 'Ranked first on 2026-12-14 with 12 occurrences.',
        candidates: [{ label: 'Candidate A', summary: '12 occurrences', impact: '5-8 min/day' }],
      },
      evidence: {
        window: { from: '2026-12-13T03:00Z', to: '2026-12-14T03:00Z', label: 'current' },
        mode: 'confirmed',
        occurrences: 12,
        independentSamples: 3,
        coverage: '100%',
        baseline: '6 min',
        baselineSource: 'controlled',
        formula: 'RecoverableTime = max(0, observed - fixed)',
        substitution: 'max(0, 12 - 6) = 6',
      },
      cause: 'Repeated verification at version 7.0.0.',
      direction: 'Reuse one verified history.',
      acceptance: ['History verification runs once'],
      guardrails: ['No approval label is set'],
    })
    const day2 = formatPerformanceBody({
      type: 'optimization',
      impact: {
        ownerConfirmed: { lowerMs: 9 * MINUTE, upperMs: 11 * MINUTE },
        rank: 2,
        totalRanked: 3,
        quality: '2',
      },
      selection: {
        rationale: 'Ranked second on 2026-12-15 with 20 occurrences.',
        candidates: [{ label: 'Candidate A', summary: '20 occurrences', impact: '9-11 min/day' }],
      },
      evidence: {
        window: { from: '2026-12-14T03:00Z', to: '2026-12-15T03:00Z', label: 'current' },
        mode: 'confirmed',
        occurrences: 20,
        independentSamples: 3,
        coverage: '100%',
        baseline: '6 min',
        baselineSource: 'controlled',
      },
      cause: 'Repeated verification at version 7.0.1.',
      direction: 'Reuse one verified history.',
      acceptance: ['History verification runs once'],
      guardrails: ['No approval label is set'],
    })
    const identity = canonicalFindingIdentity({
      type: 'optimization',
      component: 'Workflows',
      mechanism: 'eliminate repeated history verification',
    })
    expect(identity).toBe(
      canonicalFindingIdentity({
        type: 'optimization',
        component: 'WORKFLOWS ',
        mechanism: '  Eliminate   repeated history verification ',
      }),
    )
    expect(day1).not.toEqual(day2)
    expect(performanceFingerprint(optimize)).toBe(
      performanceFingerprint(
        canonicalTitleFor({
          type: 'optimization',
          component: 'Workflows',
          mechanism: 'eliminate repeated history verification',
        }),
      ),
    )
  })

  it('keeps measurement and optimization identities distinct and links prior measurement work', () => {
    const optimization = canonicalFindingIdentity({
      type: 'optimization',
      component: 'Workflows',
      mechanism: 'review request-to-admission latency',
    })
    const measurement = canonicalFindingIdentity({
      type: 'measurement-gap',
      component: 'Workflows',
      missingMeasurement: 'review request-to-admission latency',
    })
    expect(optimization).not.toBe(measurement)
    const body = formatPerformanceBody({
      type: 'optimization',
      impact: {},
      selection: { rationale: 'Verified by measurement issue #42.', candidates: [] },
      evidence: {
        window: { from: 'a', to: 'b', label: 'current' },
        mode: 'estimated',
      },
      cause: 'Unknown cause text',
      direction: 'Reduce admission latency',
      acceptance: ['Latency below target'],
      guardrails: ['Owner approves'],
      related: {
        measurementIssue: 42,
        issues: [7],
        activeChanges: ['reduce-review-start-latency'],
      },
    })
    expect(body).toContain('#42')
    expect(body).toContain('#7')
    expect(body).toContain('reduce-review-start-latency')
  })

  it('formats the public body in the required eight-section order with explicit unknowns', () => {
    const body = formatPerformanceBody({
      type: 'measurement-gap',
      impact: { ownerConfirmed: undefined, rank: 2, totalRanked: 5 },
      selection: {
        rationale: 'Selected as the highest-exposure qualifying gap.',
        candidates: [
          { label: 'Candidate A', summary: 'Measure admission latency', impact: 'observed 20 min' },
          { label: 'Candidate B', summary: 'Optimize build', impact: 'insufficient samples' },
        ],
      },
      evidence: {
        window: { from: '2026-12-13T03:00Z', to: '2026-12-14T03:00Z', label: 'current' },
        mode: 'insufficient',
        occurrences: 4,
        independentSamples: 2,
        coverage: '50%',
        baseline: 'unknown',
        baselineSource: 'unknown',
        observedExposure: '20 min',
        limitations: ['CI timing unavailable'],
      },
      cause: 'Admission boundary is missing; observed costly scenario above.',
      direction: 'Record request-to-admission latency for ten reviews.',
      acceptance: ['Ten reviews carry request and admission timestamps'],
      guardrails: ['No production configuration is changed'],
    })
    const headings = [
      '## 1. Expected daily impact',
      '## 2. Selection rationale',
      '## 3. Measurement evidence',
      '## 4. Observed costly scenario and attribution gap',
      '## 5. Required measurement',
      '## 6. Acceptance criteria',
      '## 7. Correctness, verification, privacy, and resource guardrails',
      '## 8. Related issues and active changes',
    ]
    let cursor = -1
    for (const heading of headings) {
      const index = body.indexOf(heading)
      expect(index).toBeGreaterThan(cursor)
      cursor = index
    }
    expect(body).toContain('| Confirmed owner time | unknown |')
    expect(body).toContain('| Estimated owner time | unknown |')
    expect(body).toContain('| Measured resources | unknown |')
    expect(body).toContain('Observed exposure: 20 min')
    expect(body).toContain('unknown')
    expect(body).not.toContain('recoverable time')
    expect(sanitizePublicContent(body)).toMatchObject({ ok: true })
  })

  it('formats a recurrence comment with previous, current, delta, and affected tasks', () => {
    const comment = formatRecurrenceComment({
      type: 'optimization',
      metrics: [
        { label: 'Occurrences', previous: 4, current: 12, delta: 8 },
        { label: 'Owner minutes/day', previous: 3, current: 7, delta: 4 },
        { label: 'Coverage', current: 'unknown' },
      ],
      affectedTasks: { previous: 2, current: 5, delta: 3 },
    })
    expect(comment).toContain('| Occurrences | 4 | 12 | 8 |')
    expect(comment).toContain('| Owner minutes/day | 3 | 7 | 4 |')
    expect(comment).toContain('| Coverage | unknown | unknown | unknown |')
    expect(comment).toContain('Affected tasks: Previous: 2, current: 5, change: 3')
    const headings = [
      '## 1. Expected daily impact',
      '## 2. Selection rationale',
      '## 3. Measurement evidence',
      '## 4. Root cause or attribution gap',
      '## 5. Optimization direction',
      '## 6. Acceptance criteria',
      '## 7. Correctness, verification, privacy, and resource guardrails',
      '## 8. Related issues and active changes',
    ]
    let cursor = -1
    for (const heading of headings) {
      const index = comment.indexOf(heading)
      expect(index).toBeGreaterThan(cursor)
      cursor = index
    }
    expect(sanitizePublicContent(comment)).toMatchObject({ ok: true })
  })
})

describe('existing-work reconciliation', () => {
  const candidate = verified('candidate-1', 10)

  it('fully covered work suppresses a duplicate without removing the candidate', () => {
    const result = reconcilePerformanceCandidate(candidate, {
      activeChanges: [
        {
          name: 'reduce-review-start-latency',
          component: 'workflows',
          mechanism: 'mechanism-candidate-1',
          coverage: 'full',
        },
      ],
    })
    expect(result).toMatchObject({
      status: 'covered',
      action: 'none',
      coverage: 'full',
    })
    expect(result.reason).toContain('reduce-review-start-latency')
  })

  it('evaluates only an independently proven uncovered remainder', () => {
    const covered = reconcilePerformanceCandidate(candidate, {
      activeChanges: [
        {
          name: 'partial-change',
          component: 'workflows',
          mechanism: 'mechanism-candidate-1',
          coverage: 'partial',
        },
      ],
    })
    expect(covered).toMatchObject({ status: 'covered', action: 'none', coverage: 'partial' })
    const remainder = reconcilePerformanceCandidate(candidate, {
      activeChanges: [
        {
          name: 'partial-change',
          component: 'workflows',
          mechanism: 'mechanism-candidate-1',
          coverage: 'partial',
          remainder: {
            mechanism: 'review admission wait',
            acceptance: ['admission wait below 2 min'],
            verified: true,
          },
        },
      ],
    })
    expect(remainder).toMatchObject({
      status: 'uncovered-remainder',
      action: 'create',
      coverage: 'partial',
      uncoveredRemainder: {
        mechanism: 'review admission wait',
        acceptance: ['admission wait below 2 min'],
      },
    })
    expect(remainder.identity).toContain('review admission wait')
  })

  it('preserves a foreign-authored equivalent issue and suppresses duplication', () => {
    const result = reconcilePerformanceCandidate(candidate, {
      appLogin: 'app-bot',
      issues: [
        {
          number: 9,
          title: 'Slow reviews',
          body: 'mechanism mechanism-candidate-1 in workflows',
          author: 'owner',
          state: 'OPEN',
        },
      ],
    })
    expect(result).toMatchObject({
      status: 'foreign-equivalent',
      action: 'none',
      canonicalIssue: 9,
    })
    expect(result.reason).toContain('#9')
  })

  it('prefers an eligible app-authored canonical issue for comment or reopen', () => {
    const open = reconcilePerformanceCandidate(candidate, {
      appLogin: 'app-bot',
      issues: [
        {
          number: 5,
          title: '[Performance][Optimize] Workflows - mechanism-candidate-1',
          author: 'app-bot',
          state: 'OPEN',
        },
      ],
    })
    expect(open).toMatchObject({ status: 'eligible', action: 'comment', canonicalIssue: 5 })
    const closed = reconcilePerformanceCandidate(candidate, {
      appLogin: 'app-bot',
      issues: [
        {
          number: 5,
          title: '[Performance][Optimize] Workflows - mechanism-candidate-1',
          author: 'app-bot',
          state: 'CLOSED',
        },
      ],
    })
    expect(closed).toMatchObject({ status: 'eligible', action: 'reopen', canonicalIssue: 5 })
  })

  it('suppresses an uncertain association instead of selecting it', () => {
    const issue = reconcilePerformanceCandidate(candidate, {
      issues: [
        {
          number: 3,
          title: 'mechanism-candidate-1',
          body: 'workflows',
          author: 'app-bot',
          appAuthor: true,
          association: 'uncertain',
        },
      ],
    })
    expect(issue).toMatchObject({ status: 'uncertain', action: 'none' })
    const change = reconcilePerformanceCandidate(candidate, {
      activeChanges: [
        {
          name: 'maybe-related',
          component: 'workflows',
          mechanism: 'mechanism-candidate-1',
          coverage: 'full',
          association: 'uncertain',
        },
      ],
    })
    expect(change).toMatchObject({ status: 'uncertain', action: 'none' })
  })

  it('selects the next eligible finding without changing its actual rank', () => {
    const ranged = (id: string, lowerMinutes: number): Candidate =>
      performanceCandidate({
        id,
        impact: {
          confirmed: {
            lowerMs: lowerMinutes * MINUTE,
            upperMs: (lowerMinutes + 4) * MINUTE,
          },
          engineeringMs: lowerMinutes * 10 * MINUTE,
        },
      })
    const top = ranged('top', 12)
    const middle = ranged('middle', 10)
    const bottom = ranged('bottom', 8)
    const { entries, ranking } = ranked([top, middle, bottom])
    expect(ranking.order.map((entry) => entry.candidate.id)).toEqual(['top', 'middle', 'bottom'])
    const selection = selectPerformanceFinding({
      entries,
      ranking,
      reconciliations: [
        reconcilePerformanceCandidate(top, {
          activeChanges: [
            {
              name: 'active',
              component: 'workflows',
              mechanism: top.mechanism,
              coverage: 'full',
            },
          ],
        }),
        reconcilePerformanceCandidate(middle, {
          issues: [
            {
              number: 11,
              title: middle.mechanism,
              body: 'workflows',
              author: 'owner',
              state: 'OPEN',
            },
          ],
        }),
        reconcilePerformanceCandidate(bottom, {}),
      ],
    })
    expect(selection).toMatchObject({
      outcome: 'optimization',
      candidateId: 'bottom',
      rank: 3,
      totalRanked: 3,
      action: 'create',
    })
    expect(selection.reason).toContain('no existing work')
  })
})

describe('optimization-first and measurement-gap selection', () => {
  function gapCandidate(id: string, gap: MeasurementGap): Candidate {
    return {
      ...performanceCandidate({ id }),
      id,
      type: 'measurement-gap',
      component: 'workflows',
      mechanism: gap.missingMeasurement,
      gap,
      impact: undefined,
      baseline: undefined,
    }
  }

  it('selects a verified optimization ahead of a qualifying measurement gap', () => {
    const optimization = verified('optimization', 5)
    const gap = gapCandidate(
      'gap',
      performanceGap({ exposureMs: 10 * HOUR, coverage: { kind: 'duration', value: 0.5 } }),
    )
    const { entries, ranking } = ranked([optimization])
    const withGap = [...entries, ...register([gap])]
    const selection = selectPerformanceFinding({
      entries: withGap,
      ranking,
      reconciliations: [
        reconcilePerformanceCandidate(optimization, {}),
        reconcilePerformanceCandidate(gap, {}),
      ],
    })
    expect(selection).toMatchObject({
      outcome: 'optimization',
      candidateId: 'optimization',
      type: 'optimization',
    })
  })

  it('falls back to the highest-exposure qualifying measurement gap when no optimization verifies', () => {
    const failed = verified('failed', 5, {
      factors: {
        Q: { score: 3, evidence: 'controlled measurement' },
        A: { score: 1, evidence: 'mechanism not isolated' },
      },
    })
    const firstGap = gapCandidate(
      'gap-small',
      performanceGap({
        id: 'gap-small',
        exposureMs: 40 * MINUTE,
        coverage: { kind: 'duration', value: 0.5 },
      }),
    )
    const secondGap = gapCandidate(
      'gap-large',
      performanceGap({
        id: 'gap-large',
        exposureMs: 100 * MINUTE,
        coverage: { kind: 'duration', value: 0.5 },
      }),
    )
    const { entries, ranking } = ranked([failed])
    const allEntries = [...entries, ...register([firstGap, secondGap])]
    const selection = selectPerformanceFinding({
      entries: allEntries,
      ranking,
      reconciliations: [
        reconcilePerformanceCandidate(failed, {}),
        reconcilePerformanceCandidate(firstGap, {}),
        reconcilePerformanceCandidate(secondGap, {}),
      ],
    })
    expect(selection).toMatchObject({
      outcome: 'measurement-gap',
      candidateId: 'gap-large',
      gapRank: 1,
    })
    expect(selection.title).toMatch(/^\[Performance\]\[Measure\]/u)
    expect(selection.gap?.unmeasuredExposureMs).toBe(50 * MINUTE)
    expect(selection.candidate?.impact).toBeUndefined()
    const rankedGaps = rankMeasurementGaps([firstGap.gap, secondGap.gap] as MeasurementGap[])
    expect(rankedGaps.map((gap) => gap.id)).toEqual(['gap-large', 'gap-small'])
  })

  it('stays quiet for missing telemetry, unsupported cause, or failed gates', () => {
    const bareGap = gapCandidate(
      'bare',
      performanceGap({
        id: 'bare',
        exposureMs: 0,
        blockedDecision: '',
      }),
    )
    const unsupportedCause = verified('unstable-cause', 5, {
      factors: { A: { score: 1, evidence: 'unknown mechanism' } },
    })
    const failedGate = verified('low-coverage', 5, { coverage: 0.5 })
    const { entries, ranking } = ranked([unsupportedCause, failedGate])
    const allEntries = [...entries, ...register([bareGap])]
    const selection = selectPerformanceFinding({
      entries: allEntries,
      ranking,
      reconciliations: [
        reconcilePerformanceCandidate(unsupportedCause, {}),
        reconcilePerformanceCandidate(failedGate, {}),
        reconcilePerformanceCandidate(bareGap, {}),
      ],
    })
    expect(selection).toMatchObject({ outcome: 'quiet' })
    expect(selection.candidateId).toBeUndefined()
    expect(selection.title).toBeUndefined()
  })
})

describe('frozen intent guard and publisher integration', () => {
  const TITLE = '[Performance][Optimize] Workflows - eliminate repeated history verification'
  const BODY = '## 1. Expected daily impact\n\nA safe body with aggregate numbers.'
  const LABELS = ['performance-optimization']

  async function setupWindow(body = BODY): Promise<{
    root: string
    config: ReturnType<typeof parseBacklogConfig>
    intent: FrozenPublicationIntent
    exec: ToolRunContext
  }> {
    const root = await tempRoot()
    const parsed = parseBacklogConfig(
      JSON.stringify({
        jobs: [
          {
            id: 'performance-tuning',
            kind: 'discovery',
            skill: 'backlog-performance-tuning',
            enabled: true,
            rrule: 'DTSTART:20260101T030000Z\nRRULE:FREQ=DAILY',
            cap: 1,
          },
        ],
      }),
      root,
    )
    const config = { ...parsed, checkoutPath: root }
    const digests = publicationDigests({
      title: TITLE,
      body,
      labels: LABELS,
      occurrence: '20261214T030000Z',
    })
    const intent: FrozenPublicationIntent = frozenIntent({
      title: TITLE,
      fingerprint: performanceFingerprint(TITLE),
      occurrence: '20261214T030000Z',
      runId: 'run-1',
      ...digests,
    })
    const context = {
      checkoutPath: root,
      config,
      callerPrompt: `Task marker: ${backlogTaskMarker('performance-tuning', root, registryIdOf(BOUND_ROOT))}.`,
      boundRoot: BOUND_ROOT,
      now: T + 17 * MINUTE,
    }
    const claim = await executePerformanceWindow(
      { action: 'claim', runId: 'run-1', attempt: 'a1', leaseTtlMs: 60 * 60_000 },
      context,
    )
    if (!claim.ok) throw new Error(`claim failed: ${claim.reason}`)
    const frozen = await executePerformanceWindow(
      { action: 'freeze', runId: 'run-1', attempt: 'a1', intent },
      context,
    )
    if (!frozen.ok) throw new Error(`freeze failed: ${frozen.reason}`)
    const exec = {
      signal: new AbortController().signal,
      agent: { id: 'session-1' },
    } as unknown as ToolRunContext
    return { root, config, intent, exec }
  }

  it('refuses a publication before any token or GitHub call without a matching frozen intent', async () => {
    const root = await tempRoot()
    const config = parseBacklogConfig(undefined, root)
    let tokenCalls = 0
    const ghCalls: string[] = []
    const tool = buildPublishTool({
      resolveRoot: () => root,
      gh: {
        run: (command, args) => {
          ghCalls.push(`${command} ${args.join(' ')}`)
          return Promise.resolve({ exitCode: 0, stdout: '[]', stderr: '' })
        },
      },
      token: () => {
        tokenCalls += 1
        return Promise.reject(new Error('token must not be minted'))
      },
      readConfig: () => config,
      guard: (input) => performancePublishGuard(input),
    })
    const exec = { signal: new AbortController().signal } as unknown as ToolRunContext
    await expect(
      tool.execute(
        {
          job: 'performance-tuning',
          title: TITLE,
          body: BODY,
          labels: LABELS,
          occurrence: '20261214T030000Z',
          runId: 'run-1',
        },
        exec,
      ),
    ).rejects.toThrow(/no frozen performance publication intent/u)
    expect(tokenCalls).toBe(0)
    expect(ghCalls).toEqual([])
  })

  it('passes only a draft matching the frozen intent and refuses substitution', async () => {
    const { root, config } = await setupWindow()
    const base = {
      root,
      config,
      jobId: 'performance-tuning',
      title: TITLE,
      body: BODY,
      labels: LABELS,
      occurrence: '20261214T030000Z',
      runId: 'run-1',
    }
    await expect(performancePublishGuard(base)).resolves.toBeUndefined()
    await expect(performancePublishGuard({ ...base, body: `${BODY}\nchanged` })).resolves.toMatch(
      /does not match the frozen performance publication intent/u,
    )
    await expect(performancePublishGuard({ ...base, labels: ['automation'] })).resolves.toMatch(
      /performance-optimization/u,
    )
    await expect(performancePublishGuard({ ...base, title: `${TITLE} 2` })).resolves.toMatch(
      /does not match/u,
    )
    await expect(
      performancePublishGuard({ ...base, jobId: 'exploratory' }),
    ).resolves.toBeUndefined()
  })

  it('keeps the frozen selection after a sanitizer rejection and refuses to switch candidates', async () => {
    // Built at runtime so the tracked test file carries no machine-path literal.
    const unsafeBody = `Observed failure under ${['', 'home', 'alice', 'private', 'repo'].join('/')} on 2026-12-14.`
    const { root, config, intent, exec } = await setupWindow(unsafeBody)
    await writeIdentity(root, {
      appLogin: 'dsh-agent[bot]',
      ownerLogin: 'owner',
      monitorLogin: 'dsh-agent[bot]',
    })
    const github = new MinimalGithub()
    const tool = buildPublishTool({
      resolveRoot: () => root,
      gh: github.runner,
      token: () => Promise.resolve('ghs_app'),
      readConfig: () => config,
      guard: (input) => performancePublishGuard(input),
    })
    await expect(
      tool.execute(
        {
          job: 'performance-tuning',
          title: TITLE,
          body: unsafeBody,
          labels: LABELS,
          occurrence: intent.occurrence,
          runId: 'run-1',
        },
        exec,
      ),
    ).rejects.toThrow(/rejected by the "machine path" rule/u)
    expect(github.calls).toEqual([])
    expect(github.issues).toHaveLength(0)
    // The rejected selection stays associated: no alternate candidate is frozen.
    const context = {
      checkoutPath: root,
      config,
      callerPrompt: `Task marker: ${backlogTaskMarker('performance-tuning', root, registryIdOf(BOUND_ROOT))}.`,
      boundRoot: BOUND_ROOT,
      now: T + 18 * MINUTE,
    }
    const switched = await executePerformanceWindow(
      {
        action: 'freeze',
        runId: 'run-1',
        attempt: 'a1',
        intent: { ...intent, candidateId: 'other-candidate' },
      },
      context,
    )
    expect(switched).toMatchObject({ ok: false, reason: 'frozen-intent' })
    const read = await executePerformanceWindow({ action: 'read' }, context)
    expect(read).toMatchObject({
      ok: true,
      records: [{ state: 'pending', selection: { candidateId: 'candidate-1' } }],
    })
  })

  it('publishes one confirmed finding per window and refuses a replay', async () => {
    const { root, config, intent, exec } = await setupWindow()
    await writeIdentity(root, {
      appLogin: 'dsh-agent[bot]',
      ownerLogin: 'owner',
      monitorLogin: 'dsh-agent[bot]',
    })
    const github = new MinimalGithub()
    let tokenCalls = 0
    const tool = buildPublishTool({
      resolveRoot: () => root,
      gh: github.runner,
      token: () => {
        tokenCalls += 1
        return Promise.resolve('ghs_app')
      },
      readConfig: () => config,
      guard: (input) => performancePublishGuard(input),
    })
    const created = await tool.execute(
      {
        job: 'performance-tuning',
        title: TITLE,
        body: BODY,
        labels: LABELS,
        occurrence: intent.occurrence,
        runId: 'run-1',
      },
      exec,
    )
    expect(created).toMatchObject({ action: 'created', issue: 1 })
    expect(github.issues).toHaveLength(1)
    expect(github.issues[0]?.labels).toContain('performance-optimization')
    const record = await readPublication(root, 'performance-tuning')
    expect(record?.findings[intent.fingerprint]).toMatchObject({ issue: 1 })
    const context = {
      checkoutPath: root,
      config,
      callerPrompt: `Task marker: ${backlogTaskMarker('performance-tuning', root, registryIdOf(BOUND_ROOT))}.`,
      boundRoot: BOUND_ROOT,
      now: T + 18 * MINUTE,
    }
    const confirmed = await executePerformanceWindow(
      { action: 'complete', runId: 'run-1', attempt: 'a1', outcome: 'published', report: 'runs/1' },
      context,
    )
    expect(confirmed).toMatchObject({ ok: true, record: { state: 'published' } })
    // A replay finds no pending intent and sends no second issue or comment.
    const replay = await executePerformanceWindow(
      { action: 'claim', runId: 'run-b', attempt: 'b1' },
      { ...context, now: T + 19 * MINUTE },
    )
    expect(replay).toMatchObject({ ok: true, replayed: true, record: { state: 'published' } })
    await expect(
      tool.execute(
        {
          job: 'performance-tuning',
          title: TITLE,
          body: BODY,
          labels: LABELS,
          occurrence: intent.occurrence,
          runId: 'run-1',
        },
        exec,
      ),
    ).rejects.toThrow(/no frozen performance publication intent/u)
    await expect(
      publishDraft({
        root,
        config,
        jobId: 'performance-tuning',
        title: TITLE,
        body: BODY,
        labels: LABELS,
        occurrence: intent.occurrence,
        runId: 'session-2',
        identity: {
          appLogin: 'dsh-agent[bot]',
          ownerLogin: 'owner',
          monitorLogin: 'dsh-agent[bot]',
        },
        token: 'ghs_app',
        gh: github.runner,
      }),
    ).resolves.toMatchObject({ action: 'unchanged', issue: 1 })
    expect(github.issues).toHaveLength(1)
    expect(github.issues[0]?.comments).toHaveLength(0)
    expect(tokenCalls).toBe(1)
  })

  it('keeps the frozen window pending after a failed read-back and reconciles once on retry', async () => {
    const { root, config, intent, exec } = await setupWindow()
    await writeIdentity(root, {
      appLogin: 'dsh-agent[bot]',
      ownerLogin: 'owner',
      monitorLogin: 'dsh-agent[bot]',
    })
    const github = new MinimalGithub()
    github.failViews = 1
    const tool = buildPublishTool({
      resolveRoot: () => root,
      gh: github.runner,
      token: () => Promise.resolve('ghs_app'),
      readConfig: () => config,
      guard: (input) => performancePublishGuard(input),
    })
    const args = {
      job: 'performance-tuning',
      title: TITLE,
      body: BODY,
      labels: LABELS,
      occurrence: intent.occurrence,
      runId: 'run-1',
    }
    await expect(tool.execute(args, exec)).rejects.toThrow(/transient read failure/u)
    expect(github.issues).toHaveLength(1)
    expect(github.issues[0]?.comments).toHaveLength(0)
    const retry = await tool.execute(args, exec)
    expect(retry).toMatchObject({ action: 'created', issue: 1 })
    expect(github.issues).toHaveLength(1)
    expect(github.issues[0]?.comments).toHaveLength(0)
    const record = await readPublication(root, 'performance-tuning')
    expect(record?.runs).toEqual({ 'session-1': 1 })
    expect(record?.pending).toBeUndefined()
    expect(record?.findings[intent.fingerprint]?.occurrences).toEqual([intent.occurrence])
  })

  it('refuses to switch candidates after an uncertain result while pending stays replayable', async () => {
    const { root, config } = await setupWindow()
    const context = {
      checkoutPath: root,
      config,
      callerPrompt: `Task marker: ${backlogTaskMarker('performance-tuning', root, registryIdOf(BOUND_ROOT))}.`,
      boundRoot: BOUND_ROOT,
      now: T + 18 * MINUTE,
    }
    const otherTitle = '[Performance][Measure] Workflows - measure review admission latency'
    const otherBody = '## 1. Expected daily impact\n\nAnother safe body.'
    const otherOccupancy = '20261214T030000Z'
    const otherDigests = publicationDigests({
      title: otherTitle,
      body: otherBody,
      labels: LABELS,
      occurrence: otherOccupancy,
    })
    const other: FrozenPublicationIntent = frozenIntent({
      type: 'measurement-gap',
      candidateId: 'gap-1',
      title: otherTitle,
      fingerprint: performanceFingerprint(otherTitle),
      ...otherDigests,
    })
    const switched = await executePerformanceWindow(
      { action: 'freeze', runId: 'run-1', attempt: 'a1', intent: other },
      context,
    )
    expect(switched).toMatchObject({ ok: false, reason: 'frozen-intent' })
    const unconfirmed = await executePerformanceWindow(
      { action: 'complete', runId: 'run-1', attempt: 'a1', outcome: 'published' },
      context,
    )
    expect(unconfirmed).toMatchObject({ ok: false, reason: 'unconfirmed' })
    const stillFrozen = await executePerformanceWindow({ action: 'read' }, context)
    expect(stillFrozen).toMatchObject({
      ok: true,
      records: [{ state: 'pending', selection: { candidateId: 'candidate-1' } }],
    })
  })
})

describe('private follow-up verification', () => {
  const target = {
    candidateId: 'candidate-1',
    baselineMs: 12 * MINUTE,
    targetMs: 6 * MINUTE,
    resources: [{ unit: 'cpu-seconds', observed: 100, optimized: 80 }],
    acceptance: ['review completes within 6 minutes'],
  }

  it('records measured improvement without closing the issue or granting approval', () => {
    const result = verifyFollowUp(target, {
      comparable: true,
      observedMs: 6 * MINUTE,
      samples: 4,
      resources: [{ unit: 'cpu-seconds', observed: 75, optimized: 80 }],
    })
    expect(result).toMatchObject({
      status: 'improved',
      improvementMs: 6 * MINUTE,
      stopRecurrence: true,
      autoClose: false,
      ownerApproval: false,
    })
  })

  it('keeps verification pending after an inactive window or no comparable workload', () => {
    expect(verifyFollowUp(target, { comparable: true, inactive: true, samples: 3 })).toMatchObject({
      status: 'pending',
      autoClose: false,
      ownerApproval: false,
    })
    expect(
      verifyFollowUp(target, { comparable: false, observedMs: 5 * MINUTE, samples: 1 }),
    ).toMatchObject({ status: 'pending', stopRecurrence: false })
    expect(verifyFollowUp(target, { comparable: true, samples: 0 })).toMatchObject({
      status: 'pending',
    })
  })

  it('reports a missed target as remaining loss and a supported regression privately', () => {
    const missed = verifyFollowUp(target, {
      comparable: true,
      observedMs: 9 * MINUTE,
      samples: 5,
    })
    expect(missed).toMatchObject({
      status: 'missed-target',
      remainingLossMs: 3 * MINUTE,
      autoClose: false,
      ownerApproval: false,
    })
    const regressed = verifyFollowUp(target, {
      comparable: true,
      observedMs: 13 * MINUTE,
      samples: 3,
    })
    expect(regressed).toMatchObject({
      status: 'regressed',
      remainingLossMs: 7 * MINUTE,
      stopRecurrence: false,
      autoClose: false,
    })
    const resourceRegression = verifyFollowUp(target, {
      comparable: true,
      observedMs: 5 * MINUTE,
      samples: 3,
      resources: [{ unit: 'cpu-seconds', observed: 120, optimized: 80 }],
    })
    expect(resourceRegression).toMatchObject({
      status: 'regressed',
      stopRecurrence: false,
      autoClose: false,
    })
  })
})

/** Minimal stateful `gh` stub for the performance publication path. */
class MinimalGithub {
  readonly issues: FakeIssue[] = []
  readonly calls: Array<readonly string[]> = []
  failViews = 0
  private next = 1

  readonly runner: CommandRunner = {
    run: (command, args) => {
      this.calls.push(args)
      if (command !== 'gh') return Promise.resolve({ exitCode: 1, stdout: '', stderr: 'not gh' })
      return Promise.resolve(this.handle(args))
    },
  }

  private handle(args: readonly string[]): { exitCode: number; stdout: string; stderr: string } {
    const [area, action] = args
    if (area === 'issue' && action === 'list') {
      const labelIndex = args.indexOf('--label')
      const label = labelIndex === -1 ? undefined : args[labelIndex + 1]
      const matched = this.issues.filter(
        (issue) => label === undefined || issue.labels.includes(label),
      )
      return {
        exitCode: 0,
        stdout: JSON.stringify(
          matched.map((issue) => ({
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
    if (area === 'issue' && action === 'create') {
      const title = args[args.indexOf('--title') + 1] ?? ''
      const body = args[args.indexOf('--body') + 1] ?? ''
      const labels: string[] = []
      for (let index = 0; index < args.length; index += 1) {
        if (args[index] === '--label') labels.push(args[index + 1] ?? '')
      }
      const issue: FakeIssue = {
        number: this.next,
        title,
        body,
        state: 'OPEN',
        labels,
        author: { login: 'app/dsh-agent', is_bot: true },
        comments: [],
      }
      this.next += 1
      this.issues.push(issue)
      return {
        exitCode: 0,
        stdout: `https://github.com/owner/name/issues/${String(issue.number)}\n`,
        stderr: '',
      }
    }
    if (area === 'issue' && action === 'view') {
      if (this.failViews > 0) {
        this.failViews -= 1
        return { exitCode: 1, stdout: '', stderr: 'transient read failure' }
      }
      const number = Number(args[2])
      const issue = this.issues.find((entry) => entry.number === number)
      if (issue === undefined) return { exitCode: 1, stdout: '', stderr: 'not found' }
      const fields = args[args.indexOf('--json') + 1] ?? ''
      const full = {
        number: issue.number,
        title: issue.title,
        body: issue.body,
        state: issue.state,
        labels: issue.labels.map((name) => ({ name })),
        author: issue.author,
        comments: issue.comments,
      }
      const selected: Record<string, unknown> = {}
      for (const field of fields.split(',')) {
        if (field in full) selected[field] = full[field as keyof typeof full]
      }
      return { exitCode: 0, stdout: JSON.stringify(selected), stderr: '' }
    }
    if (area === 'issue' && action === 'edit') {
      const number = Number(args[2])
      const issue = this.issues.find((entry) => entry.number === number)
      if (issue === undefined) return { exitCode: 1, stdout: '', stderr: 'not found' }
      for (let index = 0; index < args.length; index += 1) {
        if (args[index] === '--add-label') {
          const label = args[index + 1] ?? ''
          if (label !== '' && !issue.labels.includes(label)) issue.labels.push(label)
        }
      }
      return { exitCode: 0, stdout: '', stderr: '' }
    }
    if (area === 'issue' && action === 'reopen') {
      const number = Number(args[2])
      const issue = this.issues.find((entry) => entry.number === number)
      if (issue !== undefined) issue.state = 'OPEN'
      return { exitCode: 0, stdout: '', stderr: '' }
    }
    if (area === 'issue' && action === 'comment') {
      const number = Number(args[2])
      const issue = this.issues.find((entry) => entry.number === number)
      if (issue === undefined) return { exitCode: 1, stdout: '', stderr: 'not found' }
      const body = args[args.indexOf('--body') + 1] ?? ''
      issue.comments.push({ author: { login: 'app/dsh-agent' }, body })
      return {
        exitCode: 0,
        stdout: `https://github.com/owner/name/issues/${String(number)}#issuecomment-1\n`,
        stderr: '',
      }
    }
    return { exitCode: 1, stdout: '', stderr: `unhandled gh ${args.join(' ')}` }
  }
}

interface FakeIssue {
  number: number
  title: string
  body: string
  state: string
  labels: string[]
  author: { login: string; is_bot?: boolean }
  comments: { author?: { login: string; is_bot?: boolean }; body: string }[]
}
