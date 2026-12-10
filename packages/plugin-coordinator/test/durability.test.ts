import { describe, expect, it } from 'vitest'
import type { FakeAgent, Harness } from './host-harness.ts'
import { createHarness, START, WORKSPACE } from './host-harness.ts'

/**
 * The close races and recovery: one topic closes once under the workspace lock,
 * a deadline and a decision never both persist, a claim is never lost between
 * serialized escalations, a rotation cannot be overwritten by a stale manager
 * record, and an interrupted close finishes from its saved outcome.
 */

const MINUTE = 60_000
const DEADLINE = 30 * MINUTE

interface Opened {
  readonly harness: Harness
  readonly manager: FakeAgent
  readonly topicId: string
}

async function openParserTopic(): Promise<Opened> {
  const harness = await createHarness()
  const a = harness.root('root-a')
  harness.root('root-b')
  const outcome = await harness.escalate(a, 'Who builds the parser?', 'parser')
  if (outcome.coordinator === undefined || outcome.topicId === undefined) {
    throw new Error('the escalation did not open a topic')
  }
  const manager = harness.agents.get(outcome.coordinator)
  if (manager === undefined) throw new Error('the coordinator agent is not live')
  return { harness, manager, topicId: outcome.topicId }
}

describe('serialized topic close', () => {
  it('records only the timeout outcome when evaluate and decide race at the deadline', async () => {
    const { harness, manager, topicId } = await openParserTopic()
    harness.clock.advance(DEADLINE)
    const [, decision] = await Promise.all([
      harness.coordinator.evaluate(),
      harness.decide(manager, topicId, { outcome: 'the late decision' }),
    ])
    expect(decision.settled).toBe(false)
    const decisions = harness.board.decisions()
    expect(decisions).toHaveLength(1)
    expect(decisions[0]).toMatchObject({ topicId, decidedBy: 'fallback', reason: 'timeout' })
    expect(decisions[0]?.outcome).not.toContain('the late decision')
    expect(harness.board.topic(topicId)).toMatchObject({ status: 'closed', reason: 'timeout' })
  })

  it('persists only the timeout outcome when a decision arrives after the deadline', async () => {
    const { harness, manager, topicId } = await openParserTopic()
    harness.clock.advance(DEADLINE)
    const decision = await harness.decide(manager, topicId, { outcome: 'the late decision' })
    expect(decision.settled).toBe(false)
    expect(decision.text).toContain('deadline')
    const decisions = harness.board.decisions()
    expect(decisions).toHaveLength(1)
    expect(decisions[0]).toMatchObject({ reason: 'timeout', decidedBy: 'fallback' })
    expect(harness.board.topic(topicId)).toMatchObject({ status: 'closed', reason: 'timeout' })
    // A second evaluation never appends a second outcome.
    await harness.coordinator.evaluate()
    expect(harness.board.decisions()).toHaveLength(1)
  })

  it('keeps both claims from two concurrent first escalations, after reopening the board', async () => {
    const harness = await createHarness()
    const a = harness.root('root-a')
    const b = harness.root('root-b')
    const [first, second] = await Promise.all([
      harness.escalate(a, 'Who builds the parser?', 'parser'),
      harness.escalate(b, 'Who reviews the parser?', 'parser'),
    ])
    expect(first.kind).toBe('escalated')
    expect(second.kind).toBe('escalated')
    expect(first.coordinator).toBe(second.coordinator)
    const claimants = (): string[] =>
      (harness.board.claim(WORKSPACE, 'parser')?.claims ?? []).map((claim) => claim.root).sort()
    expect(claimants()).toEqual(['root-a', 'root-b'])

    const reopened = await harness.restart(START + 1000)
    expect(
      (reopened.board.claim(WORKSPACE, 'parser')?.claims ?? []).map((claim) => claim.root).sort(),
    ).toEqual(['root-a', 'root-b'])
  })

  it('serializes publication with rotation so one generation stays current', async () => {
    const { harness, manager, topicId } = await openParserTopic()
    const managerId = manager.session.id
    const gate = harness.storage.pausePutOnce('decisions')
    const deciding = harness.decide(manager, topicId, {
      holder: 'root-a',
      outcome: 'root-a builds the parser',
    })
    await gate.reached
    const rotation = (async () => {
      await harness.coordinator.recordTurnResult(managerId, true)
      await harness.coordinator.recordTurnResult(managerId, true)
    })()
    gate.release()
    const decision = await deciding
    await rotation

    expect(decision.settled).toBe(true)
    expect(harness.board.decisions()).toHaveLength(1)
    expect(harness.board.decisions()[0]?.coordinator).toBe(managerId)
    const current = harness.board.managers().filter((entry) => entry.status === 'current')
    expect(current).toHaveLength(1)
    expect(harness.board.managerOf(managerId)?.status).toBe('retired')
    expect(harness.board.topic(topicId)?.outcome).toBe('root-a builds the parser')
  })
})

describe('recoverable close', () => {
  it('finishes an interrupted decision from its saved outcome instead of appending a timeout', async () => {
    const { harness, manager, topicId } = await openParserTopic()
    harness.storage.failPutOnce('topics')
    await expect(
      harness.decide(manager, topicId, { holder: 'root-a', outcome: 'root-a builds the parser' }),
    ).rejects.toThrow('interrupted')
    // The decision is saved; only the topic/lease/message steps were interrupted.
    expect(harness.board.decisions()).toHaveLength(1)
    expect(harness.board.topic(topicId)?.status).toBe('open')

    harness.clock.advance(DEADLINE)
    await harness.coordinator.evaluate()
    expect(harness.board.topic(topicId)).toMatchObject({
      status: 'closed',
      reason: 'decision',
      outcome: 'root-a builds the parser',
    })
    const decisions = harness.board.decisions()
    expect(decisions).toHaveLength(1)
    expect(decisions[0]).toMatchObject({ reason: 'decision', outcome: 'root-a builds the parser' })
    expect(
      harness.board.messagesFor(topicId).filter((message) => message.kind === 'outcome'),
    ).toHaveLength(1)
    expect(harness.board.claim(WORKSPACE, 'parser')).toMatchObject({
      holder: 'root-a',
      state: 'held',
    })
  })

  it('recovers an interrupted decision after a Host restart instead of recording a timeout', async () => {
    const { harness, manager, topicId } = await openParserTopic()
    harness.storage.failPutOnce('topics')
    await expect(
      harness.decide(manager, topicId, { outcome: 'root-a builds the parser' }),
    ).rejects.toThrow('interrupted')

    const restarted = await harness.restart(START + DEADLINE)
    await restarted.coordinator.evaluate()
    expect(restarted.board.topic(topicId)).toMatchObject({
      status: 'closed',
      reason: 'decision',
      outcome: 'root-a builds the parser',
    })
    const decisions = restarted.board.decisions()
    expect(decisions).toHaveLength(1)
    expect(decisions[0]).toMatchObject({ reason: 'decision' })
    expect(restarted.board.decisions().filter((entry) => entry.reason === 'timeout')).toHaveLength(
      0,
    )
  })
})
