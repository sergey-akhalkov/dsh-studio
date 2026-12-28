import { describe, expect, it } from 'vitest'
import { isRecord } from '../src/guards.js'
import { allowAllPolicy, policyFailure, policyOk } from '../src/policy.js'
import {
  type AppendEntriesRequest,
  cloneMembershipChange,
  isMembershipChange,
  type LogEntry,
  type MembershipAuthorizationPolicy,
  type MembershipChange,
  membershipRoleOf,
  RAFT_STATE_FORMAT,
  RAFT_STATE_VERSION,
  type RaftClock,
  type RaftClusterConfig,
  RaftError,
  RaftNode,
  type RaftOptions,
  type RaftPeerEndpoint,
  type RaftPersistedStateV2,
  type RaftStorage,
  type RaftTransport,
  type RequestVoteRequest,
} from '../src/raft.js'

interface TestState {
  readonly applied: readonly unknown[]
  readonly consumedProofIds: readonly string[]
}

interface TestProof {
  readonly proofId: string
  readonly action: MembershipChange['kind']
  readonly nodeId: string
  readonly issuedAt: number
  readonly expiresAt: number
}

const proofOf = (command: MembershipChange): TestProof | undefined => {
  const authorization = command.authorization
  if (!isRecord(authorization)) return undefined
  return authorization as unknown as TestProof
}

function testPolicy(): MembershipAuthorizationPolicy<TestState> {
  return {
    name: 'test-membership-policy',
    authorizeIngress(command, state, now) {
      if (!isRecord(command.authorization)) {
        return policyFailure('proof-required', 'membership proof is required')
      }
      const proof = proofOf(command)
      if (proof === undefined) {
        return policyFailure('proof-required', 'membership proof is required')
      }
      if (proof.action !== command.kind || proof.nodeId !== command.nodeId) {
        return policyFailure('binding-mismatch', 'membership proof is for another command')
      }
      if (!Number.isFinite(now) || now < proof.issuedAt) {
        return policyFailure('proof-not-yet-valid', 'membership proof is not valid yet')
      }
      if (now > proof.expiresAt) {
        return policyFailure('proof-expired', 'membership proof has expired')
      }
      if (state.consumedProofIds.includes(proof.proofId)) {
        return policyFailure('proof-replayed', 'membership proof was already consumed')
      }
      return policyOk()
    },
    authorizeApply(command, state) {
      const proof = proofOf(command)
      if (proof === undefined) {
        return policyFailure('proof-required', 'membership proof is required')
      }
      if (proof.action !== command.kind || proof.nodeId !== command.nodeId) {
        return policyFailure('binding-mismatch', 'membership proof is for another command')
      }
      if (state.consumedProofIds.includes(proof.proofId)) {
        return policyFailure('proof-replayed', 'membership proof was already consumed')
      }
      return policyOk()
    },
  }
}

function initialState(): TestState {
  return { applied: [], consumedProofIds: [] }
}

function reduce(state: TestState, entry: LogEntry): TestState {
  const command = entry.command
  if (isMembershipChange(command)) {
    const proof = proofOf(command)
    if (proof !== undefined) {
      return {
        applied: [...state.applied, cloneMembershipChange(command)],
        consumedProofIds: [...state.consumedProofIds, proof.proofId],
      }
    }
  }
  return { applied: [...state.applied, command], consumedProofIds: state.consumedProofIds }
}

function cloneJson<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T
}

interface ManualTimer {
  readonly id: number
  readonly at: number
  readonly run: () => void
}

async function settle(): Promise<void> {
  await new Promise<void>((resolve) => setImmediate(resolve))
}

async function waitFor(predicate: () => boolean, attempts = 300): Promise<void> {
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
  state: RaftPersistedStateV2<TestState> | null
  saves = 0

  constructor(initial: RaftPersistedStateV2<TestState> | null = null) {
    this.state = initial === null ? null : cloneJson(initial)
  }

  load(): RaftPersistedStateV2<TestState> | null {
    return this.state === null ? null : cloneJson(this.state)
  }

  save(state: RaftPersistedStateV2<TestState>): void {
    this.saves += 1
    this.state = cloneJson(state)
  }
}

const port = (value: number): RaftPeerEndpoint => ({ host: '127.0.0.1', port: value })

const ENDPOINTS: Readonly<Record<string, RaftPeerEndpoint>> = {
  n1: port(1),
  n2: port(2),
  n3: port(3),
  n4: port(4),
  w1: port(11),
  w2: port(12),
}

type NodeOverrides = Partial<
  Pick<RaftOptions<TestState>, 'voters' | 'workers' | 'learner' | 'wallClock' | 'membershipPolicy'>
> & { readonly snapshotThreshold?: number }

interface ClusterOptions {
  readonly voters?: readonly string[]
  readonly workers?: readonly string[]
  readonly endpoints?: Readonly<Record<string, RaftPeerEndpoint>>
  readonly heartbeatIntervalMs?: number
  readonly electionTimeoutMs?: number
  readonly leaseDurationMs?: number
  readonly handoffDelayMs?: number
  readonly rpcTimeoutMs?: number
  readonly maxEntriesPerAppend?: number
  readonly snapshotThreshold?: number
  readonly membershipPolicy?: MembershipAuthorizationPolicy<TestState>
  readonly wallClock?: () => number
  readonly perNode?: Readonly<Record<string, NodeOverrides>>
}

class TestCluster {
  readonly clock = new ManualClock()
  readonly network = new InProcessNetwork()
  readonly storages = new Map<string, MemoryStorage>()
  readonly nodes = new Map<string, RaftNode<TestState>>()
  readonly voters: readonly string[]
  readonly workers: readonly string[]
  readonly endpoints: Readonly<Record<string, RaftPeerEndpoint>>
  private readonly randoms: Readonly<Record<string, number>>
  private readonly timing: {
    readonly heartbeatIntervalMs: number
    readonly electionTimeoutMs: number
    readonly leaseDurationMs: number
    readonly handoffDelayMs: number
    readonly rpcTimeoutMs: number
    readonly maxEntriesPerAppend: number
    readonly snapshotThreshold: number
  }
  private readonly membershipPolicy: MembershipAuthorizationPolicy<TestState> | undefined
  private readonly wallClock: (() => number) | undefined
  private readonly perNode: Readonly<Record<string, NodeOverrides>>

  constructor(ids: readonly string[], options: ClusterOptions = {}) {
    this.voters = [...(options.voters ?? ids)]
    this.workers = [...(options.workers ?? [])]
    this.endpoints = options.endpoints ?? {}
    this.membershipPolicy = options.membershipPolicy
    this.wallClock = options.wallClock
    this.perNode = options.perNode ?? {}
    this.randoms = Object.fromEntries(
      ids.map((id, index) => [id, index === 0 ? 0 : Math.min(0.8, 0.2 + index * 0.3)]),
    )
    this.timing = {
      heartbeatIntervalMs: options.heartbeatIntervalMs ?? 100,
      electionTimeoutMs: options.electionTimeoutMs ?? 400,
      leaseDurationMs: options.leaseDurationMs ?? 300,
      handoffDelayMs: options.handoffDelayMs ?? 200,
      rpcTimeoutMs: options.rpcTimeoutMs ?? 80,
      maxEntriesPerAppend: options.maxEntriesPerAppend ?? 2,
      snapshotThreshold: options.snapshotThreshold ?? 100,
    }
    for (const id of ids) this.spawn(id)
  }

  spawn(id: string, overrides: NodeOverrides = {}): RaftNode<TestState> {
    const storage = this.storages.get(id) ?? new MemoryStorage()
    this.storages.set(id, storage)
    const node = new RaftNode<TestState>({
      id,
      voters: this.voters,
      workers: this.workers,
      initialEndpoints: this.endpoints,
      transport: this.network.transportFor(id),
      storage,
      initialState,
      onApply: reduce,
      clock: this.clock,
      random: () => this.randoms[id] ?? 0.9,
      ...this.timing,
      ...(this.membershipPolicy === undefined ? {} : { membershipPolicy: this.membershipPolicy }),
      ...(this.wallClock === undefined ? {} : { wallClock: this.wallClock }),
      ...this.perNode[id],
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
    for (const node of this.nodes.values()) await node.start()
  }

  async stopAll(): Promise<void> {
    for (const node of this.nodes.values()) await node.stop()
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

describe('replicated membership roles and authorization', () => {
  it('adds and removes workers without changing voters or quorum and derives roles', async () => {
    const voters = ['n1', 'n2', 'n3']
    const cluster = new TestCluster(voters, { endpoints: ENDPOINTS })
    await cluster.startAll()
    await cluster.advanceTracked(600)
    const leader = cluster.node('n1')
    expect(leader.isActiveLeader()).toBe(true)
    expect(leader.voters).toEqual(voters)
    expect(leader.quorum).toBe(2)
    expect(leader.membershipRole).toBe('voter')
    expect(leader.roleOf('n1')).toBe('voter')

    const w1 = cluster.spawn('w1', { voters, workers: [], learner: true })
    await w1.start()
    await leader.addWorker('w1', port(11))
    expect(leader.voters).toEqual(voters)
    expect(leader.quorum).toBe(2)
    expect(leader.workers).toEqual(['w1'])
    expect(leader.roleOf('w1')).toBe('worker')
    expect(leader.roleOf('n1')).toBe('voter')
    await waitFor(() => w1.workers.includes('w1') && w1.leaderId === 'n1')
    expect(w1.membershipRole).toBe('worker')
    expect(w1.voters).toEqual(voters)
    expect(w1.quorum).toBe(2)
    expect(w1.status().workers).toEqual(['w1'])
    expect(w1.status().voters).toEqual(voters)
    expect(cluster.node('n2').workers).toEqual(['w1'])
    expect(cluster.node('n1').status().membershipRole).toBe('voter')
    await cluster.advanceTracked(400)
    expect(w1.role).toBe('follower')
    expect(cluster.activeIds()).toEqual(['n1'])

    // Adding an existing voter as a worker makes it "both" without touching quorum.
    await leader.addWorker('n2', port(2))
    expect(leader.voters).toEqual(voters)
    expect(leader.quorum).toBe(2)
    expect(leader.workers).toEqual(['w1', 'n2'])
    await waitFor(() => cluster.node('n2').workers.includes('n2'))
    expect(cluster.node('n2').membershipRole).toBe('both')
    expect(cluster.node('n2').voters).toEqual(voters)
    expect(cluster.node('n2').quorum).toBe(2)
    expect(leader.roleOf('n2')).toBe('both')
    await leader.addWorker('n2', port(2))
    expect(leader.workers).toEqual(['w1', 'n2'])

    await leader.propose({ kind: 'task', id: 1 })
    await waitFor(() => w1.state.applied.some((item) => isRecord(item) && item.id === 1))

    await leader.removeWorker('w1')
    expect(leader.voters).toEqual(voters)
    expect(leader.quorum).toBe(2)
    expect(leader.workers).toEqual(['n2'])
    expect(leader.roleOf('w1')).toBeUndefined()
    await waitFor(() => !w1.workers.includes('w1'))
    await waitFor(() => cluster.node('n3').workers.join(',') === 'n2')
    await leader.removeWorker('w1')
    expect(leader.workers).toEqual(['n2'])

    const removedLogIndex = w1.lastLogIndex
    await leader.propose({ kind: 'task', id: 2 })
    await waitFor(() =>
      cluster.node('n2').state.applied.some((item) => isRecord(item) && item.id === 2),
    )
    await settle()
    expect(w1.lastLogIndex).toBe(removedLogIndex)
    expect(w1.state.applied.some((item) => isRecord(item) && item.id === 2)).toBe(false)

    await leader.removeWorker('n2')
    expect(leader.voters).toEqual(voters)
    expect(leader.quorum).toBe(2)
    expect(leader.workers).toEqual([])
    expect(leader.roleOf('n2')).toBe('voter')
    expect(leader.membershipRole).toBe('voter')
    await cluster.stopAll()
  })

  it('removes a voter through joint consensus and the removed node cannot vote or lead', async () => {
    const voters = ['n1', 'n2', 'n3', 'n4']
    const cluster = new TestCluster(voters, { endpoints: ENDPOINTS, workers: ['w1'] })
    await cluster.startAll()
    await cluster.advanceTracked(600)
    const leader = cluster.node('n1')
    expect(leader.isActiveLeader()).toBe(true)
    expect(leader.voters).toEqual(voters)
    expect(leader.quorum).toBe(3)

    await leader.removeVoter('n3')
    expect(leader.voters).toEqual(['n1', 'n2', 'n4'])
    expect(leader.quorum).toBe(2)
    expect(leader.jointWith).toBeUndefined()
    expect(leader.workers).toEqual(['w1'])
    expect(leader.roleOf('n3')).toBeUndefined()
    expect(leader.roleOf('n1')).toBe('voter')
    await waitFor(
      () =>
        cluster.node('n2').voters.join(',') === 'n1,n2,n4' &&
        cluster.node('n2').status().jointWith === undefined &&
        cluster.node('n4').voters.join(',') === 'n1,n2,n4' &&
        cluster.node('n2').workers.join(',') === 'w1',
    )
    await waitFor(
      () =>
        cluster.node('n3').voters.join(',') === 'n1,n2,n4' &&
        cluster.node('n3').status().jointWith === undefined,
    )

    await cluster.advanceTracked(1200)
    expect(cluster.activeIds()).toEqual(['n1'])
    expect(cluster.node('n3').role).toBe('follower')
    await expect(cluster.node('n3').propose('removed-cannot-propose')).rejects.toMatchObject({
      code: 'not-leader',
    })
    const leaderTerm = leader.term
    const voteFromRemoved = await leader.handleRequestVote({
      term: leaderTerm + 5,
      candidateId: 'n3',
      lastLogIndex: cluster.node('n3').lastLogIndex,
      lastLogTerm: cluster.node('n3').term,
    })
    expect(voteFromRemoved.voteGranted).toBe(false)
    expect(leader.term).toBe(leaderTerm)
    const removedVoterResponse = await cluster.node('n3').handleRequestVote({
      term: cluster.node('n3').term + 1,
      candidateId: 'n1',
      lastLogIndex: leader.lastLogIndex,
      lastLogTerm: leader.term,
    })
    expect(removedVoterResponse.voteGranted).toBe(false)

    const removedLogIndex = cluster.node('n3').lastLogIndex
    await leader.propose('after-removal')
    await waitFor(
      () =>
        cluster.node('n2').state.applied.includes('after-removal') &&
        cluster.node('n4').state.applied.includes('after-removal'),
    )
    await settle()
    expect(cluster.node('n3').lastLogIndex).toBe(removedLogIndex)
    expect(cluster.node('n3').state.applied).not.toContain('after-removal')

    // The remaining three voters elect after the old leader fails; the
    // removed node neither votes nor counts toward quorum.
    await leader.stop()
    await cluster.advanceTracked(1500)
    const active = cluster.activeIds()
    expect(active).toHaveLength(1)
    const newLeaderId = active[0] ?? ''
    expect(newLeaderId).not.toBe('n1')
    expect(newLeaderId).not.toBe('n3')
    const newLeader = cluster.node(newLeaderId)
    expect(newLeader.isActiveLeader()).toBe(true)
    await newLeader.propose('after-failover-removal')
    await waitFor(
      () =>
        cluster.node('n2').state.applied.includes('after-failover-removal') &&
        cluster.node('n4').state.applied.includes('after-failover-removal'),
    )
    expect(cluster.node('n3').state.applied).not.toContain('after-failover-removal')

    const otherRemaining = ['n2', 'n4'].find((id) => id !== newLeaderId) ?? ''
    cluster.network.isolate(otherRemaining)
    await cluster.advanceTracked(1200)
    expect(cluster.activeIds()).toEqual([])
    cluster.network.isolate(otherRemaining, false)
    await cluster.advanceTracked(1500)
    expect(cluster.activeIds()).toHaveLength(1)
    await cluster.stopAll()
  })

  it('removes the current leader from voters and makes it step down after the final config', async () => {
    const voters = ['n1', 'n2', 'n3']
    const cluster = new TestCluster(voters, { endpoints: ENDPOINTS, workers: ['w1'] })
    await cluster.startAll()
    await cluster.advanceTracked(600)
    const leader = cluster.node('n1')
    expect(leader.isActiveLeader()).toBe(true)
    await leader.removeVoter('n1')
    expect(leader.voters).toEqual(['n2', 'n3'])
    expect(leader.quorum).toBe(2)
    expect(leader.workers).toEqual(['w1'])
    expect(leader.role).toBe('follower')
    expect(leader.isActiveLeader()).toBe(false)
    await waitFor(
      () =>
        cluster.node('n2').voters.join(',') === 'n2,n3' &&
        cluster.node('n3').voters.join(',') === 'n2,n3' &&
        cluster.node('n2').status().jointWith === undefined &&
        cluster.node('n2').workers.join(',') === 'w1',
    )
    await cluster.advanceTracked(1500)
    const active = cluster.activeIds()
    expect(active).toHaveLength(1)
    expect(active[0]).not.toBe('n1')
    const newLeader = cluster.node(active[0] ?? '')
    await newLeader.propose('after-leader-removal')
    await waitFor(() =>
      ['n2', 'n3'].some((id) => cluster.node(id).state.applied.includes('after-leader-removal')),
    )
    expect(cluster.node('n1').isActiveLeader()).toBe(false)
    await cluster.stopAll()
  })

  it('keeps learner catch-up and joint consensus for added voters while preserving workers', async () => {
    const voters = ['n1', 'n2', 'n3']
    const cluster = new TestCluster(voters, { endpoints: ENDPOINTS, workers: ['w1'] })
    await cluster.startAll()
    await cluster.advanceTracked(700)
    const leader = cluster.node('n1')
    expect(leader.isActiveLeader()).toBe(true)
    await leader.propose({ op: 'a' })
    await leader.propose({ op: 'b' })
    await settle()

    const n4 = cluster.spawn('n4', {
      voters: ['n4'],
      workers: [],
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
      expect(node.workers).toEqual(['w1'])
      expect(node.roleOf('n4')).toBe('voter')
      expect(node.roleOf('w1')).toBe('worker')
    }
    expect(n4.isLearner).toBe(false)
    expect(n4.state.applied).toEqual([{ op: 'a' }, { op: 'b' }])
    await expect(leader.propose({ op: 'c' })).resolves.toMatchObject({ index: expect.any(Number) })
    await waitFor(() => n4.state.applied.some((item) => isRecord(item) && item.op === 'c'))
    await cluster.stopAll()
  })

  it('preserves worker and role configuration in snapshots and restores snapshot plus tail', async () => {
    const voters = ['n1', 'n2', 'n3']
    const cluster = new TestCluster(voters, { endpoints: ENDPOINTS, snapshotThreshold: 3 })
    await cluster.startAll()
    await cluster.advanceTracked(600)
    const leader = cluster.node('n1')
    expect(leader.isActiveLeader()).toBe(true)
    await leader.addWorker('n2', port(2))
    await leader.addWorker('w1', port(11))
    await leader.removeVoter('n3')
    expect(leader.voters).toEqual(['n1', 'n2'])
    expect(leader.workers).toEqual(['n2', 'w1'])
    expect(leader.roleOf('n2')).toBe('both')
    expect(leader.roleOf('w1')).toBe('worker')

    await leader.propose('one')
    await leader.propose('two')
    await leader.propose('three')
    await waitFor(() => leader.snapshotIndex > 0)
    await leader.propose('tail')
    const storage = cluster.storages.get('n1')
    expect(storage).toBeDefined()
    await waitFor(() => storage?.state?.snapshot != null && storage.state.snapshot.index > 0)
    const persisted = storage?.state as RaftPersistedStateV2<TestState>
    expect(persisted.snapshot?.config.voters).toEqual(['n1', 'n2'])
    expect(persisted.snapshot?.config.workers).toEqual(['n2', 'w1'])
    expect(persisted.snapshot?.config.jointWith).toBeUndefined()
    expect(
      membershipRoleOf(persisted.snapshot?.config ?? { voters: [], endpoints: {} }, 'n2'),
    ).toBe('both')
    expect(
      membershipRoleOf(persisted.snapshot?.config ?? { voters: [], endpoints: {} }, 'w1'),
    ).toBe('worker')
    expect(
      membershipRoleOf(persisted.snapshot?.config ?? { voters: [], endpoints: {} }, 'n3'),
    ).toBe(undefined)
    expect(persisted.entries.length).toBeGreaterThan(0)

    const beforeStop = cloneJson(leader.state)
    await leader.stop()
    const restarted = cluster.spawn('n1')
    await restarted.start()
    expect(restarted.snapshotIndex).toBeGreaterThan(0)
    expect(restarted.state).toEqual(beforeStop)
    expect(restarted.state.applied).toContain('tail')
    expect(restarted.voters).toEqual(['n1', 'n2'])
    expect(restarted.quorum).toBe(2)
    expect(restarted.workers).toEqual(['n2', 'w1'])
    expect(restarted.roleOf('n1')).toBe('voter')
    expect(restarted.roleOf('n2')).toBe('both')
    expect(restarted.roleOf('w1')).toBe('worker')
    expect(restarted.roleOf('n3')).toBeUndefined()
    await cluster.stopAll()
  })

  it('refuses worker-only leadership and keeps quorum stable when a worker-only node is saturated', async () => {
    const voters = ['n1', 'n2', 'n3']
    const workers = ['w1']
    const cluster = new TestCluster([...voters, ...workers], {
      voters,
      workers,
      endpoints: ENDPOINTS,
    })
    await cluster.startAll()
    await cluster.advanceTracked(700)
    const leader = cluster.node('n1')
    const w1 = cluster.node('w1')
    expect(leader.isActiveLeader()).toBe(true)
    expect(w1.membershipRole).toBe('worker')
    expect(w1.voters).toEqual(voters)
    expect(w1.workers).toEqual(['w1'])
    expect(w1.quorum).toBe(2)
    expect(w1.leaderId).toBe('n1')
    expect(w1.status().workers).toEqual(['w1'])

    await expect(w1.propose('worker-mutation')).rejects.toMatchObject({ code: 'not-leader' })
    expect(() => w1.assertActiveLeader()).toThrowError(RaftError)
    const leaderTerm = leader.term
    const fabricated = await leader.handleRequestVote({
      term: leaderTerm + 5,
      candidateId: 'w1',
      lastLogIndex: w1.lastLogIndex,
      lastLogTerm: w1.term,
    })
    expect(fabricated.voteGranted).toBe(false)
    expect(leader.term).toBe(leaderTerm)
    const workerVote = await w1.handleRequestVote({
      term: w1.term + 1,
      candidateId: 'n2',
      lastLogIndex: w1.lastLogIndex,
      lastLogTerm: w1.term,
    })
    expect(workerVote.voteGranted).toBe(false)

    await cluster.advanceTracked(1500)
    expect(cluster.activeIds()).toEqual(['n1'])
    expect(w1.role).toBe('follower')

    // A saturated worker stops responding like an unavailable worker; voters
    // and quorum are unchanged and the leader keeps committing work.
    cluster.network.isolate('w1')
    await cluster.advanceTracked(600)
    expect(leader.isActiveLeader()).toBe(true)
    expect(leader.voters).toEqual(voters)
    expect(leader.quorum).toBe(2)
    expect(cluster.node('n2').voters).toEqual(voters)
    expect(cluster.node('n2').quorum).toBe(2)
    await leader.propose('work-while-worker-saturated')
    await waitFor(() => cluster.node('n2').state.applied.includes('work-while-worker-saturated'))
    cluster.network.isolate('w1', false)
    await cluster.advanceTracked(400)
    await waitFor(() => w1.state.applied.includes('work-while-worker-saturated'))
    expect(cluster.activeIds()).toEqual(['n1'])
    expect(leader.voters).toEqual(voters)
    expect(leader.quorum).toBe(2)
    await cluster.stopAll()
  })

  it('keeps membership usable without proofs and with an allow-all policy', async () => {
    const policy = allowAllPolicy<MembershipChange, TestState>('telegram-membership')
    const cluster = new TestCluster(['n1', 'n2'], {
      endpoints: ENDPOINTS,
      membershipPolicy: policy,
    })
    await cluster.startAll()
    await cluster.advanceTracked(600)
    const leader = cluster.node('n1')
    expect(leader.isActiveLeader()).toBe(true)
    await leader.addWorker('w1', port(11))
    expect(leader.workers).toEqual(['w1'])
    expect(leader.voters).toEqual(['n1', 'n2'])
    expect(leader.quorum).toBe(2)
    expect(leader.state.applied).toEqual([])
    await leader.removeWorker('w1')
    expect(leader.workers).toEqual([])
    expect(leader.voters).toEqual(['n1', 'n2'])
    await cluster.stopAll()
  })

  it('checks freshness at ingress, applies deterministically across clock skew, and rejects replay after failover and restart', async () => {
    const voters = ['n1', 'n2', 'n3']
    const policy = testPolicy()
    const leaderNow = 1000
    const farFuture = () => 10_000_000
    const cluster = new TestCluster(voters, {
      endpoints: ENDPOINTS,
      perNode: {
        n1: { membershipPolicy: policy, wallClock: () => leaderNow },
        n2: { membershipPolicy: policy, wallClock: farFuture },
        n3: { membershipPolicy: policy, wallClock: farFuture },
      },
    })
    await cluster.startAll()
    await cluster.advanceTracked(700)
    const leader = cluster.node('n1')
    expect(leader.isActiveLeader()).toBe(true)
    const logBefore = leader.lastLogIndex

    await expect(leader.addWorker('w1', port(11), { timeoutMs: 5000 })).rejects.toMatchObject({
      code: 'unauthorized',
    })
    expect(leader.lastLogIndex).toBe(logBefore)
    expect(leader.workers).toEqual([])

    const expired: TestProof = {
      proofId: 'expired',
      action: 'worker.add',
      nodeId: 'w1',
      issuedAt: 500,
      expiresAt: 900,
    }
    await expect(
      leader.addWorker('w1', port(11), { authorization: expired }),
    ).rejects.toMatchObject({ code: 'unauthorized' })
    expect(leader.lastLogIndex).toBe(logBefore)

    const wrongBinding: TestProof = {
      proofId: 'wrong-binding',
      action: 'worker.remove',
      nodeId: 'w1',
      issuedAt: 900,
      expiresAt: 5000,
    }
    await expect(
      leader.addWorker('w1', port(11), { authorization: wrongBinding }),
    ).rejects.toMatchObject({ code: 'unauthorized' })
    expect(leader.lastLogIndex).toBe(logBefore)

    const fresh: TestProof = {
      proofId: 'fresh-worker',
      action: 'worker.add',
      nodeId: 'w1',
      issuedAt: 900,
      expiresAt: 5000,
    }
    await leader.addWorker('w1', port(11), { authorization: fresh })
    expect(leader.workers).toEqual(['w1'])
    expect(leader.voters).toEqual(voters)
    expect(leader.quorum).toBe(2)
    await waitFor(
      () =>
        cluster.node('n2').workers.includes('w1') &&
        cluster.node('n3').workers.includes('w1') &&
        cluster.node('n2').state.consumedProofIds.includes('fresh-worker') &&
        cluster.node('n3').state.consumedProofIds.includes('fresh-worker'),
    )
    expect(cluster.node('n2').state.consumedProofIds).toContain('fresh-worker')
    expect(cluster.node('n3').state.consumedProofIds).toContain('fresh-worker')

    const replayCommand: MembershipChange = {
      kind: 'worker.add',
      nodeId: 'w1',
      endpoint: port(11),
      authorization: fresh,
    }
    expect(await policy.authorizeApply(replayCommand, leader.state)).toMatchObject({
      ok: false,
      code: 'proof-replayed',
    })
    expect(await policy.authorizeIngress(replayCommand, leader.state, 1000)).toMatchObject({
      ok: false,
      code: 'proof-replayed',
    })

    // Restart replays the committed log deterministically without wall clock.
    await leader.stop()
    const restarted = cluster.spawn('n1', {
      membershipPolicy: policy,
      wallClock: farFuture,
    })
    await restarted.start()
    expect(restarted.state.consumedProofIds).toEqual(['fresh-worker'])
    expect(restarted.workers).toEqual(['w1'])
    expect(restarted.voters).toEqual(voters)
    await restarted.stop()

    await cluster.advanceTracked(1500)
    const active = cluster.activeIds()
    expect(active).toHaveLength(1)
    const newLeaderId = active[0] ?? ''
    expect(newLeaderId).not.toBe('n1')
    const newLeader = cluster.node(newLeaderId)
    expect(newLeader.isActiveLeader()).toBe(true)
    expect(newLeader.workers).toEqual(['w1'])
    const afterFailoverLog = newLeader.lastLogIndex

    await expect(
      newLeader.addWorker('w1', port(11), { authorization: fresh }),
    ).rejects.toMatchObject({ code: 'unauthorized' })
    expect(newLeader.workers).toEqual(['w1'])
    expect(newLeader.lastLogIndex).toBe(afterFailoverLog)

    const expiredForNewLeader: TestProof = {
      proofId: 'expired-on-new-leader',
      action: 'worker.add',
      nodeId: 'w2',
      issuedAt: 900,
      expiresAt: 5000,
    }
    await expect(
      newLeader.addWorker('w2', port(12), { authorization: expiredForNewLeader }),
    ).rejects.toMatchObject({ code: 'unauthorized' })
    expect(newLeader.workers).toEqual(['w1'])
    expect(newLeader.lastLogIndex).toBe(afterFailoverLog)
    expect(newLeader.state.consumedProofIds).toContain('fresh-worker')
    await cluster.stopAll()
  })

  it('carries a proof once through voter removal joint consensus and rejects its replay', async () => {
    const voters = ['n1', 'n2', 'n3', 'n4']
    const policy = testPolicy()
    const cluster = new TestCluster(voters, {
      endpoints: ENDPOINTS,
      perNode: Object.fromEntries(
        voters.map((id) => [id, { membershipPolicy: policy, wallClock: () => 1000 }]),
      ),
    })
    await cluster.startAll()
    await cluster.advanceTracked(700)
    const leader = cluster.node('n1')
    expect(leader.isActiveLeader()).toBe(true)

    const proof: TestProof = {
      proofId: 'remove-voter-proof',
      action: 'voter.remove',
      nodeId: 'n3',
      issuedAt: 900,
      expiresAt: 5000,
    }
    await leader.removeVoter('n3', { authorization: proof })
    expect(leader.voters).toEqual(['n1', 'n2', 'n4'])
    expect(leader.quorum).toBe(2)
    expect(leader.jointWith).toBeUndefined()
    expect(leader.roleOf('n3')).toBeUndefined()
    await waitFor(
      () =>
        cluster.node('n2').voters.join(',') === 'n1,n2,n4' &&
        cluster.node('n4').voters.join(',') === 'n1,n2,n4' &&
        cluster.node('n3').voters.join(',') === 'n1,n2,n4',
    )
    for (const id of ['n1', 'n2', 'n4', 'n3']) {
      expect(
        cluster.node(id).state.consumedProofIds.filter((value) => value === 'remove-voter-proof'),
      ).toHaveLength(1)
    }

    await expect(leader.removeVoter('n3', { authorization: proof })).rejects.toMatchObject({
      code: 'unauthorized',
    })
    const beforeNoop = leader.lastLogIndex
    const noopProof: TestProof = {
      proofId: 'remove-voter-noop',
      action: 'voter.remove',
      nodeId: 'n3',
      issuedAt: 900,
      expiresAt: 5000,
    }
    await leader.removeVoter('n3', { authorization: noopProof })
    expect(leader.lastLogIndex).toBe(beforeNoop)
    expect(leader.state.consumedProofIds).not.toContain('remove-voter-noop')
    expect(leader.voters).toEqual(['n1', 'n2', 'n4'])

    await leader.propose({ kind: 'after-proof-removal' })
    await waitFor(() =>
      cluster
        .node('n4')
        .state.applied.some((item) => isRecord(item) && item.kind === 'after-proof-removal'),
    )
    expect(leader.voters).toEqual(['n1', 'n2', 'n4'])
    await cluster.stopAll()
  })
})

describe('membership helper contract', () => {
  it('derives roles and validates membership change contexts', () => {
    const config = { voters: ['n1', 'n2'], workers: ['n2', 'w1'], endpoints: {} }
    expect(membershipRoleOf(config, 'n1')).toBe('voter')
    expect(membershipRoleOf(config, 'n2')).toBe('both')
    expect(membershipRoleOf(config, 'w1')).toBe('worker')
    expect(membershipRoleOf(config, 'other')).toBeUndefined()
    expect(isMembershipChange({ kind: 'worker.add', nodeId: 'w1' })).toBe(true)
    expect(isMembershipChange({ kind: 'worker.add', nodeId: 'w1', endpoint: port(1) })).toBe(true)
    expect(isMembershipChange({ kind: 'bad', nodeId: 'w1' })).toBe(false)
    expect(isMembershipChange({ kind: 'worker.add', nodeId: '' })).toBe(false)
    expect(cloneMembershipChange({ kind: 'worker.remove', nodeId: 'w1' })).toEqual({
      kind: 'worker.remove',
      nodeId: 'w1',
    })
  })
})

describe('membership authorization binds the actual config delta', () => {
  it('rejects a tampered replicated config entry during apply', async () => {
    const baseConfig: RaftClusterConfig = {
      voters: ['n1'],
      workers: [],
      endpoints: { n1: port(1) },
    }
    const proof: TestProof = {
      proofId: 'proof-worker-w1',
      action: 'worker.add',
      nodeId: 'w1',
      issuedAt: 0,
      expiresAt: 5000,
    }
    const tampered: RaftClusterConfig = {
      ...baseConfig,
      workers: ['w2'],
      endpoints: { n1: port(1), w2: port(2) },
    }
    const storage = new MemoryStorage({
      format: RAFT_STATE_FORMAT,
      version: RAFT_STATE_VERSION,
      currentTerm: 1,
      votedFor: null,
      commitIndex: 1,
      snapshot: null,
      entries: [
        {
          index: 1,
          term: 1,
          config: tampered,
          membership: {
            kind: 'worker.add',
            nodeId: 'w1',
            endpoint: port(11),
            authorization: proof,
          },
        },
      ],
    })
    const network = new InProcessNetwork()
    const node = new RaftNode<TestState>({
      id: 'n1',
      voters: ['n1'],
      initialEndpoints: baseConfig.endpoints,
      transport: network.transportFor('n1'),
      storage,
      initialState,
      onApply: reduce,
      membershipPolicy: testPolicy(),
      clock: new ManualClock(),
      random: () => 0,
      handoffDelayMs: 0,
      wallClock: () => 1000,
    })
    network.nodes.set('n1', node)
    await expect(node.start()).rejects.toMatchObject({ code: 'invalid-state' })
  })

  it('rejects a tampered config delta at leader ingress before appending it', async () => {
    const cluster = new TestCluster(['n1', 'n2', 'n3'], {
      endpoints: ENDPOINTS,
      membershipPolicy: testPolicy(),
      wallClock: () => 1000,
    })
    await cluster.startAll()
    await cluster.advanceTracked(600)
    const leader = cluster.node('n1')
    expect(leader.isActiveLeader()).toBe(true)
    const before = leader.lastLogIndex
    const proof: TestProof = {
      proofId: 'proof-worker-w1',
      action: 'worker.add',
      nodeId: 'w1',
      issuedAt: 0,
      expiresAt: 2000,
    }
    const internal = leader as unknown as {
      appendConfigEntry(
        config: RaftClusterConfig,
        timeoutMs: number,
        membership?: MembershipChange,
      ): Promise<unknown>
    }
    await expect(
      internal.appendConfigEntry(
        {
          voters: ['n1', 'n2', 'n3'],
          workers: ['w2'],
          endpoints: ENDPOINTS,
        },
        5000,
        {
          kind: 'worker.add',
          nodeId: 'w1',
          endpoint: port(11),
          authorization: proof,
        },
      ),
    ).rejects.toMatchObject({ code: 'invalid-config' })
    expect(leader.lastLogIndex).toBe(before)
    await cluster.stopAll()
  })
})
