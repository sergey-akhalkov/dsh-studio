import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, relative } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { parseBacklogConfig } from '../src/host/config.ts'
import type {
  FrozenPublicationIntent,
  ProjectEvidenceApi,
} from '../src/host/performance-contract.ts'
import { collectPerformanceEvidence } from '../src/host/performance-evidence.ts'
import {
  canonicalTitleFor,
  performanceFingerprint,
  performancePublishGuard,
  publicationDigests,
  reconcilePerformanceCandidate,
  selectPerformanceFinding,
} from '../src/host/performance-publication.ts'
import { rankCandidates, register } from '../src/host/performance-ranking.ts'
import {
  createPerformanceSources,
  type PerformanceSourceApis,
} from '../src/host/performance-sources.ts'
import {
  executePerformanceWindow,
  performanceWindowFile,
  readPerformanceWindowRecords,
} from '../src/host/performance-window.ts'
import { backlogTaskMarker, registryIdOf } from '../src/host/schedule.ts'
import { writeTaskBinding } from '../src/host/state.ts'
import {
  DAY,
  frozenIntent,
  HOUR,
  MINUTE,
  performanceCandidate,
  performanceGap,
  T,
} from './fixtures/performance/index.ts'

const cleanups: Array<() => void> = []

afterEach(() => {
  while (cleanups.length > 0) cleanups.pop()?.()
})

function snapshot(root: string): Record<string, string> {
  const result: Record<string, string> = {}
  const walk = (directory: string): void => {
    for (const name of readdirSync(directory).sort()) {
      const full = join(directory, name)
      try {
        const entries = readdirSync(full)
        result[`${relative(root, full)}|dir`] = String(entries.length)
        walk(full)
      } catch {
        result[relative(root, full)] = readFileSync(full).toString('base64')
      }
    }
  }
  walk(root)
  return result
}

let base = ''
let project = ''
let automation = ''
let dshHome = ''

beforeEach(() => {
  base = mkdtempSync(join(tmpdir(), 'performance-acceptance-'))
  cleanups.push(() => rmSync(base, { recursive: true, force: true }))
  dshHome = join(base, 'dsh-home')
  project = join(base, 'project')
  automation = join(base, 'project-automation')
  mkdirSync(dshHome, { recursive: true })
  mkdirSync(join(project, '.dsh', 'workflows', 'runs'), { recursive: true })
  mkdirSync(join(project, '.dsh', 'workflows', 'records'), { recursive: true })
  writeFileSync(join(project, 'tracked.txt'), 'tracked content')
  writeFileSync(join(project, '.dsh', 'workflows', 'runs', 'run.json'), '{"state":"completed"}')
  mkdirSync(automation, { recursive: true })
  writeTaskBinding(automation, {
    checkout: automation,
    mainRoot: project,
    jobs: { 'performance-tuning': 'task-1' },
  })
})

function acceptanceConfig() {
  const parsed = parseBacklogConfig(
    JSON.stringify({
      checkout: automation,
      repository: 'owner/name',
      jobs: [{ id: 'performance-tuning', enabled: true }],
    }),
    project,
  )
  return { ...parsed, checkoutPath: automation }
}

function context(now = T + 17 * MINUTE) {
  const config = acceptanceConfig()
  return {
    checkoutPath: automation,
    config,
    callerPrompt: `Task marker: ${backlogTaskMarker('performance-tuning', automation, registryIdOf(project))}.`,
    boundRoot: project,
    now,
  }
}

function syntheticApis(queries: unknown[]): PerformanceSourceApis {
  const evidence: Awaited<ReturnType<ProjectEvidenceApi['collectProjectEvidence']>> = {
    ok: true,
    evidence: {
      root: project,
      window: { from: T - DAY, to: T },
      sessions: 2,
      excluded: 1,
      unlinkedChildren: 0,
      episodes: [
        {
          id: 'episode-1',
          sessionId: 'owner-session',
          start: T - 4 * HOUR,
          end: T - 3 * HOUR,
          durationMs: HOUR,
          activeMs: 45 * MINUTE,
          steps: 6,
          toolCalls: 20,
          tokens: 8000,
          children: 1,
          outcome: 'completed',
          verified: true,
          failures: 0,
        },
      ],
      omittedEpisodes: 0,
      activeMinutes: { n: 1, p50: 45, p90: 45, p95: 45 },
      durationMinutes: { n: 1, p50: 60, p90: 60, p95: 60 },
      tokensPerEpisode: { n: 1, p50: 8000, p90: 8000, p95: 8000 },
      toolCallsPerEpisode: { n: 1, p50: 20, p90: 20, p95: 20 },
      coverage: {
        steps: 6,
        stepsWithUsage: 6,
        messages: 4,
        messagesWithUsage: 4,
        stepCoverage: 1,
        messageCoverage: 1,
        coverage: 1,
      },
    },
  }
  return {
    projectEvidence: {
      collectProjectEvidence: (query) => {
        queries.push(query)
        return Promise.resolve(evidence)
      },
    },
    workflowPhases: () =>
      Promise.resolve([
        {
          id: 'workflow:review',
          component: 'workflows',
          mechanism: 'review-admission',
          startedAt: T - HOUR,
          completedAt: T - 45 * MINUTE,
          samples: 3,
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
          verification: 'compare the next comparable window',
        },
      ]),
    reviewRecords: () =>
      Promise.resolve([
        {
          id: 'review:1',
          component: 'workflows',
          mechanism: 'review-admission',
          requestedAt: T - HOUR,
          publishedAt: T - 50 * MINUTE,
          completedAt: T - 40 * MINUTE,
        },
      ]),
    buildMeasurements: () => Promise.resolve(undefined),
    testMeasurements: () => Promise.resolve(undefined),
    ciTimings: () => Promise.resolve(undefined),
    interactionEvidence: () => Promise.resolve(undefined),
  }
}

describe('performance tuning acceptance in a throwaway workspace', () => {
  it('collects all four selectors, excludes research/caller sessions, and leaves the project unchanged', async () => {
    const before = snapshot(project)
    const queries: unknown[] = []
    const sources = createPerformanceSources(syntheticApis(queries))
    const baseDeps = {
      boundRoot: project,
      automationCheckout: automation,
      config: acceptanceConfig(),
      callerPrompt: context().callerPrompt,
      callerSessionId: 'caller-session',
      researchExclusions: ['research-session'],
      now: T + 17 * MINUTE,
      records: [],
      sources,
      isDirectory: (path: string) => path === project || path === automation,
    }
    for (const label of ['current', 'previous', 'recent', 'historical'] as const) {
      const result = await collectPerformanceEvidence({ window: label }, baseDeps)
      expect(result.ok).toBe(true)
      if (!result.ok) continue
      expect(result.window.label).toBe(label)
      expect(result.sources.find((entry) => entry.source === 'sessions')?.status).toBe('read')
      expect(result.sources.find((entry) => entry.source === 'ci')?.status).toBe('unavailable')
      expect(result.missing.some((entry) => entry.area === 'ci')).toBe(true)
    }
    // current also collects the seven-day repeatability pass, so it reads twice.
    expect(queries.length).toBe(5)
    for (const query of queries) {
      expect(query).toMatchObject({
        root: project,
        exclude: ['research-session', 'caller-session'],
      })
    }
    expect(snapshot(project)).toEqual(before)
    expect(dshHome).toContain('dsh-home')
  })

  it('selects both finding types and quiet, freezes before publishing, and replays a fresh session', async () => {
    const projectBefore = snapshot(project)
    const verified = performanceCandidate({ id: 'winning' })
    const gap = performanceCandidate({
      id: 'gap',
      type: 'measurement-gap',
      component: 'workflows',
      mechanism: 'review admission latency',
      gap: performanceGap({
        id: 'gap',
        exposureMs: 2 * HOUR,
        coverage: { kind: 'duration', value: 0.5 },
      }),
      baseline: undefined,
      impact: undefined,
    })
    const entries = register([verified, gap])
    const ranking = rankCandidates(entries)
    const optimization = selectPerformanceFinding({
      entries,
      ranking,
      reconciliations: [
        reconcilePerformanceCandidate(verified, {}),
        reconcilePerformanceCandidate(gap, {}),
      ],
    })
    expect(optimization.outcome).toBe('optimization')
    const failed = performanceCandidate({
      id: 'failed',
      factors: { Q: { score: 3, evidence: 'measured' }, A: { score: 1, evidence: 'unknown' } },
    })
    const failureEntries = [...register([failed]), ...register([gap])]
    const gapSelection = selectPerformanceFinding({
      entries: failureEntries,
      ranking: rankCandidates(register([failed])),
      reconciliations: [
        reconcilePerformanceCandidate(failed, {}),
        reconcilePerformanceCandidate(gap, {}),
      ],
    })
    expect(gapSelection.outcome).toBe('measurement-gap')
    const quietEntries = register([failed])
    const quietSelection = selectPerformanceFinding({
      entries: quietEntries,
      ranking: rankCandidates(quietEntries),
      reconciliations: [reconcilePerformanceCandidate(failed, {})],
    })
    expect(quietSelection.outcome).toBe('quiet')

    const title = canonicalTitleFor({
      type: 'optimization',
      component: 'workflows',
      mechanism: 'mechanism-winning',
    })
    const body = '## 1. Expected daily impact\n\nSafe aggregate body.'
    const occurrence = '20261214T030000Z'
    const digests = publicationDigests({
      title,
      body,
      labels: ['performance-optimization'],
      occurrence,
    })
    const intent: FrozenPublicationIntent = frozenIntent({
      title,
      fingerprint: performanceFingerprint(title),
      candidateId: 'winning',
      occurrence,
      body,
      labels: ['performance-optimization'],
      bodyDigest: digests.bodyDigest,
      metadataDigest: digests.metadataDigest,
    })
    const first = await executePerformanceWindow(
      { action: 'claim', runId: 'run-1', attempt: 'a1', leaseTtlMs: 60_000 },
      context(),
    )
    expect(first).toMatchObject({ ok: true, record: { state: 'claimed', instant: T } })
    const frozen = await executePerformanceWindow(
      { action: 'freeze', runId: 'run-1', attempt: 'a1', intent },
      context(),
    )
    expect(frozen).toMatchObject({ ok: true, record: { state: 'pending', selection: intent } })
    expect(readdirSync(join(automation, '.dsh', 'backlog', 'performance'))).toContain(
      '20261214T030000Z.json',
    )
    await expect(
      performancePublishGuard({
        root: automation,
        config: acceptanceConfig(),
        jobId: 'performance-tuning',
        title,
        body,
        labels: ['performance-optimization'],
        occurrence,
        runId: 'run-1',
      }),
    ).resolves.toBeUndefined()
    // Interruption: a new session after the lease expires reconciles the same pending intent.
    const second = await executePerformanceWindow(
      { action: 'claim', runId: 'run-2', attempt: 'b1', leaseTtlMs: 10 * MINUTE },
      context(T + 30 * MINUTE),
    )
    expect(second).toMatchObject({
      ok: true,
      record: { state: 'pending', owner: { runId: 'run-2', attempt: 'b1' }, selection: intent },
    })
    const confirmed = await executePerformanceWindow(
      { action: 'complete', runId: 'run-2', attempt: 'b1', outcome: 'published' },
      { ...context(T + 31 * MINUTE), confirmed: () => Promise.resolve(true) },
    )
    expect(confirmed).toMatchObject({ ok: true, record: { state: 'published' } })
    // A fresh session replay publishes nothing and reports the stored outcome.
    const replay = await executePerformanceWindow(
      { action: 'claim', runId: 'fresh-session', attempt: 'c1' },
      context(T + 32 * MINUTE),
    )
    expect(replay).toMatchObject({ ok: true, replayed: true, record: { state: 'published' } })
    expect(await readPerformanceWindowRecords(automation)).toHaveLength(1)
    // Recovery after two missed periods marks only the missed instants as discarded.
    const recoveryCheckout = join(base, 'recovery-automation')
    mkdirSync(join(recoveryCheckout, '.dsh', 'backlog', 'performance'), { recursive: true })
    writeFileSync(
      performanceWindowFile(recoveryCheckout, T - 3 * DAY),
      `${JSON.stringify({ instant: T - 3 * DAY, state: 'published', outcome: 'published' })}\n`,
    )
    const recoveryConfig = { ...acceptanceConfig(), checkoutPath: recoveryCheckout }
    const recoverContext = {
      checkoutPath: recoveryCheckout,
      config: recoveryConfig,
      callerPrompt: `Task marker: ${backlogTaskMarker('performance-tuning', recoveryCheckout, registryIdOf(project))}.`,
      boundRoot: project,
      now: T + 33 * MINUTE,
    }
    const ambiguous = await executePerformanceWindow(
      { action: 'claim', runId: 'run-x' },
      recoverContext,
    )
    expect(ambiguous).toMatchObject({ ok: false, reason: 'window-ambiguous' })
    const recovered = await executePerformanceWindow({ action: 'recover' }, recoverContext)
    expect(recovered).toMatchObject({
      ok: true,
      discarded: [T - 2 * DAY, T - DAY],
    })
    expect(snapshot(project)).toEqual(projectBefore)
  })
})
