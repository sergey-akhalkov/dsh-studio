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

const decision = {
  id: 'decision-1',
  topicId: topic.id,
  workspace: WORKSPACE,
  decidedBy: 'coordinator' as const,
  reason: 'decision' as const,
  coordinator: manager.sessionId,
  holder: 'root-b',
  outcome: 'root-b holds the parser for this turn.',
  at: START + 1000,
}

const claim = {
  workspace: WORKSPACE,
  resource: 'parser',
  claims: [{ root: 'root-b', at: START }],
  holder: 'root-b',
  leasedAt: START + 1000,
  state: 'held' as const,
}

const message = {
  id: 'message-legacy',
  topicId: topic.id,
  workspace: WORKSPACE,
  author: 'root-a',
  kind: 'question' as const,
  text: topic.question,
  at: START,
}

const delivery = {
  topicId: topic.id,
  sessionId: 'root-a',
  workspace: WORKSPACE,
  at: START,
  deliveredAt: START + 2000,
}

/** How many records a seeded domain still holds in one table. */
function tableSize(storage: FakeStorageDomain, domain: string, table: string): number {
  return storage.units.get(domain)?.tables.get(table)?.size ?? 0
}

/** One meta marker of a seeded or newly written domain. */
function metaValue(storage: FakeStorageDomain, domain: string, key: string): string | undefined {
  const record = storage.units.get(domain)?.tables.get('meta')?.get(key)
  return typeof record === 'object' && record !== null
    ? ((record as { value?: unknown }).value as string | undefined)
    : undefined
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

  it('adopts a legacy board only into the profile that recorded owning it', async () => {
    const storage = new FakeStorageDomain()
    storage.seed(BOARD_DOMAIN_NAME, {
      owner: HOST,
      managers: [manager],
      topics: [topic],
      decisions: [decision],
      claims: [claim],
      messages: [message],
      deliveries: [delivery],
    })

    // The first profile to start has no claim on a board it did not write, so it
    // neither copies nor clears it.
    const web = await Board.open(storage, 'web')
    expect(web.managers()).toHaveLength(0)
    expect(web.topics()).toHaveLength(0)
    await web.close()
    expect(tableSize(storage, BOARD_DOMAIN_NAME, 'managers')).toBe(1)
    expect(tableSize(storage, BOARD_DOMAIN_NAME, 'topics')).toBe(1)
    expect(tableSize(storage, BOARD_DOMAIN_NAME, 'claims')).toBe(1)

    // The owning profile adopts the whole board and retires the source.
    const desktop = await Board.open(storage, HOST)
    expect(desktop.currentManager(WORKSPACE)).toEqual(manager)
    expect(desktop.topic(topic.id)).toEqual(topic)
    expect(desktop.claim(WORKSPACE, 'parser')).toMatchObject({
      holder: 'root-b',
      leasedAt: START + 1000,
      state: 'held',
    })
    expect(desktop.messagesFor(topic.id)).toHaveLength(1)
    expect(desktop.delivery(topic.id, 'root-a')).toMatchObject({ deliveredAt: START + 2000 })
    await desktop.close()
    for (const table of Board.tables) {
      expect(tableSize(storage, BOARD_DOMAIN_NAME, table)).toBe(0)
    }
  })

  it('leaves a legacy board without a recorded owner untouched', async () => {
    const storage = new FakeStorageDomain()
    // A board written before the owner marker existed, exactly as the probe
    // leaves it on disk.
    const legacy = await Board.open(storage, '')
    await legacy.putManager(manager)
    await legacy.putTopic(topic)
    await legacy.putClaim(claim)
    await legacy.close()

    // Records written before the owner marker existed cannot be attributed: no
    // profile may take them, whichever starts first.
    for (const host of ['desktop', 'web']) {
      const board = await Board.open(storage, host)
      expect(board.managers()).toHaveLength(0)
      expect(board.topics()).toHaveLength(0)
      await board.close()
    }
    expect(tableSize(storage, BOARD_DOMAIN_NAME, 'managers')).toBe(1)
    expect(tableSize(storage, BOARD_DOMAIN_NAME, 'topics')).toBe(1)
    expect(tableSize(storage, BOARD_DOMAIN_NAME, 'claims')).toBe(1)
  })

  it("adopts the previous build's default-identity board for its owner", async () => {
    const storage = new FakeStorageDomain()
    storage.seed(boardDomainName('default'), {
      owner: HOST,
      managers: [manager],
      topics: [topic],
      claims: [claim],
    })

    const web = await Board.open(storage, 'web')
    expect(web.managers()).toHaveLength(0)
    await web.close()
    expect(tableSize(storage, boardDomainName('default'), 'topics')).toBe(1)

    const desktop = await Board.open(storage, HOST)
    expect(desktop.currentManager(WORKSPACE)).toEqual(manager)
    expect(desktop.claim(WORKSPACE, 'parser')).toMatchObject({ holder: 'root-b' })
    await desktop.close()
    expect(tableSize(storage, boardDomainName('default'), 'topics')).toBe(0)
  })

  it('finishes an interrupted legacy adoption without losing a lease', async () => {
    const storage = new FakeStorageDomain()
    storage.seed(BOARD_DOMAIN_NAME, {
      owner: HOST,
      managers: [manager],
      topics: [topic],
      claims: [claim],
      messages: [message],
    })

    // The first start is interrupted after the topic arrived but before the claim.
    storage.failPutOnce('claims')
    await expect(Board.open(storage, HOST)).rejects.toThrow('interrupted')
    // The target records the unfinished adoption and the source stays intact,
    // so the next start finishes the copy instead of skipping it for being non-empty.
    expect(metaValue(storage, boardDomainName(HOST), 'adoption')).toBe(BOARD_DOMAIN_NAME)
    expect(tableSize(storage, BOARD_DOMAIN_NAME, 'claims')).toBe(1)

    const reopened = await Board.open(storage, HOST)
    expect(reopened.currentManager(WORKSPACE)).toEqual(manager)
    expect(reopened.claim(WORKSPACE, 'parser')).toMatchObject({
      holder: 'root-b',
      leasedAt: START + 1000,
      state: 'held',
    })
    expect(reopened.messagesFor(topic.id)).toHaveLength(1)
    await reopened.close()
    expect(metaValue(storage, boardDomainName(HOST), 'adoption')).toBeUndefined()
    for (const table of Board.tables) {
      expect(tableSize(storage, BOARD_DOMAIN_NAME, table)).toBe(0)
    }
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
