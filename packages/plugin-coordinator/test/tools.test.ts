import { describe, expect, it } from 'vitest'
import { coordinatorToolDefinition } from '../src/host/index.ts'
import { AUTHORITY_LINE } from '../src/host/lifecycle.ts'
import { COORDINATOR_PROMPT_NAME, COORDINATOR_QUESTION_REFUSAL } from '../src/host/scope.ts'
import {
  createHarness,
  FakeAgent,
  type Harness,
  OTHER_WORKSPACE,
  WORKSPACE,
} from './host-harness.ts'

/** The tool boundary, notices, scoped guard, and bounded authority. */

function managerAgent(harness: Harness, sessionId: string | undefined): FakeAgent {
  const agent = harness.agents.get(sessionId ?? '')
  if (agent === undefined) throw new Error('the coordinator agent is not live')
  return agent
}

function texts(messages: readonly { content: readonly unknown[] }[]): string[] {
  return messages.map((message) =>
    message.content
      .map((block) =>
        typeof block === 'object' && block !== null && 'text' in block
          ? String((block as { text: unknown }).text)
          : '',
      )
      .join(''),
  )
}

describe('coordinator tool and notices', () => {
  it('registers one tool with both actions and a canonical text output', async () => {
    const harness = await createHarness()
    const tool = coordinatorToolDefinition(harness.coordinator)
    expect(tool.name).toBe('coordinator')
    expect(tool.parameters).toMatchObject({ required: ['action'] })
    expect(tool.output.render({}, { text: 'hello' })).toEqual([{ type: 'text', text: 'hello' }])
    const a = harness.root('root-a')
    const b = harness.root('root-b', { status: 'running' })
    const result = (await tool.execute(
      { action: 'escalate', question: 'Who builds?', resource: 'parser' },
      {
        agent: a,
        signal: new AbortController().signal,
      },
    )) as { text: string }
    expect(result.text).toContain('escalated to coordinator Session')
    expect(b.injections).toHaveLength(1)
    await expect(
      tool.execute({ action: 'nope' }, { agent: a, signal: new AbortController().signal }),
    ).rejects.toThrow('action must be')
  })

  it('describes running-only peer eligibility and the no peers result', async () => {
    const harness = await createHarness()
    const tool = coordinatorToolDefinition(harness.coordinator)
    expect(tool.description).toContain('other running roots in the same workspace and Host')
    expect(tool.description).toContain('coordinator managers are excluded')
    expect(tool.description).toContain('`no peers`')
    expect(tool.description).toContain('Only the escalating root becomes a claimant')
    expect(tool.description).toContain('does not block other roots from acting')
    expect(tool.parameters).toMatchObject({
      required: ['action'],
      additionalProperties: false,
    })
    expect(tool.output.render({}, { text: 'hello' })).toEqual([{ type: 'text', text: 'hello' }])
  })

  it('returns exactly no peers when every other live root is idle', async () => {
    const harness = await createHarness()
    const a = harness.root('root-a')
    const b = harness.root('root-b')
    const c = harness.root('root-c', { workspace: OTHER_WORKSPACE, status: 'running' })
    const tool = coordinatorToolDefinition(harness.coordinator)
    const result = await tool.execute(
      { action: 'escalate', question: 'Who builds?', resource: 'parser' },
      { agent: a, signal: new AbortController().signal },
    )
    expect(result).toEqual({ text: 'no peers' })
    expect(JSON.stringify(result)).toBe('{"text":"no peers"}')
    expect(harness.board.managers()).toHaveLength(0)
    expect(harness.board.topics()).toHaveLength(0)
    expect(harness.board.claim(WORKSPACE, 'parser')).toBeUndefined()
    expect(harness.agents.created).toHaveLength(0)
    expect(harness.agents.resumed).toHaveLength(0)
    expect(a.notices()).toHaveLength(0)
    expect(b.notices()).toHaveLength(0)
    expect(c.notices()).toHaveLength(0)
  })

  it('delivers the topic to the idle coordinator and injects running peers with the custom source', async () => {
    const harness = await createHarness()
    const a = harness.root('root-a')
    const b = harness.root('root-b', { status: 'running' })
    const outcome = await harness.escalate(a, 'Who builds the parser?', 'parser')
    expect(outcome.kind).toBe('escalated')
    const manager = managerAgent(harness, outcome.coordinator)
    expect(manager.followups).toHaveLength(1)
    expect(manager.injections).toHaveLength(0)
    const notice = manager.followups[0]
    expect(notice?.source).toMatchObject({ kind: 'coordinator', form: 'notice' })
    expect(texts([notice as never])[0]).toContain(outcome.topicId ?? '')
    expect(texts([notice as never])[0]).toContain('decide')
    // A running peer receives one injected opening notice; the asker receives the tool result only.
    expect(b.injections).toHaveLength(1)
    expect(b.followups).toHaveLength(0)
    expect(b.injections[0]?.source).toMatchObject({ kind: 'coordinator', form: 'notice' })
    expect(texts([b.injections[0] as never])[0]).toContain(outcome.topicId ?? '')
    expect(a.followups).toHaveLength(0)
    expect(a.injections).toHaveLength(0)
  })

  it('excludes idle roots from peer selection and records no pending opening notice', async () => {
    const harness = await createHarness()
    const a = harness.root('root-a')
    const b = harness.root('root-b', { status: 'running' })
    const c = harness.root('root-c')
    const outcome = await harness.escalate(a, 'Who builds the parser?', 'parser')
    expect(outcome.kind).toBe('escalated')
    expect(harness.board.topic(outcome.topicId ?? '')?.participants).toEqual(['root-a', 'root-b'])
    expect(b.injections).toHaveLength(1)
    expect(c.injections).toHaveLength(0)
    expect(c.followups).toHaveLength(0)
    expect(c.notices()).toHaveLength(0)
    expect(harness.board.deliveries()).toHaveLength(0)
  })

  it('selects only other running roots in the same workspace and Host as peers', async () => {
    const harness = await createHarness()
    const asker = harness.root('root-a', { status: 'running' })
    const running = harness.root('root-b', { status: 'running' })
    const idle = harness.root('root-c', { status: 'idle' })
    const elsewhere = harness.root('root-d', { status: 'running', workspace: OTHER_WORKSPACE })
    const child = harness.agents.add(
      new FakeAgent('child', 'running', { parentSession: 'root-a', origin: 'subagent' }),
    )
    harness.workingDirectory.set('child', WORKSPACE)
    harness.subagents.roots.set('child', 'root-a')
    const outcome = await harness.escalate(asker, 'Who builds the parser?', 'parser')
    expect(outcome.kind).toBe('escalated')
    expect(harness.board.topic(outcome.topicId ?? '')).toMatchObject({
      participants: ['root-a', 'root-b'],
    })
    expect(harness.board.claim(WORKSPACE, 'parser')?.claims.map((entry) => entry.root)).toEqual([
      'root-a',
    ])
    expect(running.injections).toHaveLength(1)
    expect(idle.notices()).toHaveLength(0)
    expect(elsewhere.notices()).toHaveLength(0)
    expect(child.notices()).toHaveLength(0)
    expect(asker.injections).toHaveLength(0)
    expect(asker.followups).toHaveLength(0)
  })

  it('keeps peer eligibility independent of pinning', async () => {
    for (const pins of [['root-b'], ['root-c']] as const) {
      const harness = await createHarness()
      const a = harness.root('root-a')
      const idle = harness.root('root-b', { status: 'idle' })
      const running = harness.root('root-c', { status: 'running' })
      harness.workspaceRegistry.pinned.push(...pins)
      const outcome = await harness.escalate(a, 'Who builds the parser?', 'parser')
      expect(outcome.kind).toBe('escalated')
      expect(harness.board.topic(outcome.topicId ?? '')?.participants).toEqual(['root-a', 'root-c'])
      expect(idle.notices()).toHaveLength(0)
      expect(running.injections).toHaveLength(1)
    }
  })

  it('skips the opening notice for a peer that becomes idle during publication', async () => {
    const harness = await createHarness()
    const a = harness.root('root-a')
    const b = harness.root('root-b', { status: 'running' })
    const gate = harness.storage.pausePutOnce('topics')
    const pending = harness.escalate(a, 'Who builds the parser?', 'parser')
    await gate.reached
    b.status = 'idle'
    gate.release()
    const outcome = await pending
    expect(outcome.kind).toBe('escalated')
    expect(b.injections).toHaveLength(0)
    expect(b.followups).toHaveLength(0)
    expect(b.notices()).toHaveLength(0)
    expect(harness.board.topic(outcome.topicId ?? '')?.participants).toEqual(['root-a', 'root-b'])
    expect(harness.board.deliveries()).toHaveLength(0)
  })

  it('skips the opening notice for a running peer that leaves the workspace during publication', async () => {
    const harness = await createHarness()
    const a = harness.root('root-a', { status: 'running' })
    const b = harness.root('root-b', { status: 'running' })
    const gate = harness.storage.pausePutOnce('topics')
    const pending = harness.escalate(a, 'Who builds the parser?', 'parser')
    await gate.reached
    harness.workingDirectory.set('root-b', OTHER_WORKSPACE)
    gate.release()
    const outcome = await pending
    expect(outcome.kind).toBe('escalated')
    expect(b.status).toBe('running')
    expect(b.injections).toHaveLength(0)
    expect(b.followups).toHaveLength(0)
    expect(b.notices()).toHaveLength(0)
    expect(harness.board.topic(outcome.topicId ?? '')?.participants).toEqual(['root-a', 'root-b'])
    expect(harness.board.deliveries()).toHaveLength(0)
  })

  it('injects the outcome into a working root and follows up to an idle one', async () => {
    const harness = await createHarness()
    const a = harness.root('root-a')
    const b = harness.root('root-b', { status: 'running' })
    const outcome = await harness.escalate(a, 'Who builds the parser?', 'parser')
    const manager = managerAgent(harness, outcome.coordinator)
    const decided = await harness.decide(manager, outcome.topicId ?? '', {
      holder: 'root-a',
      outcome: 'root-a builds the parser',
    })
    expect(decided.settled).toBe(true)
    expect(b.injections.length).toBeGreaterThan(0)
    // root-b was working, so the outcome arrived as injected context.
    const injected = texts(b.injections)
    expect(injected.some((text) => text.includes('root-a builds the parser'))).toBe(true)
    expect(injected.some((text) => text.includes(AUTHORITY_LINE))).toBe(true)
    expect(b.followups).toHaveLength(0)
    // The idle asker got a follow-up turn.
    expect(a.followups.length).toBeGreaterThan(0)
    expect(a.injections).toHaveLength(0)
    expect(texts(a.followups).some((text) => text.includes('root-a builds the parser'))).toBe(true)
  })

  it('gives the coordinator prompt its role and treats user text as a constraint', async () => {
    const harness = await createHarness()
    const a = harness.root('root-a')
    harness.root('root-b', { status: 'running' })
    const outcome = await harness.escalate(a, 'Who builds the parser?', 'parser')
    const scope = harness.agents.scopes.get(outcome.coordinator ?? '')
    expect(scope).toBeDefined()
    const context = scope?.contexts[0]
    expect(context?.name).toBe(COORDINATOR_PROMPT_NAME)
    const text = context?.text() ?? ''
    expect(text).toContain('workspace coordinator')
    expect(text).toContain('external constraint')
    expect(text).toContain('Never ask the user a question')
    expect(text).toContain('Decisions and recorded holders are advisory')
    expect(text).toContain('Board:')
    expect(text).toContain(outcome.topicId ?? '')
  })

  it('scopes the ask_user_question guard to the coordinator agent', async () => {
    const harness = await createHarness()
    const a = harness.root('root-a')
    harness.root('root-b', { status: 'running' })
    const outcome = await harness.escalate(a, 'Who builds the parser?', 'parser')
    const scope = harness.agents.scopes.get(outcome.coordinator ?? '')
    expect(scope).toBeDefined()
    expect(scope?.guardDenial('ask_user_question')).toBe(COORDINATOR_QUESTION_REFUSAL)
    expect(scope?.guardDenial('read')).toBeUndefined()
    expect(scope?.guardDenial('coordinator')).toBeUndefined()
  })

  it('records the decision, the lease, and the outcome before notifying roots', async () => {
    const harness = await createHarness()
    const a = harness.root('root-a')
    harness.root('root-b', { status: 'running' })
    const outcome = await harness.escalate(a, 'Who builds the parser?', 'parser')
    const manager = managerAgent(harness, outcome.coordinator)
    const decided = await harness.decide(manager, outcome.topicId ?? '', {
      holder: 'root-a',
      outcome: 'root-a holds parser',
    })
    expect(decided.settled).toBe(true)
    expect(harness.board.topic(outcome.topicId ?? '')).toMatchObject({
      status: 'closed',
      reason: 'decision',
      holder: 'root-a',
      outcome: 'root-a holds parser',
      decidedBy: outcome.coordinator,
    })
    expect(harness.board.claim(WORKSPACE, 'parser')).toMatchObject({
      holder: 'root-a',
      state: 'held',
    })
    expect(harness.board.decisions(WORKSPACE)).toHaveLength(1)
    expect(harness.board.decisions(WORKSPACE)[0]).toMatchObject({
      decidedBy: 'coordinator',
      reason: 'decision',
      holder: 'root-a',
      outcome: 'root-a holds parser',
    })
    expect(harness.board.messagesFor(outcome.topicId ?? '').map((message) => message.kind)).toEqual(
      ['question', 'outcome'],
    )
    expect(decided.text).toContain(AUTHORITY_LINE)
  })

  it('refuses a decision from a root and a decision on a settled topic', async () => {
    const harness = await createHarness()
    const a = harness.root('root-a')
    harness.root('root-b', { status: 'running' })
    const outcome = await harness.escalate(a, 'Who builds the parser?', 'parser')
    const refused = await harness.decide(a, outcome.topicId ?? '', { outcome: 'mine' })
    expect(refused.settled).toBe(false)
    expect(harness.board.decisions(WORKSPACE)).toHaveLength(0)
    const manager = managerAgent(harness, outcome.coordinator)
    expect(
      (await harness.decide(manager, outcome.topicId ?? '', { outcome: 'first' })).settled,
    ).toBe(true)
    const late = await harness.decide(manager, outcome.topicId ?? '', { outcome: 'second' })
    expect(late.settled).toBe(false)
    expect(harness.board.decisions(WORKSPACE)).toHaveLength(1)
    expect(harness.board.topic(outcome.topicId ?? '')?.outcome).toBe('first')
  })

  it('rejects a holder that holds no claim on the disputed resource', async () => {
    const harness = await createHarness()
    const a = harness.root('root-a')
    harness.root('root-b', { status: 'running' })
    const outcome = await harness.escalate(a, 'Who builds the parser?', 'parser')
    const manager = managerAgent(harness, outcome.coordinator)
    const refused = await harness.decide(manager, outcome.topicId ?? '', {
      holder: 'root-stranger',
    })
    expect(refused.settled).toBe(false)
    expect(harness.board.topic(outcome.topicId ?? '')?.status).toBe('open')
  })

  it('excludes a live retired manager from peer selection and opening notices', async () => {
    const harness = await createHarness()
    const a = harness.root('root-a', { status: 'running' })
    const b = harness.root('root-b', { status: 'running' })
    const first = await harness.escalate(a, 'First question', 'parser')
    const managerId = first.coordinator ?? ''
    const retired = managerAgent(harness, managerId)
    await harness.coordinator.managerUnavailable(managerId)
    expect(harness.board.managerOf(managerId)?.status).toBe('retired')
    expect(harness.agents.get(managerId)).toBeDefined()
    retired.status = 'running'
    retired.injections.length = 0
    retired.followups.length = 0
    retired.drainInbox()

    const second = await harness.escalate(b, 'Second question', 'build')
    expect(second.kind).toBe('escalated')
    expect(harness.board.topic(second.topicId ?? '')?.participants).toEqual(['root-b', 'root-a'])
    expect(harness.board.topic(second.topicId ?? '')?.participants).not.toContain(managerId)
    expect(retired.notices()).toHaveLength(0)
  })

  it('injects an opening notice into the current live peer after its agent instance is replaced', async () => {
    const harness = await createHarness()
    const a = harness.root('root-a', { status: 'running' })
    const b = harness.root('root-b', { status: 'running' })
    const gate = harness.storage.pausePutOnce('topics')
    const pending = harness.escalate(a, 'Who builds the parser?', 'parser')
    await gate.reached
    b.status = 'idle'
    const replacement = new FakeAgent('root-b', 'running')
    harness.agents.add(replacement)
    await harness.coordinator.adopt(replacement)
    gate.release()
    const outcome = await pending
    expect(outcome.kind).toBe('escalated')
    expect(harness.board.topic(outcome.topicId ?? '')?.participants).toEqual(['root-a', 'root-b'])
    expect(b.injections).toHaveLength(0)
    expect(b.followups).toHaveLength(0)
    expect(replacement.injections).toHaveLength(1)
    expect(texts(replacement.injections)[0]).toContain('opened for parser')
  })
})
