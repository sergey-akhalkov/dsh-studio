import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { goalContinuityStateDirectory } from '../lib/index.js'
import { countCalls, createHarness, type Harness } from './harness.js'

/**
 * A restart must not replay a done stop that a newer continue checkpoint has
 * already superseded. The live failure: a done withholding written before the
 * goal was resumed kept blocking the armed goal on every later process start.
 */

const GOAL_ID = 'goal-stale-done'
const SESSION_ID = 'session-stale-done'
const HELD_AT = '2026-12-07T10:52:20.384Z'
const CONTINUED_AT = '2026-12-08T16:46:32.424Z'

function writeJson(path: string, value: unknown): void {
  mkdirSync(join(path, '..'), { recursive: true })
  writeFileSync(path, `${JSON.stringify(value)}\n`, 'utf8')
}

/** Seed the session state a previous process left behind. */
function seed(
  workspace: string,
  options: { readonly holdAt?: string; readonly checkpointAt?: string; readonly outcome?: string },
): void {
  const state = goalContinuityStateDirectory(workspace, SESSION_ID)
  writeJson(join(state, 'known-clear.json'), { version: 1, at: 'seeded' })
  writeJson(join(state, 'withholding.json'), {
    version: 1,
    reason: 'done',
    detail: 'the last work checkpoint declares the objective done',
    goalId: GOAL_ID,
    revision: 1,
    at: options.holdAt ?? HELD_AT,
  })
  const hashed = createHash('sha256').update(SESSION_ID).digest('hex').slice(0, 16)
  writeJson(join(workspace, '.dsh', 'work-checkpoints', hashed, '2.json'), {
    version: 2,
    outcome: options.outcome ?? 'continue',
    turn: 2,
    time: options.checkpointAt ?? CONTINUED_AT,
  })
}

async function settle(harness: Harness): Promise<void> {
  await harness.flush()
  await new Promise((resolve) => setTimeout(resolve, 5))
  await harness.flush()
}

function restored(workspace: string, activation: 'armed' | 'disarmed'): Harness {
  return createHarness({
    workspace,
    sessionId: SESSION_ID,
    restart: true,
    knownClear: true,
    config: { resumeAfterRestart: 'unattended', watchdogSeconds: 0 },
    initialGoal: { id: GOAL_ID, revision: 2, activation, roundsStarted: 2 },
  })
}

describe('restart over a done hold', () => {
  it('keeps an armed goal when a newer continue checkpoint supersedes the hold', async () => {
    const workspace = mkdtempSync(join(tmpdir(), 'dsh-goal-stale-done-'))
    try {
      seed(workspace, {})
      const harness = restored(workspace, 'armed')
      await settle(harness)
      expect(countCalls(harness, 'block')).toBe(0)
      expect(harness.goals.goal?.blockedReason).toBeUndefined()
      expect(harness.goals.goal?.activation).toBe('armed')
    } finally {
      rmSync(workspace, { recursive: true, force: true })
    }
  })

  it('still blocks when the done hold is newer than the checkpoint', async () => {
    const workspace = mkdtempSync(join(tmpdir(), 'dsh-goal-stale-done-'))
    try {
      seed(workspace, { holdAt: CONTINUED_AT, checkpointAt: HELD_AT })
      const harness = restored(workspace, 'armed')
      await settle(harness)
      expect(harness.goals.goal?.blockedReason?.code).toBe('continuity-stopped')
    } finally {
      rmSync(workspace, { recursive: true, force: true })
    }
  })
})
