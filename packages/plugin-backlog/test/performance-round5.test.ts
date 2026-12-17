import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { parseBacklogConfig } from '../src/host/config.ts'
import type {
  Candidate,
  InvestigationConfirmation,
  PerformanceObservation,
} from '../src/host/performance-contract.ts'
import { SUBSTANTIVE_GAP_MS } from '../src/host/performance-contract.ts'
import { collectPerformanceEvidence } from '../src/host/performance-evidence.ts'
import {
  performanceFingerprint,
  reconcilePerformanceCandidate,
  selectPerformanceFinding,
  verifyFollowUp,
} from '../src/host/performance-publication.ts'
import {
  measurementGapQualifies,
  rankCandidates,
  register,
} from '../src/host/performance-ranking.ts'
import {
  readProjectReviewEvidence,
  readVitestMeasurements,
} from '../src/host/performance-sources.ts'
import {
  executePerformanceWindow,
  performanceWindowKey,
  readPerformanceWindowRecords,
} from '../src/host/performance-window.ts'
import { backlogTaskMarker, registryIdOf } from '../src/host/schedule.ts'
import { BOUND_ROOT, CONFIG, DAY, frozenIntent, MINUTE, T } from './fixtures/performance/index.ts'

const cleanups: Array<() => void> = []
afterEach(() => {
  while (cleanups.length > 0) cleanups.pop()?.()
})
function tempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}
function marker(): string {
  return backlogTaskMarker('performance-tuning', '/automation', registryIdOf(BOUND_ROOT))
}

describe('round5 schedule, window, ranking, and reconciliation regressions', () => {
  it('recovers an empty first new-schedule window and multiple missed periods after a far DTSTART shift', async () => {
    const automation = tempDir('perf-far-')
    const base = {
      checkoutPath: automation,
      callerPrompt: `Task marker: ${backlogTaskMarker('performance-tuning', automation, registryIdOf(BOUND_ROOT))}.`,
      boundRoot: BOUND_ROOT,
    }
    const oldConfig = parseBacklogConfig(
      JSON.stringify({
        jobs: [
          {
            id: 'performance-tuning',
            enabled: true,
            rrule: 'DTSTART:20261201T030000Z\nRRULE:FREQ=DAILY',
          },
        ],
      }),
      automation,
    )
    expect(
      await executePerformanceWindow(
        { action: 'claim', runId: 'r1', attempt: 'a1' },
        { ...base, config: oldConfig, now: T + MINUTE, runStart: T + MINUTE },
      ),
    ).toMatchObject({ ok: true, record: { instant: T } })
    expect(
      await executePerformanceWindow(
        { action: 'complete', runId: 'r1', attempt: 'a1', outcome: 'quiet' },
        { ...base, config: oldConfig, now: T + MINUTE, runStart: T + MINUTE },
      ),
    ).toMatchObject({ ok: true })
    const newConfig = parseBacklogConfig(
      JSON.stringify({
        jobs: [
          {
            id: 'performance-tuning',
            enabled: true,
            rrule: 'DTSTART:20261220T030000Z\nRRULE:FREQ=DAILY',
          },
        ],
      }),
      automation,
    )
    const first = Date.UTC(2026, 11, 20, 3)
    const firstRun = first + MINUTE
    expect(
      await executePerformanceWindow(
        { action: 'recover' },
        { ...base, config: newConfig, now: firstRun, runStart: firstRun },
      ),
    ).toMatchObject({ ok: true, discarded: [] })
    expect(
      await executePerformanceWindow(
        { action: 'claim', runId: 'r2', attempt: 'a2' },
        { ...base, config: newConfig, now: firstRun, runStart: firstRun },
      ),
    ).toMatchObject({ ok: true, record: { instant: first } })
    expect(
      await executePerformanceWindow(
        { action: 'complete', runId: 'r2', attempt: 'a2', outcome: 'quiet' },
        { ...base, config: newConfig, now: firstRun, runStart: firstRun },
      ),
    ).toMatchObject({ ok: true })
    const later = first + 3 * DAY + MINUTE
    expect(
      await executePerformanceWindow(
        { action: 'recover' },
        { ...base, config: newConfig, now: later, runStart: later },
      ),
    ).toMatchObject({ ok: true, discarded: [first + DAY, first + 2 * DAY] })
    expect(
      await executePerformanceWindow(
        { action: 'claim', runId: 'r3', attempt: 'a3' },
        { ...base, config: newConfig, now: later, runStart: later },
      ),
    ).toMatchObject({ ok: true, record: { instant: first + 3 * DAY } })
  })

  it('rejects noncanonical freeze titles carrying a date or missing component/mechanism', async () => {
    const automation = tempDir('perf-title-')
    const context = {
      checkoutPath: automation,
      config: CONFIG,
      callerPrompt: `Task marker: ${backlogTaskMarker('performance-tuning', automation, registryIdOf(BOUND_ROOT))}.`,
      boundRoot: BOUND_ROOT,
      now: T + MINUTE,
      runStart: T + MINUTE,
    }
    expect(
      await executePerformanceWindow({ action: 'claim', runId: 'run-1', attempt: 'a1' }, context),
    ).toMatchObject({ ok: true })
    const occurrence = performanceWindowKey(T)
    for (const badTitle of [
      '[Performance][Optimize] - 2026-12-14',
      '[Performance][Optimize] 2026-12-14 - 2026-12-14',
      '[Performance][Optimize] workflows - ',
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
  })

  it('requires non-blank gap sources/acceptance and applies the materiality floor to ready gaps', () => {
    const gapCandidate = (
      exposureMs: number,
      checked: readonly string[],
      acceptance: readonly string[],
    ): Candidate => ({
      id: 'gap',
      type: 'measurement-gap',
      component: 'workflows',
      lossClass: 'owner-wait',
      mechanism: 'measure review admission',
      claim: 'direct',
      occurrences: 1,
      samples: 1,
      tasks: [],
      sources: ['sessions'],
      impact: {},
      factors: {},
      refs: ['gap:1'],
      gap: {
        id: 'gap',
        exposureMs,
        knownDurationsMs: exposureMs,
        blockedDecision: 'decide admission',
        missingMeasurement: 'admission latency',
        checkedSources: [...checked],
        acceptance: [...acceptance],
      },
    })
    expect(measurementGapQualifies(gapCandidate(SUBSTANTIVE_GAP_MS, [' '], ['ok']).gap!)).toBe(
      false,
    )
    expect(
      measurementGapQualifies(gapCandidate(SUBSTANTIVE_GAP_MS, ['sessions'], [' ']).gap!),
    ).toBe(false)
    for (const exposure of [1, SUBSTANTIVE_GAP_MS - 1]) {
      const entries = register([gapCandidate(exposure, ['sessions'], ['measure one window'])])
      const selected = selectPerformanceFinding({
        ranking: rankCandidates(entries),
        entries,
        reconciliations: [],
      })
      expect(selected.outcome).toBe('quiet')
    }
    const entries = register([
      gapCandidate(SUBSTANTIVE_GAP_MS, ['sessions'], ['measure one window']),
    ])
    expect(
      selectPerformanceFinding({
        ranking: rankCandidates(entries),
        entries,
        reconciliations: [],
      }).outcome,
    ).toBe('measurement-gap')
  })

  it('requires distinguishing mechanism words, token-boundary criteria, and canonical PR conflict suppression', () => {
    const candidate: Candidate = {
      id: 'cand',
      type: 'optimization',
      component: 'workflows',
      lossClass: 'owner-wait',
      mechanism: 'review admission',
      claim: 'direct',
      occurrences: 2,
      samples: 3,
      interval: '7d',
      acceptance: ['samples>=5'],
      tasks: [],
      sources: ['sessions'],
      baseline: { durationMs: 4 * MINUTE, source: 'controlled', attainable: true, samples: 3 },
      impact: { confirmed: { lowerMs: 6 * MINUTE, upperMs: 6 * MINUTE } },
      factors: { Q: { score: 2, evidence: 'q' }, A: { score: 2, evidence: 'a' } },
      coverage: 1,
      refs: ['ref:cand'],
      verification: 'compare next window',
    }
    const wrongMechanism = reconcilePerformanceCandidate(
      { ...candidate, mechanism: 'review latency', interval: undefined, acceptance: undefined },
      {
        issues: [
          {
            number: 1,
            title: '[Performance][Optimize] Workflows - review admission latency',
            author: 'app-bot',
            appAuthor: true,
            state: 'OPEN',
          },
        ],
      },
    )
    expect(wrongMechanism).toMatchObject({ status: 'eligible', action: 'create' })
    const numericConflict = reconcilePerformanceCandidate(candidate, {
      appLogin: 'app-bot',
      issues: [
        {
          number: 2,
          title: '[Performance][Optimize] Workflows - review admission',
          body: 'Interval: 7d. Target: samples>=50',
          author: 'app-bot',
          state: 'OPEN',
        },
      ],
    })
    expect(numericConflict).toMatchObject({ status: 'covered', action: 'none' })
    const prConflict = reconcilePerformanceCandidate(candidate, {
      pullRequests: [
        {
          number: 3,
          title: '[Performance][Optimize] Workflows - review admission',
          body: 'Interval: 30d. Target: samples>=5',
          association: 'certain',
        },
      ],
    })
    expect(prConflict).toMatchObject({ status: 'covered', action: 'none' })
    const prBodyMatch = reconcilePerformanceCandidate(candidate, {
      pullRequests: [
        {
          number: 4,
          title: '[Performance][Optimize] Workflows - review admission',
          body: 'Interval: 7d. Target: samples>=5',
          association: 'certain',
        },
      ],
    })
    expect(prBodyMatch).toMatchObject({ status: 'covered', action: 'none' })
  })

  it('checks full PR/private coverage before partial changes and suppresses a remainder covered by a foreign issue', () => {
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
      acceptance: ['admission below 2 minutes'],
      tasks: [],
      sources: ['sessions'],
      baseline: { durationMs: 4 * MINUTE, source: 'controlled', attainable: true, samples: 3 },
      impact: { confirmed: { lowerMs: 6 * MINUTE, upperMs: 6 * MINUTE } },
      factors: { Q: { score: 2, evidence: 'q' }, A: { score: 2, evidence: 'a' } },
      coverage: 1,
      refs: ['ref:cand'],
      verification: 'compare next window',
    }
    const partial = {
      name: 'partial-change',
      type: 'optimization' as const,
      component: 'workflows',
      mechanism: 'admission wait',
      interval: '7d',
      acceptance: ['admission below 2 minutes'],
      coverage: 'partial' as const,
      remainder: {
        mechanism: 'queue scheduling wait',
        acceptance: ['queue wait below 1 minute'],
        verified: true,
      },
    }
    const fullPull = {
      number: 1,
      title: '[Performance][Optimize] Workflows - admission wait',
      type: 'optimization' as const,
      component: 'workflows',
      mechanism: 'admission wait',
      interval: '7d',
      acceptance: ['admission below 2 minutes'],
      association: 'certain' as const,
    }
    const fullPrivate = {
      id: 'private-full',
      type: 'optimization' as const,
      component: 'workflows',
      mechanism: 'admission wait',
      interval: '7d',
      acceptance: ['admission below 2 minutes'],
      coverage: 'full' as const,
    }
    for (const existing of [
      { activeChanges: [partial], pullRequests: [fullPull] },
      { pullRequests: [fullPull], activeChanges: [partial] },
      { activeChanges: [partial], privateRecords: [fullPrivate] },
      { privateRecords: [fullPrivate], activeChanges: [partial] },
    ]) {
      expect(reconcilePerformanceCandidate(candidate, existing)).toMatchObject({
        status: 'covered',
        action: 'none',
        coverage: 'full',
      })
    }
    const remainderWithForeign = reconcilePerformanceCandidate(candidate, {
      activeChanges: [partial],
      issues: [
        {
          number: 9,
          title: 'Queue scheduling wait investigation',
          body: 'queue scheduling wait in workflows, queue wait below 1 minute',
          author: 'owner',
          appAuthor: false,
          state: 'OPEN',
          interval: '7d',
          acceptance: ['queue wait below 1 minute'],
        },
      ],
    })
    expect(remainderWithForeign).toMatchObject({
      status: 'foreign-equivalent',
      action: 'none',
    })
  })

  it('measures exposure by measured duration sum for confirmation gaps and keeps <5min gaps private', async () => {
    const baseDeps = {
      boundRoot: BOUND_ROOT,
      automationCheckout: '/automation',
      config: CONFIG,
      callerPrompt: `Task marker: ${marker()}.`,
      now: T + 17 * MINUTE,
      records: [],
      isDirectory: () => true,
    }
    const raw = (durations: readonly number[]): PerformanceObservation[] =>
      durations.map((duration, index) => ({
        id: 'workflows:phase:review',
        component: 'workflows',
        lossClass: 'workflow-phase',
        mechanism: 'review',
        source: 'workflows',
        unit: 'ms',
        durations: [duration],
        runId: `run-${String(index)}`,
        occurrences: 1,
      }))
    const gapConfirmation: InvestigationConfirmation = {
      candidateId: 'workflows:phase:review',
      gap: {
        id: 'gap',
        exposureMs: 0,
        blockedDecision: 'decide review latency target',
        missingMeasurement: 'review admission baseline',
        checkedSources: ['workflows', 'performance_evidence'],
        acceptance: ['record an attainable baseline in the next comparable window'],
      },
    }
    const below = await collectPerformanceEvidence(
      { window: 'previous' },
      {
        ...baseDeps,
        sources: [
          {
            name: 'sessions' as const,
            required: true,
            read: () =>
              Promise.resolve({ ok: true as const, observations: raw([1000, 120000, 121000]) }),
          },
        ],
        confirmations: [gapConfirmation],
      },
    )
    expect(below.ok).toBe(true)
    if (!below.ok) return
    expect(below.candidates[0]?.gap?.exposureMs).toBe(242000)
    expect(
      selectPerformanceFinding({
        ranking: rankCandidates(register(below.candidates)),
        entries: register(below.candidates),
        reconciliations: [],
      }).outcome,
    ).toBe('quiet')

    const rawNoD8 = await collectPerformanceEvidence(
      { window: 'previous' },
      {
        ...baseDeps,
        sources: [
          {
            name: 'sessions' as const,
            required: true,
            read: () => Promise.resolve({ ok: true as const, observations: raw([300000]) }),
          },
        ],
      },
    )
    expect(rawNoD8.ok).toBe(true)
    if (rawNoD8.ok) {
      expect(rawNoD8.candidates[0]?.gap).toBeUndefined()
      expect(rawNoD8.mode).toBe('insufficient')
    }
  })

  it('builds confirmed and estimated verified optimizations from confirmations without a prebuilt candidate', async () => {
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
    for (const basis of ['confirmed', 'estimated'] as const) {
      const confirmation: InvestigationConfirmation = {
        candidateId: 'workflows:phase:read',
        baseline: { durationMs: 6 * MINUTE, source: 'controlled', attainable: true, samples: 3 },
        ownerWaits: [
          {
            from: T - DAY - 12 * MINUTE,
            to: T - DAY,
            recoverableMs: 4 * MINUTE,
            basis,
            taskId: 'task-1',
          },
        ],
        taskGraphs: [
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
            ],
          },
        ],
        factors: {
          Q: { score: 2, evidence: 'controlled coverage 1 with 3 samples' },
          A: { score: 2, evidence: 'isolated mechanism evidence ref:a' },
        },
        verification: 'compare review duration in the next comparable window',
        coverage: 1,
        tasks: ['task-1'],
      }
      const result = await collectPerformanceEvidence(
        { window: 'previous' },
        {
          boundRoot: BOUND_ROOT,
          automationCheckout: '/automation',
          config: CONFIG,
          callerPrompt: `Task marker: ${marker()}.`,
          now: T + 17 * MINUTE,
          records: [],
          sources: [
            {
              name: 'sessions' as const,
              required: true,
              read: () => Promise.resolve({ ok: true as const, observations }),
            },
          ],
          confirmations: [confirmation],
          isDirectory: () => true,
        },
      )
      expect(result.ok).toBe(true)
      if (!result.ok) continue
      expect(result.mode).toBe(basis)
      expect(result.candidates[0]).toMatchObject({
        id: 'workflows:phase:read',
        level: 'verified',
        gate: [],
        sources: ['workflows'],
      })
      const entries = register(result.candidates)
      expect(
        selectPerformanceFinding({
          ranking: rankCandidates(entries),
          entries,
          reconciliations: [],
        }).outcome,
      ).toBe('optimization')
    }
  })

  it('matches repeat review records by runId and leaves a missing final phase duration unknown', async () => {
    const project = tempDir('perf-repeat-review-')
    mkdirSync(join(project, '.dsh', 'workflows', 'records', 'task-review', 'change'), {
      recursive: true,
    })
    mkdirSync(join(project, '.dsh', 'workflows', 'runs'), { recursive: true })
    const base = { definition: 'task-review', change: 'change', phase: 'task' }
    writeFileSync(
      join(project, '.dsh', 'workflows', 'records', 'task-review', 'change', 'a.json'),
      JSON.stringify({
        ...base,
        runId: 'run-a',
        time: new Date(T - 20 * MINUTE).toISOString(),
        settledAt: new Date(T - 10 * MINUTE).toISOString(),
      }),
    )
    writeFileSync(
      join(project, '.dsh', 'workflows', 'records', 'task-review', 'change', 'b.json'),
      JSON.stringify({
        ...base,
        runId: 'run-b',
        time: new Date(T - 8 * MINUTE).toISOString(),
        settledAt: new Date(T - 3 * MINUTE).toISOString(),
      }),
    )
    writeFileSync(
      join(project, '.dsh', 'workflows', 'runs', 'run-a.json'),
      JSON.stringify({
        id: 'run-a',
        definition: { id: 'task-review' },
        context: { name: 'change' },
        steps: [{ phases: { requestedAt: T - 20 * MINUTE, settledAt: T - 5 * MINUTE } }],
      }),
    )
    writeFileSync(
      join(project, '.dsh', 'workflows', 'runs', 'run-b.json'),
      JSON.stringify({
        id: 'run-b',
        definition: { id: 'task-review' },
        context: { name: 'change' },
        steps: [{ phases: { requestedAt: T - 8 * MINUTE, verdictAt: T - 3 * MINUTE } }],
      }),
    )
    const evidence = await readProjectReviewEvidence({
      root: project,
      from: T - DAY,
      to: T,
      exclude: [],
    })
    expect(evidence.records).toHaveLength(2)
    expect(evidence.records[0]).toMatchObject({ completedAt: T - 5 * MINUTE, runId: 'run-a' })
    expect(evidence.records[1]?.completedAt).toBeUndefined()
  })

  it('applies Vitest session exclusions and reports unverifiable report origin', async () => {
    const project = tempDir('perf-vitest-origin-')
    mkdirSync(join(project, '.vitest', 'json'), { recursive: true })
    const report = (extra: Record<string, unknown>) =>
      writeFileSync(
        join(project, '.vitest', 'json', 'output.json'),
        JSON.stringify({
          startTime: T - 10 * MINUTE,
          testResults: [{ name: 'a.test.ts', startTime: T - 10 * MINUTE, endTime: T - 5 * MINUTE }],
          ...extra,
        }),
      )
    const query = { root: project, from: T - DAY, to: T, exclude: ['research-1'] }
    report({ sessionId: 'research-1' })
    expect(await readVitestMeasurements(query)).toMatchObject({ records: [] })
    report({})
    const unknown = await readVitestMeasurements(query)
    expect(unknown).toMatchObject({ records: [] })
    if (unknown !== undefined && !Array.isArray(unknown) && 'limitations' in unknown) {
      expect(unknown.limitations?.[0]).toContain('no verifiable session origin')
    }
    report({ sessionId: 'ordinary-run' })
    const ordinary = await readVitestMeasurements({ ...query, exclude: [] })
    expect(ordinary).toMatchObject({
      records: [{ id: 'tests:vitest', durations: [5 * MINUTE], occurrences: 1 }],
    })
  })

  it('parses sentence word minima and takes the maximum across all criteria', () => {
    const target = {
      candidateId: 'cand',
      baselineMs: 10 * MINUTE,
      targetMs: 5 * MINUTE,
    }
    for (const criterion of [
      'Collect five samples or more',
      'Confirm five independent observations or more',
      'minimum 3 observations and 5 runs or more',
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
