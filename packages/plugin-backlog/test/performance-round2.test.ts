import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { ToolRunContext } from '@deepseek-ai/dsh-tools'
import { afterEach, describe, expect, it } from 'vitest'
import { collectProjectEvidence as collectObservationEvidence } from '../../plugin-observability/src/host/evidence.ts'
import { parseBacklogConfig } from '../src/host/config.ts'
import type {
  Candidate,
  FrozenPublicationIntent,
  PerformanceObservation,
  ProjectEvidenceApi,
  ProjectEvidenceMeasurement,
} from '../src/host/performance-contract.ts'
import {
  collectPerformanceEvidence,
  renderPerformanceEvidence,
} from '../src/host/performance-evidence.ts'
import {
  performanceFingerprint,
  performanceLabelConflict,
  performancePublishGuard,
  publicationDigests,
  reconcilePerformanceCandidate,
  selectPerformanceFinding,
  verifyFollowUp,
} from '../src/host/performance-publication.ts'
import { rankCandidates, register } from '../src/host/performance-ranking.ts'
import {
  createPerformanceSources,
  readProjectReviewEvidence,
  readVitestMeasurements,
  readWorkflowPhaseEvidence,
  readWorkflowPhaseRecords,
} from '../src/host/performance-sources.ts'
import {
  executePerformanceWindow,
  performanceWindowKey,
  readPerformanceWindowRecords,
  recordPerformanceRejection,
} from '../src/host/performance-window.ts'
import { buildPublishTool } from '../src/host/publisher.ts'
import { backlogTaskMarker, registryIdOf } from '../src/host/schedule.ts'
import { writeIdentity } from '../src/host/state.ts'
import {
  BOUND_ROOT,
  CONFIG,
  DAY,
  frozenIntent,
  HOUR,
  MINUTE,
  T,
} from './fixtures/performance/index.ts'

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

function windowContext(overrides: Record<string, unknown> = {}) {
  return {
    checkoutPath: '/automation',
    config: CONFIG,
    callerPrompt: `Task marker: ${marker()}.`,
    boundRoot: BOUND_ROOT,
    now: T + 17 * MINUTE,
    ...overrides,
  }
}

const TITLE = '[Performance][Optimize] Workflows - review admission'
const BODY = '## 1. Expected daily impact\n\nA verified body.'
const LABELS = ['performance-optimization']

function candidate(overrides: Partial<Candidate> = {}): Candidate {
  return {
    id: 'cand',
    type: 'optimization',
    component: 'workflows',
    lossClass: 'owner-wait',
    mechanism: 'review admission',
    claim: 'direct',
    occurrences: 2,
    samples: 3,
    tasks: ['task-1'],
    sources: ['sessions'],
    baseline: { durationMs: 4 * MINUTE, source: 'comparable', attainable: true, samples: 3 },
    impact: {
      estimated: { lowerMs: 6 * MINUTE, upperMs: 6 * MINUTE },
      engineeringMs: 6 * MINUTE,
    },
    factors: { Q: { score: 2, evidence: 'q' }, A: { score: 2, evidence: 'a' } },
    coverage: 1,
    refs: ['ref:1'],
    verification: 'compare next window',
    ...overrides,
  }
}

function measurementEvidence(
  root: string,
  overrides: Partial<ProjectEvidenceMeasurement> = {},
): ProjectEvidenceMeasurement {
  return {
    root,
    window: { from: T - DAY, to: T },
    sessions: 1,
    excluded: 0,
    unlinkedChildren: 0,
    episodes: [],
    omittedEpisodes: 0,
    activeMinutes: { n: 1, p50: 30, p90: 30, p95: 30 },
    durationMinutes: { n: 1, p50: 60, p90: 60, p95: 60 },
    tokensPerEpisode: { n: 1, p50: 100, p90: 100, p95: 100 },
    toolCallsPerEpisode: { n: 1, p50: 4, p90: 4, p95: 4 },
    coverage: {
      steps: 1,
      stepsWithUsage: 1,
      messages: 1,
      messagesWithUsage: 1,
      stepCoverage: 1,
      messageCoverage: 1,
      coverage: 1,
    },
    ...overrides,
  }
}

describe('round2 schedule and window regressions', () => {
  it('supports DAILY INTERVAL and rejects unsupported RRULE parameters before schedule work', () => {
    const recurrence = (rule: string) =>
      // recurrenceOf is exercised through the public window behavior and config parser.
      parseBacklogConfig(
        JSON.stringify({
          jobs: [{ id: 'performance-tuning', enabled: true, rrule: rule }],
        }),
        '/automation',
      )
    expect(
      recurrence('DTSTART:20261214T030000Z\nRRULE:FREQ=DAILY;INTERVAL=2').jobs.find(
        (job) => job.id === 'performance-tuning',
      )?.rrule,
    ).toContain('INTERVAL=2')
    expect(() => recurrence('DTSTART:20261214T030000Z\nRRULE:FREQ=DAILY;BYDAY=MO')).toThrow(
      /supports only one UTC DTSTART/u,
    )
    expect(() => recurrence('DTSTART:20261214T030000Z\nRRULE:FREQ=WEEKLY')).toThrow(
      /supports only one UTC DTSTART/u,
    )
  })

  it('keeps old completed windows valid across a schedule change and allows recovery on the new grid', async () => {
    const quiet = (instant: number) => ({
      instant,
      state: 'quiet' as const,
      outcome: 'quiet' as const,
    })
    const first = T + DAY
    const root = tempDir('perf-schedule-')
    const automation = join(root, 'automation')
    mkdirSync(join(automation, '.dsh', 'backlog', 'performance'), { recursive: true })
    writeFileSync(
      join(automation, '.dsh', 'backlog', 'performance', `${performanceWindowKey(T)}.json`),
      JSON.stringify(quiet(T)),
    )
    const newConfig = parseBacklogConfig(
      JSON.stringify({
        jobs: [
          {
            id: 'performance-tuning',
            enabled: true,
            rrule: 'DTSTART:20261215T030000Z\nRRULE:FREQ=DAILY',
          },
        ],
      }),
      automation,
    )
    const context = {
      checkoutPath: automation,
      config: newConfig,
      callerPrompt: `Task marker: ${backlogTaskMarker('performance-tuning', automation, registryIdOf(BOUND_ROOT))}.`,
      boundRoot: BOUND_ROOT,
      now: first + MINUTE,
      runStart: first + MINUTE,
    }
    const recovered = await executePerformanceWindow({ action: 'recover' }, context)
    expect(recovered).toMatchObject({ ok: true, discarded: [] })
    const claimed = await executePerformanceWindow(
      { action: 'claim', runId: 'run-2', attempt: 'a2' },
      context,
    )
    expect(claimed).toMatchObject({ ok: true, record: { instant: first } })
  })

  it('uses FREQ=DAILY;INTERVAL=2 for consecutive deliveries and discards only a missed grid instant', async () => {
    const automation = tempDir('perf-interval-')
    const config = parseBacklogConfig(
      JSON.stringify({
        jobs: [
          {
            id: 'performance-tuning',
            enabled: true,
            rrule: 'DTSTART:20261214T030000Z\nRRULE:FREQ=DAILY;INTERVAL=2',
          },
        ],
      }),
      automation,
    )
    const context = (now: number) => ({
      checkoutPath: automation,
      config,
      callerPrompt: `Task marker: ${backlogTaskMarker('performance-tuning', automation, registryIdOf(BOUND_ROOT))}.`,
      boundRoot: BOUND_ROOT,
      now,
      runStart: now,
    })
    expect(
      await executePerformanceWindow(
        { action: 'claim', runId: 'r1', attempt: 'a1' },
        context(T + MINUTE),
      ),
    ).toMatchObject({ ok: true, record: { instant: T } })
    expect(
      await executePerformanceWindow(
        { action: 'complete', runId: 'r1', attempt: 'a1', outcome: 'quiet' },
        context(T + MINUTE),
      ),
    ).toMatchObject({ ok: true })
    expect(
      await executePerformanceWindow(
        { action: 'claim', runId: 'r2', attempt: 'a2' },
        context(T + 2 * DAY + MINUTE),
      ),
    ).toMatchObject({ ok: true, record: { instant: T + 2 * DAY } })
    expect(
      await executePerformanceWindow(
        { action: 'complete', runId: 'r2', attempt: 'a2', outcome: 'quiet' },
        context(T + 2 * DAY + MINUTE),
      ),
    ).toMatchObject({ ok: true })
    const missed = await executePerformanceWindow(
      { action: 'recover' },
      context(T + 6 * DAY + MINUTE),
    )
    expect(missed).toMatchObject({ ok: true, discarded: [T + 4 * DAY] })
  })

  it('refuses incomplete or unpublishable freeze intents and leaves the window claimed', async () => {
    const automation = tempDir('perf-freeze-p0-')
    const context = {
      checkoutPath: automation,
      config: CONFIG,
      callerPrompt: `Task marker: ${backlogTaskMarker('performance-tuning', automation, registryIdOf(BOUND_ROOT))}.`,
      boundRoot: BOUND_ROOT,
      now: T + MINUTE,
      runStart: T + MINUTE,
      callerSessionId: 'session-1',
    }
    expect(
      await executePerformanceWindow({ action: 'claim', runId: 'run-1', attempt: 'a1' }, context),
    ).toMatchObject({ ok: true })
    const occurrence = performanceWindowKey(T)
    const valid = frozenIntent({
      window: { instant: T, from: T - DAY, to: T, label: 'current' },
      title: TITLE,
      fingerprint: performanceFingerprint(TITLE),
      occurrence,
      runId: 'run-1',
      body: BODY,
      labels: LABELS,
      ...publicationDigests({ title: TITLE, body: BODY, labels: LABELS, occurrence }),
    })
    const { body: _body, labels: _labels, ...incomplete } = valid
    const commaLabel = frozenIntent({
      title: TITLE,
      occurrence,
      runId: 'run-1',
      body: BODY,
      labels: [...LABELS, 'performance-optimization,explore'],
    })
    const reservedMarker = frozenIntent({
      title: TITLE,
      occurrence,
      runId: 'run-1',
      body: `${BODY}\n<!-- dsh-studio:backlog job=performance-tuning -->`,
      labels: LABELS,
    })
    for (const bad of [
      incomplete as FrozenPublicationIntent,
      { ...valid, labels: ['Performance-Optimization'] },
      { ...valid, bodyDigest: 'a'.repeat(64) },
      { ...valid, labels: [...LABELS, CONFIG.labels.apply] },
      commaLabel,
      reservedMarker,
    ]) {
      expect(
        await executePerformanceWindow(
          { action: 'freeze', runId: 'run-1', attempt: 'a1', intent: bad },
          context,
        ),
      ).toMatchObject({ ok: false, reason: 'intent' })
      expect((await readPerformanceWindowRecords(automation))[0]?.state).toBe('claimed')
    }
    expect(
      await executePerformanceWindow(
        { action: 'freeze', runId: 'run-1', attempt: 'a1', intent: valid },
        context,
      ),
    ).toMatchObject({
      ok: true,
      record: { state: 'pending', selection: { body: BODY, labels: LABELS } },
    })
  })

  it('keeps one live attempt per session and run id until lease expiry', async () => {
    const automation = tempDir('perf-session-owner-')
    const context = (now: number, callerSessionId: string) => ({
      checkoutPath: automation,
      config: CONFIG,
      callerPrompt: `Task marker: ${backlogTaskMarker('performance-tuning', automation, registryIdOf(BOUND_ROOT))}.`,
      boundRoot: BOUND_ROOT,
      now,
      runStart: now,
      callerSessionId,
    })
    expect(
      await executePerformanceWindow(
        { action: 'claim', runId: 'same-run', attempt: 'a1', leaseTtlMs: 1_000 },
        context(T + MINUTE, 'session-1'),
      ),
    ).toMatchObject({ ok: true, record: { owner: { sessionId: 'session-1' } } })
    expect(
      await executePerformanceWindow(
        { action: 'claim', runId: 'same-run', attempt: 'a1' },
        context(T + MINUTE, 'session-2'),
      ),
    ).toMatchObject({ ok: false })
    const intent = frozenIntent({ occurrence: performanceWindowKey(T), runId: 'same-run' })
    expect(
      await executePerformanceWindow(
        { action: 'freeze', runId: 'same-run', attempt: 'a1', intent },
        context(T + MINUTE, 'session-2'),
      ),
    ).toMatchObject({ ok: false })
    expect(
      await executePerformanceWindow(
        { action: 'freeze', runId: 'same-run', attempt: 'a1', intent },
        context(T + MINUTE, 'session-1'),
      ),
    ).toMatchObject({ ok: true })
    expect(
      await executePerformanceWindow(
        { action: 'complete', runId: 'same-run', attempt: 'a1', outcome: 'quiet' },
        context(T + MINUTE, 'session-2'),
      ),
    ).toMatchObject({ ok: false })
    expect(
      await executePerformanceWindow(
        { action: 'claim', runId: 'same-run', attempt: 'a2', leaseTtlMs: 60_000 },
        context(T + 2 * MINUTE, 'session-2'),
      ),
    ).toMatchObject({
      ok: true,
      record: {
        state: 'pending',
        owner: { runId: 'same-run', attempt: 'a2', sessionId: 'session-2' },
        researchSessions: ['session-1', 'session-2'],
      },
    })
    expect(
      await executePerformanceWindow(
        {
          action: 'freeze',
          runId: 'same-run',
          attempt: 'a2',
          intent: { ...intent, runId: 'session-2' },
        },
        context(T + 2 * MINUTE, 'session-2'),
      ),
    ).toMatchObject({ ok: false, reason: 'frozen-intent' })
  })

  it('recovers cycles DAILY to INTERVAL=2 back to DAILY using the newest legacy boundary', async () => {
    const automation = tempDir('perf-cycle-')
    const base = {
      checkoutPath: automation,
      callerPrompt: `Task marker: ${backlogTaskMarker('performance-tuning', automation, registryIdOf(BOUND_ROOT))}.`,
      boundRoot: BOUND_ROOT,
    }
    const configFor = (interval: number) =>
      parseBacklogConfig(
        JSON.stringify({
          jobs: [
            {
              id: 'performance-tuning',
              enabled: true,
              rrule:
                interval === 1
                  ? 'DTSTART:20261213T030000Z\nRRULE:FREQ=DAILY'
                  : 'DTSTART:20261213T030000Z\nRRULE:FREQ=DAILY;INTERVAL=2',
            },
          ],
        }),
        automation,
      )
    const daily = configFor(1)
    const everyTwo = configFor(2)
    expect(
      await executePerformanceWindow(
        { action: 'claim', runId: 'r1', attempt: 'a1' },
        { ...base, config: daily, now: T + MINUTE, runStart: T + MINUTE },
      ),
    ).toMatchObject({ ok: true, record: { instant: T } })
    expect(
      await executePerformanceWindow(
        { action: 'complete', runId: 'r1', attempt: 'a1', outcome: 'quiet' },
        { ...base, config: daily, now: T + MINUTE, runStart: T + MINUTE },
      ),
    ).toMatchObject({ ok: true })
    expect(
      await executePerformanceWindow(
        { action: 'claim', runId: 'r2', attempt: 'a2' },
        { ...base, config: everyTwo, now: T + DAY + MINUTE, runStart: T + DAY + MINUTE },
      ),
    ).toMatchObject({ ok: true, record: { instant: T + DAY } })
    expect(
      await executePerformanceWindow(
        { action: 'complete', runId: 'r2', attempt: 'a2', outcome: 'quiet' },
        { ...base, config: everyTwo, now: T + DAY + MINUTE, runStart: T + DAY + MINUTE },
      ),
    ).toMatchObject({ ok: true })
    const back = T + 4 * DAY + MINUTE
    const recovered = await executePerformanceWindow(
      { action: 'recover' },
      { ...base, config: daily, now: back, runStart: back },
    )
    expect(recovered).toMatchObject({ ok: true, discarded: [T + 2 * DAY, T + 3 * DAY] })
    expect(
      await executePerformanceWindow(
        { action: 'claim', runId: 'r3', attempt: 'a3' },
        { ...base, config: daily, now: back, runStart: back },
      ),
    ).toMatchObject({ ok: true, record: { instant: T + 4 * DAY } })
  })

  it('rejects a pending window using the occurrence when the session id differs from the logical run id', async () => {
    const automation = tempDir('perf-reject-occurrence-')
    const context = {
      checkoutPath: automation,
      config: CONFIG,
      callerPrompt: `Task marker: ${backlogTaskMarker('performance-tuning', automation, registryIdOf(BOUND_ROOT))}.`,
      boundRoot: BOUND_ROOT,
      now: T + MINUTE,
      runStart: T + MINUTE,
      callerSessionId: 'session-1',
    }
    expect(
      await executePerformanceWindow({ action: 'claim', runId: 'run-1', attempt: 'a1' }, context),
    ).toMatchObject({ ok: true })
    const occurrence = performanceWindowKey(T)
    const intent = frozenIntent({
      occurrence,
      runId: 'run-1',
      title: TITLE,
      fingerprint: performanceFingerprint(TITLE),
      body: BODY,
      labels: LABELS,
      ...publicationDigests({ title: TITLE, body: BODY, labels: LABELS, occurrence }),
    })
    expect(
      await executePerformanceWindow(
        { action: 'freeze', runId: 'run-1', attempt: 'a1', intent },
        context,
      ),
    ).toMatchObject({ ok: true })
    expect(
      await recordPerformanceRejection({
        checkoutPath: automation,
        occurrence,
        runId: 'session-1',
        reason: 'sanitizer rejected the frozen draft: machine path',
      }),
    ).toMatchObject({
      ok: true,
      record: {
        state: 'rejected',
        selection: { runId: 'run-1' },
        rejection: expect.stringContaining('machine path'),
      },
    })
  })

  it('retains research sessions across lease handoff and completion', async () => {
    const automation = tempDir('perf-history-')
    const context = (now: number, callerSessionId: string) => ({
      checkoutPath: automation,
      config: CONFIG,
      callerPrompt: `Task marker: ${backlogTaskMarker('performance-tuning', automation, registryIdOf(BOUND_ROOT))}.`,
      boundRoot: BOUND_ROOT,
      now,
      runStart: now,
      callerSessionId,
    })
    expect(
      await executePerformanceWindow(
        { action: 'claim', runId: 'run-1', attempt: 'a1', leaseTtlMs: 1_000 },
        context(T + MINUTE, 'session-1'),
      ),
    ).toMatchObject({ ok: true })
    expect(
      await executePerformanceWindow(
        { action: 'claim', runId: 'run-2', attempt: 'a2', leaseTtlMs: 60_000 },
        context(T + 2 * MINUTE, 'session-2'),
      ),
    ).toMatchObject({
      ok: true,
      record: { state: 'claimed', researchSessions: ['session-1', 'session-2'] },
    })
    expect(
      await executePerformanceWindow(
        { action: 'complete', runId: 'run-2', attempt: 'a2', outcome: 'quiet' },
        context(T + 2 * MINUTE, 'session-2'),
      ),
    ).toMatchObject({
      ok: true,
      record: { state: 'quiet', researchSessions: ['session-1', 'session-2'] },
    })
  })

  it('recovers missed windows after an INTERVAL change with the same DTSTART', async () => {
    const automation = tempDir('perf-interval-change-')
    const daily = parseBacklogConfig(
      JSON.stringify({
        jobs: [
          {
            id: 'performance-tuning',
            enabled: true,
            rrule: 'DTSTART:20261213T030000Z\nRRULE:FREQ=DAILY',
          },
        ],
      }),
      automation,
    )
    const base = {
      checkoutPath: automation,
      callerPrompt: `Task marker: ${backlogTaskMarker('performance-tuning', automation, registryIdOf(BOUND_ROOT))}.`,
      boundRoot: BOUND_ROOT,
    }
    expect(
      await executePerformanceWindow(
        { action: 'claim', runId: 'r1', attempt: 'a1' },
        { ...base, config: daily, now: T + MINUTE, runStart: T + MINUTE },
      ),
    ).toMatchObject({ ok: true, record: { instant: T } })
    expect(
      await executePerformanceWindow(
        { action: 'complete', runId: 'r1', attempt: 'a1', outcome: 'quiet' },
        { ...base, config: daily, now: T + MINUTE, runStart: T + MINUTE },
      ),
    ).toMatchObject({ ok: true })
    const everyTwo = parseBacklogConfig(
      JSON.stringify({
        jobs: [
          {
            id: 'performance-tuning',
            enabled: true,
            rrule: 'DTSTART:20261213T030000Z\nRRULE:FREQ=DAILY;INTERVAL=2',
          },
        ],
      }),
      automation,
    )
    const later = T + 5 * DAY + MINUTE
    const recovered = await executePerformanceWindow(
      { action: 'recover' },
      { ...base, config: everyTwo, now: later, runStart: later },
    )
    expect(recovered).toMatchObject({ ok: true, discarded: [T + DAY, T + 3 * DAY] })
    expect(
      await executePerformanceWindow(
        { action: 'claim', runId: 'r2', attempt: 'a2' },
        { ...base, config: everyTwo, now: later, runStart: later },
      ),
    ).toMatchObject({ ok: true, record: { instant: T + 5 * DAY } })
  })

  it('passes the logical run id to rejection handling while the session id remains the cap run', async () => {
    const automation = tempDir('perf-publisher-logical-')
    await writeIdentity(automation, {
      appLogin: 'dsh-agent[bot]',
      ownerLogin: 'owner',
      monitorLogin: 'dsh-agent[bot]',
    })
    const rejected: Array<Record<string, unknown>> = []
    const tool = buildPublishTool({
      resolveRoot: () => automation,
      readConfig: () => CONFIG,
      token: () => Promise.resolve('ghs_app'),
      gh: {
        run: () => Promise.resolve({ exitCode: 1, stdout: '', stderr: 'unexpected external call' }),
      },
      guard: () => undefined,
      onRejected: (value) => {
        rejected.push(value)
      },
    })
    const leaked = ['C:', 'Users', 'private', 'project', 'file.ts'].join('\\')
    await expect(
      tool.execute(
        {
          job: 'performance-tuning',
          title: 'Leaked draft',
          body: `Open ${leaked} to inspect.`,
          labels: ['performance-optimization'],
          occurrence: '20261214T030000Z',
          runId: 'run-1',
        },
        {
          signal: new AbortController().signal,
          agent: { id: 'session-1' },
        } as unknown as ToolRunContext,
      ),
    ).rejects.toThrow(/machine path/u)
    expect(rejected).toMatchObject([
      {
        jobId: 'performance-tuning',
        occurrence: '20261214T030000Z',
        runId: 'session-1',
        logicalRunId: 'run-1',
        rule: 'machine path',
      },
    ])
  })

  it('rejects a trailing-space frozen title, stores safe replay text, and records terminal sanitizer rejection', async () => {
    const automation = tempDir('perf-freeze-')
    const context = (now: number, config = CONFIG) => ({
      checkoutPath: automation,
      config,
      callerPrompt: `Task marker: ${backlogTaskMarker('performance-tuning', automation, registryIdOf(BOUND_ROOT))}.`,
      boundRoot: BOUND_ROOT,
      now,
      runStart: now,
    })
    expect(
      await executePerformanceWindow(
        { action: 'claim', runId: 'run-1', attempt: 'a1' },
        context(T + MINUTE),
      ),
    ).toMatchObject({ ok: true })
    const occurrence = performanceWindowKey(T)
    const badTitle = `${TITLE} `
    const bad = frozenIntent({
      window: { instant: T, from: T - DAY, to: T, label: 'current' },
      title: badTitle,
      fingerprint: performanceFingerprint(badTitle),
      occurrence,
      runId: 'run-1',
      ...publicationDigests({ title: badTitle, body: BODY, labels: LABELS, occurrence }),
    })
    const refused = await executePerformanceWindow(
      { action: 'freeze', runId: 'run-1', attempt: 'a1', intent: bad },
      context(T + 2 * MINUTE),
    )
    expect(refused).toMatchObject({ ok: false, reason: 'intent' })
    expect(await readPerformanceWindowRecords(automation)).toMatchObject([{ state: 'claimed' }])
    const safe = frozenIntent({
      window: { instant: T, from: T - DAY, to: T, label: 'current' },
      title: TITLE,
      fingerprint: performanceFingerprint(TITLE),
      occurrence,
      runId: 'run-1',
      body: BODY,
      labels: LABELS,
      ...publicationDigests({ title: TITLE, body: BODY, labels: LABELS, occurrence }),
    })
    const frozen = await executePerformanceWindow(
      { action: 'freeze', runId: 'run-1', attempt: 'a1', intent: safe },
      context(T + 3 * MINUTE),
    )
    expect(frozen).toMatchObject({
      ok: true,
      record: { state: 'pending', selection: { body: BODY, labels: LABELS, title: TITLE } },
    })
    const rejected = await recordPerformanceRejection({
      checkoutPath: automation,
      occurrence,
      runId: 'run-1',
      reason: 'sanitizer rejected the frozen draft: machine path',
    })
    expect(rejected).toMatchObject({
      ok: true,
      record: {
        state: 'rejected',
        rejection: 'sanitizer rejected the frozen draft: machine path',
        selection: { candidateId: safe.candidateId, bodyDigest: safe.bodyDigest },
      },
    })
    expect(
      await executePerformanceWindow(
        { action: 'claim', runId: 'run-2', attempt: 'a2' },
        context(T + DAY + MINUTE),
      ),
    ).toMatchObject({ ok: true, record: { instant: T + DAY } })
  })
})

describe('round2 publication, follow-up, and size-cap regressions', () => {
  it('suppresses a same-fingerprint criteria conflict and selects the next candidate or the measurement remainder', () => {
    const strict = reconcilePerformanceCandidate(
      candidate({ interval: '7d', acceptance: ['admission below 2 minutes'] }),
      {
        issues: [
          {
            number: 3,
            title: '[Performance][Optimize] Workflows - review admission',
            author: 'app-bot',
            appAuthor: true,
            state: 'OPEN',
            interval: '30d',
          },
        ],
      },
    )
    expect(strict).toMatchObject({ status: 'covered', action: 'none' })
    expect(strict.reason).toContain('different interval or acceptance criteria')

    const first = register([candidate({ id: 'first', interval: '7d' })])[0]
    const second = register([candidate({ id: 'second', mechanism: 'fixture loading' })])[0]
    if (first === undefined || second === undefined) return
    const ranking = {
      mode: 'estimated' as const,
      band: ['first', 'second'],
      order: [first, second],
      fullOrder: [first, second],
      winner: first,
      throughput: [],
    }
    const selected = selectPerformanceFinding({
      ranking,
      entries: [first, second],
      reconciliations: [
        { ...strict, candidateId: 'first' },
        {
          candidateId: 'second',
          identity: 'optimization:workflows:fixture loading',
          status: 'eligible',
          action: 'create',
          coverage: 'none',
          reason: 'eligible',
          references: [],
        },
      ],
    })
    expect(selected).toMatchObject({ outcome: 'optimization', candidateId: 'second' })

    const gapCandidate: Candidate = {
      id: 'gap',
      type: 'measurement-gap',
      component: 'workflows',
      lossClass: 'owner-wait',
      mechanism: 'measure review request-to-admission latency',
      claim: 'direct',
      occurrences: 2,
      samples: 3,
      tasks: [],
      sources: ['sessions'],
      impact: {},
      factors: {},
      refs: ['gap:1'],
      coverage: 0.5,
      gap: {
        id: 'gap-1',
        exposureMs: 20 * MINUTE,
        coverage: { kind: 'duration', value: 0.5 },
        blockedDecision: 'decide whether to optimize review admission',
        missingMeasurement: 'review request-to-admission latency',
        checkedSources: ['sessions'],
        acceptance: ['measure the full latency for one comparable window'],
      },
    }
    const gapEntry = register([gapCandidate])[0]
    if (gapEntry === undefined) return
    const gapSelected = selectPerformanceFinding({
      ranking: {
        mode: 'estimated',
        band: ['gap'],
        order: [gapEntry],
        fullOrder: [gapEntry],
        throughput: [],
      },
      entries: [gapEntry],
      reconciliations: [
        {
          candidateId: 'gap',
          identity: 'measurement-gap:workflows:admission queue wait',
          status: 'uncovered-remainder',
          action: 'create',
          coverage: 'partial',
          reason: 'proven remainder',
          references: ['private:partial'],
          uncoveredRemainder: {
            mechanism: 'admission queue wait',
            acceptance: ['queue wait below 5 minutes'],
            exposureMs: 10 * MINUTE,
            knownDurationsMs: 10 * MINUTE,
          },
        },
      ],
    })
    expect(gapSelected.outcome).toBe('measurement-gap')
    expect(gapSelected.title).toBe('[Performance][Measure] workflows - admission queue wait')
    expect(gapSelected.fingerprint).toBe(performanceFingerprint(gapSelected.title ?? ''))
    expect(gapSelected.gap?.missingMeasurement).toBe('admission queue wait')
    expect(gapSelected.gap?.acceptance).toEqual(['queue wait below 5 minutes'])
    expect(gapSelected.acceptance).toEqual(['queue wait below 5 minutes'])
  })

  it('does not equate a two-word overlap or let unrelated PRs suppress findings, while ordinary equivalents still match', () => {
    const wrong = reconcilePerformanceCandidate(
      candidate({ mechanism: 'review admission latency' }),
      {
        issues: [
          {
            number: 1,
            title: '[Performance][Optimize] Workflows - review completion latency',
            author: 'app-bot',
            appAuthor: true,
            state: 'OPEN',
          },
        ],
      },
    )
    expect(wrong).toMatchObject({ status: 'eligible', action: 'create' })
    const equivalent = reconcilePerformanceCandidate(candidate({ mechanism: 'review admission' }), {
      issues: [
        {
          number: 2,
          title: '[Performance][Optimize] Workflows - reduce review admission latency',
          author: 'app-bot',
          appAuthor: true,
          state: 'OPEN',
        },
      ],
    })
    expect(equivalent).toMatchObject({
      status: 'eligible',
      action: 'comment',
      canonicalIssue: 2,
      canonicalTitle: '[Performance][Optimize] Workflows - reduce review admission latency',
    })
    const ordinary = reconcilePerformanceCandidate(candidate({ mechanism: 'review admission' }), {
      issues: [
        {
          number: 3,
          title: 'Slow reviews',
          body: 'review admission in workflows blocks owners',
          author: 'owner',
          appAuthor: false,
          state: 'OPEN',
        },
      ],
    })
    expect(ordinary).toMatchObject({ status: 'foreign-equivalent', action: 'none' })
    const unrelatedPR = reconcilePerformanceCandidate(
      candidate({ mechanism: 'review admission latency', interval: '7d' }),
      {
        pullRequests: [
          {
            number: 9,
            title: 'Optimize Testing - fixture loading',
            type: 'optimization',
            association: 'certain',
          },
        ],
      },
    )
    expect(unrelatedPR).toMatchObject({ status: 'eligible', action: 'create' })
    const criteriaPR = reconcilePerformanceCandidate(
      candidate({ mechanism: 'review admission latency', interval: '7d' }),
      {
        pullRequests: [
          {
            number: 10,
            title: 'Optimize Workflows - review admission latency',
            type: 'optimization',
            component: 'workflows',
            mechanism: 'review admission latency',
            interval: '30d',
            association: 'certain',
          },
        ],
      },
    )
    expect(criteriaPR).toMatchObject({ status: 'eligible', action: 'create' })
  })

  it('honors every acceptance minimum form and chooses the largest requirement', () => {
    const target = {
      candidateId: 'cand',
      baselineMs: 10 * MINUTE,
      targetMs: 5 * MINUTE,
      acceptance: ['minimum of 3 independent observations'],
    }
    expect(
      verifyFollowUp(target, { comparable: true, observedMs: 4 * MINUTE, samples: 2 }).status,
    ).toBe('pending')
    expect(
      verifyFollowUp(target, { comparable: true, observedMs: 4 * MINUTE, samples: 3 }).status,
    ).toBe('improved')
    expect(
      verifyFollowUp(
        { ...target, acceptance: ['at least 3 comparable runs', 'minimum of 5 independent forms'] },
        { comparable: true, observedMs: 4 * MINUTE, samples: 4 },
      ).status,
    ).toBe('pending')
    expect(
      verifyFollowUp(
        { ...target, acceptance: ['at least 3 comparable runs', 'minimum of 5 independent forms'] },
        { comparable: true, observedMs: 4 * MINUTE, samples: 5 },
      ).status,
    ).toBe('improved')
  })

  it('rejects required label conflicts with every owner label and exact case variants in drafts', async () => {
    for (const key of ['approval', 'explore', 'propose', 'apply'] as const) {
      const config = {
        ...CONFIG,
        labels: { ...CONFIG.labels, [key]: 'performance-optimization' },
      }
      expect(performanceLabelConflict(config)).toContain(`labels.${key}`)
      const refusal = await performancePublishGuard({
        root: '/automation',
        config,
        jobId: 'performance-tuning',
        title: TITLE,
        body: BODY,
        labels: LABELS,
        occurrence: '20261214T030000Z',
        runId: 'run-1',
      })
      expect(refusal).toContain(`labels.${key}`)
    }
    const draftConflict = await performancePublishGuard({
      root: '/automation',
      config: CONFIG,
      jobId: 'performance-tuning',
      title: TITLE,
      body: BODY,
      labels: [...LABELS, CONFIG.labels.apply],
      occurrence: '20261214T030000Z',
      runId: 'run-1',
    })
    expect(draftConflict).toContain('owner label')
    expect(draftConflict).toContain('labels.apply')
    const caseRefusal = await performancePublishGuard({
      root: '/automation',
      config: CONFIG,
      jobId: 'performance-tuning',
      title: TITLE,
      body: BODY,
      labels: ['Performance-Optimization'],
      occurrence: '20261214T030000Z',
      runId: 'run-1',
    })
    expect(caseRefusal).toContain('lower-case')
  })

  it('bounds the rendered response with the same compact serialization and trims diagnostics when no candidate fits', async () => {
    const observation = (index: number): PerformanceObservation => ({
      id: `cand-${String(index)}`,
      component: 'workflows',
      lossClass: 'workflow-phase',
      mechanism: 'phase',
      source: 'workflows',
      durations: [MINUTE * (index + 1)],
      runId: `run-${String(index)}`,
      samples: 1,
      occurrences: 1,
      coverage: 1,
      baseline: { durationMs: MINUTE, source: 'comparable', attainable: true },
      ownerWaits: [
        { from: T - 2 * MINUTE, to: T - MINUTE, recoverableMs: MINUTE, basis: 'estimated' },
      ],
      factors: { Q: { score: 2, evidence: 'q' }, A: { score: 2, evidence: 'a' } },
      verification: 'compare next window',
      refs: [`ref:${String(index)}`],
    })
    const deps = (maxBytes: number, observations: readonly PerformanceObservation[]) => ({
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
      maxBytes,
      isDirectory: () => true,
    })
    const many = await collectPerformanceEvidence(
      { window: 'previous' },
      deps(
        6000,
        Array.from({ length: 30 }, (_, index) => observation(index)),
      ),
    )
    expect(many.ok).toBe(true)
    expect(renderPerformanceEvidence(many).length).toBeLessThanOrEqual(6000)
    const diagnosticsOnly = await collectPerformanceEvidence({ window: 'previous' }, deps(1000, []))
    expect(diagnosticsOnly.ok).toBe(true)
    expect(renderPerformanceEvidence(diagnosticsOnly).length).toBeLessThanOrEqual(1000)
  })
})

describe('round2 production source regressions', () => {
  it('attributes a boundary-crossing phase and review to one occurrence while clipping both durations', async () => {
    const project = tempDir('perf-boundary-')
    mkdirSync(join(project, '.dsh', 'workflows', 'events'), { recursive: true })
    mkdirSync(join(project, '.dsh', 'workflows', 'records', 'task-review', 'change'), {
      recursive: true,
    })
    mkdirSync(join(project, '.dsh', 'workflows', 'runs'), { recursive: true })
    writeFileSync(
      join(project, '.dsh', 'workflows', 'events', 's1.jsonl'),
      `${JSON.stringify({
        v: 1,
        session: 'research-1',
        kind: 'agent/step-phases',
        phases: [{ phase: 'tool:read', start: T - 30 * MINUTE, end: T + 30 * MINUTE }],
      })}\n${JSON.stringify({
        v: 1,
        session: 'owner-1',
        kind: 'agent/step-phases',
        phases: [{ phase: 'tool:write', start: T - 30 * MINUTE, end: T + 30 * MINUTE }],
      })}\n`,
    )
    writeFileSync(
      join(project, '.dsh', 'workflows', 'records', 'task-review', 'change', 'record.json'),
      JSON.stringify({
        definition: 'task-review',
        change: 'change',
        phase: 'task',
        time: new Date(T - 30 * MINUTE).toISOString(),
        settledAt: new Date(T + 10 * MINUTE).toISOString(),
        session: 'owner-1',
      }),
    )
    writeFileSync(
      join(project, '.dsh', 'workflows', 'runs', 'run-1.json'),
      JSON.stringify({
        definition: { id: 'task-review' },
        context: { name: 'change' },
        steps: [
          {
            phases: {
              requestedAt: T - 30 * MINUTE,
              verdictAt: T + 10 * MINUTE,
              settledAt: T + 30 * MINUTE,
            },
          },
        ],
      }),
    )
    const before = { root: project, from: T - 2 * HOUR, to: T, exclude: ['research-1'] }
    const after = { root: project, from: T, to: T + 2 * HOUR, exclude: ['research-1'] }
    const phasesBefore = await readWorkflowPhaseRecords(before)
    const phasesAfter = await readWorkflowPhaseRecords(after)
    expect(phasesBefore).toMatchObject([
      { runId: 'owner-1', startedAt: T - 30 * MINUTE, completedAt: T, occurrences: 1 },
    ])
    expect(phasesAfter).toMatchObject([
      { runId: 'owner-1', startedAt: T, completedAt: T + 30 * MINUTE, occurrences: 0 },
    ])
    const reviewsBefore = (await readProjectReviewEvidence(before)).records
    const reviewsAfter = (await readProjectReviewEvidence(after)).records
    expect(reviewsBefore[0]).toMatchObject({
      requestedAt: T - 30 * MINUTE,
      publishedAt: T + 10 * MINUTE,
      completedAt: T + 30 * MINUTE,
    })
    expect(reviewsBefore[0]?.limitations).toBeUndefined()
    expect(reviewsAfter[0]).toMatchObject({
      requestedAt: T - 30 * MINUTE,
      completedAt: T + 30 * MINUTE,
    })
    const source = createPerformanceSources({
      workflowPhases: readWorkflowPhaseEvidence,
      reviewRecords: readProjectReviewEvidence,
    })
    const beforeRead = await source.find((entry) => entry.name === 'workflows')?.read(before)
    expect(beforeRead).toMatchObject({ ok: true, observations: [{ occurrences: 1 }] })
    const reviewBefore = await source.find((entry) => entry.name === 'reviews')?.read(before)
    const reviewAfter = await source.find((entry) => entry.name === 'reviews')?.read(after)
    expect(reviewBefore).toMatchObject({ ok: true, observations: [{ occurrences: 1 }] })
    expect(reviewAfter).toMatchObject({ ok: true, observations: [{ occurrences: 0 }] })
  })

  it('distinguishes an empty journal, partial corrupt entries, and an unreadable directory without path leaks', async () => {
    const project = tempDir('perf-journal-')
    mkdirSync(join(project, '.dsh', 'workflows', 'events'), { recursive: true })
    const empty = await readWorkflowPhaseEvidence({
      root: project,
      from: T - DAY,
      to: T,
      exclude: [],
    })
    expect(empty).toMatchObject({ records: [] })
    expect(empty.limitations).toBeUndefined()
    writeFileSync(join(project, '.dsh', 'workflows', 'events', 'bad.jsonl'), '{not json}\n')
    const partial = await readWorkflowPhaseEvidence({
      root: project,
      from: T - DAY,
      to: T,
      exclude: [],
    })
    expect(partial.records).toEqual([])
    expect(partial.limitations?.[0]).toContain('unreadable')
    rmSync(join(project, '.dsh', 'workflows', 'events'), { recursive: true, force: true })
    writeFileSync(join(project, '.dsh', 'workflows', 'events'), 'not a directory')
    await expect(
      readWorkflowPhaseEvidence({ root: project, from: T - DAY, to: T, exclude: [] }),
    ).rejects.toThrow('workflow journal directory is unreadable')
    mkdirSync(join(project, '.dsh', 'backlog', 'performance'), { recursive: true })
    writeFileSync(join(project, '.dsh', 'backlog', 'performance', 'bad.json'), '{not json}')
    await expect(readPerformanceWindowRecords(project)).rejects.toThrow(
      'performance window record "bad.json" is not valid JSON',
    )
    const window = await executePerformanceWindow(
      { action: 'read' },
      windowContext({
        checkoutPath: project,
        callerPrompt: `Task marker: ${backlogTaskMarker('performance-tuning', project, registryIdOf(BOUND_ROOT))}.`,
      }),
    )
    expect(window).toMatchObject({ ok: false, reason: 'journal' })
    if (!window.ok) {
      expect(window.remedy).not.toContain(project)
      expect(window.remedy).not.toContain('perf-journal-')
    }
  })

  it('reports missing diagnostics for empty session distributions and reads real Vitest reports', async () => {
    const project = tempDir('perf-sources-')
    const api: ProjectEvidenceApi = {
      collectProjectEvidence: () =>
        Promise.resolve({
          ok: true,
          evidence: measurementEvidence(project, {
            durationMinutes: { n: 0, p50: 0, p90: 0, p95: 0 },
          }),
        }),
    }
    const sources = createPerformanceSources({
      projectEvidence: api,
      testMeasurements: readVitestMeasurements,
    })
    const sessions = await sources
      .find((entry) => entry.name === 'sessions')
      ?.read({
        root: project,
        from: T - DAY,
        to: T,
        exclude: [],
      })
    expect(sessions).toMatchObject({ ok: true })
    if (sessions?.ok === true) {
      expect(sessions.diagnostics?.map((entry) => entry.area)).toContain(
        'sessions:episode-duration',
      )
    }
    mkdirSync(join(project, '.vitest', 'json'), { recursive: true })
    writeFileSync(
      join(project, '.vitest', 'json', 'output.json'),
      JSON.stringify({
        startTime: T - 10 * MINUTE,
        testResults: [
          { name: 'packages/a.test.ts', startTime: T - 10 * MINUTE, endTime: T - 5 * MINUTE },
          { name: 'packages/b.test.ts', startTime: T - 10 * MINUTE, endTime: T - 6 * MINUTE },
        ],
      }),
    )
    const tests = await readVitestMeasurements({
      root: project,
      from: T - HOUR,
      to: T,
      exclude: [],
    })
    expect(tests).toMatchObject({
      records: [
        { id: 'tests:vitest', durations: [5 * MINUTE], occurrences: 1 },
        { id: 'tests:vitest', durations: [4 * MINUTE], occurrences: 1 },
      ],
    })
    const testsBefore = await readVitestMeasurements({
      root: project,
      from: T - 2 * HOUR,
      to: T - 8 * MINUTE,
      exclude: [],
    })
    expect(testsBefore).toMatchObject({
      records: [
        { durations: [2 * MINUTE], occurrences: 1 },
        { durations: [2 * MINUTE], occurrences: 1 },
      ],
    })
  })

  it('does not replace comparative sample sizes with seven-day direct samples', async () => {
    const primary: PerformanceObservation = {
      id: 'cand',
      component: 'workflows',
      lossClass: 'owner-wait',
      mechanism: 'review admission',
      source: 'sessions',
      durations: [10 * MINUTE],
      runId: 'current-run',
      samples: 1,
      occurrences: 1,
      claim: 'comparative',
      baselineSamples: 10,
      baseline: { durationMs: 6 * MINUTE, source: 'controlled', attainable: true, samples: 10 },
      ownerWaits: [{ from: T - 12 * MINUTE, to: T, recoverableMs: 4 * MINUTE, basis: 'estimated' }],
      factors: { Q: { score: 2, evidence: 'q' }, A: { score: 2, evidence: 'a' } },
      coverage: 1,
      verification: 'compare next window',
    }
    const recent: PerformanceObservation[] = Array.from({ length: 9 }, (_, index) => ({
      ...primary,
      runId: `old-direct-${String(index)}`,
      claim: 'direct',
      durations: [10 * MINUTE],
      baseline: undefined,
    }))
    const source = {
      name: 'sessions' as const,
      required: true,
      read: (query: { from: number; to: number }) =>
        Promise.resolve({
          ok: true as const,
          observations: query.to - query.from > DAY ? [...recent, primary] : [primary],
        }),
    }
    const result = await collectPerformanceEvidence(
      { window: 'current' },
      {
        boundRoot: BOUND_ROOT,
        automationCheckout: '/automation',
        config: CONFIG,
        callerPrompt: `Task marker: ${marker()}.`,
        now: T + 17 * MINUTE,
        records: [],
        sources: [source],
        isDirectory: () => true,
      },
    )
    expect(result.ok).toBe(true)
    if (!result.ok) return
    const entry = result.candidates.find((item) => item.id === 'cand')
    expect(entry?.claim).toBe('comparative')
    expect(entry?.samples).toBe(1)
    expect(entry?.gate).toContain('insufficient-samples')
  })

  it('converts raw repeated observations into an evidence-backed optimization or a bounded measurement gap', async () => {
    const rawSource = (observations: readonly PerformanceObservation[]) => ({
      name: 'workflows' as const,
      required: false,
      read: () => Promise.resolve({ ok: true as const, observations }),
    })
    const optimizing = await collectPerformanceEvidence(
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
            read: () => Promise.resolve({ ok: true as const, observations: [] }),
          },
          rawSource([
            {
              id: 'workflows:phase:review',
              component: 'workflows',
              lossClass: 'workflow-phase',
              mechanism: 'review',
              source: 'workflows',
              durations: [12 * MINUTE],
              runId: 'run-1',
              occurrences: 1,
            },
            {
              id: 'workflows:phase:review',
              component: 'workflows',
              lossClass: 'workflow-phase',
              mechanism: 'review',
              source: 'workflows',
              durations: [10 * MINUTE],
              runId: 'run-2',
              occurrences: 1,
            },
            {
              id: 'workflows:phase:review',
              component: 'workflows',
              lossClass: 'workflow-phase',
              mechanism: 'review',
              source: 'workflows',
              durations: [11 * MINUTE],
              runId: 'run-3',
              occurrences: 1,
            },
          ]),
        ],
        isDirectory: () => true,
      },
    )
    expect(optimizing.ok).toBe(true)
    if (!optimizing.ok) return
    expect(optimizing.mode).toBe('insufficient')
    expect(optimizing.candidates[0]).toMatchObject({
      type: 'optimization',
      level: 'measured',
      baseline: { source: 'comparable', durationMs: 10 * MINUTE },
      gate: expect.arrayContaining(['owner-unmeasured', 'cause-confidence', 'verification']),
    })
    expect(optimizing.candidates[0]?.impact?.estimated).toBeUndefined()
    const gap = await collectPerformanceEvidence(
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
            ...rawSource([
              {
                id: 'sessions:episode-duration',
                component: 'sessions',
                lossClass: 'session-duration',
                mechanism: 'episode duration',
                source: 'sessions',
                durations: [],
                percentiles: { p50: 12 * MINUTE, p90: 14 * MINUTE, p95: 15 * MINUTE },
                occurrences: 1,
                samples: 3,
                coverage: 1,
              },
            ]),
            name: 'sessions' as const,
          },
        ],
        isDirectory: () => true,
      },
    )
    expect(gap.ok).toBe(true)
    if (!gap.ok) return
    expect(gap.candidates[0]?.type).toBe('optimization')
    expect(gap.candidates[0]?.gap).toBeUndefined()
    expect(gap.mode).toBe('insufficient')
  })

  it('keeps a single 1ms observation as a private signal instead of creating a measurement gap', async () => {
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
            read: () =>
              Promise.resolve({
                ok: true as const,
                observations: [
                  {
                    id: 'sessions:episode-duration',
                    component: 'sessions',
                    lossClass: 'session-duration',
                    mechanism: 'episode duration',
                    source: 'sessions',
                    unit: 'ms',
                    durations: [],
                    percentiles: { p50: 1, p90: 1, p95: 1 },
                    occurrences: 1,
                    samples: 1,
                    coverage: 1,
                  },
                ],
              }),
          },
        ],
        isDirectory: () => true,
      },
    )
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.mode).toBe('insufficient')
    const entry = result.candidates[0]
    expect(entry?.type).toBe('optimization')
    expect(entry?.gap).toBeUndefined()
    expect(entry?.level).not.toBe('verified')
    const selection = selectPerformanceFinding({
      ranking: rankCandidates(register(result.candidates)),
      entries: register(result.candidates),
      reconciliations: [],
    })
    expect(selection.outcome).toBe('quiet')
  })

  it('keeps tokens and tool calls as resources and ranks only measured durations', async () => {
    const base = T - DAY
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
            read: () =>
              Promise.resolve({
                ok: true as const,
                observations: [
                  {
                    id: 'sessions:episode-tokens',
                    component: 'sessions',
                    lossClass: 'session-resource',
                    mechanism: 'episode-tokens',
                    source: 'sessions',
                    unit: 'tokens',
                    durations: [],
                    percentiles: { p50: 100_000, p90: 100_000, p95: 100_000 },
                    occurrences: 1,
                    samples: 1,
                    coverage: 1,
                  },
                  {
                    id: 'sessions:episode-tool-calls',
                    component: 'sessions',
                    lossClass: 'session-resource',
                    mechanism: 'episode-tool-calls',
                    source: 'sessions',
                    unit: 'calls',
                    durations: [],
                    percentiles: { p50: 25, p90: 25, p95: 25 },
                    occurrences: 1,
                    samples: 1,
                    coverage: 1,
                  },
                ],
              }),
          },
          {
            name: 'workflows' as const,
            required: false,
            read: () =>
              Promise.resolve({
                ok: true as const,
                observations: [
                  {
                    id: 'workflows:phase:review',
                    component: 'workflows',
                    lossClass: 'owner-wait',
                    mechanism: 'review admission',
                    source: 'workflows',
                    unit: 'ms',
                    durations: [10 * MINUTE],
                    occurrences: 2,
                    samples: 3,
                    baseline: {
                      durationMs: 6 * MINUTE,
                      source: 'controlled',
                      attainable: true,
                      samples: 3,
                    },
                    ownerWaits: [
                      {
                        from: base - 12 * MINUTE,
                        to: base,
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
                            candidateId: 'workflows:phase:review',
                            baselineMs: 6 * MINUTE,
                          },
                        ],
                      },
                    ],
                    factors: {
                      Q: { score: 2, evidence: 'coverage 1, three samples' },
                      A: { score: 2, evidence: 'controlled baseline' },
                    },
                    coverage: 1,
                    verification: 'compare next comparable window',
                    refs: ['ref:review'],
                  },
                ],
              }),
          },
        ],
        isDirectory: () => true,
      },
    )
    expect(result.ok).toBe(true)
    if (!result.ok) return
    const tokens = result.candidates.find((entry) => entry.id === 'sessions:episode-tokens')
    const calls = result.candidates.find((entry) => entry.id === 'sessions:episode-tool-calls')
    expect(tokens).toMatchObject({
      unit: 'tokens',
      impact: { resources: [{ unit: 'tokens', observed: 100_000 }] },
    })
    expect(tokens?.percentiles).toBeUndefined()
    expect(tokens?.measuredExcessMs).toBeUndefined()
    expect(calls).toMatchObject({
      unit: 'calls',
      impact: { resources: [{ unit: 'calls', observed: 25 }] },
    })
    expect(calls?.percentiles).toBeUndefined()
    const entries = register(result.candidates)
    const ranking = rankCandidates(entries)
    expect(ranking.winner?.candidate.id).toBe('workflows:phase:review')
    expect(ranking.order.map((entry) => entry.candidate.id)).not.toContain(
      'sessions:episode-tokens',
    )
    expect(ranking.order.map((entry) => entry.candidate.id)).not.toContain(
      'sessions:episode-tool-calls',
    )
  })

  it('rejects criteria conflicts hidden only in issue body text and unrelated active changes', () => {
    const candidate = {
      id: 'strict-body',
      type: 'optimization' as const,
      component: 'workflows',
      lossClass: 'owner-wait',
      mechanism: 'admission wait',
      claim: 'direct' as const,
      occurrences: 2,
      samples: 3,
      tasks: ['task-1'],
      sources: ['sessions'],
      interval: '7d',
      acceptance: ['admission below 2 minutes'],
      baseline: {
        durationMs: 4 * MINUTE,
        source: 'controlled' as const,
        attainable: true,
        samples: 3,
      },
      impact: {
        confirmed: { lowerMs: 6 * MINUTE, upperMs: 6 * MINUTE },
        engineeringMs: 6 * MINUTE,
      },
      factors: { Q: { score: 2 as const, evidence: 'q' }, A: { score: 2 as const, evidence: 'a' } },
      coverage: 1,
      refs: ['ref:strict'],
      verification: 'compare next window',
    }
    const conflict = reconcilePerformanceCandidate(candidate, {
      appLogin: 'app-bot',
      issues: [
        {
          number: 1,
          title: '[Performance][Optimize] Workflows - admission wait',
          body: 'Interval: 30d. Target: admission below 5 minutes.',
          author: 'app-bot',
          appAuthor: true,
          state: 'OPEN',
        },
      ],
    })
    expect(conflict).toMatchObject({ status: 'covered', action: 'none' })
    expect(conflict.reason).toContain('different interval or acceptance criteria')
    const bodyMatch = reconcilePerformanceCandidate(candidate, {
      appLogin: 'app-bot',
      issues: [
        {
          number: 2,
          title: '[Performance][Optimize] Workflows - admission wait',
          body: 'Interval: 7d. Target: admission below 2 minutes.',
          author: 'app-bot',
          appAuthor: true,
          state: 'OPEN',
        },
      ],
    })
    expect(bodyMatch).toMatchObject({ status: 'eligible', action: 'comment', canonicalIssue: 2 })
    const unrelatedChange = reconcilePerformanceCandidate(candidate, {
      activeChanges: [{ name: 'some-unrelated-change', coverage: 'full' }],
    })
    expect(unrelatedChange).toMatchObject({ status: 'eligible', action: 'create' })
    const unconfirmedChange = reconcilePerformanceCandidate(candidate, {
      activeChanges: [
        {
          name: 'review-admission-change',
          type: 'optimization',
          component: 'workflows',
          mechanism: 'admission wait',
          coverage: 'full',
        },
      ],
    })
    expect(unconfirmedChange).toMatchObject({ status: 'eligible', action: 'create' })
    const unconfirmedPrivate = reconcilePerformanceCandidate(candidate, {
      privateRecords: [
        {
          id: 'private-without-criteria',
          component: 'workflows',
          mechanism: 'admission wait',
          coverage: 'full',
        },
      ],
    })
    expect(unconfirmedPrivate).toMatchObject({ status: 'eligible', action: 'create' })
    const bodyConflictPR = reconcilePerformanceCandidate(candidate, {
      pullRequests: [
        {
          number: 7,
          title: 'Optimize Workflows - admission wait',
          body: 'Interval: 30d. Target: admission below 5 minutes.',
          type: 'optimization',
          component: 'workflows',
          mechanism: 'admission wait',
          association: 'certain',
        },
      ],
    })
    expect(bodyConflictPR).toMatchObject({ status: 'eligible', action: 'create' })
  })

  it('checks all full coverages before partial remainders and selection keeps remainder mechanism and acceptance', () => {
    const base = {
      id: 'remainder',
      type: 'optimization' as const,
      component: 'workflows',
      lossClass: 'owner-wait',
      mechanism: 'admission wait',
      claim: 'direct' as const,
      occurrences: 2,
      samples: 3,
      interval: '7d',
      acceptance: ['admission below 2 minutes'],
      tasks: ['task-1'],
      sources: ['sessions'],
      baseline: {
        durationMs: 4 * MINUTE,
        source: 'controlled' as const,
        attainable: true,
        samples: 3,
      },
      impact: {
        confirmed: { lowerMs: 6 * MINUTE, upperMs: 6 * MINUTE },
        engineeringMs: 6 * MINUTE,
      },
      factors: { Q: { score: 2 as const, evidence: 'q' }, A: { score: 2 as const, evidence: 'a' } },
      coverage: 1,
      refs: ['ref:remainder'],
      verification: 'compare next window',
    }
    const full = {
      name: 'full-change',
      type: 'optimization' as const,
      component: 'workflows',
      mechanism: 'admission wait',
      interval: '7d',
      acceptance: ['admission below 2 minutes'],
      coverage: 'full' as const,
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
    for (const activeChanges of [
      [partial, full],
      [full, partial],
    ]) {
      expect(reconcilePerformanceCandidate(base, { activeChanges })).toMatchObject({
        status: 'covered',
        action: 'none',
        coverage: 'full',
      })
    }
    const entry = register([base])[0]
    expect(entry).toBeDefined()
    if (entry === undefined) return
    const reconciliation = reconcilePerformanceCandidate(base, {
      activeChanges: [partial, full],
    })
    const remainder = reconcilePerformanceCandidate(base, {
      activeChanges: [partial],
    })
    expect(remainder).toMatchObject({
      status: 'uncovered-remainder',
      action: 'create',
      uncoveredRemainder: {
        mechanism: 'queue scheduling wait',
        acceptance: ['queue wait below 1 minute'],
      },
    })
    expect(reconciliation.action).toBe('none')
    for (const activeChanges of [[partial], [partial, full]]) {
      const r = reconcilePerformanceCandidate(base, { activeChanges })
      const ranking = {
        mode: 'confirmed' as const,
        band: ['remainder'],
        order: [entry],
        fullOrder: [entry],
        throughput: [],
        winner: entry,
      }
      const selected = selectPerformanceFinding({
        ranking,
        entries: [entry],
        reconciliations: [r],
      })
      if (activeChanges.length === 1) {
        expect(selected).toMatchObject({
          outcome: 'optimization',
          action: 'create',
          mechanism: 'queue scheduling wait',
          acceptance: ['queue wait below 1 minute'],
          title: '[Performance][Optimize] workflows - queue scheduling wait',
        })
      } else {
        expect(selected).toMatchObject({ outcome: 'quiet' })
      }
    }
  })

  it('does not select a noncanonical app-authored equivalent issue for a comment and picks the next candidate', () => {
    const first = {
      id: 'first',
      type: 'optimization' as const,
      component: 'workflows',
      lossClass: 'owner-wait',
      mechanism: 'admission wait',
      claim: 'direct' as const,
      occurrences: 2,
      samples: 3,
      tasks: ['task-1'],
      sources: ['sessions'],
      baseline: {
        durationMs: 4 * MINUTE,
        source: 'controlled' as const,
        attainable: true,
        samples: 3,
      },
      impact: {
        confirmed: { lowerMs: 6 * MINUTE, upperMs: 6 * MINUTE },
        engineeringMs: 6 * MINUTE,
      },
      factors: { Q: { score: 2 as const, evidence: 'q' }, A: { score: 2 as const, evidence: 'a' } },
      coverage: 1,
      refs: ['ref:first'],
      verification: 'compare next window',
    }
    const second = {
      ...first,
      id: 'second',
      mechanism: 'fixture loading',
      refs: ['ref:second'],
    }
    const reconciled = reconcilePerformanceCandidate(first, {
      appLogin: 'app-bot',
      issues: [
        {
          number: 3,
          title: 'Slow admission',
          body: 'Admission wait blocks owners in workflows.',
          author: 'app-bot',
          appAuthor: true,
          state: 'OPEN',
        },
      ],
    })
    expect(reconciled).toMatchObject({ status: 'covered', action: 'none' })
    const entries = register([first, second])
    const ranking = rankCandidates(entries)
    const selected = selectPerformanceFinding({
      ranking,
      entries,
      reconciliations: [
        reconciled,
        {
          candidateId: 'second',
          identity: 'optimization:workflows:fixture loading',
          status: 'eligible',
          action: 'create',
          coverage: 'none',
          reason: 'eligible',
          references: [],
        },
      ],
    })
    expect(selected).toMatchObject({ outcome: 'optimization', candidateId: 'second' })
  })

  it('honors compact numeric operators, unicode greater-or-equal, plus and word forms with the maximum', () => {
    const target = {
      candidateId: 'cand',
      baselineMs: 10 * MINUTE,
      targetMs: 5 * MINUTE,
      acceptance: ['at least 3 samples', '≥5 runs'],
    }
    expect(
      verifyFollowUp(target, { comparable: true, observedMs: 4 * MINUTE, samples: 4 }).status,
    ).toBe('pending')
    expect(
      verifyFollowUp(target, { comparable: true, observedMs: 4 * MINUTE, samples: 5 }).status,
    ).toBe('improved')
    for (const [criterion, atFour, atFive] of [
      ['>=5 runs', 'pending', 'improved'],
      ['5+ samples', 'pending', 'improved'],
      ['minimum of five independent forms', 'pending', 'improved'],
      ['five samples or more', 'pending', 'improved'],
      ['samples >= 5', 'pending', 'improved'],
      ['5 or more independent observations', 'pending', 'improved'],
      ['observations at least five', 'pending', 'improved'],
    ] as const) {
      const form = { ...target, acceptance: ['at least 3 observations', criterion] }
      expect(
        verifyFollowUp(form, { comparable: true, observedMs: 4 * MINUTE, samples: 4 }).status,
      ).toBe(atFour)
      expect(
        verifyFollowUp(form, { comparable: true, observedMs: 4 * MINUTE, samples: 5 }).status,
      ).toBe(atFive)
    }
    const minimumThree = { ...target, acceptance: ['minimum 3 observations'] }
    expect(
      verifyFollowUp(minimumThree, { comparable: true, observedMs: 4 * MINUTE, samples: 2 }).status,
    ).toBe('pending')
    expect(
      verifyFollowUp(minimumThree, { comparable: true, observedMs: 4 * MINUTE, samples: 3 }).status,
    ).toBe('improved')
  })

  it('rejects non-UTC DTSTART and duplicate INTERVAL before config copy, preserving the existing registry', () => {
    for (const rrule of [
      'DTSTART:20261214T030000\nRRULE:FREQ=DAILY',
      'DTSTART:20261214T030000Z\nRRULE:FREQ=DAILY;INTERVAL=2;INTERVAL=3',
    ]) {
      expect(() =>
        parseBacklogConfig(
          JSON.stringify({
            jobs: [{ id: 'performance-tuning', enabled: true, rrule }],
          }),
          '/automation',
        ),
      ).toThrow(/UTC DTSTART/u)
    }
    const root = tempDir('perf-config-')
    const automation = join(root, 'automation')
    mkdirSync(join(root, '.dsh'), { recursive: true })
    mkdirSync(join(automation, '.dsh'), { recursive: true })
    const valid = JSON.stringify({
      checkout: automation,
      jobs: [
        {
          id: 'performance-tuning',
          enabled: true,
          rrule: 'DTSTART:20261214T030000Z\nRRULE:FREQ=DAILY;INTERVAL=2',
        },
      ],
    })
    writeFileSync(join(root, '.dsh', 'backlog.json'), valid)
    expect(() =>
      parseBacklogConfig(
        JSON.stringify({
          jobs: [
            {
              id: 'performance-tuning',
              enabled: true,
              rrule: 'DTSTART:20261214T030000\nRRULE:FREQ=DAILY',
            },
          ],
        }),
        root,
      ),
    ).toThrow(/UTC DTSTART/u)
    expect(readFileSync(join(root, '.dsh', 'backlog.json'), 'utf8')).toBe(valid)
  })

  it('keeps the bound root path out of the full performance_evidence refusal for an empty project', async () => {
    const project = tempDir('perf-empty-project-')
    const api: ProjectEvidenceApi = {
      collectProjectEvidence: (query) =>
        collectObservationEvidence({
          query: { listSessions: () => Promise.resolve([]) } as never,
          root: query.root,
          from: query.from,
          to: query.to,
        }),
    }
    const result = await collectPerformanceEvidence(
      { window: 'previous' },
      {
        boundRoot: project,
        automationCheckout: '/automation',
        config: CONFIG,
        callerPrompt: `Task marker: ${backlogTaskMarker('performance-tuning', '/automation', registryIdOf(project))}.`,
        now: T + 17 * MINUTE,
        records: [],
        sources: createPerformanceSources({ projectEvidence: api }),
        isDirectory: () => true,
      },
    )
    expect(result.ok).toBe(false)
    expect(renderPerformanceEvidence(result)).not.toContain(project)
    expect(JSON.stringify(result)).toContain(
      'no recorded session ran under that bound project root',
    )
  })

  it('excludes previously claimed research sessions from sessions, phases, and reviews through the shared query', async () => {
    const project = tempDir('perf-exclude-')
    mkdirSync(join(project, '.dsh', 'workflows', 'events'), { recursive: true })
    writeFileSync(
      join(project, '.dsh', 'workflows', 'events', 'sessions.jsonl'),
      `${JSON.stringify({
        v: 1,
        session: 'research-1',
        kind: 'agent/step-phases',
        phases: [{ phase: 'tool:read', start: T - 10 * MINUTE, end: T - 5 * MINUTE }],
      })}\n`,
    )
    const captured: Array<{ from: number; to: number; exclude: readonly string[] }> = []
    const api: ProjectEvidenceApi = {
      collectProjectEvidence: (query) => {
        captured.push(query as unknown as { from: number; to: number; exclude: readonly string[] })
        return Promise.resolve({ ok: true, evidence: measurementEvidence(project) })
      },
    }
    const sources = createPerformanceSources({
      projectEvidence: api,
      workflowPhases: readWorkflowPhaseEvidence,
    })
    const result = await collectPerformanceEvidence(
      { window: 'previous', exclude: ['research-1'] },
      {
        boundRoot: BOUND_ROOT,
        automationCheckout: '/automation',
        config: CONFIG,
        callerPrompt: `Task marker: ${marker()}.`,
        now: T + 17 * MINUTE,
        records: [],
        sources,
        isDirectory: () => true,
      },
    )
    expect(result.ok).toBe(true)
    expect(captured[0]?.exclude).toContain('research-1')
    if (result.ok) {
      expect(result.candidates.some((entry) => entry.id.startsWith('workflows:'))).toBe(false)
    }
  })
})
