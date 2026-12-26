import { describe, expect, it } from 'vitest'
import type { Harness } from './host-harness.ts'
import { createHarness, FakeAgent, OTHER_WORKSPACE, WORKSPACE } from './host-harness.ts'

/**
 * Manager creation, reuse, and rotation: one current coordinator per workspace
 * generation, quiet rotation only at zero open topics, immediate rotation at
 * the hard thresholds, and live workspace authority over the board.
 */

function textOf(message: { content: readonly unknown[] } | undefined): string {
  return (message?.content ?? [])
    .map((block) =>
      typeof block === 'object' && block !== null && 'text' in block
        ? String((block as { text: unknown }).text)
        : '',
    )
    .join('')
}

function noticeTexts(messages: readonly { content: readonly unknown[] }[]): string[] {
  return messages.map((message) => textOf(message))
}

async function firstEscalation() {
  const harness = await createHarness()
  const a = harness.root('root-a', { status: 'running' })
  const b = harness.root('root-b', { status: 'running' })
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
): Promise<Array<{ settled: boolean; text: string }>> {
  const agent = managerAgent(harness, managerId)
  const results: Array<{ settled: boolean; text: string }> = []
  for (const topicId of topicIds) {
    const outcome = await harness.decide(agent, topicId, { outcome: 'settled by the coordinator' })
    expect(outcome.settled).toBe(true)
    results.push(outcome)
  }
  return results
}

describe('coordinator creation and reuse', () => {
  it('returns no peers and creates nothing for a lone root', async () => {
    const harness = await createHarness()
    const a = harness.root('root-a')
    // A running subagent and a running root in another workspace are not peers.
    const child = harness.agents.add(
      new FakeAgent('child', 'running', { parentSession: 'root-a', origin: 'subagent' }),
    )
    harness.subagents.roots.set('child', 'root-a')
    harness.root('elsewhere', { workspace: OTHER_WORKSPACE, status: 'running' })
    const outcome = await harness.escalate(a, 'Who builds?', 'parser')
    expect(outcome).toEqual({ kind: 'no-peers', text: 'no peers' })
    expect(harness.board.managers()).toHaveLength(0)
    expect(harness.board.topics()).toHaveLength(0)
    expect(harness.board.claim(WORKSPACE, 'parser')).toBeUndefined()
    expect(harness.agents.created).toHaveLength(0)
    expect(child.notices()).toHaveLength(0)
  })

  it('returns no peers before manager selection when every other live root is idle', async () => {
    const first = await createHarness()
    const a0 = first.root('root-a')
    first.root('root-b', { status: 'running' })
    const opened = await first.escalate(a0, 'Who builds the parser?', 'parser')
    expect(opened.kind).toBe('escalated')
    const restarted = await first.restart()
    const a = restarted.root('root-a')
    const b = restarted.root('root-b')
    const outcome = await restarted.escalate(a, 'Who reviews it?', 'build')
    expect(outcome).toEqual({ kind: 'no-peers', text: 'no peers' })
    expect(restarted.agents.resumed).toHaveLength(0)
    expect(restarted.agents.created).toHaveLength(0)
    expect(restarted.board.topics(WORKSPACE)).toHaveLength(1)
    expect(restarted.board.claim(WORKSPACE, 'build')).toBeUndefined()
    expect(restarted.board.deliveries()).toHaveLength(0)
    expect(a.notices()).toHaveLength(0)
    expect(b.notices()).toHaveLength(0)
  })

  it('declines a direct subagent call without creating a topic or manager', async () => {
    const harness = await createHarness()
    harness.root('root-a')
    harness.root('root-b', { status: 'running' })
    const child = harness.agents.add(
      new FakeAgent('child', 'idle', { parentSession: 'root-a', origin: 'subagent' }),
    )
    harness.subagents.roots.set('child', 'root-a')
    const outcome = await harness.escalate(child, 'Who builds?')
    expect(outcome.kind).toBe('declined')
    expect(harness.board.managers()).toHaveLength(0)
    expect(harness.board.topics()).toHaveLength(0)
  })

  it('declines an escalation from a coordinator manager', async () => {
    const { harness, managerId } = await firstEscalation()
    const manager = managerAgent(harness, managerId)
    const outcome = await harness.escalate(manager, 'Who builds?')
    expect(outcome.kind).toBe('declined')
    expect(harness.board.topics(WORKSPACE)).toHaveLength(1)
    expect(harness.board.managers()).toHaveLength(1)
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
    expect(harness.board.topic(topicId)).toMatchObject({
      asker: 'root-a',
      participants: ['root-a', 'root-b'],
      status: 'open',
    })
  })

  it('settles two simultaneous first escalations on one coordinator', async () => {
    const harness = await createHarness()
    const a = harness.root('root-a', { status: 'running' })
    const b = harness.root('root-b', { status: 'running' })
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
    const restartedA = restarted.root('root-a', { status: 'running' })
    restarted.root('root-b', { status: 'running' })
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

  it('retires a running manager moved before reuse and delivers to a successor in the workspace', async () => {
    const harness = await createHarness()
    harness.agents.nextStatus = 'running'
    const a = harness.root('root-a', { status: 'running' })
    const b = harness.root('root-b', { status: 'running' })
    const first = await harness.escalate(a, 'Who builds the parser?', 'parser')
    const managerId = first.coordinator ?? ''
    const manager = managerAgent(harness, managerId)
    expect(manager.status).toBe('running')
    manager.injections.length = 0
    manager.followups.length = 0
    harness.workingDirectory.set(managerId, OTHER_WORKSPACE)

    const second = await harness.escalate(a, 'Who reviews the parser?', 'build')
    expect(second.kind).toBe('escalated')
    expect(second.coordinator).toBeDefined()
    expect(second.coordinator).not.toBe(managerId)
    expect(manager.injections).toHaveLength(0)
    expect(manager.followups).toHaveLength(0)
    expect(harness.board.topic(first.topicId ?? '')).toMatchObject({
      status: 'closed',
      reason: 'unavailable',
    })
    expect(harness.board.managerOf(managerId)?.status).toBe('retired')
    expect(harness.board.currentManager(WORKSPACE)?.sessionId).toBe(second.coordinator)
    expect(harness.board.currentManager(WORKSPACE)?.number).toBe(2)
    const successor = managerAgent(harness, second.coordinator ?? '')
    expect(successor.injections).toHaveLength(1)
    expect(textOf(successor.injections[0])).toContain('Who reviews the parser?')
    expect(textOf(successor.injections[0])).toContain(second.topicId ?? '')
    expect(harness.board.claim(WORKSPACE, 'build')?.claims.map((entry) => entry.root)).toEqual([
      'root-a',
    ])
    expect(b.injections.length).toBeGreaterThan(0)
  })

  for (const status of ['idle', 'running'] as const) {
    it(`moves a ${status} selected coordinator during publication and routes the same topic to a successor`, async () => {
      const harness = await createHarness()
      harness.agents.nextStatus = status
      const a = harness.root('root-a', { status: 'running' })
      const b = harness.root('root-b', { status: 'running' })
      const first = await harness.escalate(a, 'Who builds the parser?', 'parser')
      const managerId = first.coordinator ?? ''
      const manager = managerAgent(harness, managerId)
      expect(manager.status).toBe(status)
      manager.injections.length = 0
      manager.followups.length = 0

      const gate = harness.storage.pausePutOnce('topics')
      const pending = harness.escalate(a, 'Who reviews the parser?', 'parser')
      await gate.reached
      harness.workingDirectory.set(managerId, OTHER_WORKSPACE)
      gate.release()
      const second = await pending

      expect(second.kind).toBe('escalated')
      expect(second.coordinator).toBeDefined()
      expect(second.coordinator).not.toBe(managerId)
      expect(manager.injections).toHaveLength(0)
      expect(manager.followups).toHaveLength(0)
      expect(harness.board.managerOf(managerId)?.status).toBe('retired')
      expect(harness.board.topic(first.topicId ?? '')).toMatchObject({
        status: 'closed',
        reason: 'unavailable',
      })
      const open = harness.board.openTopics(WORKSPACE)
      expect(open).toHaveLength(1)
      expect(open[0]).toMatchObject({
        id: second.topicId,
        question: 'Who reviews the parser?',
        participants: ['root-a', 'root-b'],
      })
      expect(harness.board.claim(WORKSPACE, 'parser')?.claims.map((entry) => entry.root)).toEqual([
        'root-a',
      ])
      const successor = managerAgent(harness, second.coordinator ?? '')
      expect(successor.session.id).toBe(second.coordinator)
      expect(harness.board.currentManager(WORKSPACE)?.sessionId).toBe(second.coordinator)
      const delivered = noticeTexts(successor.notices())
      expect(delivered.some((text) => text.includes('Who reviews the parser?'))).toBe(true)
      expect(delivered.some((text) => text.includes(second.topicId ?? ''))).toBe(true)
      expect(harness.board.delivery(second.topicId ?? '', 'root-a')).toBeUndefined()
      expect(b.injections.length).toBeGreaterThan(0)
    })
  }
})

describe('quiet and immediate rotation', () => {
  it('defers quiet turnover until the next escalation after open topics close', async () => {
    const { harness, b, managerId, topicId } = await firstEscalation()
    harness.tokenMeter.setRatio(managerId, 0.6)
    const second = await harness.escalate(b, 'Who reviews?', 'parser')
    expect(harness.board.currentManager(WORKSPACE)).toMatchObject({
      sessionId: managerId,
      rotationPending: true,
    })
    expect(harness.agents.created).toHaveLength(1)
    const results = await closeBothTopics(harness, managerId, [topicId, second.topicId ?? ''])
    expect(results[0]?.text).toContain(topicId)
    expect(results[1]?.settled).toBe(true)
    expect(results[1]?.text).toContain(second.topicId ?? '')
    expect(harness.board.currentManager(WORKSPACE)).toMatchObject({
      sessionId: managerId,
      rotationPending: true,
    })
    expect(harness.agents.created).toHaveLength(1)

    const next = await harness.escalate(b, 'Who verifies the parser?', 'parser')
    expect(next.coordinator).toBeDefined()
    const successor = harness.board.currentManager(WORKSPACE)
    expect(successor?.sessionId).not.toBe(managerId)
    expect(successor?.number).toBe(2)
    expect(harness.board.managerOf(managerId)?.status).toBe('retired')
    expect(harness.agents.created).toHaveLength(2)
    // The successor reads the durable board, not the predecessor's transcript.
    const scopeText = harness.agents.scopes.get(successor?.sessionId ?? '')?.boardText() ?? ''
    expect(scopeText).toContain(second.topicId ?? '')
    expect(scopeText).toContain('settled by the coordinator')
    expect(harness.agents.get(managerId)?.session.id).toBe(managerId)
  })

  it('turns over at quiet pressure only when the next escalation needs a manager', async () => {
    for (const [ratio, rotates] of [
      [0.6, true],
      [0.59, false],
    ] as const) {
      const { harness, b, managerId, topicId } = await firstEscalation()
      await closeBothTopics(harness, managerId, [topicId])
      expect(harness.board.currentManager(WORKSPACE)?.sessionId).toBe(managerId)
      harness.tokenMeter.setRatio(managerId, ratio)
      await harness.coordinator.evaluate()
      expect(harness.board.currentManager(WORKSPACE)?.sessionId).toBe(managerId)
      expect(harness.agents.created).toHaveLength(1)
      await harness.escalate(b, 'Who verifies the parser?', 'parser')
      expect(harness.board.currentManager(WORKSPACE)?.sessionId === managerId).toBe(!rotates)
      expect(harness.agents.created).toHaveLength(rotates ? 2 : 1)
    }
  })

  it('keeps an empty workspace manager until a later escalation reaches a quiet threshold', async () => {
    {
      const { harness, b, managerId, topicId } = await firstEscalation()
      await closeBothTopics(harness, managerId, [topicId])
      harness.agents.turns.set(managerId, 39)
      await harness.coordinator.evaluate()
      expect(harness.board.currentManager(WORKSPACE)?.sessionId).toBe(managerId)
      harness.agents.turns.set(managerId, 40)
      await harness.coordinator.evaluate()
      expect(harness.board.currentManager(WORKSPACE)?.sessionId).toBe(managerId)
      expect(harness.agents.created).toHaveLength(1)
      await harness.escalate(b, 'Who verifies the parser?', 'parser')
      expect(harness.board.currentManager(WORKSPACE)?.sessionId).not.toBe(managerId)
    }
    {
      const { harness, b, managerId, topicId } = await firstEscalation()
      await closeBothTopics(harness, managerId, [topicId])
      harness.clock.advance(119 * 60_000)
      await harness.coordinator.evaluate()
      expect(harness.board.currentManager(WORKSPACE)?.sessionId).toBe(managerId)
      harness.clock.advance(60_000)
      await harness.coordinator.evaluate()
      expect(harness.board.currentManager(WORKSPACE)?.sessionId).toBe(managerId)
      expect(harness.agents.created).toHaveLength(1)
      await harness.escalate(b, 'Who verifies the parser?', 'parser')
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

  it('turns over an empty generation lazily on the next escalation', async () => {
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
      expect(harness.board.currentManager(WORKSPACE)?.sessionId).toBe(managerId)
      expect(harness.agents.created).toHaveLength(1)
      harness.root('root-c', { status: 'running' })
      const nextRoot = harness.root('root-d', { status: 'running' })
      await harness.escalate(nextRoot, 'Who verifies the parser?', 'parser')
      expect(harness.board.currentManager(WORKSPACE)?.sessionId).not.toBe(managerId)
      expect(harness.agents.created).toHaveLength(2)
    }
    {
      const { harness, managerId, topicId } = await firstEscalation()
      await closeBothTopics(harness, managerId, [topicId])
      harness.agents.live.delete('root-a')
      harness.agents.live.delete('root-b')
      await harness.coordinator.evaluate()
      expect(harness.board.currentManager(WORKSPACE)?.sessionId).toBe(managerId)
      expect(harness.agents.created).toHaveLength(1)
    }
  })

  it('retires after consecutive failures, resets on success, and replaces only on demand', async () => {
    const { harness, b, managerId } = await firstEscalation()
    await harness.coordinator.recordTurnResult(managerId, true)
    expect(harness.board.managerOf(managerId)?.failures).toBe(1)
    await harness.coordinator.recordTurnResult(managerId, false)
    expect(harness.board.managerOf(managerId)?.failures).toBe(0)
    expect(harness.board.currentManager(WORKSPACE)?.sessionId).toBe(managerId)
    await harness.coordinator.recordTurnResult(managerId, true)
    expect(harness.board.currentManager(WORKSPACE)?.sessionId).toBe(managerId)
    await harness.coordinator.recordTurnResult(managerId, true)
    expect(harness.board.managerOf(managerId)?.status).toBe('retired')
    expect(harness.board.currentManager(WORKSPACE)).toBeUndefined()
    expect(harness.agents.created).toHaveLength(1)
    const next = await harness.escalate(b, 'Who verifies after the failures?', 'parser')
    expect(next.coordinator).toBeDefined()
    expect(harness.board.currentManager(WORKSPACE)?.sessionId).toBe(next.coordinator)
    expect(harness.board.currentManager(WORKSPACE)?.sessionId).not.toBe(managerId)
    expect(harness.agents.created).toHaveLength(2)
  })

  it('keeps a retired manager readable and refuses its late decision without board details', async () => {
    const { harness, managerId, topicId } = await firstEscalation()
    harness.tokenMeter.setRatio(managerId, 0.85)
    await harness.coordinator.evaluate()
    const successorId = harness.board.currentManager(WORKSPACE)?.sessionId ?? ''
    expect(successorId).not.toBe(managerId)
    // Retirement leaves the predecessor's chat alive; it is not archived.
    expect(harness.agents.get(managerId)).toBeDefined()
    expect(harness.workspaceRegistry.archivedSessionIds).not.toContain(managerId)
    const oldAgent = managerAgent(harness, managerId)
    oldAgent.user('retired chat stays readable')
    const transcriptBefore = oldAgent.session.deriveMessages().map((message) => message.id)
    const late = await harness.decide(oldAgent, topicId, { outcome: 'the old manager decided' })
    expect(late.settled).toBe(false)
    expect(late.text).not.toContain(topicId)
    expect(late.text).not.toContain(managerId)
    expect(late.text).not.toContain('the old manager decided')
    expect(late.text).not.toContain('status')
    expect(harness.board.topic(topicId)?.status).toBe('open')
    expect(harness.board.decisions()).toHaveLength(0)
    expect(oldAgent.session.deriveMessages().map((message) => message.id)).toEqual(transcriptBefore)
    const successor = await harness.decide(managerAgent(harness, successorId), topicId, {
      outcome: 'the successor decided',
    })
    expect(successor.settled).toBe(true)
    expect(harness.board.decisions()).toHaveLength(1)
    expect(harness.board.topic(topicId)?.outcome).toBe('the successor decided')
  })
})

describe('live agent replacement', () => {
  it('keeps the current coordinator when its live agent instance is replaced for the same Session', async () => {
    const harness = await createHarness()
    const a = harness.root('root-a', { status: 'running' })
    harness.root('root-b', { status: 'running' })
    const first = await harness.escalate(a, 'First question', 'parser')
    const managerId = first.coordinator ?? ''
    const oldManager = managerAgent(harness, managerId)
    oldManager.injections.length = 0
    oldManager.followups.length = 0
    oldManager.drainInbox()
    const gate = harness.storage.pausePutOnce('topics')
    const pending = harness.escalate(a, 'Second question', 'build')
    await gate.reached
    const replacement = new FakeAgent(managerId, 'idle')
    replacement.ctx = harness.agents.scopes.get(managerId)
    harness.agents.add(replacement)
    gate.release()
    const second = await pending

    expect(second.kind).toBe('escalated')
    expect(second.coordinator).toBe(managerId)
    expect(harness.board.currentManager(WORKSPACE)?.sessionId).toBe(managerId)
    expect(harness.board.managerOf(managerId)?.status).toBe('current')
    expect(harness.board.topic(first.topicId ?? '')?.status).toBe('open')
    expect(harness.board.topic(second.topicId ?? '')?.status).toBe('open')
    expect(harness.agents.created).toHaveLength(1)
    expect(replacement.followups).toHaveLength(1)
    expect(textOf(replacement.followups[0])).toContain('Second question')
    expect(oldManager.notices()).toHaveLength(0)
  })
})

describe('managed handover', () => {
  it('gives the successor the durable board without the predecessor transcript', async () => {
    const { harness, managerId, topicId } = await firstEscalation()
    const predecessor = managerAgent(harness, managerId)
    predecessor.user('predecessor private note')
    const predecessorTranscript = predecessor.session.deriveMessages().map((message) => message.id)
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
    const successor = managerAgent(harness, successorId)
    const handover = successor.notices().find((message) => message.source.kind === 'coordinator')
    expect(handover).toBeDefined()
    const handoverText = textOf(handover)
    expect(handoverText).toContain('predecessor')
    expect(handoverText).toContain(topicId)
    expect(handoverText).toContain('Who builds the parser?')
    expect(handoverText).not.toContain('predecessor private note')
    expect(successor.session.deriveMessages()).toHaveLength(0)
    successor.drainInbox()
    expect(textOf(successor.session.deriveMessages()[0])).not.toContain('predecessor private note')
    // The predecessor's transcript stays intact in its own chat.
    expect(
      harness.agents
        .get(managerId)
        ?.session.deriveMessages()
        .map((m) => m.id),
    ).toEqual(predecessorTranscript)
  })

  it('omits handover and wake-up when the successor is outside the workspace', async () => {
    const { harness, managerId } = await firstEscalation()
    const predecessor = managerAgent(harness, managerId)
    predecessor.injections.length = 0
    predecessor.followups.length = 0
    const originalPin = harness.workspaceRegistry.pinSession.bind(harness.workspaceRegistry)
    harness.workspaceRegistry.pinSession = async (sessionId) => {
      await originalPin(sessionId)
      if (sessionId !== managerId) harness.workingDirectory.set(sessionId, OTHER_WORKSPACE)
    }
    harness.tokenMeter.setRatio(managerId, 0.85)
    await harness.coordinator.evaluate()
    const successorId = harness.board.currentManager(WORKSPACE)?.sessionId ?? ''
    expect(successorId).not.toBe(managerId)
    expect(harness.board.managerOf(managerId)?.status).toBe('retired')
    const successor = managerAgent(harness, successorId)
    expect(successor.injections).toHaveLength(0)
    expect(successor.followups).toHaveLength(0)
    expect(successor.notices()).toHaveLength(0)
    expect(harness.agents.scopes.get(successorId)?.boardText() ?? '').not.toContain('Open topics:')
    expect(predecessor.notices()).toHaveLength(0)
  })
})

describe('live board authority', () => {
  it('withholds live board context from a moved manager even before retirement', async () => {
    const harness = await createHarness()
    const a = harness.root('root-a', { status: 'running' })
    harness.root('root-b', { status: 'running' })
    const first = await harness.escalate(a, 'Who builds the parser?', 'parser')
    const managerId = first.coordinator ?? ''
    const manager = managerAgent(harness, managerId)
    manager.user('user constraint kept in old chat')
    const scope = harness.agents.scopes.get(managerId)
    expect(scope).toBeDefined()
    expect(scope?.boardText()).toContain(first.topicId ?? '')
    const transcriptBefore = manager.session.deriveMessages().map((message) => message.id)
    const noticesBefore = manager.notices().length

    harness.workingDirectory.set(managerId, OTHER_WORKSPACE)
    const movedText = scope?.boardText() ?? ''
    expect(movedText).not.toContain(first.topicId ?? '')
    expect(movedText).not.toContain('Open topics:')

    await harness.coordinator.managerUnavailable(managerId)
    expect(harness.board.managerOf(managerId)?.status).toBe('retired')
    const second = await harness.escalate(a, 'Who reviews the new parser?', 'build')
    expect(second.kind).toBe('escalated')
    expect(second.coordinator).not.toBe(managerId)
    const successorScope = harness.agents.scopes.get(second.coordinator ?? '')
    expect(successorScope?.boardText()).toContain(second.topicId ?? '')
    expect(successorScope?.boardText()).toContain('Who reviews the new parser?')

    harness.workingDirectory.set(managerId, WORKSPACE)
    const retiredText = scope?.boardText() ?? ''
    expect(retiredText).not.toContain(second.topicId ?? '')
    expect(retiredText).not.toContain('Who reviews the new parser?')
    expect(retiredText).not.toContain('Open topics:')
    expect(manager.session.deriveMessages().map((message) => message.id)).toEqual(transcriptBefore)
    expect(manager.notices().length).toBe(noticesBefore)
    expect(harness.workspaceRegistry.archivedSessionIds).not.toContain(managerId)
  })

  it('withholds live board context from a retired manager that stayed in the workspace', async () => {
    const harness = await createHarness()
    const a = harness.root('root-a', { status: 'running' })
    harness.root('root-b', { status: 'running' })
    const first = await harness.escalate(a, 'Who builds the parser?', 'parser')
    const managerId = first.coordinator ?? ''
    const manager = managerAgent(harness, managerId)
    const scope = harness.agents.scopes.get(managerId)
    expect(scope?.boardText()).toContain(first.topicId ?? '')
    const transcriptBefore = manager.session.deriveMessages().map((message) => message.id)

    harness.workspaceRegistry.archivedSessionIds.push(managerId)
    const second = await harness.escalate(a, 'Who reviews?', 'build')
    expect(second.kind).toBe('escalated')
    expect(second.coordinator).not.toBe(managerId)
    expect(harness.agents.get(managerId)).toBeDefined()
    const oldText = scope?.boardText() ?? ''
    expect(oldText).not.toContain(first.topicId ?? '')
    expect(oldText).not.toContain(second.topicId ?? '')
    expect(oldText).not.toContain('Who reviews?')
    expect(oldText).not.toContain('Open topics:')
    const successorScope = harness.agents.scopes.get(second.coordinator ?? '')
    expect(successorScope?.boardText()).toContain(second.topicId ?? '')
    expect(manager.session.deriveMessages().map((message) => message.id)).toEqual(transcriptBefore)
  })

  it('withholds the board when the current manager has no live agent', async () => {
    const harness = await createHarness()
    const a = harness.root('root-a')
    harness.root('root-b', { status: 'running' })
    const first = await harness.escalate(a, 'Who builds?', 'parser')
    const managerId = first.coordinator ?? ''
    const scope = harness.agents.scopes.get(managerId)
    expect(scope?.boardText()).toContain(first.topicId ?? '')
    harness.agents.live.delete(managerId)
    const text = scope?.boardText() ?? ''
    expect(text).not.toContain(first.topicId ?? '')
    expect(text).not.toContain('Open topics:')
  })
})

describe('concurrent escalation publication', () => {
  it('keeps concurrent undispatched questions open when the selected coordinator moves', async () => {
    const harness = await createHarness()
    const a = harness.root('root-a', { status: 'running' })
    const b = harness.root('root-b', { status: 'running' })
    const gate = harness.storage.pausePutOnce('topics')
    const pendingA = harness.escalate(a, 'First question', 'parser')
    await gate.reached
    const firstManagerId = harness.agents.created[0]?.agent.session.id
    if (firstManagerId === undefined) throw new Error('the first coordinator was not created')
    const movedManager = managerAgent(harness, firstManagerId)
    harness.workingDirectory.set(firstManagerId, OTHER_WORKSPACE)
    const pendingB = harness.escalate(b, 'Second question', 'build')
    gate.release()
    const [first, second] = await Promise.all([pendingA, pendingB])

    expect(first.kind).toBe('escalated')
    expect(second.kind).toBe('escalated')
    expect(first.coordinator).toBeDefined()
    expect(first.coordinator).not.toBe(firstManagerId)
    expect(second.coordinator).toBe(first.coordinator)
    const open = harness.board.openTopics(WORKSPACE)
    expect(open).toHaveLength(2)
    expect(open.map((topic) => topic.id).sort()).toEqual(
      [first.topicId ?? '', second.topicId ?? ''].sort(),
    )
    expect(open.every((topic) => topic.status === 'open')).toBe(true)
    expect(open.find((topic) => topic.id === first.topicId)).toMatchObject({
      question: 'First question',
      participants: ['root-a', 'root-b'],
    })
    expect(open.find((topic) => topic.id === second.topicId)).toMatchObject({
      question: 'Second question',
      participants: ['root-b', 'root-a'],
    })
    expect(harness.board.managerOf(firstManagerId)?.status).toBe('retired')
    expect(harness.board.currentManager(WORKSPACE)?.sessionId).toBe(first.coordinator)
    expect(harness.board.decisions()).toHaveLength(0)
    expect(movedManager.notices()).toHaveLength(0)
    const successor = managerAgent(harness, first.coordinator ?? '')
    const delivered = noticeTexts(successor.notices())
    expect(delivered.some((text) => text.includes(first.topicId ?? ''))).toBe(true)
    expect(delivered.some((text) => text.includes(second.topicId ?? ''))).toBe(true)
    for (const topicId of [first.topicId ?? '', second.topicId ?? '']) {
      expect(
        harness.board.messagesFor(topicId).filter((message) => message.kind === 'question'),
      ).toHaveLength(1)
    }
  })
})
