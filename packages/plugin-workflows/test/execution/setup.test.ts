import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { parse as parseYaml } from 'yaml'
import {
  resolveContinuousExecutionConfig,
  resolveSessionReviewConfig,
  SESSION_REVIEW_INTERVAL_LIMITS,
} from '../../src/host/execution/contracts.ts'
import { DEFAULT_RUNTIME_CHILD_LIMIT } from '../../src/host/execution/scheduler.ts'
import { resolveContinuousExecutionSettings } from '../../src/host/execution/scope.ts'
import { collectHostRuntimeEvidence } from './fixtures.ts'

interface DefaultsRow {
  id?: string
  config?: Record<string, unknown>
  disabled?: boolean
}

const repo = join(import.meta.dirname, '..', '..', '..', '..')
const defaults = parseYaml(
  readFileSync(join(repo, 'packages', 'setup', 'defaults.yml'), 'utf8'),
) as DefaultsRow[]
const setupPatch = parseYaml(
  readFileSync(join(repo, 'packages', 'setup', 'cordis.patch.yml'), 'utf8'),
) as unknown

function maxActiveSubagentsOverrides(value: unknown): unknown[] {
  if (Array.isArray(value)) return value.flatMap((entry) => maxActiveSubagentsOverrides(entry))
  if (value === null || typeof value !== 'object') return []
  return Object.entries(value).flatMap(([key, entry]) =>
    key === 'maxActiveSubagents' ? [entry] : maxActiveSubagentsOverrides(entry),
  )
}

function row(id: string): Record<string, unknown> {
  const entry = defaults.find((candidate) => candidate.id === id)
  if (entry?.config === undefined) throw new Error(`defaults.yml has no config for ${id}`)
  return entry.config
}

const EXPECTED_WORKFLOWS_CONFIG = {
  checkpointApplicability: {
    minToolCalls: 4,
    requireWrite: true,
    bottleneckAge: 2,
    stepInterval: 40,
    enforceParallel: true,
  },
  verify: { commands: [], maxBlocks: 8 },
  reviewers: {
    codex: {
      provider: 'spawn',
      agentOptions: { provider: 'codex-cli' },
      model: 'gpt-6.3-astra',
      reasoningEffort: 'xhigh',
      fallback: 'flash',
    },
    flash: { provider: 'spawn', model: 'deepseek-flash', reasoningEffort: 'max' },
  },
  reviewAutostart: false,
  reviewQueue: { enabled: true, maxAttempts: 3, baseDelayMs: 5000, maxDelayMs: 60000 },
  timeouts: { review: 1800000 },
  continuousExecution: { enabled: false, maxWriteLanes: 8, assessmentIntervalSeconds: 900 },
  sessionReview: { enabled: true, activeIntervalMinutes: 30 },
}

const EXPECTED_GOAL_CONTINUITY_CONFIG = {
  enabled: true,
  // The controller owns execution; continuity stays mounted only for its checkpoint.
  supervise: false,
  resumeAfterRestart: 'unattended',
  resumeAfterUserStop: 'never',
  autoGoal: 'substantial',
  autoGoalMinToolCalls: 20,
  watchdogSeconds: 30,
  watchdogGraceSeconds: 60,
  defaultOnPending: true,
  assumptionPolicy: 'reversible',
  recovery: { enabled: true, maxContinuityStops: 3 },
  maxSessionResumes: 20,
  roundExtension: 1000,
  maxRoundExtensions: 2,
  hardMaxGoalRounds: 5000,
  blockReview: {
    enabled: true,
    reviewQuestions: true,
    provider: 'spawn',
    model: 'deepseek-flash',
    reasoningEffort: 'max',
    reviewerPreset: 'goal-reviewer',
    blockedAfterConsecutiveRounds: 3,
    timeoutMs: 300000,
    maxReviewsPerGoal: 3,
    onReviewError: 'deny',
    onUnavailable: 'allow',
    onExhausted: 'deny',
  },
  checkpoint: {
    enabled: true,
    minToolCalls: 4,
    requireWrite: true,
    maxBlocks: 3,
    enforceParallel: true,
    maxMessageChars: 1200,
    stepInterval: 40,
    bottleneckAge: 2,
    laneStaleCheckpoints: 2,
    automation: false,
    periodic: true,
  },
}

describe('continuous execution setup defaults', () => {
  it('keeps continuous execution disabled until isolated Host qualification passes', async () => {
    const evidence = await collectHostRuntimeEvidence()
    expect(evidence.qualification.unattendedExecution).toBe(false)
    const workflows = row('dsh-studio-workflows')
    const resolved = resolveContinuousExecutionConfig(workflows.continuousExecution)
    expect(resolved).toEqual({
      ok: true,
      config: { enabled: false, maxWriteLanes: 8, assessmentIntervalSeconds: 900 },
    })
    expect(resolveContinuousExecutionSettings(workflows.continuousExecution)).toEqual(resolved)
    expect(resolveContinuousExecutionSettings({ enabled: true })).toMatchObject({
      ok: false,
      issue: { field: 'continuousExecution.enabled' },
    })
    expect(
      resolveContinuousExecutionSettings({ enabled: true }, evidence.qualification),
    ).toMatchObject({
      ok: false,
      issue: { field: 'continuousExecution.enabled' },
    })
    expect(
      resolveContinuousExecutionSettings(
        { enabled: true },
        { unattendedExecution: true, reasons: ['positive isolated Host proof'] },
      ),
    ).toEqual({
      ok: true,
      config: { enabled: true, maxWriteLanes: 8, assessmentIntervalSeconds: 900 },
    })
  })

  it('preserves every unrelated Workflows, reviewer, checkpoint and continuity setting', () => {
    expect(row('dsh-studio-workflows')).toEqual(EXPECTED_WORKFLOWS_CONFIG)
    expect(row('dsh-studio-goal-continuity')).toEqual(EXPECTED_GOAL_CONTINUITY_CONFIG)
    expect(row('dsh-studio-goal-controller')).toMatchObject({
      enabled: true,
      verificationTimeoutMs: 60000,
      mountProviders: true,
      evaluator: { provider: 'spawn', preset: 'goal-evaluator' },
      ownerDependencyProbes: [],
    })
    expect(defaults.find((entry) => entry.id === 'goal-round-driver')?.disabled).toBe(true)
    // The setup adds no shared child-pool override; the existing runtime and Team policy stay as shipped.
    expect(row('agent-team')).toEqual({ defaultEnabled: true, maxTasks: 256 })
  })

  it('leaves the Team shared child limit at the runtime default eight', () => {
    const defaultsOverrides = maxActiveSubagentsOverrides(defaults)
    expect(defaultsOverrides).toEqual([])
    expect(maxActiveSubagentsOverrides(setupPatch)).toEqual([])
    expect(DEFAULT_RUNTIME_CHILD_LIMIT).toBe(8)
    const effectiveLimit = (overrides: readonly unknown[]): number =>
      overrides.length === 0 ? DEFAULT_RUNTIME_CHILD_LIMIT : Number(overrides[0])
    expect(effectiveLimit(defaultsOverrides)).toBe(8)
    // Negative control: a nested setup override is detected and changes the effective limit.
    const overridden = maxActiveSubagentsOverrides([
      { id: 'subagents', config: { maxActiveSubagents: 4 } },
    ])
    expect(overridden).toEqual([4])
    expect(effectiveLimit(overridden)).toBe(4)
  })

  it('defaults only an omitted interval to 900 and accepts shorter configured intervals', () => {
    const qualified = { unattendedExecution: true, reasons: ['controlled test qualification'] }
    expect(
      resolveContinuousExecutionConfig({ enabled: true, maxWriteLanes: 2 }, qualified),
    ).toEqual({
      ok: true,
      config: { enabled: true, maxWriteLanes: 2, assessmentIntervalSeconds: 900 },
    })
    expect(
      resolveContinuousExecutionConfig(
        {
          enabled: true,
          maxWriteLanes: 8,
          assessmentIntervalSeconds: 600,
        },
        qualified,
      ),
    ).toEqual({
      ok: true,
      config: { enabled: true, maxWriteLanes: 8, assessmentIntervalSeconds: 600 },
    })
  })

  it('ships Session Execution Review enabled at the bounded 30-minute default', () => {
    const workflows = row('dsh-studio-workflows')
    expect(workflows.sessionReview).toEqual({ enabled: true, activeIntervalMinutes: 30 })
    expect(resolveSessionReviewConfig(workflows.sessionReview)).toEqual({
      ok: true,
      config: { enabled: true, activeIntervalMinutes: 30 },
    })
    expect(resolveSessionReviewConfig(undefined)).toEqual({
      ok: true,
      config: { enabled: true, activeIntervalMinutes: 30 },
    })
    expect(SESSION_REVIEW_INTERVAL_LIMITS).toEqual({ min: 1, max: 1440 })
  })
})
