import { readFileSync } from 'node:fs'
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
 * P0 regressions from the fresh section-2 and integration reviews of the
 * goal-amendment change. Each case reproduces the reported state loss on the
 * previous host and pins the repaired host rule.
 */

const COMPLETED = { kind: 'completed' }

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

function decision(askCallId: string): Record<string, unknown> {
  return {
    id: 'take-over-main',
    askCallId,
    kind: 'answered',
    option: 'Take over main now',
  }
}

function dependentPlan(
  bottleneck = 'take-over-main',
  decisions: readonly Record<string, unknown>[] = [],
): Record<string, unknown> {
  return {
    outcome: 'continue',
    verified: ['the decision is outstanding'],
    lanes: [{ id: 'main', owner: 'lead', scope: ['src'], state: 'running' }],
    bottleneck: { id: bottleneck, owner: 'lead', action: 'user_decision', blockingLanes: [] },
    decisions,
    next: 'continue after the decision',
  }
}

function independentPlan(next = 'write the next step'): Record<string, unknown> {
  return {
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
    next,
  }
}

function readState(harness: Harness, name: string): unknown {
  try {
    return JSON.parse(readFileSync(join(stateDir(harness), name), 'utf8'))
  } catch {
    return undefined
  }
}

function stateDir(harness: Harness): string {
  return goalContinuityStateDirectory(harness.workspace, harness.agent.session.id)
}

function withholding(harness: Harness): unknown {
  return readState(harness, 'withholding.json')
}

function amendmentStops(harness: Harness): number {
  return (
    JSON.stringify(readState(harness, 'status.json')).match(/has no amended checkpoint/gu)
      ?.length ?? 0
  )
}

function editGoal(harness: Harness, goal: ReturnType<typeof setGoal>, objective: string): void {
  harness.ctx.emit('goal/changed', {
    agent: harness.agent,
    change: {
      operation: 'edit',
      ref: { id: goal.id, revision: goal.revision + 1 },
      goal: { ...goal, objective, revision: goal.revision + 1 },
    },
  } as never)
}

/** Turn 1 asks and answers one question, then closes without a checkpoint. */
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

describe('late amendment epoch binding', () => {
  it('rejects an answer whose epoch a goal/changed edit advanced and reverted', async () => {
    const { harness, goal, callId } = await openAnswer()
    turnStart(harness, 2)
    goalMessage(harness, goal, 2)
    editGoal(harness, goal, 'A different objective.')
    editGoal(harness, goal, 'Ship the migration.')
    await expect(
      harness.executeCheckpoint(dependentPlan('take-over-main', [decision(callId)]), { turn: 2 }),
    ).rejects.toThrow(/revoked|goal change|goal epoch|fresh answer/u)
    expect(withholding(harness)).toMatchObject({ reason: 'user_decision', subject: callId })
  })

  it('rejects a bare model-supplied answer that the host never observed arrive', async () => {
    // A restored/seed log carries the reply but this process never observed it in
    // its turn, so the later-turn amendment exception cannot authenticate it.
    const askCallId = 'ask-bare'
    const harness = createHarness({
      initialGoal: { id: 'goal-1', objective: 'Ship the migration.' },
      events: [
        { type: 'turn/start', time: Date.now(), data: { turn: 1 } },
        {
          type: 'tool/call',
          time: Date.now(),
          data: {
            turn: 1,
            step: 1,
            callId: askCallId,
            name: 'ask_user_question',
            arguments: JSON.stringify(QUESTION),
          },
        },
        {
          type: 'tool/result',
          time: Date.now(),
          data: {
            turn: 1,
            step: 1,
            message: {
              role: 'tool',
              source: { kind: 'tool', callId: askCallId },
              toolCallId: askCallId,
              content: [{ type: 'text', text: JSON.stringify(ANSWER) }],
              isError: false,
            },
          },
        },
        { type: 'turn/end', time: Date.now(), data: { turn: 1, reason: COMPLETED } },
      ],
    })
    turnStart(harness, 2)
    await expect(
      harness.executeCheckpoint(
        dependentPlan('take-over-main', [{ ...decision(askCallId), id: 'take-over-main' }]),
        { turn: 2 },
      ),
    ).rejects.toThrow(/cannot prove the goal epoch|fresh answer/u)
  })

  it('retires an answer an edit-and-revert invalidated through goal/changed only', async () => {
    const { harness, goal } = await openAnswer()
    const stopsBefore = amendmentStops(harness)
    turnStart(harness, 2)
    goalMessage(harness, goal, 2)
    editGoal(harness, goal, 'A different objective.')
    editGoal(harness, goal, 'Ship the migration.')
    await harness.executeCheckpoint(independentPlan('follow the original objective'), { turn: 2 })
    turnEnd(harness, COMPLETED, 2)
    harness.emitStatus('idle')
    await harness.flush()
    expect(withholding(harness)).toBeUndefined()
    expect(countCalls(harness, 'resume')).toBe(1)
    expect(JSON.stringify(readState(harness, 'status.json'))).toContain('released')
    expect(amendmentStops(harness)).toBe(stopsBefore)
  })
})

describe('accepted amendment receipt', () => {
  it('survives a same-turn replacement plan and still refuses a replay', async () => {
    const ask = {
      questions: [
        {
          id: 'take-over-main',
          question: 'Take over main?',
          options: [{ label: 'a' }, { label: 'b' }],
        },
        {
          id: 'keep-branch',
          question: 'Keep the branch?',
          options: [{ label: 'a' }, { label: 'b' }],
        },
      ],
    }
    const harness = createHarness()
    const goal = setGoal(harness, { activation: 'disarmed' })
    turnStart(harness, 1)
    goalMessage(harness, goal, 1)
    const callId = askCall(harness, ask, {
      answers: [
        { id: 'take-over-main', selected: ['a'] },
        { id: 'keep-branch', selected: ['b'] },
      ],
    })
    const decisions = [
      { id: 'take-over-main', askCallId: callId, kind: 'answered', option: 'a' },
      { id: 'keep-branch', askCallId: callId, kind: 'answered', option: 'b' },
    ]
    turnEnd(harness, COMPLETED, 1)
    harness.emitStatus('idle')
    await harness.flush()
    expect(withholding(harness)).toMatchObject({ reason: 'user_decision', subject: callId })
    turnStart(harness, 2)
    goalMessage(harness, goal, 2)
    const amended = await harness.executeCheckpoint(dependentPlan('take-over-main', decisions), {
      turn: 2,
    })
    expect(amended.text).toContain('decisions: 2')
    // A later checkpoint in the same turn replaces the turn file without decisions.
    await harness.executeCheckpoint(independentPlan('keep going'), { turn: 2 })
    turnEnd(harness, COMPLETED, 2)
    harness.emitStatus('idle')
    await harness.flush()
    expect(withholding(harness)).toBeUndefined()
    expect(countCalls(harness, 'resume')).toBe(1)
    // The accepted answers cannot be recorded a second time.
    turnStart(harness, 3)
    goalMessage(harness, goal, 3)
    await expect(
      harness.executeCheckpoint(dependentPlan('take-over-main', decisions), { turn: 3 }),
    ).rejects.toThrow(/already recorded/u)
  })

  it('matches a long decision identity by its stored key for replay protection', async () => {
    const longId = `take-over-${'x'.repeat(150)}`
    const ask = {
      questions: [
        { id: longId, question: 'Which route?', options: [{ label: 'a' }, { label: 'b' }] },
      ],
    }
    const harness = createHarness()
    const goal = setGoal(harness, { activation: 'disarmed' })
    turnStart(harness, 1)
    goalMessage(harness, goal, 1)
    const callId = askCall(harness, ask, { answers: [{ id: longId, selected: ['a'] }] })
    turnEnd(harness, COMPLETED, 1)
    harness.emitStatus('idle')
    await harness.flush()
    turnStart(harness, 2)
    goalMessage(harness, goal, 2)
    await harness.executeCheckpoint(
      dependentPlan(longId, [{ id: longId, askCallId: callId, kind: 'answered', option: 'a' }]),
      { turn: 2 },
    )
    turnEnd(harness, COMPLETED, 2)
    harness.emitStatus('idle')
    await harness.flush()
    expect(withholding(harness)).toBeUndefined()
    expect(countCalls(harness, 'resume')).toBe(1)
    turnStart(harness, 3)
    goalMessage(harness, goal, 3)
    await expect(
      harness.executeCheckpoint(
        dependentPlan(longId, [{ id: longId, askCallId: callId, kind: 'answered', option: 'a' }]),
        { turn: 3 },
      ),
    ).rejects.toThrow(/already recorded/u)
  })

  it('accepts only the confirmed re-ask after it replaced the original call', async () => {
    const verdict = `\`\`\`json\n${JSON.stringify({
      verdict: 'blocker',
      classification: {
        kind: 'operational',
        default: 'Take over main now (Recommended)',
        reversible: true,
        resource: 'workspace',
      },
      evidence: [],
    })}\n\`\`\``
    const harness = createHarness({ reviewVerdict: verdict })
    const goal = setGoal(harness, { activation: 'disarmed', roundsStarted: 3 })
    turnStart(harness, 1)
    goalMessage(harness, goal, 3)
    const first = await harness.questionGate(QUESTION, ANSWER)
    expect(first.allowed).toBe(true)
    await harness.executeCheckpoint(dependentPlan('take-over-main', [decision(first.callId)]), {
      turn: 1,
    })
    turnEnd(harness, COMPLETED, 1)
    harness.emitStatus('idle')
    await harness.flush()
    turnStart(harness, 2)
    goalMessage(harness, goal, 4)
    const reask = await harness.questionGate(QUESTION, { pending: true })
    expect(reask.allowed).toBe(true)
    expect(reask.callId).not.toBe(first.callId)
    // A fresh reply to the superseded call does not make it current again.
    lateAnswer(harness, first.callId, JSON.stringify(ANSWER))
    await expect(
      harness.executeCheckpoint(dependentPlan('take-over-main', [decision(first.callId)]), {
        turn: 2,
      }),
    ).rejects.toThrow(/re-ask|supersed|current call/u)
  })

  it('refuses a later-turn amendment while no goal exists', async () => {
    const harness = createHarness()
    turnStart(harness, 1)
    const callId = askCall(harness, QUESTION, ANSWER)
    turnEnd(harness, COMPLETED, 1)
    await harness.flush()
    turnStart(harness, 2)
    await expect(
      harness.executeCheckpoint(dependentPlan('take-over-main', [decision(callId)]), { turn: 2 }),
    ).rejects.toThrow(/active goal|goal epoch|fresh answer/u)
  })
})

describe('per-question revocation', () => {
  it('keeps a skipped sibling held when the answered sibling is revoked', async () => {
    const ask = {
      questions: [
        {
          id: 'first-mode',
          question: 'Use the first mode?',
          options: [{ label: 'a' }, { label: 'b' }],
        },
        {
          id: 'second-mode',
          question: 'Use the second mode?',
          options: [{ label: 'a' }, { label: 'b' }],
        },
      ],
    }
    const harness = createHarness()
    const goal = setGoal(harness, { activation: 'disarmed' })
    turnStart(harness, 1)
    goalMessage(harness, goal, 1)
    askCall(harness, ask, {
      answers: [
        { id: 'first-mode', selected: ['a'] },
        { id: 'second-mode', selected: [] },
      ],
    })
    turnEnd(harness, COMPLETED, 1)
    harness.emitStatus('idle')
    await harness.flush()
    expect(withholding(harness)).toMatchObject({ reason: 'user_decision' })
    turnStart(harness, 2)
    goalMessage(harness, goal, 2)
    directMessageText(harness, 'Withdraw that answer; wait for the other session.')
    await harness.executeCheckpoint(independentPlan('wait for the other session'), { turn: 2 })
    turnEnd(harness, COMPLETED, 2)
    harness.emitStatus('idle')
    await harness.flush()
    expect(countCalls(harness, 'resume')).toBe(0)
    expect(withholding(harness)).toMatchObject({ reason: 'user_decision' })
    expect(JSON.stringify(withholding(harness))).toContain('second-mode')
  })
})

describe('revoked decision dependence', () => {
  it('keeps the last dependent plan held after a revocation', async () => {
    const harness = createHarness()
    // Drain the initial observation reconcile before the goal exists so it cannot
    // resume a disarmed goal in the middle of the setup turn.
    await harness.flush()
    const goal = setGoal(harness, { activation: 'disarmed' })
    turnStart(harness, 1)
    goalMessage(harness, goal, 1)
    await harness.executeCheckpoint(dependentPlan(), { turn: 1 })
    const callId = askCall(harness, QUESTION, ANSWER)
    turnEnd(harness, COMPLETED, 1)
    harness.emitStatus('idle')
    await harness.flush()
    expect(withholding(harness)).toMatchObject({ reason: 'user_decision', subject: callId })
    // The revocation arrives; the model's next dependent plan write fails, so the
    // last successful plan is still the dependent one.
    turnStart(harness, 2)
    goalMessage(harness, goal, 2)
    directMessageText(harness, 'Withdraw that answer; wait for the other session.')
    turnEnd(harness, COMPLETED, 2)
    harness.emitStatus('idle')
    await harness.flush()
    expect(countCalls(harness, 'resume')).toBe(0)
    expect(withholding(harness)).toMatchObject({ reason: 'user_decision', subject: callId })
    // A successful independent plan releases the obsolete hold.
    turnStart(harness, 3)
    goalMessage(harness, goal, 3)
    await harness.executeCheckpoint(independentPlan('wait for the other session'), { turn: 3 })
    turnEnd(harness, COMPLETED, 3)
    harness.emitStatus('idle')
    await harness.flush()
    expect(withholding(harness)).toBeUndefined()
    expect(countCalls(harness, 'resume')).toBe(1)
  })

  it('ends a pre-write revocation wait once an independent plan qualifies', async () => {
    const harness = createHarness()
    await harness.flush()
    const goal = setGoal(harness, { activation: 'disarmed' })
    turnStart(harness, 1)
    goalMessage(harness, goal, 1)
    askCall(harness, QUESTION, ANSWER)
    // The revocation follows the answer in the same turn, before any write.
    directMessageText(harness, 'Withdraw that answer; wait for the other session.')
    turnEnd(harness, COMPLETED, 1)
    harness.emitStatus('idle')
    await harness.flush()
    // No plan depends on the revoked answer, so no impossible amendment wait.
    expect(withholding(harness)).toBeUndefined()
    expect(JSON.stringify(readState(harness, 'status.json'))).not.toContain(
      'has no amended checkpoint',
    )
    turnStart(harness, 2)
    goalMessage(harness, goal, 2)
    await harness.executeCheckpoint(independentPlan('wait for the other session'), { turn: 2 })
    turnEnd(harness, COMPLETED, 2)
    harness.emitStatus('idle')
    await harness.flush()
    expect(withholding(harness)).toBeUndefined()
    expect(countCalls(harness, 'resume')).toBe(1)
  })

  it('keeps a dependent plan held after a pre-write revocation', async () => {
    const harness = createHarness()
    await harness.flush()
    const goal = setGoal(harness, { activation: 'disarmed' })
    turnStart(harness, 1)
    goalMessage(harness, goal, 1)
    await harness.executeCheckpoint(dependentPlan(), { turn: 1 })
    askCall(harness, QUESTION, ANSWER)
    directMessageText(harness, 'Withdraw that answer; wait for the other session.')
    turnEnd(harness, COMPLETED, 1)
    harness.emitStatus('idle')
    await harness.flush()
    expect(countCalls(harness, 'resume')).toBe(0)
    expect(withholding(harness)).toMatchObject({ reason: 'user_decision' })
    expect(JSON.stringify(withholding(harness))).toContain('fresh decision')
  })
})
