import type { ToolRunContext } from '@deepseek-ai/dsh-tools'
import { describe, expect, it } from 'vitest'
import type { BacklogConfig } from '../src/host/config.ts'
import {
  buildPerformanceEvidenceTool,
  collectPerformanceEvidence,
  criticalPathMs,
  type EngineeringTask,
  type EvidenceQuery,
  type OwnerWait,
  ownerImpactRange,
  type PerformanceEvidenceDeps,
  type PerformanceObservation,
  type PerformanceSource,
  percentilesOf,
  resolveWindowInstant,
  resourceSavings,
  reviewCompletionObservation,
  taskRecoverableMs,
  unionDuration,
  windowBounds,
} from '../src/host/performance-evidence.ts'
import { backlogTaskMarker, registryIdOf } from '../src/host/schedule.ts'
import {
  MINUTE as FIXTURE_MINUTE,
  T as FIXTURE_T,
  frozenIntent,
  performanceCandidate,
  performanceGap,
  performanceObservation,
  windowRecord,
} from './fixtures/performance/index.ts'

const MINUTE = 60_000
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR
const T = Date.UTC(2026, 11, 14, 3)
const RECURRENCE = { first: Date.UTC(2026, 0, 1, 3), intervalMs: DAY }

const CONFIG: BacklogConfig = {
  tracker: 'github',
  checkoutPath: '/automation',
  app: { appId: '1', installationId: '2', privateKeySecret: 'secret' },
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
      id: 'performance-tuning',
      kind: 'discovery',
      skill: 'backlog-performance-tuning',
      enabled: true,
      rrule: 'DTSTART:20260101T030000Z\nRRULE:FREQ=DAILY',
      cap: 1,
    },
  ],
}

function marker(): string {
  return backlogTaskMarker('performance-tuning', '/automation', registryIdOf('/main'))
}

function sessionSource(
  observations: readonly PerformanceObservation[] = [],
  sink?: EvidenceQuery[],
): PerformanceSource {
  return {
    name: 'sessions',
    required: true,
    read: (query) => {
      sink?.push(query)
      return Promise.resolve({ ok: true, observations })
    },
  }
}

function deps(overrides: Partial<PerformanceEvidenceDeps> = {}): PerformanceEvidenceDeps {
  return {
    boundRoot: '/main',
    automationCheckout: '/automation',
    config: CONFIG,
    callerPrompt: `Task marker: ${marker()}.`,
    now: T + 17 * MINUTE,
    records: [],
    sources: [sessionSource()],
    isDirectory: () => true,
    ...overrides,
  }
}

function observation(overrides: Partial<PerformanceObservation> = {}): PerformanceObservation {
  return {
    id: 'candidate-1',
    component: 'workflows',
    lossClass: 'owner-wait',
    mechanism: 'review-admission',
    source: 'sessions',
    durations: [10 * MINUTE, 12 * MINUTE, 14 * MINUTE],
    samples: 3,
    ownerWaits: [
      {
        from: T - 12 * MINUTE,
        to: T,
        recoverableMs: 2 * MINUTE,
        basis: 'confirmed',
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
            candidateId: 'candidate-1',
            baselineMs: 6 * MINUTE,
          },
        ],
      },
    ],
    baseline: { durationMs: 8 * MINUTE, source: 'controlled' },
    factors: {
      Q: { score: 3, evidence: 'controlled measurement' },
      A: { score: 3, evidence: 'isolated mechanism' },
      S: { score: 2, evidence: 'two windows' },
      G: { score: 1, evidence: 'small growth' },
      E: { score: 1, evidence: 'local change' },
      R: { score: 1, evidence: 'isolated behavior' },
      F: { score: 1, evidence: 'ready measurement' },
    },
    coverage: 1,
    refs: ['sessions:episode-1'],
    verification: 'compare the next comparable window',
    ...overrides,
  }
}

function configWith(enabled: boolean): BacklogConfig {
  return {
    ...CONFIG,
    jobs: CONFIG.jobs.map((job) => ({ ...job, enabled })),
  }
}

describe('window instant derivation', () => {
  it('keeps a late delivery at its scheduled instant', () => {
    const late = resolveWindowInstant({
      runStart: T + 17 * MINUTE,
      recurrence: RECURRENCE,
      records: [],
    })
    expect(late).toEqual({ status: 'first', instant: T })
    expect(windowBounds(late.instant, 'current')).toEqual({ from: T - DAY, to: T })
    expect(windowBounds(T, 'previous')).toEqual({ from: T - 2 * DAY, to: T - DAY })
    expect(windowBounds(T, 'recent')).toEqual({ from: T - 7 * DAY, to: T })
    expect(windowBounds(T, 'historical')).toEqual({ from: T - 30 * DAY, to: T })
  })

  it('resumes an unfinished window before considering a later recurrence', () => {
    const resumed = resolveWindowInstant({
      runStart: T + 6 * HOUR,
      recurrence: RECURRENCE,
      records: [{ instant: T, state: 'claimed' }],
    })
    expect(resumed).toMatchObject({ status: 'resume', instant: T })
    const pending = resolveWindowInstant({
      runStart: T + 6 * HOUR,
      recurrence: RECURRENCE,
      records: [{ instant: T, state: 'pending', outcome: 'pending' }],
    })
    expect(pending.status).toBe('resume')
  })

  it('reports a replay of the completed window', () => {
    const replay = resolveWindowInstant({
      runStart: T + 6 * HOUR,
      recurrence: RECURRENCE,
      records: [{ instant: T, state: 'published', outcome: 'published' }],
    })
    expect(replay).toMatchObject({ status: 'replay', instant: T })
    expect(replay.record?.outcome).toBe('published')
  })

  it('stops on an ambiguous missed period and continues on the next one', () => {
    const ambiguous = resolveWindowInstant({
      runStart: T + MINUTE,
      recurrence: RECURRENCE,
      records: [{ instant: T - 2 * DAY, state: 'published' }],
    })
    expect(ambiguous.status).toBe('ambiguous')
    expect(ambiguous.remedy).toContain('backlog_admin')
    expect(ambiguous.remedy).toContain('recover')
    const next = resolveWindowInstant({
      runStart: T + MINUTE,
      recurrence: RECURRENCE,
      records: [{ instant: T - DAY, state: 'quiet' }],
    })
    expect(next).toMatchObject({ status: 'next', instant: T })
  })

  it('advances the recurrence cursor across discarded recovery marks', () => {
    const recovered = resolveWindowInstant({
      runStart: T + MINUTE,
      recurrence: RECURRENCE,
      records: [
        { instant: T - 3 * DAY, state: 'published', outcome: 'published' },
        { instant: T - 2 * DAY, state: 'discarded' },
        { instant: T - DAY, state: 'discarded' },
      ],
    })
    expect(recovered).toMatchObject({ status: 'next', instant: T })
    // A discard mark is never resumed as an unfinished window.
    const onlyDiscarded = resolveWindowInstant({
      runStart: T + MINUTE,
      recurrence: RECURRENCE,
      records: [
        { instant: T - 2 * DAY, state: 'published', outcome: 'published' },
        { instant: T - DAY, state: 'discarded' },
      ],
    })
    expect(onlyDiscarded).toMatchObject({ status: 'next', instant: T })
  })
})

describe('frozen shared contracts', () => {
  it('re-exports the contract vocabulary from the evidence boundary', async () => {
    const evidence = await import('../src/host/performance-contract.ts')
    const reexport = await import('../src/host/performance-evidence.ts')
    expect(reexport.PERFORMANCE_JOB).toBe(evidence.PERFORMANCE_JOB)
    expect(reexport.PERFORMANCE_LABEL).toBe('performance-optimization')
    expect(reexport.WINDOW_LABELS).toBe(evidence.WINDOW_LABELS)
    expect(reexport.WINDOW_ACTIONS).toEqual(['claim', 'freeze', 'complete', 'recover', 'read'])
    expect(reexport.SOURCE_NAMES).toEqual([
      'sessions',
      'workflows',
      'reviews',
      'builds',
      'tests',
      'ci',
      'interactions',
    ])
    expect(FIXTURE_MINUTE).toBe(MINUTE)
    expect(FIXTURE_T).toBe(T)
    expect(frozenIntent().window.label).toBe('current')
    expect(
      windowRecord({ instant: T, state: 'pending', selection: frozenIntent() }).selection?.intent,
    ).toBe('create')
    expect(performanceObservation().id).toBe('candidate-1')
    expect(performanceCandidate({ id: 'c1' }).id).toBe('c1')
    expect(performanceGap().id).toBe('gap-1')
  })
})

describe('performance evidence tool contract', () => {
  it('refuses an unsupported window before reading anything', async () => {
    const result = await collectPerformanceEvidence({ window: 'monthly' }, deps())
    expect(result).toMatchObject({ ok: false, reason: 'unsupported-window' })
  })

  it('refuses an unbound caller with one remedy', async () => {
    const result = await collectPerformanceEvidence(
      {},
      deps({ callerPrompt: 'An ordinary session asks for evidence.' }),
    )
    expect(result).toMatchObject({ ok: false, reason: 'caller' })
    if (!result.ok) expect(result.remedy).toMatch(/scheduled performance-tuning session/u)
  })

  it('refuses a disabled job even with a valid caller', async () => {
    const result = await collectPerformanceEvidence({}, deps({ config: configWith(false) }))
    expect(result).toMatchObject({ ok: false, reason: 'disabled' })
  })

  it('refuses a missing root and an unrelated root', async () => {
    const missing = await collectPerformanceEvidence({}, deps({ isDirectory: () => false }))
    expect(missing).toMatchObject({ ok: false, reason: 'unreadable-root' })
    const unrelated = await collectPerformanceEvidence({ root: '/other' }, deps())
    expect(unrelated).toMatchObject({ ok: false, reason: 'unrelated-root' })
  })

  it('fails on a failed required source with its remedy and no partial bundle', async () => {
    const failed: PerformanceSource = {
      name: 'sessions',
      required: true,
      read: () =>
        Promise.resolve({
          ok: false,
          reason: 'project sessions unavailable',
          remedy: 'Restore the project session store',
        }),
    }
    const result = await collectPerformanceEvidence({}, deps({ sources: [failed] }))
    expect(result).toEqual({
      ok: false,
      reason: 'required-source',
      remedy: 'Restore the project session store',
    })
  })

  it('derives the window from the journal and passes exclusions to the source', async () => {
    const queries: EvidenceQuery[] = []
    const result = await collectPerformanceEvidence(
      { window: 'previous', exclude: ['extra-session'] },
      deps({
        sources: [sessionSource([], queries)],
        callerSessionId: 'caller-session',
        researchExclusions: ['research-session'],
      }),
    )
    expect(result.ok).toBe(true)
    expect(queries).toHaveLength(1)
    expect(queries[0]).toMatchObject({
      root: '/main',
      from: T - 2 * DAY,
      to: T - DAY,
      exclude: ['extra-session', 'research-session', 'caller-session'],
    })
  })
})

describe('bounded evidence bundle', () => {
  it('combines the measured impacts and reports an absent optional source as unknown', async () => {
    const queries: EvidenceQuery[] = []
    const result = await collectPerformanceEvidence(
      { window: 'current' },
      deps({ sources: [sessionSource([observation()], queries)] }),
    )
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.window).toEqual({ from: T - DAY, to: T, label: 'current' })
    expect(result.occurrence).toEqual({ instant: T, status: 'first' })
    expect(result.mode).toBe('confirmed')
    const candidate = result.candidates[0]
    expect(candidate).toBeDefined()
    expect(candidate?.percentiles).toEqual({
      p50: 12 * MINUTE,
      p90: 14 * MINUTE,
      p95: 14 * MINUTE,
    })
    expect(candidate?.level).toBe('verified')
    expect(candidate?.baseline?.source).toBe('controlled')
    expect(candidate?.measuredExcessMs).toBe(4 * MINUTE)
    expect(candidate?.impact?.confirmed).toEqual({ lowerMs: 2 * MINUTE, upperMs: 2 * MINUTE })
    expect(candidate?.impact?.engineeringMs).toBe(6 * MINUTE)
    expect(result.sources.find((source) => source.source === 'ci')?.status).toBe('unavailable')
    expect(result.missing.some((entry) => entry.area === 'ci')).toBe(true)
    expect(result.coverage.find((entry) => entry.area === 'sessions')?.covered).toBe(true)
  })

  it('reports a missing sample instead of inventing a percentile', async () => {
    const result = await collectPerformanceEvidence(
      {},
      deps({ sources: [sessionSource([observation({ durations: [], samples: 1 })])] }),
    )
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.candidates[0]?.percentiles).toBeUndefined()
    expect(result.missing.some((entry) => entry.area === 'percentiles:candidate-1')).toBe(true)
  })

  it('expresses the three impacts per day over a multi-day window', async () => {
    const result = await collectPerformanceEvidence(
      { window: 'recent' },
      deps({ sources: [sessionSource([observation()])] }),
    )
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.window.from).toBe(T - 7 * DAY)
    const candidate = result.candidates[0]
    expect(candidate?.impact?.confirmed?.lowerMs).toBeCloseTo((2 * MINUTE) / 7)
    expect(candidate?.impact?.engineeringMs).toBeCloseTo((6 * MINUTE) / 7)
  })

  it('caps the bundle and reports the omitted candidates', async () => {
    const result = await collectPerformanceEvidence(
      {},
      deps({ maxBytes: 10, sources: [sessionSource([observation()])] }),
    )
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.candidates).toEqual([])
    expect(result.omitted).toEqual({ candidates: 1 })
    expect(result.missing.some((entry) => entry.area === 'candidate-bundle')).toBe(true)
  })

  it('reports the stored replay window without shifting it', async () => {
    const result = await collectPerformanceEvidence(
      {},
      deps({ now: T + 6 * HOUR, records: [{ instant: T, state: 'published' }] }),
    )
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.occurrence).toEqual({ instant: T, status: 'replay' })
    expect(result.window.to).toBe(T)
  })
})

describe('source adapters', () => {
  it('uses review completion, not publication, as the measured duration', () => {
    const published = reviewCompletionObservation({
      id: 'review-1',
      component: 'workflows',
      mechanism: 'review-admission',
      requestedAt: 0,
      publishedAt: 5 * MINUTE,
    })
    expect(published.durations).toEqual([])
    expect(published.coverage).toBe(0)
    expect(published.refs).toContain('reviews:published')
    expect(published.refs).not.toContain('reviews:completed')
    const completed = reviewCompletionObservation({
      id: 'review-1',
      component: 'workflows',
      mechanism: 'review-admission',
      requestedAt: 0,
      publishedAt: 5 * MINUTE,
      completedAt: 12 * MINUTE,
    })
    expect(completed.durations).toEqual([12 * MINUTE])
    expect(completed.coverage).toBe(1)
  })
})

describe('critical-path counterfactual', () => {
  const review = (durationMs: number, baselineMs: number): EngineeringTask => ({
    id: 'task',
    operations: [{ id: 'review', durationMs, dependsOn: [], candidateId: 'candidate', baselineMs }],
  })

  it('recovers only the critical-path reduction beside a parallel test run', () => {
    const task: EngineeringTask = {
      id: 'task',
      operations: [
        {
          id: 'review',
          durationMs: 12 * MINUTE,
          dependsOn: [],
          candidateId: 'candidate',
          baselineMs: 6 * MINUTE,
        },
        { id: 'tests', durationMs: 10 * MINUTE, dependsOn: [] },
      ],
    }
    expect(criticalPathMs(task)).toBe(12 * MINUTE)
    expect(taskRecoverableMs(task, 'candidate')).toEqual({
      supported: true,
      recoverableMs: 2 * MINUTE,
    })
  })

  it('recovers nothing when the optimized step is not on the critical path', () => {
    const task: EngineeringTask = {
      id: 'task',
      operations: [
        {
          id: 'build',
          durationMs: 4 * MINUTE,
          dependsOn: [],
          candidateId: 'candidate',
          baselineMs: 2 * MINUTE,
        },
        { id: 'review', durationMs: 12 * MINUTE, dependsOn: [] },
      ],
    }
    expect(taskRecoverableMs(task, 'candidate').recoverableMs).toBe(0)
  })

  it('advances a dependent start by the recovered prerequisite time', () => {
    const task: EngineeringTask = {
      id: 'task',
      operations: [
        {
          id: 'prepare',
          durationMs: 5 * MINUTE,
          dependsOn: [],
          candidateId: 'candidate',
          baselineMs: 0,
        },
        { id: 'dependent', durationMs: 10 * MINUTE, dependsOn: ['prepare'] },
      ],
    }
    expect(criticalPathMs(task)).toBe(15 * MINUTE)
    expect(taskRecoverableMs(task, 'candidate').recoverableMs).toBe(5 * MINUTE)
  })

  it('claims no saving from an unsupported dependency or baseline', () => {
    const missingDependency: EngineeringTask = {
      id: 'task',
      operations: [
        {
          id: 'review',
          durationMs: 12 * MINUTE,
          dependsOn: ['unknown-step'],
          candidateId: 'candidate',
          baselineMs: 6 * MINUTE,
        },
      ],
    }
    expect(criticalPathMs(missingDependency)).toBeUndefined()
    expect(taskRecoverableMs(missingDependency, 'candidate')).toEqual({
      supported: false,
      reason: 'dependency-graph-unsupported',
    })
    const unsupportedBaseline = review(12 * MINUTE, 20 * MINUTE)
    expect(taskRecoverableMs(unsupportedBaseline, 'candidate').reason).toBe(
      'baseline-not-attainable',
    )
  })
})

describe('separate impacts', () => {
  it('keeps owner minutes and engineering task-minutes independent for ten tasks', () => {
    const tasks: EngineeringTask[] = Array.from({ length: 10 }, (_, index) => ({
      id: `task-${String(index)}`,
      operations: [
        {
          id: `op-${String(index)}`,
          durationMs: 30 * MINUTE,
          dependsOn: [],
          candidateId: 'candidate',
          baselineMs: 20 * MINUTE,
        },
      ],
    }))
    const engineering = tasks.reduce(
      (total, task) => total + (taskRecoverableMs(task, 'candidate').recoverableMs ?? 0),
      0,
    )
    expect(engineering).toBe(100 * MINUTE)
    const waits: OwnerWait[] = Array.from({ length: 10 }, () => ({
      from: 0,
      to: 30 * MINUTE,
      recoverableMs: 10 * MINUTE,
      basis: 'confirmed',
    }))
    expect(ownerImpactRange(waits)).toEqual({ lowerMs: 10 * MINUTE, upperMs: 10 * MINUTE })
  })

  it('merges partially overlapping owner waits and counts observed work once', () => {
    const waits: OwnerWait[] = [
      { from: 0, to: 20 * MINUTE, recoverableMs: 0, basis: 'confirmed' },
      { from: 10 * MINUTE, to: 30 * MINUTE, recoverableMs: 0, basis: 'confirmed' },
    ]
    expect(unionDuration(waits)).toBe(30 * MINUTE)
    expect(ownerImpactRange(waits)).toEqual({ lowerMs: 0, upperMs: 0 })
    const tasks: EngineeringTask[] = [0, 1].map((index) => ({
      id: `task-${String(index)}`,
      operations: [
        {
          id: `op-${String(index)}`,
          durationMs: 20 * MINUTE,
          dependsOn: [],
          candidateId: 'candidate',
          baselineMs: 20 * MINUTE,
        },
      ],
    }))
    expect(tasks.map((task) => criticalPathMs(task))).toEqual([20 * MINUTE, 20 * MINUTE])
    expect(
      tasks.reduce(
        (total, task) => total + (taskRecoverableMs(task, 'candidate').recoverableMs ?? 0),
        0,
      ),
    ).toBe(0)
  })

  it('keeps confirmed and estimated owner savings apart and excludes owner decisions', () => {
    expect(
      ownerImpactRange([
        { from: 0, to: 10 * MINUTE, recoverableMs: 2 * MINUTE, basis: 'confirmed' },
      ]),
    ).toEqual({ lowerMs: 2 * MINUTE, upperMs: 2 * MINUTE })
    expect(
      ownerImpactRange([
        { from: 0, to: 20 * MINUTE, recoverableMs: 4 * MINUTE, basis: 'estimated' },
      ]),
    ).toEqual({ lowerMs: 4 * MINUTE, upperMs: 4 * MINUTE })
    expect(
      ownerImpactRange([
        {
          from: 0,
          to: 20 * MINUTE,
          recoverableMs: 4 * MINUTE,
          basis: 'confirmed',
          ownerDecision: true,
        },
      ]),
    ).toBeUndefined()
  })

  it('reports an increased measured resource as a negative saving', () => {
    expect(resourceSavings([{ unit: 'cpu-seconds', observed: 100, optimized: 120 }])).toEqual([
      { unit: 'cpu-seconds', saving: -20 },
    ])
  })

  it('reports supported percentiles without a fabricated zero', () => {
    expect(percentilesOf([10, 12, 14])).toEqual({ p50: 12, p90: 14, p95: 14 })
    expect(percentilesOf([])).toBeUndefined()
  })
})

describe('review regressions', () => {
  function verifiedObservation(
    overrides: Partial<PerformanceObservation> = {},
  ): PerformanceObservation {
    return observation({
      occurrences: 1,
      samples: 1,
      runId: 'run-1',
      ...overrides,
    })
  }

  it('uses seven-day independent samples while keeping current frequency and impact', async () => {
    const source: PerformanceSource = {
      name: 'sessions',
      required: true,
      read: (query) => {
        if (query.from === T - DAY) {
          return Promise.resolve({ ok: true, observations: [verifiedObservation()] })
        }
        if (query.from === T - 7 * DAY) {
          return Promise.resolve({
            ok: true,
            observations: [1, 2, 3].map((index) =>
              verifiedObservation({ runId: `run-${String(index)}` }),
            ),
          })
        }
        return Promise.resolve({ ok: false, reason: 'unexpected window' })
      },
    }
    const result = await collectPerformanceEvidence(
      { window: 'current' },
      deps({ sources: [source] }),
    )
    expect(result.ok).toBe(true)
    if (!result.ok) return
    const candidate = result.candidates[0]
    expect(candidate?.samples).toBe(3)
    expect(candidate?.occurrences).toBe(1)
    expect(candidate?.impact?.confirmed).toEqual({ lowerMs: 2 * MINUTE, upperMs: 2 * MINUTE })
    expect(candidate?.level).toBe('verified')
  })

  it('deduplicates repeated records of one run and one task graph', async () => {
    const repeated = verifiedObservation({ occurrences: 1 })
    const result = await collectPerformanceEvidence(
      { window: 'previous' },
      deps({ sources: [sessionSource([repeated, repeated, repeated])] }),
    )
    expect(result.ok).toBe(true)
    if (!result.ok) return
    const candidate = result.candidates[0]
    expect(candidate?.occurrences).toBe(3)
    expect(candidate?.samples).toBe(1)
    expect(candidate?.impact?.engineeringMs).toBe(6 * MINUTE)
  })

  it('includes a computed negative resource saving in the candidate register', async () => {
    const result = await collectPerformanceEvidence(
      { window: 'previous' },
      deps({
        sources: [
          sessionSource([
            verifiedObservation({
              resources: [{ unit: 'cpu-seconds', observed: 100, optimized: 120 }],
            }),
          ]),
        ],
      }),
    )
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.candidates[0]?.impact?.resources).toEqual([
      { unit: 'cpu-seconds', observed: 100, optimized: 120, saving: -20 },
    ])
  })

  it('keeps conflicting owner ranges unknown independent of input order', async () => {
    const ranges = [
      [1, 1],
      [2, 2],
      [3, 3],
    ] as const
    const make = (order: readonly (readonly [number, number])[]) =>
      order.map(([minutes]) =>
        verifiedObservation({
          ownerImpact: {
            confirmed: { lowerMs: minutes * MINUTE, upperMs: minutes * MINUTE },
          },
        }),
      )
    const forward = await collectPerformanceEvidence(
      { window: 'previous' },
      deps({ sources: [sessionSource(make(ranges))] }),
    )
    const reverse = await collectPerformanceEvidence(
      { window: 'previous' },
      deps({ sources: [sessionSource(make([...ranges].reverse()))] }),
    )
    expect(forward.ok && reverse.ok).toBe(true)
    if (!forward.ok || !reverse.ok) return
    for (const result of [forward, reverse]) {
      const candidate = result.candidates[0]
      expect(candidate?.impact?.confirmed).toBeUndefined()
      expect(candidate?.impact?.unknown).toContain('owner-impact-conflict:confirmed')
      expect(candidate?.level).not.toBe('verified')
    }
    expect(forward.candidates[0]?.impact?.unknown).toEqual(reverse.candidates[0]?.impact?.unknown)
  })

  it('ties baseline samples and claim kind to the selected baseline independent of record order', async () => {
    const controlled = verifiedObservation({
      claim: 'comparative',
      samples: 10,
      baseline: { durationMs: 8 * MINUTE, source: 'controlled', samples: 6 },
      baselineSamples: 6,
    })
    const historical = verifiedObservation({
      claim: 'direct',
      samples: 10,
      baseline: { durationMs: 5 * MINUTE, source: 'historical', samples: 20 },
      baselineSamples: 20,
    })
    const results = []
    for (const order of [
      [controlled, historical],
      [historical, controlled],
    ]) {
      results.push(
        await collectPerformanceEvidence(
          { window: 'previous' },
          deps({ sources: [sessionSource(order)] }),
        ),
      )
    }
    const candidates = results.map((result) => (result.ok ? result.candidates[0] : undefined))
    for (const candidate of candidates) {
      expect(candidate?.baseline?.source).toBe('controlled')
      expect(candidate?.baselineSamples).toBe(6)
      expect(candidate?.claim).toBe('comparative')
      expect(candidate?.gate).toContain('insufficient-baseline-samples')
    }
    expect(candidates[0]).toEqual(candidates[1])
  })

  it('clips owner-wait recoverable parts to the half-open window before merging', async () => {
    const result = await collectPerformanceEvidence(
      { window: 'current' },
      deps({
        sources: [
          sessionSource([
            verifiedObservation({
              ownerWaits: [
                {
                  from: T - 5 * MINUTE,
                  to: T + 5 * MINUTE,
                  recoverableMs: 5 * MINUTE,
                  basis: 'confirmed',
                  taskId: 'task-1',
                },
              ],
            }),
          ]),
        ],
      }),
    )
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.candidates[0]?.impact?.confirmed).toEqual({ lowerMs: 0, upperMs: 0 })
  })

  it('returns ok:false for journal or exclusion read errors and validates the caller first', async () => {
    const exec = { signal: new AbortController().signal } as unknown as ToolRunContext
    const base = {
      resolveRoot: () => '/automation',
      readConfig: () => CONFIG,
      mainRoot: () => '/main',
      callerPrompt: () => `Task marker: ${marker()}.`,
      sources: [sessionSource([verifiedObservation()])],
      now: () => T + 17 * MINUTE,
      isDirectory: () => true,
    }
    const journalFailure = await buildPerformanceEvidenceTool({
      ...base,
      readWindows: () => Promise.reject(new Error('disk unreadable')),
    }).execute({ window: 'current' }, exec)
    expect(journalFailure).toMatchObject({ ok: false, reason: 'window-journal' })
    const exclusionFailure = await buildPerformanceEvidenceTool({
      ...base,
      readWindows: () => Promise.resolve([]),
      researchExclusions: () => Promise.reject(new Error('exclusions unreadable')),
    }).execute({ window: 'current' }, exec)
    expect(exclusionFailure).toMatchObject({ ok: false, reason: 'research-exclusions' })
    let journalReads = 0
    const unbound = await buildPerformanceEvidenceTool({
      ...base,
      callerPrompt: () => 'ordinary session without marker',
      readWindows: () => {
        journalReads += 1
        return Promise.resolve([])
      },
    }).execute({ window: 'current' }, exec)
    expect(unbound).toMatchObject({ ok: false, reason: 'caller' })
    expect(journalReads).toBe(0)
  })

  it('reports a conflict when a selected estimated range breaks the uncertainty gate', async () => {
    const wide = verifiedObservation({
      ownerWaits: [],
      ownerImpact: {
        confirmed: { lowerMs: 10 * MINUTE, upperMs: 10 * MINUTE },
        estimated: { lowerMs: 10 * MINUTE, upperMs: 110 * MINUTE },
      },
      taskGraphs: [
        {
          id: 'task-wide',
          operations: [
            {
              id: 'big',
              durationMs: 200 * MINUTE,
              dependsOn: [],
              candidateId: 'candidate-1',
              baselineMs: 0,
            },
          ],
        },
      ],
      samples: 3,
      runId: undefined,
    })
    const narrow = verifiedObservation({
      id: 'candidate-2',
      mechanism: 'other-mechanism',
      ownerWaits: [],
      ownerImpact: { estimated: { lowerMs: 9 * MINUTE, upperMs: 11 * MINUTE } },
      samples: 3,
      runId: undefined,
    })
    const result = await collectPerformanceEvidence(
      { window: 'previous' },
      deps({ sources: [sessionSource([wide, narrow])] }),
    )
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.mode).toBe('estimated')
    const wideCandidate = result.candidates.find((candidate) => candidate.id === 'candidate-1')
    expect(wideCandidate?.level).toBe('measured')
    expect(wideCandidate?.gate).toContain('uncertainty')
  })
})

describe('performance evidence tool registration', () => {
  const exec = { signal: new AbortController().signal } as unknown as ToolRunContext

  function tool() {
    return buildPerformanceEvidenceTool({
      resolveRoot: () => '/automation',
      readConfig: () => CONFIG,
      mainRoot: () => undefined,
      callerPrompt: () => marker(),
      readWindows: () => Promise.resolve([]),
      sources: [sessionSource()],
      now: () => T + 17 * MINUTE,
      isDirectory: () => true,
    })
  }

  it('registers the read-only tool and refuses an unbound project', async () => {
    const definition = tool()
    expect(definition.name).toBe('performance_evidence')
    await expect(definition.execute({ window: 'current' }, exec)).resolves.toMatchObject({
      ok: false,
      reason: 'unbound-project',
    })
  })

  it('runs the bound collection through the tool seams', async () => {
    const definition = buildPerformanceEvidenceTool({
      resolveRoot: () => '/automation',
      readConfig: () => CONFIG,
      mainRoot: () => '/main',
      callerPrompt: () => marker(),
      readWindows: () => Promise.resolve([]),
      sources: [sessionSource([observation()])],
      now: () => T + 17 * MINUTE,
      isDirectory: () => true,
    })
    const result = (await definition.execute({ window: 'current' }, exec)) as {
      readonly ok: boolean
      readonly window: { readonly label: string }
    }
    expect(result.ok).toBe(true)
    expect(result.window.label).toBe('current')
  })
})
