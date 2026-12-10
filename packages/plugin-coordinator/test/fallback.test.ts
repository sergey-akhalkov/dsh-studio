import { describe, expect, it } from 'vitest'
import { AUTHORITY_LINE } from '../src/host/lifecycle.ts'
import { createHarness, type Harness, START, WORKSPACE } from './host-harness.ts'

/**
 * Autonomous fallback: a deadline closes an unanswered topic with the status
 * quo, an unavailable manager closes it immediately, and a late answer never
 * replaces the recorded outcome.
 */

const MINUTE = 60_000
const DEADLINE = 30 * MINUTE

interface Opened {
  readonly harness: Harness
  readonly managerId: string
  readonly topicId: string
}

async function openParserTopic(
  options: { readonly config?: { readonly answerMinutes?: number } } = {},
): Promise<Opened> {
  const harness = await createHarness(options)
  const a = harness.root('root-a')
  harness.root('root-b')
  const outcome = await harness.escalate(a, 'Who builds the parser?', 'parser')
  if (outcome.coordinator === undefined || outcome.topicId === undefined) {
    throw new Error('the escalation did not open a topic')
  }
  return { harness, managerId: outcome.coordinator, topicId: outcome.topicId }
}

function textOf(message: { content: readonly unknown[] } | undefined): string {
  return (message?.content ?? [])
    .map((block) =>
      typeof block === 'object' && block !== null && 'text' in block
        ? String((block as { text: unknown }).text)
        : '',
    )
    .join('')
}

describe('answer deadline fallback', () => {
  it('keeps a topic open just before the deadline and closes it at the deadline', async () => {
    const { harness, topicId } = await openParserTopic()
    harness.clock.advance(DEADLINE - MINUTE)
    await harness.coordinator.evaluate()
    expect(harness.board.topic(topicId)?.status).toBe('open')
    expect(harness.board.decisions()).toHaveLength(0)
    harness.clock.advance(MINUTE)
    await harness.coordinator.evaluate()
    const topic = harness.board.topic(topicId)
    expect(topic).toMatchObject({ status: 'closed', reason: 'timeout', decidedBy: 'fallback' })
    const decisions = harness.board.decisions()
    expect(decisions).toHaveLength(1)
    expect(decisions[0]).toMatchObject({ topicId, decidedBy: 'fallback', reason: 'timeout' })
    expect(decisions[0]?.outcome).toContain('continues without it')
    // The asker is told to continue without the resource.
    const asker = harness.agents.get('root-a')
    expect(textOf(asker?.followups.at(-1))).toContain('continues without it')
    expect(textOf(asker?.followups.at(-1))).toContain(AUTHORITY_LINE)
  })

  it('applies a profile-overridden answer deadline', async () => {
    const { harness, topicId } = await openParserTopic({ config: { answerMinutes: 5 } })
    harness.clock.advance(4 * MINUTE)
    await harness.coordinator.evaluate()
    expect(harness.board.topic(topicId)?.status).toBe('open')
    harness.clock.advance(MINUTE)
    await harness.coordinator.evaluate()
    expect(harness.board.topic(topicId)?.status).toBe('closed')
    expect(harness.board.decisions()[0]?.reason).toBe('timeout')
  })

  it('applies the original opening time across a Host restart', async () => {
    const { harness, topicId } = await openParserTopic()
    harness.clock.advance(DEADLINE - 1)
    await harness.coordinator.evaluate()
    expect(harness.board.topic(topicId)?.status).toBe('open')

    const restarted = await harness.restart(START + DEADLINE)
    await restarted.coordinator.evaluate()
    expect(restarted.board.topic(topicId)).toMatchObject({
      status: 'closed',
      reason: 'timeout',
      openedAt: START,
    })
    // Evaluating twice never records a second outcome.
    await restarted.coordinator.evaluate()
    expect(restarted.board.decisions()).toHaveLength(1)
  })

  it('keeps the first recorded fallback when a late answer arrives', async () => {
    const { harness, managerId, topicId } = await openParserTopic()
    harness.clock.advance(DEADLINE)
    await harness.coordinator.evaluate()
    const recorded = harness.board.topic(topicId)
    const manager = harness.agents.get(managerId)
    expect(manager).toBeDefined()
    const late = await harness.decide(manager as never, topicId, { outcome: 'late decision' })
    expect(late.settled).toBe(false)
    expect(harness.board.decisions()).toHaveLength(1)
    expect(harness.board.topic(topicId)?.outcome).toBe(recorded?.outcome)
    expect(harness.board.topic(topicId)?.reason).toBe('timeout')
  })

  it('records a timeout when a turn error lands after the deadline', async () => {
    const { harness, managerId, topicId } = await openParserTopic()
    harness.clock.advance(DEADLINE + 1)
    await harness.coordinator.recordTurnResult(managerId, true)
    expect(harness.board.topic(topicId)).toMatchObject({
      status: 'closed',
      reason: 'timeout',
      decidedBy: 'fallback',
    })
    // Only one outcome exists, and it is the deadline fallback.
    const decisions = harness.board.decisions()
    expect(decisions).toHaveLength(1)
    expect(decisions[0]).toMatchObject({ topicId, reason: 'timeout', decidedBy: 'fallback' })
  })
})

describe('state-preserving fallback', () => {
  it('keeps the current holder and the write scope on a deadline', async () => {
    const harness = await createHarness()
    const a = harness.root('root-a')
    const b = harness.root('root-b')
    const first = await harness.escalate(a, 'Who owns the parser?', 'parser')
    const manager = harness.agents.get(first.coordinator ?? '')
    expect(manager).toBeDefined()
    await harness.decide(manager as never, first.topicId ?? '', {
      holder: 'root-a',
      outcome: 'root-a holds parser',
    })
    const second = await harness.escalate(b, 'Who owns the parser now?', 'parser')
    harness.clock.advance(DEADLINE)
    await harness.coordinator.evaluate()
    expect(harness.board.topic(second.topicId ?? '')).toMatchObject({
      status: 'closed',
      reason: 'timeout',
      holder: 'root-a',
    })
    expect(harness.board.claim(WORKSPACE, 'parser')).toMatchObject({
      holder: 'root-a',
      state: 'held',
    })
    const outcome = harness.board.decisions().at(-1)?.outcome ?? ''
    expect(outcome).toContain('root-a keeps parser')
    expect(outcome).toContain('Write scope is unchanged')
  })

  it('leaves a tied resource unassigned when no root holds it', async () => {
    const harness = await createHarness()
    const a = harness.root('root-a')
    const b = harness.root('root-b')
    await harness.escalate(a, 'Who owns the parser?', 'parser')
    await harness.escalate(b, 'Who owns the parser now?', 'parser')
    expect(harness.board.claim(WORKSPACE, 'parser')?.claims).toHaveLength(2)
    harness.clock.advance(DEADLINE)
    await harness.coordinator.evaluate()
    expect(harness.board.claim(WORKSPACE, 'parser')).toMatchObject({ state: 'unassigned' })
    expect(harness.board.claim(WORKSPACE, 'parser')?.holder).toBeUndefined()
    expect(harness.board.decisions()).toHaveLength(2)
    for (const decision of harness.board.decisions()) {
      expect(decision.reason).toBe('timeout')
      expect(decision.holder).toBeUndefined()
      expect(decision.outcome).toContain('stays unassigned')
    }
  })
})

describe('unavailable manager fallback', () => {
  it('closes open topics immediately when the manager cannot resume', async () => {
    const harness = await createHarness()
    const a = harness.root('root-a')
    const b = harness.root('root-b')
    const first = await harness.escalate(a, 'Who builds the parser?', 'parser')
    expect(first.kind).toBe('escalated')
    harness.agents.live.delete(first.coordinator ?? '')
    harness.agents.resumeFailure = 'the coordinator route is gone'
    const second = await harness.escalate(b, 'Who reviews it?', 'build')
    expect(second.kind).toBe('escalated')
    expect(harness.board.topic(first.topicId ?? '')).toMatchObject({
      status: 'closed',
      reason: 'unavailable',
    })
    expect(harness.board.managerOf(first.coordinator ?? '')?.status).toBe('retired')
    expect(harness.board.currentManager(WORKSPACE)?.number).toBe(2)
    expect(harness.board.decisions()[0]?.reason).toBe('unavailable')
  })

  it('settles open topics when a manager is marked unavailable', async () => {
    const harness = await createHarness()
    const a = harness.root('root-a')
    harness.root('root-b')
    const first = await harness.escalate(a, 'Who builds the parser?', 'parser')
    await harness.coordinator.managerUnavailable(first.coordinator ?? '')
    expect(harness.board.topic(first.topicId ?? '')).toMatchObject({
      status: 'closed',
      reason: 'unavailable',
    })
    expect(harness.board.managerOf(first.coordinator ?? '')?.status).toBe('retired')
    // The next eligible escalation creates a successor.
    const next = await harness.escalate(a, 'Who builds now?', 'parser')
    expect(next.coordinator).not.toBe(first.coordinator)
    expect(harness.board.currentManager(WORKSPACE)?.number).toBe(2)
  })
})
