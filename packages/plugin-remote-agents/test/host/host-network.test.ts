import { generateKeyPairSync, randomBytes, sign, verify } from 'node:crypto'
import { createSocket } from 'node:dgram'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  canonicalOwnerProofMessage,
  InteractionAuthority,
  MeshTransport,
  NodeEventQueue,
  type OwnerAuthorityConfig,
  type OwnerDeviceRegistration,
  type OwnerProof,
  type OwnerProofBinding,
  type OwnerProofVerifier,
  RAFT_APPEND_ENTRIES_METHOD,
  RAFT_REQUEST_VOTE_METHOD,
} from '@dsh-studio/mesh-core'
import { afterEach, describe, expect, it } from 'vitest'
import {
  createAutomationPlacement,
  type MessageLike,
  type PreStepDecisionLike,
} from '../../src/host/automation-placement.js'
import { LOCAL_OWNER_UI, nodeRevokeProofBinding } from '../../src/host/cluster.js'
import {
  type LeadBindingIntent,
  type LeadSessionHost,
  leadBindProofBinding,
} from '../../src/host/lead.js'
import {
  createRemoteAgentsHost,
  type RemoteAgentsHostOptions,
  type RemoteAgentsHostRuntime,
} from '../../src/host/runtime.js'
import { type WorkerNodeAdapter, WorkerSupervisor } from '../../src/host/worker.js'

const RP_ID = 'dsh.local'
const ORIGIN = 'https://dsh.local'
const CLUSTER_ID = 'host-network-cluster'

const tempDirs: string[] = []
const activeRuntimes: RemoteAgentsHostRuntime[] = []

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-remote-network-'))
  tempDirs.push(dir)
  return dir
}

afterEach(async () => {
  for (const runtime of activeRuntimes.splice(0)) {
    await runtime.stop().catch(() => undefined)
  }
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

async function freeTcpPort(): Promise<number> {
  return await new Promise<number>((resolve, reject) => {
    const server = createServer()
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const address = server.address()
      const port = typeof address === 'object' && address !== null ? address.port : 0
      server.close(() => resolve(port))
    })
  })
}

async function freeUdpPort(): Promise<number> {
  return await new Promise<number>((resolve, reject) => {
    const socket = createSocket('udp4')
    socket.once('error', reject)
    socket.bind(0, '127.0.0.1', () => {
      const address = socket.address()
      socket.close(() => resolve(address.port))
    })
  })
}

async function waitUntil(predicate: () => boolean, timeoutMs = 12_000): Promise<void> {
  const started = Date.now()
  while (!predicate()) {
    if (Date.now() - started > timeoutMs) throw new Error('condition was not reached')
    await new Promise<void>((resolve) => setTimeout(resolve, 40))
  }
}

async function requestFromPeer<T>(options: {
  readonly nodeId: string
  readonly pskPath: string
  readonly targetId: string
  readonly targetPort: number
  readonly method: string
  readonly params: unknown
}): Promise<T> {
  const mesh = new MeshTransport({
    nodeId: options.nodeId,
    host: '127.0.0.1',
    port: 0,
    psk: { key: readFileSync(options.pskPath), identity: options.nodeId },
    peers: [{ id: options.targetId, host: '127.0.0.1', port: options.targetPort }],
    requestTimeoutMs: 2000,
  })
  await mesh.start()
  try {
    return await mesh.request<T>(options.targetId, options.method, options.params)
  } finally {
    await mesh.stop()
  }
}

interface TestOwner {
  readonly publicKey: string
  readonly privateKey: ReturnType<typeof generateKeyPairSync>['privateKey']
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

function registration(owner: TestOwner, credentialId: string): OwnerDeviceRegistration {
  return {
    credentialId,
    publicKey: owner.publicKey,
    rpId: RP_ID,
    origin: ORIGIN,
    userVerified: true,
    label: credentialId,
  }
}

function bindProof(
  owner: TestOwner,
  intent: LeadBindingIntent,
  proofId: string,
  now: number,
): OwnerProof {
  const unsigned: OwnerProof = {
    version: 1,
    proofId,
    nonce: `nonce-${proofId}`,
    credentialId: 'owner-1',
    ...leadBindProofBinding(CLUSTER_ID, intent),
    issuedAt: now - 1000,
    expiresAt: now + 60_000,
    userVerified: true,
    signature: '',
  }
  return { ...unsigned, signature: owner.sign(canonicalOwnerProofMessage(unsigned)) }
}

function makeProof(
  owner: TestOwner,
  credentialId: string,
  binding: OwnerProofBinding,
  proofId: string,
  now: number,
): OwnerProof {
  const unsigned: OwnerProof = {
    version: 1,
    proofId,
    nonce: `nonce-${proofId}`,
    credentialId,
    ...binding,
    issuedAt: now - 1000,
    expiresAt: now + 60_000,
    userVerified: true,
    signature: '',
  }
  return { ...unsigned, signature: owner.sign(canonicalOwnerProofMessage(unsigned)) }
}

function fakeWorkerAdapter(): WorkerNodeAdapter {
  return {
    create: async () => ({ sessionId: 'helper-net-1' }),
    prompt: async () => ({ accepted: true, outcome: 'delivered' }),
    stopRun: async () => ({ stopped: true }),
  }
}

class FakeLeadSessionHost implements LeadSessionHost {
  readonly promptCalls: {
    readonly sessionId: string
    readonly text: string
    readonly requestId: string
  }[] = []
  readonly events = [
    { seq: 1, kind: 'user/message', payload: { text: 'hello' } },
    { seq: 2, kind: 'assistant/message', payload: { text: 'from the leader' } },
  ]

  async open() {
    return {
      history: this.events,
      pendingQuestions: [],
      pendingApprovals: [],
    }
  }

  async stream(_sessionId: string, cursor?: number) {
    const from = cursor ?? 0
    const events = this.events.filter((event) => event.seq > from)
    return { events, cursor: events.at(-1)?.seq ?? from }
  }

  async prompt(sessionId: string, text: string, requestId: string) {
    this.promptCalls.push({ sessionId, text, requestId })
    return { delivered: true, requestId }
  }
}

describe('remote-agents Host network composition', () => {
  it('starts real loopback listener/discovery and stops them cleanly', async () => {
    const stateDir = tempDir()
    const pskPath = join(stateDir, 'psk.bin')
    writeFileSync(pskPath, randomBytes(32))
    const port = await freeTcpPort()
    const discoveryPort = await freeUdpPort()
    const runtime = createRemoteAgentsHost({
      stateDir,
      rpId: RP_ID,
      origin: ORIGIN,
      verifier,
      hasOwnerUi: true,
      role: 'voter',
      nodeId: 'n1',
      clusterId: CLUSTER_ID,
      network: {
        host: '127.0.0.1',
        port,
        psk: { keyPath: pskPath },
        discovery: {
          port: discoveryPort,
          targets: ['127.0.0.1'],
          targetPorts: [discoveryPort],
          announceIntervalMs: 200,
        },
      },
    })
    activeRuntimes.push(runtime)
    expect(runtime.networkPort).toBeUndefined()
    await runtime.start()
    expect(runtime.networkPort).toBeUndefined()
    expect(runtime.discoveryListening).toBe(false)
    await runtime.cluster.configureCluster(LOCAL_OWNER_UI, {})
    expect(runtime.networkPort).toBe(port)
    expect(runtime.discoveryListening).toBe(true)
    await runtime.stop()
    expect(runtime.networkPort).toBeUndefined()
    expect(runtime.discoveryListening).toBe(false)
  })

  it('elects a leader over real peer RPC, forwards remote lead session calls and dispatches work to a remote worker', async () => {
    const root = tempDir()
    const pskPath = join(root, 'psk.bin')
    writeFileSync(pskPath, randomBytes(32))
    const [port1, port2, discoveryPort] = await Promise.all([
      freeTcpPort(),
      freeTcpPort(),
      freeUdpPort(),
    ])
    const owner = makeOwner()
    const ownerConfig: OwnerAuthorityConfig = {
      clusterId: CLUSTER_ID,
      rpId: RP_ID,
      origin: ORIGIN,
    }
    const leaderSession = new FakeLeadSessionHost()
    const followerSession = new FakeLeadSessionHost()
    const workspace2 = join(root, 'n2-workspace')
    mkdirSync(workspace2, { recursive: true })
    const baseOptions = (
      nodeId: 'n1' | 'n2',
      stateDir: string,
      network: NonNullable<RemoteAgentsHostOptions['network']>,
      sessionHost: LeadSessionHost,
    ): RemoteAgentsHostOptions => ({
      stateDir,
      rpId: RP_ID,
      origin: ORIGIN,
      verifier,
      hasOwnerUi: true,
      role: 'both',
      nodeId,
      clusterId: CLUSTER_ID,
      voters: ['n1', 'n2'],
      initialWorkers: ['n1', 'n2'],
      network,
      leadSessionHost: sessionHost,
      raft: {
        heartbeatIntervalMs: 50,
        electionTimeoutMs: 200,
        leaseDurationMs: 150,
        handoffDelayMs: 0,
        rpcTimeoutMs: 500,
      },
    })
    const state1 = join(root, 'n1')
    const state2 = join(root, 'n2')
    mkdirSync(state1, { recursive: true })
    mkdirSync(state2, { recursive: true })
    const n1 = createRemoteAgentsHost(
      baseOptions(
        'n1',
        state1,
        {
          host: '127.0.0.1',
          port: port1,
          psk: { keyPath: pskPath },
          peers: [{ id: 'n2', host: '127.0.0.1', port: port2 }],
          requestTimeoutMs: 2500,
          discovery: {
            port: discoveryPort,
            targets: ['127.0.0.1'],
            targetPorts: [discoveryPort],
            announceIntervalMs: 200,
          },
        },
        leaderSession,
      ),
    )
    const n2 = createRemoteAgentsHost({
      ...baseOptions(
        'n2',
        state2,
        {
          host: '127.0.0.1',
          port: port2,
          psk: { keyPath: pskPath },
          peers: [{ id: 'n1', host: '127.0.0.1', port: port1 }],
          requestTimeoutMs: 2500,
        },
        followerSession,
      ),
      workerFactory: (context) => {
        const workerDir = join(state2, 'worker', context.nodeId)
        return new WorkerSupervisor({
          nodeId: context.nodeId,
          statePath: join(workerDir, 'supervisor.json'),
          adapter: fakeWorkerAdapter(),
          events: new NodeEventQueue({
            statePath: join(workerDir, 'events.json'),
            maxEntries: 64,
            maxBytes: 1_000_000,
            reserveBytesPerEvent: 4096,
          }),
          interactions: new InteractionAuthority({
            nodeId: context.nodeId,
            statePath: join(workerDir, 'interactions.json'),
            ownerConfig,
            ownerVerifier: verifier,
          }),
          ownerTrustProvider: context.ownerTrustProvider,
          workspaces: [{ id: 'project', title: 'Project', path: workspace2 }],
          allowedWorkspaceRoots: [workspace2],
          maxConcurrentRuns: 2,
          defaultTimeBudgetMs: 60_000,
          defaultCostBudget: 100_000,
          budgetSweepIntervalMs: 50,
        })
      },
    })
    activeRuntimes.push(n1, n2)
    await n1.start()
    await n2.start()
    await n1.cluster.configureCluster(LOCAL_OWNER_UI, {
      bootstrapOwner: {
        registration: registration(owner, 'owner-1'),
        localConfirmation: true,
      },
    })
    await n2.cluster.configureCluster(LOCAL_OWNER_UI, {})
    expect(n1.networkPort).toBe(port1)
    expect(n2.networkPort).toBe(port2)
    expect(n1.discoveryListening).toBe(true)
    await waitUntil(() => n1.cluster.status().activeLeader)
    await waitUntil(() => {
      const snapshot = n2.leadershipSnapshot()
      return (
        n2.cluster.status().leaderId === 'n1' &&
        snapshot.quorum === true &&
        snapshot.leaderNodeId === 'n1'
      )
    })
    expect(n1.leadershipSnapshot()).toMatchObject({
      activeLeader: true,
      quorum: true,
      leaderNodeId: 'n1',
    })
    expect(n2.leadershipSnapshot()).toMatchObject({
      activeLeader: false,
      quorum: true,
      leaderNodeId: 'n1',
    })
    const followerPlacement = createAutomationPlacement({
      stateDir: join(root, 'follower-placement'),
      getSchedule: () => ({
        create: async () => ({ id: 'unused' }),
        edit: async () => ({}),
        view: async (request) => ({ id: request.id }),
        catalog: async () => [{ id: 'leader-task' }],
      }),
      isActiveLeader: () => n2.leadershipSnapshot().activeLeader,
      getLeadershipSnapshot: () => n2.leadershipSnapshot(),
      warn: () => undefined,
    })
    await followerPlacement.service.setLeaderOnly('leader-task')
    const followerReminder: MessageLike = {
      id: 'm-follower',
      source: { kind: 'schedule' },
      content: [
        {
          type: 'text',
          text: [
            '[SCHEDULE REMINDER]',
            'This is a scheduled message from the user',
            'schedule_id_json: "leader-task"',
            'occurrence_at: 2026-12-30T10:00:00.000Z',
            'reminder_prompt_json: "do the thing"',
          ].join('\n'),
        },
      ],
    }
    const followerDecision = await followerPlacement.onPreStep(
      { messages: [followerReminder] },
      async (): Promise<PreStepDecisionLike> => ({
        kind: 'enter',
        messages: [followerReminder],
      }),
    )
    expect(followerDecision).toEqual({ kind: 'enter', messages: [] })
    expect(followerPlacement.service.suppressionObservations()).toMatchObject([
      {
        taskId: 'leader-task',
        messageId: 'm-follower',
        cause: 'non-leader-active-leader',
        leadership: { activeLeader: false, quorum: true, leaderNodeId: 'n1' },
      },
    ])
    const invitation = n1.cluster.createPairingInvitation(LOCAL_OWNER_UI)
    await n2.joinPairingInvitation(invitation, LOCAL_OWNER_UI)
    await n2.joinPairingInvitation(invitation, LOCAL_OWNER_UI)
    const pending = n1.cluster
      .pendingPairings(LOCAL_OWNER_UI)
      .find((item) => item.invitationId === invitation.id)
    expect(pending?.joinerNodeId).toBe('n2')
    if (pending === undefined) return
    expect(n2.cluster.pendingJoinCode(invitation.id)).toBe(pending.code)
    expect(n2.cluster.hasPendingJoin(invitation.id)).toBe(true)
    n1.cluster.confirmPairingOnTrusted(LOCAL_OWNER_UI, invitation.id, pending.code)
    await n2.confirmPairingJoin(invitation.id, pending.code, 'n1', LOCAL_OWNER_UI)
    const paired = await n2.finishPairingJoin('n1', invitation.id)
    expect(paired.nodeId).toBe('n1')
    expect(n2.cluster.trustedNodes(LOCAL_OWNER_UI).some((node) => node.nodeId === 'n1')).toBe(true)
    expect(n1.cluster.trustedNodes(LOCAL_OWNER_UI).some((node) => node.nodeId === 'n2')).toBe(true)
    await expect(
      requestFromPeer({
        nodeId: 'n2',
        pskPath,
        targetId: 'n1',
        targetPort: port1,
        method: RAFT_REQUEST_VOTE_METHOD,
        params: { term: 99, candidateId: 'n1', lastLogIndex: 0, lastLogTerm: 0 },
      }),
    ).rejects.toMatchObject({ code: 'forbidden' })
    await expect(
      requestFromPeer({
        nodeId: 'n2',
        pskPath,
        targetId: 'n1',
        targetPort: port1,
        method: RAFT_APPEND_ENTRIES_METHOD,
        params: {
          term: 99,
          leaderId: 'n1',
          prevLogIndex: 0,
          prevLogTerm: 0,
          entries: [],
          leaderCommit: 0,
        },
      }),
    ).rejects.toMatchObject({ code: 'forbidden' })
    const leaderLease = n1.lead.leaseStatus()
    expect(leaderLease.active).toBe(true)
    const intent: LeadBindingIntent = {
      nodeId: 'n1',
      sessionId: 'lead-session-net',
      term: leaderLease.term,
      epoch: leaderLease.epoch ?? 1,
    }
    const proof = bindProof(owner, intent, 'bind-net-1', Date.now())
    await n1.lead.bindLead(LOCAL_OWNER_UI, { sessionId: intent.sessionId, proof })
    await waitUntil(() => n2.lead.boardState().leadBinding?.sessionId === intent.sessionId)

    const opened = await n2.lead.open(LOCAL_OWNER_UI)
    expect(opened).toMatchObject({
      leaderNodeId: 'n1',
      sessionId: intent.sessionId,
      history: leaderSession.events,
    })
    await expect(n2.lead.stream(LOCAL_OWNER_UI, 1)).resolves.toMatchObject({
      leaderNodeId: 'n1',
      sessionId: intent.sessionId,
      events: [leaderSession.events[1]],
      cursor: 2,
    })
    await expect(
      n2.lead.prompt(LOCAL_OWNER_UI, 'continue remotely', 'remote-prompt-1'),
    ).resolves.toMatchObject({
      leaderNodeId: 'n1',
      sessionId: intent.sessionId,
      requestId: 'remote-prompt-1',
      delivered: true,
    })
    expect(leaderSession.promptCalls).toEqual([
      { sessionId: intent.sessionId, text: 'continue remotely', requestId: 'remote-prompt-1' },
    ])
    expect(followerSession.promptCalls).toEqual([])

    const placements = await n1.workers.list()
    expect(placements.find((worker) => worker.nodeId === 'n2')).toMatchObject({
      nodeId: 'n2',
      online: true,
      maxConcurrentRuns: 2,
    })
    const remoteWorker = n1.workers.get('n2')
    expect(remoteWorker).toBeDefined()
    const admitted = await remoteWorker?.admit({
      taskId: 'task-net-1',
      attemptId: 'attempt-net-1',
      leaderNodeId: 'n1',
      term: leaderLease.term,
      epoch: leaderLease.epoch ?? 1,
      workspaceId: 'project',
      prompt: 'run on the other PC',
    })
    expect(admitted).toMatchObject({
      accepted: true,
      attempt: {
        taskId: 'task-net-1',
        attemptId: 'attempt-net-1',
        nodeId: 'n2',
        sessionId: 'helper-net-1',
        status: 'running',
      },
    })
    await n1.stop()
    await n2.stop()
    expect(n1.networkPort).toBeUndefined()
    expect(n1.discoveryListening).toBe(false)
    expect(n2.networkPort).toBeUndefined()
  })

  it('revokes a remote worker node and stops its local worker on replicated revocation', async () => {
    const root = tempDir()
    const pskPath = join(root, 'psk.bin')
    writeFileSync(pskPath, randomBytes(32))
    const [port1, port2] = await Promise.all([freeTcpPort(), freeTcpPort()])
    const owner = makeOwner()
    const state1 = join(root, 'n1')
    const state2 = join(root, 'n2')
    const workspace2 = join(root, 'n2-workspace')
    mkdirSync(state1, { recursive: true })
    mkdirSync(state2, { recursive: true })
    mkdirSync(workspace2, { recursive: true })
    let worker: WorkerSupervisor | undefined
    const n1 = createRemoteAgentsHost({
      stateDir: state1,
      rpId: RP_ID,
      origin: ORIGIN,
      verifier,
      hasOwnerUi: true,
      role: 'voter',
      nodeId: 'n1',
      clusterId: CLUSTER_ID,
      voters: ['n1'],
      initialWorkers: ['n2'],
      network: {
        host: '127.0.0.1',
        port: port1,
        psk: { keyPath: pskPath },
        peers: [{ id: 'n2', host: '127.0.0.1', port: port2 }],
        requestTimeoutMs: 2500,
      },
      raft: {
        heartbeatIntervalMs: 50,
        electionTimeoutMs: 200,
        leaseDurationMs: 150,
        handoffDelayMs: 0,
        rpcTimeoutMs: 500,
      },
    })
    const n2 = createRemoteAgentsHost({
      stateDir: state2,
      rpId: RP_ID,
      origin: ORIGIN,
      verifier,
      hasOwnerUi: false,
      role: 'worker',
      nodeId: 'n2',
      clusterId: CLUSTER_ID,
      voters: ['n1'],
      initialWorkers: ['n2'],
      network: {
        host: '127.0.0.1',
        port: port2,
        psk: { keyPath: pskPath },
        peers: [{ id: 'n1', host: '127.0.0.1', port: port1 }],
        requestTimeoutMs: 2500,
      },
      raft: {
        heartbeatIntervalMs: 50,
        electionTimeoutMs: 200,
        leaseDurationMs: 150,
        handoffDelayMs: 0,
        rpcTimeoutMs: 500,
      },
      peerCheckIntervalMs: 50,
      workerFactory: (context) => {
        const workerDir = join(state2, 'worker', context.nodeId)
        worker = new WorkerSupervisor({
          nodeId: context.nodeId,
          statePath: join(workerDir, 'supervisor.json'),
          adapter: fakeWorkerAdapter(),
          events: new NodeEventQueue({
            statePath: join(workerDir, 'events.json'),
            maxEntries: 64,
            maxBytes: 1_000_000,
            reserveBytesPerEvent: 4096,
          }),
          interactions: new InteractionAuthority({
            nodeId: context.nodeId,
            statePath: join(workerDir, 'interactions.json'),
            ownerConfig: { clusterId: CLUSTER_ID, rpId: RP_ID, origin: ORIGIN },
            ownerVerifier: verifier,
          }),
          ownerTrustProvider: context.ownerTrustProvider,
          workspaces: [{ id: 'project', title: 'Project', path: workspace2 }],
          allowedWorkspaceRoots: [workspace2],
          maxConcurrentRuns: 2,
          defaultTimeBudgetMs: 60_000,
          defaultCostBudget: 100_000,
          budgetSweepIntervalMs: 50,
        })
        return worker
      },
    })
    activeRuntimes.push(n1, n2)
    await n1.start()
    await n2.start()
    await n1.cluster.configureCluster(LOCAL_OWNER_UI, {
      bootstrapOwner: {
        registration: registration(owner, 'owner-1'),
        localConfirmation: true,
      },
    })
    await n2.cluster.configureCluster(LOCAL_OWNER_UI, {})
    await waitUntil(() => n1.cluster.status().activeLeader)
    await waitUntil(() => n2.cluster.status().leaderId === 'n1')
    await waitUntil(() => n2.cluster.status().ownerConfigured)
    const listed = await n2.workers.list()
    expect(listed.find((item) => item.nodeId === 'n2')).toMatchObject({
      nodeId: 'n2',
      online: true,
    })
    expect(worker?.status().online).toBe(true)
    await expect(
      requestFromPeer({
        nodeId: 'n2',
        pskPath,
        targetId: 'n1',
        targetPort: port1,
        method: RAFT_APPEND_ENTRIES_METHOD,
        params: {
          term: 1,
          leaderId: 'n2',
          prevLogIndex: 0,
          prevLogTerm: 0,
          entries: [],
          leaderCommit: 0,
        },
      }),
    ).rejects.toMatchObject({ code: 'forbidden' })
    const revokeProof = makeProof(
      owner,
      'owner-1',
      nodeRevokeProofBinding(CLUSTER_ID, 'n2'),
      'revoke-worker-n2',
      Date.now(),
    )
    await n1.cluster.revokeNode(LOCAL_OWNER_UI, 'n2', revokeProof)
    await waitUntil(() => worker?.status().revoked === true)
    const afterRevoke = await n2.workers.list()
    expect(afterRevoke.find((item) => item.nodeId === 'n2')).toBeUndefined()
    expect(worker?.status()).toMatchObject({ revoked: true, online: false })
    await expect(
      n2.workers.get('n2')?.admit({
        taskId: 'post-revoke',
        attemptId: 'post-revoke',
        leaderNodeId: 'n1',
        term: 1,
        epoch: 1,
        workspaceId: 'project',
        prompt: 'should not run',
      }) ?? Promise.reject(new Error('worker-unavailable')),
    ).rejects.toThrow(/worker-unavailable/)
    await n1.stop()
    await n2.stop()
  })
})
