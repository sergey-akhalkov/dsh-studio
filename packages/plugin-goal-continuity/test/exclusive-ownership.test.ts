import { describe, expect, it } from 'vitest'
import type { Config } from '../lib/index.js'
import { createHarness, flush } from './harness.js'

/**
 * The documented pre-controller goal-continuity configuration (docs/goal-continuity.md)
 * leaves `supervise` at its legacy default. Upgrading a profile replaces the whole
 * object, so the plugin itself must yield execution to an active Goal Controller.
 */
const LEGACY_DOCUMENTED_CONFIG: Config = {
  enabled: true,
  resumeAfterRestart: 'unattended',
  resumeAfterUserStop: 'never',
  autoGoal: 'substantial',
  autoGoalMinToolCalls: 20,
  watchdogSeconds: 30,
  watchdogGraceSeconds: 60,
  defaultOnPending: true,
  recovery: { enabled: true },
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
  },
}

const REVIEW_VERDICT = [
  '```json',
  JSON.stringify({ verdict: 'not-blocker', nextStep: 'continue authorized work' }),
  '```',
].join('\n')

describe('Goal Controller exclusive ownership', () => {
  it('yields a profile upgraded with the documented legacy config to an active controller', async () => {
    const harness = createHarness({
      config: LEGACY_DOCUMENTED_CONFIG,
      existing: true,
      initialGoal: { phase: 'active', activation: 'disarmed' },
      knownClear: true,
      reviewVerdict: REVIEW_VERDICT,
    })
    // The setup row order mounts the legacy plugin first; the controller service
    // appears later during the same profile load.
    harness.ctx.provide('goalController', {
      status: () => ({ state: 'absent', phase: 'absent' }),
      notify: async () => undefined,
    } as never)
    await flush()
    expect(harness.ctx.get('goalContinuityStatus')).toMatchObject({ defaultOnPending: false })
    expect(harness.goals.reads).toHaveLength(0)
    expect(harness.goals.calls).toEqual([])
    const tools = harness.ctx.get('tools') as { get(name: string): unknown }
    expect(tools.get('work_checkpoint')).toBeDefined()
  })

  it('keeps the legacy supervisor active in standalone package mode', async () => {
    const harness = createHarness({
      config: LEGACY_DOCUMENTED_CONFIG,
      existing: true,
      initialGoal: { phase: 'active', activation: 'armed' },
      knownClear: true,
      reviewVerdict: REVIEW_VERDICT,
    })
    await flush()
    expect(harness.ctx.get('goalContinuityStatus')).toMatchObject({ defaultOnPending: true })
    expect(harness.goals.reads.length).toBeGreaterThan(0)
  })
})
