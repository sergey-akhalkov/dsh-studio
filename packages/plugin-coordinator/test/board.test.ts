import { describe, expect, it } from 'vitest'
import {
  BOARD_DOMAIN_NAME,
  BOARD_DOMAIN_VERSION,
  Board,
  boardDomainName,
  claimKey,
  LEGACY_BOARD_DOMAIN_NAME,
  legacyBoardDomainName,
  legacyProfileHostId,
  profileHostId,
  type StorageServiceLike,
} from '../src/host/board.ts'
import { legacyBuildDomainName, seedLegacyBuild } from './fixtures/legacy-board.ts'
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
  outcome: 'root-b is recorded as holder of the parser.',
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

/** A storage that enforces the live backend's unit-name rule. */
function strictUnitNames(storage: FakeStorageDomain): StorageServiceLike {
  return {
    async open(spec) {
      if (!/^[a-z][a-z0-9_]*$/u.test(spec.name)) {
        throw new Error(`invalid unit name '${spec.name}'`)
      }
      return storage.open(spec)
    },
  }
}

describe('durable coordinator board', () => {
  it('declares one exact named storage domain per Host profile and its tables', () => {
    expect(BOARD_DOMAIN_NAME).toBe('dsh_studio_coordinator')
    expect(LEGACY_BOARD_DOMAIN_NAME).toBe('dsh-studio-coordinator')
    expect(BOARD_DOMAIN_VERSION).toBe(1)
    expect(boardDomainName('')).toBe(BOARD_DOMAIN_NAME)
    // The exact profile name, including a digest of it, is the identity: two
    // names that only look alike after normalization can never share a domain.
    for (const host of ['', 'desktop', 'web', 'qa-web', 'qa.web', 'Web', 'desktop-2']) {
      // The live storage backend accepts a unit name only when it matches this.
      expect(boardDomainName(host)).toMatch(/^[a-z][a-z0-9_]*$/)
    }
    expect(boardDomainName('qa.web')).not.toBe(boardDomainName('qa-web'))
    expect(boardDomainName('Web')).not.toBe(boardDomainName('web'))
    // The earlier build used the hyphenated readable name alone; the live
    // backend refuses it, so those domains are only migration probes.
    expect(legacyBoardDomainName('desktop')).toBe('dsh-studio-coordinator-desktop')
    expect(legacyBoardDomainName('qa.web')).toBe('dsh-studio-coordinator-qa-web')
    expect(legacyBoardDomainName('')).toBe(LEGACY_BOARD_DOMAIN_NAME)
    expect(legacyProfileHostId({ DSH_PROFILE: 'desktop' })).toBe('desktop')
    expect(legacyProfileHostId({ DSH_PROFILE: '  ' })).toBe('default')
    expect(legacyProfileHostId({})).toBe('default')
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
    // The build before this one named the domain from the readable identity and
    // recorded its profile as the owner.
    storage.seed(legacyBoardDomainName(HOST), {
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
    expect(tableSize(storage, legacyBoardDomainName(HOST), 'managers')).toBe(1)
    expect(tableSize(storage, legacyBoardDomainName(HOST), 'topics')).toBe(1)
    expect(tableSize(storage, legacyBoardDomainName(HOST), 'claims')).toBe(1)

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
      expect(tableSize(storage, legacyBoardDomainName(HOST), table)).toBe(0)
    }
  })

  it('leaves a legacy board without a recorded owner untouched', async () => {
    const storage = new FakeStorageDomain()
    // A board written before the owner marker existed, in the hyphenated
    // pre-profile base domain the earlier build used.
    storage.seed(LEGACY_BOARD_DOMAIN_NAME, {
      managers: [manager],
      topics: [topic],
      claims: [claim],
    })

    // The old base domain carries no identity that could verify a profile, so
    // no profile may take it, whichever starts first.
    for (const host of ['desktop', 'web']) {
      const board = await Board.open(storage, host)
      expect(board.managers()).toHaveLength(0)
      expect(board.topics()).toHaveLength(0)
      await board.close()
    }
    expect(tableSize(storage, LEGACY_BOARD_DOMAIN_NAME, 'managers')).toBe(1)
    expect(tableSize(storage, LEGACY_BOARD_DOMAIN_NAME, 'topics')).toBe(1)
    expect(tableSize(storage, LEGACY_BOARD_DOMAIN_NAME, 'claims')).toBe(1)
  })

  it('opens a fresh board when the live backend refuses every hyphenated legacy name', async () => {
    const storage = new FakeStorageDomain()
    // The live backend rejects the hyphenated legacy probes outright; they are
    // simply absent, not a reason to fail the start.
    const board = await Board.open(strictUnitNames(storage), HOST)
    expect(board.managers()).toHaveLength(0)
    await board.close()
    expect(metaValue(storage, boardDomainName(HOST), 'owner')).toBe(HOST)
    expect(storage.units.has(LEGACY_BOARD_DOMAIN_NAME)).toBe(false)
  })

  it('clears an interrupted adoption whose legacy domain name the live backend refuses', async () => {
    const storage = new FakeStorageDomain()
    storage.seed(boardDomainName(HOST), { owner: HOST })
    // A marker left by a storage that accepted the hyphenated name is stale on
    // a backend that refuses it; it must be dropped instead of failing startup.
    const unit = storage.units.get(boardDomainName(HOST))
    unit?.tables.get('meta')?.set('adoption', {
      key: 'adoption',
      value: LEGACY_BOARD_DOMAIN_NAME,
    })
    const board = await Board.open(strictUnitNames(storage), HOST)
    await board.close()
    expect(metaValue(storage, boardDomainName(HOST), 'adoption')).toBeUndefined()
  })

  it('upgrades a board left by build 1126eff79 for the profile whose identity named it', async () => {
    const storage = new FakeStorageDomain()
    // Exactly what 1126eff79 wrote under DSH_PROFILE=desktop: readable domain,
    // records, no meta table and no owner marker.
    const source = seedLegacyBuild(
      storage,
      { DSH_PROFILE: 'desktop' },
      {
        managers: [manager],
        topics: [topic],
        claims: [claim],
        messages: [message],
      },
    )
    expect(source).toBe(legacyBuildDomainName('desktop'))
    expect(metaValue(storage, source, 'owner')).toBeUndefined()

    // Another profile starting first neither claims nor copies it.
    const web = await Board.open(storage, 'web', 'web')
    expect(web.managers()).toHaveLength(0)
    await web.close()
    expect(metaValue(storage, source, 'owner')).toBeUndefined()
    expect(tableSize(storage, source, 'topics')).toBe(1)

    // The profile whose identity named the domain verifies and adopts it.
    const desktop = await Board.open(storage, 'desktop', 'desktop')
    expect(desktop.currentManager(WORKSPACE)).toEqual(manager)
    expect(desktop.claim(WORKSPACE, 'parser')).toMatchObject({ holder: 'root-b' })
    await desktop.close()
    expect(metaValue(storage, source, 'owner')).toBe('desktop')
    for (const table of Board.tables) {
      expect(tableSize(storage, source, table)).toBe(0)
    }
  })

  it("upgrades build 1126eff79's default-identity board for the upgrading profile", async () => {
    const storage = new FakeStorageDomain()
    // The build used `default` when DSH_PROFILE was unset; the board has no
    // owner marker to name the profile that now owns it.
    const source = seedLegacyBuild(
      storage,
      {},
      {
        managers: [manager],
        topics: [topic],
        claims: [claim],
        messages: [message],
      },
    )
    expect(source).toBe(legacyBoardDomainName('default'))
    expect(metaValue(storage, source, 'owner')).toBeUndefined()

    // A profile that did not run with the default identity leaves it alone.
    const web = await Board.open(storage, 'web', 'web')
    expect(web.managers()).toHaveLength(0)
    await web.close()
    expect(metaValue(storage, source, 'owner')).toBeUndefined()

    // The profile that upgrades from the default identity binds it and copies
    // it into its own exact domain.
    const desktop = await Board.open(storage, 'desktop', 'default')
    expect(desktop.currentManager(WORKSPACE)).toEqual(manager)
    expect(desktop.topic(topic.id)).toEqual(topic)
    await desktop.close()
    expect(metaValue(storage, source, 'owner')).toBe('desktop')
    expect(tableSize(storage, source, 'topics')).toBe(0)
  })

  it('never lets a colliding profile claim a board another profile already owns', async () => {
    // The build before this one recorded the profile on the readable domain.
    // The other profile must start on its own board and leave that owner in
    // place, in either launch order.
    for (const order of [
      ['qa.web', 'qa-web'],
      ['qa-web', 'qa.web'],
    ] as const) {
      const storage = new FakeStorageDomain()
      const source = legacyBoardDomainName('qa.web')
      storage.seed(source, {
        owner: 'qa.web',
        managers: [manager],
        topics: [topic],
        claims: [claim],
      })

      const boards = new Map<string, Board>()
      for (const host of order) {
        boards.set(host, await Board.open(storage, host, host))
      }
      const web = boards.get('qa.web')
      const hyphen = boards.get('qa-web')
      if (web === undefined || hyphen === undefined) throw new Error('the boards did not open')

      // The owner adopts its records into its exact domain.
      expect(web.currentManager(WORKSPACE)).toEqual(manager)
      expect(tableSize(storage, source, 'topics')).toBe(0)
      // The colliding profile never records itself owner of that domain.
      expect(hyphen.currentManager(WORKSPACE)).toBeUndefined()
      expect(metaValue(storage, source, 'owner')).toBe('qa.web')
      for (const board of boards.values()) await board.close()
    }
  })

  it('keeps independent colliding profiles on separate boards in both launch orders', async () => {
    // 1126eff79 normalized `qa.web` and `qa-web` onto one domain, so its
    // records could belong to either. The exact domains are separate, and the
    // lossy name can never claim the readable one.
    for (const order of [
      ['qa.web', 'qa-web'],
      ['qa-web', 'qa.web'],
    ] as const) {
      const storage = new FakeStorageDomain()
      const source = seedLegacyBuild(
        storage,
        { DSH_PROFILE: 'qa.web' },
        {
          managers: [manager],
          topics: [topic],
          claims: [claim],
        },
      )
      expect(source).toBe(legacyBoardDomainName('qa.web'))
      expect(source).toBe(legacyBoardDomainName('qa-web'))

      const boards = new Map<string, Board>()
      for (const host of order) {
        boards.set(host, await Board.open(storage, host, host))
      }
      const web = boards.get('qa.web')
      const hyphen = boards.get('qa-web')
      if (web === undefined || hyphen === undefined) throw new Error('the boards did not open')

      // Both profiles start; neither is refused by the other's board.
      expect(boardDomainName('qa.web')).not.toBe(boardDomainName('qa-web'))
      expect(metaValue(storage, boardDomainName('qa.web'), 'owner')).toBe('qa.web')
      // The lossy profile never sees the shared legacy records.
      expect(web.currentManager(WORKSPACE)).toBeUndefined()
      expect(web.topics()).toHaveLength(0)
      // The readable identity proves the old domain and adopts it exactly once.
      expect(hyphen.currentManager(WORKSPACE)).toEqual(manager)
      expect(hyphen.claim(WORKSPACE, 'parser')).toMatchObject({ holder: 'root-b' })
      expect(metaValue(storage, source, 'owner')).toBe('qa-web')
      expect(tableSize(storage, source, 'topics')).toBe(0)
      for (const board of boards.values()) await board.close()
    }
  })

  it('finishes an interrupted legacy adoption without losing a lease', async () => {
    const storage = new FakeStorageDomain()
    storage.seed(legacyBoardDomainName(HOST), {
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
    expect(metaValue(storage, boardDomainName(HOST), 'adoption')).toBe(legacyBoardDomainName(HOST))
    expect(tableSize(storage, legacyBoardDomainName(HOST), 'claims')).toBe(1)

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
      expect(tableSize(storage, legacyBoardDomainName(HOST), table)).toBe(0)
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
      outcome: 'root-b is recorded as holder of parser.',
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
    expect(rendered).toContain('root-b is recorded as holder of parser')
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

  it('renders the ten oldest open topics with their full bounded questions', async () => {
    const storage = new FakeStorageDomain()
    const board = await Board.open(storage, HOST)
    await board.putManager(manager)
    for (let index = 0; index < 11; index += 1) {
      await board.putTopic({
        ...topic,
        id: `topic-${String(index)}`,
        openedAt: START + index,
        question: `Question ${String(index)}: ${'detail '.repeat(100)}`,
      })
    }
    const rendered = board.render(WORKSPACE)
    expect(rendered).toContain('Open topics: 11')
    expect(rendered).toContain('topic-0')
    expect(rendered).toContain('topic-9')
    expect(rendered).not.toContain('topic-10')
    expect(rendered).toContain('detail '.repeat(90))
    await board.close()
  })

  it('allocates a strictly later decision time after a repeated or backward clock reading', async () => {
    const storage = new FakeStorageDomain()
    const board = await Board.open(storage, HOST)
    await board.putDecision({ ...decision, at: START + 10 })
    expect(board.nextDecisionAt(WORKSPACE, START + 10)).toBe(START + 11)
    expect(board.nextDecisionAt(WORKSPACE, START)).toBe(START + 11)
    await board.putClaim({ ...claim, leasedAt: START + 20 })
    expect(board.nextDecisionAt(WORKSPACE, START + 20)).toBe(START + 21)
    await board.close()
  })

  it('writes through the domain so a restart preserves unanswered deadlines and leases', async () => {
    const harness = await createHarness()
    const root = harness.root('root-a')
    const peer = harness.root('root-b', { status: 'running' })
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
