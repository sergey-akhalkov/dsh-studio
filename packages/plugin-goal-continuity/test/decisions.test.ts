import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { BlockReviewHarness, noticeText } from './block-review-harness.js'
import { createHarness, goalMessage, setGoal, turnStart } from './harness.js'

/** One answer/assumption decision flow through the real review gate and tool. */
function roundTurn(harness: BlockReviewHarness, round = 3): void {
  harness.turnStart()
  goalRoundAt(harness, round)
}

/** Append one goal-round opener to the already open turn. */
function goalRoundAt(harness: BlockReviewHarness, round: number): void {
  const goal = harness.goal
  if (goal === undefined) throw new Error('test goal missing')
  goal.roundsStarted = round
  harness.goalRound(goal, round)
}

const QUESTIONS = [
  {
    id: 'stand-mode-context',
    question: 'Which context should the stand mode use?',
    options: [
      { label: 'Use the stand mode context (Recommended)', description: 'keeps the fast path' },
      { label: 'Use the session context', description: 'slower but broader' },
    ],
  },
]

const ASK = { questions: QUESTIONS }
const DEFAULT_LABEL = 'Use the stand mode context (Recommended)'
const OTHER_LABEL = 'Use the session context'

const CONTINUE_PLAN = {
  outcome: 'continue',
  verified: ['the parser fails'],
  lanes: [{ id: 'main', owner: 'lead', scope: ['src'], state: 'running' }],
  bottleneck: {
    id: 'stand-mode-context',
    owner: 'lead',
    action: 'user_decision',
    blockingLanes: [],
  },
  next: 'continue after the decision',
}

function verdict(value: Record<string, unknown>): string {
  return `\`\`\`json\n${JSON.stringify(value)}\n\`\`\``
}

function operational(defaultLabel = DEFAULT_LABEL): string {
  return verdict({
    verdict: 'blocker',
    classification: {
      kind: 'operational',
      default: defaultLabel,
      reversible: true,
      resource: 'workspace',
    },
    evidence: [],
    confidence: 'high',
  })
}

function userOnly(): string {
  return verdict({
    verdict: 'blocker',
    userAction: 'restart the application',
    classification: { kind: 'user-only' },
    evidence: [],
  })
}

function denied(nextStep = 'make the sibling edit and record the assumption'): string {
  return verdict({ verdict: 'not-blocker', nextStep, evidence: [] })
}

function answered(selected: string[] = [DEFAULT_LABEL]): Record<string, unknown> {
  return { answers: [{ id: 'stand-mode-context', selected }] }
}

function decision(askCallId: string, extra: Record<string, unknown> = {}) {
  return {
    id: 'stand-mode-context',
    askCallId,
    kind: 'answered',
    option: DEFAULT_LABEL,
    ...extra,
  }
}

function planWith(decisions: readonly Record<string, unknown>[]): Record<string, unknown> {
  return { ...CONTINUE_PLAN, decisions }
}

describe('checkpoint decision authentication', () => {
  it('records an answered selection with its digest and call identity', async () => {
    const { harness, cleanup } = await BlockReviewHarness.create({ respond: () => operational() })
    try {
      roundTurn(harness)
      const { callId } = await harness.question(ASK)
      harness.dispatchQuestion(callId, answered())
      const result = await harness.checkpoint(planWith([decision(callId)]))
      expect(result.text).toMatch(/Decision digest [a-f0-9]{64}; call call-c-\d+\./u)
      const record = await harness.readCheckpoint(1)
      expect(record.decisions).toEqual([
        expect.objectContaining({
          id: 'stand-mode-context',
          askCallId: callId,
          kind: 'answered',
          option: DEFAULT_LABEL,
        }),
      ])
    } finally {
      await cleanup()
    }
  })

  it('records a custom answer and a multi-selection as the human gave them', async () => {
    const { harness, cleanup } = await BlockReviewHarness.create({ respond: () => operational() })
    try {
      roundTurn(harness)
      const custom = await harness.question(ASK)
      harness.dispatchQuestion(custom.callId, {
        answers: [
          {
            id: 'stand-mode-context',
            selected: [],
            custom: 'use the stand mode context but keep the log',
          },
        ],
      })
      const customResult = await harness.checkpoint(
        planWith([
          decision(custom.callId, {
            option: undefined,
            answer: 'use the stand mode context but keep the log',
          }),
        ]),
      )
      expect(customResult.text).toContain('decisions: 1')

      harness.turnStart(2)
      const multi = await harness.question({
        questions: [
          {
            id: 'stand-mode-context',
            question: 'Which flags?',
            multi_select: true,
            options: [
              { label: 'Keep the fast path (Recommended)' },
              { label: 'Keep the verbose log' },
            ],
          },
        ],
      })
      harness.dispatchQuestion(multi.callId, {
        answers: [
          {
            id: 'stand-mode-context',
            selected: ['Keep the fast path (Recommended)', 'Keep the verbose log'],
          },
        ],
      })
      const multiResult = await harness.checkpoint(
        planWith([
          {
            id: 'stand-mode-context',
            askCallId: multi.callId,
            kind: 'answered',
            selected: ['Keep the fast path', 'Keep the verbose log'],
          },
        ]),
      )
      expect(multiResult.text).toContain('decisions: 1')
    } finally {
      await cleanup()
    }
  })

  it('rejects a contradicted answer, an offered non-default, an unrelated ask, and reversible false', async () => {
    const { harness, cleanup } = await BlockReviewHarness.create({ respond: () => operational() })
    try {
      roundTurn(harness)
      const call = await harness.question(ASK)
      harness.dispatchQuestion(call.callId, answered([DEFAULT_LABEL]))
      await expect(
        harness.checkpoint(planWith([decision(call.callId, { option: OTHER_LABEL })])),
      ).rejects.toThrow(/contradicts the actual answer|not an offered option/u)
      await expect(
        harness.checkpoint(planWith([{ ...decision(call.callId), id: 'unrelated-question' }])),
      ).rejects.toThrow(/unrelated to ask call/u)
      await expect(
        harness.checkpoint(
          planWith([
            { ...decision(call.callId), kind: 'assumed', option: OTHER_LABEL, reversible: false },
          ]),
        ),
      ).rejects.toThrow(/reversible must be true/u)

      const pending = await harness.question(ASK)
      harness.dispatchQuestion(pending.callId, { pending: true, callId: pending.callId })
      await expect(
        harness.checkpoint(
          planWith([
            {
              ...decision(pending.callId),
              kind: 'assumed',
              option: OTHER_LABEL,
              reversible: true,
            },
          ]),
        ),
      ).rejects.toThrow(/declared default/u)
    } finally {
      await cleanup()
    }
  })

  it('accepts an assumed declared default from a fresh review and a cached review', async () => {
    const freshHarness = await BlockReviewHarness.create({ respond: () => operational() })
    try {
      roundTurn(freshHarness.harness)
      const fresh = await freshHarness.harness.question(ASK)
      freshHarness.harness.dispatchQuestion(fresh.callId, {
        pending: true,
        callId: fresh.callId,
      })
      const freshResult = await freshHarness.harness.checkpoint(
        planWith([
          {
            id: 'stand-mode-context',
            askCallId: fresh.callId,
            kind: 'assumed',
            option: DEFAULT_LABEL,
            reversible: true,
          },
        ]),
      )
      expect(freshResult.text).toContain('decisions: 1')
      expect(noticeText(freshHarness.harness)).toContain('assumed')
      expect(noticeText(freshHarness.harness)).toContain(DEFAULT_LABEL)
      expect(noticeText(freshHarness.harness)).toContain(fresh.callId)
    } finally {
      await freshHarness.cleanup()
    }

    const cachedHarness = await BlockReviewHarness.create({ respond: () => operational() })
    try {
      roundTurn(cachedHarness.harness)
      // The first allowed ask is never dispatched; clearing the ledger then asks
      // the identical question, which reuses the review verdict and classification.
      await cachedHarness.harness.question(ASK)
      await cachedHarness.harness.clearDecisionGuard()
      const cached = await cachedHarness.harness.question(ASK)
      expect(cached.decision).toEqual({ kind: 'allow' })
      expect(cachedHarness.harness.startCalls).toHaveLength(1)
      cachedHarness.harness.dispatchQuestion(cached.callId, {
        pending: true,
        callId: cached.callId,
      })
      const cachedResult = await cachedHarness.harness.checkpoint(
        planWith([
          {
            id: 'stand-mode-context',
            askCallId: cached.callId,
            kind: 'assumed',
            option: DEFAULT_LABEL,
            reversible: true,
          },
        ]),
      )
      expect(cachedResult.text).toContain('decisions: 1')
    } finally {
      await cachedHarness.cleanup()
    }
  })

  it('rejects a user-only classification and an unverified review as an assumption', async () => {
    const userOnlyReview = await BlockReviewHarness.create({ respond: () => userOnly() })
    try {
      roundTurn(userOnlyReview.harness)
      const call = await userOnlyReview.harness.question(ASK)
      expect(call.decision).toEqual({ kind: 'allow' })
      userOnlyReview.harness.dispatchQuestion(call.callId, { pending: true, callId: call.callId })
      await expect(
        userOnlyReview.harness.checkpoint(
          planWith([
            {
              id: 'stand-mode-context',
              askCallId: call.callId,
              kind: 'assumed',
              option: DEFAULT_LABEL,
              reversible: true,
            },
          ]),
        ),
      ).rejects.toThrow(
        /did not authenticate|no longer authenticated|persisted question review is missing/u,
      )
      // A genuine user-only review cannot be edited into an operational one.
      const goal = userOnlyReview.harness.goal
      if (goal === undefined) throw new Error('test goal missing')
      const directory = join(
        userOnlyReview.harness.workspace,
        '.dsh',
        'goal-continuity',
        'block-review',
        goal.id,
        'questions',
      )
      const name = readdirSync(directory)[0] as string
      const record = JSON.parse(readFileSync(join(directory, name), 'utf8')) as Record<
        string,
        unknown
      >
      writeFileSync(
        join(directory, name),
        `${JSON.stringify({
          ...record,
          classification: {
            kind: 'operational',
            default: DEFAULT_LABEL,
            reversible: true,
            resource: 'workspace',
          },
        })}\n`,
        'utf8',
      )
      await expect(
        userOnlyReview.harness.checkpoint(
          planWith([
            {
              id: 'stand-mode-context',
              askCallId: call.callId,
              kind: 'assumed',
              option: DEFAULT_LABEL,
              reversible: true,
            },
          ]),
        ),
      ).rejects.toThrow(
        /did not authenticate|not host-authenticated|no longer authenticated|persisted question review is missing/u,
      )
    } finally {
      await userOnlyReview.cleanup()
    }

    const unverified = await BlockReviewHarness.create(
      { respond: () => 'no fenced verdict' },
      { blockReview: { onReviewError: 'allow' } },
    )
    try {
      roundTurn(unverified.harness)
      const call = await unverified.harness.question(ASK)
      expect(call.decision).toEqual({ kind: 'allow' })
      unverified.harness.dispatchQuestion(call.callId, { pending: true, callId: call.callId })
      await expect(
        unverified.harness.checkpoint(
          planWith([
            {
              id: 'stand-mode-context',
              askCallId: call.callId,
              kind: 'assumed',
              option: DEFAULT_LABEL,
              reversible: true,
            },
          ]),
        ),
      ).rejects.toThrow(
        /did not authenticate|no longer authenticated|persisted question review is missing/u,
      )
      // A workspace edit cannot turn the unverified record into a trusted one.
      const goal = unverified.harness.goal
      if (goal === undefined) throw new Error('test goal missing')
      const directory = join(
        unverified.harness.workspace,
        '.dsh',
        'goal-continuity',
        'block-review',
        goal.id,
        'questions',
      )
      const name = readdirSync(directory)[0] as string
      const record = JSON.parse(readFileSync(join(directory, name), 'utf8')) as Record<
        string,
        unknown
      >
      writeFileSync(
        join(directory, name),
        `${JSON.stringify({
          ...record,
          reviewed: true,
          classification: {
            kind: 'operational',
            default: DEFAULT_LABEL,
            reversible: true,
            resource: 'workspace',
          },
        })}\n`,
        'utf8',
      )
      await expect(
        unverified.harness.checkpoint(
          planWith([
            {
              id: 'stand-mode-context',
              askCallId: call.callId,
              kind: 'assumed',
              option: DEFAULT_LABEL,
              reversible: true,
            },
          ]),
        ),
      ).rejects.toThrow(
        /did not authenticate|not host-authenticated|no longer authenticated|persisted question review is missing/u,
      )
    } finally {
      await unverified.cleanup()
    }
  })
})

it('rejects an answered decision that omits part of the human answer', async () => {
  const { harness, cleanup } = await BlockReviewHarness.create({ respond: () => operational() })
  try {
    roundTurn(harness)
    const multi = await harness.question(ASK)
    harness.dispatchQuestion(multi.callId, {
      answers: [
        {
          id: 'stand-mode-context',
          selected: [DEFAULT_LABEL, 'Use the session context'],
        },
      ],
    })
    await expect(
      harness.checkpoint(
        planWith([
          {
            id: 'stand-mode-context',
            askCallId: multi.callId,
            kind: 'answered',
            option: DEFAULT_LABEL,
          },
        ]),
      ),
    ).rejects.toThrow(/multi-selection/u)

    const custom = await harness.question(ASK)
    harness.dispatchQuestion(custom.callId, {
      answers: [{ id: 'stand-mode-context', selected: [], custom: 'my own answer' }],
    })
    await expect(
      harness.checkpoint(
        planWith([
          {
            id: 'stand-mode-context',
            askCallId: custom.callId,
            kind: 'answered',
          },
        ]),
      ),
    ).rejects.toThrow(/custom answer/u)
  } finally {
    await cleanup()
  }
})

it('keeps an in-flight ask reserved until its result resolves', async () => {
  const { harness, cleanup } = await BlockReviewHarness.create({ respond: () => operational() })
  try {
    roundTurn(harness)
    const first = await harness.question(ASK)
    expect(first.decision).toEqual({ kind: 'allow' })
    harness.dispatchOnly(first.callId)
    const second = await harness.question(ASK)
    expect(JSON.stringify(second.decision)).toContain('GOAL_DECISION_ALREADY_ASKED')
  } finally {
    await cleanup()
  }
})

it('keeps the duplicate key after a rejected amendment names another bottleneck', async () => {
  const { harness, cleanup } = await BlockReviewHarness.create({ respond: () => operational() })
  try {
    roundTurn(harness)
    const first = await harness.question(ASK)
    harness.dispatchQuestion(first.callId, { pending: true, callId: first.callId })
    const rejected = harness.toolCall('work_checkpoint', {
      outcome: 'continue',
      lanes: [],
      bottleneck: { id: 'other', owner: 'lead', action: 'lead_action', blockingLanes: [] },
      next: 'x',
    })
    harness.toolResult(rejected, 'rejected', true)
    const second = await harness.question(ASK)
    expect(JSON.stringify(second.decision)).toContain('GOAL_DECISION_ALREADY_ASKED')
  } finally {
    await cleanup()
  }
})

it('refuses at ledger capacity instead of evicting an outstanding decision', async () => {
  const { harness, cleanup } = await BlockReviewHarness.create({ respond: () => operational() })
  try {
    roundTurn(harness)
    const first = await harness.question(ASK)
    harness.dispatchQuestion(first.callId, { pending: true, callId: first.callId })
    const entries = Array.from({ length: 50 }, (_, index) => ({
      key: `seeded-${index}`,
      decisionDigest: `digest-${index}`,
      askCallId: `seeded-call-${index}`,
      phase: 'pending',
      at: 'now',
    }))
    writeFileSync(
      join(
        harness.workspace,
        '.dsh',
        'goal-continuity',
        'block-review',
        'goal-1',
        'decisions.json',
      ),
      `${JSON.stringify({ version: 1, entries })}\n`,
      'utf8',
    )
    const second = await harness.question(ASK)
    expect(JSON.stringify(second.decision)).toContain('GOAL_DECISION_LEDGER_FULL')
    const stored = JSON.parse(
      readFileSync(
        join(
          harness.workspace,
          '.dsh',
          'goal-continuity',
          'block-review',
          'goal-1',
          'decisions.json',
        ),
        'utf8',
      ),
    ) as { entries: unknown[] }
    expect(stored.entries).toHaveLength(50)
  } finally {
    await cleanup()
  }
})

it('keeps duplicate protection when block review is disabled', async () => {
  const { harness, cleanup } = await BlockReviewHarness.create(
    {},
    { blockReview: { enabled: false } },
  )
  try {
    roundTurn(harness)
    const first = await harness.question(ASK)
    expect(first.decision).toEqual({ kind: 'allow' })
    harness.dispatchQuestion(first.callId, { pending: true, callId: first.callId })
    const second = await harness.question(ASK)
    expect(JSON.stringify(second.decision)).toContain('GOAL_DECISION_ALREADY_ASKED')
    expect(harness.startCalls).toHaveLength(0)
  } finally {
    await cleanup()
  }
})

it('keeps duplicate protection when question review is disabled', async () => {
  const { harness, cleanup } = await BlockReviewHarness.create(
    {},
    { blockReview: { reviewQuestions: false } },
  )
  try {
    roundTurn(harness)
    const first = await harness.question(ASK)
    expect(first.decision).toEqual({ kind: 'allow' })
    harness.dispatchQuestion(first.callId, { pending: true, callId: first.callId })
    const second = await harness.question(ASK)
    expect(second.decision).not.toEqual({ kind: 'allow' })
    expect(JSON.stringify(second.decision)).toContain('GOAL_DECISION_ALREADY_ASKED')
    expect(harness.startCalls).toHaveLength(0)
  } finally {
    await cleanup()
  }
})

it('allows one fresh re-ask only after the settled answer is no longer usable', async () => {
  const { harness, cleanup } = await BlockReviewHarness.create({ respond: () => operational() })
  try {
    roundTurn(harness)
    const first = await harness.question(ASK)
    expect(first.decision).toEqual({ kind: 'allow' })
    harness.dispatchQuestion(first.callId, answered())
    const settled = await harness.checkpoint(planWith([decision(first.callId)]))
    expect(settled.text).toContain('decisions: 1')
    // The answer settled in this turn is still usable: a same-turn re-ask is denied.
    const current = await harness.question(ASK)
    expect(current.decision).toMatchObject({ kind: 'deny' })
    expect(JSON.stringify(current.decision)).toContain('GOAL_DECISION_ALREADY_ASKED')

    // In the next turn the recorded answer is no longer usable: one fresh ask is allowed.
    harness.turnStart(2)
    const reask = await harness.question(ASK)
    expect(reask.decision).toEqual({ kind: 'allow' })
    expect(reask.callId).not.toBe(first.callId)
    harness.dispatchQuestion(reask.callId, { pending: true, callId: reask.callId })
    // The fresh ask needs a human answer: it is not auto-assumed, and the
    // superseded call's decision does not carry into the checkpoint.
    const pendingReask = await harness.checkpoint(planWith([]))
    expect(pendingReask.text).toContain('decisions: 0')
    // A second re-ask while the fresh one is open stays denied.
    const denied = await harness.question(ASK)
    expect(JSON.stringify(denied.decision)).toContain('GOAL_DECISION_ALREADY_ASKED')
    // A later human reply to the fresh call records the answered decision.
    harness.lateReply(reask.callId, [{ id: 'stand-mode-context', selected: [OTHER_LABEL] }])
    const answeredResult = await harness.checkpoint(
      planWith([decision(reask.callId, { option: OTHER_LABEL })]),
    )
    expect(answeredResult.text).toContain('decisions: 1')
    const record = await harness.readCheckpoint(2)
    expect(record.decisions).toEqual([
      expect.objectContaining({
        id: 'stand-mode-context',
        askCallId: reask.callId,
        kind: 'answered',
      }),
    ])
  } finally {
    await cleanup()
  }
})

it('allows one re-ask when a restart prevented recording the journal answer', async () => {
  const { harness, cleanup } = await BlockReviewHarness.create({ respond: () => operational() })
  try {
    roundTurn(harness)
    const first = await harness.question(ASK)
    expect(first.decision).toEqual({ kind: 'allow' })
    harness.dispatchQuestion(first.callId, answered())
    // Model a crash after dispatch but before any checkpoint: the restart
    // reconciles the guard to pending, has no live observation, and only the
    // session journal still holds the final answer.
    const guardPath = join(
      harness.workspace,
      '.dsh',
      'goal-continuity',
      'block-review',
      'goal-1',
      'decisions.json',
    )
    const record = JSON.parse(readFileSync(guardPath, 'utf8')) as {
      entries: Array<Record<string, unknown>>
    }
    for (const entry of record.entries) {
      if (entry.askCallId !== first.callId) continue
      entry.phase = 'pending'
      delete entry.answerable
      delete entry.settledTurn
    }
    writeFileSync(guardPath, `${JSON.stringify(record)}\n`, 'utf8')
    harness.turnStart(2)
    goalRoundAt(harness, 4)
    const reask = await harness.question(ASK)
    expect(reask.decision).toEqual({ kind: 'allow' })
    expect(reask.callId).not.toBe(first.callId)
  } finally {
    await cleanup()
  }
})

it('denies a re-ask while the original question stays answerable under an assumption', async () => {
  const { harness, cleanup } = await BlockReviewHarness.create({ respond: () => operational() })
  try {
    roundTurn(harness)
    const first = await harness.question(ASK)
    harness.dispatchQuestion(first.callId, { pending: true, callId: first.callId })
    const assumed = await harness.checkpoint(
      planWith([
        {
          id: 'stand-mode-context',
          askCallId: first.callId,
          kind: 'assumed',
          option: DEFAULT_LABEL,
          reversible: true,
        },
      ]),
    )
    expect(assumed.text).toContain('decisions: 1')
    // The pending question stays answerable late, so a fresh call would hide it.
    harness.turnStart(2)
    for (const reask of [await harness.question(ASK), await harness.question(ASK)]) {
      expect(reask.decision).toMatchObject({ kind: 'deny' })
      expect(JSON.stringify(reask.decision)).toContain('GOAL_DECISION_ALREADY_ASKED')
    }
  } finally {
    await cleanup()
  }
})

it('does not treat a pending payload with a different ask identity as pending', async () => {
  const { harness, cleanup } = await BlockReviewHarness.create({ respond: () => operational() })
  try {
    roundTurn(harness)
    const call = await harness.question(ASK)
    harness.dispatchQuestion(call.callId, { pending: true, callId: 'call-other' })
    await expect(
      harness.checkpoint(
        planWith([
          {
            id: 'stand-mode-context',
            askCallId: call.callId,
            kind: 'assumed',
            option: DEFAULT_LABEL,
            reversible: true,
          },
        ]),
      ),
    ).rejects.toThrow(/not still pending/u)
  } finally {
    await cleanup()
  }
})

it('keeps a reservation answerable after a TOOL_OUTCOME_UNKNOWN repair', async () => {
  const { harness, cleanup } = await BlockReviewHarness.create({ respond: () => operational() })
  try {
    roundTurn(harness)
    const first = await harness.question(ASK)
    harness.dispatchOnly(first.callId)
    harness.toolResult(first.callId, 'the timed question outcome is unknown', true, {
      code: 'TOOL_OUTCOME_UNKNOWN',
    })
    const second = await harness.question(ASK)
    expect(JSON.stringify(second.decision)).toContain('GOAL_DECISION_ALREADY_ASKED')
  } finally {
    await cleanup()
  }
})

it('does not treat an unrecognized ask result as a timed pending ask', async () => {
  const { harness, cleanup } = await BlockReviewHarness.create({ respond: () => operational() })
  try {
    roundTurn(harness)
    const call = await harness.question(ASK)
    harness.dispatchQuestion(call.callId, { unrelated: true })
    await expect(
      harness.checkpoint(
        planWith([
          {
            id: 'stand-mode-context',
            askCallId: call.callId,
            kind: 'assumed',
            option: DEFAULT_LABEL,
            reversible: true,
          },
        ]),
      ),
    ).rejects.toThrow(/not still pending/u)
  } finally {
    await cleanup()
  }
})

it('authenticates an assumption after the effective working directory changes', async () => {
  const { harness, cleanup } = await BlockReviewHarness.create({ respond: () => operational() })
  try {
    roundTurn(harness)
    const changed = join(harness.workspace, 'changed')
    mkdirSync(changed, { recursive: true })
    harness.changeWorkingDirectory(changed)
    const call = await harness.question(ASK)
    harness.dispatchQuestion(call.callId, { pending: true, callId: call.callId })
    const result = await harness.checkpoint(
      planWith([
        {
          id: 'stand-mode-context',
          askCallId: call.callId,
          kind: 'assumed',
          option: DEFAULT_LABEL,
          reversible: true,
        },
      ]),
    )
    expect(result.text).toContain('decisions: 1')
  } finally {
    await cleanup()
  }
})

it('accepts a skipped batch item without inventing permission', async () => {
  const { harness, cleanup } = await BlockReviewHarness.create({ respond: () => operational() })
  try {
    roundTurn(harness)
    const call = await harness.question({
      questions: [
        { id: 'first', question: 'First?', options: [{ label: 'a' }, { label: 'b' }] },
        { id: 'second', question: 'Second?', options: [{ label: 'c' }, { label: 'd' }] },
      ],
    })
    harness.dispatchQuestion(call.callId, {
      answers: [
        { id: 'first', selected: ['a'] },
        { id: 'second', selected: [] },
      ],
    })
    const result = await harness.checkpoint(
      planWith([{ id: 'first', askCallId: call.callId, kind: 'answered', option: 'a' }]),
    )
    expect(result.text).toContain('decisions: 1')
  } finally {
    await cleanup()
  }
})

it('withholds an assumption for an ambiguous batch sharing one default label', async () => {
  const { harness, cleanup } = await BlockReviewHarness.create({ respond: () => operational() })
  try {
    roundTurn(harness)
    const call = await harness.question({
      questions: [
        {
          id: 'first',
          question: 'First?',
          options: [{ label: DEFAULT_LABEL }, { label: 'Other first' }],
        },
        {
          id: 'second',
          question: 'Second?',
          options: [{ label: DEFAULT_LABEL }, { label: 'Other second' }],
        },
      ],
    })
    harness.dispatchQuestion(call.callId, { pending: true, callId: call.callId })
    await expect(
      harness.checkpoint(
        planWith([
          {
            id: 'first',
            askCallId: call.callId,
            kind: 'assumed',
            option: DEFAULT_LABEL,
            reversible: true,
          },
        ]),
      ),
    ).rejects.toThrow(/ambiguous ask|ambiguous batch/u)
  } finally {
    await cleanup()
  }
})

it('accumulates batch amendments across separate checkpoints', async () => {
  const { harness, cleanup } = await BlockReviewHarness.create({ respond: () => operational() })
  try {
    roundTurn(harness)
    const call = await harness.question({
      questions: [
        { id: 'first', question: 'First?', options: [{ label: 'a' }, { label: 'b' }] },
        { id: 'second', question: 'Second?', options: [{ label: 'c' }, { label: 'd' }] },
      ],
    })
    harness.dispatchQuestion(call.callId, {
      answers: [
        { id: 'first', selected: ['a'] },
        { id: 'second', selected: ['c'] },
      ],
    })
    await harness.checkpoint(
      planWith([{ id: 'first', askCallId: call.callId, kind: 'answered', option: 'a' }]),
    )
    await harness.checkpoint(
      planWith([{ id: 'second', askCallId: call.callId, kind: 'answered', option: 'c' }]),
    )
    const record = JSON.parse(
      readFileSync(
        join(
          harness.workspace,
          '.dsh',
          'goal-continuity',
          'block-review',
          harness.goal?.id ?? '',
          'decisions.json',
        ),
        'utf8',
      ),
    ) as { entries: Array<{ askCallId: string; phase: string; settledIds?: string[] }> }
    const entry = record.entries.find((item) => item.askCallId === call.callId)
    expect(entry?.phase).toBe('outcome')
    expect(entry?.settledIds?.sort()).toEqual(['first', 'second'])
  } finally {
    await cleanup()
  }
})

it('protects still-answerable assumptions from ledger eviction', async () => {
  const { harness, cleanup } = await BlockReviewHarness.create({ respond: () => operational() })
  try {
    roundTurn(harness)
    const first = await harness.question(ASK)
    harness.dispatchQuestion(first.callId, { pending: true, callId: first.callId })
    const entries = Array.from({ length: 50 }, (_, index) => ({
      key: `seeded-${index}`,
      decisionDigest: `digest-${index}`,
      askCallId: `seeded-call-${index}`,
      phase: 'outcome',
      answerable: true,
      at: 'now',
    }))
    writeFileSync(
      join(
        harness.workspace,
        '.dsh',
        'goal-continuity',
        'block-review',
        harness.goal?.id ?? '',
        'decisions.json',
      ),
      `${JSON.stringify({ version: 1, entries })}\n`,
      'utf8',
    )
    const second = await harness.question(ASK)
    expect(JSON.stringify(second.decision)).toContain('GOAL_DECISION_LEDGER_FULL')
    const stored = JSON.parse(
      readFileSync(
        join(
          harness.workspace,
          '.dsh',
          'goal-continuity',
          'block-review',
          harness.goal?.id ?? '',
          'decisions.json',
        ),
        'utf8',
      ),
    ) as { entries: unknown[] }
    expect(stored.entries).toHaveLength(50)
  } finally {
    await cleanup()
  }
})

it('re-reviews a cached operational question in a fresh host context', async () => {
  const first = await BlockReviewHarness.create({ respond: () => operational() })
  try {
    roundTurn(first.harness)
    const call = await first.harness.question(ASK)
    first.harness.dispatchQuestion(call.callId, { pending: true, callId: call.callId })
    const second = await BlockReviewHarness.create(
      { respond: () => operational() },
      {},
      { id: first.harness.goal?.id },
      first.harness.workspace,
    )
    try {
      roundTurn(second.harness)
      const retry = await second.harness.question(ASK)
      // A signed cache entry decides the gate, but never restores assumption
      // trust: the fresh host charges one review for the operational verdict.
      expect(second.harness.startCalls).toHaveLength(1)
      second.harness.dispatchQuestion(retry.callId, { pending: true, callId: retry.callId })
      const result = await second.harness.checkpoint(
        planWith([
          {
            id: 'stand-mode-context',
            askCallId: retry.callId,
            kind: 'assumed',
            option: DEFAULT_LABEL,
            reversible: true,
          },
        ]),
      )
      expect(result.text).toContain('decisions: 1')
    } finally {
      await second.cleanup()
    }
  } finally {
    await first.cleanup()
  }
})

it('does not authorize an assumption when redaction hides a consequence', async () => {
  const { harness, cleanup } = await BlockReviewHarness.create({ respond: () => operational() })
  try {
    roundTurn(harness)
    const call = await harness.question({
      questions: [
        {
          id: 'stand-mode-context',
          question: 'Which context?',
          options: [
            {
              label: DEFAULT_LABEL,
              description: `reads ${String.fromCharCode(67)}:\\secrets\\deploy.key before continuing`,
            },
            { label: 'Use the session context', description: 'slot' },
          ],
        },
      ],
    })
    harness.dispatchQuestion(call.callId, { pending: true, callId: call.callId })
    await expect(
      harness.checkpoint(
        planWith([
          {
            id: 'stand-mode-context',
            askCallId: call.callId,
            kind: 'assumed',
            option: DEFAULT_LABEL,
            reversible: true,
          },
        ]),
      ),
    ).rejects.toThrow(
      /did not authenticate|no longer authenticated|persisted question review is missing/u,
    )
  } finally {
    await cleanup()
  }
})

it('does not authorize an assumption when the reviewed question was truncated', async () => {
  const { harness, cleanup } = await BlockReviewHarness.create({ respond: () => operational() })
  try {
    roundTurn(harness)
    const truncated = [
      {
        id: 'stand-mode-context',
        question: 'Which context?',
        options: [
          { label: DEFAULT_LABEL, description: `x${'x'.repeat(3000)}` },
          { label: 'Use the session context', description: 'slot' },
        ],
      },
    ]
    const call = await harness.question({ questions: truncated })
    expect(call.decision).toEqual({ kind: 'allow' })
    harness.dispatchQuestion(call.callId, { pending: true, callId: call.callId })
    await expect(
      harness.checkpoint(
        planWith([
          {
            id: 'stand-mode-context',
            askCallId: call.callId,
            kind: 'assumed',
            option: DEFAULT_LABEL,
            reversible: true,
          },
        ]),
      ),
    ).rejects.toThrow(
      /did not authenticate|no longer authenticated|persisted question review is missing/u,
    )
  } finally {
    await cleanup()
  }
})

it('authenticates a late reply as an answer and rejects it as an assumption', async () => {
  const { harness, cleanup } = await BlockReviewHarness.create({ respond: () => operational() })
  try {
    roundTurn(harness)
    const call = await harness.question(ASK)
    harness.dispatchQuestion(call.callId, { pending: true, callId: call.callId })
    harness.lateReply(call.callId, [{ id: 'stand-mode-context', selected: [DEFAULT_LABEL] }])
    const answered = await harness.checkpoint(
      planWith([
        {
          id: 'stand-mode-context',
          askCallId: call.callId,
          kind: 'answered',
          option: DEFAULT_LABEL,
        },
      ]),
    )
    expect(answered.text).toContain('decisions: 1')

    harness.turnStart(2)
    const second = await harness.question({
      questions: [
        {
          id: 'stand-mode-context',
          question: 'A different context question?',
          options: [{ label: DEFAULT_LABEL }, { label: OTHER_LABEL }],
        },
      ],
    })
    await harness.clearDecisionGuard()
    harness.dispatchQuestion(second.callId, { pending: true, callId: second.callId })
    harness.lateReply(second.callId, [{ id: 'stand-mode-context', selected: [DEFAULT_LABEL] }])
    await expect(
      harness.checkpoint(
        planWith([
          {
            id: 'stand-mode-context',
            askCallId: second.callId,
            kind: 'assumed',
            option: DEFAULT_LABEL,
            reversible: true,
          },
        ]),
      ),
    ).rejects.toThrow(/not still pending/u)
  } finally {
    await cleanup()
  }
})

it('closes a checkpoint -> ask -> amended checkpoint sequence with exactly one question', async () => {
  const { harness, cleanup } = await BlockReviewHarness.create({ respond: () => operational() })
  try {
    roundTurn(harness)
    await harness.checkpoint(CONTINUE_PLAN)
    const ask = await harness.question(ASK)
    expect(ask.decision).toEqual({ kind: 'allow' })
    harness.dispatchQuestion(ask.callId, answered())
    const amended = await harness.checkpoint(planWith([decision(ask.callId)]))
    expect(amended.text).toContain('decisions: 1')
    expect(harness.runs).toHaveLength(1)
    expect((await harness.readCheckpoint()).decisions).toEqual([
      expect.objectContaining({ askCallId: ask.callId, kind: 'answered' }),
    ])
  } finally {
    await cleanup()
  }
})

describe('duplicate decision guard', () => {
  it('denies two call ids for one subject and a repeat in the next round', async () => {
    const { harness, cleanup } = await BlockReviewHarness.create({ respond: () => operational() })
    try {
      roundTurn(harness)
      const first = await harness.question(ASK)
      harness.dispatchQuestion(first.callId, { pending: true, callId: first.callId })
      const second = await harness.question(ASK)
      expect(second.decision).toMatchObject({ kind: 'deny' })
      expect(JSON.stringify(second.decision)).toContain('GOAL_DECISION_ALREADY_ASKED')
      expect(harness.startCalls).toHaveLength(1)

      roundTurn(harness, 4)
      const third = await harness.question(ASK)
      expect(third.decision).toMatchObject({ kind: 'deny' })
      expect(JSON.stringify(third.decision)).toContain(first.callId)
    } finally {
      await cleanup()
    }
  })

  it('allows a different decision and a retry before any dispatch', async () => {
    const { harness, cleanup } = await BlockReviewHarness.create({ respond: () => operational() })
    try {
      roundTurn(harness)
      const first = await harness.question(ASK)
      // No dispatch evidence: the provisional reservation is released on the retry.
      const retry = await harness.question(ASK)
      expect(retry.decision).toEqual({ kind: 'allow' })
      expect(retry.callId).not.toBe(first.callId)

      const different = await harness.question({
        questions: [
          {
            id: 'stand-mode-context',
            question: 'Which unrelated retry window should apply?',
            options: [{ label: 'Five minutes (Recommended)' }, { label: 'Ten minutes' }],
          },
        ],
      })
      expect(different.decision).toEqual({ kind: 'allow' })
    } finally {
      await cleanup()
    }
  })

  it('keeps a pending decision across a restart and releases a cancelled one', async () => {
    const first = await BlockReviewHarness.create({ respond: () => operational() })
    try {
      roundTurn(first.harness)
      const call = await first.harness.question(ASK)
      first.harness.dispatchQuestion(call.callId, { pending: true, callId: call.callId })

      const restarted = await BlockReviewHarness.create(
        { respond: () => operational() },
        {},
        {},
        first.harness.workspace,
      )
      try {
        restarted.harness.events = first.harness.events
        roundTurn(restarted.harness)
        const repeat = await restarted.harness.question(ASK)
        expect(repeat.decision).toMatchObject({ kind: 'deny' })
      } finally {
        await restarted.cleanup()
      }
    } finally {
      await first.cleanup()
    }

    const cancelled = await BlockReviewHarness.create({ respond: () => operational() })
    try {
      roundTurn(cancelled.harness)
      const call = await cancelled.harness.question(ASK)
      cancelled.harness.failQuestion(call.callId)
      const retry = await cancelled.harness.question(ASK)
      expect(retry.decision).toEqual({ kind: 'allow' })
    } finally {
      await cancelled.cleanup()
    }
  })

  it('releases a reservation when the review denies the question and names the next action', async () => {
    const { harness, cleanup } = await BlockReviewHarness.create({ respond: () => denied() })
    try {
      roundTurn(harness)
      const first = await harness.question(ASK)
      expect(first.decision).toMatchObject({ kind: 'deny' })
      expect(JSON.stringify(first.decision)).toContain('make the sibling edit')
      expect(first.next).not.toHaveBeenCalled()

      const second = await harness.question(ASK)
      expect(second.decision).toMatchObject({ kind: 'deny' })
      // The identical evidence reuses the cached denial; the reservation was still released.
      expect(harness.startCalls).toHaveLength(1)
    } finally {
      await cleanup()
    }
  })
})

describe('section-2 decision contract', () => {
  it('keeps two independent answers received in one turn', async () => {
    const { harness, cleanup } = await BlockReviewHarness.create({ respond: () => operational() })
    try {
      roundTurn(harness)
      const first = await harness.question(ASK)
      const second = await harness.question({
        questions: [
          {
            id: 'other-context',
            question: 'Which other context?',
            options: [{ label: DEFAULT_LABEL }, { label: OTHER_LABEL }],
          },
        ],
      })
      harness.dispatchQuestion(first.callId, { pending: true, callId: first.callId })
      harness.dispatchQuestion(second.callId, { pending: true, callId: second.callId })
      harness.lateReply(first.callId, [{ id: 'stand-mode-context', selected: [DEFAULT_LABEL] }])
      harness.lateReply(second.callId, [{ id: 'other-context', selected: [OTHER_LABEL] }])
      // The second structured reply answers its own ask; it must not revoke the
      // first answer.
      const result = await harness.checkpoint(
        planWith([
          {
            id: 'stand-mode-context',
            askCallId: first.callId,
            kind: 'answered',
            option: DEFAULT_LABEL,
          },
          { id: 'other-context', askCallId: second.callId, kind: 'answered', option: OTHER_LABEL },
        ]),
      )
      expect(result.text).toContain('decisions: 2')
    } finally {
      await cleanup()
    }
  })

  it('rejects a model-supplied answer revoked by a direct message before the checkpoint', async () => {
    const { harness, cleanup } = await BlockReviewHarness.create({ respond: () => operational() })
    try {
      roundTurn(harness)
      const call = await harness.question(ASK)
      harness.dispatchQuestion(call.callId, answered())
      // The answer arrived in this turn, then the user withdrew it: the close
      // cannot catch this by order because the checkpoint records the new epoch.
      harness.directMessage('Withdraw that choice; use the session context instead.')
      await expect(harness.checkpoint(planWith([decision(call.callId)]))).rejects.toThrow(
        /revoked/u,
      )
    } finally {
      await cleanup()
    }
  })

  it('keeps the re-ask marker after a refused fresh ask so its result is not assumed', async () => {
    let reviews = 0
    const { harness, cleanup } = await BlockReviewHarness.create(
      {
        respond: () => {
          reviews += 1
          if (reviews === 2) throw new Error('the reviewer is unavailable')
          return operational()
        },
      },
      { blockReview: { onReviewError: 'deny' } },
    )
    try {
      roundTurn(harness)
      const first = await harness.question(ASK)
      harness.dispatchQuestion(first.callId, answered())
      await harness.checkpoint(planWith([decision(first.callId)]))

      // The settled answer is stale, so this fresh call is allowed; its review
      // fails and the reservation is released.
      harness.turnStart(2)
      goalRoundAt(harness, 4)
      const refused = await harness.question(ASK)
      expect(refused.decision).toMatchObject({ kind: 'deny' })
      expect(JSON.stringify(refused.decision)).toContain('review failed')

      // The next call is still a re-ask: its pending result must wait for the human.
      const reask = await harness.question(ASK)
      expect(reask.decision).toEqual({ kind: 'allow' })
      harness.dispatchQuestion(reask.callId, { pending: true, callId: reask.callId })
      const pending = await harness.checkpoint(planWith([]))
      expect(pending.text).toContain('decisions: 0')
    } finally {
      await cleanup()
    }
  })

  it('allows one fresh ask after a revoked answer and denies a repeat while it is open', async () => {
    const { harness, cleanup } = await BlockReviewHarness.create({ respond: () => operational() })
    try {
      roundTurn(harness)
      const first = await harness.question(ASK)
      // An immediate answer keeps the guard pending until a checkpoint; the
      // direct message then revokes it, so it can no longer close the decision.
      harness.dispatchQuestion(first.callId, answered())
      harness.directMessage('Withdraw that answer; use the session context instead.')
      const fresh = await harness.question(ASK)
      expect(fresh.decision).toEqual({ kind: 'allow' })
      expect(fresh.callId).not.toBe(first.callId)
      harness.dispatchQuestion(fresh.callId, { pending: true, callId: fresh.callId })
      // The fresh ask is a re-ask: a duplicate while it is open stays denied and
      // its pending result is not auto-assumed.
      const repeat = await harness.question(ASK)
      expect(repeat.decision).toMatchObject({ kind: 'deny' })
      expect(JSON.stringify(repeat.decision)).toContain('GOAL_DECISION_ALREADY_ASKED')
      const pending = await harness.checkpoint(planWith([]))
      expect(pending.text).toContain('decisions: 0')
    } finally {
      await cleanup()
    }
  })

  it('denies a fresh ask for a previous-turn answer that is still amendable', async () => {
    // The reply must be observed live in its own turn: a journal-only record is
    // not the first explicit amendment the exception allows.
    const harness = createHarness({ reviewVerdict: operational() })
    const goal = setGoal(harness, { activation: 'disarmed', roundsStarted: 3 })
    turnStart(harness, 1)
    goalMessage(harness, goal, 3)
    const first = await harness.questionGate(ASK, answered())
    expect(first.allowed).toBe(true)
    // The answer was never checkpointed and the turn advanced, but it is still
    // usable: one explicit later-turn amendment, not a second question.
    turnStart(harness, 2)
    goalMessage(harness, goal, 4)
    const repeat = await harness.questionGate(ASK, { pending: true })
    expect(repeat.allowed).toBe(false)
    expect(JSON.stringify(repeat.decision)).toContain('GOAL_DECISION_ALREADY_ASKED')
    const amended = await harness.executeCheckpoint(planWith([decision(first.callId)]), {
      turn: 2,
    })
    expect(amended.text).toContain('decisions: 1')
  })

  it('merges the fresh answer of a re-ask from the journal without a model decision', async () => {
    const { harness, cleanup } = await BlockReviewHarness.create({ respond: () => operational() })
    try {
      roundTurn(harness)
      const first = await harness.question(ASK)
      harness.dispatchQuestion(first.callId, answered())
      await harness.checkpoint(planWith([decision(first.callId)]))

      // An immediate answer on the fresh call.
      harness.turnStart(2)
      const immediate = await harness.question(ASK)
      expect(immediate.decision).toEqual({ kind: 'allow' })
      harness.dispatchQuestion(immediate.callId, answered())
      const mergedImmediate = await harness.checkpoint(planWith([]))
      expect(mergedImmediate.text).toContain('decisions: 1')

      // A late reply to the next fresh call, with no model argument, merges once.
      harness.turnStart(3)
      const late = await harness.question(ASK)
      expect(late.decision).toEqual({ kind: 'allow' })
      harness.dispatchQuestion(late.callId, { pending: true, callId: late.callId })
      harness.lateReply(late.callId, [{ id: 'stand-mode-context', selected: [OTHER_LABEL] }])
      const mergedLate = await harness.checkpoint(planWith([]))
      expect(mergedLate.text).toContain('decisions: 1')
      expect((await harness.readCheckpoint(3)).decisions).toEqual([
        expect.objectContaining({ askCallId: late.callId, kind: 'answered' }),
      ])

      // A model-supplied decision for the newest fresh call stays one entry.
      harness.turnStart(4)
      const supplied = await harness.question(ASK)
      expect(supplied.decision).toEqual({ kind: 'allow' })
      harness.dispatchQuestion(supplied.callId, { pending: true, callId: supplied.callId })
      harness.lateReply(supplied.callId, [{ id: 'stand-mode-context', selected: [OTHER_LABEL] }])
      const mergedSupplied = await harness.checkpoint(
        planWith([decision(supplied.callId, { option: OTHER_LABEL })]),
      )
      expect(mergedSupplied.text).toContain('decisions: 1')
      expect((await harness.readCheckpoint(4)).decisions).toEqual([
        expect.objectContaining({ askCallId: supplied.callId, kind: 'answered' }),
      ])
    } finally {
      await cleanup()
    }
  })
})

it('refuses a whole-group re-ask that overlaps an open confirmed replacement', async () => {
  const { harness, cleanup } = await BlockReviewHarness.create({ respond: () => operational() })
  try {
    roundTurn(harness)
    const firstQuestion = {
      id: 'first-mode',
      question: 'Use the first mode?',
      options: [{ label: 'a' }, { label: 'b' }],
    }
    const secondQuestion = {
      id: 'second-mode',
      question: 'Use the second mode?',
      options: [{ label: 'c' }, { label: 'd' }],
    }
    const group = { questions: [firstQuestion, secondQuestion] }
    const first = await harness.question(group)
    expect(first.decision).toEqual({ kind: 'allow' })
    harness.dispatchQuestion(first.callId, {
      answers: [
        { id: 'first-mode', selected: ['a'] },
        { id: 'second-mode', selected: ['c'] },
      ],
    })
    harness.directMessage('Withdraw that answer; wait for the other session.')
    // A partial re-ask replaces the first question and stays open.
    const partial = await harness.question({ questions: [firstQuestion] })
    expect(partial.decision).toEqual({ kind: 'allow' })
    harness.dispatchQuestion(partial.callId, { pending: true, callId: partial.callId })
    // The whole-group repeat matches the original ask exactly, but it would
    // reopen the question the open confirmed replacement already owns.
    const whole = await harness.question(group)
    expect(whole.decision).toMatchObject({ kind: 'deny' })
    expect(JSON.stringify(whole.decision)).toContain('GOAL_DECISION_ALREADY_ASKED')
  } finally {
    await cleanup()
  }
})

it('refuses a whole-group re-ask after two consecutive replacements of one question', async () => {
  const { harness, cleanup } = await BlockReviewHarness.create({ respond: () => operational() })
  try {
    roundTurn(harness)
    const firstQuestion = {
      id: 'first-mode',
      question: 'Use the first mode?',
      options: [{ label: 'a' }, { label: 'b' }],
    }
    const secondQuestion = {
      id: 'second-mode',
      question: 'Use the second mode?',
      options: [{ label: 'c' }, { label: 'd' }],
    }
    const group = { questions: [firstQuestion, secondQuestion] }
    const first = await harness.question(group)
    expect(first.decision).toEqual({ kind: 'allow' })
    harness.dispatchQuestion(first.callId, {
      answers: [
        { id: 'first-mode', selected: ['a'] },
        { id: 'second-mode', selected: ['c'] },
      ],
    })
    harness.directMessage('Withdraw that answer; wait for the other session.')
    // The first replacement of the first question.
    const firstReask = await harness.question({ questions: [firstQuestion] })
    expect(firstReask.decision, JSON.stringify(firstReask.decision)).toEqual({ kind: 'allow' })
    harness.dispatchQuestion(firstReask.callId, {
      answers: [{ id: 'first-mode', selected: ['a'] }],
    })
    harness.directMessage('Withdraw that answer as well.')
    // The second replacement of the same question and it stays open.
    const secondReask = await harness.question({ questions: [firstQuestion] })
    expect(secondReask.decision, JSON.stringify(secondReask.decision)).toEqual({ kind: 'allow' })
    harness.dispatchQuestion(secondReask.callId, { pending: true, callId: secondReask.callId })
    // The whole-group repeat matches the original ask exactly, but the open
    // replacement at the end of the chain already owns the first question.
    const whole = await harness.question(group)
    expect(whole.decision).toMatchObject({ kind: 'deny' })
    expect(JSON.stringify(whole.decision)).toContain('GOAL_DECISION_ALREADY_ASKED')
  } finally {
    await cleanup()
  }
})

it('keeps the other confirmed answers of a call when the model records one', async () => {
  const { harness, cleanup } = await BlockReviewHarness.create({ respond: () => operational() })
  try {
    roundTurn(harness)
    const call = await harness.question({
      questions: [
        { id: 'color', question: 'Which color?', options: [{ label: 'red' }, { label: 'blue' }] },
        { id: 'size', question: 'Which size?', options: [{ label: 'small' }, { label: 'large' }] },
      ],
    })
    expect(call.decision).toEqual({ kind: 'allow' })
    // One reply answers both questions of the call.
    harness.dispatchQuestion(call.callId, {
      answers: [
        { id: 'color', selected: ['red'] },
        { id: 'size', selected: ['small'] },
      ],
    })
    // The model records only the color; the host must still merge the size.
    const checkpoint = await harness.checkpoint(
      planWith([{ id: 'color', askCallId: call.callId, kind: 'answered', option: 'red' }]),
    )
    expect(checkpoint.text).toContain('decisions: 2')
    expect((await harness.readCheckpoint(1)).decisions).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: 'color', kind: 'answered', option: 'red' }),
        expect.objectContaining({ id: 'size', kind: 'answered', selected: ['small'] }),
      ]),
    )
  } finally {
    await cleanup()
  }
})
