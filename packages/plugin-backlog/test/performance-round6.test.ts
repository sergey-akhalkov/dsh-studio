import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type {
  Candidate,
  InvestigationConfirmation,
  PerformanceObservation,
} from '../src/host/performance-contract.ts'
import { collectPerformanceEvidence } from '../src/host/performance-evidence.ts'
import {
  type ExistingIssue,
  performanceFingerprint,
  performanceFrozenLabels,
  performanceOperationGuard,
  performancePublishGuard,
  reconcilePerformanceCandidate,
  selectPerformanceFinding,
  verifyFollowUp,
} from '../src/host/performance-publication.ts'
import { rankCandidates, register } from '../src/host/performance-ranking.ts'
import {
  executePerformanceWindow,
  performanceWindowKey,
  readPerformanceWindowRecords,
} from '../src/host/performance-window.ts'
import { buildPublishTool } from '../src/host/publisher.ts'
import { backlogTaskMarker, registryIdOf } from '../src/host/schedule.ts'
import { writeIdentity } from '../src/host/state.ts'
import { BOUND_ROOT, CONFIG, DAY, frozenIntent, MINUTE, T } from './fixtures/performance/index.ts'

const TITLE = '[Performance][Optimize] workflows - review admission'
const BODY = '## 1. Expected daily impact\n\nSafe body.'
const LABELS = ['performance-optimization']
const cleanups: Array<() => void> = []
afterEach(() => {
  while (cleanups.length > 0) cleanups.pop()?.()
})
function tempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}
function marker(root = '/automation'): string {
  return backlogTaskMarker('performance-tuning', root, registryIdOf(BOUND_ROOT))
}
const baseDeps = (sources: Parameters<typeof collectPerformanceEvidence>[1]['sources']) => ({
  boundRoot: BOUND_ROOT,
  automationCheckout: '/automation',
  config: CONFIG,
  callerPrompt: `Task marker: ${marker()}.`,
  now: T + 17 * MINUTE,
  records: [],
  isDirectory: () => true,
  sources,
})

describe('round6 clock, evidence confirmations, and reconciliation regressions', () => {
  it('expires the lease during GitHub reads and refuses create without a write', async () => {
    const automation = tempDir('perf-clock-')
    let clock = T + 17 * MINUTE
    const occurrence = performanceWindowKey(T)
    const context = {
      checkoutPath: automation,
      config: CONFIG,
      callerPrompt: `Task marker: ${marker(automation)}.`,
      boundRoot: BOUND_ROOT,
      now: clock,
      runStart: T + 17 * MINUTE,
    }
    expect(
      await executePerformanceWindow(
        { action: 'claim', runId: 'run-1', attempt: 'a1', leaseTtlMs: 600 },
        { ...context, callerSessionId: 'session-1' },
      ),
    ).toMatchObject({ ok: true })
    const intent = frozenIntent({
      title: TITLE,
      body: BODY,
      labels: LABELS,
      occurrence,
      runId: 'run-1',
      fingerprint: performanceFingerprint(TITLE),
    })
    expect(
      await executePerformanceWindow(
        { action: 'freeze', runId: 'run-1', attempt: 'a1', intent },
        { ...context, callerSessionId: 'session-1' },
      ),
    ).toMatchObject({ ok: true })
    await writeIdentity(automation, {
      appLogin: 'dsh-agent[bot]',
      ownerLogin: 'owner',
      monitorLogin: 'dsh-agent[bot]',
    })
    const calls: Array<readonly string[]> = []
    const tool = buildPublishTool({
      resolveRoot: () => automation,
      readConfig: () => CONFIG,
      token: () => Promise.resolve('ghs_app'),
      now: () => clock,
      guard: (input) => performancePublishGuard(input),
      authorizeOperation: (input) => performanceOperationGuard(input),
      draftLabels: (input) => performanceFrozenLabels(input),
      gh: {
        run: (_command, args) => {
          calls.push(args)
          if (args[1] === 'list') clock += 400
          return Promise.resolve({
            exitCode: 0,
            stdout: args[1] === 'list' ? '[]' : 'https://github.com/owner/name/issues/1',
            stderr: '',
          })
        },
      },
    })
    await expect(
      tool.execute(
        {
          job: 'performance-tuning',
          title: TITLE,
          body: BODY,
          labels: LABELS,
          occurrence,
          runId: 'run-1',
        },
        { agent: { id: 'session-1' } } as Parameters<typeof tool.execute>[1],
      ),
    ).rejects.toThrow(/lease expired/u)
    expect(calls.some((args) => args[1] === 'create')).toBe(false)
    expect((await readPerformanceWindowRecords(automation))[0]?.state).toBe('pending')
  })

  it('rejects dependency-graph-unsupported and parallel mandatory work as verified critical-path proof', async () => {
    const observations: PerformanceObservation[] = [10, 11, 12].map((minutes, index) => ({
      id: 'workflows:phase:read',
      component: 'workflows',
      lossClass: 'owner-wait',
      mechanism: 'review admission',
      source: 'workflows',
      unit: 'ms',
      durations: [minutes * MINUTE],
      runId: `run-${String(index)}`,
      occurrences: 1,
    }))
    const factor = {
      Q: { score: 2 as const, evidence: 'q' },
      A: { score: 2 as const, evidence: 'a' },
    }
    const confirm = (
      taskGraphs: InvestigationConfirmation['taskGraphs'],
    ): InvestigationConfirmation => ({
      candidateId: 'workflows:phase:read',
      claim: 'direct',
      baseline: { durationMs: 6 * MINUTE, source: 'controlled', attainable: true, samples: 3 },
      ownerWaits: [
        {
          from: T - 12 * MINUTE,
          to: T,
          recoverableMs: 4 * MINUTE,
          basis: 'confirmed',
          taskId: 'task-1',
        },
      ],
      taskGraphs,
      factors: factor,
      verification: 'compare next window',
      coverage: 1,
    })
    for (const taskGraphs of [
      [
        {
          id: 'task-1',
          operations: [
            {
              id: 'review',
              durationMs: 12 * MINUTE,
              dependsOn: ['missing-step'],
              candidateId: 'workflows:phase:read',
              baselineMs: 6 * MINUTE,
            },
          ],
        },
      ],
      [
        {
          id: 'task-1',
          operations: [
            {
              id: 'review',
              durationMs: 12 * MINUTE,
              dependsOn: [],
              candidateId: 'workflows:phase:read',
              baselineMs: 6 * MINUTE,
            },
            { id: 'mandatory-parallel', durationMs: 14 * MINUTE, dependsOn: [] },
          ],
        },
      ],
    ]) {
      const result = await collectPerformanceEvidence(
        { window: 'previous' },
        {
          ...baseDeps([
            {
              name: 'sessions',
              required: true,
              read: () => Promise.resolve({ ok: true as const, observations }),
            },
          ]),
          confirmations: [confirm(taskGraphs)],
        },
      )
      expect(result.ok).toBe(true)
      if (!result.ok) continue
      expect(result.candidates[0]?.level).toBe('measured')
      expect(result.candidates[0]?.gate).toContain('critical-path-unproven')
      expect(
        selectPerformanceFinding({
          ranking: rankCandidates(register(result.candidates)),
          entries: register(result.candidates),
          reconciliations: [],
        }).outcome,
      ).toBe('quiet')
    }
  })

  it('keeps confirmation interval/acceptance and reports contradictions explicitly', async () => {
    const observations: PerformanceObservation[] = [10, 12, 14].map((minutes, index) => ({
      id: 'workflows:phase:read',
      component: 'workflows',
      lossClass: 'owner-wait',
      mechanism: 'review admission',
      source: 'workflows',
      unit: 'ms',
      durations: [minutes * MINUTE],
      runId: `run-${String(index)}`,
      occurrences: 1,
    }))
    const confirmation: InvestigationConfirmation = {
      candidateId: 'workflows:phase:read',
      interval: '7d',
      acceptance: ['samples>=5'],
      baseline: { durationMs: 6 * MINUTE, source: 'controlled', attainable: true, samples: 3 },
      ownerWaits: [
        {
          from: T - 12 * MINUTE,
          to: T,
          recoverableMs: 4 * MINUTE,
          basis: 'confirmed',
          taskId: 'task',
        },
      ],
      taskGraphs: [
        {
          id: 'task',
          operations: [
            {
              id: 'review',
              durationMs: 12 * MINUTE,
              dependsOn: [],
              candidateId: 'workflows:phase:read',
              baselineMs: 6 * MINUTE,
            },
          ],
        },
      ],
      factors: { Q: { score: 2, evidence: 'q' }, A: { score: 2, evidence: 'a' } },
      verification: 'compare next window',
      coverage: 1,
    }
    const result = await collectPerformanceEvidence(
      { window: 'current' },
      {
        ...baseDeps([
          {
            name: 'sessions',
            required: true,
            read: () => Promise.resolve({ ok: true as const, observations }),
          },
        ]),
        confirmations: [confirmation],
      },
    )
    expect(result.ok).toBe(true)
    if (!result.ok) return
    const candidate = result.candidates[0]
    expect(candidate).toMatchObject({
      interval: '7d',
      acceptance: ['samples>=5'],
      level: 'verified',
    })
    if (candidate === undefined) return
    expect(
      reconcilePerformanceCandidate(candidate, {
        issues: [
          {
            number: 1,
            title: TITLE,
            body: 'Interval: 17d. Target: samples>=50.',
            author: 'app-bot',
            appAuthor: true,
            state: 'OPEN',
            interval: '17d',
            acceptance: ['samples>=50'],
          },
        ],
      }),
    ).toMatchObject({ status: 'covered', action: 'none' })
    const conflict = await collectPerformanceEvidence(
      { window: 'current' },
      {
        ...baseDeps([
          {
            name: 'sessions',
            required: true,
            read: () =>
              Promise.resolve({
                ok: true as const,
                observations: observations.map((obs) => ({
                  ...obs,
                  interval: '17d',
                  acceptance: ['samples>=50'],
                })),
              }),
          },
        ]),
        confirmations: [confirmation],
      },
    )
    expect(conflict.ok).toBe(true)
    if (conflict.ok) {
      expect(conflict.candidates[0]?.impact?.unknown).toEqual(
        expect.arrayContaining(['interval-conflict', 'acceptance-conflict']),
      )
      expect(conflict.candidates[0]?.gate).toContain('criteria-conflict')
    }
  })

  it('counts confirmed baseline repeats across the recent week and clips confirmation waits to the window', async () => {
    const current: PerformanceObservation = {
      id: 'cand',
      component: 'workflows',
      lossClass: 'owner-wait',
      mechanism: 'review admission',
      source: 'sessions',
      unit: 'ms',
      durations: [12 * MINUTE],
      runId: 'today',
      occurrences: 1,
      claim: 'direct',
    }
    const previous: PerformanceObservation[] = ['old-1', 'old-2'].map((runId, index) => ({
      ...current,
      durations: [(index === 0 ? 11 : 13) * MINUTE],
      runId,
    }))
    const source = {
      name: 'sessions' as const,
      required: true,
      read: (query: { from: number; to: number; exclude: readonly string[] }) =>
        Promise.resolve({
          ok: true as const,
          observations: query.to - query.from > 2 * DAY ? [current, ...previous] : [current],
        }),
    }
    const confirmation: InvestigationConfirmation = {
      candidateId: 'cand',
      baseline: { durationMs: 6 * MINUTE, source: 'controlled', attainable: true, samples: 3 },
      ownerWaits: [
        {
          from: T - 12 * MINUTE,
          to: T,
          recoverableMs: 4 * MINUTE,
          basis: 'confirmed',
          taskId: 'task',
        },
      ],
      taskGraphs: [
        {
          id: 'task',
          operations: [
            {
              id: 'review',
              durationMs: 12 * MINUTE,
              dependsOn: [],
              candidateId: 'cand',
              baselineMs: 6 * MINUTE,
            },
          ],
        },
      ],
      factors: { Q: { score: 2, evidence: 'q' }, A: { score: 2, evidence: 'a' } },
      verification: 'compare next window',
      coverage: 1,
    }
    const result = await collectPerformanceEvidence(
      { window: 'current' },
      { ...baseDeps([source]), confirmations: [confirmation] },
    )
    expect(result.ok).toBe(true)
    if (result.ok) {
      expect(result.candidates[0]).toMatchObject({ samples: 3, level: 'verified' })
    }
    // A confirmation wait entirely in the previous window is clipped away.
    const previousOnly = await collectPerformanceEvidence(
      { window: 'current' },
      {
        ...baseDeps([source]),
        confirmations: [
          {
            ...confirmation,
            ownerWaits: [
              {
                from: T - 2 * DAY - 10 * MINUTE,
                to: T - 2 * DAY,
                recoverableMs: 5 * MINUTE,
                basis: 'confirmed',
                taskId: 'task',
              },
            ],
          },
        ],
      },
    )
    expect(previousOnly.ok).toBe(true)
    if (previousOnly.ok) {
      expect(previousOnly.candidates[0]?.impact?.confirmed).toBeUndefined()
      expect(previousOnly.candidates[0]?.impact?.estimated).toBeUndefined()
    }
    // An intersecting wait is clipped at the current-window start.
    const partial = await collectPerformanceEvidence(
      { window: 'current' },
      {
        ...baseDeps([source]),
        confirmations: [
          {
            ...confirmation,
            ownerWaits: [
              {
                from: T - DAY - 5 * MINUTE,
                to: T - DAY + 5 * MINUTE,
                recoverableMs: 10 * MINUTE,
                basis: 'confirmed',
                taskId: 'task',
              },
            ],
          },
        ],
      },
    )
    expect(partial.ok).toBe(true)
    if (partial.ok) {
      expect(partial.candidates[0]?.impact?.confirmed).toEqual({
        lowerMs: 5 * MINUTE,
        upperMs: 5 * MINUTE,
      })
    }
  })

  it('ignores unconfirmed gap numbers and rejects gaps without a measured sum', async () => {
    const conditions = new Set(['must-pass'])
    for (const durations of [[], [1]]) {
      const observation: PerformanceObservation = {
        id: 'cand',
        component: 'workflows',
        lossClass: 'workflow-phase',
        mechanism: 'review',
        source: 'workflows',
        unit: 'ms',
        durations,
        percentiles: { p50: 1, p90: 1, p95: 1 },
        runId: 'run-1',
        samples: 1,
        occurrences: 1,
      }
      const result = await collectPerformanceEvidence(
        { window: 'previous' },
        {
          ...baseDeps([
            {
              name: 'sessions',
              required: true,
              read: () => Promise.resolve({ ok: true as const, observations: [observation] }),
            },
          ]),
          confirmations: [
            {
              candidateId: 'cand',
              gap: {
                id: 'gap',
                exposureMs: 300000,
                knownDurationsMs: 300000,
                blockedDecision: 'decide baseline',
                missingMeasurement: 'review admission baseline',
                checkedSources: ['workflows'],
                acceptance: ['record three windows'],
              },
            },
          ],
        },
      )
      expect(result.ok).toBe(true)
      if (!result.ok) continue
      const gap = result.candidates[0]?.gap
      expect(gap?.exposureMs ?? 0).toBeLessThan(300000)
      const entries = register(result.candidates)
      expect(
        selectPerformanceFinding({
          ranking: rankCandidates(entries),
          entries,
          reconciliations: [],
        }).outcome,
      ).toBe('quiet')
      expect(conditions.size).toBe(1)
    }
  })

  it('suppresses a PR criteria conflict before a matching canonical issue can comment/reopen', () => {
    const candidate: Candidate = {
      id: 'cand',
      type: 'optimization',
      component: 'workflows',
      lossClass: 'owner-wait',
      mechanism: 'admission wait',
      claim: 'direct',
      occurrences: 2,
      samples: 3,
      interval: '7d',
      acceptance: ['samples>=5'],
      tasks: [],
      sources: ['sessions'],
      baseline: { durationMs: 4 * MINUTE, source: 'controlled', attainable: true, samples: 3 },
      impact: {
        confirmed: { lowerMs: 6 * MINUTE, upperMs: 6 * MINUTE },
        engineeringMs: 60 * MINUTE,
      },
      factors: { Q: { score: 2, evidence: 'q' }, A: { score: 2, evidence: 'a' } },
      coverage: 1,
      refs: ['ref'],
      verification: 'compare',
    }
    expect(
      reconcilePerformanceCandidate(candidate, {
        appLogin: 'app-bot',
        issues: [
          {
            number: 1,
            title: '[Performance][Optimize] Workflows - admission wait',
            body: 'Interval: 7d. samples>=5',
            author: 'app-bot',
            appAuthor: true,
            state: 'OPEN',
          },
        ],
        pullRequests: [
          {
            number: 2,
            title: '[Performance][Optimize] Workflows - admission wait',
            body: 'Interval: 30d. Target: samples>=50.',
            association: 'certain',
          },
        ],
      }),
    ).toMatchObject({ status: 'covered', action: 'none' })
    const numeric: Candidate = { ...candidate, acceptance: ['p95 <= 5'] }
    const decimalConflict = reconcilePerformanceCandidate(numeric, {
      appLogin: 'app-bot',
      issues: [
        {
          number: 3,
          title: '[Performance][Optimize] Workflows - admission wait',
          body: 'Interval: 7d. p95 <= 5.5',
          author: 'app-bot',
          appAuthor: true,
          state: 'OPEN',
        },
      ],
    })
    expect(decimalConflict).toMatchObject({ status: 'covered', action: 'none' })
    expect(
      reconcilePerformanceCandidate(
        { ...candidate, acceptance: ['p95<=2'] },
        {
          appLogin: 'app-bot',
          issues: [
            {
              number: 5,
              title: '[Performance][Optimize] workflows - admission wait',
              body: 'Interval: 7d. p95<=2.5',
              author: 'app-bot',
              appAuthor: true,
              state: 'OPEN',
            },
          ],
        },
      ),
    ).toMatchObject({ status: 'covered', action: 'none' })
  })

  it('reconciles a remainder through its updated gap missing measurement and acceptance', () => {
    const gapCandidate: Candidate = {
      id: 'gap-candidate',
      type: 'measurement-gap',
      component: 'workflows',
      lossClass: 'owner-wait',
      mechanism: 'original admission metric',
      claim: 'direct',
      occurrences: 2,
      samples: 3,
      tasks: [],
      sources: ['sessions'],
      impact: {},
      factors: {},
      refs: ['ref'],
      verification: 'record next window',
      gap: {
        id: 'gap',
        exposureMs: 10 * MINUTE,
        knownDurationsMs: 10 * MINUTE,
        blockedDecision: 'decide admission',
        missingMeasurement: 'original admission metric',
        checkedSources: ['workflows'],
        acceptance: ['measure original admission metric'],
      },
    }
    const partial = {
      name: 'partial-change',
      type: 'measurement-gap' as const,
      component: 'workflows',
      mechanism: 'original admission metric',
      acceptance: ['measure original admission metric'],
      coverage: 'partial' as const,
      remainder: {
        mechanism: 'queue scheduling wait',
        acceptance: ['queue wait below 1 minute'],
        verified: true,
        exposureMs: 10 * MINUTE,
        knownDurationsMs: 10 * MINUTE,
      },
    }
    const originalIssue: ExistingIssue = {
      number: 1,
      title: 'original admission metric issue',
      body: 'measure original admission metric',
      author: 'owner',
      appAuthor: false,
      state: 'OPEN',
      acceptance: ['measure original admission metric'],
    }
    const remainderIssue: ExistingIssue = {
      number: 2,
      title: 'queue scheduling wait issue',
      body: 'workflows queue scheduling wait; queue wait below 1 minute',
      author: 'owner',
      appAuthor: false,
      state: 'OPEN',
      acceptance: ['queue wait below 1 minute'],
    }
    expect(
      reconcilePerformanceCandidate(gapCandidate, {
        activeChanges: [partial],
        issues: [originalIssue],
      }),
    ).toMatchObject({ status: 'uncovered-remainder', action: 'create' })
    expect(
      reconcilePerformanceCandidate(gapCandidate, {
        activeChanges: [partial],
        issues: [remainderIssue],
      }),
    ).toMatchObject({ status: 'foreign-equivalent', action: 'none' })
    expect(
      reconcilePerformanceCandidate(gapCandidate, {
        activeChanges: [partial],
        issues: [
          {
            number: 3,
            title: '[Performance][Measure] workflows - queue scheduling wait',
            body: 'Measure queue scheduling wait. Acceptance: queue wait below 1 minute',
            author: 'owner',
            appAuthor: false,
            state: 'OPEN',
          },
        ],
      }),
    ).toMatchObject({ status: 'foreign-equivalent', action: 'none' })
    expect(
      reconcilePerformanceCandidate(gapCandidate, {
        activeChanges: [partial],
        pullRequests: [
          {
            number: 4,
            title: '[Performance][Measure] workflows - queue scheduling wait',
            body: 'Measure queue scheduling wait. Acceptance: queue wait below 1 minute',
            association: 'certain',
          },
        ],
      }),
    ).toMatchObject({ status: 'covered', action: 'none', coverage: 'full' })
    for (const blank of [
      { ...partial, remainder: { ...partial.remainder, acceptance: ['  '] } },
      { ...partial, remainder: { ...partial.remainder, mechanism: '  ' } },
    ]) {
      expect(
        reconcilePerformanceCandidate(gapCandidate, {
          activeChanges: [blank],
          issues: [remainderIssue],
        }),
      ).toMatchObject({ status: 'covered', action: 'none', coverage: 'partial' })
    }
    const lowRemainder = {
      ...partial,
      remainder: { ...partial.remainder, exposureMs: MINUTE, knownDurationsMs: MINUTE },
    }
    expect(
      reconcilePerformanceCandidate(gapCandidate, {
        activeChanges: [lowRemainder],
        issues: [remainderIssue],
      }),
    ).toMatchObject({ status: 'covered', action: 'none', coverage: 'partial' })
    const originalGap = gapCandidate.gap
    if (originalGap === undefined) throw new Error('missing original gap fixture')
    const lowOriginal = {
      ...gapCandidate,
      gap: { ...originalGap, exposureMs: MINUTE, knownDurationsMs: MINUTE },
    }
    expect(
      reconcilePerformanceCandidate(lowOriginal, {
        activeChanges: [partial],
      }),
    ).toMatchObject({ status: 'uncovered-remainder', action: 'create' })
    expect(
      reconcilePerformanceCandidate(gapCandidate, {
        privateRecords: [
          {
            ...partial,
            id: 'private-partial',
            coverage: 'partial',
            remainder: { ...partial.remainder, acceptance: ['  '] },
          },
        ],
        issues: [remainderIssue],
      }),
    ).toMatchObject({ action: 'none' })
  })

  it('merges research history and keeps report when a confirmed pending window is recovered from another session', async () => {
    const automation = tempDir('perf-recover6-')
    const occurrence = performanceWindowKey(T)
    const context = {
      checkoutPath: automation,
      config: CONFIG,
      callerPrompt: `Task marker: ${marker(automation)}.`,
      boundRoot: BOUND_ROOT,
      now: T + 17 * MINUTE,
      runStart: T + 17 * MINUTE,
    }
    expect(
      await executePerformanceWindow(
        { action: 'claim', runId: 'run-1', attempt: 'a1', leaseTtlMs: 1000 },
        { ...context, callerSessionId: 'session-1' },
      ),
    ).toMatchObject({ ok: true })
    const intent = frozenIntent({
      title: TITLE,
      body: BODY,
      labels: LABELS,
      occurrence,
      runId: 'run-1',
      fingerprint: performanceFingerprint(TITLE),
    })
    expect(
      await executePerformanceWindow(
        { action: 'freeze', runId: 'run-1', attempt: 'a1', intent },
        { ...context, callerSessionId: 'session-1' },
      ),
    ).toMatchObject({ ok: true })
    const recovered = await executePerformanceWindow(
      {
        action: 'claim',
        runId: 'run-2',
        attempt: 'a2',
        report: 'runs/verified',
      },
      {
        ...context,
        now: T + 17 * MINUTE + 2000,
        callerSessionId: 'session-2',
        confirmed: () => Promise.resolve(true),
      },
    )
    expect(recovered).toMatchObject({
      ok: true,
      replayed: true,
      record: {
        state: 'published',
        outcome: 'published',
        report: 'runs/verified',
        researchSessions: expect.arrayContaining(['session-1', 'session-2']),
      },
    })
  })

  it('rejects mutable date/version/percent suffixes in both title parts and accepts documented examples', async () => {
    const automation = tempDir('perf-title6-')
    const occurrence = performanceWindowKey(T)
    const context = {
      checkoutPath: automation,
      config: CONFIG,
      callerPrompt: `Task marker: ${marker(automation)}.`,
      boundRoot: BOUND_ROOT,
      now: T + 17 * MINUTE,
      runStart: T + 17 * MINUTE,
    }
    expect(
      await executePerformanceWindow({ action: 'claim', runId: 'run-1', attempt: 'a1' }, context),
    ).toMatchObject({ ok: true })
    for (const badTitle of [
      '[Performance][Optimize] Workflows 2026-12-14 - review latency',
      '[Performance][Optimize] Workflows - review latency 2026-12-14',
      '[Performance][Optimize] Workflows v1.2.3 - review latency',
      '[Performance][Optimize] Workflows - review latency v1.2.3',
      '[Performance][Optimize] Workflows 45% - review latency',
      '[Performance][Optimize] Workflows - cut 45% of review latency',
      '[Performance][Optimize] Workflows - review latency 12 minutes',
      '[Performance][Optimize] Workflows - top 2 review latency',
      '[Performance][Optimize] Workflows rank 1 - review latency',
      '[Performance][Optimize] Workflows - review latency rank #2',
      '[Performance][Optimize] Workflows - review latency 12 samples',
    ]) {
      const bad = frozenIntent({
        occurrence,
        runId: 'run-1',
        title: badTitle,
        fingerprint: performanceFingerprint(badTitle),
      })
      expect(
        await executePerformanceWindow(
          { action: 'freeze', runId: 'run-1', attempt: 'a1', intent: bad },
          context,
        ),
      ).toMatchObject({ ok: false, reason: 'intent' })
      expect((await readPerformanceWindowRecords(automation))[0]?.state).toBe('claimed')
    }
    const goodTitle = '[Performance][Optimize] Workflows - eliminate repeated history verification'
    const good = frozenIntent({
      occurrence,
      runId: 'run-1',
      title: goodTitle,
      fingerprint: performanceFingerprint(goodTitle),
    })
    expect(
      await executePerformanceWindow(
        { action: 'freeze', runId: 'run-1', attempt: 'a1', intent: good },
        context,
      ),
    ).toMatchObject({ ok: true, record: { state: 'pending', selection: { title: goodTitle } } })
  })

  it('parses alphanumeric modifiers without swallowing a standalone minimum count', () => {
    const target = { candidateId: 'cand', baselineMs: 10 * MINUTE, targetMs: 5 * MINUTE }
    for (const criterion of [
      'minimum 5 E2E runs',
      'at least 5 p95 measurements',
      'minimum 3 observations and 5 runs',
      'at least 3 observations and no fewer than five runs',
      'no fewer than five independent observations',
      'not less than five runs',
      'minimum: 5 observations',
      'minimum 3 observations and no fewer than five runs',
      'Samples: >= 5',
      'runs: ≥5',
      'at least 3 samples and Samples: >= 5',
      'at least 3 samples and runs: ≥5',
    ]) {
      expect(
        verifyFollowUp(
          { ...target, acceptance: [criterion] },
          { comparable: true, observedMs: 4 * MINUTE, samples: 4 },
        ).status,
      ).toBe('pending')
      expect(
        verifyFollowUp(
          { ...target, acceptance: [criterion] },
          { comparable: true, observedMs: 4 * MINUTE, samples: 5 },
        ).status,
      ).toBe('improved')
    }
  })
})
