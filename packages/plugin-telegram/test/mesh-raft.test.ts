import { describe, expect, it } from 'vitest'
import {
  type AppendEntriesRequest,
  type LogEntry,
  type RaftClock,
  RaftNode,
  type RaftOptions,
  type RaftPeerEndpoint,
  type RaftPersistedState,
  type RaftStorage,
  type RaftTransport,
  type RequestVoteRequest,
} from '../src/host/mesh/raft.js'

interface TestState {
  readonly applied: readonly unknown[]
}

interface ManualTimer {
  readonly id: number
  readonly at: number
  readonly run: () => void
}

async function settle(): Promise<void> {
  await new Promise<void>((resolve) => setImmediate(resolve))
}

/** Deterministic monotonic clock: time moves only when a test advances it. */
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

  pendingTimers(): number {
    return this.timers.size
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
        )
          next = timer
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

/** In-process deterministic Raft network with full-node isolation. */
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

function cloneJson<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T
}

/** JSON-round-tripping injected storage. */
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
      initialState: () => ({ applied: [] }),
      onApply: (state, entry) => ({ applied: [...state.applied, entry.command] }),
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

  spawnExtra(id: string, overrides: Partial<RaftOptions<TestState>>): RaftNode<TestState> {
    this.storages.set(id, new MemoryStorage())
    return this.spawn(id, overrides)
  }

  /** Advances fake time in small steps and asserts no two leaders are active at any checkpoint. */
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

const TERM_ONE_LOG: readonly LogEntry[] = [
  { index: 1, term: 1, command: 'a' },
  { index: 2, term: 1, command: 'b' },
  { index: 3, term: 1, command: 'c' },
]

const UNUSED_TRANSPORT: RaftTransport = {
  requestVote: () => Promise.reject(new Error('unexpected RequestVote')),
  appendEntries: () => Promise.reject(new Error('unexpected AppendEntries')),
}

describe('RaftNode', () => {
  it('exposes the active leader lease epoch on every follower', async () => {
    const cluster = new TestCluster(['n1', 'n2', 'n3'])
    await cluster.startAll()
    await cluster.clock.advance(400)
    await cluster.clock.advance(300)
    const leader = cluster.node('n1')
    const lease = leader.activeLease()
    expect(lease).toMatchObject({ leaderId: 'n1', term: 1, epoch: 1 })
    for (const followerId of ['n2', 'n3']) {
      expect(cluster.node(followerId).leaderObservation()).toEqual({
        nodeId: 'n1',
        term: lease?.term,
        epoch: lease?.epoch,
      })
    }
    expect(leader.leaderObservation()).toEqual({
      nodeId: 'n1',
      term: lease?.term,
      epoch: lease?.epoch,
    })
  })

  it('elects one leader, applies in order on all nodes and resolves propose only after commit+apply', async () => {
    const cluster = new TestCluster(['n1', 'n2', 'n3'])
    await cluster.startAll()
    await cluster.clock.advance(399)
    expect(cluster.ids.some((id) => cluster.node(id).role === 'leader')).toBe(false)

    await cluster.clock.advance(1)
    const leader = cluster.node('n1')
    const followers = [cluster.node('n2'), cluster.node('n3')]
    expect(leader.role).toBe('leader')
    expect(leader.term).toBe(1)
    expect(leader.leaderId).toBe('n1')
    expect(followers.map((node) => node.role)).toEqual(['follower', 'follower'])
    expect(followers.map((node) => node.leaderId)).toEqual(['n1', 'n1'])
    expect(leader.isStopped).toBe(false)
    expect(cluster.activeIds()).toEqual([])
    expect(leader.activeLease()).toBeNull()
    expect(() => leader.assertActiveLeader()).toThrowError(
      expect.objectContaining({ code: 'handoff' }),
    )
    await expect(leader.propose({ op: 'too-early' })).rejects.toMatchObject({ code: 'handoff' })
    await expect(cluster.node('n2').propose({ op: 'follower' })).rejects.toMatchObject({
      code: 'not-leader',
    })

    await cluster.clock.advance(199)
    expect(leader.isActiveLeader()).toBe(false)
    await cluster.clock.advance(1)
    const firstLease = leader.assertActiveLeader()
    expect(firstLease).toMatchObject({ leaderId: 'n1', term: 1, epoch: 1 })
    expect(firstLease.expiresAt).toBeGreaterThan(cluster.clock.now())
    for (const follower of followers) {
      expect(follower.isActiveLeader()).toBe(false)
      expect(follower.activeLease()).toBeNull()
    }
    expect(leader.commitIndex).toBe(1)
    expect(leader.lastApplied).toBe(1)

    const results = []
    for (const command of [{ op: 'one' }, { op: 'two' }, { op: 'three' }]) {
      const pending = leader.propose(command)
      await settle()
      results.push(await pending)
    }
    expect(results).toEqual([
      { index: 2, term: 1 },
      { index: 3, term: 1 },
      { index: 4, term: 1 },
    ])
    const expected = [{ op: 'one' }, { op: 'two' }, { op: 'three' }]
    for (const id of cluster.ids) {
      const node = cluster.node(id)
      expect(node.state.applied).toEqual(expected)
      expect(node.commitIndex).toBe(4)
      expect(node.lastApplied).toBe(4)
      expect(node.lastLogIndex).toBe(4)
    }
    expect(cluster.node('n2').status()).toMatchObject({
      id: 'n2',
      role: 'follower',
      term: 1,
      leaderId: 'n1',
      voters: ['n1', 'n2', 'n3'],
      quorum: 2,
      activeLeader: false,
      lease: null,
      stopped: false,
    })
    expect(leader.status()).toMatchObject({
      activeLeader: true,
      handoffUntil: 600,
      lease: { leaderId: 'n1', term: 1, epoch: 1 },
    })
    await cluster.stopAll()
  })

  it('expires and reacquires the active lease by monotonic quorum contact, never overlapping an election', async () => {
    const cluster = new TestCluster(['n1', 'n2', 'n3'])
    await cluster.startAll()
    await cluster.clock.advance(399)
    expect(cluster.node('n1').isActiveLeader()).toBe(false)
    await cluster.clock.advance(1)
    const leader = cluster.node('n1')
    expect(leader.role).toBe('leader')
    expect(leader.isActiveLeader()).toBe(false)
    await cluster.clock.advance(199)
    expect(leader.isActiveLeader()).toBe(false)
    expect(() => leader.assertActiveLeader()).toThrowError(
      expect.objectContaining({ code: 'handoff' }),
    )
    await cluster.clock.advance(1)

    const lease = leader.assertActiveLeader()
    expect(lease).toMatchObject({ leaderId: 'n1', term: 1, epoch: 1 })
    expect(lease.expiresAt).toBe(900)
    expect(leader.isActiveLeader()).toBe(true)

    // Pause: the leader still believes it leads, but peers no longer answer.
    cluster.network.isolate('n1')
    await cluster.clock.advance(lease.expiresAt - cluster.clock.now() - 1)
    expect(cluster.clock.now()).toBe(899)
    expect(leader.isActiveLeader()).toBe(true)
    expect(leader.assertActiveLeader().epoch).toBe(lease.epoch)
    const beforeExpiry = leader.propose({ op: 'after-pause' })
    const beforeOutcome = beforeExpiry.then(
      (value) => ({ ok: true as const, value }),
      (error: unknown) => ({ ok: false as const, error }),
    )
    await settle()

    await cluster.clock.advance(1)
    expect(cluster.clock.now()).toBe(900)
    expect(leader.isActiveLeader()).toBe(false)
    expect(leader.activeLease()).toBeNull()
    expect(() => leader.assertActiveLeader()).toThrowError(
      expect.objectContaining({ code: 'lease-expired' }),
    )
    const outcome = await beforeOutcome
    expect(outcome.ok).toBe(false)
    if (!outcome.ok) expect(outcome.error).toMatchObject({ code: 'lease-expired' })
    expect(leader.role).toBe('leader')
    await expect(leader.propose({ op: 'while-inactive' })).rejects.toMatchObject({
      code: 'lease-expired',
    })

    // Resume before a peer election: quorum contact reactivates with a new monotonic epoch.
    await cluster.clock.advance(50)
    cluster.network.isolate('n1', false)
    await cluster.advanceTracked(60)
    expect(cluster.clock.now()).toBe(1010)
    const renewed = leader.assertActiveLeader()
    expect(renewed.epoch).toBeGreaterThan(lease.epoch)
    expect(renewed.term).toBe(1)
    expect(leader.term).toBe(1)
    const committed = leader.propose({ op: 'renewed' })
    await settle()
    await expect(committed).resolves.toEqual({ index: 3, term: 1 })
    // The rejected proposal stayed in this term's log and commits with the later quorum.
    for (const id of cluster.ids) {
      expect(cluster.node(id).state.applied).toEqual([{ op: 'after-pause' }, { op: 'renewed' }])
    }
    await cluster.stopAll()
  })

  it('fails over a partitioned leader without active-lease overlap and catches it up after healing', async () => {
    const cluster = new TestCluster(['n1', 'n2', 'n3'])
    await cluster.startAll()
    await cluster.advanceTracked(600)
    const oldLeader = cluster.node('n1')
    expect(oldLeader.isActiveLeader()).toBe(true)
    for (const command of [{ op: 'a' }, { op: 'b' }]) {
      const pending = oldLeader.propose(command)
      await settle()
      await pending
    }
    const oldLease = oldLeader.assertActiveLeader()
    expect(cluster.node('n2').state.applied).toEqual([{ op: 'a' }, { op: 'b' }])

    cluster.network.isolate('n1')
    const lost = oldLeader.propose({ op: 'lost' })
    const lostOutcome = lost.then(
      (value) => ({ ok: true as const, value }),
      (error: unknown) => ({ ok: false as const, error }),
    )
    await settle()
    expect(oldLeader.commitIndex).toBe(3)

    // Old leader loses authority at its lease deadline, before any new election can finish.
    await cluster.advanceTracked(oldLease.expiresAt - cluster.clock.now())
    expect(oldLeader.isActiveLeader()).toBe(false)
    expect(() => oldLeader.assertActiveLeader()).toThrowError(
      expect.objectContaining({ code: 'lease-expired' }),
    )
    const lostResult = await lostOutcome
    expect(lostResult.ok).toBe(false)
    if (!lostResult.ok) expect(lostResult.error).toMatchObject({ code: 'lease-expired' })
    await expect(oldLeader.propose({ op: 'minority' })).rejects.toMatchObject({
      code: 'lease-expired',
    })
    expect(cluster.activeIds()).toEqual([])

    // Wait for n2's randomized election timeout and the handoff safety delay.
    await cluster.advanceTracked(300)
    const newLeader = cluster.node('n2')
    expect(newLeader.role).toBe('leader')
    expect(newLeader.term).toBe(2)
    expect(newLeader.isActiveLeader()).toBe(false)
    expect(() => newLeader.assertActiveLeader()).toThrowError(
      expect.objectContaining({ code: 'handoff' }),
    )
    expect(oldLeader.role).toBe('leader')
    expect(oldLeader.term).toBe(1)
    expect(cluster.activeIds()).toEqual([])

    await cluster.advanceTracked(200)
    expect(newLeader.isActiveLeader()).toBe(true)
    expect(newLeader.leaderId).toBe('n2')
    const newLease = newLeader.assertActiveLeader()
    expect(newLease.term).toBe(2)
    expect(newLease.leaderId).toBe('n2')
    expect(cluster.activeIds()).toEqual(['n2'])
    expect(oldLeader.isActiveLeader()).toBe(false)

    const newResults = []
    for (const command of [{ op: 'c' }, { op: 'd' }]) {
      const pending = newLeader.propose(command)
      await settle()
      newResults.push(await pending)
    }
    expect(newResults.map((result) => result.index)).toEqual([5, 6])
    for (const id of ['n2', 'n3']) {
      const node = cluster.node(id)
      expect(node.state.applied).toEqual([{ op: 'a' }, { op: 'b' }, { op: 'c' }, { op: 'd' }])
      expect(node.commitIndex).toBe(6)
      expect(node.lastLogIndex).toBe(6)
    }
    expect(cluster.node('n3').state.applied).not.toContainEqual({ op: 'lost' })
    expect(oldLeader.state.applied).toEqual([{ op: 'a' }, { op: 'b' }])

    // Heal: the stale leader steps down from the higher term and its conflicting tail is truncated.
    cluster.network.isolate('n1', false)
    await cluster.advanceTracked(300)
    expect(oldLeader.role).toBe('follower')
    expect(oldLeader.term).toBe(2)
    expect(oldLeader.leaderId).toBe('n2')
    expect(oldLeader.isActiveLeader()).toBe(false)
    expect(oldLeader.activeLease()).toBeNull()
    expect(oldLeader.lastLogIndex).toBe(6)
    expect(oldLeader.commitIndex).toBe(6)
    expect(oldLeader.lastApplied).toBe(6)
    expect(oldLeader.state.applied).toEqual([{ op: 'a' }, { op: 'b' }, { op: 'c' }, { op: 'd' }])
    await expect(oldLeader.propose({ op: 'stale' })).rejects.toMatchObject({ code: 'not-leader' })
    expect(cluster.activeIds()).toEqual(['n2'])
    expect(cluster.clock.pendingTimers()).toBeGreaterThan(0)
    await cluster.stopAll()
  })

  it('rejects an uncommitted proposal when the leader steps down before its lease expires', async () => {
    const cluster = new TestCluster(['n1', 'n2', 'n3'])
    await cluster.startAll()
    await cluster.advanceTracked(600)
    const leader = cluster.node('n1')
    const lease = leader.assertActiveLeader()
    cluster.network.isolate('n1')
    const pending = leader.propose({ op: 'never-committed' })
    const outcome = pending.then(
      (value) => ({ ok: true as const, value }),
      (error: unknown) => ({ ok: false as const, error }),
    )
    await settle()
    await cluster.clock.advance(10)
    expect(cluster.clock.now()).toBeLessThan(lease.expiresAt)

    const response = await leader.handleAppendEntries({
      term: 2,
      leaderId: 'n2',
      prevLogIndex: 0,
      prevLogTerm: 0,
      entries: [],
      leaderCommit: 0,
    })
    expect(response).toEqual({ term: 2, success: true, matchIndex: 0 })
    expect(leader.role).toBe('follower')
    expect(leader.term).toBe(2)
    expect(leader.leaderId).toBe('n2')
    expect(leader.isActiveLeader()).toBe(false)
    const result = await outcome
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.error).toMatchObject({ code: 'leadership-lost' })
    await expect(leader.propose({ op: 'after-stepdown' })).rejects.toMatchObject({
      code: 'not-leader',
    })
    expect(cluster.storages.get('n1')?.state).toMatchObject({ currentTerm: 2, votedFor: null })
    await cluster.stopAll()
  })

  it('keeps a 2-node quorum unavailable while one node is down and never fails over', async () => {
    const cluster = new TestCluster(['a', 'b'])
    await cluster.startAll()
    await cluster.advanceTracked(600)
    const leader = cluster.node('a')
    const follower = cluster.node('b')
    expect(leader.role).toBe('leader')
    expect(leader.isActiveLeader()).toBe(true)
    const firstLease = leader.assertActiveLeader()
    const pending = leader.propose({ op: 'one' })
    await settle()
    await expect(pending).resolves.toEqual({ index: 2, term: 1 })
    expect(follower.state.applied).toEqual([{ op: 'one' }])

    await follower.stop()
    const lastContactLease = leader.assertActiveLeader()
    const blocked = leader.propose({ op: 'blocked' })
    const blockedOutcome = blocked.then(
      (value) => ({ ok: true as const, value }),
      (error: unknown) => ({ ok: false as const, error }),
    )
    await settle()
    await cluster.advanceTracked(lastContactLease.expiresAt - cluster.clock.now())
    expect(leader.isActiveLeader()).toBe(false)
    const blockedResult = await blockedOutcome
    expect(blockedResult.ok).toBe(false)
    if (!blockedResult.ok) expect(blockedResult.error).toMatchObject({ code: 'lease-expired' })

    await cluster.advanceTracked(3000)
    expect(leader.role).toBe('leader')
    expect(leader.term).toBe(1)
    expect(leader.isActiveLeader()).toBe(false)
    expect(cluster.activeIds()).toEqual([])
    await expect(leader.propose({ op: 'still-minority' })).rejects.toMatchObject({
      code: 'lease-expired',
    })

    // One node returning is enough to restore quorum contact in the same term.
    const restarted = cluster.spawn('b')
    await restarted.start()
    await cluster.advanceTracked(200)
    expect(leader.term).toBe(1)
    expect(leader.isActiveLeader()).toBe(true)
    const renewed = leader.assertActiveLeader()
    expect(renewed.epoch).toBeGreaterThan(firstLease.epoch)
    const next = leader.propose({ op: 'two' })
    await settle()
    await expect(next).resolves.toEqual({ index: 4, term: 1 })
    expect(leader.state.applied).toEqual([{ op: 'one' }, { op: 'blocked' }, { op: 'two' }])
    expect(restarted.state.applied).toEqual([{ op: 'one' }, { op: 'blocked' }, { op: 'two' }])
    await cluster.stopAll()
  })

  it('keeps a single-node cluster active immediately after election and replays committed commands on restart', async () => {
    const cluster = new TestCluster(['solo'], { handoffDelayMs: 999, maxEntriesPerAppend: 1 })
    await cluster.startAll()
    await cluster.clock.advance(399)
    expect(cluster.node('solo').role).toBe('follower')
    await cluster.clock.advance(1)
    const solo = cluster.node('solo')
    expect(solo.role).toBe('leader')
    expect(solo.term).toBe(1)
    expect(solo.isActiveLeader()).toBe(true)
    const firstLease = solo.assertActiveLeader()
    expect(firstLease).toMatchObject({ leaderId: 'solo', term: 1, epoch: 1 })
    const pending = solo.propose({ op: 'solo-command' })
    await settle()
    await expect(pending).resolves.toEqual({ index: 2, term: 1 })
    expect(solo.state.applied).toEqual([{ op: 'solo-command' }])
    expect(solo.commitIndex).toBe(2)
    expect(solo.lastApplied).toBe(2)
    expect(cluster.storages.get('solo')?.state).toMatchObject({
      currentTerm: 1,
      votedFor: 'solo',
      commitIndex: 2,
    })

    await solo.stop()
    expect(cluster.clock.pendingTimers()).toBe(0)
    await expect(solo.propose({ op: 'after-stop' })).rejects.toMatchObject({ code: 'stopped' })
    const restarted = cluster.spawn('solo')
    await restarted.start()
    expect(restarted.role).toBe('follower')
    expect(restarted.term).toBe(1)
    expect(restarted.state.applied).toEqual([{ op: 'solo-command' }])
    expect(restarted.lastApplied).toBe(2)
    await cluster.clock.advance(400)
    expect(restarted.role).toBe('leader')
    expect(restarted.term).toBe(2)
    expect(restarted.isActiveLeader()).toBe(true)
    const next = restarted.propose({ op: 'second' })
    await settle()
    await expect(next).resolves.toEqual({ index: 4, term: 2 })
    expect(restarted.state.applied).toEqual([{ op: 'solo-command' }, { op: 'second' }])
    await restarted.stop()
  })

  it('resolves propose only after async onApply finishes, in order, and rejects pending work on stop', async () => {
    const clock = new ManualClock()
    const storage = new MemoryStorage()
    let releaseGate!: () => void
    const gate = new Promise<void>((resolve) => {
      releaseGate = resolve
    })
    const node = new RaftNode<TestState>({
      id: 'solo',
      voters: ['solo'],
      transport: UNUSED_TRANSPORT,
      storage,
      initialState: () => ({ applied: [] }),
      onApply: async (state, entry) => {
        await gate
        return { applied: [...state.applied, entry.command] }
      },
      clock,
      random: () => 0.5,
      heartbeatIntervalMs: 50,
      electionTimeoutMs: 200,
      leaseDurationMs: 100,
      handoffDelayMs: 5000,
      rpcTimeoutMs: 50,
    })
    await node.start()
    await clock.advance(300)
    expect(node.role).toBe('leader')
    expect(node.isActiveLeader()).toBe(true)

    let firstSettled = false
    let secondSettled = false
    const first = node.propose({ op: 'first' }).then((result) => {
      firstSettled = true
      return result
    })
    const second = node.propose({ op: 'second' }).then((result) => {
      secondSettled = true
      return result
    })
    await settle()
    expect(node.commitIndex).toBe(3)
    expect(node.lastApplied).toBe(1)
    expect(firstSettled).toBe(false)
    expect(secondSettled).toBe(false)
    releaseGate()
    await settle()
    await expect(first).resolves.toEqual({ index: 2, term: 1 })
    await expect(second).resolves.toEqual({ index: 3, term: 1 })
    expect(firstSettled).toBe(true)
    expect(secondSettled).toBe(true)
    expect(node.lastApplied).toBe(3)
    expect(node.state.applied).toEqual([{ op: 'first' }, { op: 'second' }])
    await node.stop()

    // A command committed while the local reducer hangs never resolves if the node stops.
    const hangingClock = new ManualClock()
    const hanging = new RaftNode<TestState>({
      id: 'solo',
      voters: ['solo'],
      transport: UNUSED_TRANSPORT,
      storage: new MemoryStorage(),
      initialState: () => ({ applied: [] }),
      onApply: () => new Promise<TestState>(() => undefined),
      clock: hangingClock,
      random: () => 0,
      heartbeatIntervalMs: 50,
      electionTimeoutMs: 100,
      leaseDurationMs: 50,
      rpcTimeoutMs: 20,
    })
    await hanging.start()
    await hangingClock.advance(100)
    expect(hanging.isActiveLeader()).toBe(true)
    const stuck = hanging.propose({ op: 'stuck' })
    const stuckOutcome = stuck.then(
      (value) => ({ ok: true as const, value }),
      (error: unknown) => ({ ok: false as const, error }),
    )
    await settle()
    await hanging.stop()
    const result = await stuckOutcome
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.error).toMatchObject({ code: 'stopped' })
    expect(hanging.isStopped).toBe(true)
    expect(hanging.isActiveLeader()).toBe(false)
    expect(hangingClock.pendingTimers()).toBe(0)
  })

  it('persists term/vote and log so a restart refuses a stale vote and replays only committed entries', async () => {
    const storage = new MemoryStorage({
      currentTerm: 2,
      votedFor: 'n2',
      log: TERM_ONE_LOG,
      commitIndex: 2,
    })
    const makeNode = (clock: ManualClock): RaftNode<TestState> =>
      new RaftNode<TestState>({
        id: 'n1',
        voters: ['n1', 'n2', 'n3'],
        transport: UNUSED_TRANSPORT,
        storage,
        initialState: () => ({ applied: [] }),
        onApply: (state, entry) => ({ applied: [...state.applied, entry.command] }),
        clock,
        random: () => 0.5,
        heartbeatIntervalMs: 100,
        electionTimeoutMs: 400,
        leaseDurationMs: 300,
        handoffDelayMs: 0,
        rpcTimeoutMs: 80,
      })

    let clock = new ManualClock()
    const node = makeNode(clock)
    await node.start()
    expect(node.role).toBe('follower')
    expect(node.term).toBe(2)
    expect(node.leaderId).toBeNull()
    expect(node.commitIndex).toBe(2)
    expect(node.lastApplied).toBe(2)
    expect(node.state.applied).toEqual(['a', 'b'])

    await expect(
      node.handleRequestVote({ term: 2, candidateId: 'n3', lastLogIndex: 3, lastLogTerm: 1 }),
    ).resolves.toEqual({ term: 2, voteGranted: false })
    expect(storage.state).toMatchObject({ currentTerm: 2, votedFor: 'n2' })

    // Higher term with a stale log is rejected, but the term increase must be durable.
    await expect(
      node.handleRequestVote({ term: 3, candidateId: 'n3', lastLogIndex: 1, lastLogTerm: 1 }),
    ).resolves.toEqual({ term: 3, voteGranted: false })
    expect(storage.state).toMatchObject({ currentTerm: 3, votedFor: null })

    // Same term, now up-to-date: one vote granted and persisted before the reply.
    await expect(
      node.handleRequestVote({ term: 3, candidateId: 'n3', lastLogIndex: 3, lastLogTerm: 1 }),
    ).resolves.toEqual({ term: 3, voteGranted: true })
    expect(storage.state).toMatchObject({ currentTerm: 3, votedFor: 'n3' })
    expect(storage.state).toMatchObject({ entries: TERM_ONE_LOG })
    await node.stop()

    clock = new ManualClock()
    const restarted = makeNode(clock)
    await restarted.start()
    expect(restarted.term).toBe(3)
    expect(restarted.state.applied).toEqual(['a', 'b'])
    await expect(
      restarted.handleRequestVote({ term: 3, candidateId: 'n2', lastLogIndex: 3, lastLogTerm: 1 }),
    ).resolves.toEqual({ term: 3, voteGranted: false })
    expect(storage.state?.votedFor).toBe('n3')

    await expect(
      restarted.handleRequestVote({ term: 4, candidateId: 'n2', lastLogIndex: 3, lastLogTerm: 3 }),
    ).resolves.toEqual({ term: 4, voteGranted: true })
    expect(storage.state).toMatchObject({ currentTerm: 4, votedFor: 'n2' })
    await restarted.stop()
    expect(clock.pendingTimers()).toBe(0)
  })

  it('restarts a crashed follower from durable storage and catches up with the new leader', async () => {
    const cluster = new TestCluster(['n1', 'n2', 'n3'])
    await cluster.startAll()
    await cluster.advanceTracked(600)
    const firstLeader = cluster.node('n1')
    for (const command of [{ op: 'a' }, { op: 'b' }]) {
      const pending = firstLeader.propose(command)
      await settle()
      await pending
    }
    const crashedStorage = cluster.storages.get('n1')
    expect(crashedStorage?.state).toMatchObject({ currentTerm: 1, commitIndex: 3 })
    await firstLeader.stop()
    expect(cluster.activeIds()).toEqual([])

    await cluster.advanceTracked(600)
    const newLeader = cluster.node('n2')
    expect(newLeader.role).toBe('leader')
    expect(newLeader.term).toBe(2)
    await cluster.advanceTracked(200)
    expect(newLeader.isActiveLeader()).toBe(true)
    const newCommand = newLeader.propose({ op: 'c' })
    await settle()
    await expect(newCommand).resolves.toEqual({ index: 5, term: 2 })
    expect(cluster.node('n3').state.applied).toEqual([{ op: 'a' }, { op: 'b' }, { op: 'c' }])

    const restarted = cluster.spawn('n1')
    await restarted.start()
    expect(restarted.role).toBe('follower')
    expect(restarted.term).toBe(1)
    expect(restarted.state.applied).toEqual([{ op: 'a' }, { op: 'b' }])
    expect(restarted.commitIndex).toBe(3)
    await cluster.advanceTracked(300)
    expect(restarted.role).toBe('follower')
    expect(restarted.term).toBe(2)
    expect(restarted.leaderId).toBe('n2')
    expect(restarted.isActiveLeader()).toBe(false)
    expect(restarted.lastLogIndex).toBe(5)
    expect(restarted.commitIndex).toBe(5)
    expect(restarted.lastApplied).toBe(5)
    expect(restarted.state.applied).toEqual([{ op: 'a' }, { op: 'b' }, { op: 'c' }])
    expect(cluster.activeIds()).toEqual(['n2'])
    await cluster.stopAll()
  })

  it('does not replicate or count a proposal before the leader persists it', async () => {
    const cluster = new TestCluster(['a', 'b'])
    await cluster.startAll()
    await cluster.advanceTracked(600)
    const leader = cluster.node('a')
    const follower = cluster.node('b')
    expect(leader.isActiveLeader()).toBe(true)
    const storage = cluster.storages.get('a')
    if (storage === undefined) throw new Error('missing leader storage')
    const realSave = storage.save.bind(storage)
    let releaseSave!: () => void
    const saveGate = new Promise<void>((resolve) => {
      releaseSave = resolve
    })
    storage.save = (state) => {
      const entries = 'entries' in state ? state.entries : state.log
      if (entries.length === 2) return saveGate.then(() => realSave(state))
      realSave(state)
    }

    const pending = leader.propose({ op: 'delayed' })
    await settle()
    // Heartbeat at 700ms must not carry the unpersisted entry to the follower.
    await cluster.advanceTracked(100)
    expect(cluster.clock.now()).toBe(700)
    expect(leader.lastLogIndex).toBe(2)
    expect(follower.lastLogIndex).toBe(1)
    expect(follower.commitIndex).toBe(1)
    expect(follower.state.applied).toEqual([])
    expect(leader.commitIndex).toBe(1)
    expect(leader.lastApplied).toBe(1)

    releaseSave()
    await settle()
    await expect(pending).resolves.toEqual({ index: 2, term: 1 })
    expect(follower.lastLogIndex).toBe(2)
    expect(follower.commitIndex).toBe(2)
    expect(follower.state.applied).toEqual([{ op: 'delayed' }])
    expect(leader.state.applied).toEqual([{ op: 'delayed' }])
    await cluster.stopAll()
  })

  it('adds a learner as a voter through joint consensus and lets it lead', async () => {
    const port = (value: number): RaftPeerEndpoint => ({ host: '127.0.0.1', port: value })
    const endpoints = { n1: port(1), n2: port(2), n3: port(3) }
    const cluster = new TestCluster(['n1', 'n2', 'n3'], { endpoints })
    await cluster.startAll()
    await cluster.advanceTracked(700)
    const leader = cluster.node('n1')
    expect(leader.isActiveLeader()).toBe(true)
    await expect(leader.propose({ op: 'a' })).resolves.toMatchObject({ index: 2 })
    await expect(leader.propose({ op: 'b' })).resolves.toMatchObject({ index: 3 })
    await settle()

    const n4 = cluster.spawnExtra('n4', {
      voters: ['n4'],
      initialEndpoints: endpoints,
      learner: true,
    })
    await n4.start()
    expect(n4.isLearner).toBe(true)
    await leader.addVoter('n4', port(4), 5000)
    await settle()

    for (const id of ['n1', 'n2', 'n3', 'n4']) {
      const node = cluster.node(id)
      expect(node.voters).toEqual(['n1', 'n2', 'n3', 'n4'])
      expect(node.quorum).toBe(3)
      expect(node.status().jointWith).toBeUndefined()
    }
    expect(n4.isLearner).toBe(false)
    expect(n4.state.applied).toEqual([{ op: 'a' }, { op: 'b' }])
    expect(cluster.node('n2').status().jointWith).toBeUndefined()
    expect(cluster.node('n2').clusterEndpoints.n4).toEqual(port(4))

    await expect(leader.propose({ op: 'c' })).resolves.toMatchObject({ index: 6 })
    await settle()
    expect(n4.state.applied).toEqual([{ op: 'a' }, { op: 'b' }, { op: 'c' }])

    await leader.stop()
    await cluster.advanceTracked(1000)
    expect(cluster.activeIds()).toEqual(['n4'])
    expect(n4.term).toBeGreaterThan(1)
    await expect(n4.propose({ op: 'after' })).resolves.toMatchObject({ index: 8 })
    await settle()
    for (const id of ['n2', 'n3', 'n4']) {
      expect(cluster.node(id).state.applied).toEqual([
        { op: 'a' },
        { op: 'b' },
        { op: 'c' },
        { op: 'after' },
      ])
    }
    await cluster.stopAll()
  })
})
