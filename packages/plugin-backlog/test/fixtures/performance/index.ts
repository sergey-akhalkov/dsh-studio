import { createHash } from 'node:crypto'
import type { BacklogConfig } from '../../../src/host/config.ts'
import type {
  Candidate,
  FrozenPublicationIntent,
  MeasurementGap,
  PerformanceObservation,
  PerformanceWindowRecord,
} from '../../../src/host/performance-contract.ts'
import { backlogTaskMarker, registryIdOf } from '../../../src/host/schedule.ts'

/** Shared synthetic fixture shapes for the performance window, sources, and publication suites. */

export const MINUTE = 60_000
export const HOUR = 60 * MINUTE
export const DAY = 24 * HOUR
export const T = Date.UTC(2026, 11, 14, 3)
export const RECURRENCE = { first: Date.UTC(2026, 0, 1, 3), intervalMs: DAY }

export const BOUND_ROOT = '/main'
export const AUTOMATION_CHECKOUT = '/automation'

export const CONFIG: BacklogConfig = {
  tracker: 'github',
  checkoutPath: AUTOMATION_CHECKOUT,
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

export function performanceMarker(): string {
  return backlogTaskMarker('performance-tuning', AUTOMATION_CHECKOUT, registryIdOf(BOUND_ROOT))
}

export function performanceObservation(
  overrides: Partial<PerformanceObservation> = {},
): PerformanceObservation {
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

export function performanceCandidate(
  overrides: Partial<Candidate> & { readonly id: string },
): Candidate {
  return {
    type: 'optimization',
    component: 'workflows',
    lossClass: 'owner-wait',
    mechanism: `mechanism-${overrides.id}`,
    claim: 'direct',
    occurrences: 5,
    samples: 3,
    tasks: ['task-1'],
    sources: ['sessions'],
    percentiles: { p50: 10 * MINUTE, p90: 11 * MINUTE, p95: 12 * MINUTE },
    baseline: { durationMs: 5 * MINUTE, source: 'controlled' },
    impact: {
      confirmed: { lowerMs: 5 * MINUTE, upperMs: 5 * MINUTE },
      engineeringMs: 100 * MINUTE,
    },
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

export function performanceGap(overrides: Partial<MeasurementGap> = {}): MeasurementGap {
  return {
    id: 'gap-1',
    exposureMs: 40 * MINUTE,
    coverage: { kind: 'duration', value: 0.5 },
    blockedDecision: 'Decide whether review admission is the bottleneck',
    missingMeasurement: 'review request-to-admission latency',
    checkedSources: ['workflows', 'sessions'],
    acceptance: ['record request-to-admission latency for ten reviews'],
    ...overrides,
  }
}

export function frozenIntent(
  overrides: Partial<FrozenPublicationIntent> = {},
): FrozenPublicationIntent {
  const title =
    overrides.title ?? '[Performance][Optimize] Workflows - eliminate repeated history verification'
  const fingerprint = createHash('sha256')
    .update(`performance-tuning\n${title.trim().replace(/\s+/gu, ' ').toLowerCase()}`)
    .digest('hex')
    .slice(0, 16)
  const window = overrides.window ?? { instant: T, from: T - DAY, to: T, label: 'current' }
  const occurrence =
    overrides.occurrence ??
    new Date(window.instant)
      .toISOString()
      .replaceAll('-', '')
      .replaceAll(':', '')
      .replace(/\.\d{3}Z$/u, 'Z')
  const body = overrides.body ?? '## 1. Expected daily impact\n\nSynthetic verified body.'
  const labels = overrides.labels ?? ['performance-optimization']
  const bodyDigest = createHash('sha256').update(body).digest('hex')
  const metadataDigest = createHash('sha256')
    .update(
      JSON.stringify({
        job: 'performance-tuning',
        title: title.trim(),
        labels: [...new Set(labels)].sort(),
        occurrence,
      }),
    )
    .digest('hex')
  return {
    window,
    mode: 'confirmed',
    type: 'optimization',
    candidateId: 'candidate-1',
    title,
    fingerprint,
    occurrence,
    runId: 'run-1',
    intent: 'create',
    body,
    labels,
    bodyDigest,
    metadataDigest,
    ...overrides,
  }
}

export function windowRecord(
  overrides: Partial<PerformanceWindowRecord> & { readonly instant: number },
): PerformanceWindowRecord {
  return { state: 'claimed', ...overrides }
}
