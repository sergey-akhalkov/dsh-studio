import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { ToolRunContext } from '@deepseek-ai/dsh-tools'
import { describe, expect, it } from 'vitest'
import type {
  PerformanceObservation,
  PerformanceSource,
  ProjectEvidenceApi,
  ProjectEvidenceMeasurement,
  ReviewRecord,
  SOURCE_NAMES,
} from '../src/host/performance-contract.ts'
import type { PerformanceEvidenceDeps } from '../src/host/performance-evidence.ts'
import {
  buildPerformanceEvidenceTool,
  collectPerformanceEvidence,
} from '../src/host/performance-evidence.ts'
import {
  createPerformanceSources,
  type MeasurementRecord,
  type PerformanceSourceApis,
  readProjectReviewRecords,
  readWorkflowPhaseRecords,
  type WorkflowPhaseRecord,
} from '../src/host/performance-sources.ts'
import {
  AUTOMATION_CHECKOUT,
  BOUND_ROOT,
  CONFIG,
  DAY,
  HOUR,
  MINUTE,
  performanceMarker,
  T,
} from './fixtures/performance/index.ts'

const QUERY = { root: BOUND_ROOT, from: T - DAY, to: T, exclude: ['research-1'] }
const ALL_SOURCES: readonly (typeof SOURCE_NAMES)[number][] = [
  'sessions',
  'workflows',
  'reviews',
  'builds',
  'tests',
  'ci',
  'interactions',
]

function projectEvidence(): ProjectEvidenceMeasurement {
  return {
    root: BOUND_ROOT,
    window: { from: QUERY.from, to: QUERY.to },
    sessions: 2,
    excluded: 1,
    unlinkedChildren: 0,
    episodes: [
      {
        id: 'episode-1',
        sessionId: 'private-session-id-1',
        start: T - 3 * HOUR,
        end: T - 2 * HOUR,
        durationMs: HOUR,
        activeMs: 40 * MINUTE,
        steps: 4,
        toolCalls: 12,
        tokens: 5000,
        children: 1,
        outcome: 'completed',
        verified: true,
        failures: 0,
      },
      {
        id: 'episode-2',
        sessionId: 'private-session-id-2',
        start: T - 90 * MINUTE,
        end: T - HOUR,
        durationMs: 30 * MINUTE,
        activeMs: 20 * MINUTE,
        steps: 2,
        toolCalls: 4,
        tokens: 1000,
        children: 0,
        outcome: 'completed',
        verified: false,
        failures: 1,
      },
    ],
    omittedEpisodes: 0,
    activeMinutes: { n: 2, p50: 20, p90: 40, p95: 40 },
    durationMinutes: { n: 2, p50: 30, p90: 60, p95: 60 },
    tokensPerEpisode: { n: 2, p50: 1000, p90: 5000, p95: 5000 },
    toolCallsPerEpisode: { n: 2, p50: 4, p90: 12, p95: 12 },
    coverage: {
      steps: 6,
      stepsWithUsage: 6,
      messages: 4,
      messagesWithUsage: 4,
      stepCoverage: 1,
      messageCoverage: 1,
      coverage: 1,
    },
  }
}

function fakeProjectEvidence(
  result: Awaited<ReturnType<ProjectEvidenceApi['collectProjectEvidence']>> = {
    ok: true,
    evidence: projectEvidence(),
  },
): ProjectEvidenceApi & { readonly queries: unknown[] } {
  const queries: unknown[] = []
  return {
    queries,
    async collectProjectEvidence(query) {
      queries.push(query)
      return result
    },
  }
}

function allApis(project: ProjectEvidenceApi = fakeProjectEvidence()): PerformanceSourceApis {
  return {
    projectEvidence: project,
    workflowPhases: (): Promise<readonly WorkflowPhaseRecord[]> =>
      Promise.resolve([
        {
          id: 'workflow:review-admission',
          component: 'workflows',
          mechanism: 'review-admission',
          startedAt: T - 30 * MINUTE,
          completedAt: T - 18 * MINUTE,
          occurrences: 2,
          samples: 2,
          refs: ['workflows:record-1'],
        },
        {
          id: 'workflow:unfinished',
          component: 'workflows',
          mechanism: 'phase-unfinished',
          refs: ['workflows:record-2'],
        },
      ]),
    reviewRecords: (): Promise<readonly ReviewRecord[]> =>
      Promise.resolve([
        {
          id: 'review-1',
          component: 'workflows',
          mechanism: 'review-admission',
          requestedAt: T - HOUR,
          publishedAt: T - 50 * MINUTE,
          completedAt: T - 40 * MINUTE,
          refs: ['reviews:record-1'],
        },
        {
          id: 'review-unpublished',
          component: 'workflows',
          mechanism: 'review-admission',
          requestedAt: T - 2 * HOUR,
          publishedAt: T - 110 * MINUTE,
          refs: ['reviews:record-2'],
        },
      ]),
    buildMeasurements: (): Promise<readonly MeasurementRecord[]> =>
      Promise.resolve([
        {
          id: 'build:compile',
          component: 'build',
          mechanism: 'compilation',
          durations: [4 * MINUTE, 5 * MINUTE],
          refs: ['build:log-1'],
        },
      ]),
    testMeasurements: (): Promise<readonly MeasurementRecord[]> =>
      Promise.resolve([
        {
          id: 'test:unit',
          component: 'tests',
          mechanism: 'unit-suite',
          durations: [10 * MINUTE, 11 * MINUTE, 12 * MINUTE],
          samples: 3,
          refs: ['tests:runtime-1'],
        },
      ]),
    ciTimings: (): Promise<readonly MeasurementRecord[]> =>
      Promise.resolve([
        {
          id: 'ci:workflow',
          component: 'ci',
          mechanism: 'queue-wait',
          durations: [6 * MINUTE],
          refs: ['ci:run-1'],
        },
      ]),
    interactionEvidence: (): Promise<readonly MeasurementRecord[]> =>
      Promise.resolve([
        {
          id: 'interaction:panel-open',
          component: 'ui',
          mechanism: 'panel-open',
          durations: [900, 1200],
          refs: ['interactions:sample-1'],
        },
      ]),
  }
}

function deps(overrides: Partial<PerformanceEvidenceDeps> = {}): PerformanceEvidenceDeps {
  return {
    boundRoot: BOUND_ROOT,
    automationCheckout: AUTOMATION_CHECKOUT,
    config: CONFIG,
    callerPrompt: `Task marker: ${performanceMarker()}.`,
    now: T + 17 * MINUTE,
    records: [],
    sources: [],
    isDirectory: () => true,
    ...overrides,
  }
}

describe('production performance source adapters', () => {
  it('creates all seven read-only sources with only sessions required', () => {
    const sources = createPerformanceSources({})
    expect(sources.map((source) => source.name)).toEqual(ALL_SOURCES)
    expect(sources.filter((source) => source.required).map((source) => source.name)).toEqual([
      'sessions',
    ])
    for (const source of sources) expect(source.name).toBeDefined()
  })

  it('refuses the required sessions source when the project evidence API is absent', async () => {
    const result = await collectPerformanceEvidence(
      { window: 'current' },
      deps({ sources: createPerformanceSources({}) }),
    )
    expect(result).toMatchObject({ ok: false, reason: 'required-source' })
    if (!result.ok) expect(result.remedy).toMatch(/observability evidence service/u)
  })

  it('combines all seven sources with their provenance', async () => {
    const result = await collectPerformanceEvidence(
      { window: 'current' },
      deps({ sources: createPerformanceSources(allApis()) }),
    )
    expect(result.ok).toBe(true)
    if (!result.ok) return
    const sourceStatus = new Map(result.sources.map((entry) => [entry.source, entry.status]))
    for (const name of ALL_SOURCES) expect(sourceStatus.get(name)).toBe('read')
    const candidateSources = new Set(result.candidates.flatMap((candidate) => candidate.sources))
    for (const name of ALL_SOURCES) expect(candidateSources.has(name)).toBe(true)
    expect(result.coverage.every((entry) => entry.covered)).toBe(true)
    // Unfinished phases and unpublished reviews report unknown percentiles instead of zero.
    expect(result.missing.every((entry) => entry.area.startsWith('percentiles:'))).toBe(true)
  })

  it('keeps optional sources unknown when their API is absent instead of inventing zeros', async () => {
    const project = fakeProjectEvidence()
    const result = await collectPerformanceEvidence(
      { window: 'current' },
      deps({ sources: createPerformanceSources({ projectEvidence: project }) }),
    )
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.sources.find((entry) => entry.source === 'sessions')?.status).toBe('read')
    for (const name of ['workflows', 'reviews', 'builds', 'tests', 'ci', 'interactions']) {
      expect(result.sources.find((entry) => entry.source === name)?.status).toBe('unavailable')
      expect(result.coverage.find((entry) => entry.area === name)?.covered).toBe(false)
      expect(result.missing.some((entry) => entry.area === name)).toBe(true)
    }
    // Only the session evidence is measured; no zero-duration candidates are synthesized.
    expect(result.candidates.map((candidate) => candidate.id).sort()).toEqual([
      'sessions:episode-active',
      'sessions:episode-duration',
      'sessions:episode-tokens',
      'sessions:episode-tool-calls',
    ])
    for (const candidate of result.candidates) {
      if (candidate.id.endsWith('-tokens') || candidate.id.endsWith('-tool-calls')) {
        expect(candidate.percentiles).toBeUndefined()
        expect(candidate.impact?.resources?.[0]?.observed).toBeGreaterThan(0)
        expect(candidate.impact?.resources?.[0]?.unit).toBe(
          candidate.id.endsWith('-tokens') ? 'tokens' : 'calls',
        )
      } else {
        expect(candidate.percentiles?.p50 ?? 0).toBeGreaterThan(0)
        expect(candidate.unit).toBe('ms')
      }
    }
  })

  it('treats an optional API returning undefined as unavailable for the window', async () => {
    const sources = createPerformanceSources({
      projectEvidence: fakeProjectEvidence(),
      ciTimings: () => Promise.resolve(undefined),
    })
    const result = await collectPerformanceEvidence({ window: 'current' }, deps({ sources }))
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.sources.find((entry) => entry.source === 'ci')).toMatchObject({
      status: 'unavailable',
      reason: 'ci evidence is unavailable for this window',
    })
  })

  it('distinguishes review publication time from final completion', async () => {
    const sources = createPerformanceSources({
      projectEvidence: fakeProjectEvidence(),
      reviewRecords: (): Promise<readonly ReviewRecord[]> =>
        Promise.resolve([
          {
            id: 'published-only',
            component: 'workflows',
            mechanism: 'review-admission',
            requestedAt: T - HOUR,
            publishedAt: T - 5 * MINUTE,
          },
          {
            id: 'completed',
            component: 'workflows',
            mechanism: 'review-admission',
            requestedAt: T - HOUR,
            publishedAt: T - 50 * MINUTE,
            completedAt: T - 40 * MINUTE,
          },
        ]),
    })
    const result = await collectPerformanceEvidence({ window: 'current' }, deps({ sources }))
    expect(result.ok).toBe(true)
    if (!result.ok) return
    const publishedOnly = result.candidates.find((candidate) => candidate.id === 'published-only')
    expect(publishedOnly?.percentiles).toBeUndefined()
    expect(publishedOnly?.measuredExcessMs).toBeUndefined()
    expect(publishedOnly?.refs).toContain('reviews:published')
    expect(publishedOnly?.refs).not.toContain('reviews:completed')
    const completed = result.candidates.find((candidate) => candidate.id === 'completed')
    expect(completed?.percentiles?.p50).toBe(20 * MINUTE)
  })

  it('keeps missing durations unknown for measurement and interaction evidence', async () => {
    const sources = createPerformanceSources({
      projectEvidence: fakeProjectEvidence(),
      buildMeasurements: (): Promise<readonly MeasurementRecord[]> =>
        Promise.resolve([
          {
            id: 'build:no-sample',
            component: 'build',
            mechanism: 'compilation',
            refs: ['build:log-2'],
          },
        ]),
      interactionEvidence: (): Promise<readonly MeasurementRecord[]> =>
        Promise.resolve([
          {
            id: 'interaction:no-sample',
            component: 'ui',
            mechanism: 'panel-open',
          },
        ]),
    })
    const result = await collectPerformanceEvidence({ window: 'current' }, deps({ sources }))
    expect(result.ok).toBe(true)
    if (!result.ok) return
    for (const id of ['build:no-sample', 'interaction:no-sample']) {
      const candidate = result.candidates.find((entry) => entry.id === id)
      expect(candidate?.percentiles).toBeUndefined()
      expect(result.missing.some((entry) => entry.area === `percentiles:${id}`)).toBe(true)
    }
  })

  it('never exposes session ids or transcripts in adapted observations', async () => {
    const sources = createPerformanceSources(allApis())
    const sessionSource = sources.find((source) => source.name === 'sessions')
    const read = await sessionSource?.read(QUERY)
    expect(read?.ok).toBe(true)
    if (read?.ok !== true) return
    const serialized = JSON.stringify(read.observations)
    expect(serialized).not.toContain('private-session-id')
    expect(serialized).not.toContain('episode-1')
    expect(serialized).not.toContain('episode-2')
    expect(
      read.observations.every(
        (observation: PerformanceObservation) => observation.source === 'sessions',
      ),
    ).toBe(true)
    expect(JSON.stringify(read)).not.toContain('"events"')
  })

  it('uses full source distributions and reports the bounded episode sample limitation', async () => {
    const full = projectEvidence()
    const truncated: ProjectEvidenceMeasurement = {
      ...full,
      episodes: full.episodes.slice(0, 1),
      omittedEpisodes: 39,
      durationMinutes: { n: 40, p50: 5, p90: 20, p95: 30 },
    }
    const project: ProjectEvidenceApi = {
      collectProjectEvidence: () => Promise.resolve({ ok: true, evidence: truncated }),
    }
    const result = await collectPerformanceEvidence(
      { window: 'previous' },
      deps({ sources: createPerformanceSources({ projectEvidence: project }) }),
    )
    expect(result.ok).toBe(true)
    if (!result.ok) return
    const duration = result.candidates.find(
      (candidate) => candidate.id === 'sessions:episode-duration',
    )
    expect(duration?.percentiles).toEqual({
      p50: 5 * MINUTE,
      p90: 20 * MINUTE,
      p95: 30 * MINUTE,
    })
    expect(duration?.occurrences).toBe(40)
    expect(result.coverage.find((entry) => entry.area === 'sessions')?.note).toContain(
      '39 episode sample(s) omitted',
    )
  })

  it('clips workflow phase and review intervals to the observation window', async () => {
    const sources = createPerformanceSources({
      workflowPhases: () =>
        Promise.resolve([
          {
            id: 'workflows:phase:tool',
            component: 'workflows',
            mechanism: 'tool',
            startedAt: T - 2 * MINUTE,
            completedAt: T + MINUTE,
          },
        ]),
      reviewRecords: () =>
        Promise.resolve([
          {
            id: 'reviews:task-review:whole',
            component: 'workflows',
            mechanism: 'task-review-completion',
            requestedAt: T - 2 * MINUTE,
            completedAt: T + MINUTE,
            publishedAt: T + 5 * MINUTE,
          },
        ]),
    })
    const query = { root: BOUND_ROOT, from: T - DAY, to: T, exclude: [] }
    const workflow = await sources.find((source) => source.name === 'workflows')?.read(query)
    expect(workflow).toMatchObject({ ok: true })
    if (workflow?.ok === true) {
      expect(workflow.observations[0]?.durations).toEqual([2 * MINUTE])
      expect(workflow.observations[0]?.refs).toContain('workflows:clipped-to-window')
    }
    const reviews = await sources.find((source) => source.name === 'reviews')?.read(query)
    expect(reviews).toMatchObject({ ok: true })
    if (reviews?.ok === true) {
      expect(reviews.observations[0]?.durations).toEqual([2 * MINUTE])
    }
  })

  it('reads real read-only workflow phase and review records from the project', async () => {
    const project = mkdtempSync(join(tmpdir(), 'performance-sources-'))
    try {
      mkdirSync(join(project, '.dsh', 'workflows', 'events'), { recursive: true })
      mkdirSync(join(project, '.dsh', 'workflows', 'records', 'task-review', 'change'), {
        recursive: true,
      })
      writeFileSync(
        join(project, '.dsh', 'workflows', 'events', 'session-1.jsonl'),
        `${JSON.stringify({
          v: 1,
          at: T - 10 * MINUTE,
          session: 'session-1',
          kind: 'agent/step-phases',
          phases: [
            { phase: 'tool:read', start: T - 5 * MINUTE, end: T - MINUTE },
            { phase: 'model', start: T - MINUTE },
          ],
        })}\n`,
      )
      writeFileSync(
        join(project, '.dsh', 'workflows', 'records', 'task-review', 'change', 'record.json'),
        JSON.stringify({
          definition: 'task-review',
          change: 'change',
          phase: 'task',
          time: new Date(T - 10 * MINUTE).toISOString(),
          settledAt: new Date(T - 4 * MINUTE).toISOString(),
          verdict: 'PASS',
          session: 'session-1',
        }),
      )
      mkdirSync(join(project, '.dsh', 'workflows', 'runs'), { recursive: true })
      writeFileSync(
        join(project, '.dsh', 'workflows', 'runs', 'run-1.json'),
        JSON.stringify({
          definition: { id: 'task-review', name: 'Task review', version: 1 },
          context: { name: 'change' },
          steps: [
            {
              id: 'review',
              phases: {
                requestedAt: T - 10 * MINUTE,
                verdictAt: T - 4 * MINUTE,
                settledAt: T - MINUTE,
              },
            },
          ],
        }),
      )
      const query = { root: project, from: T - DAY, to: T, exclude: [] }
      const phases = await readWorkflowPhaseRecords(query)
      expect(phases).toHaveLength(1)
      expect(phases[0]).toMatchObject({
        id: 'workflows:phase:tool:read',
        startedAt: T - 5 * MINUTE,
        completedAt: T - MINUTE,
        runId: 'session-1',
      })
      const reviews = await readProjectReviewRecords(query)
      expect(reviews).toHaveLength(1)
      expect(reviews[0]).toMatchObject({
        id: 'reviews:task-review:task',
        requestedAt: T - 10 * MINUTE,
        publishedAt: T - 4 * MINUTE,
        completedAt: T - MINUTE,
        runId: 'session-1',
      })
      const withoutFinal = await readProjectReviewRecords({
        ...query,
        root: project + '-missing-run',
      }).catch(() => [])
      expect(withoutFinal).toEqual([])
    } finally {
      rmSync(project, { recursive: true, force: true })
    }
  })

  it('registers the read-only tool with the production source set', async () => {
    const exec = { signal: new AbortController().signal } as unknown as ToolRunContext
    const definition = buildPerformanceEvidenceTool({
      resolveRoot: () => AUTOMATION_CHECKOUT,
      readConfig: () => CONFIG,
      mainRoot: () => BOUND_ROOT,
      callerPrompt: () => performanceMarker(),
      readWindows: () => Promise.resolve([]),
      sources: createPerformanceSources(allApis()) as readonly PerformanceSource[],
      now: () => T + 17 * MINUTE,
      isDirectory: () => true,
    })
    const result = (await definition.execute({ window: 'current' }, exec)) as {
      readonly ok: boolean
    }
    expect(result.ok).toBe(true)
  })
})
