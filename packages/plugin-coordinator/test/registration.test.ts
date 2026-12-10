import { describe, expect, it } from 'vitest'
import type { Harness } from './host-harness.ts'
import { createHarness, FakeAgent, WORKSPACE } from './host-harness.ts'

/**
 * Manager creation, reuse, and rotation: one current coordinator per workspace
 * generation, quiet rotation only at zero open topics, and immediate rotation at
 * the hard thresholds.
 */

async function firstEscalation() {
  const harness = await createHarness()
  const a = harness.root('root-a')
  const b = harness.root('root-b')
  const outcome = await harness.escalate(a, 'Who builds the parser?', 'parser')
  if (outcome.coordinator === undefined || outcome.topicId === undefined) {
    throw new Error('the first escalation did not produce a coordinator')
  }
  return { harness, a, b, managerId: outcome.coordinator, topicId: outcome.topicId }
}

function managerAgent(harness: Harness, managerId: string): FakeAgent {
  const agent = harness.agents.get(managerId)
  if (agent === undefined) throw new Error('the coordinator agent is not live')
  return agent
}

async function closeBothTopics(
  harness: Harness,
  managerId: string,
  topicIds: string[],
): Promise<void> {
  const agent = managerAgent(harness, managerId)
  for (const topicId of topicIds) {
    const outcome = await harness.decide(agent, topicId, { outcome: 'settled by the coordinator' })
    expect(outcome.settled).toBe(true)
  }
}

describe('coordinator creation and reuse', () => {
  it('returns no peers and creates nothing for a lone root', async () => {
    const harness = await createHarness()
    const a = harness.root('root-a')
    // A subagent and a root in another workspace are not peers.
    harness.agents.add(
      new FakeAgent('child', 'idle', { parentSession: 'root-a', origin: 'subagent' }),
    )
    harness.root('elsewhere', { workspace: '/work/other' })
    const outcome = await harness.escalate(a, 'Who builds?', 'parser')
    expect(outcome).toEqual({ kind: 'no-peers', text: 'no peers' })
    expect(harness.board.managers()).toHaveLength(0)
    expect(harness.board.topics()).toHaveLength(0)
    expect(harness.agents.created).toHaveLength(0)
  })

  it('declines a direct subagent call without creating a topic or manager', async () => {
    const harness = await createHarness()
    harness.root('root-a')
    harness.root('root-b')
    const child = harness.agents.add(
      new FakeAgent('child', 'idle', { parentSession: 'root-a', origin: 'subagent' }),
    )
    harness.subagents.roots.set('child', 'root-a')
    const outcome = await harness.escalate(child, 'Who builds?')
    expect(outcome.kind).toBe('declined')
    expect(harness.board.managers()).toHaveLength(0)
    expect(harness.board.topics()).toHaveLength(0)
  })

  it('creates one pinned parentless root titled #1 on the first eligible escalation', async () => {
    const { harness, managerId, topicId } = await firstEscalation()
    expect(harness.agents.created).toHaveLength(1)
    const created = harness.agents.created[0]
    expect(created?.agent.session.id).toBe(managerId)
    expect(created?.meta).toEqual({ cwd: WORKSPACE })
    // The coordinator is an ordinary Session: it falls back to the Host's default model route.
    expect(created?.agentOptions?.model).toBe('deepseek-flash')
    expect(created?.agentOptions?.provider).toBe('deepseek-account')
    expect(created?.agent.session.header?.parentSession).toBeUndefined()
    expect(created?.agent.session.header?.origin).toBeUndefined()
    expect(harness.sessionTitle.titles.get(managerId)).toBe('Coordinator · repo · #1')
    expect(harness.workspaceRegistry.pinned).toEqual([managerId])
    expect(harness.board.currentManager(WORKSPACE)).toMatchObject({
      sessionId: managerId,
      number: 1,
      status: 'current',
      roots: ['root-a', 'root-b'],
    })
    expect(harness.board.openTopics(WORKSPACE)).toHaveLength(1)
    expect(harness.board.topic(topicId)).toMatchObject({ asker: 'root-a', status: 'open' })
  })

  it('settles two simultaneous first escalations on one coordinator', async () => {
    const harness = await createHarness()
    const a = harness.root('root-a')
    const b = harness.root('root-b')
    const [first, second] = await Promise.all([
      harness.escalate(a, 'Who builds the parser?', 'parser'),
      harness.escalate(b, 'Who writes the tests?', 'parser'),
    ])
    expect(first.kind).toBe('escalated')
    expect(second.kind).toBe('escalated')
    expect(first.coordinator).toBe(second.coordinator)
    expect(harness.agents.created).toHaveLength(1)
    expect(harness.board.openTopics(WORKSPACE)).toHaveLength(2)
    expect(harness.board.managerOf(first.coordinator ?? '')).toBeDefined()
  })

  it('resumes an unarchived resumable manager instead of creating a successor', async () => {
    const { harness, managerId } = await firstEscalation()
    const restarted = await harness.restart()
    const restartedA = restarted.root('root-a')
    restarted.root('root-b')
    const outcome = await restarted.escalate(restartedA, 'Who builds?', 'parser')
    expect(outcome.kind).toBe('escalated')
    expect(outcome.coordinator).toBe(managerId)
    expect(restarted.agents.resumed).toEqual([managerId])
    expect(restarted.agents.created).toHaveLength(0)
    expect(restarted.board.currentManager(WORKSPACE)?.sessionId).toBe(managerId)
  })

  it('excludes a user-archived manager and gives the topic to a successor', async () => {
    const { harness, a, managerId } = await firstEscalation()
    harness.workspaceRegistry.archivedSessionIds.push(managerId)
    const outcome = await harness.escalate(a, 'Who builds now?', 'parser')
    expect(outcome.kind).toBe('escalated')
    expect(outcome.coordinator).not.toBe(managerId)
    expect(harness.board.managerOf(managerId)?.status).toBe('retired')
    expect(harness.workspaceRegistry.archivedSessionIds).toContain(managerId)
    expect(harness.board.currentManager(WORKSPACE)?.number).toBe(2)
    expect(harness.sessionTitle.titles.get(outcome.coordinator ?? '')).toBe(
      'Coordinator · repo · #2',
    )
  })
})

describe('quiet and immediate rotation', () => {
  it('defers a quiet threshold while topics are open and rotates once they close', async () => {
    const { harness, b, managerId, topicId } = await firstEscalation()
    harness.tokenMeter.setRatio(managerId, 0.6)
    const second = await harness.escalate(b, 'Who reviews?', 'parser')
    expect(harness.board.currentManager(WORKSPACE)).toMatchObject({
      sessionId: managerId,
      rotationPending: true,
    })
    expect(harness.agents.created).toHaveLength(1)
    await closeBothTopics(harness, managerId, [topicId, second.topicId ?? ''])
    const successor = harness.board.currentManager(WORKSPACE)
    expect(successor?.sessionId).not.toBe(managerId)
    expect(successor?.number).toBe(2)
    expect(harness.board.managerOf(managerId)?.status).toBe('retired')
    // The successor reads the durable board, not the predecessor's transcript.
    const scopeText = harness.agents.scopes.get(successor?.sessionId ?? '')?.boardText() ?? ''
    expect(scopeText).toContain(second.topicId ?? '')
    expect(scopeText).toContain('settled by the coordinator')
    expect(harness.agents.get(managerId)?.session.id).toBe(managerId)
  })

  it('rotates at the quiet pressure threshold with zero open topics, and not below it', async () => {
    for (const [ratio, rotates] of [
      [0.6, true],
      [0.59, false],
    ] as const) {
      const { harness, managerId, topicId } = await firstEscalation()
      await closeBothTopics(harness, managerId, [topicId])
      expect(harness.board.currentManager(WORKSPACE)?.sessionId).toBe(managerId)
      harness.tokenMeter.setRatio(managerId, ratio)
      await harness.coordinator.evaluate()
      expect(harness.board.currentManager(WORKSPACE)?.sessionId === managerId).toBe(!rotates)
    }
  })

  it('rotates at the turn and idle thresholds and not one unit before them', async () => {
    {
      const { harness, managerId, topicId } = await firstEscalation()
      await closeBothTopics(harness, managerId, [topicId])
      harness.agents.turns.set(managerId, 39)
      await harness.coordinator.evaluate()
      expect(harness.board.currentManager(WORKSPACE)?.sessionId).toBe(managerId)
      harness.agents.turns.set(managerId, 40)
      await harness.coordinator.evaluate()
      expect(harness.board.currentManager(WORKSPACE)?.sessionId).not.toBe(managerId)
    }
    {
      const { harness, managerId, topicId } = await firstEscalation()
      await closeBothTopics(harness, managerId, [topicId])
      harness.clock.advance(119 * 60_000)
      await harness.coordinator.evaluate()
      expect(harness.board.currentManager(WORKSPACE)?.sessionId).toBe(managerId)
      harness.clock.advance(60_000)
      await harness.coordinator.evaluate()
      expect(harness.board.currentManager(WORKSPACE)?.sessionId).not.toBe(managerId)
    }
  })

  it('rotates immediately at the hard pressure threshold with a topic open', async () => {
    for (const [ratio, rotates] of [
      [0.85, true],
      [0.84, false],
    ] as const) {
      const { harness, managerId, topicId } = await firstEscalation()
      harness.tokenMeter.setRatio(managerId, ratio)
      await harness.coordinator.evaluate()
      if (!rotates) {
        expect(harness.board.currentManager(WORKSPACE)?.sessionId).toBe(managerId)
        continue
      }
      const successor = harness.board.currentManager(WORKSPACE)
      expect(successor?.sessionId).not.toBe(managerId)
      expect(harness.board.topic(topicId)?.status).toBe('open')
      expect(harness.board.managerOf(managerId)?.status).toBe('retired')
      const successorAgent = managerAgent(harness, successor?.sessionId ?? '')
      expect(
        successorAgent.notices().some((message) => message.source.kind === 'coordinator'),
      ).toBe(true)
    }
  })

  it('triggers generation turnover at a quiet point even while the manager is live', async () => {
    {
      const { harness, managerId, topicId } = await firstEscalation()
      harness.agents.live.delete('root-a')
      harness.agents.live.delete('root-b')
      await harness.coordinator.evaluate()
      expect(harness.board.currentManager(WORKSPACE)).toMatchObject({
        sessionId: managerId,
        rotationPending: true,
      })
      const agent = managerAgent(harness, managerId)
      await harness.decide(agent, topicId, { outcome: 'status quo' })
      expect(harness.board.currentManager(WORKSPACE)?.sessionId).not.toBe(managerId)
    }
    {
      const { harness, managerId, topicId } = await firstEscalation()
      await closeBothTopics(harness, managerId, [topicId])
      harness.agents.live.delete('root-a')
      harness.agents.live.delete('root-b')
      await harness.coordinator.evaluate()
      expect(harness.board.currentManager(WORKSPACE)?.sessionId).not.toBe(managerId)
    }
  })

  it('rotates after the configured consecutive failures and resets on a successful turn', async () => {
    const { harness, managerId } = await firstEscalation()
    await harness.coordinator.recordTurnResult(managerId, true)
    expect(harness.board.managerOf(managerId)?.failures).toBe(1)
    await harness.coordinator.recordTurnResult(managerId, false)
    expect(harness.board.managerOf(managerId)?.failures).toBe(0)
    expect(harness.board.currentManager(WORKSPACE)?.sessionId).toBe(managerId)
    await harness.coordinator.recordTurnResult(managerId, true)
    expect(harness.board.currentManager(WORKSPACE)?.sessionId).toBe(managerId)
    await harness.coordinator.recordTurnResult(managerId, true)
    expect(harness.board.managerOf(managerId)?.status).toBe('retired')
    const successor = harness.board.currentManager(WORKSPACE)
    expect(successor?.sessionId).not.toBe(managerId)
    expect(harness.agents.created).toHaveLength(2)
  })

  it('keeps a retired manager readable and refuses its late decision', async () => {
    const { harness, managerId, topicId } = await firstEscalation()
    harness.tokenMeter.setRatio(managerId, 0.85)
    await harness.coordinator.evaluate()
    const successorId = harness.board.currentManager(WORKSPACE)?.sessionId ?? ''
    expect(successorId).not.toBe(managerId)
    // Retirement leaves the predecessor's chat alive; it is not archived.
    expect(harness.agents.get(managerId)).toBeDefined()
    expect(harness.workspaceRegistry.archivedSessionIds).not.toContain(managerId)
    const oldAgent = managerAgent(harness, managerId)
    const late = await harness.decide(oldAgent, topicId, { outcome: 'the old manager decided' })
    expect(late.settled).toBe(false)
    expect(harness.board.topic(topicId)?.status).toBe('open')
    expect(harness.board.decisions()).toHaveLength(0)
    const successor = await harness.decide(managerAgent(harness, successorId), topicId, {
      outcome: 'the successor decided',
    })
    expect(successor.settled).toBe(true)
    expect(harness.board.decisions()).toHaveLength(1)
    expect(harness.board.topic(topicId)?.outcome).toBe('the successor decided')
  })
})

describe('managed handover', () => {
  it('gives the successor the durable board without the predecessor transcript', async () => {
    const { harness, managerId, topicId } = await firstEscalation()
    harness.tokenMeter.setRatio(managerId, 0.85)
    await harness.coordinator.evaluate()
    const successorId = harness.board.currentManager(WORKSPACE)?.sessionId ?? ''
    expect(successorId).not.toBe(managerId)
    const scope = harness.agents.scopes.get(successorId)
    expect(scope).toBeDefined()
    const text = scope?.boardText() ?? ''
    expect(text).toContain(topicId)
    expect(text).toContain(`Session ${successorId}`)
    expect(text).toContain('Resource claims: 1')
    expect(text).toContain('root-a')
    // The successor is a fresh Session: its only inherited state is the board.
    expect(harness.agents.created.at(-1)?.agent.session.id).toBe(successorId)
    expect(harness.sessionTitle.titles.get(successorId)).toBe('Coordinator · repo · #2')
    expect(harness.agents.get(successorId)?.session.header?.parentSession).toBeUndefined()
  })
})
