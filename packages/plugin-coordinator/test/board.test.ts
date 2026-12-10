import { describe, expect, it } from 'vitest'
import {
  BOARD_DOMAIN_NAME,
  BOARD_DOMAIN_VERSION,
  Board,
  boardDomainName,
  claimKey,
  profileHostId,
} from '../src/host/board.ts'
import { createHarness, FakeStorageDomain, START, WORKSPACE } from './host-harness.ts'

const HOST = 'desktop'

const manager = {
  sessionId: 'coordinator-1',
  workspace: WORKSPACE,
  number: 1,
  status: 'current' as const,
  roots: ['root-a', 'root-b'],
  generation: 1,
  openedAt: START,
  lastActivityAt: START,
  failures: 0,
  rotationPending: false,
}

const topic = {
  id: 'topic-1',
  workspace: WORKSPACE,
  asker: 'root-a',
  question: 'Who builds the parser?',
  resource: 'parser',
  participants: ['root-a', 'root-b'],
  openedAt: START,
  status: 'open' as const,
}

describe('durable coordinator board', () => {
  it('declares one named storage domain per Host profile and its tables', () => {
    expect(BOARD_DOMAIN_NAME).toBe('dsh-studio-coordinator')
    expect(BOARD_DOMAIN_VERSION).toBe(1)
    expect(boardDomainName('desktop')).toBe('dsh-studio-coordinator-desktop')
    expect(boardDomainName('Web')).toBe('dsh-studio-coordinator-web')
    expect(boardDomainName('')).toBe('dsh-studio-coordinator')
    expect(profileHostId({ name: 'web' })).toBe('web')
    expect(profileHostId({ name: '  ' })).toBe('default')
    expect(profileHostId(undefined)).toBe('default')
    expect([...Board.tables]).toEqual([
      'managers',
      'topics',
      'decisions',
      'claims',
      'messages',
      'deliveries',
    ])
    expect(claimKey('/work/repo', 'parser')).toBe(JSON.stringify(['/work/repo', 'parser']))
  })

  it('adopts the pre-profile dsh-studio-coordinator board once', async () => {
    const storage = new FakeStorageDomain()
    const legacy = await Board.open(storage, '')
    await legacy.putManager(manager)
    await legacy.putTopic(topic)
    await legacy.putClaim({
      workspace: WORKSPACE,
      resource: 'parser',
      claims: [{ root: 'root-b', at: START }],
      holder: 'root-b',
      leasedAt: START + 1000,
      state: 'held',
    })
    await legacy.putMessage({
      id: 'message-legacy',
      topicId: topic.id,
      workspace: WORKSPACE,
      author: 'root-a',
      kind: 'question',
      text: topic.question,
      at: START,
    })
    await legacy.close()

    const desktop = await Board.open(storage, 'desktop')
    expect(desktop.currentManager(WORKSPACE)).toEqual(manager)
    expect(desktop.topic(topic.id)).toEqual(topic)
    expect(desktop.claim(WORKSPACE, 'parser')).toMatchObject({
      holder: 'root-b',
      leasedAt: START + 1000,
      state: 'held',
    })
    expect(desktop.messagesFor(topic.id)).toHaveLength(1)
    await desktop.close()

    // A second profile sharing the storage never adopts the same legacy board.
    const web = await Board.open(storage, 'web')
    expect(web.managers()).toHaveLength(0)
    expect(web.topics()).toHaveLength(0)
    await web.close()

    const reopened = await Board.open(storage, 'desktop')
    expect(reopened.currentManager(WORKSPACE)).toEqual(manager)
    expect(reopened.topic(topic.id)).toEqual(topic)
    await reopened.close()
  })

  it('reconstructs managers, topics, decisions, and leases with fresh Host state', async () => {
    const storage = new FakeStorageDomain()
    const first = await Board.open(storage, HOST)
    await first.putManager(manager)
    await first.putTopic(topic)
    await first.putDecision({
      id: 'decision-1',
      topicId: topic.id,
      workspace: WORKSPACE,
      decidedBy: 'coordinator',
      reason: 'decision',
      coordinator: manager.sessionId,
      holder: 'root-b',
      outcome: 'root-b holds parser.',
      at: START + 1000,
    })
    await first.putClaim({
      workspace: WORKSPACE,
      resource: 'parser',
      claims: [
        { root: 'root-a', at: START },
        { root: 'root-b', at: START },
      ],
      holder: 'root-b',
      leasedAt: START + 1000,
      state: 'held',
    })
    await first.putMessage({
      id: 'message-1',
      topicId: topic.id,
      workspace: WORKSPACE,
      author: 'root-a',
      kind: 'question',
      text: topic.question,
      at: START,
    })
    await first.close()

    // A second open is a fresh Host process reading the persisted records.
    const second = await Board.open(storage, HOST)
    expect(second.currentManager(WORKSPACE)).toEqual(manager)
    expect(second.openTopics(WORKSPACE)).toEqual([topic])
    expect(second.decisions(WORKSPACE)).toHaveLength(1)
    expect(second.messagesFor(topic.id)).toMatchObject([
      { id: 'message-1', author: 'root-a', kind: 'question', text: topic.question },
    ])
    expect(second.claim(WORKSPACE, 'parser')).toMatchObject({
      holder: 'root-b',
      state: 'held',
      leasedAt: START + 1000,
    })
    const rendered = second.render(WORKSPACE)
    expect(rendered).toContain('Session coordinator-1 (#1)')
    expect(rendered).toContain('root-b holds parser')
    expect(rendered).toContain('root-b')
    expect(rendered).toContain('Who builds the parser?')
    await second.close()
  })

  it('separates current managers, open topics, and closed outcomes', async () => {
    const storage = new FakeStorageDomain()
    const board = await Board.open(storage, HOST)
    await board.putManager(manager)
    await board.putManager({ ...manager, sessionId: 'coordinator-0', number: 2, status: 'retired' })
    await board.putTopic(topic)
    await board.putTopic({
      ...topic,
      id: 'topic-0',
      status: 'closed',
      reason: 'timeout',
      outcome: 'settled',
      decidedBy: 'fallback',
      closedAt: START,
    })
    expect(board.currentManagerIds()).toEqual(['coordinator-1'])
    expect(board.openTopics(WORKSPACE).map((entry) => entry.id)).toEqual(['topic-1'])
    expect(board.topics(WORKSPACE)).toHaveLength(2)
    await board.close()
  })

  it('writes through the domain so a restart preserves unanswered deadlines and leases', async () => {
    const harness = await createHarness()
    const root = harness.root('root-a')
    const peer = harness.root('root-b')
    const outcome = await harness.escalate(root, 'Who owns the build?', 'build')
    expect(outcome.kind).toBe('escalated')
    const managerRecord = harness.board.currentManager(WORKSPACE)
    expect(managerRecord).toBeDefined()

    const restarted = await harness.restart(START + 31 * 60_000)
    expect(restarted.board.currentManager(WORKSPACE)).toEqual(managerRecord)
    const recovered = restarted.board.openTopics(WORKSPACE)
    expect(recovered).toHaveLength(1)
    expect(recovered[0]?.openedAt).toBe(START)
    expect(restarted.board.claim(WORKSPACE, 'build')).toMatchObject({
      claims: [{ root: 'root-a', at: START }],
      state: 'unassigned',
    })
    expect(peer.notices().length).toBeGreaterThan(0)
  })
})
