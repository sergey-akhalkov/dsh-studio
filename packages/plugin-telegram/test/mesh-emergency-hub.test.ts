import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  type ActiveQuorumLeader,
  MEMORY_WRITER_CAPABILITY,
  TELEGRAM_HUB_CAPABILITY,
} from '@dsh-studio/mesh-core'
import { afterEach, describe, expect, it } from 'vitest'
import { resolveConfig } from '../src/host/config.js'
import {
  type HubCapabilityExchange,
  HubCapabilityManager,
  type HubCapabilityManagerOptions,
} from '../src/host/mesh/capability.js'
import { EmergencyJournal } from '../src/host/mesh/emergency-journal.js'
import type { HubTelegram } from '../src/host/mesh/hub.js'
import { applyHubCommand } from '../src/host/mesh/model.js'
import { provisionCluster } from '../src/host/mesh/pki.js'
import { emptyHubState, type HubCommand, type HubState } from '../src/host/mesh/protocol.js'
import { MeshRuntime } from '../src/host/mesh/runtime.js'
import { resolveMeshConfig } from '../src/host/mesh/settings.js'
import type {
  InlineKeyboard,
  TelegramMessage,
  TelegramUpdate,
} from '../src/host/telegram-client.js'

const cleanups: (() => void)[] = []
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup()
})

function tempDir(prefix = 'dsh-emergency-hub-'): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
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

interface NodeHandle {
  readonly manager: HubCapabilityManager
  readonly journal: EmergencyJournal
  readonly base: { state: HubState }
  readonly raftProposals: HubCommand[]
}

function makeNetwork() {
  const members = new Map<string, NodeHandle>()
  const offline = new Set<string>()
  const exchangeFor = (id: string): HubCapabilityExchange => ({
    exchange: async (peer) => {
      if (offline.has(id) || offline.has(peer)) throw new Error('peer offline')
      const target = members.get(peer)
      if (target === undefined) throw new Error('unknown peer')
      return target.manager.exchangePayload()
    },
  })
  return {
    members,
    offline,
    register(id: string, handle: NodeHandle) {
      members.set(id, handle)
    },
    exchangeFor,
  }
}

type Network = ReturnType<typeof makeNetwork>

function makeNode(options: {
  readonly node: string
  readonly voters: readonly string[]
  readonly timeoutMs?: number
  readonly clock?: ReturnType<typeof fakeClock>
  readonly network?: Network
  readonly connect?: boolean
  readonly leader?: () => ActiveQuorumLeader | null
  readonly raftRejects?: boolean
  readonly initialState?: HubState
  readonly stateDir?: string
  readonly lastSeenWall?: number
  readonly syncFromOwner?: HubCapabilityManagerOptions['syncFromOwner']
  readonly replayToOwner?: HubCapabilityManagerOptions['replayToOwner']
}): NodeHandle {
  const clock = options.clock ?? fakeClock()
  const stateDir = options.stateDir ?? tempDir()
  const journal = new EmergencyJournal({ stateDir, nodeId: options.node })
  const base = { state: options.initialState ?? emptyHubState() }
  const raftProposals: HubCommand[] = []
  const manager = new HubCapabilityManager({
    localNodeId: options.node,
    initialVoters: options.voters,
    timeoutMs: options.timeoutMs ?? 1000,
    stateDir,
    journal,
    baseState: () => base.state,
    activeLeader: () => options.leader?.() ?? null,
    proposeRaft: async (command) => {
      if (options.raftRejects === true) {
        throw Object.assign(new Error('no Raft quorum'), { code: 'not-leader' })
      }
      base.state = applyHubCommand(base.state, command)
      raftProposals.push(command)
    },
    ...(options.network !== undefined && options.connect !== false
      ? { exchange: options.network.exchangeFor(options.node) }
      : {}),
    refreshIntervalMs: 0,
    nowMono: clock.nowMono,
    nowWall: clock.nowWall,
    ...(options.lastSeenWall === undefined ? {} : { lastSeenWall: options.lastSeenWall }),
    ...(options.syncFromOwner === undefined ? {} : { syncFromOwner: options.syncFromOwner }),
    ...(options.replayToOwner === undefined ? {} : { replayToOwner: options.replayToOwner }),
    logger: { info() {}, warn() {}, debug() {}, error() {} },
  })
  const handle: NodeHandle = { manager, journal, base, raftProposals }
  options.network?.register(options.node, handle)
  return handle
}

describe('Telegram emergency Hub capability ownership', () => {
  it('defaults the failover timeout to five minutes and validates configured overrides', () => {
    const defaults = resolveConfig({
      token: 'secret',
      ownerId: 7,
      chatId: -1001,
      instanceId: 'desk',
    })
    expect(defaults.kind).toBe('active')
    if (defaults.kind !== 'active') return
    expect(defaults.config.failoverTimeoutMs).toBe(300_000)
    const custom = resolveConfig({
      token: 'secret',
      ownerId: 7,
      chatId: -1001,
      instanceId: 'desk',
      failoverTimeoutMs: 1500,
    })
    expect(custom.kind === 'active' ? custom.config.failoverTimeoutMs : undefined).toBe(1500)
    const mesh = resolveMeshConfig(
      {
        listenHost: '127.0.0.1',
        listenPort: 43170,
        peers: [],
        caFile: 'ca.crt',
        certFile: 'node.crt',
        keyFile: 'node.key',
        failoverTimeoutMs: 1500,
      },
      'desk',
    )
    expect(mesh.kind === 'valid' ? mesh.config.failoverTimeoutMs : undefined).toBe(1500)
    const invalid = resolveMeshConfig(
      {
        listenHost: '127.0.0.1',
        listenPort: 43170,
        peers: [],
        caFile: 'ca.crt',
        certFile: 'node.crt',
        keyFile: 'node.key',
        failoverTimeoutMs: 0,
      },
      'desk',
    )
    expect(invalid.kind).toBe('invalid')
  })

  it('uses the verified inbound exchange payload for peer ownership and returning yield', async () => {
    const clock = fakeClock(0, 10_000)
    const network = makeNetwork()
    network.offline.add('desk')
    const synced: string[] = []
    const node = makeNode({
      node: 'desk',
      voters: ['desk', 'laptop'],
      timeoutMs: 1000,
      clock,
      network,
      lastSeenWall: 0,
      syncFromOwner: async (owner) => {
        synced.push(owner)
      },
    })
    const peerPayload = {
      nodeId: 'laptop',
      ownership: {
        capability: TELEGRAM_HUB_CAPABILITY,
        mode: 'emergency' as const,
        ownerNodeId: 'laptop',
        localIsOwner: true,
        servingAllowed: true,
        generation: 2,
        term: null,
        epoch: null,
        emergency: true,
        emergencyEligible: true,
      },
      activeLeader: { nodeId: 'laptop', term: 1, epoch: 1 },
      returning: { required: false, checked: true },
    }
    const reply = node.manager.handleExchange('laptop', peerPayload)
    expect(reply.nodeId).toBe('desk')
    expect(reply.ownership?.ownerNodeId).not.toBe('laptop')
    expect(reply.activeLeader).toBeNull()

    await node.manager.refresh()
    expect(synced).toEqual(['laptop'])
    expect(node.manager.ownership()).toMatchObject({
      mode: 'none',
      ownerNodeId: 'laptop',
      localIsOwner: false,
      servingAllowed: false,
      reason: 'yielded-to-current-owner',
    })
  })

  it('operates directly on one voter and then replays staged work into Raft leadership', async () => {
    const clock = fakeClock()
    let leader: ActiveQuorumLeader | null = null
    const node = makeNode({
      node: 'n1',
      voters: ['n1'],
      clock,
      leader: () => leader,
    })
    await node.manager.refresh()
    let ownership = node.manager.ownership()
    expect(ownership).toMatchObject({
      capability: TELEGRAM_HUB_CAPABILITY,
      mode: 'direct',
      ownerNodeId: 'n1',
      localIsOwner: true,
      servingAllowed: true,
    })
    expect(node.manager.leadership().isActiveLeader()).toBe(true)
    expect(node.manager.leadership().activeLease()).toMatchObject({
      term: expect.any(Number),
      epoch: 1,
    })

    await node.manager.proposer().propose({ type: 'hub.bind', chatId: -1001, ownerId: 7 })
    expect(node.journal.pendingCount).toBe(1)
    expect(node.manager.snapshot().capabilities[TELEGRAM_HUB_CAPABILITY]?.localIsOwner).toBe(true)

    leader = { nodeId: 'n1', term: 3, epoch: 2 }
    await node.manager.refresh()
    ownership = node.manager.ownership()
    expect(ownership).toMatchObject({
      mode: 'raft-leader',
      ownerNodeId: 'n1',
      localIsOwner: true,
      servingAllowed: true,
    })
    expect(node.journal.pendingCount).toBe(0)
    expect(node.base.state.boundChatId).toBe(-1001)
    expect(node.raftProposals).toHaveLength(1)
    expect(node.manager.leadership().activeLease()).toEqual({ term: 3, epoch: 2 })
  })

  it('follows the active Raft leader and never lets a follower serve', async () => {
    const clock = fakeClock()
    const network = makeNetwork()
    const follower = makeNode({
      node: 'n1',
      voters: ['n1', 'n2'],
      clock,
      network,
      leader: () => ({ nodeId: 'n2', term: 5, epoch: 3 }),
    })
    const leader = makeNode({
      node: 'n2',
      voters: ['n1', 'n2'],
      clock,
      network,
      leader: () => ({ nodeId: 'n2', term: 5, epoch: 3 }),
    })
    await follower.manager.refresh()
    await leader.manager.refresh()
    expect(follower.manager.ownership()).toMatchObject({
      mode: 'raft-leader',
      ownerNodeId: 'n2',
      localIsOwner: false,
      servingAllowed: false,
    })
    expect(follower.manager.leadership().isActiveLeader()).toBe(false)
    expect(follower.manager.leadership().activeLease()).toBeUndefined()
    expect(leader.manager.ownership()).toMatchObject({
      mode: 'raft-leader',
      ownerNodeId: 'n2',
      localIsOwner: true,
      servingAllowed: true,
    })
    expect(leader.manager.leadership().activeLease()).toEqual({ term: 5, epoch: 3 })
  })

  it('waits the full timeout on cold start and after leader/follower loss at two voters', async () => {
    const clock = fakeClock()
    const leader: ActiveQuorumLeader | null = null
    const node = makeNode({
      node: 'n1',
      voters: ['n1', 'n2'],
      timeoutMs: 1000,
      clock,
      connect: false,
      leader: () => leader,
    })
    await node.manager.refresh()
    expect(node.manager.ownership()).toMatchObject({
      mode: 'none',
      servingAllowed: false,
      reason: 'quorum-absent',
    })
    clock.advance(999)
    await node.manager.refresh()
    expect(node.manager.ownership().servingAllowed).toBe(false)
    clock.advance(1)
    await node.manager.refresh()
    expect(node.manager.ownership()).toMatchObject({
      mode: 'emergency',
      ownerNodeId: 'n1',
      localIsOwner: true,
      servingAllowed: true,
    })

    const lossClock = fakeClock()
    let lossLeader: ActiveQuorumLeader | null = { nodeId: 'n1', term: 2, epoch: 1 }
    const loss = makeNode({
      node: 'n1',
      voters: ['n1', 'n2'],
      timeoutMs: 1000,
      clock: lossClock,
      connect: false,
      leader: () => lossLeader,
    })
    await loss.manager.refresh()
    expect(loss.manager.ownership().mode).toBe('raft-leader')
    lossLeader = null
    lossClock.advance(400)
    await loss.manager.refresh()
    expect(loss.manager.ownership()).toMatchObject({
      mode: 'none',
      servingAllowed: false,
      reason: 'quorum-absent',
    })
    lossClock.advance(999)
    await loss.manager.refresh()
    expect(loss.manager.ownership().servingAllowed).toBe(false)
    lossClock.advance(1)
    await loss.manager.refresh()
    expect(loss.manager.ownership()).toMatchObject({
      mode: 'emergency',
      ownerNodeId: 'n1',
      servingAllowed: true,
    })
  })

  it('activates a single remaining voter at three or more voters', async () => {
    const clock = fakeClock()
    const node = makeNode({
      node: 'n3',
      voters: ['n1', 'n2', 'n3'],
      timeoutMs: 500,
      clock,
      connect: false,
    })
    await node.manager.refresh()
    clock.advance(499)
    await node.manager.refresh()
    expect(node.manager.ownership().servingAllowed).toBe(false)
    clock.advance(1)
    await node.manager.refresh()
    expect(node.manager.ownership()).toMatchObject({
      mode: 'emergency',
      ownerNodeId: 'n3',
      localIsOwner: true,
      servingAllowed: true,
      emergency: true,
    })
  })

  it('keeps the timer through connected-minority peer contact and selects one fixed-priority owner', async () => {
    const clock = fakeClock()
    const voters = ['n2', 'n1', 'n4', 'n3', 'n5']
    const network = makeNetwork()
    const first = makeNode({ node: 'n2', voters, timeoutMs: 1000, clock, network })
    const second = makeNode({ node: 'n1', voters, timeoutMs: 1000, clock, network })
    network.offline.add('n3')
    network.offline.add('n4')
    network.offline.add('n5')
    await first.manager.refresh()
    await second.manager.refresh()
    clock.advance(500)
    // Peer contact keeps the minority connected but must not reset the absence timer.
    await first.manager.refresh()
    await second.manager.refresh()
    expect(first.manager.ownership().servingAllowed).toBe(false)
    expect(second.manager.ownership().servingAllowed).toBe(false)
    clock.advance(500)
    const firstSnapshot = await first.manager.refresh()
    const secondSnapshot = await second.manager.refresh()
    expect(firstSnapshot?.absence.expired).toBe(true)
    expect(secondSnapshot?.absence.expired).toBe(true)
    expect(first.manager.ownership()).toMatchObject({
      mode: 'emergency',
      ownerNodeId: 'n2',
      localIsOwner: true,
      servingAllowed: true,
      candidates: ['n2', 'n1'],
    })
    expect(second.manager.ownership()).toMatchObject({
      mode: 'emergency',
      ownerNodeId: 'n2',
      localIsOwner: false,
      servingAllowed: false,
      candidates: ['n2', 'n1'],
    })
    expect(first.manager.status().partition).toMatchObject({
      partitioned: true,
      unreachableVoters: ['n4', 'n3', 'n5'],
      possibleConcurrentOwners: true,
    })
  })

  it('scopes emergency ownership to the Telegram capability and leaves Raft control-plane fencing strict', async () => {
    const clock = fakeClock()
    const node = makeNode({
      node: 'n1',
      voters: ['n1', 'n2', 'n3'],
      timeoutMs: 100,
      clock,
      connect: false,
      raftRejects: true,
    })
    let controlPlaneAllowed = false
    const membershipMutation = (): void => {
      if (!controlPlaneAllowed)
        throw new Error('control-plane requires an active Raft quorum lease')
    }
    await node.manager.refresh()
    clock.advance(100)
    const snapshot = await node.manager.refresh()
    expect(snapshot?.capabilities[TELEGRAM_HUB_CAPABILITY]).toMatchObject({
      mode: 'emergency',
      ownerNodeId: 'n1',
      servingAllowed: true,
    })
    expect(snapshot?.capabilities[MEMORY_WRITER_CAPABILITY]).toMatchObject({
      mode: 'none',
      reason: 'emergency-disabled',
      servingAllowed: false,
    })
    await node.manager.proposer().propose({ type: 'hub.bind', chatId: -1001, ownerId: 7 })
    expect(node.journal.pendingCount).toBe(1)
    expect(node.raftProposals).toHaveLength(0)
    expect(() => membershipMutation()).toThrow('active Raft quorum lease')
    controlPlaneAllowed = true
    expect(() => membershipMutation()).not.toThrow()
  })

  it.skipIf(!opensslAvailable())(
    'routes hub.* RPC to the capability owner and activates real emergency polling after leader loss',
    async () => {
      const ports = await freePorts(2)
      const directory = tempDir('dsh-emergency-runtime-')
      const ids = ['desk', 'laptop']
      const bundle = join(directory, 'bundle')
      const cluster = provisionCluster(
        {
          schema: 1,
          clusterId: 'emergency-runtime',
          telegram: { token: '123456:TEST-ONLY', ownerId: 7, chatId: -1001 },
          defaults: { listenHost: '127.0.0.1', listenPort: ports[0]! },
          nodes: ids.map((id, index) => ({
            id,
            host: '127.0.0.1',
            port: ports[index]!,
            computerName: id.toUpperCase(),
          })),
        },
        bundle,
      )
      const telegrams = new Map(ids.map((id) => [id, new RuntimeTelegram()]))
      const runtimes: MeshRuntime[] = []
      const start = async (id: string, index: number): Promise<MeshRuntime> => {
        const node = must(cluster.nodes[index], `node ${id}`)
        const runtime = new MeshRuntime({
          nodeId: id,
          label: id,
          ownerId: 7,
          chatId: -1001,
          mesh: {
            listenHost: '127.0.0.1',
            listenPort: node.port,
            peers: cluster.nodes
              .filter((peer) => peer.id !== id)
              .map((peer) => ({ id: peer.id, host: peer.host, port: peer.port })),
            caFile: join(bundle, 'ca.crt'),
            certFile: join(bundle, 'nodes', id, 'node.crt'),
            keyFile: join(bundle, 'nodes', id, 'node.key'),
            heartbeatIntervalMs: 30,
            electionTimeoutMs: 120,
            leaseDurationMs: 80,
            rpcTimeoutMs: 150,
            pollTimeoutSec: 1,
            handoffDelayMs: 0,
          },
          stateDir: join(directory, id),
          voters: ids,
          initialHubState: {
            ...emptyHubState(),
            boundChatId: -1001,
            boundOwnerId: 7,
          },
          telegram: telegrams.get(id),
          sessions: { get: () => undefined, flush: async () => true },
          controller: {
            list: async () => ({ items: [] }),
            prompt: async () => ({ accepted: true }),
            cancel: () => ({ accepted: true }),
            resolveAgent: async () => ({ error: { code: 'session/not-found' } }),
          },
          failoverTimeoutMs: 250,
          capabilityRefreshIntervalMs: 25,
          recoverySyncIntervalMs: 50,
          logger: { info() {}, warn() {}, debug() {}, error() {} },
        })
        runtimes.push(runtime)
        await runtime.start()
        return runtime
      }
      try {
        const desk = await start('desk', 0)
        const laptop = await start('laptop', 1)
        await waitFor(() => desk.raft.isActiveLeader() || laptop.raft.isActiveLeader(), 12_000)
        const leader = must(
          [desk, laptop].find((runtime) => runtime.raft.isActiveLeader()),
          'initial leader',
        )
        const follower = leader === desk ? laptop : desk
        const leaderId = leader.nodeId
        const followerId = follower.nodeId

        await waitFor(
          () =>
            follower.capability.ownership().ownerNodeId === leaderId &&
            follower.capability.ownership().mode === 'raft-leader',
          12_000,
        )
        const heartbeat = await follower.callHubRpc<{ nodeId: string }>('hub.heartbeat', {})
        expect(heartbeat.nodeId).toBe(leaderId)

        await leader.stop()
        await waitFor(
          () =>
            follower.capability.ownership().mode === 'emergency' &&
            follower.capability.ownership().localIsOwner &&
            follower.capability.ownership().servingAllowed,
          12_000,
        )
        expect(follower.raft.isActiveLeader()).toBe(false)
        expect(follower.emergencyStatus().capability).toMatchObject({
          emergencyActive: true,
          ownership: { mode: 'emergency', ownerNodeId: followerId },
        })
        expect(follower.emergencyStatus().disclosure).toContain('external arbiter')
        const emergencyHeartbeat = await follower.callHubRpc<{ nodeId: string }>(
          'hub.heartbeat',
          {},
        )
        expect(emergencyHeartbeat.nodeId).toBe(followerId)
        // Raft control-plane mutation still requires a majority lease.
        await expect(
          follower.raft.propose({ type: 'hub.bind', chatId: 1, ownerId: 1 }),
        ).rejects.toThrow()

        const survivorTelegram = must(telegrams.get(followerId), 'survivor telegram')
        survivorTelegram.queue({
          update_id: 50,
          message: {
            message_id: 50,
            chat: { id: -1001, type: 'supergroup' },
            from: { id: 7 },
            text: '/inbox',
          },
        })
        await waitFor(
          () => survivorTelegram.sent.some((entry) => entry.text.includes('Inbox is clear')),
          12_000,
        )
        expect(survivorTelegram.getUpdatesCalls).toBeGreaterThan(0)
      } finally {
        await Promise.allSettled(runtimes.map((runtime) => runtime.stop()))
      }
    },
    30_000,
  )
})

function must<T>(value: T | undefined, label: string): T {
  if (value === undefined) throw new Error(`missing ${label}`)
  return value
}

function opensslAvailable(): boolean {
  try {
    execFileSync('openssl', ['version'], { stdio: 'ignore', windowsHide: true })
    return true
  } catch {
    return false
  }
}

async function waitFor(condition: () => boolean, timeoutMs = 3000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (!condition()) {
    if (Date.now() > deadline) throw new Error('waitFor timed out')
    await new Promise((resolve) => setTimeout(resolve, 15))
  }
}

async function freePorts(count: number): Promise<number[]> {
  const servers = await Promise.all(
    Array.from(
      { length: count },
      () =>
        new Promise<{ server: ReturnType<typeof createServer>; port: number }>(
          (resolve, reject) => {
            const server = createServer()
            server.once('error', reject)
            server.listen(0, '127.0.0.1', () => {
              const address = server.address()
              if (address === null || typeof address === 'string') {
                reject(new Error('no TCP port'))
                return
              }
              resolve({ server, port: address.port })
            })
          },
        ),
    ),
  )
  try {
    return servers.map((entry) => entry.port)
  } finally {
    await Promise.all(
      servers.map((entry) => new Promise<void>((resolve) => entry.server.close(() => resolve()))),
    )
  }
}

class RuntimeTelegram implements HubTelegram {
  readonly updates: TelegramUpdate[] = []
  readonly sent: { text: string; threadId?: number; replyMarkup?: InlineKeyboard | null }[] = []
  getUpdatesCalls = 0
  private nextMessageId = 100
  private waiters: (() => void)[] = []

  queue(update: TelegramUpdate): void {
    this.updates.push(update)
    for (const wake of this.waiters.splice(0)) wake()
  }
  async getMe() {
    return { id: 99, username: 'dsh_mesh_bot' }
  }
  async getChatMemberCount() {
    return 2
  }
  async getChatMember(_chatId: number, userId: number) {
    return { status: userId === 99 ? 'administrator' : 'member', user: { id: userId } }
  }
  async getUpdates(_offset: number | undefined, _timeout: number, signal?: AbortSignal) {
    this.getUpdatesCalls += 1
    if (this.updates.length > 0) return this.updates.splice(0)
    await new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, 10)
      const wake = (): void => {
        clearTimeout(timer)
        resolve()
      }
      this.waiters.push(wake)
      const abort = (): void => {
        clearTimeout(timer)
        resolve()
      }
      if (signal?.aborted) abort()
      else signal?.addEventListener('abort', abort, { once: true })
    })
    return this.updates.splice(0)
  }
  async sendMessage(
    chatId: number,
    text: string,
    options: {
      threadId?: number
      replyMarkup?: InlineKeyboard | null
      parseMode?: 'HTML'
    } = {},
  ): Promise<TelegramMessage> {
    this.sent.push({
      text,
      ...(options.threadId === undefined ? {} : { threadId: options.threadId }),
      ...(options.replyMarkup === undefined ? {} : { replyMarkup: options.replyMarkup }),
    })
    return { message_id: this.nextMessageId++, chat: { id: chatId } }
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
