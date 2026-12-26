import { describe, expect, it } from 'vitest'
import { boardDomainName } from '../src/host/board.ts'
import { deliveryNoticeId, questionNoticeId } from '../src/host/notices.ts'
import type { Harness } from './host-harness.ts'
import {
  createHarness,
  FakeAgent,
  FakeStorageDomain,
  OTHER_WORKSPACE,
  START,
  WORKSPACE,
} from './host-harness.ts'

/**
 * The close races and recovery: one topic closes once under the workspace lock,
 * a deadline and a decision never both persist, a claim is never lost between
 * serialized escalations, a rotation cannot be overwritten by a stale manager
 * record, and an interrupted close finishes from its saved outcome.
 */

const MINUTE = 60_000
const DEADLINE = 30 * MINUTE

function textOf(message: { content: readonly unknown[] } | undefined): string {
  return (message?.content ?? [])
    .map((block) =>
      typeof block === 'object' && block !== null && 'text' in block
        ? String((block as { text: unknown }).text)
        : '',
    )
    .join('')
}

interface Opened {
  readonly harness: Harness
  readonly manager: FakeAgent
  readonly topicId: string
}

async function openParserTopic(): Promise<Opened> {
  const harness = await createHarness()
  const a = harness.root('root-a')
  harness.root('root-b', { status: 'running' })
  const outcome = await harness.escalate(a, 'Who builds the parser?', 'parser')
  if (outcome.coordinator === undefined || outcome.topicId === undefined) {
    throw new Error('the escalation did not open a topic')
  }
  const manager = harness.agents.get(outcome.coordinator)
  if (manager === undefined) throw new Error('the coordinator agent is not live')
  return { harness, manager, topicId: outcome.topicId }
}

interface DecisionTopic extends Opened {
  readonly a: FakeAgent
  readonly b: FakeAgent
}

/** Open one topic and consume the peer's transient opening notice. */
async function openDecisionTopic(options: {
  readonly asker: 'idle' | 'running'
  readonly peerAtDecision: 'idle' | 'running'
}): Promise<DecisionTopic> {
  const harness = await createHarness()
  const a = harness.root('root-a', { status: options.asker })
  const b = harness.root('root-b', { status: 'running' })
  const opened = await openDecisionTopicOn(harness, a, b)
  b.drainInbox()
  b.injections.length = 0
  b.followups.length = 0
  a.injections.length = 0
  a.followups.length = 0
  b.status = options.peerAtDecision
  return { ...opened, a, b }
}

async function openDecisionTopicOn(harness: Harness, a: FakeAgent, b: FakeAgent): Promise<Opened> {
  void b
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
    const a = harness.root('root-a', { status: 'running' })
    const b = harness.root('root-b', { status: 'running' })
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

  it('serializes publication with failure retirement and creates no replacement until needed', async () => {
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
    expect(current).toHaveLength(0)
    expect(harness.board.managerOf(managerId)?.status).toBe('retired')
    expect(harness.agents.created).toHaveLength(1)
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

  it('keeps the topic open on a failed outcome-message write and delivers once after restart', async () => {
    const { harness, manager, topicId } = await openParserTopic()
    harness.storage.failPutOnce('messages')
    await expect(
      harness.decide(manager, topicId, { holder: 'root-a', outcome: 'root-a builds the parser' }),
    ).rejects.toThrow('interrupted')
    // The decision is saved and the topic is still open, so recovery can finish it.
    expect(harness.board.decisions()).toHaveLength(1)
    expect(harness.board.topic(topicId)?.status).toBe('open')
    expect(
      harness.board.messagesFor(topicId).filter((message) => message.kind === 'outcome'),
    ).toHaveLength(0)
    harness.agents.live.delete('root-a')
    harness.agents.live.delete('root-b')

    const restarted = await harness.restart(START + 1000)
    await restarted.coordinator.evaluate()
    expect(restarted.board.topic(topicId)).toMatchObject({
      status: 'closed',
      reason: 'decision',
      outcome: 'root-a builds the parser',
    })
    expect(
      restarted.board.messagesFor(topicId).filter((message) => message.kind === 'outcome'),
    ).toHaveLength(1)

    // The asker joins after the recovery and receives exactly one outcome.
    const late = new FakeAgent('root-a')
    restarted.agents.add(late)
    await restarted.coordinator.adopt(late)
    expect(late.notices()).toHaveLength(1)
    expect(textOf(late.notices()[0])).toContain('root-a builds the parser')
    await restarted.coordinator.adopt(late)
    expect(late.notices()).toHaveLength(1)
  })

  it('orders a later decision after an earlier one even when the clock does not advance', async () => {
    const harness = await createHarness()
    const a = harness.root('root-a', { status: 'running' })
    const b = harness.root('root-b', { status: 'running' })
    const first = await harness.escalate(a, 'Who builds the parser?', 'parser')
    const second = await harness.escalate(b, 'Who reviews the parser?', 'parser')
    const manager = harness.agents.get(first.coordinator ?? '')
    if (manager === undefined) throw new Error('the coordinator agent is not live')

    harness.storage.failPutOnce('topics')
    await expect(
      harness.decide(manager, first.topicId ?? '', {
        holder: 'root-a',
        outcome: 'root-a builds the parser',
      }),
    ).rejects.toThrow('interrupted')
    const newer = await harness.decide(manager, second.topicId ?? '', {
      holder: 'root-b',
      outcome: 'root-b reviews the parser',
    })
    expect(newer.settled).toBe(true)
    expect(harness.board.claim(WORKSPACE, 'parser')).toMatchObject({
      holder: 'root-b',
      leasedAt: START + 1,
      state: 'held',
    })
    // Decision ordering uses logical time; manager activity stays on the wall clock.
    expect(harness.board.managerOf(manager.session.id)?.lastActivityAt).toBe(START)

    // Recovery finishes the older topic with its own outcome, not a new lease.
    await harness.coordinator.evaluate()
    expect(harness.board.topic(first.topicId ?? '')).toMatchObject({
      status: 'closed',
      reason: 'decision',
      outcome: 'root-a builds the parser',
    })
    expect(harness.board.claim(WORKSPACE, 'parser')).toMatchObject({
      holder: 'root-b',
      leasedAt: START + 1,
      state: 'held',
    })

    const reopened = await harness.restart(START + 2000)
    expect(reopened.board.claim(WORKSPACE, 'parser')).toMatchObject({
      holder: 'root-b',
      leasedAt: START + 1,
    })
  })

  it('keeps a holder recorded later when legacy decision and assignment times are equal', async () => {
    const { harness, manager, topicId } = await openParserTopic()
    await harness.board.putClaim({
      workspace: WORKSPACE,
      resource: 'parser',
      claims: [
        { root: 'root-a', at: START },
        { root: 'root-b', at: START },
      ],
      holder: 'root-b',
      leasedAt: START,
      state: 'held',
    })
    await harness.board.putDecision({
      id: 'decision-legacy-older',
      topicId,
      workspace: WORKSPACE,
      decidedBy: 'coordinator',
      reason: 'decision',
      coordinator: manager.session.id,
      holder: 'root-a',
      outcome: 'root-a should hold the parser',
      at: START,
    })

    await harness.coordinator.evaluate()
    expect(harness.board.topic(topicId)).toMatchObject({
      status: 'closed',
      outcome: 'root-a should hold the parser',
    })
    expect(harness.board.claim(WORKSPACE, 'parser')).toMatchObject({
      holder: 'root-b',
      leasedAt: START,
      state: 'held',
    })
  })
})

describe('recoverable escalation publication', () => {
  it('leaves no claim or generation change when the escalation record cannot be written', async () => {
    const harness = await createHarness()
    const a = harness.root('root-a')
    harness.root('root-b', { status: 'running' })
    harness.storage.failPutOnce('topics')
    await expect(harness.escalate(a, 'Who builds the parser?', 'parser')).rejects.toThrow(
      'interrupted',
    )
    // The topic is the first durable write: without it no lease or generation
    // member can be left behind.
    expect(harness.board.topics(WORKSPACE)).toHaveLength(0)
    expect(harness.board.claim(WORKSPACE, 'parser')).toBeUndefined()
    expect(harness.board.currentManager(WORKSPACE)?.roots ?? []).toEqual([])
  })

  it('finishes the claim, generation roots, and question after an interrupted publication', async () => {
    // Each write the escalation performs after its topic fails once in turn.
    for (const [table, occurrence] of [
      ['claims', 1],
      ['managers', 2],
      ['messages', 1],
    ] as const) {
      const harness = await createHarness()
      const a = harness.root('root-a')
      harness.root('root-b', { status: 'running' })
      harness.storage.failPutOnce(table, occurrence)
      await expect(harness.escalate(a, 'Who builds the parser?', 'parser')).rejects.toThrow(
        'interrupted',
      )
      const topic = harness.board
        .topics(WORKSPACE)
        .find((entry) => entry.status === 'open' && entry.resource === 'parser')
      if (topic === undefined) throw new Error(`the ${table} failure left no escalation record`)
      const manager = harness.board.currentManager(WORKSPACE)
      expect(manager).toBeDefined()
      expect(
        harness.board.messagesFor(topic.id).filter((message) => message.kind === 'question'),
      ).toHaveLength(0)

      // The timer completes the same topic, bound to its own durable record.
      await harness.coordinator.evaluate()
      expect(harness.board.claim(WORKSPACE, 'parser')?.claims.map((entry) => entry.root)).toEqual([
        'root-a',
      ])
      expect(harness.board.currentManager(WORKSPACE)?.roots).toEqual(
        expect.arrayContaining(['root-a', 'root-b']),
      )
      expect(
        harness.board.messagesFor(topic.id).filter((message) => message.kind === 'question'),
      ).toHaveLength(1)
      const coordinator = harness.agents.get(manager?.sessionId ?? '')
      expect(coordinator?.notices()).toHaveLength(1)
      expect(textOf(coordinator?.notices()[0])).toContain('Who builds the parser?')
      expect(textOf(coordinator?.notices()[0])).toContain(topic.id)
      expect(coordinator?.notices()[0]?.id).toBe(
        questionNoticeId(topic.id, manager?.sessionId ?? ''),
      )
      await harness.coordinator.evaluate()
      expect(coordinator?.notices()).toHaveLength(1)
      // Completion never rotates the generation that is doing the work.
      expect(harness.board.currentManager(WORKSPACE)?.sessionId).toBe(manager?.sessionId)
    }
  })

  it('recognizes an already accepted question with the legacy random notice ID', async () => {
    const { harness, manager, topicId } = await openParserTopic()
    const question = manager.notices()[0]
    if (question === undefined) throw new Error('the initial question was not delivered')
    manager.followups.length = 0
    manager.inbox.nextTurn.length = 0
    manager.session.append({ ...question, id: 'legacy-random-question-id' as typeof question.id })

    await harness.coordinator.evaluate()
    expect(manager.notices()).toHaveLength(0)
    expect(manager.inbox.nextStep).toHaveLength(0)
    expect(manager.inbox.nextTurn).toHaveLength(0)
    expect(harness.board.topic(topicId)?.status).toBe('open')
  })
})

describe('durable outcome delivery', () => {
  it('keeps a rejected follow-up pending and delivers it once after a restart', async () => {
    const { harness, manager, topicId } = await openParserTopic()
    const a = harness.agents.get('root-a')
    if (a === undefined) throw new Error('the asker is not live')
    a.followups.length = 0

    // The asker's Agent rejects the outcome; the record stays undelivered.
    a.followupFailure = 'the inbox write was rejected'
    const decision = await harness.decide(manager, topicId, {
      holder: 'root-a',
      outcome: 'root-a builds the parser',
    })
    expect(decision.settled).toBe(true)
    expect(a.notices()).toHaveLength(0)
    expect(harness.board.delivery(topicId, 'root-a')?.deliveredAt).toBeUndefined()

    // After the restart the asker's next turn accepts the outcome exactly once.
    a.followupFailure = undefined
    const restarted = await harness.restart(START + 1000)
    const late = new FakeAgent('root-a')
    restarted.agents.add(late)
    await restarted.coordinator.adopt(late)
    expect(late.notices()).toHaveLength(1)
    expect(textOf(late.notices()[0])).toContain('root-a builds the parser')
    expect(restarted.board.delivery(topicId, 'root-a')?.deliveredAt).toBeDefined()
    await restarted.coordinator.adopt(late)
    expect(late.notices()).toHaveLength(1)
  })

  it('delivers one outcome when two adoptions of the same Session race', async () => {
    const { harness, manager, topicId } = await openParserTopic()
    // The asker's Agent is away when the outcome is published.
    harness.agents.live.delete('root-a')
    await harness.decide(manager, topicId, { holder: 'root-a', outcome: 'root-a builds it' })

    const late = new FakeAgent('root-a')
    harness.agents.add(late)
    await Promise.all([harness.coordinator.adopt(late), harness.coordinator.adopt(late)])
    expect(late.notices()).toHaveLength(1)
    expect(textOf(late.notices()[0])).toContain('root-a builds it')
  })

  it('continues to the other recipients when one delivery marker write fails', async () => {
    const { harness, manager, topicId } = await openParserTopic()
    const a = harness.agents.get('root-a')
    const b = harness.agents.get('root-b')
    if (a === undefined || b === undefined) throw new Error('the participants are not live')
    b.drainInbox()
    a.followups.length = 0
    b.injections.length = 0
    b.followups.length = 0

    // The two pending markers are written before the sends; the first send's
    // deliveredAt marker (the third deliveries write) is the one that fails.
    harness.storage.failPutOnce('deliveries', 3)
    const decision = await harness.decide(manager, topicId, { outcome: 'settled for both' })
    expect(decision.settled).toBe(true)
    expect(a.notices()).toHaveLength(1)
    expect(b.notices()).toHaveLength(1)
    // The failed marker keeps one recipient pending; the other is marked.
    expect(harness.board.delivery(topicId, 'root-a')?.deliveredAt).toBeUndefined()
    expect(harness.board.delivery(topicId, 'root-b')?.deliveredAt).toBeDefined()

    // The retry finds the stable notice identity in the inbox queue and only
    // completes the marker, never sending the same outcome twice.
    await harness.coordinator.evaluate()
    expect(a.notices()).toHaveLength(1)
    expect(harness.board.delivery(topicId, 'root-a')?.deliveredAt).toBeDefined()
  })

  it('retries a pending delivery on the timer after a live recipient recovers', async () => {
    const { harness, manager, topicId } = await openParserTopic()
    const a = harness.agents.get('root-a')
    if (a === undefined) throw new Error('the asker is not live')

    // The live root rejects the one follow-up; two evaluations before recovery
    // must leave the durable delivery pending and send nothing.
    a.followupFailure = 'the inbox write was rejected'
    const decision = await harness.decide(manager, topicId, {
      holder: 'root-a',
      outcome: 'root-a builds the parser',
    })
    expect(decision.settled).toBe(true)
    expect(a.notices()).toHaveLength(0)
    await harness.coordinator.evaluate()
    await harness.coordinator.evaluate()
    expect(a.notices()).toHaveLength(0)
    expect(harness.board.delivery(topicId, 'root-a')?.deliveredAt).toBeUndefined()

    // The same live root accepts the follow-up after recovery; the timer
    // delivers the pending outcome exactly once.
    a.followupFailure = undefined
    await harness.coordinator.evaluate()
    expect(a.notices()).toHaveLength(1)
    expect(textOf(a.notices()[0])).toContain('root-a builds the parser')
    expect(harness.board.delivery(topicId, 'root-a')?.deliveredAt).toBeDefined()
    await harness.coordinator.evaluate()
    expect(a.notices()).toHaveLength(1)
  })

  it('keeps an idle peer outcome pending across evaluations and adoption, then injects once on resumption', async () => {
    const { harness, manager, topicId, a, b } = await openDecisionTopic({
      asker: 'idle',
      peerAtDecision: 'idle',
    })
    const decided = await harness.decide(manager, topicId, {
      holder: 'root-a',
      outcome: 'root-a builds the parser',
    })
    expect(decided.settled).toBe(true)
    // The idle asker is woken for its requested outcome.
    expect(a.followups).toHaveLength(1)
    expect(a.injections).toHaveLength(0)
    expect(textOf(a.followups[0])).toContain('root-a builds the parser')
    // The idle non-asker stays pending with no send or deliveredAt.
    expect(b.notices()).toHaveLength(0)
    expect(harness.board.delivery(topicId, 'root-b')?.deliveredAt).toBeUndefined()
    await harness.coordinator.evaluate()
    await harness.coordinator.evaluate()
    await harness.coordinator.adopt(b)
    expect(b.notices()).toHaveLength(0)
    expect(harness.board.delivery(topicId, 'root-b')?.deliveredAt).toBeUndefined()

    b.status = 'running'
    await harness.coordinator.evaluate()
    expect(b.injections).toHaveLength(1)
    expect(b.followups).toHaveLength(0)
    expect(b.injections[0]?.id).toBe(deliveryNoticeId(topicId, 'root-b'))
    expect(textOf(b.injections[0])).toContain('root-a builds the parser')
    expect(harness.board.delivery(topicId, 'root-b')?.deliveredAt).toBeDefined()
    await harness.coordinator.evaluate()
    await harness.coordinator.adopt(b)
    expect(b.notices()).toHaveLength(1)
  })

  it('keeps a rejected injected outcome pending and retryable without a wake', async () => {
    const { harness, manager, topicId, b } = await openDecisionTopic({
      asker: 'running',
      peerAtDecision: 'running',
    })
    b.injectFailure = 'the queue rejected the context'
    const decided = await harness.decide(manager, topicId, {
      holder: 'root-a',
      outcome: 'root-a builds the parser',
    })
    expect(decided.settled).toBe(true)
    expect(b.injections).toHaveLength(0)
    expect(b.followups).toHaveLength(0)
    expect(harness.board.delivery(topicId, 'root-b')?.deliveredAt).toBeUndefined()
    b.injectFailure = undefined
    await harness.coordinator.evaluate()
    expect(b.injections).toHaveLength(1)
    expect(b.followups).toHaveLength(0)
    expect(b.injections[0]?.id).toBe(deliveryNoticeId(topicId, 'root-b'))
    expect(harness.board.delivery(topicId, 'root-b')?.deliveredAt).toBeDefined()
  })

  for (const retry of ['evaluate', 'adopt'] as const) {
    it(`repairs a missing marker from the nextStep queue via ${retry} without resending`, async () => {
      const { harness, manager, topicId, b } = await openDecisionTopic({
        asker: 'running',
        peerAtDecision: 'running',
      })
      harness.storage.failPutOnce('deliveries', 4)
      const decided = await harness.decide(manager, topicId, {
        holder: 'root-a',
        outcome: 'root-a builds the parser',
      })
      expect(decided.settled).toBe(true)
      const noticeId = deliveryNoticeId(topicId, 'root-b')
      expect(harness.board.delivery(topicId, 'root-b')?.deliveredAt).toBeUndefined()
      expect(b.inbox.nextStep.map((message) => message.id)).toEqual([noticeId])
      expect(b.session.deriveMessages().map((message) => message.id)).not.toContain(noticeId)
      expect(b.injections).toHaveLength(1)
      expect(b.followups).toHaveLength(0)
      expect(harness.board.delivery(topicId, 'root-a')?.deliveredAt).toBeDefined()

      harness.clock.advance(60_000)
      if (retry === 'evaluate') await harness.coordinator.evaluate()
      else await harness.coordinator.adopt(b)
      expect(harness.board.delivery(topicId, 'root-b')?.deliveredAt).toBeDefined()
      expect(b.injections).toHaveLength(1)
      expect(b.followups).toHaveLength(0)
      expect(b.inbox.nextStep.filter((message) => message.id === noticeId)).toHaveLength(1)
      await harness.coordinator.evaluate()
      await harness.coordinator.adopt(b)
      expect(b.injections).toHaveLength(1)
      expect(b.inbox.nextStep).toHaveLength(1)
    })

    it(`repairs a missing marker from the nextTurn queue via ${retry} without resending`, async () => {
      const { harness, manager, topicId, a } = await openDecisionTopic({
        asker: 'idle',
        peerAtDecision: 'running',
      })
      harness.storage.failPutOnce('deliveries', 3)
      const decided = await harness.decide(manager, topicId, {
        holder: 'root-a',
        outcome: 'root-a builds the parser',
      })
      expect(decided.settled).toBe(true)
      const noticeId = deliveryNoticeId(topicId, 'root-a')
      expect(harness.board.delivery(topicId, 'root-a')?.deliveredAt).toBeUndefined()
      expect(a.inbox.nextTurn.map((message) => message.id)).toEqual([noticeId])
      expect(a.session.deriveMessages().map((message) => message.id)).not.toContain(noticeId)
      expect(a.followups).toHaveLength(1)
      expect(a.injections).toHaveLength(0)

      harness.clock.advance(60_000)
      if (retry === 'evaluate') await harness.coordinator.evaluate()
      else await harness.coordinator.adopt(a)
      expect(harness.board.delivery(topicId, 'root-a')?.deliveredAt).toBeDefined()
      expect(a.followups).toHaveLength(1)
      expect(a.injections).toHaveLength(0)
      expect(a.inbox.nextTurn.filter((message) => message.id === noticeId)).toHaveLength(1)
      await harness.coordinator.evaluate()
      await harness.coordinator.adopt(a)
      expect(a.followups).toHaveLength(1)
      expect(a.inbox.nextTurn).toHaveLength(1)
    })
  }

  it('repairs a missing marker from Session history after the queue drains', async () => {
    const { harness, manager, topicId, b } = await openDecisionTopic({
      asker: 'running',
      peerAtDecision: 'running',
    })
    harness.storage.failPutOnce('deliveries', 4)
    await harness.decide(manager, topicId, {
      holder: 'root-a',
      outcome: 'root-a builds the parser',
    })
    const noticeId = deliveryNoticeId(topicId, 'root-b')
    expect(b.inbox.nextStep.map((message) => message.id)).toEqual([noticeId])
    b.drainInbox()
    expect(b.inbox.nextStep).toHaveLength(0)
    expect(b.session.deriveMessages().map((message) => message.id)).toContain(noticeId)
    await harness.coordinator.evaluate()
    expect(harness.board.delivery(topicId, 'root-b')?.deliveredAt).toBeDefined()
    expect(b.injections).toHaveLength(1)
    expect(b.followups).toHaveLength(0)
    expect(b.session.deriveMessages().filter((message) => message.id === noticeId)).toHaveLength(1)
    await harness.coordinator.adopt(b)
    expect(b.injections).toHaveLength(1)
  })

  it('keeps a persisted historical topic pending for an idle peer across restart', async () => {
    const storage = new FakeStorageDomain()
    const topicId = 'topic-legacy'
    const outcome = 'root-a builds the legacy parser'
    storage.seed(boardDomainName('test-host'), {
      owner: 'test-host',
      managers: [
        {
          sessionId: 'coordinator-old',
          workspace: WORKSPACE,
          number: 1,
          status: 'current',
          roots: ['root-a', 'root-b'],
          generation: 1,
          openedAt: START,
          lastActivityAt: START,
          failures: 0,
          rotationPending: false,
        },
      ],
      topics: [
        {
          id: topicId,
          workspace: WORKSPACE,
          asker: 'root-a',
          question: 'Who builds the legacy parser?',
          participants: ['root-a', 'root-b'],
          openedAt: START,
          status: 'closed',
          reason: 'decision',
          outcome,
          holder: 'root-a',
          decidedBy: 'coordinator-old',
          closedAt: START,
        },
      ],
      decisions: [
        {
          id: 'decision-legacy',
          topicId,
          workspace: WORKSPACE,
          decidedBy: 'coordinator',
          reason: 'decision',
          coordinator: 'coordinator-old',
          holder: 'root-a',
          outcome,
          at: START,
        },
      ],
      deliveries: [
        { topicId, sessionId: 'root-a', workspace: WORKSPACE, at: START },
        { topicId, sessionId: 'root-b', workspace: WORKSPACE, at: START },
      ],
    })
    const harness = await createHarness({ storage })
    const a = harness.root('root-a')
    const b = harness.root('root-b')
    await harness.coordinator.adopt(a)
    expect(a.followups).toHaveLength(1)
    expect(textOf(a.followups[0])).toContain(outcome)
    expect(harness.board.delivery(topicId, 'root-a')?.deliveredAt).toBeDefined()
    await harness.coordinator.adopt(b)
    await harness.coordinator.evaluate()
    await harness.coordinator.adopt(b)
    expect(b.notices()).toHaveLength(0)
    expect(harness.board.delivery(topicId, 'root-b')?.deliveredAt).toBeUndefined()
    expect(harness.board.topic(topicId)).toMatchObject({
      participants: ['root-a', 'root-b'],
      status: 'closed',
      outcome,
    })

    const restarted = await harness.restart()
    expect(restarted.board.topic(topicId)?.participants).toEqual(['root-a', 'root-b'])
    expect(restarted.board.delivery(topicId, 'root-b')?.deliveredAt).toBeUndefined()
    const resumed = restarted.root('root-b', { status: 'running' })
    await restarted.coordinator.evaluate()
    expect(resumed.injections).toHaveLength(1)
    expect(resumed.injections[0]?.id).toBe(deliveryNoticeId(topicId, 'root-b'))
    expect(textOf(resumed.injections[0])).toContain(outcome)
    expect(restarted.board.delivery(topicId, 'root-b')?.deliveredAt).toBeDefined()
    await restarted.coordinator.evaluate()
    expect(resumed.injections).toHaveLength(1)
  })

  it('resolves the live recipient by Session ID under the delivery lock after agent replacement', async () => {
    const harness = await createHarness()
    const a = harness.root('root-a', { status: 'running' })
    const b = harness.root('root-b', { status: 'running' })
    const first = await harness.escalate(a, 'First question', 'parser')
    const second = await harness.escalate(a, 'Second question', 'build')
    const manager = harness.agents.get(first.coordinator ?? '')
    if (manager === undefined) throw new Error('the coordinator agent is not live')
    b.drainInbox()
    b.injections.length = 0
    b.followups.length = 0
    b.status = 'idle'

    const topic1 = first.topicId ?? ''
    const topic2 = second.topicId ?? ''
    await harness.decide(manager, topic1, { outcome: 'first settled' })
    await harness.decide(manager, topic2, { outcome: 'second settled' })
    expect(harness.board.delivery(topic1, 'root-b')?.deliveredAt).toBeUndefined()
    expect(harness.board.delivery(topic2, 'root-b')?.deliveredAt).toBeUndefined()

    b.status = 'running'
    const gate = harness.storage.pausePutOnce('deliveries')
    const adoption = harness.coordinator.adopt(b)
    await gate.reached
    const replacement = new FakeAgent('root-b', 'idle')
    harness.agents.add(replacement)
    gate.release()
    await adoption

    expect(b.injections).toHaveLength(1)
    expect(replacement.notices()).toHaveLength(0)
    expect(harness.board.delivery(topic1, 'root-b')?.deliveredAt).toBeDefined()
    expect(harness.board.delivery(topic2, 'root-b')?.deliveredAt).toBeUndefined()

    replacement.status = 'running'
    await harness.coordinator.evaluate()
    expect(replacement.injections).toHaveLength(1)
    expect(replacement.followups).toHaveLength(0)
    expect(textOf(replacement.injections[0])).toContain('second settled')
    expect(harness.board.delivery(topic2, 'root-b')?.deliveredAt).toBeDefined()
    expect(b.injections).toHaveLength(1)
  })

  for (const mode of ['before-evaluate', 'during-publication'] as const) {
    it(`repairs an interrupted prior publication before a moved manager closes its topics (${mode})`, async () => {
      const harness = await createHarness()
      const a = harness.root('root-a', { status: 'running' })
      const b = harness.root('root-b', { status: 'running' })
      harness.storage.failPutOnce('claims')
      await expect(harness.escalate(a, 'Who builds the parser?', 'parser')).rejects.toThrow(
        'interrupted',
      )
      const interrupted = harness.board
        .topics(WORKSPACE)
        .find((entry) => entry.question === 'Who builds the parser?')
      if (interrupted === undefined) throw new Error('the interrupted topic was not recorded')
      expect(interrupted.status).toBe('open')
      expect(harness.board.claim(WORKSPACE, 'parser')).toBeUndefined()
      expect(
        harness.board.messagesFor(interrupted.id).filter((message) => message.kind === 'question'),
      ).toHaveLength(0)
      const managerId = harness.board.currentManager(WORKSPACE)?.sessionId ?? ''
      expect(managerId).not.toBe('')

      let second: Awaited<ReturnType<typeof harness.escalate>>
      if (mode === 'before-evaluate') {
        harness.workingDirectory.set(managerId, OTHER_WORKSPACE)
        second = await harness.escalate(b, 'Who reviews the build?', 'build')
      } else {
        const gate = harness.storage.pausePutOnce('topics')
        const pending = harness.escalate(b, 'Who reviews the build?', 'build')
        await gate.reached
        harness.workingDirectory.set(managerId, OTHER_WORKSPACE)
        gate.release()
        second = await pending
      }
      expect(second.kind).toBe('escalated')
      expect(second.coordinator).not.toBe(managerId)
      expect(harness.board.managerOf(managerId)?.status).toBe('retired')
      expect(harness.board.topic(interrupted.id)).toMatchObject({
        status: 'closed',
        reason: 'unavailable',
      })
      expect(harness.board.claim(WORKSPACE, 'parser')?.claims.map((entry) => entry.root)).toEqual([
        'root-a',
      ])
      expect(
        harness.board.messagesFor(interrupted.id).filter((message) => message.kind === 'question'),
      ).toHaveLength(1)
      expect(harness.board.messagesFor(interrupted.id).map((message) => message.kind)).toEqual([
        'question',
        'outcome',
      ])
      expect(
        harness.board.decisions().filter((entry) => entry.topicId === interrupted.id),
      ).toHaveLength(1)

      const restarted = await harness.restart(START + 1000)
      expect(restarted.board.claim(WORKSPACE, 'parser')?.claims.map((entry) => entry.root)).toEqual(
        ['root-a'],
      )
      expect(
        restarted.board
          .messagesFor(interrupted.id)
          .filter((message) => message.kind === 'question'),
      ).toHaveLength(1)
      expect(restarted.board.topic(interrupted.id)).toMatchObject({
        status: 'closed',
        reason: 'unavailable',
      })
      await restarted.coordinator.evaluate()
      expect(
        restarted.board
          .messagesFor(interrupted.id)
          .filter((message) => message.kind === 'question'),
      ).toHaveLength(1)
      expect(
        restarted.board.decisions().filter((entry) => entry.topicId === interrupted.id),
      ).toHaveLength(1)
      expect(restarted.board.claim(WORKSPACE, 'parser')?.claims.map((entry) => entry.root)).toEqual(
        ['root-a'],
      )
    })
  }
})
