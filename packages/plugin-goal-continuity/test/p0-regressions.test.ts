import { createHash } from 'node:crypto'
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { goalContinuityStateDirectory } from '../lib/index.js'
import { BlockReviewHarness } from './block-review-harness.js'
import {
  checkpointCall,
  countCalls,
  createHarness,
  directMessageText,
  goalMessage,
  type Harness,
  setGoal,
  turnEnd,
  turnStart,
} from './harness.js'

/**
 * P0 regressions from the task reviews of the archived `add-recommended-autonomy`
 * (section 1) and `add-autonomy-loop` (section 4). Each case reproduces the
 * reported state loss on the prior code and pins the fix.
 */

/** A read error other than ENOENT on the review-attempt ledger, injected per test. */
const io = vi.hoisted(() => ({ attemptsEio: false }))

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>()
  const guarded = (async (...args: unknown[]) => {
    if (io.attemptsEio && String(args[0]).replaceAll('\\', '/').endsWith('/attempts')) {
      const error = new Error('EIO: i/o error') as NodeJS.ErrnoException
      error.code = 'EIO'
      throw error
    }
    return (actual.readdir as unknown as (...values: unknown[]) => unknown)(...args)
  }) as unknown as typeof actual.readdir
  return { ...actual, readdir: guarded }
})

const COMPLETED = { kind: 'completed' }
const FINAL = {
  kind: 'aborted',
  reason: { kind: 'hook', reason: 'loop-guard:final: repeated line' },
}
const TRANSPORT = { kind: 'error', error: { message: 'fetch failed', code: 'TRANSPORT' } }
const MAX_TOKENS = { kind: 'max-tokens' }

const DECISION_ID = 'stand-mode-context'
const DEFAULT_LABEL = 'Use the stand mode context (Recommended)'
const ASK = {
  questions: [
    {
      id: DECISION_ID,
      question: 'Which context should the stand mode use?',
      options: [
        { label: DEFAULT_LABEL, description: 'keeps the fast path' },
        { label: 'Use the session context', description: 'slower but broader' },
      ],
    },
  ],
}

function operational(resource: 'workspace' | 'granted' = 'workspace'): string {
  return `\`\`\`json\n${JSON.stringify({
    verdict: 'blocker',
    classification: { kind: 'operational', default: DEFAULT_LABEL, reversible: true, resource },
    evidence: [],
  })}\n\`\`\``
}

const CONTINUE_PLAN = {
  outcome: 'continue',
  verified: ['the parser fails'],
  lanes: [{ id: 'main', owner: 'lead', scope: ['src'], state: 'running' }],
  bottleneck: { id: DECISION_ID, owner: 'lead', action: 'user_decision', blockingLanes: [] },
  next: 'continue on the route',
}

/** A plan whose unresolved bottleneck is a user decision, with no decision entry. */
const USER_DECISION_PLAN = {
  outcome: 'continue',
  verified: ['the migration still runs'],
  lanes: [{ id: 'main', owner: 'lead', scope: ['src'], state: 'running' }],
  bottleneck: { id: 'route', owner: 'lead', action: 'user_decision', blockingLanes: [] },
  next: 'continue after the decision',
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
        question: 'Which context should the stand mode use?',
        option: DEFAULT_LABEL,
        resource: 'stand',
        action: 'restore the stand mode',
      },
    ])}\n`,
    'utf8',
  )
}

function goalsDirectory(workspace: string): string {
  return join(workspace, '.dsh', 'goal-continuity', 'block-review', 'goal-1')
}

function attemptsDirectory(workspace: string): string {
  return join(goalsDirectory(workspace), 'attempts')
}

function assumptionPath(workspace: string, sessionId: string, callId: string): string {
  return join(
    workspace,
    '.dsh',
    'goal-continuity',
    createHash('sha256').update(sessionId).digest('hex').slice(0, 16),
    'assumptions',
    `${callId}.json`,
  )
}

function assumptionExists(workspace: string, sessionId: string, callId: string): boolean {
  try {
    readFileSync(assumptionPath(workspace, sessionId, callId))
    return true
  } catch {
    return false
  }
}

function withholdingReason(workspace: string, sessionId: string): string | undefined {
  try {
    return (
      JSON.parse(
        readFileSync(
          join(goalContinuityStateDirectory(workspace, sessionId), 'withholding.json'),
          'utf8',
        ),
      ) as { reason?: string }
    ).reason
  } catch {
    return undefined
  }
}

function writeState(harness: Harness, name: string, value: unknown): void {
  const directory = goalContinuityStateDirectory(harness.workspace, harness.session.id)
  mkdirSync(directory, { recursive: true })
  writeFileSync(join(directory, name), `${JSON.stringify(value)}\n`, 'utf8')
}

async function settle(harness: Harness): Promise<void> {
  await harness.flush()
  await new Promise((resolve) => setTimeout(resolve, 20))
  await harness.flush()
}

function compactionFake(): {
  compactNow: (agent: unknown, signal: AbortSignal) => Promise<unknown>
} {
  return { compactNow: vi.fn(async () => ({ compacted: true })) }
}

/** A turn that ends in an error and records one successful recovery. */
async function errorTurn(harness: Harness): Promise<void> {
  const goal = harness.goals.goal
  if (goal === undefined) throw new Error('test goal missing')
  turnStart(harness, 1)
  goalMessage(harness, goal, 1)
  turnEnd(harness, TRANSPORT, 1)
  await settle(harness)
}

describe('P0: granted classification needs a concrete dated grant', () => {
  const baseConfig = { assumptionPolicy: 'reversible' as const }

  it('withholds a granted default when no grant source exists', async () => {
    const { harness, cleanup } = await BlockReviewHarness.create(
      { respond: () => operational('granted') },
      baseConfig,
    )
    try {
      harness.turnStart(1)
      const goal = harness.goal
      if (goal === undefined) throw new Error('test goal missing')
      harness.goalRound(goal, 1)
      const gate = await harness.question(ASK)
      harness.dispatchQuestion(gate.callId, { pending: true, callId: gate.callId })
      const checkpoint = await harness.checkpoint(CONTINUE_PLAN)
      expect(checkpoint.text).not.toContain('decisions: 1')
      expect(assumptionExists(harness.workspace, harness.session.id, gate.callId)).toBe(false)
    } finally {
      await cleanup()
    }
  })

  it('records the same granted default when the reviewed source carries a dated grant', async () => {
    const { harness, cleanup } = await BlockReviewHarness.create(
      { respond: () => operational('granted') },
      baseConfig,
    )
    try {
      writeGrant(harness.workspace)
      harness.turnStart(1)
      const goal = harness.goal
      if (goal === undefined) throw new Error('test goal missing')
      harness.goalRound(goal, 1)
      const gate = await harness.question(ASK)
      harness.dispatchQuestion(gate.callId, { pending: true, callId: gate.callId })
      const checkpoint = await harness.checkpoint(CONTINUE_PLAN)
      expect(checkpoint.text).toContain('decisions: 1')
      expect(assumptionExists(harness.workspace, harness.session.id, gate.callId)).toBe(true)
    } finally {
      await cleanup()
    }
  })
})

describe('P0: a withdrawn grant stops the next round', () => {
  it('refuses to continue on a persisted assumed decision after the grant is withdrawn', async () => {
    const compaction = compactionFake()
    const harness = createHarness({
      reviewVerdict: operational('granted'),
      compaction,
      config: { assumptionPolicy: 'reversible', watchdogSeconds: 0 },
      initialGoal: {},
    })
    const goal = harness.goals.goal
    if (goal === undefined) throw new Error('test goal missing')
    writeGrant(harness.workspace)
    turnStart(harness, 1)
    goalMessage(harness, goal, 1)
    const gate = await harness.questionGate(ASK, { pending: true })
    const checkpoint = await harness.executeCheckpoint({
      ...CONTINUE_PLAN,
      decisions: [
        {
          id: DECISION_ID,
          askCallId: gate.callId,
          kind: 'assumed',
          option: DEFAULT_LABEL,
          reversible: true,
        },
      ],
    })
    expect(checkpoint.text).toContain('decisions: 1')
    // The owner withdraws the grant after the successful checkpoint.
    writeFileSync(grantFile(harness.workspace), '[]\n', 'utf8')
    turnEnd(harness, FINAL, 1)
    await settle(harness)
    expect(countCalls(harness, 'resume')).toBe(0)
    expect(harness.goals.goal?.activation).not.toBe('armed')
    expect(withholdingReason(harness.workspace, harness.session.id)).toBe('pending-decision')
  })

  it('keeps the assumption active when an unrelated grant entry changes', async () => {
    const compaction = compactionFake()
    const harness = createHarness({
      reviewVerdict: operational('granted'),
      compaction,
      config: { assumptionPolicy: 'reversible', watchdogSeconds: 0 },
      initialGoal: {},
    })
    const goal = harness.goals.goal
    if (goal === undefined) throw new Error('test goal missing')
    writeGrant(harness.workspace)
    turnStart(harness, 1)
    goalMessage(harness, goal, 1)
    const gate = await harness.questionGate(ASK, { pending: true })
    const checkpoint = await harness.executeCheckpoint({
      ...CONTINUE_PLAN,
      decisions: [
        {
          id: DECISION_ID,
          askCallId: gate.callId,
          kind: 'assumed',
          option: DEFAULT_LABEL,
          reversible: true,
        },
      ],
    })
    expect(checkpoint.text).toContain('decisions: 1')
    // An unrelated entry changes the file but not this assumption's grant identity.
    const grants = JSON.parse(readFileSync(grantFile(harness.workspace), 'utf8')) as unknown[]
    grants.push({
      date: '2026-01-02',
      question: 'Which context should the other mode use?',
      option: 'Other (Recommended)',
      resource: 'other',
      action: 'other',
    })
    writeFileSync(grantFile(harness.workspace), `${JSON.stringify(grants)}\n`, 'utf8')
    turnEnd(harness, COMPLETED, 1)
    await settle(harness)
    expect(withholdingReason(harness.workspace, harness.session.id)).toBeUndefined()
    expect(harness.goals.goal?.activation).toBe('armed')
  })

  it('refuses to continue when the assumption switch is disabled after the checkpoint', async () => {
    let enabled = true
    const compaction = compactionFake()
    const harness = createHarness({
      reviewVerdict: operational(),
      compaction,
      config: {
        watchdogSeconds: 0,
        defaultOnPending: { get: () => enabled } as never,
      },
      initialGoal: {},
    })
    const goal = harness.goals.goal
    if (goal === undefined) throw new Error('test goal missing')
    turnStart(harness, 1)
    goalMessage(harness, goal, 1)
    const gate = await harness.questionGate(ASK, { pending: true })
    const checkpoint = await harness.executeCheckpoint({
      ...CONTINUE_PLAN,
      decisions: [
        {
          id: DECISION_ID,
          askCallId: gate.callId,
          kind: 'assumed',
          option: DEFAULT_LABEL,
          reversible: true,
        },
      ],
    })
    expect(checkpoint.text).toContain('decisions: 1')
    enabled = false
    turnEnd(harness, FINAL, 1)
    await settle(harness)
    expect(countCalls(harness, 'resume')).toBe(0)
    expect(harness.goals.goal?.activation).not.toBe('armed')
    expect(withholdingReason(harness.workspace, harness.session.id)).toBe('pending-decision')
  })
})

describe('P0: a direct user message revokes a recorded assumption', () => {
  it('withholds the next round after a status, a confirmation, or a mixed message', async () => {
    for (const text of [
      'What is the status?',
      'Yes, continue',
      'Status: continue, but switch the stand now.',
    ]) {
      const harness = createHarness({
        reviewVerdict: operational(),
        config: { watchdogSeconds: 0 },
        initialGoal: {},
      })
      const goal = harness.goals.goal
      if (goal === undefined) throw new Error('test goal missing')
      turnStart(harness, 1)
      goalMessage(harness, goal, 1)
      const gate = await harness.questionGate(ASK, { pending: true })
      const checkpoint = await harness.executeCheckpoint({
        ...CONTINUE_PLAN,
        decisions: [
          {
            id: DECISION_ID,
            askCallId: gate.callId,
            kind: 'assumed',
            option: DEFAULT_LABEL,
            reversible: true,
          },
        ],
      })
      expect(checkpoint.text).toContain('decisions: 1')
      // Any direct user message after the assumption revokes it; there is no
      // status exception and an ordinary confirmation is not a reply.
      turnStart(harness, 2)
      goalMessage(harness, goal, 2)
      directMessageText(harness, text)
      turnEnd(harness, COMPLETED, 2)
      await settle(harness)
      expect(countCalls(harness, 'resume')).toBe(0)
      expect(withholdingReason(harness.workspace, harness.session.id)).toBe('pending-decision')
    }
  })
})

describe('P0: a failed disarm cannot leave an armed goal', () => {
  it('blocks an armed goal when the disarm after a normal turn close fails once', async () => {
    const harness = createHarness({ config: { watchdogSeconds: 0 } })
    const goal = setGoal(harness)
    turnStart(harness, 1)
    goalMessage(harness, goal, 1)
    checkpointCall(harness, USER_DECISION_PLAN, { turn: 1 })
    harness.goals.failDisarmAttempts = 1
    turnEnd(harness, COMPLETED, 1)
    await settle(harness)
    expect(harness.goals.goal?.blockedReason?.code).toBe('continuity-stopped')
    expect(harness.goals.goal?.activation).toBe('disarmed')
    expect(withholdingReason(harness.workspace, harness.session.id)).toBe('user_decision')
  })
})

describe('P0: an unreadable review-attempt ledger withholds', () => {
  interface BaseReview {
    readonly workspace: string
    readonly sessionId: string
    readonly events: unknown[]
    readonly callId: string
    cleanup(): Promise<void>
  }

  async function basePendingAsk(): Promise<BaseReview> {
    const created = await BlockReviewHarness.create({ respond: () => operational() })
    const { harness } = created
    harness.turnStart(1)
    const goal = harness.goal
    if (goal === undefined) throw new Error('test goal missing')
    harness.goalRound(goal, 1)
    const gate = await harness.question(ASK)
    harness.dispatchQuestion(gate.callId, { pending: true, callId: gate.callId })
    return {
      workspace: harness.workspace,
      sessionId: harness.session.id,
      events: [...harness.events],
      callId: gate.callId,
      cleanup: created.cleanup,
    }
  }

  function restartHarness(base: BaseReview, config = {}): Harness {
    return createHarness({
      restart: true,
      knownClear: true,
      workspace: base.workspace,
      sessionId: base.sessionId,
      events: base.events,
      reviewVerdict: operational(),
      config: { watchdogSeconds: 0, ...config },
      initialGoal: {
        id: 'goal-1',
        objective: 'Ship the migration.',
        revision: 1,
        roundsStarted: 3,
        maxGoalRounds: 256,
        activation: 'armed',
      },
    })
  }

  it('does not start a second review when the attempts directory reads EIO', async () => {
    const base = await basePendingAsk()
    try {
      // The base review charged one attempt against maxReviewsPerGoal: 1; the
      // ledger now fails with a read error instead of ENOENT.
      expect(readdirSync(attemptsDirectory(base.workspace))).toHaveLength(1)
      io.attemptsEio = true
      const harness = restartHarness(base, { blockReview: { maxReviewsPerGoal: 1 } })
      await settle(harness)
      io.attemptsEio = false
      expect(assumptionExists(base.workspace, base.sessionId, base.callId)).toBe(false)
      expect(countCalls(harness, 'resume')).toBe(0)
      expect(harness.goals.goal?.activation).toBe('disarmed')
      expect(withholdingReason(base.workspace, base.sessionId)).toBe('pending-decision')
      // The unreadable ledger is preserved and no attempt was appended behind it.
      expect(readdirSync(attemptsDirectory(base.workspace))).toHaveLength(1)
    } finally {
      io.attemptsEio = false
      await base.cleanup()
    }
  })

  it('reserves the attempt before the reviewer starts', async () => {
    let observed: number | undefined
    let harnessReference: BlockReviewHarness | undefined
    const created = await BlockReviewHarness.create({
      respond: () => {
        try {
          observed = readdirSync(attemptsDirectory(harnessReference?.workspace as string)).length
        } catch {
          observed = -1
        }
        return operational()
      },
    })
    harnessReference = created.harness
    const { harness } = created
    try {
      harness.turnStart(1)
      const goal = harness.goal
      if (goal === undefined) throw new Error('test goal missing')
      harness.goalRound(goal, 1)
      await harness.question(ASK)
      expect(observed).toBe(1)
    } finally {
      await created.cleanup()
    }
  })
})

describe('P0: two error signals of one turn spend one recovery', () => {
  it('dedupes a later agent/error for the same settled turn', async () => {
    const compaction = compactionFake()
    const harness = createHarness({
      compaction,
      config: { watchdogSeconds: 0 },
    })
    setGoal(harness)
    await errorTurn(harness)
    expect(compaction.compactNow).toHaveBeenCalledTimes(1)
    expect(countCalls(harness, 'resume')).toBe(1)
    // The host reports the same failed turn again on the agent event bus.
    harness.emitError()
    await settle(harness)
    expect(compaction.compactNow).toHaveBeenCalledTimes(1)
    expect(countCalls(harness, 'resume')).toBe(1)
    expect(
      JSON.parse(
        readFileSync(
          join(
            goalContinuityStateDirectory(harness.workspace, harness.session.id),
            'consumed.json',
          ),
          'utf8',
        ),
      ),
    ).toMatchObject({ resumes: 1 })
  })

  it('recovers after an agent error reported before the first observed turn', async () => {
    const compaction = compactionFake()
    const harness = createHarness({ compaction, config: { watchdogSeconds: 0 } })
    setGoal(harness, { roundsStarted: 2 })
    // No turn/start is observed before the host reports the failure.
    harness.emitError()
    await settle(harness)
    expect(compaction.compactNow).toHaveBeenCalledTimes(1)
    expect(countCalls(harness, 'resume')).toBe(1)
    expect(harness.goals.goal?.blockedReason).toBeUndefined()
  })

  it('adds no blocking fault when compaction fails after a user Stop', async () => {
    let harnessReference: Harness | undefined
    const harness = createHarness({
      config: { watchdogSeconds: 0, recovery: { maxContinuityStops: 0 } },
      compaction: {
        compactNow: async () => {
          const current = harnessReference
          if (current === undefined) throw new Error('harness missing')
          const goal = current.goals.goal
          if (goal === undefined) throw new Error('test goal missing')
          writeState(current, 'stop-marker.json', {
            version: 1,
            goalId: goal.id,
            revision: goal.revision,
            seq: 1,
            at: 'now',
          })
          turnStart(current, 2)
          throw new Error('summary failed')
        },
      },
    })
    harnessReference = harness
    const goal = setGoal(harness, { roundsStarted: 2 })
    turnStart(harness, 1)
    goalMessage(harness, goal, 1)
    turnEnd(harness, MAX_TOKENS, 1)
    await settle(harness)
    expect(withholdingReason(harness.workspace, harness.session.id)).toBeUndefined()
    expect(harness.goals.goal?.blockedReason).toBeUndefined()
    expect(countCalls(harness, 'resume')).toBe(0)
  })
})
