import { existsSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { HubCapabilityManager } from '../src/host/mesh/capability.js'
import { Connector } from '../src/host/mesh/connector.js'
import type { HubRpc } from '../src/host/mesh/connector-interactions.js'
import {
  EmergencyJournal,
  type EmergencyJournalCommand,
  EmergencyJournalError,
  type EmergencyJournalFs,
  OverlayHubStateMachine,
} from '../src/host/mesh/emergency-journal.js'
import { Hub, type HubTelegram } from '../src/host/mesh/hub.js'
import { applyHubCommand } from '../src/host/mesh/model.js'
import {
  type ConnectorEvent,
  emptyHubState,
  type HubCommand,
  type InteractionReport,
  interactionKey,
  topicKey,
} from '../src/host/mesh/protocol.js'
import type {
  SessionControllerLike,
  SessionLike,
  SessionsLike,
  SessionTitleLike,
} from '../src/host/surfaces.js'
import type { TelegramMessage, TelegramUpdate } from '../src/host/telegram-client.js'

const cleanups: (() => void)[] = []
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup()
})

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-emergency-journal-'))
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

function fakeClock(startMono = 0, startWall = 10_000) {
  let mono = startMono
  let wall = startWall
  return {
    nowMono: () => mono,
    nowWall: () => wall,
    advance(ms: number) {
      mono += ms
      wall += ms
    },
  }
}

function fakeLogger() {
  return { info() {}, warn() {}, debug() {}, error() {} }
}

function questionReport(callRef = '0123456789abcdef'): InteractionReport {
  return {
    nodeId: 'desk',
    sessionId: 's1',
    title: 'Desk task',
    callRef,
    copyId: 'abcdef',
    createdAt: 100,
    expiresAt: 10_000,
    payload: {
      kind: 'question',
      questions: [
        {
          id: 'q1',
          question: 'Choose?',
          options: [{ label: 'A' }, { label: 'B' }],
          multiSelect: false,
          approvalIntent: false,
        },
      ],
    },
  }
}

class JournalTelegram implements HubTelegram {
  readonly updates: TelegramUpdate[] = []
  readonly sent: { text: string; threadId?: number }[] = []
  private nextId = 100
  async getMe() {
    return { id: 99, username: 'dsh_mesh_bot' }
  }
  async getChatMemberCount() {
    return 2
  }
  async getChatMember(_chatId: number, userId: number) {
    return { status: userId === 99 ? 'administrator' : 'member', user: { id: userId } }
  }
  async getUpdates(
    _offset: number | undefined,
    _timeoutSec: number,
    signal?: AbortSignal,
  ): Promise<TelegramUpdate[]> {
    await new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, 10)
      signal?.addEventListener(
        'abort',
        () => {
          clearTimeout(timer)
          resolve()
        },
        { once: true },
      )
    })
    return this.updates.splice(0)
  }
  async sendMessage(
    chatId: number,
    text: string,
    options: { threadId?: number } = {},
  ): Promise<TelegramMessage> {
    this.sent.push({
      text,
      ...(options.threadId === undefined ? {} : { threadId: options.threadId }),
    })
    return { message_id: this.nextId++, chat: { id: chatId } }
  }
  async editMessageText() {
    return true
  }
  async answerCallbackQuery() {
    return true
  }
  async createForumTopic() {
    return { message_thread_id: 500 }
  }
  async editForumTopic() {
    return true
  }
}

async function waitFor(condition: () => boolean, timeoutMs = 3000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (!condition()) {
    if (Date.now() > deadline) throw new Error('waitFor timed out')
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
}

function makeEmergencyHub(options: {
  readonly stateDir: string
  readonly node?: string
  readonly clock?: ReturnType<typeof fakeClock>
  readonly timeoutMs?: number
  readonly telegram?: JournalTelegram
}) {
  const clock = options.clock ?? fakeClock()
  const node = options.node ?? 'desk'
  const journal = new EmergencyJournal({ stateDir: options.stateDir, nodeId: node })
  const base = { state: emptyHubState() }
  const managers: HubCapabilityManager[] = []
  const manager = new HubCapabilityManager({
    localNodeId: node,
    initialVoters: [node, 'laptop'],
    timeoutMs: options.timeoutMs ?? 100,
    stateDir: options.stateDir,
    journal,
    baseState: () => base.state,
    activeLeader: () => null,
    refreshIntervalMs: 0,
    nowMono: clock.nowMono,
    nowWall: clock.nowWall,
    logger: fakeLogger(),
  })
  managers.push(manager)
  const overlay = new OverlayHubStateMachine(journal, () => base.state)
  const telegram = options.telegram ?? new JournalTelegram()
  const peers = {
    localNodeId: node,
    nodeIds: () => [node],
    call: async () => {
      throw new Error('unexpected connector call')
    },
  }
  const hub = new Hub({
    nodeId: node,
    ownerId: 7,
    chatId: -1001,
    pollTimeoutSec: 1,
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, Math.min(ms, 8))),
    state: overlay,
    leadership: manager.leadership(),
    proposer: manager.proposer(),
    peers,
    telegram,
    logger: fakeLogger(),
  })
  return { clock, journal, base, manager, overlay, telegram, hub }
}

describe('Telegram emergency Hub durable journal', () => {
  it('persists updates before advancing the offset and restores them after a crash', () => {
    const stateDir = tempDir()
    const journal = new EmergencyJournal({ stateDir, nodeId: 'desk' })
    const base = emptyHubState()
    const updates: TelegramUpdate[] = [
      {
        update_id: 10,
        message: {
          message_id: 10,
          chat: { id: -1001, type: 'supergroup' },
          from: { id: 7 },
          text: 'hello',
        },
      },
    ]
    journal.stage({ type: 'tg.receive', updates, nextOffset: 11 }, base)
    const document = JSON.parse(readFileSync(journal.path, 'utf8')) as Record<string, unknown>
    expect(document.confirmedOffset).toBe(11)
    expect(document.updates).toHaveLength(1)
    expect(document.commands).toHaveLength(1)

    const reloaded = new EmergencyJournal({ stateDir, nodeId: 'desk' })
    const state = reloaded.stateFor(base)
    expect(state.telegramFetchOffset).toBe(11)
    expect(state.pendingUpdates.map((update) => update.update_id)).toEqual([10])
    expect(reloaded.pendingCount).toBe(1)
    expect(reloaded.status(base).confirmedOffset).toBe(11)
  })

  it('fails durable writes explicitly without advancing state or claiming storage', () => {
    const stateDir = tempDir()
    const base = emptyHubState()
    const failingFs: EmergencyJournalFs = {
      exists: () => false,
      readFile: () => '',
      writeFile: () => {
        throw new Error('disk full')
      },
      rename: () => undefined,
    }
    const journal = new EmergencyJournal({
      stateDir,
      nodeId: 'desk',
      fs: failingFs,
    })
    let caught: unknown
    try {
      journal.stage(
        {
          type: 'tg.receive',
          updates: [{ update_id: 1 }],
          nextOffset: 2,
        },
        base,
      )
    } catch (error) {
      caught = error
    }
    expect(caught).toBeInstanceOf(EmergencyJournalError)
    expect((caught as EmergencyJournalError).code).toBe('durable-write-failed')
    expect(journal.pendingCount).toBe(0)
    expect(journal.status(base).writeFailures).toBe(1)
    expect(journal.status(base).lastWriteError).toContain('disk full')
    expect(journal.stateFor(base).telegramFetchOffset).toBeUndefined()

    const corruptDir = tempDir()
    writeFileSync(join(corruptDir, 'hub-emergency-desk.json'), '{broken')
    const broken = new EmergencyJournal({ stateDir: corruptDir, nodeId: 'desk' })
    expect(broken.isHealthy).toBe(false)
    expect(broken.status().loadError).toBeDefined()
    expect(() => broken.stage({ type: 'hub.bind', chatId: 1, ownerId: 1 }, base)).toThrow(
      EmergencyJournalError,
    )
  })

  it('restores overlays across offset, topic, interaction, outbox, action, draft and attention commands', () => {
    const stateDir = tempDir()
    const journal = new EmergencyJournal({ stateDir, nodeId: 'desk' })
    const base = emptyHubState()
    const report = questionReport()
    const event: ConnectorEvent = {
      id: 'desk:s1:seq:1:assistant',
      nodeId: 'desk',
      kind: 'assistant',
      sessionId: 's1',
      seq: 1,
      text: 'hi',
      createdAt: 1,
    }
    const commands: HubCommand[] = [
      { type: 'hub.bind', chatId: -1001, ownerId: 7 },
      { type: 'tg.receive', updates: [{ update_id: 20 }], nextOffset: 21 },
      {
        type: 'topic.bind',
        topic: {
          nodeId: 'desk',
          sessionId: 's1',
          threadId: 55,
          title: 'Desk task',
          createdAt: 1,
          state: 'active',
        },
      },
      { type: 'interaction.report', report, threadId: 55, title: 'Desk task' },
      {
        type: 'outbox.enqueue',
        items: [
          {
            id: 'notice-1',
            kind: 'send',
            chatId: -1001,
            threadId: 55,
            text: 'notice',
            purpose: 'notice',
            priority: 1,
            createdAt: 2,
          },
        ],
      },
      {
        type: 'actions.register',
        actions: { act1: { kind: 'select-session', nodeId: 'desk', sessionId: 's1' } },
      },
      { type: 'draft.set', key: 'owner', draft: { id: 'owner', stage: 'idea', updatedAt: 3 } },
      {
        type: 'attention.add',
        item: {
          id: 'attn-1',
          kind: 'question',
          nodeId: 'desk',
          sessionId: 's1',
          text: 'needs attention',
          createdAt: 4,
        },
      },
      { type: 'events.ingest', events: [event] },
      {
        type: 'outbox.claim',
        id: 'notice-1',
        nodeId: 'desk',
        term: 1,
        epoch: 1,
      },
      {
        type: 'outbox.settle',
        id: 'notice-1',
        status: 'sent',
        messageId: 900,
      },
      {
        type: 'outbox.enqueue',
        items: [
          {
            id: 'pending-2',
            kind: 'send',
            chatId: -1001,
            threadId: 55,
            text: 'pending',
            purpose: 'notice',
            priority: 2,
            createdAt: 5,
          },
        ],
      },
    ]
    for (const command of commands) journal.stage(command, base)
    const before = journal.stateFor(base)
    expect(before.telegramFetchOffset).toBe(21)
    expect(before.topics[topicKey('desk', 's1')]?.threadId).toBe(55)
    expect(before.interactions[interactionKey('desk', report.callRef)]?.state).toBe('open')
    expect(before.actions.act1).toBeDefined()
    expect(before.drafts.owner?.stage).toBe('idea')
    expect(before.attention).toHaveLength(2)
    expect(before.seenEventIds).toEqual([event.id])
    expect(before.completedOutboxIds).toContain('notice-1')
    expect(before.outbox.some((item) => item.id === 'pending-2')).toBe(true)

    const document = JSON.parse(readFileSync(journal.path, 'utf8')) as Record<string, unknown>
    for (const field of [
      'updates',
      'confirmedOffset',
      'events',
      'outbox',
      'topics',
      'interactions',
      'actions',
      'drafts',
      'attention',
      'commands',
    ]) {
      expect(document[field]).toBeDefined()
    }

    const restored = new EmergencyJournal({ stateDir, nodeId: 'desk' })
    expect(restored.stateFor(base)).toEqual(before)
    expect(restored.pendingCommands().map((record) => record.command.type)).toEqual(
      commands.map((command) => command.type),
    )
  })

  it('restores an uncertain notification after reload and retries with a possible duplicate', async () => {
    const stateDir = tempDir()
    const clock = fakeClock()
    const first = makeEmergencyHub({ stateDir, clock })
    first.journal.stage({ type: 'hub.bind', chatId: -1001, ownerId: 7 }, first.base.state)
    first.journal.stage(
      {
        type: 'outbox.enqueue',
        items: [
          {
            id: 'uncertain-1',
            kind: 'send',
            chatId: -1001,
            text: 'notification',
            purpose: 'message',
            priority: 1,
            createdAt: 1,
          },
        ],
      },
      first.base.state,
    )
    first.journal.stage(
      {
        type: 'outbox.claim',
        id: 'uncertain-1',
        nodeId: 'desk',
        term: 1,
        epoch: 1,
      },
      first.base.state,
    )
    // Simulate a crash right after the claim while the send outcome is unknown.
    const reloadClock = fakeClock()
    const reloaded = makeEmergencyHub({ stateDir, clock: reloadClock })
    expect(reloaded.overlay.state.outbox[0]).toMatchObject({
      id: 'uncertain-1',
      status: 'sending',
    })
    reloadClock.advance(100)
    await reloaded.manager.refresh()
    expect(reloaded.manager.ownership().mode).toBe('emergency')
    reloaded.hub.start()
    cleanups.push(() => reloaded.hub.stop())
    await waitFor(() => reloaded.telegram.sent.some((entry) => entry.text === 'notification'))
    await waitFor(() => reloaded.overlay.state.outbox.length === 0)
    expect(reloaded.telegram.sent.filter((entry) => entry.text === 'notification')).toHaveLength(1)
    expect(
      reloaded.overlay.state.attention.some((item) => item.id === 'delivery:uncertain-1'),
    ).toBe(true)
  })

  it('returns the recorded outcome for a replayed target command without executing it again', async () => {
    const dir = tempDir()
    const sessionsMap = new Map<string, SessionLike>()
    const live: SessionLike = {
      id: 'live-1',
      header: {},
      snapshotEvents: () => [],
    }
    sessionsMap.set(live.id, live)
    const prompts: string[] = []
    const controller: SessionControllerLike = {
      list: async () => ({ items: [] }),
      prompt: async (request) => {
        prompts.push(request.requestId)
        return { accepted: true }
      },
      cancel: () => ({ accepted: true }),
      resolveAgent: async () => ({ error: { code: 'session/not-found' } }),
      async create(request) {
        return { sessionId: request.sessionId ?? 'created-1' }
      },
    }
    const sessions: SessionsLike = {
      get: (id) => sessionsMap.get(id),
      flush: async () => true,
    }
    const sessionTitle: SessionTitleLike = { get: () => ({ title: 'Live task' }) }
    const hub: HubRpc = {
      call: async () => ({ accepted: [] }) as never,
    }
    const connector = new Connector({
      nodeId: 'desk',
      statePath: join(dir, 'connector.json'),
      hub,
      controller,
      sessions,
      sessionTitle,
      now: () => 100,
    })
    const first = await connector.prompt({
      requestId: 'mesh-prompt-1-1-1',
      sessionId: 'live-1',
      text: 'hello',
    })
    const replay = await connector.prompt({
      requestId: 'mesh-prompt-1-1-1',
      sessionId: 'live-1',
      text: 'hello',
    })
    expect(first).toEqual({ accepted: true, outcome: 'delivered' })
    expect(replay).toEqual(first)
    expect(prompts).toEqual(['mesh-prompt-1-1-1'])

    const createdFirst = await connector.create({ requestId: 'mesh-new-1-1-1' })
    const createdReplay = await connector.create({ requestId: 'mesh-new-1-1-1' })
    expect(createdReplay).toEqual(createdFirst)
  })

  it('replays staged commands into Raft in deterministic order before serving and keeps the unconfirmed branch', async () => {
    const stateDir = tempDir()
    const clock = fakeClock()
    const journal = new EmergencyJournal({ stateDir, nodeId: 'desk' })
    const base = { state: emptyHubState() }
    const proposals: HubCommand[] = []
    let leader = false
    let rejectRaft = false
    const manager = new HubCapabilityManager({
      localNodeId: 'desk',
      initialVoters: ['desk', 'laptop'],
      timeoutMs: 100,
      stateDir,
      journal,
      baseState: () => base.state,
      activeLeader: () => (leader ? { nodeId: 'desk', term: 5, epoch: 2 } : null),
      proposeRaft: async (command) => {
        if (rejectRaft) throw new Error('Raft unavailable')
        proposals.push(command)
        base.state = applyHubCommand(base.state, command)
      },
      refreshIntervalMs: 0,
      nowMono: clock.nowMono,
      nowWall: clock.nowWall,
      logger: fakeLogger(),
    })
    await manager.refresh()
    clock.advance(100)
    await manager.refresh()
    expect(manager.ownership().mode).toBe('emergency')
    await manager.proposer().propose({ type: 'hub.bind', chatId: -1001, ownerId: 7 })
    await manager.proposer().propose({
      type: 'topic.bind',
      topic: {
        nodeId: 'desk',
        sessionId: 's1',
        threadId: 88,
        title: 'Emergency topic',
        createdAt: 1,
        state: 'active',
      },
    })
    await manager.proposer().propose({
      type: 'outbox.enqueue',
      items: [
        {
          id: 'emergency-note',
          kind: 'send',
          chatId: -1001,
          text: 'emergency',
          purpose: 'message',
          priority: 2,
          createdAt: 2,
        },
      ],
    })
    const ordered = journal.pendingCommands().map((record) => record.id)
    expect(ordered).toHaveLength(3)

    // A newer replicated branch appeared while the node was in emergency mode.
    base.state = applyHubCommand(base.state, {
      type: 'topic.bind',
      topic: {
        nodeId: 'desk',
        sessionId: 's1',
        threadId: 77,
        title: 'Committed topic',
        createdAt: 1,
      },
    })
    leader = true
    rejectRaft = true
    await manager.refresh()
    expect(manager.ownership().servingAllowed).toBe(false)
    expect(journal.pendingCount).toBe(3)
    const overlay = journal.stateFor(base.state)
    expect(overlay.topics[topicKey('desk', 's1')]?.threadId).toBe(77)
    expect(overlay.supersededTopics.some((topic) => topic.threadId === 88)).toBe(true)
    expect(overlay.outbox.some((item) => item.id === 'emergency-note')).toBe(true)

    rejectRaft = false
    await manager.refresh()
    expect(manager.ownership()).toMatchObject({
      mode: 'raft-leader',
      localIsOwner: true,
      servingAllowed: true,
    })
    expect(journal.pendingCount).toBe(0)
    expect(proposals.map((command) => command.type)).toEqual([
      'hub.bind',
      'topic.bind',
      'outbox.enqueue',
    ])
    expect(base.state.boundChatId).toBe(-1001)
    expect(base.state.topics[topicKey('desk', 's1')]?.threadId).toBe(77)
    expect(base.state.supersededTopics.some((topic) => topic.threadId === 88)).toBe(true)
    expect(base.state.outbox.some((item) => item.id === 'emergency-note')).toBe(true)
  })

  it('replays the journal to the current remote owner in deterministic order', async () => {
    const stateDir = tempDir()
    const clock = fakeClock()
    const journal = new EmergencyJournal({ stateDir, nodeId: 'desk' })
    const base = { state: emptyHubState() }
    const replayed: string[][] = []
    let remoteLeader = false
    const connected = new HubCapabilityManager({
      localNodeId: 'desk',
      initialVoters: ['desk', 'laptop'],
      timeoutMs: 100,
      stateDir,
      journal,
      baseState: () => base.state,
      activeLeader: () => (remoteLeader ? { nodeId: 'laptop', term: 2, epoch: 1 } : null),
      refreshIntervalMs: 0,
      nowMono: clock.nowMono,
      nowWall: clock.nowWall,
      replayToOwner: async (owner, commands) => {
        expect(owner).toBe('laptop')
        replayed.push(commands.map((record) => record.id))
        return {
          accepted: commands.map((record) => record.id),
          raftApplied: [],
        }
      },
      logger: fakeLogger(),
    })
    await connected.refresh()
    clock.advance(100)
    await connected.refresh()
    expect(connected.ownership().mode).toBe('emergency')
    await connected.proposer().propose({ type: 'hub.bind', chatId: -1001, ownerId: 7 })
    await connected.proposer().propose({
      type: 'outbox.enqueue',
      items: [
        {
          id: 'remote-replay',
          kind: 'send',
          chatId: -1001,
          text: 'x',
          purpose: 'message',
          priority: 1,
          createdAt: 1,
        },
      ],
    })
    remoteLeader = true
    await connected.refresh()
    expect(replayed).toHaveLength(1)
    expect(replayed[0]).toEqual(
      [...journal.allCommands()]
        .sort((left, right) => left.id.localeCompare(right.id))
        .slice(0, 2)
        .map((record) => record.id),
    )
    expect(journal.pendingCount).toBe(2)
    expect(
      journal
        .pendingCommands()
        .every((record) => record.status === 'forwarded' && record.forwardedTo === 'laptop'),
    ).toBe(true)
    const kept = journal.stateFor(base.state)
    expect(kept.boundChatId).toBe(-1001)
    expect(kept.outbox.some((item) => item.id === 'remote-replay')).toBe(true)
  })

  it('keeps a forwarded branch until Raft confirmation and preserves it on both Hub handles', async () => {
    const stateDirA = tempDir()
    const stateDirB = tempDir()
    const clockA = fakeClock()
    const clockB = fakeClock()
    const timeoutMs = 100
    const journalA = new EmergencyJournal({ stateDir: stateDirA, nodeId: 'laptop' })
    const journalB = new EmergencyJournal({ stateDir: stateDirB, nodeId: 'desk' })
    const baseA = { state: emptyHubState() }
    const baseB = { state: emptyHubState() }
    journalB.setTopicPriority(() => 1)
    journalB.stage({ type: 'hub.bind', chatId: -1001, ownerId: 7 }, baseB.state)
    journalB.stage(
      {
        type: 'topic.bind',
        topic: {
          nodeId: 'desk',
          sessionId: 's1',
          threadId: 200,
          title: 'Emergency topic',
          createdAt: 1,
          state: 'active',
        },
      },
      baseB.state,
    )
    const managerA = new HubCapabilityManager({
      localNodeId: 'laptop',
      initialVoters: ['laptop', 'desk'],
      timeoutMs,
      stateDir: stateDirA,
      journal: journalA,
      baseState: () => baseA.state,
      activeLeader: () => null,
      refreshIntervalMs: 0,
      nowMono: clockA.nowMono,
      nowWall: clockA.nowWall,
      logger: fakeLogger(),
    })
    clockA.advance(timeoutMs)
    await managerA.refresh()
    expect(managerA.ownership()).toMatchObject({
      mode: 'emergency',
      ownerNodeId: 'laptop',
      localIsOwner: true,
      servingAllowed: true,
    })
    let leaderB: { readonly nodeId: string; readonly term: number; readonly epoch: number } | null =
      null
    const proposals: HubCommand[] = []
    const managerB = new HubCapabilityManager({
      localNodeId: 'desk',
      initialVoters: ['laptop', 'desk'],
      timeoutMs,
      stateDir: stateDirB,
      journal: journalB,
      baseState: () => baseB.state,
      activeLeader: () => leaderB,
      proposeRaft: async (command) => {
        proposals.push(command)
        baseB.state = applyHubCommand(baseB.state, command)
      },
      exchange: { exchange: async () => managerA.exchangePayload() },
      refreshIntervalMs: 0,
      nowMono: clockB.nowMono,
      nowWall: clockB.nowWall,
      replayToOwner: async (owner, records) => {
        expect(owner).toBe('laptop')
        return await managerA.acceptReplay(records)
      },
      logger: fakeLogger(),
    })
    clockB.advance(timeoutMs)
    await managerB.refresh()
    expect(managerB.ownership()).toMatchObject({
      mode: 'emergency',
      ownerNodeId: 'laptop',
      localIsOwner: false,
      servingAllowed: false,
    })
    expect(journalA.pendingCount).toBe(2)
    expect(journalA.stateFor(baseA.state).topics[topicKey('desk', 's1')]?.threadId).toBe(200)
    expect(journalB.pendingCount).toBe(2)
    expect(
      journalB
        .pendingCommands()
        .every((record) => record.status === 'forwarded' && record.forwardedTo === 'laptop'),
    ).toBe(true)
    const overlayB = journalB.stateFor(baseB.state)
    expect(overlayB.boundChatId).toBe(-1001)
    expect(overlayB.topics[topicKey('desk', 's1')]?.threadId).toBe(200)
    expect(baseB.state.boundChatId).toBeUndefined()

    // The receiver keeps the durable copy even if the sender disappears.
    clockA.advance(timeoutMs)
    await managerA.refresh()
    expect(journalA.stateFor(baseA.state).topics[topicKey('desk', 's1')]?.threadId).toBe(200)

    // Only Raft application confirms the forwarded branch; it is replayed before normal serving.
    leaderB = { nodeId: 'desk', term: 5, epoch: 2 }
    await managerB.refresh()
    expect(proposals.map((command) => command.type)).toEqual(['hub.bind', 'topic.bind'])
    expect(journalB.pendingCount).toBe(0)
    expect(baseB.state.boundChatId).toBe(-1001)
    expect(baseB.state.topics[topicKey('desk', 's1')]?.threadId).toBe(200)
    expect(managerB.ownership()).toMatchObject({
      mode: 'raft-leader',
      localIsOwner: true,
      servingAllowed: true,
    })
  })

  it('blocks receiver I/O across foreign replay and keeps the barrier across error and re-transfer', async () => {
    const stateDir = tempDir()
    const clock = fakeClock()
    const base = { state: emptyHubState() }
    const journal = new EmergencyJournal({ stateDir, nodeId: 'laptop' })
    let releaseFirst: (() => void) | undefined
    let gateOpen = false
    let failSecond = true
    let proposeCount = 0
    const manager = new HubCapabilityManager({
      localNodeId: 'laptop',
      initialVoters: ['laptop', 'desk'],
      timeoutMs: 100,
      stateDir,
      journal,
      baseState: () => base.state,
      activeLeader: () => ({ nodeId: 'laptop', term: 4, epoch: 1 }),
      proposeRaft: async (command) => {
        proposeCount += 1
        if (!gateOpen && proposeCount === 1) {
          await new Promise<void>((resolve) => {
            releaseFirst = resolve
          })
        }
        if (failSecond && proposeCount === 2) throw new Error('raft unavailable')
        base.state = applyHubCommand(base.state, command)
      },
      refreshIntervalMs: 0,
      nowMono: clock.nowMono,
      nowWall: clock.nowWall,
      logger: fakeLogger(),
    })
    await manager.refresh()
    expect(manager.ownership()).toMatchObject({
      mode: 'raft-leader',
      localIsOwner: true,
      servingAllowed: true,
    })
    const records = [
      {
        id: 'desk:000000000001',
        seq: 1,
        recordedAt: 1,
        status: 'staged' as const,
        command: { type: 'tg.receive' as const, updates: [{ update_id: 1 }], nextOffset: 2 },
      },
      {
        id: 'desk:000000000002',
        seq: 2,
        recordedAt: 2,
        status: 'staged' as const,
        command: { type: 'tg.consume' as const, updateIds: [1] },
      },
    ]
    const firstAttempt = manager.acceptReplay(records)
    await waitFor(() => releaseFirst !== undefined)
    expect(manager.leadership().isActiveLeader()).toBe(false)
    expect(manager.ownership().servingAllowed).toBe(false)
    await expect(
      manager.proposer().propose({ type: 'hub.bind', chatId: -1, ownerId: 7 }),
    ).rejects.toMatchObject({ code: 'not-leader' })
    gateOpen = true
    releaseFirst?.()
    await expect(firstAttempt).rejects.toThrow('raft unavailable')
    expect(manager.leadership().isActiveLeader()).toBe(false)
    expect(manager.ownership().servingAllowed).toBe(false)
    expect(journal.pendingCount).toBeGreaterThan(0)
    expect(base.state.telegramFetchOffset).toBe(2)

    failSecond = false
    const retry = await manager.acceptReplay(records)
    expect(retry.accepted).toEqual(records.map((record) => record.id))
    expect(retry.raftApplied).toEqual(records.map((record) => record.id))
    expect(manager.leadership().isActiveLeader()).toBe(true)
    expect(manager.ownership().servingAllowed).toBe(true)
    expect(journal.pendingCount).toBe(0)
    expect(base.state.telegramFetchOffset).toBe(2)
    expect(base.state.pendingUpdates).toEqual([])
  })

  it('serializes overlapping acceptReplay RPCs and clears the barrier only after retry completes', async () => {
    const stateDir = tempDir()
    const clock = fakeClock()
    const base = { state: emptyHubState() }
    const journal = new EmergencyJournal({ stateDir, nodeId: 'laptop' })
    let rejectFirst: ((error: Error) => void) | undefined
    let releaseSecond: (() => void) | undefined
    let calls = 0
    const manager = new HubCapabilityManager({
      localNodeId: 'laptop',
      initialVoters: ['laptop', 'desk'],
      timeoutMs: 100,
      stateDir,
      journal,
      baseState: () => base.state,
      activeLeader: () => ({ nodeId: 'laptop', term: 4, epoch: 1 }),
      proposeRaft: async (command) => {
        calls += 1
        if (calls === 1) {
          await new Promise<void>((_resolve, reject) => {
            rejectFirst = reject
          })
          return
        }
        if (calls === 2) {
          await new Promise<void>((resolve) => {
            releaseSecond = resolve
          })
        }
        base.state = applyHubCommand(base.state, command)
      },
      refreshIntervalMs: 0,
      nowMono: clock.nowMono,
      nowWall: clock.nowWall,
      logger: fakeLogger(),
    })
    await manager.refresh()
    const records = [
      {
        id: 'desk:000000000011',
        seq: 11,
        recordedAt: 1,
        status: 'staged' as const,
        command: { type: 'hub.bind' as const, chatId: -1001, ownerId: 7 },
      },
      {
        id: 'desk:000000000012',
        seq: 12,
        recordedAt: 2,
        status: 'staged' as const,
        command: { type: 'tg.receive' as const, updates: [{ update_id: 5 }], nextOffset: 6 },
      },
    ]
    const first = manager.acceptReplay(records)
    await waitFor(() => rejectFirst !== undefined)
    expect(manager.leadership().isActiveLeader()).toBe(false)
    const second = manager.acceptReplay(records)
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(calls).toBe(1)
    expect(manager.leadership().isActiveLeader()).toBe(false)
    await expect(
      manager.proposer().propose({ type: 'hub.bind', chatId: -1, ownerId: 1 }),
    ).rejects.toMatchObject({ code: 'not-leader' })

    rejectFirst?.(new Error('raft timeout'))
    await expect(first).rejects.toThrow('raft timeout')
    await waitFor(() => releaseSecond !== undefined)
    expect(manager.leadership().isActiveLeader()).toBe(false)
    expect(manager.ownership().servingAllowed).toBe(false)
    expect(base.state.boundChatId).toBeUndefined()
    releaseSecond?.()
    const ack = await second
    expect(ack.accepted).toEqual(records.map((record) => record.id))
    expect(ack.raftApplied).toEqual(records.map((record) => record.id))
    expect(manager.leadership().isActiveLeader()).toBe(true)
    expect(manager.ownership().servingAllowed).toBe(true)
    expect(journal.pendingCount).toBe(0)
    expect(base.state.boundChatId).toBe(-1001)
    expect(base.state.telegramFetchOffset).toBe(6)
  })

  it('persists reconciliation identity across failed replay, retry and restart', async () => {
    const stateDir = tempDir()
    const clock = fakeClock()
    const base = { state: emptyHubState() }
    const journal = new EmergencyJournal({ stateDir, nodeId: 'desk' })
    journal.stage(
      {
        type: 'topic.bind',
        topic: {
          nodeId: 'desk',
          sessionId: 's1',
          threadId: 111,
          title: 'Priority 1',
          createdAt: 1,
          state: 'active',
          originNodeId: 'desk',
          originPriority: 1,
          originSeq: 1,
          originCommandId: 'desk:1',
        },
      },
      base.state,
    )
    journal.stage(
      {
        type: 'topic.bind',
        topic: {
          nodeId: 'desk',
          sessionId: 's1',
          threadId: 222,
          title: 'Priority 0',
          createdAt: 2,
          state: 'active',
          originNodeId: 'studio',
          originPriority: 0,
          originSeq: 1,
          originCommandId: 'studio:1',
        },
      },
      base.state,
    )
    const seenReconciliationIds: string[] = []
    let calls = 0
    const makeManager = (activeJournal: EmergencyJournal, failSecond: boolean) =>
      new HubCapabilityManager({
        localNodeId: 'desk',
        initialVoters: ['desk', 'laptop'],
        timeoutMs: 100,
        stateDir,
        journal: activeJournal,
        baseState: () => base.state,
        activeLeader: () => ({ nodeId: 'desk', term: 3, epoch: 1 }),
        proposeRaft: async (command) => {
          calls += 1
          if (command.type === 'topic.bind' && command.topic.reconciliationId !== undefined) {
            seenReconciliationIds.push(command.topic.reconciliationId)
          }
          if (failSecond && calls === 2) throw new Error('timeout')
          base.state = applyHubCommand(base.state, command)
        },
        refreshIntervalMs: 0,
        nowMono: clock.nowMono,
        nowWall: clock.nowWall,
        logger: fakeLogger(),
      })
    const firstManager = makeManager(journal, true)
    await firstManager.refresh()
    expect(journal.pendingCount).toBe(1)
    expect(base.state.topics[topicKey('desk', 's1')]?.threadId).toBe(111)
    expect(firstManager.ownership().servingAllowed).toBe(false)
    const reconciliationId = journal.reconciliationId
    expect(reconciliationId).toBeDefined()
    const initialProposals = seenReconciliationIds.length
    expect(initialProposals).toBeGreaterThanOrEqual(1)
    expect(seenReconciliationIds.every((id) => id === reconciliationId)).toBe(true)

    const reloadedJournal = new EmergencyJournal({ stateDir, nodeId: 'desk' })
    expect(reloadedJournal.reconciliationId).toBe(reconciliationId)
    const retryManager = makeManager(reloadedJournal, false)
    await retryManager.refresh()
    expect(seenReconciliationIds.length).toBeGreaterThan(initialProposals)
    expect(seenReconciliationIds.every((id) => id === reconciliationId)).toBe(true)
    expect(reloadedJournal.pendingCount).toBe(0)
    expect(reloadedJournal.reconciliationId).toBeUndefined()
    expect(base.state.topics[topicKey('desk', 's1')]?.threadId).toBe(222)
    expect(base.state.supersededTopics.map((topic) => topic.threadId)).toEqual([111])
    expect(retryManager.ownership()).toMatchObject({
      mode: 'raft-leader',
      localIsOwner: true,
      servingAllowed: true,
    })
  })

  it('keeps one reconciliation identity for overlapping replay batches with different records', async () => {
    const stateDir = tempDir()
    const clock = fakeClock()
    const base = { state: emptyHubState() }
    const journal = new EmergencyJournal({ stateDir, nodeId: 'desk' })
    let releaseFirst: (() => void) | undefined
    let calls = 0
    const seenIds: string[] = []
    const manager = new HubCapabilityManager({
      localNodeId: 'desk',
      initialVoters: ['desk', 'laptop'],
      timeoutMs: 100,
      stateDir,
      journal,
      baseState: () => base.state,
      activeLeader: () => ({ nodeId: 'desk', term: 4, epoch: 1 }),
      proposeRaft: async (command) => {
        calls += 1
        if (command.type === 'topic.bind' && command.topic.reconciliationId !== undefined) {
          seenIds.push(command.topic.reconciliationId)
        }
        if (calls === 1) {
          await new Promise<void>((resolve) => {
            releaseFirst = resolve
          })
        }
        base.state = applyHubCommand(base.state, command)
      },
      refreshIntervalMs: 0,
      nowMono: clock.nowMono,
      nowWall: clock.nowWall,
      logger: fakeLogger(),
    })
    await manager.refresh()
    const record111: EmergencyJournalCommand = {
      id: 'desk:000000000101',
      seq: 101,
      recordedAt: 1,
      status: 'staged',
      command: {
        type: 'topic.bind',
        topic: {
          nodeId: 'desk',
          sessionId: 's1',
          threadId: 111,
          title: 'Priority 1',
          createdAt: 1,
          state: 'active',
          originNodeId: 'desk',
          originPriority: 1,
          originSeq: 1,
          originCommandId: 'desk:1',
        },
      },
    }
    const record222: EmergencyJournalCommand = {
      id: 'desk:000000000102',
      seq: 102,
      recordedAt: 2,
      status: 'staged',
      command: {
        type: 'topic.bind',
        topic: {
          nodeId: 'desk',
          sessionId: 's1',
          threadId: 222,
          title: 'Priority 0',
          createdAt: 2,
          state: 'active',
          originNodeId: 'studio',
          originPriority: 0,
          originSeq: 1,
          originCommandId: 'studio:1',
        },
      },
    }
    const first = manager.acceptReplay([record111])
    await waitFor(() => releaseFirst !== undefined)
    expect(manager.leadership().isActiveLeader()).toBe(false)
    const second = manager.acceptReplay([record222])
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(calls).toBe(1)
    expect(manager.leadership().isActiveLeader()).toBe(false)
    releaseFirst?.()
    await expect(first).resolves.toEqual({
      accepted: [record111.id],
      raftApplied: [record111.id],
    })
    await expect(second).resolves.toEqual({
      accepted: [record222.id],
      raftApplied: [record222.id],
    })
    expect(seenIds).toHaveLength(2)
    expect(seenIds[0]).toBeDefined()
    expect(seenIds[1]).toBe(seenIds[0])
    expect(base.state.topics[topicKey('desk', 's1')]?.threadId).toBe(222)
    expect(base.state.supersededTopics.map((topic) => topic.threadId)).toEqual([111])
    expect(journal.pendingCount).toBe(0)
    expect(journal.reconciliationId).toBeUndefined()
    expect(manager.leadership().isActiveLeader()).toBe(true)
  })

  it('transfers the accumulated journal to a new owner after a replay error', async () => {
    const stateDir = tempDir()
    const clock = fakeClock()
    const base = { state: emptyHubState() }
    const journal = new EmergencyJournal({ stateDir, nodeId: 'desk' })
    let leader: { readonly nodeId: string; readonly term: number; readonly epoch: number } | null =
      {
        nodeId: 'desk',
        term: 4,
        epoch: 1,
      }
    const transfers: {
      owner: string
      reconciliationId: string | undefined
      ids: readonly string[]
    }[] = []
    const manager = new HubCapabilityManager({
      localNodeId: 'desk',
      initialVoters: ['desk', 'laptop'],
      timeoutMs: 100,
      stateDir,
      journal,
      baseState: () => base.state,
      activeLeader: () => leader,
      proposeRaft: async () => {
        throw new Error('raft failed')
      },
      replayToOwner: async (owner, commands, reconciliationId) => {
        transfers.push({
          owner,
          reconciliationId,
          ids: commands.map((record) => record.id),
        })
        return {
          accepted: commands.map((record) => record.id),
          raftApplied: commands.map((record) => record.id),
        }
      },
      refreshIntervalMs: 0,
      nowMono: clock.nowMono,
      nowWall: clock.nowWall,
      logger: fakeLogger(),
    })
    await manager.refresh()
    const record: EmergencyJournalCommand = {
      id: 'desk:000000000201',
      seq: 201,
      recordedAt: 1,
      status: 'staged',
      command: { type: 'hub.bind', chatId: -1001, ownerId: 7 },
    }
    await expect(manager.acceptReplay([record])).rejects.toThrow('raft failed')
    expect(journal.pendingCount).toBe(1)
    const reconciliationId = journal.reconciliationId
    expect(reconciliationId).toBeDefined()
    expect(manager.leadership().isActiveLeader()).toBe(false)
    expect(manager.ownership().servingAllowed).toBe(false)

    leader = { nodeId: 'laptop', term: 5, epoch: 2 }
    await manager.refresh()
    expect(transfers).toEqual([
      {
        owner: 'laptop',
        reconciliationId,
        ids: [record.id],
      },
    ])
    expect(journal.pendingCount).toBe(0)
    expect(journal.reconciliationId).toBeUndefined()
    expect(manager.leadership().isActiveLeader()).toBe(false)
    expect(manager.ownership()).toMatchObject({
      mode: 'raft-leader',
      ownerNodeId: 'laptop',
      localIsOwner: false,
      servingAllowed: false,
    })
    await manager.refresh()
    expect(transfers).toHaveLength(1)
  })

  it('preserves unfinished recovery identity across journal merge and owner transfer', async () => {
    const stateDir = tempDir()
    const clock = fakeClock()
    const base = { state: emptyHubState() }
    const senderJournal = new EmergencyJournal({ stateDir, nodeId: 'desk' })
    const receiverJournal = new EmergencyJournal({ stateDir: tempDir(), nodeId: 'laptop' })
    senderJournal.stage(
      {
        type: 'topic.bind',
        topic: {
          nodeId: 'desk',
          sessionId: 's1',
          threadId: 111,
          title: 'Priority 1',
          createdAt: 1,
          state: 'active',
          originNodeId: 'desk',
          originPriority: 1,
          originSeq: 1,
          originCommandId: 'desk:1',
        },
      },
      base.state,
    )
    senderJournal.stage(
      {
        type: 'topic.bind',
        topic: {
          nodeId: 'desk',
          sessionId: 's1',
          threadId: 222,
          title: 'Priority 0',
          createdAt: 2,
          state: 'active',
          originNodeId: 'studio',
          originPriority: 0,
          originSeq: 1,
          originCommandId: 'studio:1',
        },
      },
      base.state,
    )
    let senderCalls = 0
    const sender = new HubCapabilityManager({
      localNodeId: 'desk',
      initialVoters: ['desk', 'laptop'],
      timeoutMs: 100,
      stateDir,
      journal: senderJournal,
      baseState: () => base.state,
      activeLeader: () => ({ nodeId: 'desk', term: 3, epoch: 1 }),
      proposeRaft: async (command) => {
        senderCalls += 1
        if (senderCalls === 2) throw new Error('timeout')
        base.state = applyHubCommand(base.state, command)
      },
      refreshIntervalMs: 0,
      nowMono: clock.nowMono,
      nowWall: clock.nowWall,
      logger: fakeLogger(),
    })
    await sender.refresh()
    expect(senderJournal.pendingCount).toBe(1)
    expect(base.state.topics[topicKey('desk', 's1')]?.threadId).toBe(111)
    const reconciliationId = senderJournal.reconciliationId
    expect(reconciliationId).toBeDefined()

    // stateSync-style merge carries the unfinished recovery identity.
    const syncJournal = new EmergencyJournal({ stateDir: tempDir(), nodeId: 'laptop' })
    syncJournal.merge(senderJournal.allCommands(), base.state, reconciliationId)
    expect(syncJournal.reconciliationId).toBe(reconciliationId)

    const receiver = new HubCapabilityManager({
      localNodeId: 'laptop',
      initialVoters: ['laptop', 'desk'],
      timeoutMs: 100,
      stateDir: tempDir(),
      journal: receiverJournal,
      baseState: () => base.state,
      activeLeader: () => ({ nodeId: 'laptop', term: 4, epoch: 1 }),
      proposeRaft: async (command) => {
        base.state = applyHubCommand(base.state, command)
      },
      refreshIntervalMs: 0,
      nowMono: clock.nowMono,
      nowWall: clock.nowWall,
      logger: fakeLogger(),
    })
    await receiver.refresh()
    const forwarder = new HubCapabilityManager({
      localNodeId: 'desk',
      initialVoters: ['desk', 'laptop'],
      timeoutMs: 100,
      stateDir: tempDir(),
      journal: senderJournal,
      baseState: () => base.state,
      activeLeader: () => ({ nodeId: 'laptop', term: 4, epoch: 1 }),
      proposeRaft: async () => {
        throw new Error('unexpected local replay')
      },
      replayToOwner: async (_owner, commands, id) => await receiver.acceptReplay(commands, id),
      refreshIntervalMs: 0,
      nowMono: clock.nowMono,
      nowWall: clock.nowWall,
      logger: fakeLogger(),
    })
    await forwarder.refresh()
    expect(senderJournal.pendingCount).toBe(0)
    expect(senderJournal.reconciliationId).toBeUndefined()
    expect(receiverJournal.reconciliationId).toBeUndefined()
    expect(base.state.topics[topicKey('desk', 's1')]?.threadId).toBe(222)
    expect(base.state.supersededTopics.map((topic) => topic.threadId)).toEqual([111])
  })

  it('restores unfinished reconciliation identity when the first batch left zero pending records', async () => {
    const stateDir = tempDir()
    const base = { state: emptyHubState() }
    const journal = new EmergencyJournal({ stateDir, nodeId: 'desk' })
    const record111: EmergencyJournalCommand = {
      id: 'desk:000000000301',
      seq: 301,
      recordedAt: 1,
      status: 'staged',
      command: {
        type: 'topic.bind',
        topic: {
          nodeId: 'desk',
          sessionId: 's1',
          threadId: 111,
          title: 'Priority 1',
          createdAt: 1,
          state: 'active',
          originNodeId: 'desk',
          originPriority: 1,
          originSeq: 1,
          originCommandId: 'desk:1',
        },
      },
    }
    const record222: EmergencyJournalCommand = {
      id: 'desk:000000000302',
      seq: 302,
      recordedAt: 2,
      status: 'staged',
      command: {
        type: 'topic.bind',
        topic: {
          nodeId: 'desk',
          sessionId: 's1',
          threadId: 222,
          title: 'Priority 0',
          createdAt: 2,
          state: 'active',
          originNodeId: 'studio',
          originPriority: 0,
          originSeq: 1,
          originCommandId: 'studio:1',
        },
      },
    }
    journal.stage(record111.command, base.state, {
      id: record111.id,
      seq: record111.seq,
      recordedAt: record111.recordedAt,
    })
    const reconciliationId = journal.ensureReconciliationId(base.state)
    base.state = applyHubCommand(base.state, {
      type: 'topic.bind',
      topic: {
        nodeId: 'desk',
        sessionId: 's1',
        threadId: 111,
        title: 'Priority 1',
        createdAt: 1,
        state: 'active',
        originNodeId: 'desk',
        originPriority: 1,
        originSeq: 1,
        originCommandId: 'desk:1',
        reconciliationId,
      },
    })
    journal.markConfirmed([record111.id], base.state)
    expect(journal.pendingCount).toBe(0)
    const persisted = JSON.parse(readFileSync(journal.path, 'utf8')) as {
      reconciliationId?: string
      commands: { status: string }[]
    }
    expect(persisted.reconciliationId).toBe(reconciliationId)
    expect(persisted.commands.every((record) => record.status === 'confirmed')).toBe(true)

    // Crash after the first batch committed but before the accumulated second batch was staged.
    const reloaded = new EmergencyJournal({ stateDir, nodeId: 'desk' })
    expect(reloaded.pendingCount).toBe(0)
    const proposed: HubCommand[] = []
    const clock = fakeClock()
    const manager = new HubCapabilityManager({
      localNodeId: 'desk',
      initialVoters: ['desk', 'laptop'],
      timeoutMs: 100,
      stateDir,
      journal: reloaded,
      baseState: () => base.state,
      activeLeader: () => ({ nodeId: 'desk', term: 3, epoch: 1 }),
      proposeRaft: async (command) => {
        proposed.push(command)
        base.state = applyHubCommand(base.state, command)
      },
      refreshIntervalMs: 0,
      nowMono: clock.nowMono,
      nowWall: clock.nowWall,
      logger: fakeLogger(),
    })
    await manager.refresh()
    await manager.acceptReplay([record222], reconciliationId)
    expect(base.state.topics[topicKey('desk', 's1')]?.threadId).toBe(222)
    expect(base.state.supersededTopics.map((topic) => topic.threadId)).toEqual([111])
    expect(
      proposed.some(
        (command) =>
          command.type === 'topic.bind' && command.topic.reconciliationId === reconciliationId,
      ),
    ).toBe(true)
    expect(reloaded.reconciliationId).toBeUndefined()
    expect(reloaded.pendingCount).toBe(0)
    expect(manager.ownership().servingAllowed).toBe(true)
  })

  it('clears the reconciliation barrier after absorbing a fully confirmed batch across owner change', async () => {
    const stateDir = tempDir()
    const clock = fakeClock()
    const base = { state: emptyHubState() }
    const journal = new EmergencyJournal({ stateDir, nodeId: 'laptop' })
    let leader: { readonly nodeId: string; readonly term: number; readonly epoch: number } | null =
      {
        nodeId: 'laptop',
        term: 4,
        epoch: 1,
      }
    let releaseFirst: (() => void) | undefined
    let proposals = 0
    let transfers = 0
    const manager = new HubCapabilityManager({
      localNodeId: 'laptop',
      initialVoters: ['laptop', 'desk'],
      timeoutMs: 100,
      stateDir,
      journal,
      baseState: () => base.state,
      activeLeader: () => leader,
      proposeRaft: async (command) => {
        proposals += 1
        if (proposals === 1) {
          await new Promise<void>((resolve) => {
            releaseFirst = resolve
          })
        }
        base.state = applyHubCommand(base.state, command)
      },
      replayToOwner: async () => {
        transfers += 1
        return { accepted: [], raftApplied: [] }
      },
      refreshIntervalMs: 0,
      nowMono: clock.nowMono,
      nowWall: clock.nowWall,
      logger: fakeLogger(),
    })
    await manager.refresh()
    expect(manager.ownership()).toMatchObject({ mode: 'raft-leader', servingAllowed: true })
    const record: EmergencyJournalCommand = {
      id: 'desk:000000000401',
      seq: 401,
      recordedAt: 1,
      status: 'staged',
      command: { type: 'hub.bind', chatId: -1001, ownerId: 7 },
    }
    const first = manager.acceptReplay([record])
    await waitFor(() => releaseFirst !== undefined)
    const second = manager.acceptReplay([record])
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(proposals).toBe(1)
    leader = { nodeId: 'desk', term: 5, epoch: 2 }
    releaseFirst?.()
    await expect(first).resolves.toEqual({
      accepted: [record.id],
      raftApplied: [record.id],
    })
    await expect(second).rejects.toMatchObject({ code: 'not-leader' })
    expect(journal.pendingCount).toBe(0)
    expect(manager.ownership().servingAllowed).toBe(false)
    await manager.refresh()
    expect(journal.pendingCount).toBe(0)
    expect(base.state.boundChatId).toBe(-1001)
    expect(transfers).toBe(0)
    leader = { nodeId: 'laptop', term: 6, epoch: 3 }
    await manager.refresh()
    expect(journal.reconciliationId).toBeUndefined()
    expect(manager.ownership()).toMatchObject({
      mode: 'raft-leader',
      localIsOwner: true,
      servingAllowed: true,
    })
    await manager.refresh()
    expect(manager.ownership().servingAllowed).toBe(true)
    expect(proposals).toBe(1)
    expect(transfers).toBe(0)
  })

  it('preserves transferred reconciliation membership when acceptReplay meets another unfinished id', async () => {
    const stateDir = tempDir()
    const clock = fakeClock()
    const base = { state: emptyHubState() }
    const idA = 'reconciliation-a'
    const idB = 'reconciliation-b'
    base.state = applyHubCommand(base.state, {
      type: 'topic.bind',
      topic: {
        nodeId: 'desk',
        sessionId: 's1',
        threadId: 111,
        title: 'Priority 1',
        createdAt: 1,
        state: 'active',
        originNodeId: 'desk',
        originPriority: 1,
        originSeq: 1,
        originCommandId: 'desk:1',
        reconciliationId: idA,
      },
    })
    const receiverJournal = new EmergencyJournal({ stateDir, nodeId: 'laptop' })
    receiverJournal.stage(
      { type: 'tg.receive', updates: [{ update_id: 7 }], nextOffset: 8 },
      base.state,
    )
    receiverJournal.adoptReconciliationId(idB, base.state)
    expect(receiverJournal.reconciliationId).toBe(idB)
    const record222: EmergencyJournalCommand = {
      id: 'desk:000000000501',
      seq: 501,
      recordedAt: 2,
      status: 'staged',
      command: {
        type: 'topic.bind',
        topic: {
          nodeId: 'desk',
          sessionId: 's1',
          threadId: 222,
          title: 'Priority 0',
          createdAt: 2,
          state: 'active',
          originNodeId: 'studio',
          originPriority: 0,
          originSeq: 1,
          originCommandId: 'studio:1',
        },
      },
    }
    let raftReady = false
    const proposed: HubCommand[] = []
    const manager = new HubCapabilityManager({
      localNodeId: 'laptop',
      initialVoters: ['laptop', 'desk'],
      timeoutMs: 100,
      stateDir,
      journal: receiverJournal,
      baseState: () => base.state,
      activeLeader: () => ({ nodeId: 'laptop', term: 4, epoch: 1 }),
      proposeRaft: async (command) => {
        if (!raftReady) throw new Error('raft unavailable')
        proposed.push(command)
        base.state = applyHubCommand(base.state, command)
      },
      refreshIntervalMs: 0,
      nowMono: clock.nowMono,
      nowWall: clock.nowWall,
      logger: fakeLogger(),
    })
    await manager.refresh()
    expect(receiverJournal.pendingCount).toBe(1)
    expect(receiverJournal.reconciliationId).toBe(idB)
    raftReady = true
    const ack = await manager.acceptReplay([record222], idA)
    expect(ack).toEqual({ accepted: [record222.id], raftApplied: [record222.id] })
    expect(base.state.topics[topicKey('desk', 's1')]?.threadId).toBe(222)
    expect(base.state.supersededTopics.map((topic) => topic.threadId)).toEqual([111])
    const topicCommand = proposed.find((command) => command.type === 'topic.bind')
    expect(
      topicCommand?.type === 'topic.bind' ? topicCommand.topic.reconciliationId : undefined,
    ).toBe(idA)
    expect(receiverJournal.pendingCount).toBe(0)
    expect(receiverJournal.reconciliationId).toBeUndefined()
  })

  it('preserves transferred reconciliation membership across a state-sync journal merge', async () => {
    const base = { state: emptyHubState() }
    const idA = 'reconciliation-a'
    const idB = 'reconciliation-b'
    base.state = applyHubCommand(base.state, {
      type: 'topic.bind',
      topic: {
        nodeId: 'desk',
        sessionId: 's1',
        threadId: 111,
        title: 'Priority 1',
        createdAt: 1,
        state: 'active',
        originNodeId: 'desk',
        originPriority: 1,
        originSeq: 1,
        originCommandId: 'desk:1',
        reconciliationId: idA,
      },
    })
    const receiverStateDir = tempDir()
    const receiverJournal = new EmergencyJournal({ stateDir: receiverStateDir, nodeId: 'laptop' })
    receiverJournal.stage(
      { type: 'tg.receive', updates: [{ update_id: 9 }], nextOffset: 10 },
      base.state,
    )
    receiverJournal.adoptReconciliationId(idB, base.state)
    const senderJournal = new EmergencyJournal({ stateDir: tempDir(), nodeId: 'desk' })
    senderJournal.adoptReconciliationId(idA, base.state)
    const record222: EmergencyJournalCommand = {
      id: 'desk:000000000502',
      seq: 502,
      recordedAt: 2,
      status: 'staged',
      command: {
        type: 'topic.bind',
        topic: {
          nodeId: 'desk',
          sessionId: 's1',
          threadId: 222,
          title: 'Priority 0',
          createdAt: 2,
          state: 'active',
          originNodeId: 'studio',
          originPriority: 0,
          originSeq: 1,
          originCommandId: 'studio:1',
        },
      },
    }
    senderJournal.stage(record222.command, base.state, {
      id: record222.id,
      seq: record222.seq,
      recordedAt: record222.recordedAt,
    })
    receiverJournal.merge(senderJournal.allCommands(), base.state, idA)
    expect(receiverJournal.reconciliationId).toBe(idB)
    const reloadedJournal = new EmergencyJournal({ stateDir: receiverStateDir, nodeId: 'laptop' })
    expect(reloadedJournal.reconciliationId).toBe(idB)
    const clock = fakeClock()
    const proposed: HubCommand[] = []
    const manager = new HubCapabilityManager({
      localNodeId: 'laptop',
      initialVoters: ['laptop', 'desk'],
      timeoutMs: 100,
      stateDir: receiverStateDir,
      journal: reloadedJournal,
      baseState: () => base.state,
      activeLeader: () => ({ nodeId: 'laptop', term: 4, epoch: 1 }),
      proposeRaft: async (command) => {
        proposed.push(command)
        base.state = applyHubCommand(base.state, command)
      },
      refreshIntervalMs: 0,
      nowMono: clock.nowMono,
      nowWall: clock.nowWall,
      logger: fakeLogger(),
    })
    await manager.refresh()
    expect(base.state.topics[topicKey('desk', 's1')]?.threadId).toBe(222)
    expect(base.state.supersededTopics.map((topic) => topic.threadId)).toEqual([111])
    const topicCommand = proposed.find((command) => command.type === 'topic.bind')
    expect(
      topicCommand?.type === 'topic.bind' ? topicCommand.topic.reconciliationId : undefined,
    ).toBe(idA)
    expect(
      reloadedJournal.allCommands().find((record) => record.id === record222.id)?.reconciliationId,
    ).toBe(idA)
    expect(reloadedJournal.pendingCount).toBe(0)
    expect(reloadedJournal.reconciliationId).toBeUndefined()
  })

  it('clears a restored zero-pending reconciliation before a new emergency period', async () => {
    const stateDir = tempDir()
    const base = { state: emptyHubState() }
    const record111: EmergencyJournalCommand = {
      id: 'desk:000000000601',
      seq: 601,
      recordedAt: 1,
      status: 'staged',
      command: {
        type: 'topic.bind',
        topic: {
          nodeId: 'desk',
          sessionId: 's1',
          threadId: 111,
          title: 'Priority 1',
          createdAt: 1,
          state: 'active',
          originNodeId: 'desk',
          originPriority: 1,
          originSeq: 1,
          originCommandId: 'desk:1',
        },
      },
    }
    const record222: EmergencyJournalCommand = {
      id: 'desk:000000000602',
      seq: 602,
      recordedAt: 2,
      status: 'staged',
      command: {
        type: 'topic.bind',
        topic: {
          nodeId: 'desk',
          sessionId: 's1',
          threadId: 222,
          title: 'Priority 0',
          createdAt: 2,
          state: 'active',
          originNodeId: 'studio',
          originPriority: 0,
          originSeq: 1,
          originCommandId: 'studio:1',
        },
      },
    }
    const journal = new EmergencyJournal({ stateDir, nodeId: 'desk' })
    journal.stage(record111.command, base.state, {
      id: record111.id,
      seq: record111.seq,
      recordedAt: record111.recordedAt,
    })
    const reconciliationId = journal.ensureReconciliationId(base.state)
    base.state = applyHubCommand(base.state, {
      type: 'topic.bind',
      topic: {
        nodeId: 'desk',
        sessionId: 's1',
        threadId: 111,
        title: 'Priority 1',
        createdAt: 1,
        state: 'active',
        originNodeId: 'desk',
        originPriority: 1,
        originSeq: 1,
        originCommandId: 'desk:1',
        reconciliationId,
      },
    })
    journal.markConfirmed([record111.id], base.state)

    // Crash between the last markConfirmed and completeReconciliation.
    const reloaded = new EmergencyJournal({ stateDir, nodeId: 'desk' })
    expect(reloaded.pendingCount).toBe(0)
    expect(reloaded.reconciliationId).toBe(reconciliationId)
    const clock = fakeClock()
    const proposed: HubCommand[] = []
    const manager = new HubCapabilityManager({
      localNodeId: 'desk',
      initialVoters: ['desk', 'laptop'],
      timeoutMs: 100,
      stateDir,
      journal: reloaded,
      baseState: () => base.state,
      activeLeader: () => ({ nodeId: 'desk', term: 3, epoch: 1 }),
      proposeRaft: async (command) => {
        proposed.push(command)
        base.state = applyHubCommand(base.state, command)
      },
      refreshIntervalMs: 0,
      nowMono: clock.nowMono,
      nowWall: clock.nowWall,
      logger: fakeLogger(),
    })
    await manager.refresh()
    expect(reloaded.reconciliationId).toBeUndefined()
    expect(manager.ownership().servingAllowed).toBe(true)

    // A new period's topic must not reuse the completed identity and displace the committed binding.
    reloaded.stage(record222.command, base.state)
    await manager.refresh()
    const newTopic = proposed.find(
      (command): command is Extract<HubCommand, { type: 'topic.bind' }> =>
        command.type === 'topic.bind' && command.topic.threadId === 222,
    )
    expect(newTopic?.topic.reconciliationId).toBeDefined()
    expect(newTopic?.topic.reconciliationId).not.toBe(reconciliationId)
    expect(base.state.topics[topicKey('desk', 's1')]?.threadId).toBe(111)
    expect(base.state.supersededTopics.some((topic) => topic.threadId === 222)).toBe(true)
  })

  it('blocks serving and retries completion after a restored reconciliation write failure', async () => {
    const stateDir = tempDir()
    const base = { state: emptyHubState() }
    const record111: EmergencyJournalCommand = {
      id: 'desk:000000000701',
      seq: 701,
      recordedAt: 1,
      status: 'staged',
      command: {
        type: 'topic.bind',
        topic: {
          nodeId: 'desk',
          sessionId: 's1',
          threadId: 111,
          title: 'Priority 1',
          createdAt: 1,
          state: 'active',
          originNodeId: 'desk',
          originPriority: 1,
          originSeq: 1,
          originCommandId: 'desk:1',
        },
      },
    }
    const seed = new EmergencyJournal({ stateDir, nodeId: 'desk' })
    seed.stage(record111.command, base.state, {
      id: record111.id,
      seq: record111.seq,
      recordedAt: record111.recordedAt,
    })
    const reconciliationId = seed.ensureReconciliationId(base.state)
    base.state = applyHubCommand(base.state, {
      type: 'topic.bind',
      topic: {
        nodeId: 'desk',
        sessionId: 's1',
        threadId: 111,
        title: 'Priority 1',
        createdAt: 1,
        state: 'active',
        originNodeId: 'desk',
        originPriority: 1,
        originSeq: 1,
        originCommandId: 'desk:1',
        reconciliationId,
      },
    })
    seed.markConfirmed([record111.id], base.state)

    let failWrites = true
    const fs: EmergencyJournalFs = {
      exists: (path) => existsSync(path),
      readFile: (path) => readFileSync(path, 'utf8'),
      writeFile: (path, data) => {
        if (failWrites) throw new Error('disk full')
        writeFileSync(path, data, 'utf8')
      },
      rename: (source, target) => {
        if (failWrites) throw new Error('disk full')
        renameSync(source, target)
      },
    }
    const reloaded = new EmergencyJournal({ stateDir, nodeId: 'desk', fs })
    const clock = fakeClock()
    const manager = new HubCapabilityManager({
      localNodeId: 'desk',
      initialVoters: ['desk', 'laptop'],
      timeoutMs: 100,
      stateDir,
      journal: reloaded,
      baseState: () => base.state,
      activeLeader: () => ({ nodeId: 'desk', term: 3, epoch: 1 }),
      proposeRaft: async () => undefined,
      refreshIntervalMs: 0,
      nowMono: clock.nowMono,
      nowWall: clock.nowWall,
      logger: fakeLogger(),
    })
    await manager.refresh()
    expect(reloaded.reconciliationId).toBe(reconciliationId)
    expect(manager.ownership().servingAllowed).toBe(false)
    expect(reloaded.status().writeFailures).toBe(1)

    failWrites = false
    await manager.refresh()
    expect(reloaded.reconciliationId).toBeUndefined()
    expect(manager.ownership().servingAllowed).toBe(true)
  })

  it('attaches a missing origin id to an already copied record before re-transfer replay', async () => {
    const stateDir = tempDir()
    const base = { state: emptyHubState() }
    const idA = 'reconciliation-a'
    const idB = 'reconciliation-b'
    base.state = applyHubCommand(base.state, {
      type: 'topic.bind',
      topic: {
        nodeId: 'desk',
        sessionId: 's1',
        threadId: 111,
        title: 'Priority 1',
        createdAt: 1,
        state: 'active',
        originNodeId: 'desk',
        originPriority: 1,
        originSeq: 1,
        originCommandId: 'desk:1',
        reconciliationId: idA,
      },
    })
    const record222: EmergencyJournalCommand = {
      id: 'desk:000000000801',
      seq: 801,
      recordedAt: 2,
      status: 'staged',
      command: {
        type: 'topic.bind',
        topic: {
          nodeId: 'desk',
          sessionId: 's1',
          threadId: 222,
          title: 'Priority 0',
          createdAt: 2,
          state: 'active',
          originNodeId: 'studio',
          originPriority: 0,
          originSeq: 1,
          originCommandId: 'studio:1',
        },
      },
    }
    const receiverJournal = new EmergencyJournal({ stateDir, nodeId: 'laptop' })
    // Preliminary copy without origin metadata, while the receiver has its own unfinished batch.
    receiverJournal.stage(record222.command, base.state, {
      id: record222.id,
      seq: record222.seq,
      recordedAt: record222.recordedAt,
    })
    receiverJournal.adoptReconciliationId(idB, base.state)
    const clock = fakeClock()
    const proposed: HubCommand[] = []
    const manager = new HubCapabilityManager({
      localNodeId: 'laptop',
      initialVoters: ['laptop', 'desk'],
      timeoutMs: 100,
      stateDir,
      journal: receiverJournal,
      baseState: () => base.state,
      activeLeader: () => ({ nodeId: 'laptop', term: 4, epoch: 1 }),
      proposeRaft: async (command) => {
        proposed.push(command)
        base.state = applyHubCommand(base.state, command)
      },
      refreshIntervalMs: 0,
      nowMono: clock.nowMono,
      nowWall: clock.nowWall,
      logger: fakeLogger(),
    })
    const ack = await manager.acceptReplay([record222], idA)
    expect(ack).toEqual({ accepted: [record222.id], raftApplied: [record222.id] })
    expect(base.state.topics[topicKey('desk', 's1')]?.threadId).toBe(222)
    expect(base.state.supersededTopics.map((topic) => topic.threadId)).toEqual([111])
    const topicCommand = proposed.find(
      (command): command is Extract<HubCommand, { type: 'topic.bind' }> =>
        command.type === 'topic.bind' && command.topic.threadId === 222,
    )
    expect(topicCommand?.topic.reconciliationId).toBe(idA)
    const reloaded = new EmergencyJournal({ stateDir, nodeId: 'laptop' })
    expect(
      reloaded.allCommands().find((record) => record.id === record222.id)?.reconciliationId,
    ).toBe(idA)
  })
})
