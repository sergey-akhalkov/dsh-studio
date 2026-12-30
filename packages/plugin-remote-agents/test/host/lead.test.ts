import { generateKeyPairSync, type KeyObject, sign, verify } from 'node:crypto'
import {
  type AppendEntriesRequest,
  type AppendEntriesResponse,
  assertSnapshotSafe,
  bootstrapOwnerTrust,
  canonicalOwnerProofMessage,
  emptyOwnerTrustState,
  InteractionAuthority,
  InteractionError,
  interactionDecisionBinding,
  type OwnerAuthorityConfig,
  type OwnerDeviceRegistration,
  type OwnerProof,
  type OwnerProofBinding,
  type OwnerProofVerifier,
  type OwnerTrustCommand,
  type OwnerTrustState,
  ownerTrustCommandBinding,
  type RaftClock,
  type RaftNode,
  type RaftPeerEndpoint,
  type RaftPersistedState,
  type RaftPersistedStateV2,
  type RaftStorage,
  type RaftTransport,
  type RequestVoteRequest,
  type RequestVoteResponse,
  verifyOwnerProofAtIngress,
} from '@dsh-studio/mesh-core'
import { afterEach, describe, expect, it } from 'vitest'
import type { BoardCommand } from '../../src/host/board.js'
import {
  type AdminCaller,
  ClusterError,
  LOCAL_OWNER_UI,
  membershipProofBinding,
  nodeRevokeProofBinding,
} from '../../src/host/cluster.js'
import {
  assertLeadAdminCaller,
  createRemoteAgentsLeadRaft,
  initialLeadReplicatedState,
  type LeadBindingIntent,
  type LeadReplicatedState,
  type LeadReplicationStatus,
  type LeadSessionEvent,
  type LeadSessionHost,
  leadBindProofBinding,
  leadershipSnapshotFromReplication,
  RemoteAgentsLeadService,
  type RemoteAgentsLeadServiceOptions,
  summarizeBoard,
} from '../../src/host/lead.js'

const RP_ID = 'dsh.local'
const ORIGIN = 'https://dsh.local'
const CLUSTER_ID = 'cluster-1'
const VOTERS = ['n1', 'n2', 'n3'] as const
const ENDPOINTS: Readonly<Record<string, RaftPeerEndpoint>> = {
  n1: { host: '127.0.0.1', port: 4101 },
  n2: { host: '127.0.0.1', port: 4102 },
  n3: { host: '127.0.0.1', port: 4103 },
  w1: { host: '127.0.0.1', port: 4111 },
}
const SINGLE_TIMING = {
  heartbeatIntervalMs: 40,
  electionTimeoutMs: 100,
  leaseDurationMs: 80,
  handoffDelayMs: 0,
  rpcTimeoutMs: 50,
}
const CLUSTER_TIMING = {
  heartbeatIntervalMs: 100,
  electionTimeoutMs: 400,
  leaseDurationMs: 300,
  handoffDelayMs: 200,
  rpcTimeoutMs: 80,
}

function ownerConfig(): OwnerAuthorityConfig {
  return { clusterId: CLUSTER_ID, rpId: RP_ID, origin: ORIGIN }
}

interface TestOwner {
  readonly publicKey: string
  readonly privateKey: KeyObject
  readonly sign: (message: string) => string
}

function makeOwner(): TestOwner {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519')
  return {
    publicKey: publicKey.export({ type: 'spki', format: 'pem' }).toString(),
    privateKey,
    sign: (message) => sign(null, Buffer.from(message, 'utf8'), privateKey).toString('base64url'),
  }
}

const verifier: OwnerProofVerifier = {
  verify: (proof, message, device) => {
    try {
      return verify(
        null,
        Buffer.from(message, 'utf8'),
        device.publicKey,
        Buffer.from(proof.signature, 'base64url'),
      )
    } catch {
      return false
    }
  },
}

function registration(
  owner: TestOwner,
  credentialId: string,
  overrides: Partial<OwnerDeviceRegistration> = {},
): OwnerDeviceRegistration {
  return {
    credentialId,
    publicKey: owner.publicKey,
    rpId: RP_ID,
    origin: ORIGIN,
    userVerified: true,
    label: credentialId,
    ...overrides,
  }
}

function makeProof(
  owner: TestOwner,
  credentialId: string,
  binding: OwnerProofBinding,
  options: {
    readonly proofId: string
    readonly issuedAt?: number
    readonly expiresAt?: number
    readonly userVerified?: boolean
  },
): OwnerProof {
  const unsigned: OwnerProof = {
    version: 1,
    proofId: options.proofId,
    nonce: `nonce-${options.proofId}`,
    credentialId,
    ...binding,
    issuedAt: options.issuedAt ?? 900,
    expiresAt: options.expiresAt ?? 5000,
    userVerified: options.userVerified ?? true,
    signature: '',
  }
  return { ...unsigned, signature: owner.sign(canonicalOwnerProofMessage(unsigned)) }
}

function freshProof(
  owner: TestOwner,
  credentialId: string,
  binding: OwnerProofBinding,
  proofId: string,
  wallClock = 1000,
  ttlMs = 60_000,
): OwnerProof {
  return makeProof(owner, credentialId, binding, {
    proofId,
    issuedAt: wallClock - 1000,
    expiresAt: wallClock + ttlMs,
  })
}

function leadIntent(
  nodeId: string,
  sessionId: string,
  term: number,
  epoch: number,
  replaces?: { readonly nodeId: string; readonly sessionId: string },
): LeadBindingIntent {
  return {
    nodeId,
    sessionId,
    term,
    epoch,
    ...(replaces === undefined ? {} : { replaces }),
  }
}

function bindProof(
  owner: TestOwner,
  credentialId: string,
  intent: LeadBindingIntent,
  proofId: string,
  times: { readonly issuedAt?: number; readonly expiresAt?: number } = {},
): OwnerProof {
  return makeProof(owner, credentialId, leadBindProofBinding(CLUSTER_ID, intent), {
    proofId,
    issuedAt: times.issuedAt ?? 900,
    expiresAt: times.expiresAt ?? 5000,
  })
}

function bootstrappedState(
  owner: TestOwner,
  credentialId = 'owner-1',
  now = 1000,
): LeadReplicatedState {
  const trust = bootstrapOwnerTrust(
    emptyOwnerTrustState(CLUSTER_ID),
    ownerConfig(),
    registration(owner, credentialId),
    { hasOwnerUi: true, nodeRole: 'voter' },
    { localConfirmation: true, now },
  )
  return { ...initialLeadReplicatedState(CLUSTER_ID), ownerTrust: trust }
}

async function rejectionCode(
  run: Promise<unknown> | (() => Promise<unknown> | unknown),
): Promise<string | undefined> {
  try {
    await (typeof run === 'function' ? run() : run)
    return undefined
  } catch (error) {
    return error instanceof ClusterError ? error.code : undefined
  }
}

function errorCode(run: () => unknown): string | undefined {
  try {
    run()
    return undefined
  } catch (error) {
    return error instanceof ClusterError ? error.code : undefined
  }
}

async function ingressReplayCode(
  proof: OwnerProof,
  binding: OwnerProofBinding,
  trust: OwnerTrustState,
  now: number,
): Promise<string | undefined> {
  try {
    await verifyOwnerProofAtIngress(proof, binding, trust, ownerConfig(), verifier, now)
    return undefined
  } catch (error) {
    if (isRecordWithCode(error)) return error.code
    return undefined
  }
}

function isRecordWithCode(value: unknown): value is { readonly code: string } {
  return (
    typeof value === 'object' &&
    value !== null &&
    'code' in value &&
    typeof (value as { code?: unknown }).code === 'string'
  )
}

function persistedV2(
  state: RaftPersistedState<LeadReplicatedState> | null,
): RaftPersistedStateV2<LeadReplicatedState> | undefined {
  if (state === null || !('format' in state)) return undefined
  return state
}

interface ManualTimer {
  readonly id: number
  readonly at: number
  readonly run: () => void
}

async function settle(): Promise<void> {
  await new Promise<void>((resolve) => setImmediate(resolve))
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

class MemoryRaftStorage implements RaftStorage<LeadReplicatedState> {
  persisted: RaftPersistedState<LeadReplicatedState> | null = null

  load(): RaftPersistedState<LeadReplicatedState> | null {
    return this.persisted === null
      ? null
      : (structuredClone(this.persisted) as RaftPersistedState<LeadReplicatedState>)
  }

  save(state: RaftPersistedState<LeadReplicatedState>): void {
    this.persisted = structuredClone(state) as RaftPersistedState<LeadReplicatedState>
  }
}

class FakeLeadSessionHost implements LeadSessionHost {
  readonly openCalls: string[] = []
  readonly streamCalls: { readonly sessionId: string; readonly cursor?: number }[] = []
  readonly promptCalls: {
    readonly sessionId: string
    readonly text: string
    readonly requestId: string
  }[] = []
  readonly events: readonly LeadSessionEvent[] = [
    { seq: 1, kind: 'message', payload: { role: 'assistant', text: 'earlier lead reply' } },
    { seq: 2, kind: 'question', payload: { id: 'q-1', text: 'Allow the command?' } },
  ]

  async open(sessionId: string) {
    this.openCalls.push(sessionId)
    return {
      history: this.events,
      pendingQuestions: [{ id: 'q-1' }],
      pendingApprovals: [{ id: 'a-1' }],
    }
  }

  async stream(sessionId: string, cursor?: number) {
    this.streamCalls.push({
      sessionId,
      ...(cursor === undefined ? {} : { cursor }),
    })
    const from = cursor ?? 0
    const events = this.events.filter((event) => event.seq > from)
    const last = events.at(-1)
    return { events, cursor: last?.seq ?? from }
  }

  async prompt(sessionId: string, text: string, requestId: string) {
    this.promptCalls.push({ sessionId, text, requestId })
    return { delivered: true, requestId }
  }
}

interface NodeAddOptions {
  readonly id: string
  readonly voters: readonly string[]
  readonly workers?: readonly string[]
  readonly learner?: boolean
  readonly hasOwnerUi?: boolean
  readonly wallClock?: number
  readonly initialState?: LeadReplicatedState
  readonly snapshotThreshold?: number
  readonly random?: number
  readonly isTrustedNode?: (nodeId: string) => boolean
  readonly existingStorage?: MemoryRaftStorage
  readonly existingHost?: FakeLeadSessionHost
}

interface TestNodeRecord {
  readonly id: string
  raft: RaftNode<LeadReplicatedState>
  service: RemoteAgentsLeadService
  readonly storage: MemoryRaftStorage
  readonly host: FakeLeadSessionHost
  readonly wallClock: { value: number }
  readonly addOptions: NodeAddOptions
}

interface ClusterHarnessOptions {
  readonly timing?: typeof SINGLE_TIMING | typeof CLUSTER_TIMING
  readonly wallClocks?: Readonly<Record<string, number>>
  readonly randoms?: Readonly<Record<string, number>>
  readonly snapshotThreshold?: number
  readonly initialState?: LeadReplicatedState
}

const clusters: LeadTestCluster[] = []

class LeadTestCluster {
  readonly clock = new ManualClock()
  readonly owner = makeOwner()
  readonly owner2 = makeOwner()
  readonly nodes = new Map<string, TestNodeRecord>()
  readonly isolated = new Set<string>()
  readonly holdAppendResponsesFor = new Set<string>()
  readonly baseState: LeadReplicatedState
  private readonly timing: typeof SINGLE_TIMING | typeof CLUSTER_TIMING
  private readonly wallClocks: Readonly<Record<string, number>>
  private readonly randoms: Readonly<Record<string, number>>
  private readonly defaultSnapshotThreshold: number | undefined

  constructor(options: ClusterHarnessOptions = {}) {
    this.timing = options.timing ?? CLUSTER_TIMING
    this.wallClocks = options.wallClocks ?? {}
    this.randoms = options.randoms ?? { n1: 0, n2: 0.1, n3: 0.4, w1: 0.6 }
    this.defaultSnapshotThreshold = options.snapshotThreshold
    this.baseState = options.initialState ?? bootstrappedState(this.owner)
  }

  private route(from: string, peer: string, signal?: AbortSignal): RaftNode<LeadReplicatedState> {
    if (signal?.aborted) throw new Error('aborted')
    if (this.isolated.has(from) || this.isolated.has(peer)) throw new Error('unreachable')
    const record = this.nodes.get(peer)
    if (record === undefined || record.raft.isStopped) throw new Error('unreachable')
    return record.raft
  }

  private transportFor(from: string): RaftTransport {
    return {
      requestVote: async (
        peer: string,
        request: RequestVoteRequest,
        signal?: AbortSignal,
      ): Promise<RequestVoteResponse> => {
        const target = this.route(from, peer, signal)
        return await target.handleRequestVote(request)
      },
      appendEntries: async (
        peer: string,
        request: AppendEntriesRequest,
        signal?: AbortSignal,
      ): Promise<AppendEntriesResponse> => {
        const target = this.route(from, peer, signal)
        const response = target.handleAppendEntries(request)
        if (this.holdAppendResponsesFor.has(from)) {
          void response.catch(() => undefined)
          return await new Promise<AppendEntriesResponse>((_, reject) => {
            if (signal?.aborted) {
              reject(new Error('aborted'))
              return
            }
            signal?.addEventListener('abort', () => reject(new Error('aborted')), { once: true })
          })
        }
        return await response
      },
    }
  }

  async addNode(options: NodeAddOptions): Promise<TestNodeRecord> {
    const id = options.id
    const storage = options.existingStorage ?? new MemoryRaftStorage()
    const host = options.existingHost ?? new FakeLeadSessionHost()
    const wallClock = { value: options.wallClock ?? this.wallClocks[id] ?? 1000 }
    const endpoints: Record<string, RaftPeerEndpoint> = {}
    for (const voter of options.voters) {
      const endpoint = ENDPOINTS[voter]
      if (endpoint !== undefined) endpoints[voter] = endpoint
    }
    if (options.workers !== undefined) {
      for (const worker of options.workers) {
        const endpoint = ENDPOINTS[worker]
        if (endpoint !== undefined) endpoints[worker] = endpoint
      }
    }
    const initialEndpoints = {
      ...endpoints,
      ...(options.learner === true ? endpoints : {}),
    }
    const record = {
      id,
      storage,
      host,
      wallClock,
      addOptions: options,
    } as unknown as TestNodeRecord
    this.nodes.set(id, record)
    const snapshotThreshold = options.snapshotThreshold ?? this.defaultSnapshotThreshold
    const raft = createRemoteAgentsLeadRaft({
      id,
      clusterId: CLUSTER_ID,
      rpId: RP_ID,
      origin: ORIGIN,
      verifier,
      voters: options.voters,
      workers: options.workers ?? [],
      initialEndpoints,
      learner: options.learner ?? false,
      transport: this.transportFor(id),
      storage,
      initialState: options.initialState ?? this.baseState,
      clock: this.clock,
      random: () => options.random ?? this.randoms[id] ?? 0.9,
      wallClock: () => wallClock.value,
      ...this.timing,
      ...(snapshotThreshold === undefined ? {} : { snapshotThreshold }),
    })
    record.raft = raft
    const serviceOptions: RemoteAgentsLeadServiceOptions = {
      replication: raft,
      nodeId: id,
      clusterId: CLUSTER_ID,
      rpId: RP_ID,
      origin: ORIGIN,
      hasOwnerUi: options.hasOwnerUi ?? true,
      verifier,
      wallClock: () => wallClock.value,
      now: () => wallClock.value,
      sessionHost: host,
      ...(options.isTrustedNode === undefined ? {} : { isTrustedNode: options.isTrustedNode }),
    }
    record.service = new RemoteAgentsLeadService(serviceOptions)
    await raft.start()
    return record
  }

  requireNode(id: string): TestNodeRecord {
    const record = this.nodes.get(id)
    if (record === undefined) throw new Error(`missing node ${id}`)
    return record
  }

  async restart(id: string): Promise<TestNodeRecord> {
    const old = this.requireNode(id)
    await old.raft.stop()
    return await this.addNode({
      ...old.addOptions,
      id,
      wallClock: old.wallClock.value,
      existingStorage: old.storage,
      existingHost: old.host,
    })
  }

  leaderNode(): TestNodeRecord {
    for (const record of this.nodes.values()) {
      if (!record.raft.isStopped && record.raft.status().activeLeader) return record
    }
    throw new Error('no active leader')
  }

  private async tick(delta: number): Promise<void> {
    await this.clock.advance(delta)
    await settle()
    const leaders = [...this.nodes.values()].filter(
      (record) => !record.raft.isStopped && record.raft.status().activeLeader,
    )
    expect(leaders.length, `two active leaders at ${this.clock.now()}ms`).toBeLessThanOrEqual(1)
  }

  async advance(ms: number, step = 10): Promise<void> {
    let remaining = ms
    while (remaining > 0) {
      const delta = Math.min(step, remaining)
      await this.tick(delta)
      remaining -= delta
    }
  }

  async waitFor(predicate: () => boolean, attempts = 1200): Promise<void> {
    for (let attempt = 0; attempt < attempts; attempt += 1) {
      if (predicate()) return
      if (attempt > 0 && attempt % 40 === 0) await this.tick(50)
      else await settle()
    }
    throw new Error('condition was not reached')
  }

  async waitForNoClock(predicate: () => boolean, attempts = 800): Promise<void> {
    for (let attempt = 0; attempt < attempts; attempt += 1) {
      if (predicate()) return
      await settle()
    }
    throw new Error('condition was not reached without advancing the clock')
  }

  async createSingleNode(
    options: Omit<NodeAddOptions, 'voters'> & { readonly id: string },
  ): Promise<TestNodeRecord> {
    const node = await this.addNode({
      ...options,
      voters: [options.id],
      workers: [],
    })
    await this.advance(150)
    await this.waitFor(() => node.raft.status().activeLeader)
    return node
  }

  async createVoterCluster(): Promise<void> {
    for (const id of VOTERS) {
      await this.addNode({ id, voters: [...VOTERS], workers: [] })
    }
    await this.advance(700)
    await this.waitFor(
      () =>
        this.requireNode('n1').raft.status().activeLeader &&
        ['n1', 'n2', 'n3'].every(
          (id) =>
            this.requireNode(id).raft.status().term === this.requireNode('n1').raft.status().term,
        ),
    )
    expect(this.requireNode('n1').raft.status().leaderId).toBe('n1')
  }

  async stopAll(): Promise<void> {
    for (const record of [...this.nodes.values()].reverse()) {
      if (!record.raft.isStopped) {
        await record.raft.stop()
      }
    }
  }
}

function newCluster(options: ClusterHarnessOptions = {}): LeadTestCluster {
  const cluster = new LeadTestCluster(options)
  clusters.push(cluster)
  return cluster
}

afterEach(async () => {
  for (const cluster of clusters.splice(0)) {
    await cluster.stopAll()
  }
})

async function enrollOwnerDevice(
  cluster: LeadTestCluster,
  leaderId: string,
  deviceOwner: TestOwner,
  credentialId: string,
  proofId: string,
  signer: { readonly owner: TestOwner; readonly credentialId: string } = {
    owner: cluster.owner,
    credentialId: 'owner-1',
  },
): Promise<OwnerProof> {
  const leader = cluster.requireNode(leaderId)
  const config = ownerConfig()
  const device = registration(deviceOwner, credentialId)
  const command: OwnerTrustCommand = {
    clusterId: CLUSTER_ID,
    kind: 'owner.add',
    targetNode: CLUSTER_ID,
    device,
  }
  const binding = ownerTrustCommandBinding(command)
  const proof = freshProof(
    signer.owner,
    signer.credentialId,
    binding,
    proofId,
    leader.wallClock.value,
  )
  await verifyOwnerProofAtIngress(
    proof,
    binding,
    leader.raft.state.ownerTrust,
    config,
    verifier,
    leader.wallClock.value,
  )
  await leader.raft.propose({
    type: 'owner-trust',
    id: `cmd-${proofId}`,
    command: { ...command, proof },
  })
  await cluster.waitFor(() =>
    [...cluster.nodes.values()].every(
      (node) =>
        node.raft.state.ownerTrust.ownerDevices.some(
          (item) => item.credentialId === credentialId,
        ) && node.raft.state.ownerTrust.consumedProofIds.includes(proofId),
    ),
  )
  return proof
}

async function addWorkerNode(
  cluster: LeadTestCluster,
  id: string,
  signer: { readonly owner: TestOwner; readonly credentialId: string } = {
    owner: cluster.owner,
    credentialId: 'owner-1',
  },
  proofId = `add-${id}`,
): Promise<TestNodeRecord> {
  const node = await cluster.addNode({
    id,
    voters: [...VOTERS],
    workers: [],
    learner: true,
    hasOwnerUi: true,
  })
  const leader = cluster.leaderNode()
  const endpoint = ENDPOINTS[id]
  if (endpoint === undefined) throw new Error(`missing endpoint for ${id}`)
  const binding = membershipProofBinding(CLUSTER_ID, {
    kind: 'worker.add',
    nodeId: id,
    endpoint,
  })
  const proof = freshProof(
    signer.owner,
    signer.credentialId,
    binding,
    proofId,
    leader.wallClock.value,
  )
  await leader.raft.addWorker(id, endpoint, { authorization: proof })
  await cluster.waitFor(
    () =>
      [...cluster.nodes.values()].every((record) => record.raft.status().workers.includes(id)) &&
      node.raft.roleOf(id) === 'worker' &&
      [...cluster.nodes.values()].every((record) =>
        record.raft.state.ownerTrust.consumedProofIds.includes(proofId),
      ),
  )
  return node
}

function boardTaskCreate(id: string, taskId: string, title = 'Build artifacts'): BoardCommand {
  return { id, kind: 'task.create', taskId, title, at: 1000 }
}

describe('lead-session binding and authority', () => {
  it('binds one lead session per active term and refuses other local, helper and remote callers', async () => {
    const cluster = newCluster({ timing: SINGLE_TIMING })
    const node = await cluster.createSingleNode({ id: 'n1' })
    const service = node.service
    const lease = service.leaseStatus()
    expect(lease).toMatchObject({
      active: true,
      quorum: true,
      term: 1,
      epoch: 1,
      leaderNodeId: 'n1',
    })
    expect(service.status(LOCAL_OWNER_UI)).toMatchObject({
      configured: true,
      activeLeader: true,
      leaderNodeId: 'n1',
      term: 1,
      epoch: 1,
      binding: null,
    })
    expect(await rejectionCode(service.bindLead(LOCAL_OWNER_UI, { sessionId: 'lead-1' }))).toBe(
      'owner-proof-required',
    )
    expect(
      await rejectionCode(
        service.applyBoardCommand(
          { nodeId: 'n1', sessionId: 'lead-1', term: 1, epoch: 1 },
          boardTaskCreate('before-bind', 'task-0'),
        ),
      ),
    ).toBe('lead-not-bound')

    const intent = leadIntent('n1', 'lead-1', 1, 1)
    const proof = bindProof(cluster.owner, 'owner-1', intent, 'bind-1')
    const bound = await service.bindLead(LOCAL_OWNER_UI, {
      sessionId: 'lead-1',
      proof,
      term: 1,
      epoch: 1,
    })
    expect(bound.binding).toMatchObject({
      nodeId: 'n1',
      sessionId: 'lead-1',
      term: 1,
      epoch: 1,
      active: true,
    })
    expect(node.raft.state.ownerTrust.consumedProofIds).toContain('bind-1')
    expect(
      await rejectionCode(service.bindLead(LOCAL_OWNER_UI, { sessionId: 'lead-1', proof })),
    ).toBe('proof-replayed')

    // Another local session on the leader PC is refused.
    expect(errorCode(() => service.resolveLeadCaller({ sessionId: 'other-session' }))).toBe(
      'not-bound-lead',
    )
    expect(
      await rejectionCode(
        service.applyBoardCommand(
          { nodeId: 'n1', sessionId: 'other-session', term: 1, epoch: 1 },
          boardTaskCreate('other-create', 'task-other'),
        ),
      ),
    ).toBe('not-bound-lead')
    expect(service.boardState().tasks['task-other']).toBeUndefined()

    // A helper session on a remote PC is refused.
    expect(
      errorCode(() => service.resolveLeadCaller({ sessionId: 'helper-1', nodeId: 'w1' })),
    ).toBe('not-leader')
    expect(
      await rejectionCode(
        service.applyBoardCommand(
          { nodeId: 'w1', sessionId: 'helper-1', term: 1, epoch: 1 },
          boardTaskCreate('helper-create', 'task-helper'),
        ),
      ),
    ).toBe('not-leader')
    expect(service.boardState().tasks['task-helper']).toBeUndefined()

    const caller = service.resolveLeadCaller({ sessionId: 'lead-1' })
    expect(caller).toEqual({ nodeId: 'n1', sessionId: 'lead-1', term: 1, epoch: 1 })
    expect(
      await service.applyBoardCommand(
        caller,
        boardTaskCreate('create-1', 'task-1', 'Build artifacts'),
      ),
    ).toMatchObject({ ok: true, code: 'ok' })
    expect(
      await service.applyBoardCommand(caller, {
        id: 'assign-1',
        kind: 'task.assign',
        taskId: 'task-1',
        workerId: 'w1',
        attemptId: 'attempt-1',
        at: 1001,
      }),
    ).toMatchObject({ ok: true })
    expect(
      await service.applyBoardCommand(caller, {
        id: 'start-1',
        kind: 'task.start',
        taskId: 'task-1',
        workerId: 'w1',
        attemptId: 'attempt-1',
        term: 1,
        epoch: 1,
        at: 1002,
      }),
    ).toMatchObject({ ok: true })
    expect(
      await service.applyBoardCommand(caller, {
        id: 'stop-1',
        kind: 'task.stop',
        taskId: 'task-1',
        attemptId: 'attempt-1',
        at: 1003,
      }),
    ).toMatchObject({ ok: true })
    expect(service.boardState().tasks['task-1']?.status).toBe('stopped')

    expect(
      await service.applyBoardCommand(caller, boardTaskCreate('create-2', 'task-2')),
    ).toMatchObject({ ok: true })
    expect(
      await service.applyBoardCommand(caller, {
        id: 'assign-2',
        kind: 'task.assign',
        taskId: 'task-2',
        workerId: 'w1',
        attemptId: 'attempt-2',
        at: 1004,
      }),
    ).toMatchObject({ ok: true })
    expect(
      await service.applyBoardCommand(caller, {
        id: 'start-2',
        kind: 'task.start',
        taskId: 'task-2',
        workerId: 'w1',
        attemptId: 'attempt-2',
        term: 1,
        epoch: 1,
        at: 1005,
      }),
    ).toMatchObject({ ok: true })
    expect(
      await service.applyBoardCommand(caller, {
        id: 'unknown-2',
        kind: 'task.unknown',
        taskId: 'task-2',
        attemptId: 'attempt-2',
        at: 1006,
      }),
    ).toMatchObject({ ok: true })
    expect(
      await service.applyBoardCommand(caller, {
        id: 'reconcile-2',
        kind: 'task.reconcile',
        taskId: 'task-2',
        attemptId: 'attempt-2',
        term: 1,
        epoch: 1,
        outcome: 'done',
        resultRef: { kind: 'commit', value: 'abc123' },
        at: 1007,
      }),
    ).toMatchObject({ ok: true })
    expect(service.boardState().tasks['task-2']?.status).toBe('done')

    // Lead binding cannot be smuggled through the model-facing board channel.
    expect(
      await rejectionCode(
        service.applyBoardCommand(caller, {
          id: 'bind-through-board',
          kind: 'lead.bind',
          nodeId: 'n1',
          sessionId: 'evil',
          term: 1,
          epoch: 1,
        }),
      ),
    ).toBe('admin-forbidden')
    expect(service.boardState().leadBinding?.sessionId).toBe('lead-1')
  })

  it('requires explicit replacement confirmation naming the current leader and session', async () => {
    const cluster = newCluster({ timing: SINGLE_TIMING })
    const node = await cluster.createSingleNode({ id: 'n1' })
    const service = node.service
    const intent1 = leadIntent('n1', 'lead-1', 1, 1)
    await service.bindLead(LOCAL_OWNER_UI, {
      sessionId: 'lead-1',
      proof: bindProof(cluster.owner, 'owner-1', intent1, 'bind-confirm-1'),
    })
    const revisionBefore = service.boardState().leadBinding
    const consumedBefore = [...node.raft.state.ownerTrust.consumedProofIds]

    const bindIntent2 = leadIntent('n1', 'lead-2', 1, 1)
    expect(
      await rejectionCode(
        service.bindLead(LOCAL_OWNER_UI, {
          sessionId: 'lead-2',
          proof: bindProof(cluster.owner, 'owner-1', bindIntent2, 'bind-without-confirmation'),
        }),
      ),
    ).toBe('confirmation-required')
    expect(service.boardState().leadBinding).toEqual(revisionBefore)
    expect(node.raft.state.ownerTrust.consumedProofIds).toEqual(consumedBefore)

    const replaceIntent = leadIntent('n1', 'lead-2', 1, 1, {
      nodeId: 'n1',
      sessionId: 'lead-1',
    })
    const replaceProof = bindProof(cluster.owner, 'owner-1', replaceIntent, 'replace-confirm-1')
    expect(
      await rejectionCode(
        service.replaceLead(LOCAL_OWNER_UI, {
          sessionId: 'lead-2',
          confirm: { nodeId: 'n1', sessionId: 'wrong-session' },
          proof: replaceProof,
        }),
      ),
    ).toBe('confirmation-mismatch')
    expect(
      await rejectionCode(
        service.replaceLead(LOCAL_OWNER_UI, {
          sessionId: 'lead-2',
          confirm: { nodeId: 'n2', sessionId: 'lead-1' },
          proof: replaceProof,
        }),
      ),
    ).toBe('confirmation-mismatch')
    // Missing owner proof changes nothing (and a cancelled dialog never calls the service).
    expect(
      await rejectionCode(
        service.replaceLead(LOCAL_OWNER_UI, {
          sessionId: 'lead-2',
          confirm: { nodeId: 'n1', sessionId: 'lead-1' },
        }),
      ),
    ).toBe('owner-proof-required')
    expect(
      await rejectionCode(
        service.replaceLead(LOCAL_OWNER_UI, {
          sessionId: 'lead-2',
          confirm: { nodeId: 'n1', sessionId: 'lead-1' },
          proof: bindProof(cluster.owner, 'owner-1', bindIntent2, 'replace-wrong-action'),
        }),
      ),
    ).toBe('binding-mismatch')
    expect(service.boardState().leadBinding).toEqual(revisionBefore)
    expect(node.raft.state.ownerTrust.consumedProofIds).toEqual(consumedBefore)

    const replaced = await service.replaceLead(LOCAL_OWNER_UI, {
      sessionId: 'lead-2',
      confirm: { nodeId: 'n1', sessionId: 'lead-1' },
      proof: replaceProof,
    })
    expect(replaced.binding).toMatchObject({
      nodeId: 'n1',
      sessionId: 'lead-2',
      term: 1,
      epoch: 1,
      active: true,
    })
    expect(node.raft.state.ownerTrust.consumedProofIds).toContain('replace-confirm-1')
    expect(errorCode(() => service.resolveLeadCaller({ sessionId: 'lead-1' }))).toBe(
      'not-bound-lead',
    )
    expect(service.resolveLeadCaller({ sessionId: 'lead-2' })).toEqual({
      nodeId: 'n1',
      sessionId: 'lead-2',
      term: 1,
      epoch: 1,
    })

    // Confirmation must name the new current binding, not the old one.
    const staleConfirmIntent = leadIntent('n1', 'lead-3', 1, 1, {
      nodeId: 'n1',
      sessionId: 'lead-1',
    })
    expect(
      await rejectionCode(
        service.replaceLead(LOCAL_OWNER_UI, {
          sessionId: 'lead-3',
          confirm: { nodeId: 'n1', sessionId: 'lead-1' },
          proof: bindProof(cluster.owner, 'owner-1', staleConfirmIntent, 'replace-stale-confirm'),
        }),
      ),
    ).toBe('confirmation-mismatch')
    expect(service.boardState().leadBinding?.sessionId).toBe('lead-2')

    // Every voter enforces the same replacement rules even for a tampered leader proposal.
    const rawBindIntent = leadIntent('n1', 'lead-3', 1, 1)
    const rawBindProof = bindProof(cluster.owner, 'owner-1', rawBindIntent, 'raw-replace-required')
    const revisionBeforeRaw = service.boardState().revision
    const consumedBeforeRaw = [...node.raft.state.ownerTrust.consumedProofIds]
    await node.raft.propose({
      type: 'lead.bind',
      id: 'raw-replace-without-confirm',
      clusterId: CLUSTER_ID,
      action: 'lead.bind',
      ...rawBindIntent,
      at: 1000,
      proof: rawBindProof,
    })
    const otherLeaderIntent = leadIntent('n2', 'lead-3', 1, 1)
    const otherLeaderProof = bindProof(
      cluster.owner,
      'owner-1',
      otherLeaderIntent,
      'raw-other-leader-same-term',
    )
    await node.raft.propose({
      type: 'lead.bind',
      id: 'raw-other-leader-same-term',
      clusterId: CLUSTER_ID,
      action: 'lead.bind',
      ...otherLeaderIntent,
      at: 1000,
      proof: otherLeaderProof,
    })
    expect(service.boardState().leadBinding?.sessionId).toBe('lead-2')
    expect(service.boardState().revision).toBe(revisionBeforeRaw)
    expect(node.raft.state.ownerTrust.consumedProofIds).toEqual(consumedBeforeRaw)
  })

  it('rejects expired, untrusted, tampered, replayed and stale proofs and tampered leader proposals', async () => {
    const cluster = newCluster({ timing: SINGLE_TIMING })
    const node = await cluster.createSingleNode({ id: 'n1' })
    const service = node.service
    const intent = leadIntent('n1', 'lead-1', 1, 1)
    const binding = leadBindProofBinding(CLUSTER_ID, intent)

    expect(
      await rejectionCode(
        service.bindLead(LOCAL_OWNER_UI, {
          sessionId: 'lead-1',
          proof: makeProof(cluster.owner, 'owner-1', binding, {
            proofId: 'expired-at-ingress',
            issuedAt: 400,
            expiresAt: 500,
          }),
        }),
      ),
    ).toBe('proof-expired')
    expect(
      await rejectionCode(
        service.bindLead(LOCAL_OWNER_UI, {
          sessionId: 'lead-1',
          proof: makeProof(cluster.owner, 'owner-1', binding, {
            proofId: 'not-yet-valid',
            issuedAt: 2000,
            expiresAt: 5000,
          }),
        }),
      ),
    ).toBe('proof-not-yet-valid')
    expect(
      await rejectionCode(
        service.bindLead(LOCAL_OWNER_UI, {
          sessionId: 'lead-1',
          proof: makeProof(cluster.owner2, 'owner-2', binding, { proofId: 'untrusted-owner' }),
        }),
      ),
    ).toBe('unknown-owner-device')
    const wrongBinding = leadBindProofBinding(CLUSTER_ID, leadIntent('n1', 'lead-other', 1, 1))
    expect(
      await rejectionCode(
        service.bindLead(LOCAL_OWNER_UI, {
          sessionId: 'lead-1',
          proof: makeProof(cluster.owner, 'owner-1', wrongBinding, {
            proofId: 'wrong-binding',
          }),
        }),
      ),
    ).toBe('binding-mismatch')
    const validProof = bindProof(cluster.owner, 'owner-1', intent, 'valid-bind')
    expect(
      await rejectionCode(
        service.bindLead(LOCAL_OWNER_UI, {
          sessionId: 'lead-1',
          proof: { ...validProof, signature: 'tampered-signature' },
        }),
      ),
    ).toBe('invalid-proof')
    expect(
      await rejectionCode(
        service.bindLead(LOCAL_OWNER_UI, {
          sessionId: 'lead-1',
          proof: makeProof(cluster.owner, 'owner-1', binding, {
            proofId: 'no-user-verification',
            userVerified: false,
          }),
        }),
      ),
    ).toBe('user-verification-required')
    expect(node.raft.state.board.leadBinding).toBeUndefined()
    expect(node.raft.state.ownerTrust.consumedProofIds).toEqual([])

    await service.bindLead(LOCAL_OWNER_UI, { sessionId: 'lead-1', proof: validProof })
    expect(node.raft.state.ownerTrust.consumedProofIds).toEqual(['valid-bind'])
    expect(
      await rejectionCode(
        service.bindLead(LOCAL_OWNER_UI, { sessionId: 'lead-1', proof: validProof }),
      ),
    ).toBe('proof-replayed')

    expect(
      await rejectionCode(
        service.bindLead(LOCAL_OWNER_UI, {
          sessionId: 'lead-1',
          proof: bindProof(cluster.owner, 'owner-1', intent, 'stale-term'),
          term: 2,
        }),
      ),
    ).toBe('stale-leadership')
    expect(
      await rejectionCode(
        service.bindLead(LOCAL_OWNER_UI, {
          sessionId: 'lead-1',
          proof: bindProof(cluster.owner, 'owner-1', intent, 'zero-term'),
          term: 0,
        }),
      ),
    ).toBe('stale-leadership')

    const boardRevision = service.boardState().revision
    const consumedBefore = [...node.raft.state.ownerTrust.consumedProofIds]
    const tamperedProof = bindProof(cluster.owner, 'owner-1', intent, 'tampered-proposal')
    await node.raft.propose({
      type: 'lead.bind',
      id: 'raw-unproven',
      clusterId: CLUSTER_ID,
      action: 'lead.bind',
      nodeId: 'n1',
      sessionId: 'evil-unproven',
      term: 1,
      epoch: 1,
      at: 1000,
    })
    await node.raft.propose({
      type: 'lead.bind',
      id: 'raw-tampered',
      clusterId: CLUSTER_ID,
      action: 'lead.bind',
      nodeId: 'n1',
      sessionId: 'evil-tampered',
      term: 1,
      epoch: 1,
      at: 1000,
      proof: tamperedProof,
    })
    await node.raft.propose({
      type: 'lead.bind',
      id: 'raw-bad-signature',
      clusterId: CLUSTER_ID,
      action: 'lead.bind',
      nodeId: 'n1',
      sessionId: 'evil-signature',
      term: 1,
      epoch: 1,
      at: 1000,
      proof: {
        ...bindProof(cluster.owner, 'owner-1', leadIntent('n1', 'evil-signature', 1, 1), 'bad-sig'),
        signature: 'bad',
      },
    })
    await node.raft.propose({
      type: 'board',
      id: 'raw-forged-board',
      actor: { nodeId: 'n1', sessionId: 'not-bound', term: 1, epoch: 1 },
      command: {
        id: 'raw-forged-board',
        kind: 'task.create',
        taskId: 'forged-task',
        title: 'Forged',
      },
    })
    expect(service.boardState().leadBinding).toMatchObject({
      nodeId: 'n1',
      sessionId: 'lead-1',
      term: 1,
      epoch: 1,
    })
    expect(service.boardState().revision).toBe(boardRevision)
    expect(service.boardState().tasks['forged-task']).toBeUndefined()
    expect(node.raft.state.ownerTrust.consumedProofIds).toEqual(consumedBefore)
  })

  it('keeps the admin channel human-only and separates it from the lead tool authority', async () => {
    const cluster = newCluster({ timing: SINGLE_TIMING })
    const node = await cluster.createSingleNode({ id: 'n1' })
    const service = node.service
    const intent = leadIntent('n1', 'lead-1', 1, 1)
    const proof = bindProof(cluster.owner, 'owner-1', intent, 'bind-admin-1')
    await service.bindLead(LOCAL_OWNER_UI, { sessionId: 'lead-1', proof })
    const binding = service.boardState().leadBinding
    const leadCaller = service.resolveLeadCaller({ sessionId: 'lead-1' })
    const forbiddenCallers: unknown[] = [
      { kind: 'model-session', sessionId: 'lead-1' },
      { kind: 'helper-session', sessionId: 'helper-1' },
      { kind: 'peer', nodeId: 'n2' },
      { kind: 'anonymous' },
      {},
      null,
      'local-owner-ui',
      leadCaller,
    ]
    for (const caller of forbiddenCallers) {
      expect(errorCode(() => service.status(caller as AdminCaller))).toBe('admin-forbidden')
      expect(errorCode(() => service.list(caller as AdminCaller))).toBe('admin-forbidden')
      expect(errorCode(() => service.seedLeadSession(caller as AdminCaller))).toBe(
        'admin-forbidden',
      )
      expect(errorCode(() => service.remoteStatus(caller as AdminCaller))).toBe('admin-forbidden')
      expect(
        await rejectionCode(service.bindLead(caller as AdminCaller, { sessionId: 'evil', proof })),
      ).toBe('admin-forbidden')
      expect(
        await rejectionCode(
          service.replaceLead(caller as AdminCaller, {
            sessionId: 'evil',
            confirm: { nodeId: 'n1', sessionId: 'lead-1' },
            proof,
          }),
        ),
      ).toBe('admin-forbidden')
      expect(await rejectionCode(service.open(caller as AdminCaller))).toBe('admin-forbidden')
      expect(await rejectionCode(service.stream(caller as AdminCaller))).toBe('admin-forbidden')
      expect(await rejectionCode(service.prompt(caller as AdminCaller, 'hi'))).toBe(
        'admin-forbidden',
      )
    }
    expect(service.boardState().leadBinding).toEqual(binding)
    // The bound lead model context can still use the model-facing authority.
    expect(service.assertLeadAuthority(leadCaller)).toEqual(leadCaller)
    expect(
      await service.applyBoardCommand(leadCaller, boardTaskCreate('lead-create', 'task-1')),
    ).toMatchObject({ ok: true })

    expect(() => assertLeadAdminCaller(LOCAL_OWNER_UI, { hasOwnerUi: true })).not.toThrow()
    expect(() =>
      assertLeadAdminCaller({ kind: 'owner-device', nodeId: 'n2' }, { hasOwnerUi: true }),
    ).not.toThrow()
    expect(
      errorCode(() =>
        assertLeadAdminCaller({ kind: 'model-session', sessionId: 'x' }, { hasOwnerUi: true }),
      ),
    ).toBe('admin-forbidden')
    expect(
      errorCode(() =>
        assertLeadAdminCaller({ kind: 'helper-session', sessionId: 'x' }, { hasOwnerUi: true }),
      ),
    ).toBe('admin-forbidden')
    expect(
      errorCode(() => assertLeadAdminCaller({ kind: 'peer', nodeId: 'n2' }, { hasOwnerUi: true })),
    ).toBe('admin-forbidden')
    expect(errorCode(() => assertLeadAdminCaller(leadCaller, { hasOwnerUi: true }))).toBe(
      'admin-forbidden',
    )
    expect(
      errorCode(() =>
        assertLeadAdminCaller(LOCAL_OWNER_UI, { hasOwnerUi: false, requireOwnerUi: true }),
      ),
    ).toBe('owner-ui-required')
    expect(() => assertLeadAdminCaller(LOCAL_OWNER_UI, { hasOwnerUi: false })).not.toThrow()

    // A headless node has no owner signing authority, but a remote enrolled
    // owner device may still bind a lead session on it.
    const headlessCluster = newCluster({ timing: SINGLE_TIMING })
    const headless = await headlessCluster.createSingleNode({ id: 'n1', hasOwnerUi: false })
    const headlessService = headless.service
    const headlessProof = bindProof(
      headlessCluster.owner,
      'owner-1',
      leadIntent('n1', 'lead-headless', 1, 1),
      'bind-headless',
    )
    expect(
      await rejectionCode(
        headlessService.bindLead(LOCAL_OWNER_UI, {
          sessionId: 'lead-headless',
          proof: headlessProof,
        }),
      ),
    ).toBe('owner-ui-required')
    const bound = await headlessService.bindLead(
      { kind: 'owner-device' },
      { sessionId: 'lead-headless', proof: headlessProof },
    )
    expect(bound.binding).toMatchObject({ nodeId: 'n1', sessionId: 'lead-headless', active: true })
  })

  it('seeds a newly bound lead session from the replicated board without the prior transcript', async () => {
    const cluster = newCluster({ timing: SINGLE_TIMING })
    const node = await cluster.createSingleNode({ id: 'n1' })
    const service = node.service
    expect(errorCode(() => service.seedLeadSession(LOCAL_OWNER_UI))).toBe('lead-not-bound')

    const intent = leadIntent('n1', 'lead-1', 1, 1)
    await service.bindLead(LOCAL_OWNER_UI, {
      sessionId: 'lead-1',
      proof: bindProof(cluster.owner, 'owner-1', intent, 'bind-seed-1'),
    })
    const caller = service.resolveLeadCaller({ sessionId: 'lead-1' })
    expect(
      await service.applyBoardCommand(caller, boardTaskCreate('create-a', 'task-a', 'Summarize')),
    ).toMatchObject({ ok: true })
    expect(
      await service.applyBoardCommand(caller, boardTaskCreate('create-b', 'task-b', 'Deploy')),
    ).toMatchObject({ ok: true })
    expect(
      await service.applyBoardCommand(caller, boardTaskCreate('create-c', 'task-c', 'Verify')),
    ).toMatchObject({ ok: true })
    expect(
      await service.applyBoardCommand(caller, {
        id: 'edge-c-on-b',
        kind: 'task.edge.add',
        prerequisite: 'task-b',
        dependent: 'task-c',
        at: 1001,
      }),
    ).toMatchObject({ ok: true })
    expect(
      await service.applyBoardCommand(caller, {
        id: 'assign-a',
        kind: 'task.assign',
        taskId: 'task-a',
        workerId: 'w1',
        attemptId: 'attempt-a',
        at: 1002,
      }),
    ).toMatchObject({ ok: true })
    expect(
      await service.applyBoardCommand(caller, {
        id: 'start-a',
        kind: 'task.start',
        taskId: 'task-a',
        workerId: 'w1',
        attemptId: 'attempt-a',
        term: 1,
        epoch: 1,
        at: 1003,
      }),
    ).toMatchObject({ ok: true })
    expect(
      await service.applyBoardCommand(caller, {
        id: 'attention-a',
        kind: 'task.attention',
        taskId: 'task-a',
        attentionId: 'attention-1',
        at: 1004,
      }),
    ).toMatchObject({ ok: true })
    expect(
      await service.applyBoardCommand(caller, boardTaskCreate('create-d', 'task-d', 'Review')),
    ).toMatchObject({ ok: true })
    expect(
      await service.applyBoardCommand(caller, {
        id: 'assign-d',
        kind: 'task.assign',
        taskId: 'task-d',
        workerId: 'w1',
        attemptId: 'attempt-d',
        at: 1005,
      }),
    ).toMatchObject({ ok: true })
    expect(
      await service.applyBoardCommand(caller, {
        id: 'start-d',
        kind: 'task.start',
        taskId: 'task-d',
        workerId: 'w1',
        attemptId: 'attempt-d',
        term: 1,
        epoch: 1,
        at: 1006,
      }),
    ).toMatchObject({ ok: true })

    expect(errorCode(() => service.seedLeadSession(LOCAL_OWNER_UI, 'other-session'))).toBe(
      'not-bound-lead',
    )
    node.host.openCalls.length = 0
    const seed = service.seedLeadSession(LOCAL_OWNER_UI)
    expect(seed).toMatchObject({
      leaderNodeId: 'n1',
      sessionId: 'lead-1',
      term: 1,
      epoch: 1,
      transcriptIncluded: false,
    })
    expect(seed.board.counts).toMatchObject({
      running: 1,
      'waiting-human': 1,
      blocked: 1,
      accepted: 1,
    })
    expect(seed.blockedTasks.map((task) => task.id)).toEqual(['task-c'])
    expect(seed.blockedTasks[0]?.unsatisfiedDependencies).toEqual(['task-b'])
    expect(seed.unresolvedAttention).toEqual([
      {
        taskId: 'task-a',
        title: 'Summarize',
        interactionId: 'attention-1',
        openedAt: 1004,
        status: 'waiting-human',
      },
    ])
    expect(seed.board.tasks.map((task) => [task.id, task.status])).toEqual([
      ['task-a', 'waiting-human'],
      ['task-b', 'accepted'],
      ['task-c', 'blocked'],
      ['task-d', 'running'],
    ])
    expect(JSON.stringify(seed)).not.toContain('earlier lead reply')
    expect('history' in seed).toBe(false)
    expect(node.host.openCalls).toEqual([])

    // Replacing the lead re-seeds the new session from the same board.
    const replaceIntent = leadIntent('n1', 'lead-2', 1, 1, {
      nodeId: 'n1',
      sessionId: 'lead-1',
    })
    await service.replaceLead(LOCAL_OWNER_UI, {
      sessionId: 'lead-2',
      confirm: { nodeId: 'n1', sessionId: 'lead-1' },
      proof: bindProof(cluster.owner, 'owner-1', replaceIntent, 'replace-seed-2'),
    })
    expect(errorCode(() => service.seedLeadSession(LOCAL_OWNER_UI, 'lead-1'))).toBe(
      'not-bound-lead',
    )
    const reseeded = service.seedLeadSession(LOCAL_OWNER_UI, 'lead-2')
    expect(reseeded.sessionId).toBe('lead-2')
    expect(reseeded.board.tasks).toEqual(seed.board.tasks)
    expect(reseeded.board.counts).toEqual(seed.board.counts)
    expect(reseeded.board.blocked).toEqual(seed.board.blocked)
    expect(reseeded.board.unresolvedAttention).toEqual(seed.board.unresolvedAttention)
    expect(summarizeBoard(service.boardState()).blocked).toEqual(['task-c'])
  })
})

describe('observed leadership snapshots', () => {
  it('distinguishes an active leader, a follower observing an active leader, and lost quorum', async () => {
    const cluster = newCluster({ timing: CLUSTER_TIMING })
    await cluster.createVoterCluster()
    const n1 = cluster.requireNode('n1')
    const n2 = cluster.requireNode('n2')
    const n3 = cluster.requireNode('n3')
    const leaderSnapshot = n1.service.leadershipSnapshot()
    expect(leaderSnapshot).toMatchObject({
      activeLeader: true,
      quorum: true,
      leaderNodeId: 'n1',
    })
    expect(typeof leaderSnapshot.term).toBe('number')
    expect(leaderSnapshot.epoch).not.toBeNull()
    for (const follower of [n2, n3]) {
      expect(follower.service.leadershipSnapshot()).toMatchObject({
        activeLeader: false,
        quorum: true,
        leaderNodeId: 'n1',
        epoch: null,
      })
    }

    for (const id of ['n1', 'n2', 'n3']) cluster.isolated.add(id)
    await cluster.advance(1500)
    await cluster.waitFor(() => !n1.raft.status().activeLeader)
    for (const record of [n1, n2, n3]) {
      expect(record.service.leadershipSnapshot()).toMatchObject({
        activeLeader: false,
        quorum: false,
        leaderNodeId: null,
      })
    }
  })

  it('fails closed for follower snapshots without confirmed active-leader contact', () => {
    const status: LeadReplicationStatus = {
      id: 'w1',
      role: 'follower',
      term: 7,
      leaderId: 'n1',
      voters: ['n1', 'n2', 'n3'],
      workers: ['w1'],
      activeLeader: false,
      lease: null,
      stopped: false,
    }
    const unavailable = leadershipSnapshotFromReplication(status, 'w1')
    expect(unavailable).toMatchObject({
      activeLeader: false,
      quorum: false,
      leaderNodeId: null,
      term: 7,
      epoch: null,
    })
    expect(
      leadershipSnapshotFromReplication(status, 'w1', { quorumConfirmedAt: () => null }),
    ).toMatchObject({ activeLeader: false, quorum: false, leaderNodeId: null })
    expect(
      leadershipSnapshotFromReplication(status, 'w1', {
        quorumConfirmedAt: () => {
          throw new Error('quorum status unavailable')
        },
      }),
    ).toMatchObject({ activeLeader: false, quorum: false, leaderNodeId: null })

    let observedStaleness: number | undefined
    expect(
      leadershipSnapshotFromReplication(status, 'w1', {
        quorumConfirmedAt: (maxStalenessMs) => {
          observedStaleness = maxStalenessMs
          return 1000
        },
      }),
    ).toMatchObject({
      activeLeader: false,
      quorum: true,
      leaderNodeId: 'n1',
      term: 7,
      epoch: null,
    })
    expect(observedStaleness).toBe(5000)
  })

  it('clears quorum for a worker whose leaderId remains after contact is lost', async () => {
    const cluster = newCluster({ timing: CLUSTER_TIMING })
    await cluster.createVoterCluster()
    const w1 = await addWorkerNode(cluster, 'w1')
    await cluster.waitFor(
      () => w1.raft.status().leaderId === 'n1' && w1.service.leadershipSnapshot().quorum === true,
    )
    expect(w1.service.leadershipSnapshot()).toMatchObject({
      activeLeader: false,
      quorum: true,
      leaderNodeId: 'n1',
      epoch: null,
    })
    cluster.isolated.add('w1')
    await cluster.advance(5200, 50)
    expect(w1.raft.status()).toMatchObject({
      role: 'follower',
      leaderId: 'n1',
      activeLeader: false,
    })
    expect(w1.service.leadershipSnapshot()).toMatchObject({
      activeLeader: false,
      quorum: false,
      leaderNodeId: null,
      epoch: null,
    })
  })
})

describe('owner-device proof replication, lease fencing and failover', () => {
  it('enrolls a worker-role owner UI, lets it bind and replace, propagates roles and revokes with terminal rejection', async () => {
    const cluster = newCluster({ timing: CLUSTER_TIMING })
    await cluster.createVoterCluster()
    const n1 = cluster.requireNode('n1')
    const n2 = cluster.requireNode('n2')
    const n3 = cluster.requireNode('n3')
    const w1 = await addWorkerNode(cluster, 'w1')
    expect(w1.raft.status().membershipRole).toBe('worker')
    expect(w1.service.remoteStatus(LOCAL_OWNER_UI)).toMatchObject({
      available: true,
      leaderNodeId: 'n1',
      binding: null,
      localLeaderCreationAllowed: false,
      localProxySessionCreated: false,
    })

    const workerOwner = makeOwner()
    await enrollOwnerDevice(cluster, 'n1', workerOwner, 'owner-worker', 'enroll-worker-owner')
    expect(w1.raft.state.ownerTrust.ownerDevices.map((item) => item.credentialId)).toContain(
      'owner-worker',
    )
    expect(w1.service.status(LOCAL_OWNER_UI)).toMatchObject({
      configured: true,
      hasOwnerUi: true,
      activeLeader: false,
    })

    const workerCaller: AdminCaller = { kind: 'owner-device', nodeId: 'w1' }
    const lease = n1.service.leaseStatus()
    expect(lease.active).toBe(true)
    const bindIntent = leadIntent('n1', 'lead-1', lease.term, lease.epoch ?? 1)
    const bind = await n1.service.bindLead(workerCaller, {
      sessionId: 'lead-1',
      proof: bindProof(workerOwner, 'owner-worker', bindIntent, 'worker-bind-lead-1'),
    })
    expect(bind.binding).toMatchObject({
      nodeId: 'n1',
      sessionId: 'lead-1',
      term: lease.term,
      epoch: lease.epoch,
      active: true,
    })
    await cluster.waitFor(
      () =>
        n1.raft.state.board.leadBinding?.sessionId === 'lead-1' &&
        n2.raft.state.board.leadBinding?.sessionId === 'lead-1' &&
        n3.raft.state.board.leadBinding?.sessionId === 'lead-1' &&
        w1.raft.state.board.leadBinding?.sessionId === 'lead-1',
    )
    expect(w1.service.remoteStatus(LOCAL_OWNER_UI).binding).toMatchObject({
      nodeId: 'n1',
      sessionId: 'lead-1',
      active: true,
    })

    const replaceIntent = leadIntent('n1', 'lead-2', lease.term, lease.epoch ?? 1, {
      nodeId: 'n1',
      sessionId: 'lead-1',
    })
    const replaced = await n1.service.replaceLead(workerCaller, {
      sessionId: 'lead-2',
      confirm: { nodeId: 'n1', sessionId: 'lead-1' },
      proof: bindProof(workerOwner, 'owner-worker', replaceIntent, 'worker-replace-lead-2'),
    })
    expect(replaced.binding).toMatchObject({ nodeId: 'n1', sessionId: 'lead-2', active: true })
    await cluster.waitFor(
      () =>
        w1.raft.state.board.leadBinding?.sessionId === 'lead-2' &&
        w1.raft.state.ownerTrust.consumedProofIds.includes('worker-replace-lead-2'),
    )
    expect(w1.service.list(LOCAL_OWNER_UI).binding).toMatchObject({
      nodeId: 'n1',
      sessionId: 'lead-2',
      active: true,
    })

    // Role change: n3 becomes voter+worker; trusted nodes see it and quorum is unchanged.
    const roleBinding = membershipProofBinding(CLUSTER_ID, {
      kind: 'worker.add',
      nodeId: 'n3',
      endpoint: ENDPOINTS.n3,
    })
    const roleProof = freshProof(
      cluster.owner,
      'owner-1',
      roleBinding,
      'role-n3-worker',
      n1.wallClock.value,
    )
    await n1.raft.addWorker('n3', ENDPOINTS.n3, { authorization: roleProof })
    await cluster.waitFor(
      () =>
        ['n1', 'n2', 'n3', 'w1'].every((id) =>
          cluster.requireNode(id).raft.status().workers.includes('n3'),
        ) &&
        n3.raft.roleOf('n3') === 'both' &&
        ['n1', 'n2', 'n3', 'w1'].every((id) =>
          cluster.requireNode(id).raft.state.ownerTrust.consumedProofIds.includes('role-n3-worker'),
        ),
    )
    for (const id of ['n1', 'n2', 'n3']) {
      const record = cluster.requireNode(id)
      expect(record.raft.roleOf('n3')).toBe('both')
      expect(record.raft.status().quorum).toBe(2)
      expect(record.raft.state.ownerTrust.consumedProofIds).toContain('role-n3-worker')
    }

    // Revocation: w1 is removed, receives no further updates and is rejected terminally.
    const revokeProof = makeProof(
      workerOwner,
      'owner-worker',
      nodeRevokeProofBinding(CLUSTER_ID, 'w1'),
      { proofId: 'revoke-w1', issuedAt: 900, expiresAt: 5000 },
    )
    await n1.raft.removeWorker('w1', { authorization: revokeProof })
    await cluster.waitFor(() =>
      ['n1', 'n2', 'n3'].every(
        (id) =>
          cluster.requireNode(id).raft.state.revokedNodes.some((item) => item.nodeId === 'w1') &&
          cluster.requireNode(id).raft.state.ownerTrust.consumedProofIds.includes('revoke-w1') &&
          !cluster.requireNode(id).raft.status().workers.includes('w1'),
      ),
    )
    expect(n1.raft.roleOf('w1')).toBeUndefined()

    const w1RevisionBefore = w1.raft.state.board.revision
    const w1WorkersBefore = [...w1.raft.status().workers]
    const afterCaller = n1.service.resolveLeadCaller({ sessionId: 'lead-2' })
    expect(
      await n1.service.applyBoardCommand(
        afterCaller,
        boardTaskCreate('after-revoke', 'task-after'),
      ),
    ).toMatchObject({ ok: true })
    await cluster.waitFor(
      () =>
        n1.raft.state.board.tasks['task-after'] !== undefined &&
        n2.raft.state.board.tasks['task-after'] !== undefined &&
        n3.raft.state.board.tasks['task-after'] !== undefined,
    )
    await settle()
    expect(w1.raft.state.board.tasks['task-after']).toBeUndefined()
    expect(w1.raft.state.board.revision).toBe(w1RevisionBefore)
    expect([...w1.raft.status().workers]).toEqual(w1WorkersBefore)

    const revokedCaller: AdminCaller = { kind: 'owner-device', nodeId: 'w1' }
    expect(errorCode(() => n1.service.remoteStatus(revokedCaller))).toBe('node-revoked')
    expect(errorCode(() => n1.service.list(revokedCaller))).toBe('node-revoked')
    expect(await rejectionCode(n1.service.open(revokedCaller))).toBe('node-revoked')
    expect(await rejectionCode(n1.service.stream(revokedCaller))).toBe('node-revoked')
    expect(await rejectionCode(n1.service.prompt(revokedCaller, 'hello'))).toBe('node-revoked')
    expect(
      await rejectionCode(
        n1.service.bindLead(revokedCaller, {
          sessionId: 'lead-3',
          proof: bindProof(
            workerOwner,
            'owner-worker',
            leadIntent('n1', 'lead-3', lease.term, lease.epoch ?? 1),
            'revoked-bind',
          ),
        }),
      ),
    ).toBe('node-revoked')
    expect(
      await rejectionCode(
        n1.service.applyBoardCommand(
          { nodeId: 'w1', sessionId: 'lead-2', term: lease.term, epoch: lease.epoch ?? 1 },
          boardTaskCreate('revoked-work', 'task-revoked'),
        ),
      ),
    ).toBe('node-revoked')
    expect(errorCode(() => n2.service.remoteStatus(revokedCaller))).toBe('node-revoked')
    expect(n3.raft.state.ownerTrust.consumedProofIds).toContain('revoke-w1')
  })

  it('replicates owner keys, binding proofs and consumed ids through clock skew, failover and restart', async () => {
    const realNow = 1000
    const cluster = newCluster({
      timing: CLUSTER_TIMING,
      wallClocks: { n1: realNow, n2: 10_000_000, n3: 20_000_000 },
      snapshotThreshold: 1,
    })
    await cluster.createVoterCluster()
    const n1 = cluster.requireNode('n1')
    const n2 = cluster.requireNode('n2')
    const n3 = cluster.requireNode('n3')

    await enrollOwnerDevice(cluster, 'n1', cluster.owner2, 'owner-2', 'enroll-owner-2')
    expect(n1.raft.state.ownerTrust.ownerDevices.map((item) => item.credentialId)).toEqual([
      'owner-1',
      'owner-2',
    ])
    expect(n3.raft.state.ownerTrust.ownerDevices.map((item) => item.credentialId)).toEqual([
      'owner-1',
      'owner-2',
    ])

    const lease1 = n1.service.leaseStatus()
    const intent1 = leadIntent('n1', 'lead-1', lease1.term, lease1.epoch ?? 1)
    const proof1 = bindProof(cluster.owner2, 'owner-2', intent1, 'bind-lead-1', {
      issuedAt: 900,
      expiresAt: 5000,
    })
    await n1.service.bindLead(LOCAL_OWNER_UI, { sessionId: 'lead-1', proof: proof1 })
    await cluster.waitFor(
      () =>
        n2.raft.state.board.leadBinding?.sessionId === 'lead-1' &&
        n3.raft.state.board.leadBinding?.sessionId === 'lead-1' &&
        n2.raft.state.ownerTrust.consumedProofIds.includes('bind-lead-1') &&
        n3.raft.state.ownerTrust.consumedProofIds.includes('bind-lead-1'),
    )
    expect(n2.wallClock.value).toBeGreaterThan(5000)
    expect(n3.wallClock.value).toBeGreaterThan(5000)

    // Tampered, unproven and forged proposals commit without changing any voter's state.
    const revisionBefore = n1.raft.state.board.revision
    const consumedBefore = [...n1.raft.state.ownerTrust.consumedProofIds]
    const tamperedProof = bindProof(cluster.owner2, 'owner-2', intent1, 'tampered-failover')
    await n1.raft.propose({
      type: 'lead.bind',
      id: 'tampered-lead-bind',
      clusterId: CLUSTER_ID,
      action: 'lead.bind',
      nodeId: 'n1',
      sessionId: 'evil-session',
      term: intent1.term,
      epoch: intent1.epoch,
      at: 1000,
      proof: tamperedProof,
    })
    await n1.raft.propose({
      type: 'lead.bind',
      id: 'unproven-lead-bind',
      clusterId: CLUSTER_ID,
      action: 'lead.bind',
      nodeId: 'n1',
      sessionId: 'evil-unproven',
      term: intent1.term,
      epoch: intent1.epoch,
      at: 1000,
    })
    await n1.raft.propose({
      type: 'board',
      id: 'forged-lead-board',
      actor: { nodeId: 'n1', sessionId: 'evil-session', term: intent1.term, epoch: intent1.epoch },
      command: {
        id: 'forged-lead-board',
        kind: 'task.create',
        taskId: 'forged',
        title: 'Forged',
      },
    })
    for (const record of [n1, n2, n3]) {
      expect(record.raft.state.board.leadBinding?.sessionId).toBe('lead-1')
      expect(record.raft.state.board.revision).toBe(revisionBefore)
      expect(record.raft.state.ownerTrust.consumedProofIds).toEqual(consumedBefore)
    }

    // Failover: n1 stops, n2 wins the next term and still sees owner keys/consumed ids.
    await n1.raft.stop()
    await cluster.advance(1500)
    await cluster.waitFor(() => n2.raft.status().activeLeader)
    expect(n2.raft.status().leaderId).toBe('n2')
    expect(n2.raft.state.ownerTrust.ownerDevices.map((item) => item.credentialId)).toEqual([
      'owner-1',
      'owner-2',
    ])
    expect(n2.raft.state.ownerTrust.consumedProofIds).toContain('enroll-owner-2')
    expect(n2.raft.state.ownerTrust.consumedProofIds).toContain('bind-lead-1')
    expect(n2.raft.state.board.leadBinding?.sessionId).toBe('lead-1')
    expect(
      await ingressReplayCode(
        proof1,
        leadBindProofBinding(CLUSTER_ID, intent1),
        n2.raft.state.ownerTrust,
        n2.wallClock.value,
      ),
    ).toBe('proof-replayed')

    const lease2 = n2.service.leaseStatus()
    expect(lease2.term).toBeGreaterThan(lease1.term)
    expect(lease2.active).toBe(true)
    // A stale-term binding request is refused by ingress and by every voter.
    expect(
      await rejectionCode(
        n2.service.bindLead(LOCAL_OWNER_UI, {
          sessionId: 'lead-stale',
          proof: freshProof(
            cluster.owner2,
            'owner-2',
            leadBindProofBinding(
              CLUSTER_ID,
              leadIntent('n2', 'lead-stale', lease1.term, lease1.epoch ?? 1),
            ),
            'stale-term-service',
            n2.wallClock.value,
          ),
          term: lease1.term,
        }),
      ),
    ).toBe('stale-leadership')
    const staleIntent = leadIntent('n2', 'lead-stale', lease1.term, lease1.epoch ?? 1)
    const staleProof = freshProof(
      cluster.owner2,
      'owner-2',
      leadBindProofBinding(CLUSTER_ID, staleIntent),
      'stale-term-raw',
      n2.wallClock.value,
    )
    await n2.raft.propose({
      type: 'lead.bind',
      id: 'stale-term-raw',
      clusterId: CLUSTER_ID,
      action: 'lead.bind',
      ...staleIntent,
      at: n2.wallClock.value,
      proof: staleProof,
    })
    expect(n2.raft.state.board.leadBinding?.sessionId).toBe('lead-1')
    expect(n2.raft.state.ownerTrust.consumedProofIds).not.toContain('stale-term-raw')

    const intent2 = leadIntent('n2', 'lead-2', lease2.term, lease2.epoch ?? 1)
    const proof2 = freshProof(
      cluster.owner2,
      'owner-2',
      leadBindProofBinding(CLUSTER_ID, intent2),
      'bind-lead-2',
      n2.wallClock.value,
    )
    const bound2 = await n2.service.bindLead(LOCAL_OWNER_UI, { sessionId: 'lead-2', proof: proof2 })
    expect(bound2.binding).toMatchObject({
      nodeId: 'n2',
      sessionId: 'lead-2',
      term: lease2.term,
      epoch: lease2.epoch,
      active: true,
    })
    await cluster.waitFor(
      () =>
        n3.raft.state.board.leadBinding?.sessionId === 'lead-2' &&
        n3.raft.state.ownerTrust.consumedProofIds.includes('bind-lead-2'),
    )
    // The old-term binding no longer authorizes orchestration.
    expect(
      errorCode(() =>
        n2.service.assertLeadAuthority({
          nodeId: 'n1',
          sessionId: 'lead-1',
          term: lease1.term,
          epoch: lease1.epoch ?? 1,
        }),
      ),
    ).toBe('not-leader')
    expect(
      errorCode(() =>
        n2.service.assertLeadAuthority({
          nodeId: 'n2',
          sessionId: 'lead-1',
          term: lease1.term,
          epoch: lease1.epoch ?? 1,
        }),
      ),
    ).toBe('stale-leadership')
    expect(errorCode(() => n2.service.resolveLeadCaller({ sessionId: 'lead-1' }))).toBe(
      'not-bound-lead',
    )
    const newCaller = n2.service.resolveLeadCaller({ sessionId: 'lead-2' })
    expect(
      await n2.service.applyBoardCommand(newCaller, boardTaskCreate('create-2', 'task-2')),
    ).toMatchObject({ ok: true })

    // Snapshot state survives failover and restart with owner keys and consumed proof ids.
    await cluster.waitFor(() => {
      const state = persistedV2(n2.storage.persisted)?.snapshot?.state as
        | LeadReplicatedState
        | undefined
      return (
        state?.board.leadBinding?.sessionId === 'lead-2' &&
        state.ownerTrust.consumedProofIds.includes('bind-lead-2') &&
        state.board.tasks['task-2'] !== undefined
      )
    })
    const persisted = persistedV2(n2.storage.persisted)
    expect(persisted?.snapshot ?? null).not.toBeNull()
    const snapshotState = persisted?.snapshot?.state as LeadReplicatedState
    expect(snapshotState.ownerTrust.ownerDevices.map((item) => item.credentialId)).toEqual([
      'owner-1',
      'owner-2',
    ])
    expect(snapshotState.ownerTrust.consumedProofIds).toEqual(
      expect.arrayContaining(['enroll-owner-2', 'bind-lead-1', 'bind-lead-2']),
    )
    expect(snapshotState.board.leadBinding?.sessionId).toBe('lead-2')
    expect(() => assertSnapshotSafe(snapshotState)).not.toThrow()
    const snapshotJson = JSON.stringify(snapshotState)
    expect(snapshotJson).not.toMatch(/PRIVATE KEY|privateKey|transcript|conversationHistory/i)
    expect(snapshotJson).not.toContain('earlier lead reply')

    await n2.raft.stop()
    const restartedN2 = await cluster.restart('n2')
    await cluster.advance(1500)
    await cluster.waitFor(
      () => restartedN2.raft.status().activeLeader || n3.raft.status().activeLeader,
    )
    await cluster.waitFor(
      () =>
        restartedN2.raft.state.ownerTrust.ownerDevices.some(
          (item) => item.credentialId === 'owner-2',
        ) &&
        restartedN2.raft.state.board.leadBinding?.sessionId === 'lead-2' &&
        restartedN2.raft.state.ownerTrust.consumedProofIds.includes('bind-lead-2'),
    )
    const currentLeader = cluster.leaderNode()
    expect(currentLeader.raft.state.ownerTrust.consumedProofIds).toContain('bind-lead-2')
    expect(
      await ingressReplayCode(
        proof2,
        leadBindProofBinding(CLUSTER_ID, intent2),
        currentLeader.raft.state.ownerTrust,
        currentLeader.wallClock.value,
      ),
    ).toBe('proof-replayed')
  })

  it('commits a proof admitted before expiry after failover despite voter clock skew', async () => {
    const cluster = newCluster({
      timing: CLUSTER_TIMING,
      wallClocks: { n1: 1000, n2: 10_000_000, n3: 20_000_000 },
    })
    await cluster.createVoterCluster()
    const n1 = cluster.requireNode('n1')
    const n2 = cluster.requireNode('n2')
    const n3 = cluster.requireNode('n3')
    const lease1 = n1.service.leaseStatus()
    expect(lease1.term).toBe(1)
    const intent = leadIntent('n1', 'lead-1', lease1.term, lease1.epoch ?? 1)
    const proof = bindProof(cluster.owner, 'owner-1', intent, 'admitted-before-expiry', {
      issuedAt: 900,
      expiresAt: 5000,
    })
    const n2Before = n2.raft.status().lastLogIndex
    const n3Before = n3.raft.status().lastLogIndex
    cluster.holdAppendResponsesFor.add('n1')
    const pending = n1.service.bindLead(LOCAL_OWNER_UI, { sessionId: 'lead-1', proof })
    // The entry reaches n2 (and n3) but n1 never receives the majority acknowledgement.
    await cluster.waitForNoClock(
      () => n2.raft.status().lastLogIndex > n2Before && n3.raft.status().lastLogIndex > n3Before,
    )
    expect(n1.raft.state.board.leadBinding).toBeUndefined()
    expect(n2.raft.state.board.leadBinding).toBeUndefined()
    expect(n3.raft.state.board.leadBinding).toBeUndefined()
    // Wall clocks move past the proof expiry after admission.
    n1.wallClock.value = 20_000_000
    await n1.raft.stop()
    expect(await rejectionCode(pending)).toBe('stopped')

    await cluster.advance(1500)
    await cluster.waitFor(() => n2.raft.status().activeLeader)
    await cluster.waitFor(
      () =>
        n2.raft.state.board.leadBinding?.sessionId === 'lead-1' &&
        n3.raft.state.board.leadBinding?.sessionId === 'lead-1',
    )
    for (const record of [n2, n3]) {
      expect(record.wallClock.value).toBeGreaterThan(5000)
      expect(record.raft.state.ownerTrust.consumedProofIds).toContain('admitted-before-expiry')
      expect(record.raft.state.board.leadBinding).toMatchObject({
        nodeId: 'n1',
        sessionId: 'lead-1',
        term: lease1.term,
        epoch: lease1.epoch,
      })
    }

    const lease2 = n2.service.leaseStatus()
    const intent2 = leadIntent('n2', 'lead-2', lease2.term, lease2.epoch ?? 1)
    const proof2 = freshProof(
      cluster.owner,
      'owner-1',
      leadBindProofBinding(CLUSTER_ID, intent2),
      'after-failover',
      n2.wallClock.value,
    )
    const bound = await n2.service.bindLead(LOCAL_OWNER_UI, { sessionId: 'lead-2', proof: proof2 })
    expect(bound.binding).toMatchObject({
      nodeId: 'n2',
      sessionId: 'lead-2',
      term: lease2.term,
      epoch: lease2.epoch,
      active: true,
    })
    expect(
      await ingressReplayCode(
        proof,
        leadBindProofBinding(CLUSTER_ID, intent),
        n2.raft.state.ownerTrust,
        n2.wallClock.value,
      ),
    ).toBe('proof-replayed')
    expect(
      await rejectionCode(
        n2.service.applyBoardCommand(
          {
            nodeId: 'n1',
            sessionId: 'lead-1',
            term: lease1.term,
            epoch: lease1.epoch ?? 1,
          },
          boardTaskCreate('old-term-work', 'task-old'),
        ),
      ),
    ).toBe('not-leader')
  })

  it('persists owner keys, consumed proof ids and the lead binding across snapshot restart', async () => {
    const cluster = newCluster({ timing: SINGLE_TIMING, snapshotThreshold: 1 })
    let node = await cluster.createSingleNode({ id: 'n1' })
    const intent = leadIntent('n1', 'lead-1', 1, 1)
    const proof = bindProof(cluster.owner, 'owner-1', intent, 'snapshot-bind-1')
    await node.service.bindLead(LOCAL_OWNER_UI, { sessionId: 'lead-1', proof })
    const caller = node.service.resolveLeadCaller({ sessionId: 'lead-1' })
    expect(
      await node.service.applyBoardCommand(caller, boardTaskCreate('snap-task', 'task-snap')),
    ).toMatchObject({ ok: true })
    await enrollOwnerDevice(cluster, 'n1', cluster.owner2, 'owner-2', 'snapshot-owner-2')
    await cluster.waitFor(() => {
      const state = persistedV2(node.storage.persisted)?.snapshot?.state as
        | LeadReplicatedState
        | undefined
      return (
        state?.ownerTrust.ownerDevices.some((item) => item.credentialId === 'owner-2') === true &&
        state.ownerTrust.consumedProofIds.includes('snapshot-bind-1') &&
        state.board.leadBinding?.sessionId === 'lead-1' &&
        state.board.tasks['task-snap'] !== undefined
      )
    })
    const persisted = persistedV2(node.storage.persisted)
    expect(persisted?.snapshot ?? null).not.toBeNull()
    const snapshotState = persisted?.snapshot?.state as LeadReplicatedState
    expect(() => assertSnapshotSafe(snapshotState)).not.toThrow()
    expect(snapshotState.ownerTrust.ownerDevices.map((item) => item.credentialId)).toEqual([
      'owner-1',
      'owner-2',
    ])
    expect(snapshotState.ownerTrust.consumedProofIds).toEqual(
      expect.arrayContaining(['snapshot-bind-1', 'snapshot-owner-2']),
    )
    expect(snapshotState.board.leadBinding?.sessionId).toBe('lead-1')
    expect(snapshotState.board.tasks['task-snap']?.status).toBe('accepted')
    const json = JSON.stringify(snapshotState)
    expect(json).not.toMatch(/PRIVATE KEY|privateKey|transcript|conversationHistory/i)
    expect(json).not.toContain('earlier lead reply')

    node = await cluster.restart('n1')
    await cluster.advance(150)
    await cluster.waitFor(() => node.raft.status().activeLeader)
    await cluster.waitFor(
      () =>
        node.raft.state.board.leadBinding?.sessionId === 'lead-1' &&
        node.raft.state.ownerTrust.ownerDevices.some((item) => item.credentialId === 'owner-2'),
    )
    expect(node.raft.state.ownerTrust.consumedProofIds).toEqual(
      expect.arrayContaining(['snapshot-bind-1', 'snapshot-owner-2']),
    )
    expect(node.raft.state.board.tasks['task-snap']?.status).toBe('accepted')
    expect(
      await ingressReplayCode(
        proof,
        leadBindProofBinding(CLUSTER_ID, intent),
        node.raft.state.ownerTrust,
        node.wallClock.value,
      ),
    ).toBe('proof-replayed')
    const tampered = bindProof(
      cluster.owner2,
      'owner-2',
      leadIntent('n1', 'lead-other', 1, 1),
      'snapshot-tampered',
    )
    await node.raft.propose({
      type: 'lead.bind',
      id: 'snapshot-tampered',
      clusterId: CLUSTER_ID,
      action: 'lead.bind',
      nodeId: 'n1',
      sessionId: 'evil-after-restart',
      term: 1,
      epoch: 1,
      at: 1000,
      proof: tampered,
    })
    expect(node.raft.state.board.leadBinding?.sessionId).toBe('lead-1')
    expect(node.raft.state.ownerTrust.consumedProofIds).not.toContain('snapshot-tampered')
  })
})

describe('remote owner access, failover surfaces and approvals', () => {
  it('serves remote status/open/stream/prompt from another paired PC without a local proxy session', async () => {
    const cluster = newCluster({ timing: CLUSTER_TIMING })
    await cluster.createVoterCluster()
    const n1 = cluster.requireNode('n1')
    const n2 = cluster.requireNode('n2')
    const lease = n1.service.leaseStatus()
    const intent = leadIntent('n1', 'lead-1', lease.term, lease.epoch ?? 1)
    await n1.service.bindLead(LOCAL_OWNER_UI, {
      sessionId: 'lead-1',
      proof: bindProof(cluster.owner, 'owner-1', intent, 'bind-remote-1'),
    })
    await cluster.waitFor(
      () =>
        n2.raft.state.board.leadBinding?.sessionId === 'lead-1' &&
        n2.raft.state.board.leadBinding?.term === lease.term,
    )
    const caller = n1.service.resolveLeadCaller({ sessionId: 'lead-1' })
    expect(
      await n1.service.applyBoardCommand(
        caller,
        boardTaskCreate('remote-task', 'task-1', 'Ship it'),
      ),
    ).toMatchObject({ ok: true })
    await cluster.waitFor(() => n2.raft.state.board.tasks['task-1'] !== undefined)

    const remoteCaller: AdminCaller = { kind: 'owner-device', nodeId: 'n2' }
    const leaderStatus = n1.service.remoteStatus(remoteCaller)
    expect(leaderStatus).toMatchObject({
      available: true,
      reason: 'available',
      leaderNodeId: 'n1',
      leaderSessionId: 'lead-1',
      term: lease.term,
      epoch: lease.epoch,
      localNodeId: 'n1',
      localActiveLeader: true,
      localLeaderCreationAllowed: true,
      localProxySessionCreated: false,
    })
    expect(leaderStatus.binding).toMatchObject({ sessionId: 'lead-1', active: true })
    expect(leaderStatus.board.total).toBe(1)

    const viewerStatus = n2.service.remoteStatus(remoteCaller)
    expect(viewerStatus).toMatchObject({
      available: true,
      reason: 'available',
      leaderNodeId: 'n1',
      leaderSessionId: 'lead-1',
      localNodeId: 'n2',
      localActiveLeader: false,
      localLeaderCreationAllowed: false,
      localProxySessionCreated: false,
    })
    expect(viewerStatus.binding).toMatchObject({ nodeId: 'n1', sessionId: 'lead-1', active: true })
    expect(viewerStatus.board.total).toBe(1)

    const opened = await n1.service.open(remoteCaller)
    expect(opened).toMatchObject({
      leaderNodeId: 'n1',
      sessionId: 'lead-1',
      term: lease.term,
      epoch: lease.epoch,
      navigation: { remote: true, returnToLeader: true, localSessionCreated: false },
    })
    expect(opened.history.map((event) => event.seq)).toEqual([1, 2])
    expect(opened.pendingQuestions).toEqual([{ id: 'q-1' }])
    expect(opened.pendingApprovals).toEqual([{ id: 'a-1' }])
    expect(opened.board.total).toBe(1)
    const streamed = await n1.service.stream(remoteCaller, 1)
    expect(streamed).toMatchObject({
      leaderNodeId: 'n1',
      sessionId: 'lead-1',
      cursor: 2,
    })
    expect(streamed.events.map((event) => event.seq)).toEqual([2])
    expect(streamed.board.total).toBe(1)
    const prompted = await n1.service.prompt(remoteCaller, 'Continue the task', 'remote-req-1')
    expect(prompted).toMatchObject({
      leaderNodeId: 'n1',
      sessionId: 'lead-1',
      term: lease.term,
      epoch: lease.epoch,
      requestId: 'remote-req-1',
      delivered: true,
      board: { total: 1 },
    })
    expect(n1.host.promptCalls).toEqual([
      { sessionId: 'lead-1', text: 'Continue the task', requestId: 'remote-req-1' },
    ])
    expect(n1.host.openCalls).toEqual(['lead-1'])

    // The viewer refuses to serve or create a local proxy session.
    expect(await rejectionCode(n2.service.open(remoteCaller))).toBe('not-leader')
    expect(await rejectionCode(n2.service.stream(remoteCaller))).toBe('not-leader')
    expect(await rejectionCode(n2.service.prompt(remoteCaller, 'local proxy attempt'))).toBe(
      'not-leader',
    )
    expect(n2.host.openCalls).toEqual([])
    expect(n2.host.streamCalls).toEqual([])
    expect(n2.host.promptCalls).toEqual([])

    // Model and helper callers cannot reach the remote view channel.
    for (const forbidden of [
      { kind: 'model-session', sessionId: 'lead-1' },
      { kind: 'helper-session', sessionId: 'helper-1' },
      { kind: 'peer', nodeId: 'n2' },
      { kind: 'anonymous' },
    ]) {
      expect(await rejectionCode(n1.service.open(forbidden as AdminCaller))).toBe('admin-forbidden')
      expect(await rejectionCode(n1.service.prompt(forbidden as AdminCaller, 'hi'))).toBe(
        'admin-forbidden',
      )
    }
  })

  it('reports unavailable when there is no quorum, disables local leader creation and follows the new leader after reconnect', async () => {
    const cluster = newCluster({ timing: CLUSTER_TIMING })
    await cluster.createVoterCluster()
    const n1 = cluster.requireNode('n1')
    const n2 = cluster.requireNode('n2')
    const n3 = cluster.requireNode('n3')
    const lease1 = n1.service.leaseStatus()
    const intent1 = leadIntent('n1', 'lead-1', lease1.term, lease1.epoch ?? 1)
    await n1.service.bindLead(LOCAL_OWNER_UI, {
      sessionId: 'lead-1',
      proof: bindProof(cluster.owner, 'owner-1', intent1, 'bind-follow-1'),
    })
    const oldCaller = n1.service.resolveLeadCaller({ sessionId: 'lead-1' })
    expect(
      await n1.service.applyBoardCommand(oldCaller, boardTaskCreate('follow-task', 'task-1')),
    ).toMatchObject({ ok: true })
    await cluster.waitFor(() => n2.raft.state.board.tasks['task-1'] !== undefined)

    // Cut every link so no majority exists anywhere.
    cluster.isolated.add('n1')
    cluster.isolated.add('n2')
    cluster.isolated.add('n3')
    await cluster.advance(1500)
    await cluster.waitFor(() => !n1.raft.status().activeLeader)
    for (const record of [n1, n2, n3]) {
      const status = record.service.remoteStatus(LOCAL_OWNER_UI)
      expect(status.available).toBe(false)
      expect(status.reason).toBe('no-quorum')
      expect(status.localLeaderCreationAllowed).toBe(false)
      expect(status.localProxySessionCreated).toBe(false)
    }
    expect(await rejectionCode(n1.service.open(LOCAL_OWNER_UI))).toBe('no-active-lease')
    expect(await rejectionCode(n1.service.stream(LOCAL_OWNER_UI))).toBe('no-active-lease')
    expect(await rejectionCode(n1.service.prompt(LOCAL_OWNER_UI, 'no quorum'))).toBe(
      'no-active-lease',
    )
    expect(
      await rejectionCode(
        n1.service.applyBoardCommand(oldCaller, boardTaskCreate('no-quorum-task', 'task-nq')),
      ),
    ).toBe('no-active-lease')
    expect(
      await rejectionCode(
        n1.service.bindLead(LOCAL_OWNER_UI, {
          sessionId: 'lead-nq',
          proof: bindProof(
            cluster.owner,
            'owner-1',
            leadIntent('n1', 'lead-nq', lease1.term, lease1.epoch ?? 1),
            'bind-no-quorum',
          ),
        }),
      ),
    ).toBe('no-active-lease')
    expect(await rejectionCode(n2.service.open(LOCAL_OWNER_UI))).toBe('not-leader')
    expect(n1.host.promptCalls).toEqual([])
    expect(n2.host.promptCalls).toEqual([])
    expect(n1.raft.state.board.tasks['task-nq']).toBeUndefined()
    expect(n1.raft.state.board.leadBinding?.sessionId).toBe('lead-1')

    // Reconnect only n2/n3: they elect a new leader while n1 stays isolated.
    cluster.isolated.delete('n2')
    cluster.isolated.delete('n3')
    await cluster.advance(1500)
    await cluster.waitFor(() => n2.raft.status().activeLeader)
    const lease2 = n2.service.leaseStatus()
    expect(lease2.term).toBeGreaterThan(lease1.term)
    const intent2 = leadIntent('n2', 'lead-2', lease2.term, lease2.epoch ?? 1)
    const proof2 = bindProof(cluster.owner, 'owner-1', intent2, 'bind-follow-2')
    await n2.service.bindLead(LOCAL_OWNER_UI, { sessionId: 'lead-2', proof: proof2 })
    await cluster.waitFor(
      () =>
        n3.raft.state.board.leadBinding?.sessionId === 'lead-2' &&
        n2.raft.state.board.tasks['task-1'] !== undefined,
    )
    expect(n1.service.remoteStatus(LOCAL_OWNER_UI)).toMatchObject({
      available: false,
      localLeaderCreationAllowed: false,
      localProxySessionCreated: false,
    })
    expect(await rejectionCode(n1.service.open(LOCAL_OWNER_UI))).not.toBeUndefined()

    // Reconnect the former leader: its surfaces follow the new leader and binding.
    cluster.isolated.delete('n1')
    await cluster.advance(1500)
    await cluster.waitFor(
      () =>
        n1.raft.status().leaderId === 'n2' &&
        n1.raft.state.board.leadBinding?.sessionId === 'lead-2' &&
        n1.raft.state.board.tasks['task-1'] !== undefined,
    )
    const followed = n1.service.remoteStatus(LOCAL_OWNER_UI)
    expect(followed).toMatchObject({
      available: true,
      reason: 'available',
      leaderNodeId: 'n2',
      leaderSessionId: 'lead-2',
      localNodeId: 'n1',
      localActiveLeader: false,
      localLeaderCreationAllowed: false,
      localProxySessionCreated: false,
    })
    expect(followed.binding).toMatchObject({ nodeId: 'n2', sessionId: 'lead-2', active: true })
    expect(followed.board.total).toBe(1)
    expect(n1.service.status(LOCAL_OWNER_UI)).toMatchObject({
      activeLeader: false,
      leaderNodeId: 'n2',
      binding: { nodeId: 'n2', sessionId: 'lead-2', active: true },
    })
    expect(await rejectionCode(n1.service.open(LOCAL_OWNER_UI))).toBe('not-leader')
    expect(n1.host.openCalls).toEqual([])
    expect(n1.host.promptCalls).toEqual([])
    expect(errorCode(() => n1.service.assertLeadAuthority(oldCaller))).toBe('not-leader')
    expect(errorCode(() => n1.service.resolveLeadCaller({ sessionId: 'lead-1' }))).toBe(
      'not-leader',
    )
    // Old-term work cannot be smuggled into the new leader's replicated board.
    const forged = await rejectionCode(
      n2.raft.propose({
        type: 'board',
        id: 'old-term-forged',
        actor: oldCaller,
        command: {
          id: 'old-term-forged',
          kind: 'task.create',
          taskId: 'task-old-term',
          title: 'Old term',
        },
      }),
    )
    expect(forged).toBeUndefined()
    expect(n2.raft.state.board.tasks['task-old-term']).toBeUndefined()
    expect(
      await rejectionCode(
        n2.service.applyBoardCommand(oldCaller, boardTaskCreate('old-term', 'task-old-term')),
      ),
    ).toBe('not-leader')
  })

  it('requires owner-device proof for remote approvals while local worker owner UI decisions need none', async () => {
    const owner = makeOwner()
    const trustedState = bootstrappedState(owner).ownerTrust
    const authority = new InteractionAuthority({
      nodeId: 'w1',
      ownerConfig: ownerConfig(),
      ownerVerifier: verifier,
    })
    const input = (id: string) => ({
      id,
      kind: 'approval' as const,
      request: { tool: 'shell', command: 'build' },
      taskId: 'task-1',
      sessionId: 'helper-1',
      createdAt: 900,
      expiresAt: 5000,
      leaderTerm: 1,
      leaderEpoch: 1,
    })
    authority.open(input('approval-local'))
    authority.open(input('approval-remote'))
    authority.open(input('approval-helper'))
    const value = { allow: true }

    // Model, helper and relay callers have no proof and are refused.
    const withoutProof = await authority
      .decideRemote({
        interactionId: 'approval-helper',
        value,
        trustState: trustedState,
        trustConfirmation: { revision: trustedState.revision, confirmedAt: 1000 },
        now: 1000,
      })
      .catch((error: unknown) => error)
    expect(withoutProof).toBeInstanceOf(InteractionError)
    expect((withoutProof as InteractionError).code).toBe('owner-proof-required')

    const remoteRecord = authority.get('approval-remote')
    if (remoteRecord === undefined) throw new Error('missing remote approval')
    const binding = interactionDecisionBinding(remoteRecord, value, 'w1')
    const goodProof = makeProof(owner, 'owner-1', binding, { proofId: 'approval-proof-1' })
    const tampered = await authority
      .decideRemote({
        interactionId: 'approval-remote',
        value: { allow: false },
        proof: goodProof,
        trustState: trustedState,
        trustConfirmation: { revision: trustedState.revision, confirmedAt: 1000 },
        now: 1000,
      })
      .catch((error: unknown) => error)
    expect((tampered as InteractionError).code).toBe('binding-mismatch')
    const expired = await authority
      .decideRemote({
        interactionId: 'approval-remote',
        value,
        proof: makeProof(owner, 'owner-1', binding, {
          proofId: 'approval-expired',
          issuedAt: 400,
          expiresAt: 500,
        }),
        trustState: trustedState,
        trustConfirmation: { revision: trustedState.revision, confirmedAt: 1000 },
        now: 1000,
      })
      .catch((error: unknown) => error)
    expect((expired as InteractionError).code).toBe('proof-expired')
    const untrusted = await authority
      .decideRemote({
        interactionId: 'approval-remote',
        value,
        proof: makeProof(makeOwner(), 'owner-9', binding, { proofId: 'approval-untrusted' }),
        trustState: trustedState,
        trustConfirmation: { revision: trustedState.revision, confirmedAt: 1000 },
        now: 1000,
      })
      .catch((error: unknown) => error)
    expect((untrusted as InteractionError).code).toBe('unknown-owner-device')
    expect(authority.get('approval-remote')?.status).toBe('pending')

    const decided = await authority.decideRemote({
      interactionId: 'approval-remote',
      value,
      proof: goodProof,
      trustState: trustedState,
      trustConfirmation: { revision: trustedState.revision, confirmedAt: 1000 },
      now: 1000,
    })
    expect(decided.status).toBe('answered')
    expect(decided.decision).toMatchObject({ value, source: 'remote-owner' })

    // Local worker owner UI path requires no remote proof or owner-device authority.
    const local = authority.decideLocally('approval-local', value, 1000)
    expect(local.status).toBe('answered')
    expect(local.decision).toMatchObject({ value, source: 'local-owner-ui' })
  })
})
