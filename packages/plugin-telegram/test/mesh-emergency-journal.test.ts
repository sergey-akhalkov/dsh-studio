import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { HubCapabilityManager } from '../src/host/mesh/capability.js'
import { Connector } from '../src/host/mesh/connector.js'
import type { HubRpc } from '../src/host/mesh/connector-interactions.js'
import {
  EmergencyJournal,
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
        return commands.map((record) => record.id)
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
    expect(journal.pendingCount).toBe(0)
  })
})
