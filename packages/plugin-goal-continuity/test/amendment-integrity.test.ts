import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { goalContinuityStateDirectory } from '../lib/index.js'
import {
  askCall,
  countCalls,
  createHarness,
  directMessage,
  goalMessage,
  type Harness,
  lateAnswer,
  setGoal,
  turnEnd,
  turnStart,
} from './harness.js'

/**
 * P0 regressions from the harden-goal-assumption integration review: an
 * unreadable amendment journal or question review must never turn an
 * unanswered question into a closed one, an unpublished checkpoint must not
 * leave an answer accepted, and an assumed decision whose grant cannot be
 * re-read must keep the pending-decision hold.
 */

/** One test-only fault per immutable read or publish path. */
const io = vi.hoisted(() => ({
  ledgerEio: false,
  reviewEio: false,
  recordReadEio: false,
  receiptDirEio: false,
  renameBusy: 0,
  restoreBusy: 0,
  duringStagedCheckpoint: undefined as (() => void) | undefined,
  duringFinalRename: undefined as (() => void) | undefined,
  duringCleanup: undefined as (() => void) | undefined,
}))

vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs')>()
  const eio = (): never => {
    const error = new Error('EIO: i/o error') as NodeJS.ErrnoException
    error.code = 'EIO'
    throw error
  }
  const guarded = ((...args: unknown[]) => {
    const path = String(args[0]).replaceAll('\\', '/')
    if (io.ledgerEio && path.endsWith('/amendments.json')) eio()
    if (io.reviewEio && path.includes('/block-review/') && path.endsWith('.json')) eio()
    if (
      io.recordReadEio &&
      path.includes('/.dsh/work-checkpoints/') &&
      /\/\d+\.json$/u.test(path)
    ) {
      eio()
    }
    return (actual.readFileSync as unknown as (...values: unknown[]) => unknown)(...args)
  }) as unknown as typeof actual.readFileSync
  const guardedReaddir = ((...args: unknown[]) => {
    const path = String(args[0]).replaceAll('\\', '/')
    // A directory listing error must not hide the receipt at its known path.
    if (io.receiptDirEio && path.includes('/.dsh/work-checkpoints/')) eio()
    return (actual.readdirSync as unknown as (...values: unknown[]) => unknown)(...args)
  }) as unknown as typeof actual.readdirSync
  return { ...actual, readFileSync: guarded, readdirSync: guardedReaddir }
})

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>()
  const guarded = (async (from: unknown, to: unknown) => {
    const target = String(to).replaceAll('\\', '/')
    if (io.restoreBusy > 0 && String(from).replaceAll('\\', '/').includes('.restore.')) {
      io.restoreBusy -= 1
      const error = new Error('EBUSY: resource busy') as NodeJS.ErrnoException
      error.code = 'EBUSY'
      throw error
    }
    // Fail only the final publish rename, not the staged write before it.
    if (
      io.renameBusy > 0 &&
      target.includes('/.dsh/work-checkpoints/') &&
      !target.endsWith('.staged') &&
      !target.endsWith('.rollback')
    ) {
      io.renameBusy -= 1
      const error = new Error('EBUSY: resource busy') as NodeJS.ErrnoException
      error.code = 'EBUSY'
      throw error
    }
    const hook = io.duringFinalRename
    if (
      hook !== undefined &&
      target.includes('/.dsh/work-checkpoints/') &&
      !target.endsWith('.staged') &&
      !target.endsWith('.rollback')
    ) {
      io.duringFinalRename = undefined
      hook()
    }
    return (actual.rename as unknown as (...values: unknown[]) => unknown)(from, to)
  }) as unknown as typeof actual.rename
  const guardedWriteFile = (async (path: unknown, data: unknown, ...rest: unknown[]) => {
    const target = String(path).replaceAll('\\', '/')
    const hook = io.duringStagedCheckpoint
    // The staged plan is written through a temporary file under `.json.staged`.
    if (
      hook !== undefined &&
      target.includes('/.dsh/work-checkpoints/') &&
      target.includes('.json.staged.')
    ) {
      io.duringStagedCheckpoint = undefined
      hook()
    }
    return (actual.writeFile as unknown as (...values: unknown[]) => unknown)(path, data, ...rest)
  }) as unknown as typeof actual.writeFile
  const guardedUnlink = (async (path: unknown) => {
    if (
      io.duringCleanup !== undefined &&
      String(path).replaceAll('\\\\', '/').endsWith('.rollback')
    ) {
      const hook = io.duringCleanup
      io.duringCleanup = undefined
      hook()
    }
    return (actual.unlink as unknown as (...values: unknown[]) => unknown)(path)
  }) as unknown as typeof actual.unlink
  return { ...actual, rename: guarded, writeFile: guardedWriteFile, unlink: guardedUnlink }
})

afterEach(() => {
  io.ledgerEio = false
  io.reviewEio = false
  io.recordReadEio = false
  io.receiptDirEio = false
  io.renameBusy = 0
  io.restoreBusy = 0
  io.duringStagedCheckpoint = undefined
  io.duringFinalRename = undefined
  io.duringCleanup = undefined
})

const COMPLETED = { kind: 'completed' }
const DECISION_ID = 'stand-mode-context'
const DEFAULT_LABEL = 'Use the stand mode context (Recommended)'
const QUESTION = 'Which context should the stand mode use?'
const ASK = {
  questions: [
    {
      id: DECISION_ID,
      question: QUESTION,
      options: [{ label: DEFAULT_LABEL }, { label: 'Use the session context' }],
    },
  ],
}

function verdict(classification: Record<string, unknown>): string {
  return `\`\`\`json\n${JSON.stringify({
    verdict: 'blocker',
    classification,
    evidence: [],
  })}\n\`\`\``
}

function operational(resource: 'workspace' | 'granted' = 'workspace'): string {
  return verdict({ kind: 'operational', default: DEFAULT_LABEL, reversible: true, resource })
}

function userOnly(): string {
  return `\`\`\`json\n${JSON.stringify({
    verdict: 'blocker',
    userAction: 'restart the application',
    classification: { kind: 'user-only' },
    evidence: [],
  })}\n\`\`\``
}

const CONTINUE_PLAN = {
  outcome: 'continue',
  verified: ['the parser fails'],
  lanes: [{ id: 'main', owner: 'lead', scope: ['src'], state: 'running' }],
  bottleneck: {
    id: DECISION_ID,
    owner: 'lead',
    action: 'user_decision',
    blockingLanes: [],
  },
  next: 'continue on the route',
}

function decision(askCallId: string): Record<string, unknown> {
  return { id: DECISION_ID, askCallId, kind: 'answered', option: DEFAULT_LABEL }
}

function independentPlan(): Record<string, unknown> {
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
    next: 'write the next step',
  }
}

/** Drive the timed-pending result through the host hook so the assumption is recorded. */
function assumePending(harness: Harness, callId: string): void {
  harness.ctx.emit(
    'tools/result',
    {
      agent: harness.agent,
      name: 'ask_user_question',
      callId,
      rootCallId: callId,
      arguments: {},
    } as never,
    {
      isError: false,
      content: [{ type: 'text', text: JSON.stringify({ pending: true, callId }) }],
    } as never,
  )
}

/** One successful owner `/goal resume`: command run, armed transition, settlement. */

function planWith(decisions: readonly Record<string, unknown>[]): Record<string, unknown> {
  return { ...CONTINUE_PLAN, decisions }
}

function readState(harness: Harness, name: string): unknown {
  try {
    return JSON.parse(
      readFileSync(
        join(goalContinuityStateDirectory(harness.workspace, harness.session.id), name),
        'utf8',
      ),
    )
  } catch {
    return undefined
  }
}

function withholding(harness: Harness): unknown {
  return readState(harness, 'withholding.json')
}

function grantFile(workspace: string): string {
  return join(workspace, '.dsh', 'goal-continuity', 'grants.json')
}

function writeGrant(workspace: string): void {
  mkdirSync(join(workspace, '.dsh', 'goal-continuity'), { recursive: true })
  writeFileSync(
    grantFile(workspace),
    `${JSON.stringify([
      {
        date: '2026-01-01',
        question: QUESTION,
        option: DEFAULT_LABEL,
        resource: 'stand',
        action: 'restore the stand mode',
      },
    ])}\n`,
    'utf8',
  )
}

function reviewPath(workspace: string, goalId: string, callId: string): string {
  return join(
    workspace,
    '.dsh',
    'goal-continuity',
    'block-review',
    goalId,
    'questions',
    `${callId}.json`,
  )
}

async function settle(harness: Harness): Promise<void> {
  await harness.flush()
  await new Promise((resolve) => setTimeout(resolve, 20))
  await harness.flush()
}

/** Turn 1 asks and answers one question live, then closes without a checkpoint. */
async function openAnswer(): Promise<{
  harness: Harness
  goal: ReturnType<typeof setGoal>
  callId: string
}> {
  const harness = createHarness()
  await harness.flush()
  const goal = setGoal(harness, { activation: 'disarmed' })
  turnStart(harness, 1)
  goalMessage(harness, goal, 1)
  const callId = askCall(harness, ASK, {
    answers: [{ id: DECISION_ID, selected: [DEFAULT_LABEL] }],
  })
  turnEnd(harness, COMPLETED, 1)
  harness.emitStatus('idle')
  await settle(harness)
  expect(withholding(harness)).toMatchObject({ reason: 'user_decision', subject: callId })
  return { harness, goal, callId }
}

describe('amendment journal reads', () => {
  it('keeps a pending ask held when the amendment journal is unreadable', async () => {
    const harness = createHarness({ reviewVerdict: userOnly() })
    await harness.flush()
    const goal = setGoal(harness, { activation: 'disarmed', roundsStarted: 3 })
    turnStart(harness, 1)
    goalMessage(harness, goal, 3)
    const gate = await harness.questionGate(ASK, { pending: true })
    expect(gate.allowed).toBe(true)
    turnEnd(harness, COMPLETED, 1)
    harness.emitStatus('idle')
    await settle(harness)
    expect(withholding(harness)).toMatchObject({ reason: 'pending-decision' })
    // An unreadable amendment journal must not make the unanswered question look closed.
    io.ledgerEio = true
    harness.emitStatus('idle')
    await settle(harness)
    expect(countCalls(harness, 'resume')).toBe(0)
    expect(harness.goals.goal?.activation).toBe('disarmed')
    expect(withholding(harness)).toMatchObject({ reason: 'pending-decision' })
  })

  it('refuses a replay while the amendment journal is unreadable', async () => {
    const { harness, goal, callId } = await openAnswer()
    turnStart(harness, 2)
    goalMessage(harness, goal, 2)
    const amended = await harness.executeCheckpoint(planWith([decision(callId)]), { turn: 2 })
    expect(amended.text).toContain('decisions: 1')
    turnEnd(harness, COMPLETED, 2)
    harness.emitStatus('idle')
    await settle(harness)
    expect(countCalls(harness, 'resume')).toBe(1)
    // The accepted answer is on disk but its journal is unreadable: the replay
    // cannot be confirmed, so it is refused until the journal recovers.
    io.ledgerEio = true
    turnStart(harness, 3)
    goalMessage(harness, goal, 3)
    await expect(
      harness.executeCheckpoint(planWith([decision(callId)]), { turn: 3 }),
    ).rejects.toThrow(/journal|unreadable|retry/u)
    io.ledgerEio = false
    // Once readable, the accepted answer still refuses the duplicate.
    await expect(
      harness.executeCheckpoint(planWith([decision(callId)]), { turn: 3 }),
    ).rejects.toThrow(/already recorded/u)
  })

  it('does not mark an answer accepted when the checkpoint publish fails once', async () => {
    const { harness, goal, callId } = await openAnswer()
    turnStart(harness, 2)
    goalMessage(harness, goal, 2)
    // The final rename never lands: the plan is unpublished, so no acceptance may survive.
    io.renameBusy = 1
    await expect(
      harness.executeCheckpoint(planWith([decision(callId)]), { turn: 2 }),
    ).rejects.toThrow(/could not write its (local|final) record/u)
    const status = harness.ctx.get('goalContinuityStatus') as
      | {
          amendmentCoversFor?: (agent: unknown, askCallId: unknown, questionId: unknown) => unknown
        }
      | undefined
    expect(status?.amendmentCoversFor?.(harness.agent, callId, DECISION_ID)).toBe(false)
    turnEnd(harness, COMPLETED, 2)
    harness.emitStatus('idle')
    await settle(harness)
    // The retry in the next turn must be accepted, not rejected as a replay.
    turnStart(harness, 3)
    goalMessage(harness, goal, 3)
    const retry = await harness.executeCheckpoint(planWith([decision(callId)]), { turn: 3 })
    expect(retry.text).toContain('decisions: 1')
    turnStart(harness, 4)
    goalMessage(harness, goal, 4)
    await expect(
      harness.executeCheckpoint(planWith([decision(callId)]), { turn: 4 }),
    ).rejects.toThrow(/already recorded/u)
  })

  it('writes pending-decision on the first evaluation while the journal is unreadable', async () => {
    const harness = createHarness({ reviewVerdict: userOnly() })
    await harness.flush()
    const goal = setGoal(harness, { activation: 'disarmed', roundsStarted: 3 })
    turnStart(harness, 1)
    goalMessage(harness, goal, 3)
    const gate = await harness.questionGate(ASK, { pending: true })
    expect(gate.allowed).toBe(true)
    // The journal exists but is unreadable before the turn completes: the pending
    // question is not an accepted amendment, so the first evaluation must hold.
    const journalPath = join(
      goalContinuityStateDirectory(harness.workspace, harness.session.id),
      'amendments.json',
    )
    mkdirSync(dirname(journalPath), { recursive: true })
    writeFileSync(journalPath, '{"version":1,"entries":[]}\n', 'utf8')
    io.ledgerEio = true
    turnEnd(harness, COMPLETED, 1)
    harness.emitStatus('idle')
    await settle(harness)
    expect(countCalls(harness, 'resume')).toBe(0)
    expect(harness.goals.goal?.activation).toBe('disarmed')
    expect(withholding(harness)).toMatchObject({ reason: 'pending-decision' })
  })

  it('keeps an accepted answer when a repeat publish fails before its rename', async () => {
    const harness = createHarness()
    await harness.flush()
    const goal = setGoal(harness, { activation: 'disarmed' })
    turnStart(harness, 2)
    goalMessage(harness, goal, 2)
    const callId = askCall(harness, ASK, {
      answers: [{ id: DECISION_ID, selected: [DEFAULT_LABEL] }],
    })
    const accepted = await harness.executeCheckpoint(planWith([decision(callId)]), { turn: 2 })
    expect(accepted.text).toContain('decisions: 1')
    // A plan without decisions replaces the turn file; the accepted journal must
    // remain the only proof of the earlier answer.
    await harness.executeCheckpoint(independentPlan(), { turn: 2 })
    const status = harness.ctx.get('goalContinuityStatus') as
      | {
          amendmentCoversFor?: (agent: unknown, askCallId: unknown, questionId: unknown) => unknown
        }
      | undefined
    expect(status?.amendmentCoversFor?.(harness.agent, callId, DECISION_ID)).toBe(true)
    // A repeat of the same answer publishes the plan but fails the final rename;
    // the earlier successful link must survive the failed upsert.
    io.renameBusy = 1
    await expect(
      harness.executeCheckpoint(planWith([decision(callId)]), { turn: 2 }),
    ).rejects.toThrow(/could not write its final record/u)
    expect(status?.amendmentCoversFor?.(harness.agent, callId, DECISION_ID)).toBe(true)
    turnStart(harness, 3)
    goalMessage(harness, goal, 3)
    await expect(
      harness.executeCheckpoint(planWith([decision(callId)]), { turn: 3 }),
    ).rejects.toThrow(/already recorded/u)
  })

  it('keeps the hold when a saved checkpoint answer and the journal is unreadable', async () => {
    const harness = createHarness({ reviewVerdict: userOnly() })
    await harness.flush()
    const goal = setGoal(harness, { activation: 'disarmed', roundsStarted: 3 })
    turnStart(harness, 1)
    goalMessage(harness, goal, 3)
    const gate = await harness.questionGate(ASK, { pending: true })
    expect(gate.allowed).toBe(true)
    turnEnd(harness, COMPLETED, 1)
    harness.emitStatus('idle')
    await settle(harness)
    expect(withholding(harness)).toMatchObject({ reason: 'pending-decision' })

    // The user answers and the checkpoint saves the answer in turn 2.
    turnStart(harness, 2)
    goalMessage(harness, goal, 3)
    lateAnswer(
      harness,
      gate.callId,
      JSON.stringify({ answers: [{ id: DECISION_ID, selected: [DEFAULT_LABEL] }] }),
    )
    const checkpoint = await harness.executeCheckpoint(planWith([decision(gate.callId)]), {
      turn: 2,
    })
    expect(checkpoint.text).toContain('decisions: 1')
    // The acceptance journal is unreadable before the close: the saved answer
    // alone must not release the dependent decision.
    io.ledgerEio = true
    turnEnd(harness, COMPLETED, 2)
    harness.emitStatus('idle')
    await settle(harness)
    expect(countCalls(harness, 'resume')).toBe(0)
    expect(harness.goals.goal?.activation).not.toBe('armed')
    expect(withholding(harness)).toBeDefined()
  })

  it('merges a fresh reply to the original user-only question', async () => {
    const harness = createHarness({ reviewVerdict: userOnly() })
    await harness.flush()
    const goal = setGoal(harness, { activation: 'disarmed', roundsStarted: 3 })
    turnStart(harness, 1)
    goalMessage(harness, goal, 3)
    const gate = await harness.questionGate(ASK, { pending: true })
    expect(gate.allowed).toBe(true)
    turnEnd(harness, COMPLETED, 1)
    harness.emitStatus('idle')
    await settle(harness)
    expect(withholding(harness)).toMatchObject({ reason: 'pending-decision' })

    // No assumption record exists for a user-only review: the fresh reply must
    // still be collected into the checkpoint through the guard entry.
    turnStart(harness, 2)
    goalMessage(harness, goal, 3)
    lateAnswer(
      harness,
      gate.callId,
      JSON.stringify({ answers: [{ id: DECISION_ID, selected: [DEFAULT_LABEL] }] }),
    )
    const checkpoint = await harness.executeCheckpoint(planWith([]), { turn: 2 })
    expect(checkpoint.text).toContain('decisions: 1')
    turnEnd(harness, COMPLETED, 2)
    harness.emitStatus('idle')
    await settle(harness)
    expect(countCalls(harness, 'resume')).toBe(1)
  })
})

describe('unreadable question review', () => {
  it('keeps an assumed decision held when its grant is withdrawn but the review is unreadable', async () => {
    const harness = createHarness({
      reviewVerdict: operational('granted'),
      config: { assumptionPolicy: 'reversible', watchdogSeconds: 0 },
      initialGoal: { id: 'goal-1' },
    })
    const goal = harness.goals.goal
    if (goal === undefined) throw new Error('test goal missing')
    writeGrant(harness.workspace)
    turnStart(harness, 1)
    goalMessage(harness, goal, 1)
    const gate = await harness.questionGate(ASK, { pending: true })
    const checkpoint = await harness.executeCheckpoint(
      planWith([
        {
          id: DECISION_ID,
          askCallId: gate.callId,
          kind: 'assumed',
          option: DEFAULT_LABEL,
          reversible: true,
        },
      ]),
    )
    expect(checkpoint.text).toContain('decisions: 1')
    // The owner withdraws the only grant; the review read now fails with EIO.
    writeFileSync(grantFile(harness.workspace), '[]\n', 'utf8')
    expect(readFileSync(reviewPath(harness.workspace, 'goal-1', gate.callId), 'utf8')).toContain(
      'version',
    )
    io.reviewEio = true
    turnEnd(harness, COMPLETED, 1)
    harness.emitStatus('idle')
    await settle(harness)
    // The supervisor's own re-check already refuses the decision; its plan read
    // and the journal coverage read must agree.
    const status = harness.ctx.get('goalContinuityStatus') as
      | { assumptionActiveFor?: (agent: unknown, askCallId: unknown) => unknown }
      | undefined
    expect(status?.assumptionActiveFor?.(harness.agent, gate.callId)).toBe(false)
    expect(countCalls(harness, 'resume')).toBe(0)
    expect(harness.goals.goal?.activation).not.toBe('armed')
    expect(withholding(harness)).toMatchObject({ reason: 'pending-decision' })
  })

  it('does not revive a revoked grant when the review record is missing', async () => {
    const harness = createHarness({
      reviewVerdict: operational('granted'),
      config: { assumptionPolicy: 'reversible', watchdogSeconds: 0 },
      initialGoal: { id: 'goal-1' },
    })
    const goal = harness.goals.goal
    if (goal === undefined) throw new Error('test goal missing')
    writeGrant(harness.workspace)
    turnStart(harness, 1)
    goalMessage(harness, goal, 1)
    const gate = await harness.questionGate(ASK, { pending: true })
    const checkpoint = await harness.executeCheckpoint(
      planWith([
        {
          id: DECISION_ID,
          askCallId: gate.callId,
          kind: 'assumed',
          option: DEFAULT_LABEL,
          reversible: true,
        },
      ]),
    )
    expect(checkpoint.text).toContain('decisions: 1')
    // The grant is withdrawn and the review record is absent: the current-format
    // checkpoint must not fall back to the legacy receipt-only authority.
    writeFileSync(grantFile(harness.workspace), '[]\n', 'utf8')
    rmSync(reviewPath(harness.workspace, 'goal-1', gate.callId))
    turnEnd(harness, COMPLETED, 1)
    harness.emitStatus('idle')
    await settle(harness)
    const status = harness.ctx.get('goalContinuityStatus') as
      | {
          assumptionActiveFor?: (
            agent: unknown,
            askCallId: unknown,
            askCallIdKey?: unknown,
            legacy?: unknown,
          ) => unknown
        }
      | undefined
    expect(status?.assumptionActiveFor?.(harness.agent, gate.callId)).toBe(false)
    // Only the explicit legacy record marker keeps the receipt-only fallback.
    expect(status?.assumptionActiveFor?.(harness.agent, gate.callId, undefined, true)).toBe(true)
    expect(countCalls(harness, 'resume')).toBe(0)
    expect(harness.goals.goal?.activation).not.toBe('armed')
    expect(withholding(harness)).toMatchObject({ reason: 'pending-decision' })
  })
})

describe('independent replies', () => {
  it('does not revoke another ask answered in the same turn', async () => {
    const harness = createHarness({ reviewVerdict: operational() })
    await harness.flush()
    const goal = setGoal(harness, { activation: 'disarmed', roundsStarted: 3 })
    turnStart(harness, 1)
    goalMessage(harness, goal, 3)
    const askOf = (id: string): Record<string, unknown> => ({
      questions: [
        {
          id,
          question: QUESTION,
          options: [{ label: DEFAULT_LABEL }, { label: 'Use the session context' }],
        },
      ],
    })
    const first = await harness.questionGate(askOf('first-mode'), { pending: true })
    expect(first.allowed).toBe(true)
    assumePending(harness, first.callId)
    const second = await harness.questionGate(askOf('second-mode'), { pending: true })
    expect(second.allowed).toBe(true)
    assumePending(harness, second.callId)
    const status = harness.ctx.get('goalContinuityStatus') as
      | { assumptionActiveFor?: (agent: unknown, askCallId: unknown) => unknown }
      | undefined
    expect(status?.assumptionActiveFor?.(harness.agent, first.callId)).toBe(true)
    expect(status?.assumptionActiveFor?.(harness.agent, second.callId)).toBe(true)
    // A structured reply to the second ask must not revoke the first ask's trust.
    lateAnswer(
      harness,
      second.callId,
      JSON.stringify({ answers: [{ id: 'second-mode', selected: [DEFAULT_LABEL] }] }),
    )
    expect(status?.assumptionActiveFor?.(harness.agent, first.callId)).toBe(true)
    expect(status?.assumptionActiveFor?.(harness.agent, second.callId)).toBe(false)
  })
})

describe('decision evidence integrity', () => {
  it('does not auto-merge an answer to a call replaced by a confirmed re-ask', async () => {
    const harness = createHarness({ reviewVerdict: userOnly() })
    await harness.flush()
    const goal = setGoal(harness, { activation: 'disarmed' })
    turnStart(harness, 1)
    goalMessage(harness, goal, 1)
    const first = await harness.questionGate(ASK, { pending: true })
    expect(first.allowed).toBe(true)
    // A confirmed replacement ask for the same subject, still pending.
    const replacement = askCall(harness, ASK, { pending: true }, { turn: 1 })
    const guardPath = join(
      harness.workspace,
      '.dsh',
      'goal-continuity',
      'block-review',
      String(goal.id),
      'decisions.json',
    )
    const guard = JSON.parse(readFileSync(guardPath, 'utf8')) as {
      entries: Array<Record<string, unknown>>
    }
    const prior = guard.entries.find((entry) => entry.askCallId === first.callId)
    if (prior === undefined) throw new Error('decision guard entry missing')
    guard.entries.push({
      ...prior,
      askCallId: replacement,
      phase: 'pending',
      reask: true,
      reaskPrior: first.callId,
    })
    writeFileSync(guardPath, `${JSON.stringify(guard)}\n`, 'utf8')
    turnStart(harness, 2)
    goalMessage(harness, goal, 2)
    lateAnswer(
      harness,
      first.callId,
      JSON.stringify({ answers: [{ id: DECISION_ID, selected: [DEFAULT_LABEL] }] }),
    )
    const checkpoint = await harness.executeCheckpoint(planWith([]), { turn: 2 })
    expect(checkpoint.text).not.toContain('decisions: 1')
    const sessionKey = createHash('sha256').update(String(harness.session.id)).digest('hex')
    const record = JSON.parse(
      readFileSync(
        join(harness.workspace, '.dsh', 'work-checkpoints', sessionKey.slice(0, 16), '2.json'),
        'utf8',
      ),
    ) as { decisions?: unknown[] }
    expect(record.decisions ?? []).toHaveLength(0)
    // The explicit write of the replaced call is refused by the same check.
    await expect(
      harness.executeCheckpoint(planWith([decision(first.callId)]), { turn: 2 }),
    ).rejects.toThrow(/superseded by re-ask/u)
  })

  it('fails when the owner answers again while the checkpoint is being written', async () => {
    const harness = createHarness()
    await harness.flush()
    const goal = setGoal(harness, { activation: 'disarmed' })
    turnStart(harness, 1)
    goalMessage(harness, goal, 1)
    const callId = askCall(harness, ASK, {
      answers: [{ id: DECISION_ID, selected: [DEFAULT_LABEL] }],
    })
    io.duringStagedCheckpoint = () => {
      lateAnswer(
        harness,
        callId,
        JSON.stringify({ answers: [{ id: DECISION_ID, selected: ['Use the session context'] }] }),
      )
    }
    await expect(
      harness.executeCheckpoint(planWith([decision(callId)]), { turn: 1 }),
    ).rejects.toThrow(/answered again|retry the checkpoint/iu)
    const status = harness.ctx.get('goalContinuityStatus') as
      | {
          amendmentCoversFor?: (agent: unknown, askCallId: unknown, questionId: unknown) => unknown
        }
      | undefined
    expect(status?.amendmentCoversFor?.(harness.agent, callId, DECISION_ID)).toBe(false)
  })

  it('keeps the dependent hold when an independent plan fails to publish', async () => {
    const harness = createHarness()
    await harness.flush()
    const goal = setGoal(harness, { activation: 'disarmed' })
    turnStart(harness, 1)
    goalMessage(harness, goal, 1)
    const callId = askCall(harness, ASK, {
      answers: [{ id: DECISION_ID, selected: [DEFAULT_LABEL] }],
    })
    const dependent = await harness.executeCheckpoint(planWith([decision(callId)]), {
      turn: 1,
    })
    expect(dependent.text).toContain('decisions: 1')
    directMessage(harness)
    io.renameBusy = 1
    const failed = await harness.executeCheckpoint(independentPlan(), { turn: 1 })
    expect(failed.text).toMatch(/could not write its local record/u)
    turnEnd(harness, COMPLETED, 1)
    harness.emitStatus('idle')
    await settle(harness)
    // The failed call left no published receipt, so the dependent plan stands.
    expect(countCalls(harness, 'resume')).toBe(0)
    expect(withholding(harness)).toBeDefined()
  })

  it('keeps a confirmed independent plan when a repeat publish fails', async () => {
    const harness = createHarness()
    await harness.flush()
    const goal = setGoal(harness, { activation: 'disarmed' })
    turnStart(harness, 1)
    goalMessage(harness, goal, 1)
    await harness.executeCheckpoint(planWith([]), { turn: 1 })
    const callId = askCall(harness, ASK, {
      answers: [{ id: DECISION_ID, selected: [DEFAULT_LABEL] }],
    })
    turnEnd(harness, COMPLETED, 1)
    harness.emitStatus('idle')
    await harness.flush()
    expect(withholding(harness)).toMatchObject({ reason: 'user_decision', subject: callId })
    turnStart(harness, 2)
    goalMessage(harness, goal, 2)
    directMessage(harness)
    // The independent plan publishes and becomes the confirmed plan.
    await harness.executeCheckpoint(independentPlan(), { turn: 2 })
    // A repeat publish fails after its staged write: the confirmed record stays.
    io.renameBusy = 1
    const failed = await harness.executeCheckpoint(independentPlan(), { turn: 2 })
    expect(failed.text).toMatch(/could not write its (?:local|final) record/u)
    turnEnd(harness, COMPLETED, 2)
    harness.emitStatus('idle')
    await harness.flush()
    // The failed call kept the previous receipt; it must not replace the
    // confirmed independent plan with an unknown dependency.
    expect(countCalls(harness, 'resume')).toBe(1)
  })

  it('keeps the hold when a successful plan next quotes the failed-publish wording', async () => {
    const harness = createHarness()
    await harness.flush()
    const goal = setGoal(harness, { activation: 'disarmed' })
    turnStart(harness, 1)
    goalMessage(harness, goal, 1)
    const checkpoint = await harness.executeCheckpoint(
      {
        ...planWith([]),
        next: 'Investigate why the checkpoint could not write its local record',
      },
      { turn: 1 },
    )
    expect(checkpoint.text).toContain('recorded')
    const callId = askCall(harness, ASK, {
      answers: [{ id: DECISION_ID, selected: [DEFAULT_LABEL] }],
    })
    turnEnd(harness, COMPLETED, 1)
    harness.emitStatus('idle')
    await harness.flush()
    expect(withholding(harness)).toMatchObject({ reason: 'user_decision', subject: callId })
    turnStart(harness, 2)
    goalMessage(harness, goal, 2)
    directMessage(harness)
    turnEnd(harness, COMPLETED, 2)
    harness.emitStatus('idle')
    await harness.flush()
    // The phrase is model text in `next`, not the service's failed-publish
    // header: the successful plan still depends on the revoked answer.
    expect(countCalls(harness, 'resume')).toBe(0)
    expect(withholding(harness)).toMatchObject({ reason: 'user_decision' })
  })

  it('treats a damaged journal row as unreadable and refuses the replay', async () => {
    const { harness, goal, callId } = await openAnswer()
    turnStart(harness, 2)
    goalMessage(harness, goal, 2)
    const accepted = await harness.executeCheckpoint(planWith([decision(callId)]), { turn: 2 })
    expect(accepted.text).toContain('decisions: 1')
    // A later plan replaces the receipt; the journal is the only acceptance.
    await harness.executeCheckpoint(independentPlan(), { turn: 2 })
    const journalPath = join(
      goalContinuityStateDirectory(harness.workspace, harness.session.id),
      'amendments.json',
    )
    const journal = JSON.parse(readFileSync(journalPath, 'utf8')) as {
      entries: Array<Record<string, unknown>>
    }
    delete journal.entries[0]?.answerDigest
    writeFileSync(journalPath, `${JSON.stringify(journal)}\n`, 'utf8')
    turnStart(harness, 3)
    goalMessage(harness, goal, 3)
    await expect(
      harness.executeCheckpoint(planWith([decision(callId)]), { turn: 3 }),
    ).rejects.toThrow(/journal|unreadable|retry/u)
  })

  it('reports a journal whose entries are not an array as unreadable', async () => {
    const harness = createHarness()
    await harness.flush()
    const journalPath = join(
      goalContinuityStateDirectory(harness.workspace, harness.session.id),
      'amendments.json',
    )
    mkdirSync(dirname(journalPath), { recursive: true })
    writeFileSync(journalPath, `${JSON.stringify({ version: 1, entries: null })}\n`, 'utf8')
    const status = harness.ctx.get('goalContinuityStatus') as
      | {
          amendmentJournalStateFor?: (agent: unknown) => unknown
          amendmentCoversFor?: (agent: unknown, askCallId: unknown, questionId: unknown) => unknown
        }
      | undefined
    expect(status?.amendmentJournalStateFor?.(harness.agent)).toBe('unreadable')
    expect(status?.amendmentCoversFor?.(harness.agent, 'ask-any', DECISION_ID)).toBe(false)
  })

  it('refuses a replay after an older journal copy is restored', async () => {
    const { harness, goal, callId } = await openAnswer()
    const journalPath = join(
      goalContinuityStateDirectory(harness.workspace, harness.session.id),
      'amendments.json',
    )
    let older: string | undefined
    try {
      older = readFileSync(journalPath, 'utf8')
    } catch {
      older = undefined
    }
    turnStart(harness, 2)
    goalMessage(harness, goal, 2)
    const accepted = await harness.executeCheckpoint(planWith([decision(callId)]), { turn: 2 })
    expect(accepted.text).toContain('decisions: 1')
    await harness.executeCheckpoint(independentPlan(), { turn: 2 })
    turnStart(harness, 3)
    goalMessage(harness, goal, 3)
    await expect(
      harness.executeCheckpoint(planWith([decision(callId)]), { turn: 3 }),
    ).rejects.toThrow(/already recorded/u)
    // A byte-perfect older copy no longer matches the confirmed result marker.
    if (older === undefined) rmSync(journalPath, { force: true })
    else writeFileSync(journalPath, older, 'utf8')
    const status = harness.ctx.get('goalContinuityStatus') as
      | { amendmentJournalStateFor?: (agent: unknown) => unknown }
      | undefined
    expect(status?.amendmentJournalStateFor?.(harness.agent)).toBe('unreadable')
    await expect(
      harness.executeCheckpoint(planWith([decision(callId)]), { turn: 3 }),
    ).rejects.toThrow(/journal|unreadable|retry/u)
  })

  it('treats a journal row whose sequence contradicts the answer as unreadable', async () => {
    const { harness, goal, callId } = await openAnswer()
    turnStart(harness, 2)
    goalMessage(harness, goal, 2)
    const accepted = await harness.executeCheckpoint(planWith([decision(callId)]), { turn: 2 })
    expect(accepted.text).toContain('decisions: 1')
    // A later reply to the same ask advances the observed answer sequence.
    lateAnswer(
      harness,
      callId,
      JSON.stringify({ answers: [{ id: DECISION_ID, selected: ['Use the session context'] }] }),
    )
    const laterSeq = (
      harness.session.snapshotEvents() as unknown as Array<{ readonly seq?: number }>
    ).at(-1)?.seq
    if (laterSeq === undefined) throw new Error('later answer sequence missing')
    const journalPath = join(
      goalContinuityStateDirectory(harness.workspace, harness.session.id),
      'amendments.json',
    )
    const journal = JSON.parse(readFileSync(journalPath, 'utf8')) as {
      entries: Array<Record<string, unknown>>
    }
    if (journal.entries[0] === undefined) throw new Error('journal entry missing')
    journal.entries[0].answerSeq = laterSeq
    writeFileSync(journalPath, `${JSON.stringify(journal)}\n`, 'utf8')
    const status = harness.ctx.get('goalContinuityStatus') as
      | {
          amendmentJournalStateFor?: (agent: unknown) => unknown
          amendmentCoversFor?: (agent: unknown, askCallId: unknown, questionId: unknown) => unknown
        }
      | undefined
    expect(status?.amendmentJournalStateFor?.(harness.agent)).toBe('unreadable')
    expect(status?.amendmentCoversFor?.(harness.agent, callId, DECISION_ID)).toBe(false)
    // The supervisor applies the same integrity check: the later answer keeps
    // its hold instead of being credited by the saved plan.
    turnEnd(harness, COMPLETED, 2)
    harness.emitStatus('idle')
    await settle(harness)
    expect(countCalls(harness, 'resume')).toBe(0)
    expect(withholding(harness)).toMatchObject({ reason: 'user_decision' })
    turnStart(harness, 3)
    goalMessage(harness, goal, 3)
    await expect(
      harness.executeCheckpoint(planWith([decision(callId)]), { turn: 3 }),
    ).rejects.toThrow(/journal|unreadable|retry/u)
  })

  it('records the 33rd accepted answer in a later turn', async () => {
    const harness = createHarness()
    await harness.flush()
    const goal = setGoal(harness, { activation: 'disarmed' })
    const journalPath = join(
      goalContinuityStateDirectory(harness.workspace, harness.session.id),
      'amendments.json',
    )
    mkdirSync(dirname(journalPath), { recursive: true })
    const entries = Array.from({ length: 32 }, (_, index) => ({
      goalId: String(goal.id),
      askCallId: `old-ask-${String(index)}`,
      questionKey: createHash('sha256')
        .update(`old-question-${String(index)}`)
        .digest('hex')
        .slice(0, 32),
      answerSeq: 0,
      answerDigest: createHash('sha256')
        .update(`old-answer-${String(index)}`)
        .digest('hex')
        .slice(0, 32),
      turn: 1,
      callSeq: 1,
      at: '',
    }))
    writeFileSync(journalPath, `${JSON.stringify({ version: 1, entries })}\n`, 'utf8')
    turnStart(harness, 2)
    goalMessage(harness, goal, 2)
    const callId = askCall(harness, ASK, {
      answers: [{ id: DECISION_ID, selected: [DEFAULT_LABEL] }],
    })
    const checkpoint = await harness.executeCheckpoint(planWith([decision(callId)]), { turn: 2 })
    expect(checkpoint.text).toContain('decisions: 1')
  })

  it('fails when the owner answers again during the final publish', async () => {
    const harness = createHarness()
    await harness.flush()
    const goal = setGoal(harness, { activation: 'disarmed' })
    turnStart(harness, 1)
    goalMessage(harness, goal, 1)
    const callId = askCall(harness, ASK, {
      answers: [{ id: DECISION_ID, selected: [DEFAULT_LABEL] }],
    })
    io.duringFinalRename = () => {
      lateAnswer(
        harness,
        callId,
        JSON.stringify({ answers: [{ id: DECISION_ID, selected: ['Use the session context'] }] }),
      )
    }
    await expect(
      harness.executeCheckpoint(planWith([decision(callId)]), { turn: 1 }),
    ).rejects.toThrow(/answered again|retry the checkpoint/iu)
    const sessionKey = createHash('sha256').update(String(harness.session.id)).digest('hex')
    expect(
      existsSync(
        join(harness.workspace, '.dsh', 'work-checkpoints', sessionKey.slice(0, 16), '1.json'),
      ),
    ).toBe(false)
    const status = harness.ctx.get('goalContinuityStatus') as
      | {
          amendmentCoversFor?: (agent: unknown, askCallId: unknown, questionId: unknown) => unknown
        }
      | undefined
    expect(status?.amendmentCoversFor?.(harness.agent, callId, DECISION_ID)).toBe(false)
  })

  it('restores the previous same-turn record when a repeat publish is rolled back', async () => {
    const harness = createHarness()
    await harness.flush()
    const goal = setGoal(harness, { activation: 'disarmed' })
    turnStart(harness, 1)
    goalMessage(harness, goal, 1)
    const first = await harness.executeCheckpoint(planWith([]), { turn: 1 })
    expect(first.text).toContain('decisions: 0')
    const sessionKey = createHash('sha256').update(String(harness.session.id)).digest('hex')
    const recordPath = join(
      harness.workspace,
      '.dsh',
      'work-checkpoints',
      sessionKey.slice(0, 16),
      '1.json',
    )
    const previous = readFileSync(recordPath, 'utf8')
    const callId = askCall(harness, ASK, {
      answers: [{ id: DECISION_ID, selected: [DEFAULT_LABEL] }],
    })
    io.duringFinalRename = () => {
      lateAnswer(
        harness,
        callId,
        JSON.stringify({ answers: [{ id: DECISION_ID, selected: ['Use the session context'] }] }),
      )
    }
    await expect(
      harness.executeCheckpoint(planWith([decision(callId)]), { turn: 1 }),
    ).rejects.toThrow(/answered again/u)
    // The first successful same-turn record survives the rolled-back repeat.
    expect(readFileSync(recordPath, 'utf8')).toBe(previous)
  })

  it('aborts before replacing the record when the predecessor read fails', async () => {
    const harness = createHarness()
    await harness.flush()
    const goal = setGoal(harness, { activation: 'disarmed' })
    turnStart(harness, 1)
    goalMessage(harness, goal, 1)
    const first = await harness.executeCheckpoint(planWith([]), { turn: 1 })
    expect(first.text).toContain('decisions: 0')
    const sessionKey = createHash('sha256').update(String(harness.session.id)).digest('hex')
    const recordPath = join(
      harness.workspace,
      '.dsh',
      'work-checkpoints',
      sessionKey.slice(0, 16),
      '1.json',
    )
    const previous = readFileSync(recordPath, 'utf8')
    const callId = askCall(harness, ASK, {
      answers: [{ id: DECISION_ID, selected: [DEFAULT_LABEL] }],
    })
    io.recordReadEio = true
    await expect(
      harness.executeCheckpoint(planWith([decision(callId)]), { turn: 1 }),
    ).rejects.toThrow(/could not (read the previous|recover a previous)/u)
    io.recordReadEio = false
    expect(readFileSync(recordPath, 'utf8')).toBe(previous)
  })

  it('keeps the rollback copy when the restore fails and recovers on retry', async () => {
    const harness = createHarness()
    await harness.flush()
    const goal = setGoal(harness, { activation: 'disarmed' })
    turnStart(harness, 1)
    goalMessage(harness, goal, 1)
    const first = await harness.executeCheckpoint(planWith([]), { turn: 1 })
    expect(first.text).toContain('decisions: 0')
    const sessionKey = createHash('sha256').update(String(harness.session.id)).digest('hex')
    const recordPath = join(
      harness.workspace,
      '.dsh',
      'work-checkpoints',
      sessionKey.slice(0, 16),
      '1.json',
    )
    const previous = readFileSync(recordPath, 'utf8')
    const callId = askCall(harness, ASK, {
      answers: [{ id: DECISION_ID, selected: [DEFAULT_LABEL] }],
    })
    io.duringFinalRename = () => {
      lateAnswer(
        harness,
        callId,
        JSON.stringify({ answers: [{ id: DECISION_ID, selected: ['Use the session context'] }] }),
      )
    }
    io.restoreBusy = 1
    await expect(
      harness.executeCheckpoint(planWith([decision(callId)]), { turn: 1 }),
    ).rejects.toThrow(/answered again/u)
    const rollbackPath = `${recordPath}.rollback`
    expect(existsSync(rollbackPath)).toBe(true)
    const copy = JSON.parse(readFileSync(rollbackPath, 'utf8')) as { record?: unknown }
    expect(copy.record).toBe(previous)
    // The next call recovers the predecessor before its own publish.
    const retry = await harness.executeCheckpoint(planWith([]), { turn: 1 })
    expect(retry.text).toContain('decisions: 0')
    // The copy stays until the next call's confirmed-scan cleanup.
    expect(existsSync(rollbackPath)).toBe(true)
  })

  it('restores the confirmed journal when the final rename fails', async () => {
    const { harness, goal, callId } = await openAnswer()
    turnStart(harness, 2)
    goalMessage(harness, goal, 2)
    const accepted = await harness.executeCheckpoint(planWith([decision(callId)]), { turn: 2 })
    expect(accepted.text).toContain('decisions: 1')
    // B answers the same question; the publish fails after the journal write.
    lateAnswer(
      harness,
      callId,
      JSON.stringify({ answers: [{ id: DECISION_ID, selected: ['Use the session context'] }] }),
    )
    const bDecision = {
      id: DECISION_ID,
      askCallId: callId,
      kind: 'answered',
      option: 'Use the session context',
    }
    io.renameBusy = 1
    await expect(harness.executeCheckpoint(planWith([bDecision]), { turn: 2 })).rejects.toThrow(
      /final record/u,
    )
    io.renameBusy = 0
    const status = harness.ctx.get('goalContinuityStatus') as
      | { amendmentJournalStateFor?: (agent: unknown) => unknown }
      | undefined
    // The confirmed A journal is back, not the unconfirmed B row.
    expect(status?.amendmentJournalStateFor?.(harness.agent)).toBe('ok')
    const retry = await harness.executeCheckpoint(planWith([bDecision]), { turn: 2 })
    expect(retry.text).toContain('decisions: 1')
  })

  it('clears a skipped batch question after its confirmed re-ask', async () => {
    const harness = createHarness()
    await harness.flush()
    const goal = setGoal(harness, { activation: 'disarmed' })
    turnStart(harness, 1)
    goalMessage(harness, goal, 1)
    const first = await harness.questionGate(
      {
        questions: [
          { id: 'primary', question: 'primary?', options: [{ label: 'x' }] },
          { id: 'backup', question: 'backup?', options: [{ label: 'y' }] },
        ],
      },
      {
        answers: [
          { id: 'primary', selected: ['x'] },
          { id: 'backup', selected: [] },
        ],
      },
    )
    expect(first.allowed).toBe(true)
    // The answered primary stays recorded only by its own call; the skipped
    // backup keeps the hold.
    turnEnd(harness, COMPLETED, 1)
    harness.emitStatus('idle')
    await settle(harness)
    expect(countCalls(harness, 'resume')).toBe(0)
    expect(withholding(harness)).toMatchObject({ reason: 'user_decision' })
    turnStart(harness, 2)
    goalMessage(harness, goal, 2)
    // The skipped-question right is per question: the answered primary may not
    // be re-asked, and no replacement may be linked to it.
    const primaryReask = await harness.questionGate(
      { questions: [{ id: 'primary', question: 'primary?', options: [{ label: 'x' }] }] },
      { answers: [{ id: 'primary', selected: ['x'] }] },
    )
    expect(primaryReask.allowed, JSON.stringify(primaryReask.decision)).toBe(false)
    const reask = await harness.questionGate(
      { questions: [{ id: 'backup', question: 'backup?', options: [{ label: 'y' }] }] },
      { answers: [{ id: 'backup', selected: ['y'] }] },
    )
    expect(reask.allowed, JSON.stringify(reask.decision)).toBe(true)
    // The original primary answer and the linked backup answer are recorded
    // together; the partial re-ask replaces only backup.
    const checkpoint = await harness.executeCheckpoint(
      {
        ...independentPlan(),
        decisions: [
          { id: 'primary', askCallId: first.callId, kind: 'answered', option: 'x' },
          { id: 'backup', askCallId: reask.callId, kind: 'answered', option: 'y' },
        ],
      },
      { turn: 2 },
    )
    expect(checkpoint.text).toContain('decisions: 2')
    turnEnd(harness, COMPLETED, 2)
    harness.emitStatus('idle')
    await settle(harness)
    expect(countCalls(harness, 'resume')).toBe(1)
    // A repeated evaluation does not resume again.
    harness.emitStatus('idle')
    await settle(harness)
    expect(countCalls(harness, 'resume')).toBe(1)
  })
})

/** The per-turn checkpoint record path for one harness session. */
function recordPathFor(harness: Harness, turn: number): string {
  const sessionKey = createHash('sha256').update(String(harness.session.id)).digest('hex')
  return join(
    harness.workspace,
    '.dsh',
    'work-checkpoints',
    sessionKey.slice(0, 16),
    `${turn}.json`,
  )
}

describe('state-persistence invariants', () => {
  it('keeps the dependent hold when the last plan receipt cannot be read', async () => {
    const harness = createHarness()
    await harness.flush()
    const goal = setGoal(harness, { activation: 'disarmed' })
    turnStart(harness, 1)
    goalMessage(harness, goal, 1)
    await harness.executeCheckpoint(planWith([]), { turn: 1 })
    const callId = askCall(harness, ASK, {
      answers: [{ id: DECISION_ID, selected: [DEFAULT_LABEL] }],
    })
    turnEnd(harness, COMPLETED, 1)
    harness.emitStatus('idle')
    await harness.flush()
    expect(withholding(harness)).toMatchObject({ reason: 'user_decision', subject: callId })
    // The revocation arrives; a read error on the dependent plan's receipt must
    // not be treated as proof that the plan is independent of the answer.
    turnStart(harness, 2)
    goalMessage(harness, goal, 2)
    directMessage(harness)
    io.recordReadEio = true
    turnEnd(harness, COMPLETED, 2)
    harness.emitStatus('idle')
    await harness.flush()
    expect(countCalls(harness, 'resume')).toBe(0)
    expect(withholding(harness)).toMatchObject({ reason: 'user_decision' })
    // A successful read keeps the hold while the dependent plan still stands.
    io.recordReadEio = false
    harness.emitStatus('idle')
    await harness.flush()
    expect(countCalls(harness, 'resume')).toBe(0)
    // A new independent plan is what releases the obsolete hold.
    turnStart(harness, 3)
    goalMessage(harness, goal, 3)
    await harness.executeCheckpoint(independentPlan(), { turn: 3 })
    turnEnd(harness, COMPLETED, 3)
    harness.emitStatus('idle')
    await harness.flush()
    expect(countCalls(harness, 'resume')).toBe(1)
  })

  it('keeps the dependent hold when the receipt directory cannot be listed', async () => {
    const harness = createHarness()
    await harness.flush()
    const goal = setGoal(harness, { activation: 'disarmed' })
    turnStart(harness, 1)
    goalMessage(harness, goal, 1)
    await harness.executeCheckpoint(planWith([]), { turn: 1 })
    const callId = askCall(harness, ASK, {
      answers: [{ id: DECISION_ID, selected: [DEFAULT_LABEL] }],
    })
    turnEnd(harness, COMPLETED, 1)
    harness.emitStatus('idle')
    await harness.flush()
    expect(withholding(harness)).toMatchObject({ reason: 'user_decision', subject: callId })
    turnStart(harness, 2)
    goalMessage(harness, goal, 2)
    directMessage(harness)
    // The receipt directory cannot be listed, while the last dependent plan's
    // file is readable at its known path. The plan still depends on the revoked
    // answer, so the hold must stay and no resume may fire.
    io.receiptDirEio = true
    turnEnd(harness, COMPLETED, 2)
    harness.emitStatus('idle')
    await harness.flush()
    expect(countCalls(harness, 'resume')).toBe(0)
    expect(withholding(harness)).toMatchObject({ reason: 'user_decision' })
    io.receiptDirEio = false
    harness.emitStatus('idle')
    await harness.flush()
    expect(countCalls(harness, 'resume')).toBe(0)
  })

  it('keeps the rollback copy when the current record cannot be read', async () => {
    const harness = createHarness()
    await harness.flush()
    const goal = setGoal(harness, { activation: 'disarmed' })
    turnStart(harness, 1)
    goalMessage(harness, goal, 1)
    const first = await harness.executeCheckpoint(planWith([]), { turn: 1 })
    expect(first.text).toContain('decisions: 0')
    const recordPath = recordPathFor(harness, 1)
    const previous = readFileSync(recordPath, 'utf8')
    const rollbackPath = `${recordPath}.rollback`
    const callId = askCall(harness, ASK, {
      answers: [{ id: DECISION_ID, selected: [DEFAULT_LABEL] }],
    })
    // The answer changes during the final rename and both restores fail, so the
    // rejected record stays and the rollback copy is the only predecessor.
    io.duringFinalRename = () => {
      lateAnswer(
        harness,
        callId,
        JSON.stringify({ answers: [{ id: DECISION_ID, selected: ['Use the session context'] }] }),
      )
    }
    io.restoreBusy = 2
    await expect(
      harness.executeCheckpoint(planWith([decision(callId)]), { turn: 1 }),
    ).rejects.toThrow(/answered again or revoked/u)
    expect(existsSync(rollbackPath)).toBe(true)
    expect(JSON.parse(readFileSync(rollbackPath, 'utf8'))).toMatchObject({ record: previous })
    // The current record is now unreadable: the call must fail retryably and
    // keep the copy instead of deleting the confirmed predecessor.
    io.recordReadEio = true
    await expect(harness.executeCheckpoint(planWith([]), { turn: 1 })).rejects.toThrow(
      /could not recover a previous checkpoint record.*retry/u,
    )
    io.recordReadEio = false
    expect(existsSync(rollbackPath)).toBe(true)
    expect(JSON.parse(readFileSync(rollbackPath, 'utf8'))).toMatchObject({ record: previous })
    // A readable record lets the next call restore the predecessor first.
    const retry = await harness.executeCheckpoint(planWith([]), { turn: 1 })
    expect(retry.text).toContain('recorded')
  })

  it('restores the confirmed journal before a next-turn amendment retry', async () => {
    const { harness, goal, callId } = await openAnswer()
    turnStart(harness, 2)
    goalMessage(harness, goal, 2)
    const accepted = await harness.executeCheckpoint(planWith([decision(callId)]), { turn: 2 })
    expect(accepted.text).toContain('decisions: 1')
    // B answers the same question. Its final rename and the journal restore both
    // fail, leaving the unconfirmed B row on disk.
    lateAnswer(
      harness,
      callId,
      JSON.stringify({ answers: [{ id: DECISION_ID, selected: ['Use the session context'] }] }),
    )
    const bDecision = {
      id: DECISION_ID,
      askCallId: callId,
      kind: 'answered',
      option: 'Use the session context',
    }
    io.renameBusy = 1
    io.restoreBusy = 1
    await expect(harness.executeCheckpoint(planWith([bDecision]), { turn: 2 })).rejects.toThrow(
      /could not write its final record/u,
    )
    io.renameBusy = 0
    io.restoreBusy = 0
    const status = harness.ctx.get('goalContinuityStatus') as
      | { amendmentJournalStateFor?: (agent: unknown) => unknown }
      | undefined
    expect(status?.amendmentJournalStateFor?.(harness.agent)).toBe('unreadable')
    // The retry happens in the next turn, where the cross-turn amendment check
    // reads the journal first: the recovery must restore the confirmed journal
    // and plan from the rollback copy before that check.
    turnEnd(harness, COMPLETED, 2)
    harness.emitStatus('idle')
    await harness.flush()
    turnStart(harness, 3)
    goalMessage(harness, goal, 3)
    const retry = await harness.executeCheckpoint(planWith([bDecision]), { turn: 3 })
    expect(retry.text).toContain('decisions: 1')
    expect(status?.amendmentJournalStateFor?.(harness.agent)).toBe('ok')
  })

  it('keeps the confirmed record and journal when the answer changes during rollback cleanup', async () => {
    const { harness, goal, callId } = await openAnswer()
    turnStart(harness, 2)
    goalMessage(harness, goal, 2)
    const accepted = await harness.executeCheckpoint(planWith([decision(callId)]), { turn: 2 })
    expect(accepted.text).toContain('decisions: 1')
    const recordPath = recordPathFor(harness, 2)
    const rollbackPath = `${recordPath}.rollback`
    const confirmed = readFileSync(recordPath, 'utf8')
    expect(existsSync(rollbackPath)).toBe(true)
    // The next call's recovery deletes the prior rollback copy. The answer
    // changes during that deferred cleanup, after the earlier call returned.
    io.duringCleanup = () => {
      lateAnswer(
        harness,
        callId,
        JSON.stringify({ answers: [{ id: DECISION_ID, selected: ['Use the session context'] }] }),
      )
    }
    await expect(
      harness.executeCheckpoint(planWith([decision(callId)]), { turn: 2 }),
    ).rejects.toThrow(/contradicts the actual answer|answered again|already recorded/u)
    expect(existsSync(rollbackPath)).toBe(false)
    // The earlier confirmed record and journal survive; the new answer is not
    // covered until a fresh checkpoint records it.
    expect(readFileSync(recordPath, 'utf8')).toBe(confirmed)
    const status = harness.ctx.get('goalContinuityStatus') as
      | {
          amendmentJournalStateFor?: (agent: unknown) => unknown
          amendmentCoversFor?: (agent: unknown, askCallId: unknown, questionId: unknown) => unknown
        }
      | undefined
    expect(status?.amendmentJournalStateFor?.(harness.agent)).toBe('ok')
    expect(status?.amendmentCoversFor?.(harness.agent, callId, DECISION_ID)).toBe(false)
    const next = await harness.executeCheckpoint(
      planWith([
        {
          id: DECISION_ID,
          askCallId: callId,
          kind: 'answered',
          option: 'Use the session context',
        },
      ]),
      { turn: 2 },
    )
    expect(next.text).toContain('decisions: 1')
    expect(status?.amendmentCoversFor?.(harness.agent, callId, DECISION_ID)).toBe(true)
  })
})

describe('answer-validity invariants', () => {
  it('fails when a direct message revokes the answer during the final publish', async () => {
    const harness = createHarness()
    await harness.flush()
    const goal = setGoal(harness, { activation: 'disarmed' })
    turnStart(harness, 1)
    goalMessage(harness, goal, 1)
    const callId = askCall(harness, ASK, {
      answers: [{ id: DECISION_ID, selected: [DEFAULT_LABEL] }],
    })
    io.duringFinalRename = () => directMessage(harness)
    await expect(
      harness.executeCheckpoint(planWith([decision(callId)]), { turn: 1 }),
    ).rejects.toThrow(/answered again or revoked.*retry the checkpoint/iu)
    // The published record is removed and no acceptance survives the rejection.
    expect(existsSync(recordPathFor(harness, 1))).toBe(false)
    const status = harness.ctx.get('goalContinuityStatus') as
      | {
          amendmentCoversFor?: (agent: unknown, askCallId: unknown, questionId: unknown) => unknown
        }
      | undefined
    expect(status?.amendmentCoversFor?.(harness.agent, callId, DECISION_ID)).toBe(false)
  })

  it('does not let an assumed receipt block the explicit human answer', async () => {
    const harness = createHarness({ reviewVerdict: operational() })
    await harness.flush()
    const goal = setGoal(harness, { activation: 'disarmed' })
    turnStart(harness, 1)
    goalMessage(harness, goal, 1)
    const gate = await harness.questionGate(ASK, { pending: true })
    expect(gate.allowed).toBe(true)
    assumePending(harness, gate.callId)
    // The owner answers red while the assumption publish (blue) is in flight: the
    // receipt stores only the assumption.
    io.duringStagedCheckpoint = () => {
      lateAnswer(
        harness,
        gate.callId,
        JSON.stringify({ answers: [{ id: DECISION_ID, selected: ['Use the session context'] }] }),
      )
    }
    const assumed = await harness.executeCheckpoint(
      planWith([
        {
          id: DECISION_ID,
          askCallId: gate.callId,
          kind: 'assumed',
          option: DEFAULT_LABEL,
          reversible: true,
        },
      ]),
      { turn: 1 },
    )
    expect(assumed.text).toContain('decisions: 1')
    turnStart(harness, 2)
    goalMessage(harness, goal, 2)
    // The explicit answered record for the same question and event must land; an
    // assumed receipt is not proof that a human answer was already recorded.
    const answered = await harness.executeCheckpoint(
      planWith([
        {
          id: DECISION_ID,
          askCallId: gate.callId,
          kind: 'answered',
          option: 'Use the session context',
        },
      ]),
      { turn: 2 },
    )
    expect(answered.text).toContain('decisions: 1')
  })
})

describe('question-identity invariants', () => {
  it('does not let a redacted display id cover a different question', async () => {
    const harness = createHarness()
    await harness.flush()
    const goal = setGoal(harness, { activation: 'disarmed' })
    // The first id is a workspace path: the record stores it redacted to the
    // same text as the second, literal question id.
    const firstId = `${harness.workspace}/q`
    const secondId = '[workspace]/q'
    const ask = {
      questions: [
        { id: firstId, question: 'the first question?', options: [{ label: 'a' }] },
        { id: secondId, question: 'the second question?', options: [{ label: 'a' }] },
      ],
    }
    turnStart(harness, 1)
    goalMessage(harness, goal, 1)
    const callId = askCall(harness, ask, {
      answers: [
        { id: firstId, selected: ['a'] },
        { id: secondId, selected: [] },
      ],
    })
    turnEnd(harness, COMPLETED, 1)
    harness.emitStatus('idle')
    await harness.flush()
    expect(withholding(harness)).toMatchObject({ reason: 'user_decision' })
    turnStart(harness, 2)
    goalMessage(harness, goal, 2)
    const amended = await harness.executeCheckpoint(
      {
        outcome: 'continue',
        verified: ['the first answer was recorded'],
        lanes: [{ id: 'main', owner: 'lead', scope: ['src'], state: 'running' }],
        bottleneck: { id: firstId, owner: 'lead', action: 'user_decision', blockingLanes: [] },
        next: 'continue with the first answer',
        decisions: [{ id: firstId, askCallId: callId, kind: 'answered', option: 'a' }],
      },
      { turn: 2 },
    )
    expect(amended.text).toContain('decisions: 1')
    const status = harness.ctx.get('goalContinuityStatus') as
      | { heldQuestionIdsFor?: (agent: unknown, askCallId: unknown) => unknown }
      | undefined
    expect(status?.heldQuestionIdsFor?.(harness.agent, callId)).toEqual([secondId])
    // The full-identity key does not cover the literal id, so the close holds.
    turnEnd(harness, COMPLETED, 2)
    harness.emitStatus('idle')
    await harness.flush()
    expect(countCalls(harness, 'resume')).toBe(0)
    expect(withholding(harness)).toMatchObject({ reason: 'user_decision' })
    expect(JSON.stringify(withholding(harness))).toContain(secondId)
  })

  it('keeps a skipped question open when another ask reuses its public id', async () => {
    const harness = createHarness({ reviewVerdict: operational() })
    await harness.flush()
    const goal = setGoal(harness, { activation: 'disarmed' })
    const planFor = (
      bottleneckId: string,
      decisions: readonly Record<string, unknown>[],
    ): Record<string, unknown> => ({
      outcome: 'continue',
      verified: ['the answer was recorded'],
      lanes: [{ id: 'main', owner: 'lead', scope: ['src'], state: 'running' }],
      bottleneck: { id: bottleneckId, owner: 'lead', action: 'user_decision', blockingLanes: [] },
      next: 'continue after the decision',
      decisions,
    })
    const pack = {
      questions: [
        {
          id: 'size',
          question: 'What title size?',
          options: [{ label: 'small' }, { label: 'large' }],
        },
        {
          id: 'color',
          question: 'What title color?',
          options: [{ label: 'red' }, { label: 'blue' }],
        },
      ],
    }
    turnStart(harness, 1)
    goalMessage(harness, goal, 1)
    const original = await harness.questionGate(pack, {
      answers: [
        { id: 'size', selected: ['small'] },
        { id: 'color', selected: [] },
      ],
    })
    expect(original.allowed, JSON.stringify(original.decision)).toBe(true)
    turnEnd(harness, COMPLETED, 1)
    harness.emitStatus('idle')
    await harness.flush()
    expect(withholding(harness)).toMatchObject({ reason: 'user_decision' })
    // Record the answered title size; the skipped title color keeps its hold.
    turnStart(harness, 2)
    goalMessage(harness, goal, 2)
    const recordedSize = await harness.executeCheckpoint(
      planFor('size', [
        { id: 'size', askCallId: original.callId, kind: 'answered', option: 'small' },
      ]),
      { turn: 2 },
    )
    expect(recordedSize.text).toContain('decisions: 1')
    const status = harness.ctx.get('goalContinuityStatus') as
      | { heldQuestionIdsFor?: (agent: unknown, askCallId: unknown) => unknown }
      | undefined
    expect(status?.heldQuestionIdsFor?.(harness.agent, original.callId)).toEqual(['color'])
    // A later footer-color question reuses the public id but is not the header
    // color: its answer must not release the skipped question's hold.
    turnStart(harness, 3)
    goalMessage(harness, goal, 3)
    const footer = await harness.questionGate(
      {
        questions: [
          {
            id: 'color',
            question: 'What footer color?',
            options: [{ label: 'red' }, { label: 'blue' }],
          },
        ],
      },
      { answers: [{ id: 'color', selected: ['red'] }] },
    )
    expect(footer.allowed, JSON.stringify(footer.decision)).toBe(true)
    const recordedFooter = await harness.executeCheckpoint(
      planFor('color', [
        { id: 'color', askCallId: footer.callId, kind: 'answered', option: 'red' },
      ]),
      { turn: 3 },
    )
    expect(recordedFooter.text).toContain('decisions: 1')
    expect(status?.heldQuestionIdsFor?.(harness.agent, original.callId)).toEqual(['color'])
    turnEnd(harness, COMPLETED, 3)
    harness.emitStatus('idle')
    await harness.flush()
    expect(countCalls(harness, 'resume')).toBe(0)
    expect(withholding(harness)).toMatchObject({ reason: 'user_decision' })
    expect(JSON.stringify(withholding(harness))).toContain('color')
  })
})

describe('host-merge invariants', () => {
  it('merges a fresh reply to a question asked from a direct user-goal turn', async () => {
    const harness = createHarness()
    await harness.flush()
    const goal = setGoal(harness, { activation: 'disarmed' })
    // A direct user-goal turn dispatches its question without the decision
    // guard: no registry entry will name this call.
    turnStart(harness, 1)
    directMessage(harness)
    const callId = askCall(harness, ASK, { pending: true })
    turnEnd(harness, COMPLETED, 1)
    harness.emitStatus('idle')
    await harness.flush()
    // The reply arrives in the next turn; the checkpoint must merge it from the
    // session journal even though the ask was never guarded.
    turnStart(harness, 2)
    goalMessage(harness, goal, 2)
    lateAnswer(
      harness,
      callId,
      JSON.stringify({ answers: [{ id: DECISION_ID, selected: [DEFAULT_LABEL] }] }),
    )
    const merged = await harness.executeCheckpoint(planWith([]), { turn: 2 })
    expect(merged.text).toContain('decisions: 1')
    const record = JSON.parse(readFileSync(recordPathFor(harness, 2), 'utf8')) as {
      decisions?: Array<Record<string, unknown>>
    }
    expect(record.decisions).toEqual([
      expect.objectContaining({ id: DECISION_ID, askCallId: callId, kind: 'answered' }),
    ])
  })
})
