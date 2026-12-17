import { afterEach, describe, expect, it } from 'vitest'
import type {
  Candidate,
  MeasurementGap,
  PerformanceObservation,
  ProjectEvidenceMeasurement,
} from '../src/host/performance-contract.ts'
import { collectPerformanceEvidence } from '../src/host/performance-evidence.ts'
import {
  reconcilePerformanceCandidate,
  selectPerformanceFinding,
} from '../src/host/performance-publication.ts'
import { rankCandidates, register } from '../src/host/performance-ranking.ts'
import { createPerformanceSources } from '../src/host/performance-sources.ts'
import { backlogTaskMarker, registryIdOf } from '../src/host/schedule.ts'
import { BOUND_ROOT, CONFIG, DAY, MINUTE, T } from './fixtures/performance/index.ts'

const cleanups: Array<() => void> = []
afterEach(() => {
  while (cleanups.length > 0) cleanups.pop()?.()
})

const marker = () =>
  backlogTaskMarker('performance-tuning', '/automation', registryIdOf(BOUND_ROOT))

const deps = (
  sources: Parameters<typeof collectPerformanceEvidence>[1]['sources'],
  extra: Record<string, unknown> = {},
) => ({
  boundRoot: BOUND_ROOT,
  automationCheckout: '/automation',
  config: CONFIG,
  callerPrompt: `Task marker: ${marker()}.`,
  now: T + 17 * MINUTE,
  records: [],
  isDirectory: () => true,
  sources,
  ...extra,
})

function measurement(
  overrides: Partial<ProjectEvidenceMeasurement> = {},
): ProjectEvidenceMeasurement {
  return {
    root: BOUND_ROOT,
    window: { from: T - DAY, to: T },
    sessions: 3,
    excluded: 0,
    unlinkedChildren: 0,
    episodes: [],
    omittedEpisodes: 0,
    executions: 1,
    episodeStarts: 1,
    measuredDurationMs: 10 * MINUTE,
    measuredActiveMs: 8 * MINUTE,
    durationComplete: true,
    activeComplete: true,
    metricCoverage: { duration: 1, active: 1, resources: 0, toolCalls: 1 },
    activeMinutes: { n: 1, p50: 8, p90: 8, p95: 8 },
    durationMinutes: { n: 1, p50: 10, p90: 10, p95: 10 },
    tokensPerEpisode: { n: 1, p50: 100, p90: 100, p95: 100 },
    toolCallsPerEpisode: { n: 1, p50: 4, p90: 4, p95: 4 },
    coverage: {
      steps: 1,
      stepsWithUsage: 0,
      messages: 1,
      messagesWithUsage: 0,
      stepCoverage: 0,
      messageCoverage: 0,
      coverage: 0,
    },
    ...overrides,
  }
}

function sourcesFor(evidence: ProjectEvidenceMeasurement) {
  return createPerformanceSources({
    projectEvidence: {
      collectProjectEvidence: () => Promise.resolve({ ok: true as const, evidence }),
    },
  })
}

function reviewObservations(extra: Partial<PerformanceObservation> = {}): PerformanceObservation[] {
  return [12, 13, 14].map((minutes, index) => ({
    id: 'workflows:phase:review',
    component: 'workflows',
    lossClass: 'owner-wait',
    mechanism: 'review admission',
    source: 'workflows',
    unit: 'ms',
    durations: [minutes * MINUTE],
    runId: `run-${String(index)}`,
    occurrences: 1,
    ...extra,
  }))
}

function gapCandidate(
  id: string,
  exposureMs: number,
  missingMeasurement = 'original admission metric',
): Candidate {
  const gap: MeasurementGap = {
    id: `gap:${id}`,
    exposureMs,
    knownDurationsMs: exposureMs,
    blockedDecision: 'decide admission baseline',
    missingMeasurement,
    checkedSources: ['sessions'],
    acceptance: ['measure one comparable window'],
  }
  return {
    id,
    type: 'measurement-gap',
    component: 'workflows',
    lossClass: 'owner-wait',
    mechanism: missingMeasurement,
    claim: 'direct',
    occurrences: 2,
    samples: 3,
    tasks: [],
    sources: ['sessions'],
    impact: {},
    factors: {},
    refs: [`ref:${id}`],
    gap,
  }
}

function eligibleReconciliation(candidate: Candidate) {
  return {
    candidateId: candidate.id,
    identity: `identity:${candidate.id}`,
    status: 'eligible' as const,
    action: 'create' as const,
    coverage: 'none' as const,
    reason: 'eligible',
    references: [],
  }
}

describe('spec-review regressions', () => {
  it('gates missing or empty task graphs as critical-path-unproven instead of verified', async () => {
    for (const taskGraphs of [undefined, []]) {
      const result = await collectPerformanceEvidence(
        { window: 'previous' },
        deps(
          [
            {
              name: 'sessions',
              required: true,
              read: () =>
                Promise.resolve({
                  ok: true as const,
                  observations: reviewObservations({ id: 'workflows:phase:read' }),
                }),
            },
          ],
          {
            confirmations: [
              {
                candidateId: 'workflows:phase:read',
                baseline: {
                  durationMs: 6 * MINUTE,
                  source: 'controlled',
                  attainable: true,
                  samples: 3,
                },
                ownerWaits: [
                  { from: T - 12 * MINUTE, to: T, recoverableMs: 4 * MINUTE, basis: 'confirmed' },
                ],
                ...(taskGraphs === undefined ? {} : { taskGraphs }),
                factors: { Q: { score: 2, evidence: 'q' }, A: { score: 2, evidence: 'a' } },
                verification: 'compare next window',
                coverage: 1,
              },
            ],
          },
        ),
      )
      expect(result.ok).toBe(true)
      if (!result.ok) continue
      expect(result.candidates[0]).toMatchObject({
        level: 'measured',
        gate: expect.arrayContaining(['critical-path-unproven']),
      })
      const entries = register(result.candidates)
      expect(
        selectPerformanceFinding({
          ranking: rankCandidates(entries),
          entries,
          reconciliations: [],
        }).outcome,
      ).toBe('quiet')
    }
  })

  it('counts independent executions and episode starts instead of child sessions or crossing duplicates', async () => {
    const result = await collectPerformanceEvidence(
      { window: 'current' },
      deps(sourcesFor(measurement({ sessions: 3, executions: 1, episodeStarts: 1 }))),
    )
    expect(result.ok).toBe(true)
    if (!result.ok) return
    const duration = result.candidates.find((entry) => entry.id === 'sessions:episode-duration')
    expect(duration).toMatchObject({
      samples: 1,
      occurrences: 1,
      coverage: 1,
    })

    const boundary = T - DAY
    const boundarySources = createPerformanceSources({
      projectEvidence: {
        collectProjectEvidence: (query) =>
          Promise.resolve({
            ok: true as const,
            evidence: measurement({
              window: { from: query.from, to: query.to },
              episodeStarts: query.to === boundary ? 1 : 0,
            }),
          }),
      },
    })
    const current = await collectPerformanceEvidence({ window: 'current' }, deps(boundarySources))
    const previous = await collectPerformanceEvidence({ window: 'previous' }, deps(boundarySources))
    expect(current.ok && previous.ok).toBe(true)
    if (!current.ok || !previous.ok) return
    const currentOccurrences =
      current.candidates.find((entry) => entry.id === 'sessions:episode-duration')?.occurrences ?? 0
    const previousOccurrences =
      previous.candidates.find((entry) => entry.id === 'sessions:episode-duration')?.occurrences ??
      0
    expect(currentOccurrences + previousOccurrences).toBe(1)
    expect(previousOccurrences).toBe(1)
  })

  it('counts only completed measured executions as direct samples', async () => {
    const base = reviewObservations()[0] as PerformanceObservation
    const result = await collectPerformanceEvidence(
      { window: 'previous' },
      deps([
        {
          name: 'sessions',
          required: true,
          read: () =>
            Promise.resolve({
              ok: true as const,
              observations: [
                base,
                {
                  ...base,
                  durations: [],
                  runId: 'unfinished-review-1',
                  coverage: 0,
                },
                {
                  ...base,
                  durations: [],
                  runId: 'unfinished-review-2',
                  coverage: 0,
                },
              ],
            }),
        },
      ]),
    )
    expect(result.ok).toBe(true)
    if (!result.ok) return
    const candidate = result.candidates.find((entry) => entry.id === base.id)
    expect(candidate?.samples).toBe(1)
    expect(candidate?.occurrences).toBe(3)
    expect(candidate?.level).not.toBe('verified')
  })

  it('bounds estimated and confirmed owner impact by the proven critical-path reduction', async () => {
    const collect = (basis: 'estimated' | 'confirmed') =>
      collectPerformanceEvidence(
        { window: 'current' },
        deps(
          [
            {
              name: 'sessions',
              required: true,
              read: () =>
                Promise.resolve({
                  ok: true as const,
                  observations: [12, 13, 14].map((minutes, index) => ({
                    id: 'workflows:phase:review',
                    component: 'workflows',
                    lossClass: 'owner-wait',
                    mechanism: 'review admission',
                    source: 'sessions' as const,
                    unit: 'ms',
                    durations: [minutes * MINUTE],
                    runId: `run-${String(index)}`,
                    occurrences: 1,
                  })),
                }),
            },
          ],
          {
            confirmations: [
              {
                candidateId: 'workflows:phase:review',
                baseline: {
                  durationMs: 6 * MINUTE,
                  source: 'controlled',
                  attainable: true,
                  samples: 3,
                },
                ownerWaits: [
                  {
                    from: T - 12 * MINUTE,
                    to: T,
                    recoverableMs: 6 * MINUTE,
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
                        candidateId: 'workflows:phase:review',
                        baselineMs: 6 * MINUTE,
                      },
                      { id: 'tests', durationMs: 10 * MINUTE, dependsOn: [] },
                    ],
                  },
                ],
                factors: { Q: { score: 2, evidence: 'q' }, A: { score: 2, evidence: 'a' } },
                verification: 'compare next window',
                coverage: 1,
              },
            ],
          },
        ),
      )
    const result = await collect('estimated')
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.mode).toBe('estimated')
    expect(result.candidates[0]).toMatchObject({
      level: 'verified',
      gate: [],
      impact: {
        engineeringMs: 2 * MINUTE,
        estimated: { lowerMs: 2 * MINUTE, upperMs: 2 * MINUTE },
      },
    })
    const confirmed = await collect('confirmed')
    expect(confirmed.ok).toBe(true)
    if (!confirmed.ok) return
    expect(confirmed.candidates[0]).toMatchObject({
      level: 'verified',
      gate: [],
      impact: {
        engineeringMs: 2 * MINUTE,
        confirmed: { lowerMs: 2 * MINUTE, upperMs: 2 * MINUTE },
      },
    })
  })

  it('caps each owner wait by its own task critical path before unioning intervals', async () => {
    const observations = [12, 13, 14].map((minutes, index) => ({
      id: 'workflows:phase:review',
      component: 'workflows',
      lossClass: 'owner-wait',
      mechanism: 'review admission',
      source: 'workflows' as const,
      unit: 'ms',
      durations: [minutes * MINUTE],
      runId: `run-${String(index)}`,
      occurrences: 1,
    }))
    const taskGraphs = [
      {
        id: 'task-constrained',
        operations: [
          {
            id: 'review',
            durationMs: 12 * MINUTE,
            dependsOn: [],
            candidateId: 'workflows:phase:review',
            baselineMs: 6 * MINUTE,
          },
          { id: 'tests', durationMs: 12 * MINUTE, dependsOn: [] },
        ],
      },
      {
        id: 'task-open',
        operations: [
          {
            id: 'review',
            durationMs: 12 * MINUTE,
            dependsOn: [],
            candidateId: 'workflows:phase:review',
            baselineMs: 6 * MINUTE,
          },
          { id: 'tests', durationMs: 6 * MINUTE, dependsOn: [] },
        ],
      },
    ]
    const collect = (basis: 'confirmed' | 'estimated') =>
      collectPerformanceEvidence(
        { window: 'current' },
        deps(
          [
            {
              name: 'sessions',
              required: true,
              read: () => Promise.resolve({ ok: true as const, observations }),
            },
          ],
          {
            confirmations: [
              {
                candidateId: 'workflows:phase:review',
                baseline: {
                  durationMs: 6 * MINUTE,
                  source: 'controlled',
                  attainable: true,
                  samples: 3,
                },
                ownerWaits: [
                  {
                    from: T - 12 * MINUTE,
                    to: T,
                    recoverableMs: 12 * MINUTE,
                    basis,
                    taskId: 'task-constrained',
                  },
                  {
                    from: T - 12 * MINUTE,
                    to: T,
                    recoverableMs: 12 * MINUTE,
                    basis,
                    taskId: 'task-open',
                  },
                ],
                taskGraphs,
                factors: { Q: { score: 3, evidence: 'q' }, A: { score: 3, evidence: 'a' } },
                verification: 'compare next window',
                coverage: 1,
              },
            ],
          },
        ),
      )
    for (const basis of ['confirmed', 'estimated'] as const) {
      const result = await collect(basis)
      expect(result.ok).toBe(true)
      if (!result.ok) continue
      const candidate = result.candidates[0]
      expect(candidate).toMatchObject({
        gate: expect.arrayContaining(['no-positive-impact']),
        impact: { [basis]: { lowerMs: 0, upperMs: 0 } },
      })
      const entries = register(result.candidates)
      expect(
        selectPerformanceFinding({
          ranking: rankCandidates(entries),
          entries,
          reconciliations: [],
        }).outcome,
      ).toBe('quiet')
    }
  })

  it('leaves owner impact unknown when a wait is not bound to a task', async () => {
    const base = reviewObservations()[0] as PerformanceObservation
    const result = await collectPerformanceEvidence(
      { window: 'current' },
      deps(
        [
          {
            name: 'sessions',
            required: true,
            read: () => Promise.resolve({ ok: true as const, observations: reviewObservations() }),
          },
        ],
        {
          confirmations: [
            {
              candidateId: base.id,
              baseline: {
                durationMs: 6 * MINUTE,
                source: 'controlled',
                attainable: true,
                samples: 3,
              },
              ownerWaits: [
                { from: T - 12 * MINUTE, to: T, recoverableMs: 4 * MINUTE, basis: 'confirmed' },
              ],
              taskGraphs: [
                {
                  id: 'task-1',
                  operations: [
                    {
                      id: 'review',
                      durationMs: 12 * MINUTE,
                      dependsOn: [],
                      candidateId: base.id,
                      baselineMs: 6 * MINUTE,
                    },
                  ],
                },
              ],
              factors: { Q: { score: 2, evidence: 'q' }, A: { score: 2, evidence: 'a' } },
              verification: 'compare next window',
              coverage: 1,
            },
          ],
        },
      ),
    )
    expect(result.ok).toBe(true)
    if (!result.ok) return
    const candidate = result.candidates[0]
    expect(candidate?.impact?.confirmed).toBeUndefined()
    expect(candidate?.impact?.unknown).toContain('owner-wait-unlinked:confirmed')
  })

  it('keeps temporal duration coverage independent of token usage coverage', async () => {
    const result = await collectPerformanceEvidence(
      { window: 'current' },
      deps(sourcesFor(measurement({ coverage: { ...measurement().coverage, coverage: 0 } }))),
    )
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(
      result.candidates.find((entry) => entry.id === 'sessions:episode-duration')?.coverage,
    ).toBe(1)
    expect(
      result.candidates.find((entry) => entry.id === 'sessions:episode-active')?.coverage,
    ).toBe(1)
    expect(
      result.candidates.find((entry) => entry.id === 'sessions:episode-tokens')?.coverage,
    ).toBe(0)
  })

  it('uses measured session duration sums for D8 exposure and stays quiet when incomplete', async () => {
    const confirmation = {
      candidateId: 'sessions:episode-duration',
      gap: {
        id: 'gap',
        exposureMs: 0,
        knownDurationsMs: 0,
        blockedDecision: 'decide episode duration baseline',
        missingMeasurement: 'measured session duration baseline',
        checkedSources: ['sessions'],
        acceptance: ['record three measured session episodes'],
      },
    }
    const complete = await collectPerformanceEvidence(
      { window: 'current' },
      deps(
        sourcesFor(
          measurement({
            measuredDurationMs: 10 * MINUTE,
            durationMinutes: { n: 3, p50: 10, p90: 12, p95: 12 },
            executions: 3,
            episodeStarts: 3,
          }),
        ),
        { confirmations: [confirmation] },
      ),
    )
    expect(complete.ok).toBe(true)
    if (!complete.ok) return
    const candidate = complete.candidates.find((entry) => entry.id === 'sessions:episode-duration')
    expect(candidate).toMatchObject({
      type: 'measurement-gap',
      gap: { exposureMs: 10 * MINUTE, knownDurationsMs: 10 * MINUTE },
    })
    expect(
      selectPerformanceFinding({
        ranking: rankCandidates(register(complete.candidates)),
        entries: register(complete.candidates),
        reconciliations: [],
      }).outcome,
    ).toBe('measurement-gap')

    const incomplete = await collectPerformanceEvidence(
      { window: 'current' },
      deps(
        sourcesFor(
          measurement({
            measuredDurationMs: 10 * MINUTE,
            durationComplete: false,
            durationMinutes: { n: 3, p50: 10, p90: 12, p95: 12 },
            executions: 3,
            episodeStarts: 3,
          }),
        ),
        { confirmations: [confirmation] },
      ),
    )
    expect(incomplete.ok).toBe(true)
    if (!incomplete.ok) return
    const incompleteCandidate = incomplete.candidates.find(
      (entry) => entry.id === 'sessions:episode-duration',
    )
    expect(incompleteCandidate?.gap?.exposureMs ?? 0).toBe(0)
    const entries = register(incomplete.candidates)
    expect(
      selectPerformanceFinding({
        ranking: rankCandidates(entries),
        entries,
        reconciliations: [],
      }).outcome,
    ).toBe('quiet')
  })

  it('preserves confirmed criteria values when raw criteria conflict', async () => {
    const confirmation = {
      candidateId: 'workflows:phase:review',
      interval: '7d',
      acceptance: ['samples>=5'],
      baseline: {
        durationMs: 6 * MINUTE,
        source: 'controlled' as const,
        attainable: true,
        samples: 3,
      },
      ownerWaits: [
        {
          from: T - 12 * MINUTE,
          to: T,
          recoverableMs: 4 * MINUTE,
          basis: 'confirmed' as const,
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
              candidateId: 'workflows:phase:review',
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
      deps(
        [
          {
            name: 'sessions',
            required: true,
            read: () =>
              Promise.resolve({
                ok: true as const,
                observations: reviewObservations({
                  interval: '17d',
                  acceptance: ['samples>=50'],
                }),
              }),
          },
        ],
        { confirmations: [confirmation] },
      ),
    )
    expect(result.ok).toBe(true)
    if (!result.ok) return
    const candidate = result.candidates[0]
    if (candidate === undefined) throw new Error('missing confirmed criteria candidate')
    expect(candidate).toMatchObject({
      interval: '7d',
      acceptance: ['samples>=5'],
      impact: {
        unknown: expect.arrayContaining(['interval-conflict', 'acceptance-conflict']),
      },
      gate: expect.arrayContaining(['criteria-conflict']),
    })
    expect(
      reconcilePerformanceCandidate(candidate, {
        issues: [
          {
            number: 1,
            title: '[Performance][Optimize] workflows - review admission',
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
  })

  it('requires and ranks uncovered measurement remainders by their own D8 exposure', () => {
    const original = gapCandidate('a', 10 * MINUTE)
    const partial = {
      name: 'partial',
      type: 'measurement-gap' as const,
      component: 'workflows',
      mechanism: 'original admission metric',
      acceptance: ['measure one comparable window'],
      coverage: 'partial' as const,
      remainder: {
        mechanism: 'queue scheduling wait',
        acceptance: ['queue wait below 1 minute'],
        verified: true,
      },
    }
    expect(reconcilePerformanceCandidate(original, { activeChanges: [partial] })).toMatchObject({
      status: 'covered',
      action: 'none',
      coverage: 'partial',
    })
    const lowRemainder = {
      ...partial,
      remainder: { ...partial.remainder, exposureMs: MINUTE, knownDurationsMs: MINUTE },
    }
    expect(
      reconcilePerformanceCandidate(original, { activeChanges: [lowRemainder] }),
    ).toMatchObject({ status: 'covered', action: 'none', coverage: 'partial' })
    const largerRemainder = {
      ...partial,
      remainder: {
        ...partial.remainder,
        exposureMs: 6.5 * MINUTE,
        knownDurationsMs: 6.5 * MINUTE,
      },
    }
    const reconciliation = reconcilePerformanceCandidate(original, {
      activeChanges: [largerRemainder],
    })
    expect(reconciliation).toMatchObject({
      status: 'uncovered-remainder',
      action: 'create',
    })
    expect(reconciliation.uncoveredRemainder?.exposureMs).toBe(6.5 * MINUTE)

    const loneEntries = register([original])
    const loneSelected = selectPerformanceFinding({
      ranking: rankCandidates(loneEntries),
      entries: loneEntries,
      reconciliations: [reconciliation],
    })
    expect(loneSelected).toMatchObject({
      outcome: 'measurement-gap',
      candidateId: 'a',
      gap: { exposureMs: 6.5 * MINUTE },
      exposureMs: 6.5 * MINUTE,
    })

    const competitor = gapCandidate('c', 7 * MINUTE)
    const entries = register([original, competitor])
    const selected = selectPerformanceFinding({
      ranking: rankCandidates(entries),
      entries,
      reconciliations: [reconciliation, eligibleReconciliation(competitor)],
    })
    expect(selected).toMatchObject({
      outcome: 'measurement-gap',
      candidateId: 'c',
      gap: { exposureMs: 7 * MINUTE },
    })
  })
})
