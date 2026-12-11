import { describe, expect, it } from 'vitest'
import { COORDINATOR_PROMPT_NAME, COORDINATOR_QUESTION_REFUSAL } from '../src/host/scope.ts'
import {
  createHarness,
  FakeAgent,
  FakeAgents,
  FakeScope,
  type Harness,
  WORKSPACE,
} from './host-harness.ts'

/**
 * Role and guard for a manager resumed outside the plugin: an ordinary chat
 * reopen, or a manager already live when the plugin loads, must get the
 * coordinator composition before it is handed a topic.
 */

function textOf(message: { content: readonly unknown[] }): string {
  return message.content
    .map((block) =>
      typeof block === 'object' && block !== null && 'text' in block
        ? String((block as { text: unknown }).text)
        : '',
    )
    .join('')
}

function assertComposed(scope: FakeScope | undefined): void {
  expect(scope).toBeDefined()
  expect(scope?.guardDenial('ask_user_question')).toBe(COORDINATOR_QUESTION_REFUSAL)
  expect(scope?.guardDenial('read')).toBeUndefined()
  expect(scope?.contexts[0]?.name).toBe(COORDINATOR_PROMPT_NAME)
  expect(scope?.contexts[0]?.text()).toContain('workspace coordinator')
}

describe('manager composition on an externally resumed Agent', () => {
  it('composes a manager already live when the plugin loads', async () => {
    const first = await createHarness()
    const a = first.root('root-a')
    first.root('root-b')
    const outcome = await first.escalate(a, 'Who builds the parser?', 'parser')
    const managerId = outcome.coordinator ?? ''
    expect(managerId).not.toBe('')

    // The same persisted board opens in a Host where the manager is already
    // live, as after an ordinary chat resume before the plugin row mounted.
    const agents = new FakeAgents()
    const revived = new FakeAgent(managerId)
    const scope = new FakeScope()
    revived.ctx = scope
    agents.add(revived)
    const restarted = await createHarness({
      storage: first.storage,
      hostId: first.hostId,
      agents,
    })

    expect(restarted.board.currentManager(WORKSPACE)?.sessionId).toBe(managerId)
    assertComposed(scope)
  })

  it('composes a manager resumed by ordinary chat before handing it a topic', async () => {
    const harness = await createHarness()
    const a = harness.root('root-a')
    const b = harness.root('root-b')
    const first = await harness.escalate(a, 'Who builds the parser?', 'parser')
    const managerId = first.coordinator ?? ''
    expect(first.kind).toBe('escalated')

    // The user reopened the manager's chat outside the plugin: the Agent is live
    // again with a fresh empty scope, as a stock agents.resume leaves it.
    harness.agents.live.delete(managerId)
    const revived = new FakeAgent(managerId)
    const scope = new FakeScope()
    revived.ctx = scope
    harness.agents.add(revived)

    const second = await harness.escalate(b, 'Who reviews it?', 'build')
    expect(second.kind).toBe('escalated')
    expect(second.coordinator).toBe(managerId)
    assertComposed(scope)
    // The topic reached the revived Agent only after its coordinator scope was set.
    expect(
      revived.notices().some((message) => textOf(message).includes(second.topicId ?? '')),
    ).toBe(true)
  })
})

describe('user constraint in the coordinator chat', () => {
  it('keeps a user-typed constraint in the coordinator chat and still decides', async () => {
    const harness: Harness = await createHarness()
    const a = harness.root('root-a')
    harness.root('root-b')
    const outcome = await harness.escalate(a, 'Who builds the parser?', 'parser')
    const manager = harness.agents.get(outcome.coordinator ?? '')
    if (manager === undefined) throw new Error('the coordinator agent is not live')

    // The user types a constraint into the coordinator's own chat: it arrives as
    // an ordinary user-sourced message, not as a coordinator notice or a reply.
    const constraint = 'Assign the parser to root-a; it owns that module.'
    manager.user(constraint)
    // The constraint and the plugin's topic notice both enter the coordinator's
    // next-turn input; only the notice carries the coordinator source.
    const input = manager.takeTurnInput()
    const userMessages = input.filter((message) => message.source?.kind === 'user')
    expect(userMessages.map((message) => textOf(message))).toEqual([constraint])
    const notices = input.filter((message) => message.source?.kind === 'coordinator')
    expect(notices.length).toBeGreaterThan(0)
    for (const notice of notices) expect(textOf(notice)).not.toContain(constraint)
    const scope = harness.agents.scopes.get(manager.session.id)
    expect(scope?.guardDenial('ask_user_question')).toBe(COORDINATOR_QUESTION_REFUSAL)

    // The coordinator continues autonomously from the constraint.
    const decided = await harness.decide(manager, outcome.topicId ?? '', {
      holder: 'root-a',
      outcome: 'root-a builds the parser',
    })
    expect(decided.settled).toBe(true)
  })
})
