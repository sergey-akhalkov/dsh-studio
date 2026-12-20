import { describe, expect, it } from 'vitest'
import { coordinatorToolDefinition } from '../src/host/index.ts'
import { AUTHORITY_LINE } from '../src/host/lifecycle.ts'
import { deliveryNoticeId } from '../src/host/notices.ts'
import {
  createHarness,
  type FakeAgent,
  type Harness,
  OTHER_WORKSPACE,
  START,
  WORKSPACE,
} from './host-harness.ts'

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
  harness.root('root-b', { status: 'running' })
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

function texts(messages: readonly { content: readonly unknown[] }[]): string[] {
  return messages.map((message) => textOf(message))
}

function managerAgent(harness: Harness, managerId: string): FakeAgent {
  const agent = harness.agents.get(managerId)
  if (agent === undefined) throw new Error('the coordinator agent is not live')
  return agent
}

function clearNotices(agent: FakeAgent): void {
  agent.injections.length = 0
  agent.followups.length = 0
  agent.drainInbox()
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
    const a = harness.root('root-a', { status: 'running' })
    const b = harness.root('root-b', { status: 'running' })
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
    const a = harness.root('root-a', { status: 'running' })
    const b = harness.root('root-b', { status: 'running' })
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
    const a = harness.root('root-a', { status: 'running' })
    const b = harness.root('root-b', { status: 'running' })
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
    harness.root('root-b', { status: 'running' })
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

describe('role-based fallback delivery', () => {
  for (const mode of ['timeout', 'unavailable', 'failure'] as const) {
    it(`keeps an idle peer outcome pending for ${mode} and injects it once on resumption`, async () => {
      const harness = await createHarness()
      const a = harness.root('root-a')
      const b = harness.root('root-b', { status: 'running' })
      const opened = await harness.escalate(a, 'Who builds the parser?', 'parser')
      const managerId = opened.coordinator ?? ''
      const topicId = opened.topicId ?? ''
      clearNotices(b)
      a.followups.length = 0
      a.injections.length = 0
      b.status = 'idle'

      if (mode === 'timeout') {
        harness.clock.advance(DEADLINE)
        await harness.coordinator.evaluate()
      } else if (mode === 'unavailable') {
        await harness.coordinator.managerUnavailable(managerId)
      } else {
        await harness.coordinator.recordTurnResult(managerId, true)
      }

      expect(harness.board.topic(topicId)).toMatchObject({
        status: 'closed',
        reason: mode,
        decidedBy: 'fallback',
      })
      // The idle asker is woken for its requested outcome.
      expect(a.followups).toHaveLength(1)
      expect(a.injections).toHaveLength(0)
      expect(textOf(a.followups[0])).toContain('settled by fallback')
      // The idle peer gets neither method and no deliveredAt.
      expect(b.injections).toHaveLength(0)
      expect(b.followups).toHaveLength(0)
      expect(b.notices()).toHaveLength(0)
      expect(harness.board.delivery(topicId, 'root-b')?.deliveredAt).toBeUndefined()
      await harness.coordinator.evaluate()
      await harness.coordinator.adopt(b)
      expect(b.notices()).toHaveLength(0)
      expect(harness.board.delivery(topicId, 'root-b')?.deliveredAt).toBeUndefined()

      b.status = 'running'
      await harness.coordinator.evaluate()
      expect(b.injections).toHaveLength(1)
      expect(b.followups).toHaveLength(0)
      expect(b.injections[0]?.id).toBe(deliveryNoticeId(topicId, 'root-b'))
      expect(textOf(b.injections[0])).toContain('settled by fallback')
      expect(harness.board.delivery(topicId, 'root-b')?.deliveredAt).toBeDefined()
      await harness.coordinator.evaluate()
      await harness.coordinator.adopt(b)
      expect(b.notices()).toHaveLength(1)
      expect(harness.board.decisions().filter((entry) => entry.topicId === topicId)).toHaveLength(1)
    })
  }

  it('injects only the fallback outcome into a running peer and follows up the idle asker', async () => {
    const harness = await createHarness()
    const a = harness.root('root-a')
    harness.root('root-b', { status: 'running' })
    const opened = await harness.escalate(a, 'Who builds the parser?', 'parser')
    const managerId = opened.coordinator ?? ''
    await harness.coordinator.managerUnavailable(managerId)
    const b = harness.agents.get('root-b')
    expect(b).toBeDefined()
    expect(b?.injections).toHaveLength(2) // opening notice, then the fallback outcome
    expect(b?.followups).toHaveLength(0)
    expect(textOf(b?.injections.at(-1))).toContain('settled by fallback')
    expect(textOf(b?.injections.at(-1))).toContain('unavailable')
    expect(textOf(b?.injections.at(-1))).not.toContain('opened for')
    expect(a.followups).toHaveLength(1)
    expect(a.injections).toHaveLength(0)
    expect(textOf(a.followups[0])).toContain('settled by fallback')
  })

  for (const mode of ['idle', 'running'] as const) {
    it(`settles the new topic once as failure when the ${mode} coordinator rejects its question`, async () => {
      const harness = await createHarness()
      const a = harness.root('root-a', { status: 'running' })
      const b = harness.root('root-b', { status: 'running' })
      const first = await harness.escalate(a, 'First question', 'parser')
      expect(first.kind).toBe('escalated')
      const managerId = first.coordinator ?? ''
      const manager = managerAgent(harness, managerId)
      const firstDecision = await harness.decide(manager, first.topicId ?? '', {
        outcome: 'first settled',
      })
      expect(firstDecision.settled).toBe(true)
      clearNotices(a)
      clearNotices(b)
      clearNotices(manager)
      manager.status = mode
      if (mode === 'idle') {
        manager.followupFailure = 'the follow-up was rejected'
        manager.injectFailure = 'inject must not be attempted'
      } else {
        manager.injectFailure = 'the injection was rejected'
        manager.followupFailure = 'follow-up must not be attempted'
      }
      a.status = 'idle'
      b.status = 'running'

      const second = await harness.escalate(a, 'Second question', 'build')
      expect(second.kind).toBe('unavailable')
      expect(second.coordinator).toBeUndefined()
      expect(second.topicId).toBeDefined()
      const topicId = second.topicId ?? ''
      expect(second.text).toContain('unavailable')
      expect(second.text).toContain(topicId)
      expect(second.text).not.toContain('escalated')
      expect(second.text).not.toContain(managerId)
      expect(manager.injections).toHaveLength(0)
      expect(manager.followups).toHaveLength(0)
      expect(harness.board.topic(topicId)).toMatchObject({
        status: 'closed',
        reason: 'failure',
        decidedBy: 'fallback',
      })
      expect(harness.board.decisions().filter((entry) => entry.topicId === topicId)).toMatchObject([
        { reason: 'failure', decidedBy: 'fallback' },
      ])
      // No opening notice; only the injected fallback outcome reaches the running peer.
      expect(b.followups).toHaveLength(0)
      expect(b.injections).toHaveLength(1)
      expect(textOf(b.injections[0])).toContain('settled by fallback')
      expect(textOf(b.injections[0])).toContain('could not answer')
      expect(textOf(b.injections[0])).not.toContain('opened for')
      // The idle asker receives its requested outcome by follow-up.
      expect(a.injections).toHaveLength(0)
      expect(a.followups).toHaveLength(1)
      expect(textOf(a.followups[0])).toContain('settled by fallback')

      await harness.coordinator.evaluate()
      expect(harness.board.decisions().filter((entry) => entry.topicId === topicId)).toHaveLength(1)
      expect(harness.board.topic(topicId)?.reason).toBe('failure')
      expect(b.injections).toHaveLength(1)
      expect(a.followups).toHaveLength(1)
    })
  }

  it('exposes only text reporting unavailability and the topic ID on rejected question delivery', async () => {
    const harness = await createHarness()
    const a = harness.root('root-a', { status: 'running' })
    harness.root('root-b', { status: 'running' })
    const first = await harness.escalate(a, 'First question', 'parser')
    const manager = managerAgent(harness, first.coordinator ?? '')
    await harness.decide(manager, first.topicId ?? '', { outcome: 'first settled' })
    manager.status = 'running'
    manager.injectFailure = 'rejected'
    const tool = coordinatorToolDefinition(harness.coordinator)
    const result = (await tool.execute(
      { action: 'escalate', question: 'Second question', resource: 'build' },
      { agent: a, signal: new AbortController().signal },
    )) as { text: string }
    expect(Object.keys(result)).toEqual(['text'])
    expect(result.text).toContain('unavailable')
    expect(result.text).not.toContain('escalated')
    const topic = harness.board
      .topics(WORKSPACE)
      .find((entry) => entry.question === 'Second question')
    expect(topic).toMatchObject({ status: 'closed', reason: 'failure' })
    expect(result.text).toContain(topic?.id ?? '')
    expect(result.text).not.toContain(manager.session.id)
  })
})

describe('moved coordinator successor failure', () => {
  function prepareMovedScenario() {
    return createHarness().then(async (harness) => {
      const a = harness.root('root-a')
      const b = harness.root('root-b', { status: 'running' })
      const first = await harness.escalate(a, 'First question', 'parser')
      if (first.kind !== 'escalated' || first.coordinator === undefined) {
        throw new Error('the first escalation did not open a topic')
      }
      const managerId = first.coordinator
      const manager = managerAgent(harness, managerId)
      clearNotices(a)
      clearNotices(b)
      clearNotices(manager)
      return { harness, a, b, manager, managerId, first }
    })
  }

  function assertMovedFailure(
    scenario: Awaited<ReturnType<typeof prepareMovedScenario>>,
    second: { kind: string; text: string; topicId?: string; coordinator?: string },
    topicId: string,
  ): void {
    const { harness, a, b, manager, managerId, first } = scenario
    expect(second.kind).toBe('unavailable')
    expect(second.coordinator).toBeUndefined()
    expect(second.topicId).toBe(topicId)
    expect(second.text).toContain('unavailable')
    expect(second.text).toContain(topicId)
    expect(second.text).not.toContain('escalated')
    expect(second.text).not.toContain(managerId)
    expect(manager.injections).toHaveLength(0)
    expect(manager.followups).toHaveLength(0)
    expect(harness.board.managerOf(managerId)?.status).toBe('retired')
    expect(harness.board.currentManager(WORKSPACE)).toBeUndefined()
    expect(harness.agents.created).toHaveLength(1)
    expect(harness.board.topic(first.topicId ?? '')).toMatchObject({
      status: 'closed',
      reason: 'unavailable',
    })
    const secondTopics = harness.board.topics(WORKSPACE).filter((entry) => entry.id === topicId)
    expect(secondTopics).toHaveLength(1)
    expect(secondTopics[0]).toMatchObject({
      id: topicId,
      question: 'Second question',
      participants: ['root-a', 'root-b'],
      status: 'closed',
      reason: 'unavailable',
    })
    expect(harness.board.topics(WORKSPACE)).toHaveLength(2)
    expect(harness.board.decisions().filter((entry) => entry.topicId === topicId)).toMatchObject([
      { reason: 'unavailable', decidedBy: 'fallback' },
    ])
    expect(harness.board.claim(WORKSPACE, 'build')?.claims.map((entry) => entry.root)).toEqual([
      'root-a',
    ])
    // Role-based outcome delivery: running peer gets only injected fallback outcomes.
    expect(b.followups).toHaveLength(0)
    expect(b.injections).toHaveLength(2)
    for (const text of texts(b.injections)) {
      expect(text).toContain('settled by fallback')
      expect(text).not.toContain('opened for')
    }
    // Idle asker receives follow-up outcomes for both closed topics.
    expect(a.injections).toHaveLength(0)
    expect(a.followups).toHaveLength(2)
    expect(texts(a.followups).some((text) => text.includes(topicId))).toBe(true)
  }

  it('settles the new topic unavailable when the manager moved before reuse and successor creation fails', async () => {
    const scenario = await prepareMovedScenario()
    const { harness, a, managerId } = scenario
    harness.workingDirectory.set(managerId, OTHER_WORKSPACE)
    harness.agents.createFailure = 'no successor available'
    const second = await harness.escalate(a, 'Second question', 'build')
    if (second.topicId === undefined) throw new Error('the new topic was not recorded')
    assertMovedFailure(scenario, second, second.topicId)
  })

  it('settles the new topic unavailable when the manager moves during publication and successor creation fails', async () => {
    const scenario = await prepareMovedScenario()
    const { harness, a, managerId } = scenario
    const gate = harness.storage.pausePutOnce('topics')
    const pending = harness.escalate(a, 'Second question', 'build')
    await gate.reached
    harness.workingDirectory.set(managerId, OTHER_WORKSPACE)
    harness.agents.createFailure = 'no successor available'
    gate.release()
    const second = await pending
    if (second.topicId === undefined) throw new Error('the new topic was not recorded')
    assertMovedFailure(scenario, second, second.topicId)
  })
})

describe('moved manager precedence before the next evaluation', () => {
  for (const offset of [0, MINUTE]) {
    for (const successorFails of [false, true]) {
      it(`completes saved decisions, times out overdue topics and closes the rest unavailable (${offset === 0 ? 'at' : 'past'} deadline, ${successorFails ? 'failed' : 'successful'} successor)`, async () => {
        const harness = await createHarness()
        const a = harness.root('root-a')
        const b = harness.root('root-b', { status: 'running' })

        const first = await harness.escalate(a, 'First question', 'parser')
        expect(first.kind).toBe('escalated')
        const managerId = first.coordinator ?? ''
        const manager = managerAgent(harness, managerId)
        const firstTopicId = first.topicId ?? ''
        harness.storage.failPutOnce('messages')
        await expect(
          harness.decide(manager, firstTopicId, {
            holder: 'root-a',
            outcome: 'saved decision',
          }),
        ).rejects.toThrow('interrupted')
        expect(harness.board.topic(firstTopicId)?.status).toBe('open')
        const saved = harness.board.decisionFor(firstTopicId)
        expect(saved).toMatchObject({ outcome: 'saved decision', decidedBy: 'coordinator' })

        harness.clock.advance(5 * MINUTE)
        const second = await harness.escalate(a, 'Second question', 'build')
        expect(second.kind).toBe('escalated')
        const secondTopicId = second.topicId ?? ''
        harness.clock.advance(5 * MINUTE)
        const third = await harness.escalate(a, 'Third question', 'tests')
        expect(third.kind).toBe('escalated')
        const thirdTopicId = third.topicId ?? ''

        // Advance to the second topic's deadline, or one minute past it while the
        // third topic is still inside its own deadline.
        harness.clock.advance(DEADLINE - 5 * MINUTE + offset)

        clearNotices(manager)
        clearNotices(b)
        clearNotices(a)
        a.status = 'idle'
        b.status = 'running'
        harness.workingDirectory.set(managerId, OTHER_WORKSPACE)
        if (successorFails) harness.agents.createFailure = 'no successor available'

        const fourth = await harness.escalate(a, 'New question', 'release')
        expect(manager.injections).toHaveLength(0)
        expect(manager.followups).toHaveLength(0)
        expect(harness.board.managerOf(managerId)?.status).toBe('retired')

        // The saved decision wins even though its deadline has passed.
        expect(harness.board.decisionFor(firstTopicId)).toEqual(saved)
        expect(harness.board.topic(firstTopicId)).toMatchObject({
          status: 'closed',
          reason: 'decision',
          outcome: 'saved decision',
        })
        expect(
          harness.board.decisions().filter((entry) => entry.topicId === firstTopicId),
        ).toHaveLength(1)
        // The other older topic times out; the younger prior topic is unavailable.
        expect(harness.board.topic(secondTopicId)).toMatchObject({
          status: 'closed',
          reason: 'timeout',
          decidedBy: 'fallback',
        })
        expect(harness.board.topic(thirdTopicId)).toMatchObject({
          status: 'closed',
          reason: 'unavailable',
          decidedBy: 'fallback',
        })
        expect(
          harness.board.decisions().filter((entry) => entry.topicId === secondTopicId),
        ).toMatchObject([{ reason: 'timeout', decidedBy: 'fallback' }])
        expect(
          harness.board.decisions().filter((entry) => entry.topicId === thirdTopicId),
        ).toMatchObject([{ reason: 'unavailable', decidedBy: 'fallback' }])

        const fourthTopics = harness.board
          .topics(WORKSPACE)
          .filter((entry) => entry.id === fourth.topicId)
        expect(fourthTopics).toHaveLength(1)
        expect(
          harness.board.topics(WORKSPACE).filter((entry) => entry.question === 'New question'),
        ).toHaveLength(1)
        expect(
          harness.board.claim(WORKSPACE, 'release')?.claims.map((entry) => entry.root),
        ).toEqual(['root-a'])
        if (!successorFails) {
          expect(fourth.kind).toBe('escalated')
          expect(fourth.coordinator).toBeDefined()
          expect(fourth.coordinator).not.toBe(managerId)
          expect(fourth.coordinator).toBe(harness.board.currentManager(WORKSPACE)?.sessionId)
          expect(harness.board.currentManager(WORKSPACE)?.number).toBe(2)
          expect(harness.board.currentManager(WORKSPACE)?.roots).toEqual(
            expect.arrayContaining(['root-a', 'root-b']),
          )
          expect(fourthTopics[0]).toMatchObject({
            status: 'open',
            question: 'New question',
            participants: ['root-a', 'root-b'],
            resource: 'release',
          })
          const successor = managerAgent(harness, fourth.coordinator ?? '')
          expect(textOf(successor.followups.at(-1))).toContain('New question')
          expect(textOf(successor.followups.at(-1))).toContain(fourth.topicId ?? '')
          // The running peer receives the new opening notice, not the asker.
          expect(
            texts(b.injections).some(
              (text) => text.includes(fourth.topicId ?? '') && text.includes('opened for release'),
            ),
          ).toBe(true)
          expect(a.followups).toHaveLength(3)
        } else {
          expect(fourth.kind).toBe('unavailable')
          expect(fourth.coordinator).toBeUndefined()
          expect(fourth.topicId).toBeDefined()
          expect(fourth.text).toContain('unavailable')
          expect(fourth.text).toContain(fourth.topicId ?? '')
          expect(fourth.text).not.toContain(managerId)
          expect(fourth.text).not.toContain('escalated')
          expect(harness.board.currentManager(WORKSPACE)).toBeUndefined()
          expect(fourthTopics[0]).toMatchObject({
            status: 'closed',
            reason: 'unavailable',
            question: 'New question',
            participants: ['root-a', 'root-b'],
          })
          expect(
            harness.board.decisions().filter((entry) => entry.topicId === fourth.topicId),
          ).toMatchObject([{ reason: 'unavailable', decidedBy: 'fallback' }])
          // No opening notice for the new topic, only its injected fallback outcome.
          expect(texts(b.injections).some((text) => text.includes('opened for release'))).toBe(
            false,
          )
          expect(
            texts(b.injections).some(
              (text) => text.includes(fourth.topicId ?? '') && text.includes('settled by fallback'),
            ),
          ).toBe(true)
          expect(a.followups).toHaveLength(4)
        }
        // Role-based delivery: running peer injects only; idle asker follows up only.
        expect(b.followups).toHaveLength(0)
        expect(a.injections).toHaveLength(0)
        for (const topicId of [firstTopicId, secondTopicId, thirdTopicId]) {
          expect(harness.board.delivery(topicId, 'root-a')?.deliveredAt).toBeDefined()
          expect(harness.board.delivery(topicId, 'root-b')?.deliveredAt).toBeDefined()
        }
        const askerCount = a.followups.length
        const peerCount = b.injections.length
        await harness.coordinator.evaluate()
        await harness.coordinator.evaluate()
        expect(a.followups).toHaveLength(askerCount)
        expect(b.injections).toHaveLength(peerCount)
        for (const topicId of [firstTopicId, secondTopicId, thirdTopicId]) {
          expect(
            harness.board.decisions().filter((entry) => entry.topicId === topicId),
          ).toHaveLength(1)
        }
        if (successorFails) {
          expect(
            harness.board.decisions().filter((entry) => entry.topicId === fourth.topicId),
          ).toHaveLength(1)
        } else {
          expect(harness.board.topic(fourth.topicId ?? '')?.status).toBe('open')
          expect(
            harness.board.decisions().filter((entry) => entry.topicId === fourth.topicId),
          ).toHaveLength(0)
        }
      })
    }
  }
})

describe('escalation result and stale topic guards', () => {
  it('does not leak a fallback outcome or holder through an unavailable escalation result', async () => {
    const harness = await createHarness()
    const a = harness.root('root-a', { status: 'running' })
    const b = harness.root('root-b', { status: 'running' })
    const first = await harness.escalate(b, 'Who holds the parser?', 'parser')
    const manager = managerAgent(harness, first.coordinator ?? '')
    const decided = await harness.decide(manager, first.topicId ?? '', {
      holder: 'root-b',
      outcome: 'root-b holds parser',
    })
    expect(decided.settled).toBe(true)
    clearNotices(a)
    clearNotices(b)
    clearNotices(manager)
    manager.status = 'idle'
    manager.followupFailure = 'the question was rejected'

    const gate = harness.storage.pausePutOnce('topics')
    const tool = coordinatorToolDefinition(harness.coordinator)
    const pending = tool.execute(
      { action: 'escalate', question: 'Who keeps the parser?', resource: 'parser' },
      { agent: a, signal: new AbortController().signal },
    ) as Promise<{ text: string }>
    await gate.reached
    harness.workingDirectory.set('root-a', OTHER_WORKSPACE)
    gate.release()
    const result = await pending

    expect(Object.keys(result)).toEqual(['text'])
    expect(result.text).toContain('unavailable')
    expect(result.text).not.toContain('root-b')
    expect(result.text).not.toContain('parser')
    expect(result.text).not.toContain('keeps parser')
    const topic = harness.board
      .topics(WORKSPACE)
      .find((entry) => entry.question === 'Who keeps the parser?')
    expect(topic).toBeDefined()
    expect(result.text).toContain(topic?.id ?? '')
    expect(topic).toMatchObject({
      status: 'closed',
      reason: 'failure',
      holder: 'root-b',
    })
    expect(topic?.outcome).toContain('root-b keeps parser')
    // The moved asker receives neither the tool-result leak nor an outcome wake.
    expect(a.injections).toHaveLength(0)
    expect(a.followups).toHaveLength(0)
    expect(harness.board.delivery(topic?.id ?? '', 'root-a')?.deliveredAt).toBeUndefined()
    // The running peer still receives the fallback outcome through delivery only.
    expect(b.followups).toHaveLength(0)
    expect(b.injections).toHaveLength(1)
    expect(textOf(b.injections[0])).toContain('root-b keeps parser')
  })

  it('refuses to route an expired question to a successor and closes it once as timeout', async () => {
    const harness = await createHarness()
    const a = harness.root('root-a')
    const b = harness.root('root-b', { status: 'running' })
    const first = await harness.escalate(a, 'First question', 'parser')
    const managerId = first.coordinator ?? ''
    const manager = managerAgent(harness, managerId)
    const firstDecision = await harness.decide(manager, first.topicId ?? '', {
      outcome: 'first settled',
    })
    expect(firstDecision.settled).toBe(true)
    clearNotices(a)
    clearNotices(b)
    clearNotices(manager)

    const gate = harness.storage.pausePutOnce('messages')
    const pending = harness.escalate(a, 'Second question', 'build')
    await gate.reached
    harness.workingDirectory.set(managerId, OTHER_WORKSPACE)
    harness.clock.advance(DEADLINE)
    const evaluation = harness.coordinator.evaluate()
    gate.release()
    const [second] = await Promise.all([pending, evaluation])

    expect(second.kind).toBe('unavailable')
    expect(second.coordinator).toBeUndefined()
    expect(second.topicId).toBeDefined()
    const topicId = second.topicId ?? ''
    expect(second.text).toContain('unavailable')
    expect(second.text).toContain(topicId)
    expect(second.text).not.toContain('escalated')
    expect(harness.board.topic(topicId)).toMatchObject({
      status: 'closed',
      reason: 'timeout',
      decidedBy: 'fallback',
    })
    expect(harness.board.decisions().filter((entry) => entry.topicId === topicId)).toMatchObject([
      { reason: 'timeout', decidedBy: 'fallback' },
    ])
    // Neither the question nor an opening notice reaches a coordinator.
    for (const agent of harness.agents.live.values()) {
      for (const notice of agent.notices()) {
        expect(textOf(notice)).not.toContain('Second question')
      }
    }
    // The timeout outcome is delivered by role: idle asker follow-up, running peer injection.
    expect(a.injections).toHaveLength(0)
    expect(a.followups).toHaveLength(1)
    expect(textOf(a.followups[0])).toContain('deadline expired')
    expect(b.followups).toHaveLength(0)
    expect(b.injections).toHaveLength(1)
    expect(textOf(b.injections[0])).toContain('deadline expired')

    await harness.coordinator.evaluate()
    expect(harness.board.decisions().filter((entry) => entry.topicId === topicId)).toHaveLength(1)
    expect(a.followups).toHaveLength(1)
    expect(b.injections).toHaveLength(1)
  })
})
