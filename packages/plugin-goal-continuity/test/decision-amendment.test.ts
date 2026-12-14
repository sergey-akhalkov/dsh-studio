import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { goalContinuityStateDirectory } from '../lib/index.js'
import {
  askCall,
  countCalls,
  createHarness,
  directMessageText,
  goalMessage,
  type Harness,
  lateAnswer,
  setGoal,
  turnEnd,
  turnStart,
} from './harness.js'

/**
 * A decision answered in one turn must be recordable in the next turn's
 * checkpoint while it is unrevoked, and a revoked or epoch-stale decision must
 * not hold continuation forever.
 */

const COMPLETED = { kind: 'completed' }

const CONTINUE_CHECKPOINT = {
  outcome: 'continue',
  verified: ['still working'],
  lanes: [{ id: 'main', owner: 'lead', scope: ['src'], state: 'running' }],
  bottleneck: {
    id: 'next-step',
    owner: 'lead',
    action: 'lead_action',
    blockingLanes: [],
    targets: ['src/a.ts'],
  },
  next: 'write the next step',
}

const QUESTION = {
  questions: [
    {
      id: 'take-over-main',
      question: 'In main another session is writing. Take over main now?',
      options: [{ label: 'Take over main now (Recommended)' }, { label: 'Wait for it' }],
    },
  ],
}

const ANSWER = {
  answers: [{ id: 'take-over-main', selected: ['Take over main now (Recommended)'] }],
}

function decisionPlan(decisions: readonly Record<string, unknown>[]): Record<string, unknown> {
  return {
    ...CONTINUE_CHECKPOINT,
    bottleneck: {
      id: 'take-over-main',
      owner: 'lead',
      action: 'user_decision',
      blockingLanes: [],
    },
    decisions,
  }
}

function decision(askCallId: string): Record<string, unknown> {
  return {
    id: 'take-over-main',
    askCallId,
    kind: 'answered',
    option: 'Take over main now',
  }
}

function stateDir(harness: Harness): string {
  return goalContinuityStateDirectory(harness.workspace, harness.agent.session.id)
}

function readRecord(harness: Harness, name: string): unknown {
  return JSON.parse(readFileSync(join(stateDir(harness), name), 'utf8'))
}

function withholding(harness: Harness): unknown {
  try {
    return readRecord(harness, 'withholding.json')
  } catch {
    return undefined
  }
}

function writeRecord(harness: Harness, name: string, value: unknown): void {
  mkdirSync(stateDir(harness), { recursive: true })
  writeFileSync(join(stateDir(harness), name), `${JSON.stringify(value)}\n`, 'utf8')
}

function statusText(harness: Harness): string {
  return JSON.stringify(readRecord(harness, 'status.json'))
}

function amendmentStops(harness: Harness): number {
  return statusText(harness).match(/has no amended checkpoint/gu)?.length ?? 0
}

/** Turn 1 answers the question and closes without recording it in a checkpoint. */
async function openAnswer(): Promise<{
  harness: Harness
  goal: ReturnType<typeof setGoal>
  callId: string
}> {
  const harness = createHarness()
  const goal = setGoal(harness, { activation: 'disarmed' })
  turnStart(harness, 1)
  goalMessage(harness, goal, 1)
  const callId = askCall(harness, QUESTION, ANSWER)
  turnEnd(harness, COMPLETED, 1)
  harness.emitStatus('idle')
  await harness.flush()
  expect(countCalls(harness, 'resume')).toBe(0)
  expect(withholding(harness)).toMatchObject({ reason: 'user_decision', subject: callId })
  return { harness, goal, callId }
}

describe('late decision amendment', () => {
  it('records an unrevoked answer from an earlier turn in the next checkpoint', async () => {
    const { harness, goal, callId } = await openAnswer()
    turnStart(harness, 2)
    goalMessage(harness, goal, 2)
    const amended = await harness.executeCheckpoint(decisionPlan([decision(callId)]), { turn: 2 })
    expect(amended.text).toContain('decisions: 1')
    turnEnd(harness, COMPLETED, 2)
    harness.emitStatus('idle')
    await harness.flush()
    expect(withholding(harness)).toBeUndefined()
    expect(countCalls(harness, 'resume')).toBe(1)
    // A later close does not recreate the settled wait.
    const stopsBefore = amendmentStops(harness)
    turnStart(harness, 3)
    goalMessage(harness, goal, 3)
    await harness.executeCheckpoint({ ...CONTINUE_CHECKPOINT, next: 'keep going' }, { turn: 3 })
    turnEnd(harness, COMPLETED, 3)
    harness.emitStatus('idle')
    await harness.flush()
    expect(amendmentStops(harness)).toBe(stopsBefore)
    expect(withholding(harness)).toBeUndefined()
  })

  it('settles a first amendment at turn 2 and does not demand it at a done close', async () => {
    const { harness, goal, callId } = await openAnswer()
    turnStart(harness, 2)
    goalMessage(harness, goal, 2)
    const amended = await harness.executeCheckpoint(decisionPlan([decision(callId)]), { turn: 2 })
    expect(amended.text).toContain('decisions: 1')
    turnEnd(harness, COMPLETED, 2)
    harness.emitStatus('idle')
    await harness.flush()
    expect(withholding(harness)).toBeUndefined()
    expect(countCalls(harness, 'resume')).toBe(1)
    // The done close at turn 3 must not re-demand an amendment for the same answer.
    const stopsBefore = amendmentStops(harness)
    turnStart(harness, 3)
    goalMessage(harness, goal, 3)
    await harness.executeCheckpoint(
      { outcome: 'done', verified: ['finished'], next: 'report' },
      { turn: 3 },
    )
    turnEnd(harness, COMPLETED, 3)
    harness.emitStatus('idle')
    await harness.flush()
    expect(amendmentStops(harness)).toBe(stopsBefore)
    expect(withholding(harness)).toMatchObject({ reason: 'done' })
    expect(countCalls(harness, 'resume')).toBe(1)
  })

  it('records a structured late reply received in the previous turn', async () => {
    const harness = createHarness()
    const goal = setGoal(harness, { activation: 'disarmed' })
    turnStart(harness, 1)
    goalMessage(harness, goal, 1)
    const pending = await harness.questionGate(QUESTION, { pending: true })
    expect(pending.allowed).toBe(true)
    lateAnswer(harness, pending.callId, JSON.stringify(ANSWER))
    turnEnd(harness, COMPLETED, 1)
    harness.emitStatus('idle')
    await harness.flush()
    expect(withholding(harness)).toMatchObject({
      reason: 'user_decision',
      subject: pending.callId,
    })
    turnStart(harness, 2)
    goalMessage(harness, goal, 2)
    const amended = await harness.executeCheckpoint(decisionPlan([decision(pending.callId)]), {
      turn: 2,
    })
    expect(amended.text).toContain('decisions: 1')
    turnEnd(harness, COMPLETED, 2)
    harness.emitStatus('idle')
    await harness.flush()
    expect(withholding(harness)).toBeUndefined()
    // The late reply briefly resumes before the close disarms; the amendment
    // then resumes the goal for good.
    expect(countCalls(harness, 'resume')).toBeGreaterThanOrEqual(1)
    expect(harness.goals.goal?.activation).toBe('armed')
  })

  it('refuses replaying an answer an earlier checkpoint already recorded', async () => {
    const { harness, goal, callId } = await openAnswer()
    turnStart(harness, 2)
    goalMessage(harness, goal, 2)
    await harness.executeCheckpoint(decisionPlan([decision(callId)]), { turn: 2 })
    turnEnd(harness, COMPLETED, 2)
    harness.emitStatus('idle')
    await harness.flush()
    turnStart(harness, 3)
    goalMessage(harness, goal, 3)
    await expect(
      harness.executeCheckpoint(decisionPlan([decision(callId)]), { turn: 3 }),
    ).rejects.toThrow(/already recorded/u)
  })

  it('refuses that answer once a later direct message revoked it', async () => {
    const { harness, goal, callId } = await openAnswer()
    turnStart(harness, 2)
    goalMessage(harness, goal, 2)
    directMessageText(harness, 'Withdraw that answer; wait for the other session.')
    await expect(
      harness.executeCheckpoint(decisionPlan([decision(callId)]), { turn: 2 }),
    ).rejects.toThrow(/revoked/u)
  })

  it('releases the hold a later direct message revoked instead of keeping it forever', async () => {
    const { harness, goal } = await openAnswer()
    turnStart(harness, 2)
    goalMessage(harness, goal, 2)
    directMessageText(harness, 'Withdraw that answer; wait for the other session.')
    await harness.executeCheckpoint(
      { ...CONTINUE_CHECKPOINT, next: 'wait for the other session' },
      { turn: 2 },
    )
    turnEnd(harness, COMPLETED, 2)
    harness.emitStatus('idle')
    await harness.flush()
    expect(withholding(harness)).toBeUndefined()
    expect(countCalls(harness, 'resume')).toBe(1)
    expect(JSON.stringify(readRecord(harness, 'status.json'))).toContain('released')
  })

  it('releases the hold a goal edit made epoch-stale', async () => {
    const { harness, goal } = await openAnswer()
    turnStart(harness, 2)
    goalMessage(harness, goal, 2)
    harness.ctx.emit('goal/changed', {
      agent: harness.agent,
      change: {
        operation: 'edit',
        ref: { id: goal.id, revision: goal.revision + 1 },
        goal: { ...goal, objective: 'A different objective.' },
      },
    } as never)
    harness.emitSession({
      type: 'goal/change',
      data: {
        operation: 'edit',
        ref: { id: goal.id, revision: goal.revision + 1 },
        goal: { ...goal, objective: 'A different objective.' },
      },
    })
    await harness.executeCheckpoint(
      { ...CONTINUE_CHECKPOINT, next: 'follow the new objective' },
      { turn: 2 },
    )
    turnEnd(harness, COMPLETED, 2)
    harness.emitStatus('idle')
    await harness.flush()
    expect(withholding(harness)).toBeUndefined()
    expect(countCalls(harness, 'resume')).toBe(1)
    expect(JSON.stringify(readRecord(harness, 'status.json'))).toContain('released')
  })

  it('keeps a still-dependent plan withheld while releasing the stale answer', async () => {
    const { harness, goal } = await openAnswer()
    turnStart(harness, 2)
    goalMessage(harness, goal, 2)
    directMessageText(harness, 'Withdraw that answer; wait for the other session.')
    await harness.executeCheckpoint(decisionPlan([]), { turn: 2 })
    turnEnd(harness, COMPLETED, 2)
    harness.emitStatus('idle')
    await harness.flush()
    expect(countCalls(harness, 'resume')).toBe(0)
    expect(withholding(harness)).toMatchObject({ reason: 'user_decision' })
    expect(JSON.stringify(withholding(harness))).toContain('record a fresh decision')
  })

  it('preserves a higher-priority done hold while retiring the stale answer', async () => {
    const { harness, goal } = await openAnswer()
    writeRecord(harness, 'withholding.json', {
      version: 1,
      reason: 'done',
      detail: 'the durable checkpoint vetoes a restart',
      at: new Date().toISOString(),
    })
    const stopsBefore = amendmentStops(harness)
    turnStart(harness, 2)
    goalMessage(harness, goal, 2)
    directMessageText(harness, 'Withdraw that answer; wait for the other session.')
    await harness.executeCheckpoint({ ...CONTINUE_CHECKPOINT }, { turn: 2 })
    turnEnd(harness, COMPLETED, 2)
    harness.emitStatus('idle')
    await harness.flush()
    expect(withholding(harness)).toMatchObject({ reason: 'done' })
    expect(amendmentStops(harness)).toBe(stopsBefore)
    expect(countCalls(harness, 'resume')).toBe(0)
  })

  it('keeps a skipped answer out of a checkpoint and out of the release path', async () => {
    const harness = createHarness()
    const goal = setGoal(harness, { activation: 'disarmed' })
    turnStart(harness, 1)
    goalMessage(harness, goal, 1)
    const callId = askCall(harness, QUESTION, {
      answers: [{ id: 'take-over-main', selected: [] }],
    })
    await expect(
      harness.executeCheckpoint(decisionPlan([decision(callId)]), { turn: 1 }),
    ).rejects.toThrow(/skipped/u)
    turnEnd(harness, COMPLETED, 1)
    harness.emitStatus('idle')
    await harness.flush()
    expect(countCalls(harness, 'resume')).toBe(0)
    // A skip can never become a decision: its hold is not silently released.
    expect(withholding(harness)).toBeDefined()
  })

  it('records and releases a custom-only answer as an answered decision', async () => {
    const harness = createHarness()
    const goal = setGoal(harness, { activation: 'disarmed' })
    turnStart(harness, 1)
    goalMessage(harness, goal, 1)
    const custom = 'Take over only after the test run.'
    const callId = askCall(harness, QUESTION, {
      answers: [{ id: 'take-over-main', selected: [], custom }],
    })
    turnEnd(harness, COMPLETED, 1)
    harness.emitStatus('idle')
    await harness.flush()
    expect(withholding(harness)).toMatchObject({ reason: 'user_decision', subject: callId })
    turnStart(harness, 2)
    goalMessage(harness, goal, 2)
    const amended = await harness.executeCheckpoint(
      decisionPlan([{ id: 'take-over-main', askCallId: callId, kind: 'answered', answer: custom }]),
      { turn: 2 },
    )
    expect(amended.text).toContain('decisions: 1')
    turnEnd(harness, COMPLETED, 2)
    harness.emitStatus('idle')
    await harness.flush()
    expect(withholding(harness)).toBeUndefined()
    expect(countCalls(harness, 'resume')).toBe(1)
  })

  it('keeps a whitespace-only custom selection skipped and out of the checkpoint', async () => {
    const harness = createHarness()
    const goal = setGoal(harness, { activation: 'disarmed' })
    turnStart(harness, 1)
    goalMessage(harness, goal, 1)
    const callId = askCall(harness, QUESTION, {
      answers: [{ id: 'take-over-main', selected: [], custom: '   ' }],
    })
    await expect(
      harness.executeCheckpoint(decisionPlan([decision(callId)]), { turn: 1 }),
    ).rejects.toThrow(/skipped/u)
    turnEnd(harness, COMPLETED, 1)
    harness.emitStatus('idle')
    await harness.flush()
    expect(countCalls(harness, 'resume')).toBe(0)
    expect(withholding(harness)).toBeDefined()
  })

  it('does not re-demand a revoked answer after a done checkpoint without a bottleneck', async () => {
    const { harness, goal, callId } = await openAnswer()
    turnStart(harness, 2)
    goalMessage(harness, goal, 2)
    const amended = await harness.executeCheckpoint(decisionPlan([decision(callId)]), { turn: 2 })
    expect(amended.text).toContain('decisions: 1')
    directMessageText(harness, 'Withdraw that answer and wait.')
    const done = await harness.executeCheckpoint(
      { outcome: 'done', verified: ['finished'], next: 'report' },
      { turn: 2 },
    )
    expect(done.text).toContain('done')
    turnEnd(harness, COMPLETED, 2)
    harness.emitStatus('idle')
    await harness.flush()
    expect(withholding(harness)).toMatchObject({ reason: 'done' })
    expect(JSON.stringify(withholding(harness))).not.toContain('amended checkpoint')
  })
})
