import { describe, expect, it } from 'vitest'
import { isRecord } from '../src/guards.js'
import {
  type AppendEntriesRequest,
  type LogEntry,
  RAFT_STATE_FORMAT,
  RAFT_STATE_VERSION,
  type RaftClock,
  RaftNode,
  type RaftOptions,
  type RaftPeerEndpoint,
  type RaftPersistedState,
  type RaftPersistedStateV2,
  type RaftStorage,
  type RaftTransport,
  type RequestVoteRequest,
} from '../src/raft.js'
import { assertSnapshotSafe, SnapshotError } from '../src/snapshot.js'

interface HubFixture {
  readonly topics: readonly Record<string, unknown>[]
  readonly outbox: readonly Record<string, unknown>[]
  readonly interactions: readonly Record<string, unknown>[]
  readonly actions: readonly string[]
  readonly drafts: readonly Record<string, unknown>[]
  readonly routing: readonly Record<string, unknown>[]
  readonly boundedPayload: Record<string, unknown>
}

interface TestState {
  readonly applied: readonly unknown[]
  readonly hub: HubFixture
}

const EMPTY_HUB: HubFixture = {
  topics: [],
  outbox: [],
  interactions: [],
  actions: [],
  drafts: [],
  routing: [],
  boundedPayload: {},
}

const HUB_FIXTURE: HubFixture = {
  topics: [{ id: 'topic-1', name: 'General' }],
  outbox: [{ id: 'out-1', text: 'hello', routing: { chatId: 1, threadId: 2 } }],
  interactions: [{ id: 'int-1', kind: 'question', status: 'pending' }],
  actions: ['allow', 'deny'],
  drafts: [{ key: '1:2', text: 'kept draft' }],
  routing: [{ topicId: 'topic-1', chatId: 1 }],
  boundedPayload: { bytes: 128, text: 'bounded hub payload' },
}

function cloneJson<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T
}

function initialState(): TestState {
  return { applied: [], hub: cloneJson(EMPTY_HUB) }
}

function reduce(state: TestState, entry: LogEntry): TestState {
  const command = entry.command
  let hub = state.hub
  if (isRecord(command) && command.kind === 'hub.patch' && isRecord(command.patch)) {
    hub = { ...state.hub, ...(command.patch as Partial<HubFixture>) }
  }
  return { applied: [...state.applied, command], hub }
}

interface ManualTimer {
  readonly id: number
  readonly at: number
  readonly run: () => void
}

async function settle(): Promise<void> {
  await new Promise<void>((resolve) => setImmediate(resolve))
}

async function waitFor(predicate: () => boolean, attempts = 200): Promise<void> {
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    if (predicate()) return
    await settle()
  }
  throw new Error('condition was not reached')
}

class ManualClock implements RaftClock {
  private time = 0
  private nextId = 1
  private readonly timers = new Map<number, ManualTimer>()

  now(): number {
    return this.time
  }

  setTimeout(callback: () => void, delayMs: number): unknown {
    const id = this.nextId
    this.nextId += 1
    this.timers.set(id, { id, at: this.time + Math.max(0, delayMs), run: callback })
    return id
  }

  clearTimeout(handle: unknown): void {
    if (typeof handle === 'number') this.timers.delete(handle)
  }

  async advance(ms: number): Promise<void> {
    const target = this.time + ms
    for (;;) {
      let next: ManualTimer | undefined
      for (const timer of this.timers.values()) {
        if (timer.at > target) continue
        if (
          next === undefined ||
          timer.at < next.at ||
          (timer.at === next.at && timer.id < next.id)
        ) {
          next = timer
        }
      }
      if (next === undefined) break
      this.timers.delete(next.id)
      this.time = Math.max(this.time, next.at)
      next.run()
      await settle()
    }
    this.time = target
    await settle()
  }
}

class InProcessNetwork {
  readonly nodes = new Map<string, RaftNode<TestState>>()
  readonly isolated = new Set<string>()

  isolate(id: string, value = true): void {
    if (value) this.isolated.add(id)
    else this.isolated.delete(id)
  }

  transportFor(from: string): RaftTransport {
    const target = (peer: string, signal?: AbortSignal): RaftNode<TestState> => {
      if (signal?.aborted) throw new Error('aborted')
      if (this.isolated.has(from) || this.isolated.has(peer)) throw new Error('unreachable')
      const node = this.nodes.get(peer)
      if (node === undefined || node.isStopped) throw new Error('unreachable')
      return node
    }
    return {
      requestVote: (peer: string, request: RequestVoteRequest, signal?: AbortSignal) =>
        target(peer, signal).handleRequestVote(request),
      appendEntries: (peer: string, request: AppendEntriesRequest, signal?: AbortSignal) =>
        target(peer, signal).handleAppendEntries(request),
    }
  }
}

class MemoryStorage implements RaftStorage<TestState> {
  state: RaftPersistedState<TestState> | null
  saves = 0

  constructor(initial: RaftPersistedState<TestState> | null = null) {
    this.state = initial === null ? null : cloneJson(initial)
  }

  load(): RaftPersistedState<TestState> | null {
    return this.state === null ? null : cloneJson(this.state)
  }

  save(state: RaftPersistedState<TestState>): void {
    this.saves += 1
    this.state = cloneJson(state)
  }
}

interface ClusterOptions {
  readonly randoms?: Readonly<Record<string, number>>
  readonly endpoints?: Readonly<Record<string, RaftPeerEndpoint>>
  readonly heartbeatIntervalMs?: number
  readonly electionTimeoutMs?: number
  readonly leaseDurationMs?: number
  readonly handoffDelayMs?: number
  readonly rpcTimeoutMs?: number
  readonly maxEntriesPerAppend?: number
  readonly snapshotThreshold?: number
}

class TestCluster {
  readonly clock = new ManualClock()
  readonly network = new InProcessNetwork()
  readonly storages = new Map<string, MemoryStorage>()
  readonly nodes = new Map<string, RaftNode<TestState>>()
  private readonly randoms: Readonly<Record<string, number>>
  private readonly endpoints: Readonly<Record<string, RaftPeerEndpoint>>
  private readonly timing: Required<Omit<ClusterOptions, 'randoms' | 'endpoints'>>

  constructor(
    readonly ids: readonly string[],
    options: ClusterOptions = {},
  ) {
    const { randoms, endpoints, ...timing } = options
    this.endpoints = endpoints ?? {}
    this.randoms =
      randoms ??
      Object.fromEntries(
        ids.map((id, index) => [id, index === 0 ? 0 : Math.min(0.8, 0.2 + index * 0.3)]),
      )
    this.timing = {
      heartbeatIntervalMs: timing.heartbeatIntervalMs ?? 100,
      electionTimeoutMs: timing.electionTimeoutMs ?? 400,
      leaseDurationMs: timing.leaseDurationMs ?? 300,
      handoffDelayMs: timing.handoffDelayMs ?? 200,
      rpcTimeoutMs: timing.rpcTimeoutMs ?? 80,
      maxEntriesPerAppend: timing.maxEntriesPerAppend ?? 2,
      snapshotThreshold: timing.snapshotThreshold ?? 100,
    }
    for (const id of ids) {
      this.storages.set(id, new MemoryStorage())
      this.spawn(id)
    }
  }

  spawn(id: string, overrides: Partial<RaftOptions<TestState>> = {}): RaftNode<TestState> {
    const storage = this.storages.get(id)
    if (storage === undefined) throw new Error(`missing test storage for ${id}`)
    const node = new RaftNode<TestState>({
      id,
      voters: this.ids,
      initialEndpoints: this.endpoints,
      transport: this.network.transportFor(id),
      storage,
      initialState,
      onApply: reduce,
      clock: this.clock,
      random: () => this.randoms[id] ?? 0,
      ...this.timing,
      ...overrides,
    })
    this.nodes.set(id, node)
    this.network.nodes.set(id, node)
    return node
  }

  node(id: string): RaftNode<TestState> {
    const node = this.nodes.get(id)
    if (node === undefined) throw new Error(`missing test node ${id}`)
    return node
  }

  async startAll(): Promise<void> {
    for (const id of this.ids) await this.node(id).start()
  }

  async stopAll(): Promise<void> {
    for (const id of this.nodes.keys()) await this.node(id).stop()
  }

  activeIds(): string[] {
    return [...this.nodes.keys()].filter((id) => this.node(id).isActiveLeader())
  }

  async advanceTracked(ms: number, step = 10): Promise<void> {
    let remaining = ms
    while (remaining > 0) {
      const delta = Math.min(step, remaining)
      await this.clock.advance(delta)
      remaining -= delta
      expect(
        this.activeIds().length,
        `two active leaders at ${this.clock.now()}ms`,
      ).toBeLessThanOrEqual(1)
    }
  }
}

describe('Raft core', () => {
  it('elects a single voter immediately and applies committed commands', async () => {
    const cluster = new TestCluster(['solo'])
    await cluster.startAll()
    await cluster.clock.advance(400)
    const node = cluster.node('solo')
    expect(node.isActiveLeader()).toBe(true)

    const result = await node.propose('hello')
    expect(result.index).toBe(2)
    expect(node.state.applied).toEqual(['hello'])
  })

  it('reports an uncommitted membership operation as pending until its config entry is applied', async () => {
    const cluster = new TestCluster(['n1', 'n2', 'n3'], {
      leaseDurationMs: 800,
      electionTimeoutMs: 900,
      heartbeatIntervalMs: 100,
      rpcTimeoutMs: 30,
      handoffDelayMs: 0,
    })
    await cluster.startAll()
    await cluster.advanceTracked(1800)
    const leader = [...cluster.nodes.values()].find((node) => node.isActiveLeader())
    expect(leader).toBeDefined()
    if (leader === undefined) return
    const others = ['n1', 'n2', 'n3'].filter((id) => id !== leader.id)
    for (const id of others) cluster.network.isolate(id)
    const pending = leader
      .addWorker(
        'w1',
        { host: '127.0.0.1', port: 7001 },
        { timeoutMs: 20, authorization: { proofId: 'proof-pending' } as never },
      )
      .catch((error: unknown) => error)
    await settle()
    await settle()
    await cluster.clock.advance(30)
    await expect(pending).resolves.toMatchObject({ code: 'timeout' })
    expect(leader.membershipOperationState('w1', 'proof-pending')).toBe('pending')
    expect(leader.committedRoleOf('w1')).toBeUndefined()
    expect(leader.isActiveLeader()).toBe(true)

    for (const id of others) cluster.network.isolate(id, false)
    await cluster.advanceTracked(400)
    await waitFor(() => leader.membershipOperationState('w1', 'proof-pending') === 'committed')
    expect(leader.committedRoleOf('w1')).toBe('worker')
    await cluster.stopAll()
  })

  it('pauses and fences leadership when quorum is lost', async () => {
    const cluster = new TestCluster(['n1', 'n2'])
    await cluster.startAll()
    await cluster.advanceTracked(1000)
    const leader = [...cluster.nodes.values()].find((node) => node.isActiveLeader())
    expect(leader).toBeDefined()
    expect(leader?.isActiveLeader()).toBe(true)

    // An isolated 2-node cluster has no majority, so no active leader remains.
    const leaderId = leader?.id ?? ''
    cluster.network.isolate(leaderId)
    await cluster.advanceTracked(1000)
    expect(cluster.activeIds()).toHaveLength(0)
    expect(leader?.activeLease()).toBeNull()
    await expect(leader?.propose('blocked')).rejects.toMatchObject({ code: 'lease-expired' })
  })

  it('rejects AppendEntries from a non-voting worker on a learner', async () => {
    const cluster = new TestCluster(['n1', 'n2'])
    cluster.storages.set('w1', new MemoryStorage())
    const learner = cluster.spawn('w1', {
      voters: ['n1', 'n2'],
      workers: ['w1', 'w2'],
      learner: true,
    })
    await learner.start()
    const response = await learner.handleAppendEntries({
      term: 1,
      leaderId: 'w2',
      prevLogIndex: 0,
      prevLogTerm: 0,
      entries: [],
      leaderCommit: 0,
    })
    expect(response.success).toBe(false)
    await learner.stop()
  })

  it('confirms replicated owner-trust currency only under an active quorum lease', async () => {
    const cluster = new TestCluster(['n1', 'n2'])
    await cluster.startAll()
    await cluster.advanceTracked(1000)
    const leader = [...cluster.nodes.values()].find((node) => node.isActiveLeader())
    expect(leader).toBeDefined()
    const follower = [...cluster.nodes.values()].find((node) => node.id !== leader?.id)
    expect(follower).toBeDefined()
    expect(leader?.quorumConfirmedAt(5_000)).toEqual(expect.any(Number))
    await waitFor(() => follower?.quorumConfirmedAt(5_000) !== null)
    expect(typeof follower?.quorumConfirmedAt(5_000)).toBe('number')

    cluster.network.isolate(leader?.id ?? '')
    await cluster.advanceTracked(1_000)
    expect(leader?.isActiveLeader()).toBe(false)
    expect(leader?.quorumConfirmedAt(5_000)).toBeNull()
    expect(follower?.quorumConfirmedAt(5_000)).toBeNull()
    await cluster.stopAll()
  })

  it('fences an old leader after failover and catches it up', async () => {
    const cluster = new TestCluster(['n1', 'n2', 'n3'])
    await cluster.startAll()
    await cluster.advanceTracked(1000)
    const oldLeader = [...cluster.nodes.values()].find((node) => node.isActiveLeader())
    expect(oldLeader).toBeDefined()
    await oldLeader?.propose('before-failover')
    const oldTerm = oldLeader?.term ?? 0
    const oldId = oldLeader?.id ?? ''

    cluster.network.isolate(oldId)
    await cluster.advanceTracked(1500)
    const newLeader = [...cluster.nodes.values()].find((node) => node.isActiveLeader())
    expect(newLeader).toBeDefined()
    expect(newLeader?.id).not.toBe(oldId)
    expect(newLeader?.term ?? 0).toBeGreaterThan(oldTerm)
    await newLeader?.propose('after-failover')

    cluster.network.isolate(oldId, false)
    await cluster.advanceTracked(1200)
    expect(oldLeader?.role).toBe('follower')
    expect(oldLeader?.leaderId).toBe(newLeader?.id)
    expect(oldLeader?.state.applied).toContain('after-failover')
    const staleVote = await newLeader?.handleRequestVote({
      term: oldTerm,
      candidateId: oldId,
      lastLogIndex: 0,
      lastLogTerm: 0,
    })
    expect(staleVote?.voteGranted).toBe(false)
  })

  it('compacts applied entries into a complete snapshot and restores snapshot plus tail', async () => {
    const cluster = new TestCluster(['solo'], { snapshotThreshold: 3 })
    await cluster.startAll()
    await cluster.clock.advance(400)
    const node = cluster.node('solo')
    const storage = cluster.storages.get('solo')
    expect(storage).toBeDefined()

    await node.propose({ kind: 'hub.patch', patch: HUB_FIXTURE })
    await node.propose('one')
    await waitFor(() => {
      const state = storage?.state
      return (
        state !== null &&
        state !== undefined &&
        'format' in state &&
        state.format === RAFT_STATE_FORMAT &&
        state.snapshot !== null
      )
    })
    await node.propose('two')

    const snapshotState = storage?.state as RaftPersistedStateV2<TestState>
    expect(snapshotState.format).toBe(RAFT_STATE_FORMAT)
    expect(snapshotState.version).toBe(RAFT_STATE_VERSION)
    expect(snapshotState.snapshot?.state.hub).toEqual(HUB_FIXTURE)
    expect(snapshotState.entries.length).toBeGreaterThan(0)
    expect(snapshotState).not.toHaveProperty('log')
    const snapshotJson = JSON.stringify(snapshotState.snapshot)
    expect(snapshotJson).toContain('topic-1')
    expect(snapshotJson).toContain('bounded hub payload')
    expect(snapshotJson).not.toMatch(/transcript|attachment|private\s*key|credentials/i)
    expect(node.lastLogIndex - node.snapshotIndex).toBeLessThan(3)

    const beforeStop = cloneJson(node.state)
    await node.stop()
    const restarted = cluster.spawn('solo')
    await restarted.start()
    expect(restarted.snapshotIndex).toBeGreaterThan(0)
    expect(restarted.state).toEqual(beforeStop)
    expect(restarted.state.hub).toEqual(HUB_FIXTURE)
  })

  it('rejects snapshots carrying transcripts, attachments, private keys or credentials', () => {
    expect(() => assertSnapshotSafe(HUB_FIXTURE)).not.toThrow()
    const unsafe: unknown[] = [
      { helperTranscripts: [] },
      { transcript: 'full text' },
      { attachments: [{ name: 'file.txt' }] },
      { privateKey: 'not-a-key' },
      { credentials: { token: 'x' } },
      { apiKey: 'test' },
      { accessToken: 'test' },
      { token: 'test' },
      { password: 'test' },
      { secret: 'test' },
      { signingKey: 'raw' },
      { sessionId: 's', messages: ['full transcript'] },
      {
        nested: {
          secret: ['-----BEGIN', 'PRIVATE KEY-----'].join(' ') + String.fromCharCode(10) + 'abc',
        },
      },
    ]
    for (const state of unsafe) {
      expect(() => assertSnapshotSafe(state)).toThrow(SnapshotError)
    }
  })

  it('catches a lagging follower up with a compacted snapshot and tail', async () => {
    const cluster = new TestCluster(['n1', 'n2', 'n3'], { snapshotThreshold: 2 })
    await cluster.startAll()
    await cluster.advanceTracked(1000)
    const leader = [...cluster.nodes.values()].find((node) => node.isActiveLeader())
    expect(leader).toBeDefined()
    const lagger = [...cluster.nodes.values()].find((node) => node.id !== leader?.id)
    expect(lagger).toBeDefined()
    cluster.network.isolate(lagger?.id ?? '')

    await leader?.propose('one')
    await leader?.propose('two')
    await leader?.propose('three')
    await waitFor(() => (leader?.snapshotIndex ?? 0) > 0)
    expect(lagger?.state.applied).not.toContain('three')

    cluster.network.isolate(lagger?.id ?? '', false)
    await cluster.advanceTracked(1200)
    await waitFor(() => lagger?.state.applied.includes('three') ?? false)
    expect(lagger?.snapshotIndex).toBeGreaterThan(0)
    expect(lagger?.state.applied).toEqual(leader?.state.applied)
  })

  it('loads legacy state, replays committed entries and persists the versioned shape', async () => {
    const legacy: RaftPersistedState<TestState> = {
      currentTerm: 1,
      votedFor: null,
      commitIndex: 3,
      log: [
        { index: 1, term: 1, command: 'a' },
        { index: 2, term: 1, command: 'b' },
        { index: 3, term: 1, command: 'c' },
      ],
    }
    const storage = new MemoryStorage(legacy)
    const network = new InProcessNetwork()
    const clock = new ManualClock()
    const node = new RaftNode<TestState>({
      id: 'legacy',
      voters: ['legacy'],
      transport: network.transportFor('legacy'),
      storage,
      initialState,
      onApply: reduce,
      clock,
      random: () => 0,
      handoffDelayMs: 0,
      snapshotThreshold: 100,
    })
    network.nodes.set('legacy', node)
    await node.start()
    expect(node.state.applied).toEqual(['a', 'b', 'c'])
    await clock.advance(2500)
    await node.propose('d')
    const persisted = storage.state as RaftPersistedStateV2<TestState>
    expect(persisted.format).toBe(RAFT_STATE_FORMAT)
    expect(persisted.version).toBe(RAFT_STATE_VERSION)
    expect(persisted.entries.map((entry) => entry.command)).toContain('d')
  })
})
