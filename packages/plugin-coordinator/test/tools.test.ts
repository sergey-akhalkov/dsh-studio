import { describe, expect, it } from 'vitest'
import { coordinatorToolDefinition } from '../src/host/index.ts'
import { AUTHORITY_LINE } from '../src/host/lifecycle.ts'
import { COORDINATOR_PROMPT_NAME, COORDINATOR_QUESTION_REFUSAL } from '../src/host/scope.ts'
import { createHarness, type FakeAgent, type Harness, WORKSPACE } from './host-harness.ts'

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
    harness.root('root-b')
    const result = (await tool.execute(
      { action: 'escalate', question: 'Who builds?', resource: 'parser' },
      {
        agent: a,
        signal: new AbortController().signal,
      },
    )) as { text: string }
    expect(result.text).toContain('escalated to coordinator Session')
    await expect(
      tool.execute({ action: 'nope' }, { agent: a, signal: new AbortController().signal }),
    ).rejects.toThrow('action must be')
  })

  it('delivers the topic to the idle coordinator and idle peers with the custom source', async () => {
    const harness = await createHarness()
    const a = harness.root('root-a')
    const b = harness.root('root-b')
    const outcome = await harness.escalate(a, 'Who builds the parser?', 'parser')
    expect(outcome.kind).toBe('escalated')
    const manager = managerAgent(harness, outcome.coordinator)
    expect(manager.followups).toHaveLength(1)
    const notice = manager.followups[0]
    expect(notice?.source).toMatchObject({ kind: 'coordinator', form: 'notice' })
    expect(texts([notice as never])[0]).toContain(outcome.topicId ?? '')
    expect(texts([notice as never])[0]).toContain('decide')
    // The peer receives one opening notice; the asker receives the tool result only.
    expect(b.followups).toHaveLength(1)
    expect(a.followups).toHaveLength(0)
    expect(b.followups[0]?.source).toMatchObject({ kind: 'coordinator' })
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
    // The idle asker got a follow-up turn.
    expect(a.followups.length).toBeGreaterThan(0)
    expect(texts(a.followups).some((text) => text.includes('root-a builds the parser'))).toBe(true)
  })

  it('gives the coordinator prompt its role and treats user text as a constraint', async () => {
    const harness = await createHarness()
    const a = harness.root('root-a')
    harness.root('root-b')
    const outcome = await harness.escalate(a, 'Who builds the parser?', 'parser')
    const scope = harness.agents.scopes.get(outcome.coordinator ?? '')
    expect(scope).toBeDefined()
    const context = scope?.contexts[0]
    expect(context?.name).toBe(COORDINATOR_PROMPT_NAME)
    const text = context?.text() ?? ''
    expect(text).toContain('workspace coordinator')
    expect(text).toContain('external constraint')
    expect(text).toContain('Never ask the user a question')
    expect(text).toContain('Board:')
    expect(text).toContain(outcome.topicId ?? '')
  })

  it('scopes the ask_user_question guard to the coordinator agent', async () => {
    const harness = await createHarness()
    const a = harness.root('root-a')
    harness.root('root-b')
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
    harness.root('root-b')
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
    harness.root('root-b')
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
    harness.root('root-b')
    const outcome = await harness.escalate(a, 'Who builds the parser?', 'parser')
    const manager = managerAgent(harness, outcome.coordinator)
    const refused = await harness.decide(manager, outcome.topicId ?? '', {
      holder: 'root-stranger',
    })
    expect(refused.settled).toBe(false)
    expect(harness.board.topic(outcome.topicId ?? '')?.status).toBe('open')
  })
})
