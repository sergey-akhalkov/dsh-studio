import { describe, expect, it } from 'vitest'
import { AUTHORITY_LINE } from '../src/host/lifecycle.ts'
import { createHarness, FakeAgent, OTHER_WORKSPACE, START, WORKSPACE } from './host-harness.ts'

/** Lifecycle hardening: failure fallback, disappearance, late delivery, activity, handover roots. */

const MINUTE = 60_000

function textOf(message: { content: readonly unknown[] } | undefined): string {
  return (message?.content ?? [])
    .map((block) =>
      typeof block === 'object' && block !== null && 'text' in block
        ? String((block as { text: unknown }).text)
        : '',
    )
    .join('')
}

describe('turn-failure fallback', () => {
  it('records the failure fallback and notifies the asker', async () => {
    const harness = await createHarness()
    const a = harness.root('root-a')
    harness.root('root-b')
    const first = await harness.escalate(a, 'Who builds the parser?', 'parser')
    const managerId = first.coordinator ?? ''
    await harness.coordinator.recordTurnResult(managerId, true)
    expect(harness.board.topic(first.topicId ?? '')).toMatchObject({
      status: 'closed',
      reason: 'failure',
      decidedBy: 'fallback',
    })
    const decisions = harness.board.decisions()
    expect(decisions).toHaveLength(1)
    expect(decisions[0]).toMatchObject({ reason: 'failure', decidedBy: 'fallback' })
    expect(decisions[0]?.outcome).toContain('could not answer')
    expect(textOf(harness.agents.get('root-a')?.followups.at(-1))).toContain('could not answer')
    expect(textOf(harness.agents.get('root-a')?.followups.at(-1))).toContain(AUTHORITY_LINE)
  })
})

describe('manager disappearance', () => {
  it('resumes a vanished manager with open topics on the timer', async () => {
    const harness = await createHarness()
    const a = harness.root('root-a')
    harness.root('root-b')
    const first = await harness.escalate(a, 'Who builds the parser?', 'parser')
    const managerId = first.coordinator ?? ''
    harness.agents.live.delete(managerId)
    await harness.coordinator.evaluate()
    expect(harness.agents.resumed).toEqual([managerId])
    expect(harness.board.topic(first.topicId ?? '')).toMatchObject({ status: 'open' })
    expect(harness.board.currentManager(WORKSPACE)?.sessionId).toBe(managerId)
  })

  it('never resumes a manager the user archived', async () => {
    const harness = await createHarness()
    const a = harness.root('root-a')
    harness.root('root-b')
    const first = await harness.escalate(a, 'Who builds the parser?', 'parser')
    const managerId = first.coordinator ?? ''
    harness.workspaceRegistry.archivedSessionIds.push(managerId)
    harness.agents.live.delete(managerId)
    await harness.coordinator.evaluate()
    expect(harness.agents.resumed).toEqual([])
    expect(harness.board.managerOf(managerId)?.status).toBe('retired')
    expect(harness.board.topic(first.topicId ?? '')).toMatchObject({
      status: 'closed',
      reason: 'unavailable',
    })
    expect(harness.board.currentManager(WORKSPACE)).toBeUndefined()
  })

  it('settles its topics when the vanished manager cannot resume', async () => {
    const harness = await createHarness()
    const a = harness.root('root-a')
    harness.root('root-b')
    const first = await harness.escalate(a, 'Who builds the parser?', 'parser')
    const managerId = first.coordinator ?? ''
    harness.agents.live.delete(managerId)
    harness.agents.resumeFailure = 'the coordinator route is gone'
    await harness.coordinator.evaluate()
    expect(harness.board.topic(first.topicId ?? '')).toMatchObject({
      status: 'closed',
      reason: 'unavailable',
    })
    expect(harness.board.managerOf(managerId)?.status).toBe('retired')
    expect(textOf(harness.agents.get('root-a')?.followups.at(-1))).toContain('unavailable')
  })
})

describe('late delivery and delivery scope', () => {
  it('delivers a recorded outcome once when the asker Agent joins late', async () => {
    const harness = await createHarness()
    const a = harness.root('root-a')
    harness.root('root-b')
    const first = await harness.escalate(a, 'Who builds the parser?', 'parser')
    const manager = harness.agents.get(first.coordinator ?? '')
    // The asker's Agent is away when the outcome is published.
    harness.agents.live.delete('root-a')
    await harness.decide(manager as never, first.topicId ?? '', {
      holder: 'root-a',
      outcome: 'root-a builds the parser',
    })
    const late = new FakeAgent('root-a')
    harness.agents.add(late)
    await harness.coordinator.adopt(late)
    expect(late.notices()).toHaveLength(1)
    expect(textOf(late.notices()[0])).toContain('root-a builds the parser')
    // Only once, even if the Agent is announced again.
    await harness.coordinator.adopt(late)
    expect(late.notices()).toHaveLength(1)
  })

  it('keeps a pending outcome across two restarts and delivers it once', async () => {
    const harness = await createHarness()
    const a = harness.root('root-a')
    harness.root('root-b')
    const first = await harness.escalate(a, 'Who builds the parser?', 'parser')
    const manager = harness.agents.get(first.coordinator ?? '')
    // The asker is away when the outcome is recorded, and the Host restarts twice.
    harness.agents.live.delete('root-a')
    await harness.decide(manager as never, first.topicId ?? '', {
      holder: 'root-a',
      outcome: 'root-a builds the parser',
    })
    const second = await harness.restart(START + 1000)
    const third = await second.restart(START + 2000)

    // The asker joins only after the second restart.
    const late = new FakeAgent('root-a')
    third.agents.add(late)
    await third.coordinator.adopt(late)
    expect(late.notices()).toHaveLength(1)
    expect(textOf(late.notices()[0])).toContain('root-a builds the parser')
    await third.coordinator.adopt(late)
    expect(late.notices()).toHaveLength(1)
  })

  it('does not deliver an outcome to a recipient that left the topic workspace', async () => {
    const harness = await createHarness()
    const a = harness.root('root-a')
    const b = harness.root('root-b')
    const first = await harness.escalate(a, 'Who builds the parser?', 'parser')
    const manager = harness.agents.get(first.coordinator ?? '')
    b.followups.length = 0
    harness.workingDirectory.set('root-b', OTHER_WORKSPACE)
    await harness.decide(manager as never, first.topicId ?? '', { outcome: 'settled' })
    expect(b.notices()).toHaveLength(0)
    expect(textOf(a.followups.at(-1))).toContain('settled')
  })
})

describe('rotation after resume and handover roots', () => {
  it('re-applies the idle threshold to a manager resumed on escalation', async () => {
    const first = await createHarness()
    const a = first.root('root-a')
    first.root('root-b')
    const opened = await first.escalate(a, 'Who builds the parser?', 'parser')
    const managerId = opened.coordinator ?? ''
    await first.decide(first.agents.get(managerId) as never, opened.topicId ?? '', {
      outcome: 'settled',
    })
    const restarted = await first.restart(START + 121 * MINUTE)
    const ra = restarted.root('root-a')
    restarted.root('root-b')
    const next = await restarted.escalate(ra, 'Who reviews it?', 'parser')
    expect(next.kind).toBe('escalated')
    expect(restarted.agents.resumed).toEqual([managerId])
    expect(next.coordinator).not.toBe(managerId)
    expect(restarted.board.managerOf(managerId)?.status).toBe('retired')
    expect(restarted.board.currentManager(WORKSPACE)?.number).toBe(2)
  })

  it('updates the manager activity on every successful turn', async () => {
    const harness = await createHarness()
    const a = harness.root('root-a')
    harness.root('root-b')
    const opened = await harness.escalate(a, 'Who builds the parser?', 'parser')
    const managerId = opened.coordinator ?? ''
    harness.clock.advance(10 * MINUTE)
    await harness.coordinator.recordTurnResult(managerId, false)
    expect(harness.board.managerOf(managerId)?.lastActivityAt).toBe(START + 10 * MINUTE)
    harness.clock.advance(10 * MINUTE)
    await harness.coordinator.recordTurnResult(managerId, false)
    expect(harness.board.managerOf(managerId)?.lastActivityAt).toBe(START + 20 * MINUTE)
  })

  it('seeds a successor roots from the inherited open topics', async () => {
    const harness = await createHarness()
    const a = harness.root('root-a')
    harness.root('root-b')
    const opened = await harness.escalate(a, 'Who builds the parser?', 'parser')
    harness.tokenMeter.setRatio(opened.coordinator ?? '', 0.85)
    await harness.coordinator.evaluate()
    const successor = harness.board.currentManager(WORKSPACE)
    expect(successor?.sessionId).not.toBe(opened.coordinator)
    expect([...(successor?.roots ?? [])].sort()).toEqual(['root-a', 'root-b'])
    expect(harness.board.topic(opened.topicId ?? '')?.status).toBe('open')
  })
})

describe('escalation write ordering', () => {
  it('propagates a failed manager write instead of settling the question unavailable', async () => {
    const harness = await createHarness()
    const a = harness.root('root-a')
    harness.root('root-b')

    harness.storage.failPutOnce('managers')
    await expect(harness.escalate(a, 'Who builds the parser?', 'parser')).rejects.toThrow(
      'interrupted',
    )
    // A storage failure is not manager unavailability: no fallback topic exists.
    expect(harness.board.topics()).toHaveLength(0)

    const retried = await harness.escalate(a, 'Who builds the parser?', 'parser')
    expect(retried.kind).toBe('escalated')
    expect(harness.board.topics()).toHaveLength(1)
    expect(harness.board.topic(retried.topicId ?? '')?.status).toBe('open')
  })

  it('publishes the topic before the manager handover and completes it on recovery', async () => {
    const harness = await createHarness()
    const a = harness.root('root-a')
    harness.root('root-b')
    const first = await harness.escalate(a, 'Who builds the parser?', 'parser')
    const managerId = first.coordinator ?? ''
    harness.root('root-c')

    // The next handoff is interrupted after its topic exists: the topic is the
    // recoverable record, so no generation member or claim exists without it.
    harness.storage.failPutOnce('managers')
    await expect(harness.escalate(a, 'Who reviews the parser?')).rejects.toThrow('interrupted')
    const pending = harness.board
      .topics(WORKSPACE)
      .find((entry) => entry.status === 'open' && entry.question === 'Who reviews the parser?')
    if (pending === undefined) throw new Error('the escalation record was not durable')
    expect(harness.board.managerOf(managerId)?.roots).not.toContain('root-c')
    expect(
      harness.board.messagesFor(pending.id).filter((message) => message.kind === 'question'),
    ).toHaveLength(0)

    // The timer completes the same topic from its durable record.
    await harness.coordinator.evaluate()
    expect(harness.board.managerOf(managerId)?.roots).toEqual(
      expect.arrayContaining(['root-a', 'root-b', 'root-c']),
    )
    expect(
      harness.board.messagesFor(pending.id).filter((message) => message.kind === 'question'),
    ).toHaveLength(1)
    expect(harness.board.topic(pending.id)?.status).toBe('open')
  })
})
