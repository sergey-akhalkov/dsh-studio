import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { Connector } from '../src/host/mesh/connector.js'
import type { HubRpc } from '../src/host/mesh/connector-interactions.js'
import type { EmergencyJournalFs } from '../src/host/mesh/emergency-journal.js'
import {
  EVENT_RECOVERY_OVERFLOW_POLICY,
  EventRecoveryReplicator,
  type EventRecoverySnapshot,
  EventRecoveryStore,
  RecoveryStoreError,
} from '../src/host/mesh/event-recovery.js'
import {
  Hub,
  type HubLeadership,
  type HubPeers,
  type HubProposer,
  type HubTelegram,
} from '../src/host/mesh/hub.js'
import { applyHubCommand, HubStateMachine } from '../src/host/mesh/model.js'
import {
  type ConnectorEvent,
  type ConnectorStatus,
  emptyHubState,
  type HubCommand,
  type HubState,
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
  const dir = mkdtempSync(join(tmpdir(), 'dsh-event-recovery-'))
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

function makeStore(
  dir: string,
  nodeId: string,
  options: { maxEvents?: number; fs?: EmergencyJournalFs } = {},
): EventRecoveryStore {
  return new EventRecoveryStore({
    nodeId,
    stateDir: dir,
    ...(options.maxEvents === undefined ? {} : { maxEvents: options.maxEvents }),
    ...(options.fs === undefined ? {} : { fs: options.fs }),
    now: () => 1000,
  })
}

function event(id: string, nodeId = 'desk', sessionId = 's1'): ConnectorEvent {
  return {
    id,
    nodeId,
    kind: 'turn-end',
    sessionId,
    seq: 2,
    text: 'Turn completed.',
    turn: 1,
    createdAt: 5,
    title: 'Task',
  }
}

class FakeLeadership implements HubLeadership {
  isActiveLeader(): boolean {
    return true
  }
  activeLease(): { term: number; epoch: number } {
    return { term: 1, epoch: 1 }
  }
  term(): number {
    return 1
  }
}

class FakeProposer implements HubProposer {
  constructor(readonly machine: HubStateMachine) {}
  async propose(command: HubCommand): Promise<void> {
    this.machine.apply(0, 1, command)
  }
}

class FakePeers implements HubPeers {
  readonly localNodeId = 'desk'
  readonly calls: { nodeId: string; method: string; params: unknown }[] = []
  offline = new Set<string>()
  nodeIds(): readonly string[] {
    return ['desk', 'laptop']
  }
  async call<T>(nodeId: string, method: string, params: unknown): Promise<T> {
    this.calls.push({ nodeId, method, params })
    if (this.offline.has(nodeId))
      throw Object.assign(new Error(`${nodeId} offline`), { code: 'network' })
    if (method === 'connector.prompt') return { accepted: true, outcome: 'delivered' } as T
    if (method === 'connector.status')
      return { nodeId, label: nodeId, workspaces: [], presets: [] } satisfies ConnectorStatus as T
    if (method === 'connector.list') return { sessions: [] } as T
    throw new Error(`unexpected ${method}`)
  }
}

class FakeTelegram implements HubTelegram {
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
  async getUpdates(_offset?: number, _timeout?: number, signal?: AbortSignal) {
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

function makeHub(recovery: EventRecoveryStore): {
  hub: Hub
  machine: HubStateMachine
  telegram: FakeTelegram
  peers: FakePeers
} {
  let initial: HubState = applyHubCommand(emptyHubState(), {
    type: 'hub.bind',
    chatId: -1001,
    ownerId: 7,
  })
  initial = applyHubCommand(initial, {
    type: 'topic.bind',
    topic: {
      nodeId: 'desk',
      sessionId: 's1',
      threadId: 55,
      title: 'Task',
      createdAt: 1,
      state: 'active',
    },
  })
  const machine = new HubStateMachine(initial)
  const telegram = new FakeTelegram()
  const peers = new FakePeers()
  const hub = new Hub({
    nodeId: 'laptop',
    ownerId: 7,
    chatId: -1001,
    pollTimeoutSec: 1,
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, Math.min(ms, 6))),
    state: machine,
    leadership: new FakeLeadership(),
    proposer: new FakeProposer(machine),
    peers,
    telegram,
    recovery,
    logger: { info() {}, warn() {}, debug() {}, error() {} },
  })
  cleanups.push(() => hub.stop())
  return { hub, machine, telegram, peers }
}

async function waitFor(condition: () => boolean, timeoutMs = 3000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (!condition()) {
    if (Date.now() > deadline) throw new Error('waitFor timed out')
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
}

describe('Connector event and delivery receipt recovery', () => {
  it('survives source PC loss when a durable copy reached a trusted peer, then suppresses duplicate retry by receipt', async () => {
    const sourceDir = tempDir()
    const peerDir = tempDir()
    const source = makeStore(sourceDir, 'desk')
    const peer = makeStore(peerDir, 'laptop')
    const firstEvent = event('desk:s1:turn:1:done')
    source.addLocalEvent(firstEvent)
    expect(source.deliverableEvents().map((item) => item.id)).toEqual([firstEvent.id])

    const replicator = new EventRecoveryReplicator({
      nodeId: 'desk',
      recovery: source,
      peers: () => ['laptop'],
      request: async (peerId, method, params) => {
        expect(peerId).toBe('laptop')
        expect(method).toBe('recovery.exchange')
        const snapshot = (params as { snapshot: EventRecoverySnapshot }).snapshot
        peer.merge(snapshot)
        return { nodeId: 'laptop', snapshot: peer.snapshot() }
      },
      intervalMs: 0,
      logger: { info() {}, warn() {}, debug() {}, error() {} },
    })
    await replicator.syncOnce()
    expect(replicator.status().syncedPeers).toEqual(['laptop'])
    // Source becomes unavailable; reload the peer copy from disk.
    const reloadedPeer = makeStore(peerDir, 'laptop')
    expect(reloadedPeer.hasEvent(firstEvent.id)).toBe(true)
    expect(reloadedPeer.deliverableEvents().map((item) => item.id)).toEqual([firstEvent.id])

    const delivered = makeHub(reloadedPeer)
    await delivered.hub.ingestRecoveredEvents(reloadedPeer.deliverableEvents())
    delivered.hub.start()
    await waitFor(() => delivered.telegram.sent.length === 1)
    expect(delivered.telegram.sent[0]?.text).toBe('✅ Turn completed without assistant text.')
    await waitFor(() => reloadedPeer.isResolved(firstEvent.id))

    const receiptCopy = reloadedPeer.snapshot()
    const thirdDir = tempDir()
    const third = makeStore(thirdDir, 'desk')
    third.merge(receiptCopy)
    expect(third.isResolved(firstEvent.id)).toBe(true)
    expect(third.deliverableEvents()).toEqual([])
    const suppressed = makeHub(third)
    expect(await suppressed.hub.ingestRecoveredEvents(third.deliverableEvents())).toEqual([])
    suppressed.hub.start()
    await new Promise((resolve) => setTimeout(resolve, 60))
    expect(suppressed.telegram.sent).toEqual([])
  })

  it('does not promise delivery for an uncopied last event after source loss', () => {
    const sourceDir = tempDir()
    const peerDir = tempDir()
    const source = makeStore(sourceDir, 'desk')
    source.addLocalEvent(event('desk:s1:turn:9:done'))
    // No replication occurred before the source disappeared.
    const replacement = makeStore(peerDir, 'laptop')
    expect(replacement.hasEvent('desk:s1:turn:9:done')).toBe(false)
    expect(replacement.deliverableEvents()).toEqual([])
  })

  it('copies events asynchronously on the replication interval', async () => {
    const source = makeStore(tempDir(), 'desk')
    const peer = makeStore(tempDir(), 'laptop')
    const replicator = new EventRecoveryReplicator({
      nodeId: 'desk',
      recovery: source,
      peers: () => ['laptop'],
      request: async (_peer, _method, params) => {
        peer.merge((params as { snapshot: EventRecoverySnapshot }).snapshot)
        return { nodeId: 'laptop', snapshot: peer.snapshot() }
      },
      intervalMs: 10,
      logger: { info() {}, warn() {}, debug() {}, error() {} },
    })
    source.addLocalEvent(event('async-event'))
    replicator.start()
    cleanups.push(() => replicator.stop())
    await waitFor(() => peer.hasEvent('async-event'))
    replicator.stop()
    expect(replicator.status().running).toBe(false)
    expect(replicator.status().lastSyncAt).not.toBeNull()
  })

  it('merges overlapping event, part and receipt copies strictly by identifier', () => {
    const dirA = tempDir()
    const dirB = tempDir()
    const a = makeStore(dirA, 'desk')
    const b = makeStore(dirB, 'laptop')
    a.addLocalEvent(event('e1'))
    a.addLocalEvent(event('e2'))
    a.recordPart({ partId: 'p1', eventId: 'e1', state: 'pending', updatedAt: 1 })
    a.recordReceipt({
      receiptId: 'r1',
      eventId: 'e1',
      ownerNodeId: 'desk',
      outcome: 'terminal',
      confirmedAt: 2,
    })
    b.addLocalEvent(event('e2'))
    b.addLocalEvent(event('e3'))
    b.recordPart({ partId: 'p1', eventId: 'e1', state: 'sent', updatedAt: 3, messageId: 77 })
    b.recordPart({ partId: 'p2', eventId: 'e3', state: 'pending', updatedAt: 1 })
    b.recordReceipt({
      receiptId: 'r1',
      eventId: 'e1',
      ownerNodeId: 'laptop',
      outcome: 'delivered',
      confirmedAt: 3,
      messageId: 77,
    })

    const snapshotA = a.snapshot()
    const snapshotB = b.snapshot()
    a.merge(snapshotB)
    b.merge(snapshotA)
    a.merge(snapshotB)
    const mergedSnapshot = a.snapshot()
    const ids = mergedSnapshot.events.map((record) => record.event.id).sort()
    expect(ids).toEqual(['e2', 'e3'])
    expect(new Set(ids).size).toBe(2)
    expect(mergedSnapshot.completedEvents).toContain('e1')
    expect(mergedSnapshot.parts.find((entry) => entry.partId === 'p1')).toBeUndefined()
    expect(mergedSnapshot.parts.find((entry) => entry.partId === 'p2')).toMatchObject({
      state: 'pending',
    })
    expect(mergedSnapshot.receipts.find((entry) => entry.receiptId === 'r1')?.outcome).toBe(
      'delivered',
    )
    expect(b.snapshot().events).toHaveLength(2)
    expect(b.snapshot().completedEvents).toContain('e1')
    expect(makeStore(dirA, 'desk').snapshot().events).toHaveLength(2)
  })

  it('releases completed payloads so capacity is reusable and merges cannot resurrect them', () => {
    const dir = tempDir()
    const store = makeStore(dir, 'desk', { maxEvents: 1 })
    store.addLocalEvent(event('e1'))
    const staleSnapshot = store.snapshot()
    store.recordPart({ partId: 'p1', eventId: 'e1', state: 'sent', updatedAt: 1, messageId: 9 })
    store.recordReceipt({
      receiptId: 'receipt:p1',
      eventId: 'e1',
      partId: 'p1',
      ownerNodeId: 'desk',
      outcome: 'delivered',
      confirmedAt: 2,
      messageId: 9,
    })
    expect(store.status().eventCount).toBe(0)
    expect(store.isResolved('e1')).toBe(true)
    expect(store.deliverableEvents()).toEqual([])
    expect(store.snapshot().events).toEqual([])
    expect(store.snapshot().completedEvents).toContain('e1')

    store.addLocalEvent(event('e2'))
    expect(store.status().eventCount).toBe(1)
    expect(store.deliverableEvents().map((item) => item.id)).toEqual(['e2'])
    // An older peer copy still containing the completed event must not resurrect it.
    store.merge(staleSnapshot)
    expect(store.snapshot().events.map((record) => record.event.id)).toEqual(['e2'])
    expect(store.isResolved('e1')).toBe(true)
    expect(store.snapshot().completedEvents).toContain('e1')

    const reloaded = makeStore(dir, 'desk', { maxEvents: 1 })
    expect(reloaded.snapshot().events.map((record) => record.event.id)).toEqual(['e2'])
    expect(reloaded.snapshot().completedEvents).toContain('e1')
    reloaded.merge(staleSnapshot)
    expect(reloaded.snapshot().events.map((record) => record.event.id)).toEqual(['e2'])
    reloaded.recordReceipt({
      receiptId: 'receipt:e2',
      eventId: 'e2',
      ownerNodeId: 'desk',
      outcome: 'delivered',
      confirmedAt: 3,
    })
    reloaded.addLocalEvent(event('e3'))
    expect(reloaded.deliverableEvents().map((item) => item.id)).toEqual(['e3'])
  })

  it('keeps receipts across every store mutation and completes multipart events', () => {
    const dir = tempDir()
    const store = makeStore(dir, 'desk', { maxEvents: 4 })
    store.addLocalEvent(event('m1'))
    store.recordPart({ partId: 'm1-p1', eventId: 'm1', state: 'pending', updatedAt: 1 })
    store.recordReceipt({
      receiptId: 'receipt:m1-p1',
      eventId: 'm1',
      partId: 'm1-p1',
      ownerNodeId: 'desk',
      outcome: 'delivered',
      confirmedAt: 2,
    })
    expect(store.snapshot().receipts.map((receipt) => receipt.receiptId)).toEqual(['receipt:m1-p1'])

    store.addLocalEvent(event('m2'))
    expect(store.snapshot().receipts.map((receipt) => receipt.receiptId)).toEqual(['receipt:m1-p1'])
    store.recordPart({ partId: 'm1-p2', eventId: 'm1', state: 'pending', updatedAt: 3 })
    expect(store.snapshot().receipts.map((receipt) => receipt.receiptId)).toEqual(['receipt:m1-p1'])
    store.markAccepted(['m2'], 'hub')
    store.mergeEvents([event('m3')], 'studio')
    expect(store.snapshot().receipts.map((receipt) => receipt.receiptId)).toEqual(['receipt:m1-p1'])

    store.recordReceipt({
      receiptId: 'receipt:m1-p2',
      eventId: 'm1',
      partId: 'm1-p2',
      ownerNodeId: 'desk',
      outcome: 'delivered',
      confirmedAt: 4,
    })
    expect(store.isResolved('m1')).toBe(true)
    expect(store.snapshot().events.some((record) => record.event.id === 'm1')).toBe(false)
    expect(store.snapshot().completedEvents).toContain('m1')
    expect(
      store
        .snapshot()
        .receipts.map((receipt) => receipt.receiptId)
        .sort(),
    ).toEqual(['receipt:m1-p1', 'receipt:m1-p2'])
    const reloaded = makeStore(dir, 'desk', { maxEvents: 4 })
    expect(reloaded.isResolved('m1')).toBe(true)
    expect(
      reloaded
        .snapshot()
        .receipts.map((receipt) => receipt.receiptId)
        .sort(),
    ).toEqual(['receipt:m1-p1', 'receipt:m1-p2'])
    expect(reloaded.deliverableEvents().some((item) => item.id === 'm1')).toBe(false)
  })

  it('reports queue-bound overflow and applies the declared reject-newest policy', () => {
    const dir = tempDir()
    const store = makeStore(dir, 'desk', { maxEvents: 2 })
    store.addLocalEvent(event('e1'))
    store.addLocalEvent(event('e2'))
    let caught: unknown
    try {
      store.addLocalEvent(event('e3'))
    } catch (error) {
      caught = error
    }
    expect(caught).toBeInstanceOf(RecoveryStoreError)
    expect((caught as RecoveryStoreError).code).toBe('queue-overflow')
    const status = store.status()
    expect(status).toMatchObject({
      overflowed: true,
      maxEvents: 2,
      overflowPolicy: EVENT_RECOVERY_OVERFLOW_POLICY,
      eventCount: 2,
    })
    expect(status.lastError).toContain('reject-newest')
    expect(store.snapshot().events.map((entry) => entry.event.id)).toEqual(['e1', 'e2'])
  })

  it('reports durable-write failures explicitly and keeps the previous durable state', () => {
    const failingFs: EmergencyJournalFs = {
      exists: () => false,
      readFile: () => '',
      writeFile: () => {
        throw new Error('disk full')
      },
      rename: () => undefined,
    }
    const store = makeStore(tempDir(), 'desk', { fs: failingFs })
    let caught: unknown
    try {
      store.addLocalEvent(event('e1'))
    } catch (error) {
      caught = error
    }
    expect(caught).toBeInstanceOf(RecoveryStoreError)
    expect((caught as RecoveryStoreError).code).toBe('durable-write-failed')
    expect(store.status()).toMatchObject({
      durableWriteFailures: 1,
      eventCount: 0,
    })
    expect(store.status().lastError).toContain('disk full')
    expect(store.deliverableEvents()).toEqual([])
  })

  it('reports Connector recovery overflow and write failures through status', async () => {
    const dir = tempDir()
    const failingFs: EmergencyJournalFs = {
      exists: () => false,
      readFile: () => '',
      writeFile: () => {
        throw new Error('disk full')
      },
      rename: () => undefined,
    }
    const failing = makeStore(dir, 'desk', { fs: failingFs })
    const sessions = new Map<string, SessionLike>()
    const live: SessionLike = { id: 's1', header: {}, snapshotEvents: () => [] }
    sessions.set('s1', live)
    const hub: HubRpc = { call: async () => ({ accepted: [] }) as never }
    const controller: SessionControllerLike = {
      list: async () => ({ items: [] }),
      prompt: async () => ({ accepted: true }),
      cancel: () => ({ accepted: true }),
      resolveAgent: async () => ({ error: { code: 'session/not-found' } }),
    }
    const connector = new Connector({
      nodeId: 'desk',
      statePath: join(dir, 'connector.json'),
      hub,
      controller,
      sessions: { get: (id) => sessions.get(id), flush: async () => true } satisfies SessionsLike,
      sessionTitle: { get: () => ({ title: 'Task' }) } satisfies SessionTitleLike,
      recovery: failing,
      now: () => 100,
      logger: { info() {}, warn() {}, debug() {}, error() {} },
    })
    connector.sessionStarted(live)
    expect(connector.recoveryStatus()).toMatchObject({
      eventCount: 1,
      eventOverflowPolicy: 'drop-oldest',
      recovery: {
        durableWriteFailures: 1,
        eventCount: 0,
      },
    })

    const overflowStore = makeStore(tempDir(), 'desk', { maxEvents: 1 })
    const overflowConnector = new Connector({
      nodeId: 'desk',
      statePath: join(tempDir(), 'connector.json'),
      hub,
      controller,
      sessions: { get: (id) => sessions.get(id), flush: async () => true } satisfies SessionsLike,
      sessionTitle: { get: () => ({ title: 'Task' }) } satisfies SessionTitleLike,
      recovery: overflowStore,
      now: () => 100,
      logger: { info() {}, warn() {}, debug() {}, error() {} },
    })
    overflowConnector.sessionStarted(live)
    overflowConnector.sessionStarted({
      id: 's2',
      header: {},
      snapshotEvents: () => [],
    })
    expect(overflowConnector.recoveryStatus().recovery).toMatchObject({
      overflowed: true,
      overflowPolicy: 'reject-newest',
    })
  })

  it('never migrates a command to another executor when the target-session PC is offline', async () => {
    const store = makeStore(tempDir(), 'laptop')
    const { hub, machine, telegram, peers } = makeHub(store)
    let initial = machine.state
    initial = applyHubCommand(initial, {
      type: 'topic.bind',
      topic: {
        nodeId: 'laptop',
        sessionId: 'remote-session',
        threadId: 66,
        title: 'Remote task',
        createdAt: 1,
        state: 'active',
      },
    })
    machine.apply(0, 1, { type: 'hub.bind', chatId: -1001, ownerId: 7 })
    machine.reset(initial)
    peers.offline.add('laptop')
    telegram.updates.push({
      update_id: 1,
      message: {
        message_id: 1,
        chat: { id: -1001, type: 'supergroup' },
        message_thread_id: 66,
        from: { id: 7 },
        text: 'run it',
      },
    })
    hub.start()
    await waitFor(
      () => telegram.sent.some((entry) => entry.text.includes('Could not complete this request')),
      5000,
    )
    expect(peers.calls.filter((call) => call.method === 'connector.prompt')).not.toHaveLength(0)
    expect(
      peers.calls
        .filter((call) => call.method === 'connector.prompt')
        .every((call) => call.nodeId === 'laptop'),
    ).toBe(true)
    expect(
      peers.calls.some((call) => call.nodeId === 'desk' && call.method === 'connector.prompt'),
    ).toBe(false)
    expect(machine.state.pendingUpdates).toEqual([])
  })
})
