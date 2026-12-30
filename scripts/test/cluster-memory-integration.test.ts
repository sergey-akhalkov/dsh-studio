import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  type ActiveQuorumLeader,
  DEFAULT_CAPABILITY_DEFINITIONS,
  MEMORY_WRITER_CAPABILITY,
  TELEGRAM_HUB_CAPABILITY,
} from '../../packages/mesh-core/src/capability-failover.ts'
import {
  type ActivationRuntime,
  buildGeneration,
  type ExpectedComposition,
  FollowerMirror,
  type GatewayHttpResponse,
  type GatewayOwnership,
  GENERATION_MANIFEST_FILE,
  type GenerationBuild,
  GenerationPublisher,
  type HindsightActivationOptions,
  HindsightActivationService,
  type HindsightDocumentMergeApi,
  type HindsightWebhookApi,
  type HindsightWebhookInput,
  listGenerationCommits,
  MemoryGateway,
  type OperationHistoryArtifact,
  OperationHistoryStore,
  readGenerationAtCommit,
  sanitizeTransferBackup,
  unpackArchive,
  WEBHOOK_DELIVERY_RECORD_KEY,
  type WebhookCredentialRecord,
  type WebhookCredentialStoreLike,
  WebhookDeliverySidecar,
} from '../../packages/plugin-hindsight/lib/index.js'
import { createHindsightSettingsStore } from '../../packages/plugin-hindsight/src/client/store.ts'
import {
  makeWorkflowHarness,
  VALID_SETTINGS,
} from '../../packages/plugin-hindsight/test/settings-harness.ts'
import { createWorkflowClientApi } from '../../packages/plugin-hindsight/test/workflow-client-api.ts'
import {
  type ClusterPluginHostStatus,
  ClusterPluginService,
  type ClusterPluginServiceHost,
} from '../../packages/plugin-remote-agents/src/host/plugin-service.ts'
import {
  type HubCapabilityExchange,
  HubCapabilityManager,
} from '../../packages/plugin-telegram/src/host/mesh/capability.ts'
import {
  EmergencyJournal,
  OverlayHubStateMachine,
} from '../../packages/plugin-telegram/src/host/mesh/emergency-journal.ts'
import {
  EventRecoveryReplicator,
  type EventRecoverySnapshot,
  EventRecoveryStore,
} from '../../packages/plugin-telegram/src/host/mesh/event-recovery.ts'
import {
  Hub,
  type HubLeadership,
  type HubPeers,
  type HubProposer,
  type HubTelegram,
} from '../../packages/plugin-telegram/src/host/mesh/hub.ts'
import {
  applyHubCommand,
  HubStateMachine,
} from '../../packages/plugin-telegram/src/host/mesh/model.ts'
import {
  type ConnectorEvent,
  type ConnectorStatus,
  emptyHubState,
  type HubCommand,
  type HubState,
  type InteractionReport,
  interactionKey,
  type MeshSessionRow,
  topicKey,
} from '../../packages/plugin-telegram/src/host/mesh/protocol.ts'
import type {
  InlineKeyboard,
  TelegramFileUpload,
  TelegramMessage,
  TelegramUpdate,
} from '../../packages/plugin-telegram/src/host/telegram-client.ts'

const cleanups: (() => void)[] = []

afterEach(() => {
  for (const cleanup of cleanups.splice(0).reverse()) cleanup()
})

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-cluster-memory-integration-'))
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

function must<T>(value: T | null | undefined, label: string): T {
  if (value === undefined || value === null) throw new Error(`missing ${label}`)
  return value
}

async function delay(ms: number): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, ms))
}

async function waitFor(condition: () => boolean, timeoutMs = 4000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (!condition()) {
    if (Date.now() > deadline) throw new Error('waitFor timed out')
    await delay(10)
  }
}

function fakeClock(startWall = 10_000) {
  let mono = 0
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

interface ServiceNode {
  readonly id: string
  readonly service: ClusterPluginService
  readonly handlers: Map<string, (params: unknown, from: string) => unknown | Promise<unknown>>
  status: ClusterPluginHostStatus
  leader: { nodeId: string; term: number; epoch: number } | null
  now: () => number
  lastSeen: number | undefined
  readonly offline: Set<string>
}

function hostStatus(input: {
  nodeId: string
  voters: readonly string[]
  role?: string
  jointWith?: readonly string[]
}): ClusterPluginHostStatus {
  return {
    configured: true,
    running: true,
    nodeId: input.nodeId,
    clusterId: 'home',
    role: input.role ?? 'voter',
    leaderId: null,
    activeLeader: false,
    term: 1,
    commitIndex: 1,
    quorum: Math.floor(input.voters.length / 2) + 1,
    voters: [...input.voters],
    workers: [],
    ...(input.jointWith === undefined ? {} : { jointWith: [...input.jointWith] }),
    lease: null,
  }
}

function makeServiceNode(input: {
  nodeId: string
  voters: readonly string[]
  role?: string
  jointWith?: readonly string[]
  network?: Map<string, ServiceNode>
  offline?: Set<string>
  leader?: { nodeId: string; term: number; epoch: number } | null
  now?: () => number
  lastSeen?: number
}): ServiceNode {
  const handlers = new Map<string, (params: unknown, from: string) => unknown | Promise<unknown>>()
  const offline = input.offline ?? new Set<string>()
  let node: ServiceNode | undefined
  const host: ClusterPluginServiceHost = {
    status: () => {
      if (node === undefined) throw new Error('service node is not initialized')
      return node.status
    },
    authorizePeer: () => undefined,
    async requestPeer<T>(target: string, method: string, params: unknown): Promise<T> {
      if (node === undefined) throw new Error('service node is not initialized')
      if (offline.has(node.id) || offline.has(target)) throw new Error('peer offline')
      const handler = input.network?.get(target)?.handlers.get(method)
      if (handler === undefined) throw new Error('peer method unavailable')
      return (await handler(params, node.id)) as T
    },
    registerInbound: (method, handler) => {
      handlers.set(method, handler)
      return () => {
        if (handlers.get(method) === handler) handlers.delete(method)
      }
    },
    activeLeaderObservation: () => node?.leader ?? null,
    capabilityLastSeen: () => node?.lastSeen,
    saveCapabilityLastSeen: (wall) => {
      if (node !== undefined) node.lastSeen = wall
    },
    now: () => node?.now() ?? 0,
  }
  const service = new ClusterPluginService({ host, pollIntervalMs: 0 })
  node = {
    id: input.nodeId,
    service,
    handlers,
    status: hostStatus(input),
    leader: input.leader ?? null,
    now: input.now ?? (() => 10_000),
    lastSeen: input.lastSeen,
    offline,
  }
  input.network?.set(node.id, node)
  return node
}

function encodeResponse(status: number, body: unknown): GatewayHttpResponse {
  return {
    status,
    headers: { 'content-type': 'application/json' },
    body: new TextEncoder().encode(JSON.stringify(body)),
  }
}

describe('cluster capability failover and gateway fencing', () => {
  it('applies failover snapshots to ClusterPluginService owners and currentWriter across voter counts', () => {
    const singleClock = fakeClock()
    const single = makeServiceNode({ nodeId: 'n1', voters: ['n1'], now: singleClock.nowWall })
    const singleCtrl = single.service.createCapabilityFailover({
      timeoutMs: 1000,
      startupMono: 0,
      nowMono: singleClock.nowMono,
    })
    singleCtrl.setDurableReady(MEMORY_WRITER_CAPABILITY, true)
    singleCtrl.setDurableReady(TELEGRAM_HUB_CAPABILITY, true)
    single.service.applyCapabilityFailover(singleCtrl.evaluate())
    expect(single.service.currentWriter(MEMORY_WRITER_CAPABILITY)).toBe('n1')
    expect(single.service.currentWriter(TELEGRAM_HUB_CAPABILITY)).toBe('n1')
    expect(single.service.status().owners[MEMORY_WRITER_CAPABILITY]).toMatchObject({
      capability: MEMORY_WRITER_CAPABILITY,
      ownerNodeId: 'n1',
      mode: 'normal',
    })
    expect(single.service.status().owners[TELEGRAM_HUB_CAPABILITY]).toMatchObject({
      capability: TELEGRAM_HUB_CAPABILITY,
      ownerNodeId: 'n1',
      mode: 'normal',
    })

    const memoryDefinition = must(
      DEFAULT_CAPABILITY_DEFINITIONS.find(
        (definition) => definition.capability === MEMORY_WRITER_CAPABILITY,
      ),
      'memory capability definition',
    )
    expect([1, 2, 3, 5].map((count) => memoryDefinition.allowsEmergency(count))).toEqual([
      false,
      true,
      false,
      false,
    ])
    const telegramDefinition = must(
      DEFAULT_CAPABILITY_DEFINITIONS.find(
        (definition) => definition.capability === TELEGRAM_HUB_CAPABILITY,
      ),
      'telegram capability definition',
    )
    expect([1, 2, 3, 5].map((count) => telegramDefinition.allowsEmergency(count))).toEqual([
      true,
      true,
      true,
      true,
    ])

    const ownerClock = fakeClock()
    const owner = makeServiceNode({
      nodeId: 'n1',
      voters: ['n1', 'n2'],
      leader: { nodeId: 'n1', term: 2, epoch: 1 },
      now: ownerClock.nowWall,
    })
    const ownerCtrl = owner.service.createCapabilityFailover({
      timeoutMs: 1000,
      startupMono: 0,
      nowMono: ownerClock.nowMono,
    })
    ownerCtrl.setDurableReady(MEMORY_WRITER_CAPABILITY, true)
    ownerCtrl.setDurableReady(TELEGRAM_HUB_CAPABILITY, true)
    ownerCtrl.observeActiveLeader({ nodeId: 'n1', term: 2, epoch: 1 })
    expect(ownerCtrl.evaluate().capabilities[MEMORY_WRITER_CAPABILITY]).toMatchObject({
      mode: 'raft-leader',
      ownerNodeId: 'n1',
      localIsOwner: true,
      servingAllowed: true,
    })
    owner.service.applyCapabilityFailover(ownerCtrl.evaluate())
    expect(owner.service.currentWriter(MEMORY_WRITER_CAPABILITY)).toBe('n1')
    expect(owner.service.status().owners[MEMORY_WRITER_CAPABILITY]?.mode).toBe('normal')

    // Follower loss: the owner stops control authority immediately and waits the full timeout.
    owner.leader = null
    ownerClock.advance(400)
    ownerCtrl.observeActiveLeader(null)
    const lost = ownerCtrl.evaluate()
    expect(lost.capabilities[MEMORY_WRITER_CAPABILITY]).toMatchObject({
      mode: 'none',
      reason: 'quorum-absent',
      servingAllowed: false,
    })
    owner.service.applyCapabilityFailover(lost)
    expect(owner.service.currentWriter(MEMORY_WRITER_CAPABILITY)).toBeNull()
    expect(owner.service.status().owners[MEMORY_WRITER_CAPABILITY]).toMatchObject({
      ownerNodeId: null,
      mode: 'none',
    })
    ownerClock.advance(999)
    expect(ownerCtrl.evaluate().capabilities[MEMORY_WRITER_CAPABILITY]?.servingAllowed).toBe(false)
    ownerClock.advance(1)
    const ownerEmergency = ownerCtrl.evaluate()
    expect(ownerEmergency.capabilities[MEMORY_WRITER_CAPABILITY]).toMatchObject({
      mode: 'emergency',
      ownerNodeId: 'n1',
      localIsOwner: true,
      servingAllowed: true,
      emergency: true,
    })
    owner.service.applyCapabilityFailover(ownerEmergency)
    expect(owner.service.currentWriter(MEMORY_WRITER_CAPABILITY)).toBe('n1')
    expect(owner.service.status().owners[MEMORY_WRITER_CAPABILITY]).toMatchObject({
      ownerNodeId: 'n1',
      mode: 'emergency',
    })

    // Two-voter follower follows the Raft leader and self-selects after leader loss.
    const followerClock = fakeClock()
    const follower = makeServiceNode({
      nodeId: 'n2',
      voters: ['n1', 'n2'],
      leader: { nodeId: 'n1', term: 2, epoch: 1 },
      now: followerClock.nowWall,
    })
    const followerCtrl = follower.service.createCapabilityFailover({
      timeoutMs: 1000,
      startupMono: 0,
      nowMono: followerClock.nowMono,
    })
    followerCtrl.setDurableReady(MEMORY_WRITER_CAPABILITY, true)
    followerCtrl.setDurableReady(TELEGRAM_HUB_CAPABILITY, true)
    followerCtrl.observeActiveLeader({ nodeId: 'n1', term: 2, epoch: 1 })
    const followed = followerCtrl.evaluate()
    expect(followed.capabilities[MEMORY_WRITER_CAPABILITY]).toMatchObject({
      mode: 'raft-leader',
      ownerNodeId: 'n1',
      localIsOwner: false,
      servingAllowed: false,
    })
    follower.service.applyCapabilityFailover(followed)
    expect(follower.service.currentWriter(MEMORY_WRITER_CAPABILITY)).toBe('n1')
    expect(follower.service.status().owners[MEMORY_WRITER_CAPABILITY]).toMatchObject({
      ownerNodeId: 'n1',
      mode: 'normal',
    })
    follower.leader = null
    followerCtrl.observeActiveLeader(null)
    followerClock.advance(1000)
    const selfSelected = followerCtrl.evaluate()
    expect(selfSelected.capabilities[MEMORY_WRITER_CAPABILITY]).toMatchObject({
      mode: 'emergency',
      ownerNodeId: 'n2',
      localIsOwner: true,
      servingAllowed: true,
    })
    expect(selfSelected.capabilities[TELEGRAM_HUB_CAPABILITY]).toMatchObject({
      mode: 'emergency',
      ownerNodeId: 'n2',
      servingAllowed: true,
    })
    follower.service.applyCapabilityFailover(selfSelected)
    expect(follower.service.currentWriter(MEMORY_WRITER_CAPABILITY)).toBe('n2')
    expect(follower.service.currentWriter(TELEGRAM_HUB_CAPABILITY)).toBe('n2')

    // Three voters: Telegram Hub single remaining voter activates emergency, memory stays strict majority.
    const threeClock = fakeClock()
    const three = makeServiceNode({
      nodeId: 'n3',
      voters: ['n1', 'n2', 'n3'],
      now: threeClock.nowWall,
    })
    const threeCtrl = three.service.createCapabilityFailover({
      timeoutMs: 1000,
      startupMono: 0,
      nowMono: threeClock.nowMono,
    })
    threeCtrl.setDurableReady(MEMORY_WRITER_CAPABILITY, true)
    threeCtrl.setDurableReady(TELEGRAM_HUB_CAPABILITY, true)
    threeClock.advance(1000)
    const threeSnapshot = threeCtrl.evaluate()
    expect(threeSnapshot.capabilities[MEMORY_WRITER_CAPABILITY]).toMatchObject({
      mode: 'none',
      reason: 'emergency-disabled',
      servingAllowed: false,
    })
    expect(threeSnapshot.capabilities[TELEGRAM_HUB_CAPABILITY]).toMatchObject({
      mode: 'emergency',
      ownerNodeId: 'n3',
      localIsOwner: true,
      servingAllowed: true,
      emergency: true,
    })
    three.service.applyCapabilityFailover(threeSnapshot)
    expect(three.service.currentWriter(MEMORY_WRITER_CAPABILITY)).toBeNull()
    expect(three.service.currentWriter(TELEGRAM_HUB_CAPABILITY)).toBe('n3')
    expect(three.service.status().owners[MEMORY_WRITER_CAPABILITY]).toMatchObject({
      ownerNodeId: null,
      mode: 'none',
    })
    expect(three.service.status().owners[TELEGRAM_HUB_CAPABILITY]).toMatchObject({
      ownerNodeId: 'n3',
      mode: 'emergency',
    })
  })

  it('keeps the quorum-absence timer running through peer contact and selects one priority Hub owner', async () => {
    const network = new Map<string, ServiceNode>()
    const offline = new Set(['n3', 'n4', 'n5'])
    const voters = ['n1', 'n2', 'n3', 'n4', 'n5']
    const n1 = makeServiceNode({ nodeId: 'n1', voters, network, offline, now: Date.now })
    const n2 = makeServiceNode({ nodeId: 'n2', voters, network, offline, now: Date.now })
    n1.service.startLiveCapabilityFailover({ intervalMs: 0, timeoutMs: 30 })
    n2.service.startLiveCapabilityFailover({ intervalMs: 0, timeoutMs: 30 })
    cleanups.push(() => n1.service.stopLiveCapabilityFailover())
    cleanups.push(() => n2.service.stopLiveCapabilityFailover())
    for (const node of [n1, n2]) {
      node.service.setCapabilityDurableReady(MEMORY_WRITER_CAPABILITY, true)
      node.service.setCapabilityDurableReady(TELEGRAM_HUB_CAPABILITY, true)
    }
    await n1.service.refreshCapabilityFailover()
    await n2.service.refreshCapabilityFailover()
    expect(n1.service.currentWriter(TELEGRAM_HUB_CAPABILITY)).toBeNull()
    expect(n1.service.status().owners[TELEGRAM_HUB_CAPABILITY]?.mode).toBe('none')

    await delay(18)
    // Authenticated peer contact forms a connected minority but never resets the absence timer.
    await n1.service.refreshCapabilityFailover()
    await n2.service.refreshCapabilityFailover()
    expect(n1.service.currentWriter(TELEGRAM_HUB_CAPABILITY)).toBeNull()
    expect(n1.service.capabilityFailoverSnapshot()?.reachableVoters).toEqual(['n1', 'n2'])
    expect(n2.service.capabilityFailoverSnapshot()?.reachableVoters).toEqual(['n1', 'n2'])

    await delay(18)
    await n1.service.refreshCapabilityFailover()
    await n2.service.refreshCapabilityFailover()
    const n1Snapshot = must(n1.service.capabilityFailoverSnapshot(), 'n1 failover snapshot')
    const n2Snapshot = must(n2.service.capabilityFailoverSnapshot(), 'n2 failover snapshot')
    expect(n1Snapshot.absence.expired).toBe(true)
    expect(n2Snapshot.absence.expired).toBe(true)
    expect(n1Snapshot.capabilities[TELEGRAM_HUB_CAPABILITY]).toMatchObject({
      mode: 'emergency',
      ownerNodeId: 'n1',
      localIsOwner: true,
      servingAllowed: true,
      candidates: ['n1', 'n2'],
    })
    expect(n2Snapshot.capabilities[TELEGRAM_HUB_CAPABILITY]).toMatchObject({
      mode: 'emergency',
      ownerNodeId: 'n1',
      localIsOwner: false,
      servingAllowed: false,
      candidates: ['n1', 'n2'],
    })
    expect(n1Snapshot.capabilities[MEMORY_WRITER_CAPABILITY]).toMatchObject({
      mode: 'none',
      reason: 'emergency-disabled',
      servingAllowed: false,
    })
    expect(n1Snapshot.partition).toMatchObject({
      partitioned: true,
      possibleConcurrentOwners: true,
      unreachableVoters: ['n3', 'n4', 'n5'],
    })
    expect(n1.service.currentWriter(TELEGRAM_HUB_CAPABILITY)).toBe('n1')
    expect(n2.service.currentWriter(TELEGRAM_HUB_CAPABILITY)).toBe('n1')
    expect(n1.service.currentWriter(MEMORY_WRITER_CAPABILITY)).toBeNull()
    expect(n1.service.status().owners[TELEGRAM_HUB_CAPABILITY]).toMatchObject({
      ownerNodeId: 'n1',
      mode: 'emergency',
    })
    expect(n2.service.status().owners[TELEGRAM_HUB_CAPABILITY]).toMatchObject({
      ownerNodeId: 'n1',
      mode: 'emergency',
    })
  })

  it('blocks returning nodes until checks, yields to newer owners and reapplies membership policies', () => {
    const returningClock = fakeClock(10_000)
    const returning = makeServiceNode({
      nodeId: 'n1',
      voters: ['n1', 'n2'],
      now: returningClock.nowWall,
      lastSeen: 0,
    })
    const returningCtrl = returning.service.createCapabilityFailover({
      timeoutMs: 1000,
      startupMono: 0,
      startupWall: returningClock.nowWall(),
      lastSeenWall: 0,
      nowMono: returningClock.nowMono,
    })
    returningCtrl.setDurableReady(MEMORY_WRITER_CAPABILITY, true)
    returningCtrl.setDurableReady(TELEGRAM_HUB_CAPABILITY, true)
    const blocked = returningCtrl.evaluate()
    expect(blocked.returning).toMatchObject({ required: true, checked: false, absentMs: 10_000 })
    expect(blocked.capabilities[MEMORY_WRITER_CAPABILITY]).toMatchObject({
      mode: 'none',
      servingAllowed: false,
      reason: 'returning-check-required',
    })
    returning.service.applyCapabilityFailover(blocked)
    expect(returning.service.currentWriter(MEMORY_WRITER_CAPABILITY)).toBeNull()

    returningCtrl.completeReturnCheck({
      owners: {
        [MEMORY_WRITER_CAPABILITY]: { ownerNodeId: 'n2', generation: 7 },
        [TELEGRAM_HUB_CAPABILITY]: { ownerNodeId: 'n2', generation: 3 },
      },
    })
    const yielded = returningCtrl.evaluate()
    expect(yielded.capabilities[MEMORY_WRITER_CAPABILITY]).toMatchObject({
      mode: 'none',
      ownerNodeId: 'n2',
      localIsOwner: false,
      servingAllowed: false,
      reason: 'yielded-to-current-owner',
    })
    expect(yielded.capabilities[TELEGRAM_HUB_CAPABILITY]).toMatchObject({
      servingAllowed: false,
      reason: 'yielded-to-current-owner',
    })
    returning.service.applyCapabilityFailover(yielded)
    expect(returning.service.currentWriter(MEMORY_WRITER_CAPABILITY)).toBe('n2')
    expect(returning.service.status().owners[MEMORY_WRITER_CAPABILITY]).toMatchObject({
      ownerNodeId: 'n2',
      mode: 'none',
    })
    returningCtrl.completeReconciliation()
    returning.leader = { nodeId: 'n1', term: 3, epoch: 1 }
    returningCtrl.observeActiveLeader({ nodeId: 'n1', term: 3, epoch: 1 })
    const resumed = returningCtrl.evaluate()
    expect(resumed.capabilities[MEMORY_WRITER_CAPABILITY]).toMatchObject({
      mode: 'raft-leader',
      ownerNodeId: 'n1',
      localIsOwner: true,
      servingAllowed: true,
    })
    returning.service.applyCapabilityFailover(resumed)
    expect(returning.service.currentWriter(MEMORY_WRITER_CAPABILITY)).toBe('n1')
    expect(returning.service.status().owners[MEMORY_WRITER_CAPABILITY]).toMatchObject({
      ownerNodeId: 'n1',
      mode: 'normal',
    })

    const shortClock = fakeClock(500)
    const short = makeServiceNode({
      nodeId: 'n1',
      voters: ['n1', 'n2'],
      leader: { nodeId: 'n2', term: 2, epoch: 1 },
      now: shortClock.nowWall,
      lastSeen: 0,
    })
    const shortCtrl = short.service.createCapabilityFailover({
      timeoutMs: 1000,
      startupMono: 0,
      startupWall: 500,
      lastSeenWall: 0,
      nowMono: shortClock.nowMono,
    })
    shortCtrl.observeActiveLeader({ nodeId: 'n2', term: 2, epoch: 1 })
    const shortSnapshot = shortCtrl.evaluate()
    expect(shortSnapshot.returning).toMatchObject({ required: false, absentMs: 500 })
    expect(shortSnapshot.capabilities[MEMORY_WRITER_CAPABILITY]).toMatchObject({
      mode: 'raft-leader',
      ownerNodeId: 'n2',
      servingAllowed: false,
    })

    const memberClock = fakeClock()
    const member = makeServiceNode({ nodeId: 'n1', voters: ['n1'], now: memberClock.nowWall })
    const memberCtrl = member.service.createCapabilityFailover({
      timeoutMs: 1000,
      startupMono: 0,
      nowMono: memberClock.nowMono,
    })
    memberCtrl.setDurableReady(MEMORY_WRITER_CAPABILITY, true)
    memberCtrl.setDurableReady(TELEGRAM_HUB_CAPABILITY, true)
    expect(memberCtrl.evaluate().capabilities[MEMORY_WRITER_CAPABILITY]).toMatchObject({
      mode: 'direct',
      ownerNodeId: 'n1',
    })
    memberCtrl.updateMembership({ voters: ['n1', 'n2'] })
    expect(memberCtrl.evaluate().capabilities[MEMORY_WRITER_CAPABILITY]).toMatchObject({
      mode: 'none',
      reason: 'quorum-absent',
    })
    memberClock.advance(1000)
    expect(memberCtrl.evaluate().capabilities[MEMORY_WRITER_CAPABILITY]).toMatchObject({
      mode: 'emergency',
      ownerNodeId: 'n1',
    })
    memberCtrl.updateMembership({ voters: ['n1', 'n2', 'n3'] })
    const three = memberCtrl.evaluate()
    expect(three.capabilities[MEMORY_WRITER_CAPABILITY]).toMatchObject({
      mode: 'none',
      reason: 'emergency-disabled',
    })
    expect(three.capabilities[TELEGRAM_HUB_CAPABILITY]).toMatchObject({
      mode: 'emergency',
      ownerNodeId: 'n1',
    })
    memberCtrl.updateMembership({ voters: ['n1', 'n2'] })
    expect(memberCtrl.evaluate().capabilities[MEMORY_WRITER_CAPABILITY]).toMatchObject({
      mode: 'emergency',
      ownerNodeId: 'n1',
    })
    memberCtrl.observeActiveLeader({ nodeId: 'n2', term: 3, epoch: 1 })
    member.service.applyCapabilityFailover(memberCtrl.evaluate())
    expect(member.service.currentWriter(MEMORY_WRITER_CAPABILITY)).toBe('n2')
    expect(member.service.status().owners[MEMORY_WRITER_CAPABILITY]).toMatchObject({
      ownerNodeId: 'n2',
      mode: 'normal',
    })

    const jointClock = fakeClock()
    const joint = makeServiceNode({
      nodeId: 'n1',
      voters: ['n1', 'n2'],
      jointWith: ['n3'],
      now: jointClock.nowWall,
    })
    const jointCtrl = joint.service.createCapabilityFailover({
      timeoutMs: 1000,
      startupMono: 0,
      nowMono: jointClock.nowMono,
    })
    jointCtrl.setDurableReady(MEMORY_WRITER_CAPABILITY, true)
    jointCtrl.setDurableReady(TELEGRAM_HUB_CAPABILITY, true)
    jointClock.advance(1000)
    const jointSnapshot = jointCtrl.evaluate()
    expect(jointSnapshot.voterCount).toBe(3)
    expect(jointSnapshot.capabilities[MEMORY_WRITER_CAPABILITY]).toMatchObject({
      mode: 'none',
      reason: 'emergency-disabled',
    })
    expect(jointSnapshot.capabilities[TELEGRAM_HUB_CAPABILITY]).toMatchObject({
      mode: 'emergency',
      ownerNodeId: 'n1',
    })

    const workerClock = fakeClock()
    const worker = makeServiceNode({
      nodeId: 'w1',
      voters: ['n1', 'n2'],
      role: 'worker',
      now: workerClock.nowWall,
    })
    const workerCtrl = worker.service.createCapabilityFailover({
      timeoutMs: 1000,
      startupMono: 0,
      nowMono: workerClock.nowMono,
    })
    workerCtrl.setDurableReady(MEMORY_WRITER_CAPABILITY, true)
    workerCtrl.setDurableReady(TELEGRAM_HUB_CAPABILITY, true)
    workerCtrl.observeReachableVoters(['n1', 'n2', 'w1'])
    const workerSnapshot = workerCtrl.evaluate()
    expect(workerSnapshot.capabilities[MEMORY_WRITER_CAPABILITY]).toMatchObject({
      mode: 'none',
      reason: 'worker-only',
      localIsOwner: false,
      servingAllowed: false,
    })
    expect(workerSnapshot.capabilities[TELEGRAM_HUB_CAPABILITY]).toMatchObject({
      mode: 'none',
      servingAllowed: false,
    })
    worker.service.applyCapabilityFailover(workerSnapshot)
    expect(worker.service.currentWriter(MEMORY_WRITER_CAPABILITY)).toBeNull()
  })

  it('fences the Hindsight gateway on wrong writer and generation after ownership changes', async () => {
    const clock = fakeClock()
    const node = makeServiceNode({
      nodeId: 'n1',
      voters: ['n1', 'n2'],
      leader: { nodeId: 'n1', term: 1, epoch: 1 },
      now: clock.nowWall,
    })
    const ctrl = node.service.createCapabilityFailover({
      timeoutMs: 1000,
      startupMono: 0,
      nowMono: clock.nowMono,
    })
    ctrl.setDurableReady(MEMORY_WRITER_CAPABILITY, true)
    ctrl.observeActiveLeader({ nodeId: 'n1', term: 1, epoch: 1 })
    node.service.applyCapabilityFailover(ctrl.evaluate())
    const ownership = (): GatewayOwnership | null => {
      const owner = node.service.status().owners[MEMORY_WRITER_CAPABILITY]
      if (owner === undefined || owner.ownerNodeId === null) return null
      return {
        writerNodeId: owner.ownerNodeId,
        generation: owner.generation,
        localIsWriter: owner.ownerNodeId === node.id,
      }
    }
    const initial = must(ownership(), 'initial gateway ownership')
    expect(initial.localIsWriter).toBe(true)
    let forwardCalls = 0
    const forwardLocal = async (): Promise<GatewayHttpResponse> => {
      forwardCalls += 1
      return encodeResponse(200, { remembered: true })
    }
    const routed: Array<{ writerNodeId: string; generation: number }> = []
    const gateway = new MemoryGateway({
      resolveOwnership: ownership,
      forwardLocal,
      verifyPeer: (peer) => {
        if (peer !== 'n2') throw Object.assign(new Error('not trusted'), { code: 'not-trusted' })
      },
      callCurrentWriter: async (writerNodeId, generation) => {
        routed.push({ writerNodeId, generation })
        return encodeResponse(200, { via: writerNodeId })
      },
    })
    const accepted = await gateway.handleWriterRpc(
      {
        writerNodeId: 'n1',
        generation: initial.generation,
        request: { method: 'GET', path: '/v1/default/banks/demo/config' },
      },
      'n2',
    )
    expect(accepted.status).toBe(200)
    expect(forwardCalls).toBe(1)

    const untrusted = await gateway.handleWriterRpc(
      {
        writerNodeId: 'n1',
        generation: initial.generation,
        request: { method: 'GET', path: '/v1/default/banks/demo/config' },
      },
      'revoked',
    )
    expect(untrusted.status).toBe(403)
    expect(untrusted.error?.code).toBe('not-trusted')
    expect(forwardCalls).toBe(1)

    const wrongWriter = await gateway.handleWriterRpc(
      {
        writerNodeId: 'n9',
        generation: initial.generation,
        request: { method: 'GET', path: '/v1/default/banks/demo/config' },
      },
      'n2',
    )
    expect(wrongWriter.status).toBe(409)
    expect(wrongWriter.error?.code).toBe('stale-generation')
    const stale = await gateway.handleWriterRpc(
      {
        writerNodeId: 'n1',
        generation: initial.generation - 1,
        request: { method: 'GET', path: '/v1/default/banks/demo/config' },
      },
      'n2',
    )
    expect(stale.error?.code).toBe('stale-generation')
    expect(forwardCalls).toBe(1)

    let release: (() => void) | undefined
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const gatedGateway = new MemoryGateway({
      resolveOwnership: ownership,
      verifyPeer: () => undefined,
      forwardLocal: async () => {
        await gate
        return encodeResponse(200, { leaked: 'must-not-leak' })
      },
    })
    const pending = gatedGateway.handleWriterRpc(
      {
        writerNodeId: 'n1',
        generation: initial.generation,
        request: { method: 'POST', path: '/v1/default/banks/demo/memories' },
      },
      'n2',
    )
    await Promise.resolve()
    node.leader = { nodeId: 'n2', term: 2, epoch: 1 }
    ctrl.observeActiveLeader({ nodeId: 'n2', term: 2, epoch: 1 })
    node.service.applyCapabilityFailover(ctrl.evaluate())
    const changed = must(ownership(), 'changed gateway ownership')
    expect(changed.localIsWriter).toBe(false)
    expect(changed.writerNodeId).toBe('n2')
    expect(changed.generation).toBeGreaterThan(initial.generation)
    release?.()
    const midCall = await pending
    expect(midCall.status).toBe(503)
    expect(midCall.error?.code).toBe('ownership-changed')
    expect(new TextDecoder().decode(midCall.body)).not.toContain('must-not-leak')

    const afterChange = await gatedGateway.handleWriterRpc(
      {
        writerNodeId: 'n1',
        generation: initial.generation,
        request: { method: 'GET', path: '/v1/default/banks/demo/config' },
      },
      'n2',
    )
    expect(afterChange.status).toBe(503)
    expect(afterChange.error?.code).toBe('not-writer')

    const forwardedBefore = forwardCalls
    const routedResponse = await gateway.handleLocalRequest({
      method: 'POST',
      path: '/v1/default/banks/demo/memories',
      body: new TextEncoder().encode('{}'),
    })
    expect(routedResponse.status).toBe(200)
    expect(routed).toEqual([{ writerNodeId: 'n2', generation: changed.generation }])
    expect(forwardCalls).toBe(forwardedBefore)
  })
})

const CHAT = -1001
const OWNER = 7
const BOT = 99

function noopLogger() {
  return { info() {}, warn() {}, debug() {}, error() {} }
}

function boundHubState(): HubState {
  return applyHubCommand(emptyHubState(), { type: 'hub.bind', chatId: CHAT, ownerId: OWNER })
}

function hubStateWithTopic(
  state: HubState,
  options: { verbose?: boolean; threadId?: number } = {},
): HubState {
  return applyHubCommand(state, {
    type: 'topic.bind',
    topic: {
      nodeId: 'desk',
      sessionId: 's1',
      threadId: options.threadId ?? 55,
      title: 'Desk task',
      createdAt: 1,
      state: 'active',
      ...(options.verbose === undefined ? {} : { verbose: options.verbose }),
    },
  })
}

function messageUpdate(updateId: number, text: string, threadId?: number): TelegramUpdate {
  return {
    update_id: updateId,
    message: {
      message_id: updateId,
      chat: { id: CHAT, type: 'supergroup' },
      from: { id: OWNER },
      text,
      ...(threadId === undefined ? {} : { message_thread_id: threadId }),
    },
  }
}

function callbackUpdate(
  updateId: number,
  data: string,
  card: { messageId: number; threadId?: number },
): TelegramUpdate {
  return {
    update_id: updateId,
    callback_query: {
      id: `cb-${updateId}`,
      from: { id: OWNER },
      data,
      message: {
        message_id: card.messageId,
        chat: { id: CHAT, type: 'supergroup' },
        ...(card.threadId === undefined ? {} : { message_thread_id: card.threadId }),
      },
    },
  }
}

function questionReport(callRef: string): InteractionReport {
  const now = Date.now()
  return {
    nodeId: 'desk',
    sessionId: 's1',
    title: 'Desk task',
    callRef,
    copyId: 'abcdef',
    createdAt: now,
    expiresAt: now + 60_000,
    payload: {
      kind: 'question',
      questions: [
        {
          id: 'q1',
          question: 'Which colour?',
          options: [{ label: 'Red' }, { label: 'Blue' }],
          multiSelect: false,
          approvalIntent: false,
        },
      ],
    },
  }
}

class FakeTelegram implements HubTelegram {
  readonly updates: TelegramUpdate[] = []
  readonly sent: Array<{
    text: string
    threadId?: number
    messageId: number
    replyMarkup?: InlineKeyboard | null
    parseMode?: 'HTML'
  }> = []
  readonly edits: Array<{ messageId: number; text: string }> = []
  readonly files: Array<{ threadId?: number; messageId: number; file: TelegramFileUpload }> = []
  readonly topics: string[] = []
  createTopicCalls = 0
  createTopicError: Error | undefined
  getUpdatesCalls = 0
  private nextMessageId = 500
  private nextThreadId = 300

  queue(update: TelegramUpdate): void {
    this.updates.push(update)
  }

  async getMe(): Promise<{ id: number; username: string }> {
    return { id: BOT, username: 'dsh_mesh_bot' }
  }

  async getChatMemberCount(): Promise<number> {
    return 2
  }

  async getChatMember(_chatId: number, userId: number) {
    return { status: userId === BOT ? 'administrator' : 'member', user: { id: userId } }
  }

  async getUpdates(
    _offset: number | undefined,
    _timeoutSec: number,
    signal?: AbortSignal,
  ): Promise<TelegramUpdate[]> {
    this.getUpdatesCalls += 1
    if (this.updates.length > 0) return this.updates.splice(0)
    await new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, 10)
      const abort = () => {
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
      readonly threadId?: number
      readonly replyMarkup?: InlineKeyboard | null
      readonly parseMode?: 'HTML'
    } = {},
  ): Promise<TelegramMessage> {
    const messageId = this.nextMessageId++
    this.sent.push({
      text,
      messageId,
      ...(options.threadId === undefined ? {} : { threadId: options.threadId }),
      ...(options.replyMarkup === undefined ? {} : { replyMarkup: options.replyMarkup }),
      ...(options.parseMode === undefined ? {} : { parseMode: options.parseMode }),
    })
    return { message_id: messageId, chat: { id: chatId } }
  }

  async sendFile(chatId: number, file: TelegramFileUpload): Promise<TelegramMessage> {
    const messageId = this.nextMessageId++
    this.files.push({
      messageId,
      file,
      ...(file.threadId === undefined ? {} : { threadId: file.threadId }),
    })
    return { message_id: messageId, chat: { id: chatId } }
  }

  async editMessageText(_chatId: number, messageId: number, text: string): Promise<boolean> {
    this.edits.push({ messageId, text })
    return true
  }

  async answerCallbackQuery(): Promise<boolean> {
    return true
  }

  async createForumTopic(_chatId: number, name: string): Promise<{ message_thread_id: number }> {
    this.createTopicCalls += 1
    if (this.createTopicError !== undefined) throw this.createTopicError
    this.topics.push(name)
    return { message_thread_id: this.nextThreadId++ }
  }

  async editForumTopic(): Promise<boolean> {
    return true
  }
}

class FakePeers implements HubPeers {
  readonly localNodeId = 'desk'
  readonly calls: Array<{ nodeId: string; method: string; params: unknown }> = []
  readonly prompts: Array<{ nodeId: string; sessionId: string; text: string; requestId: string }> =
    []
  readonly creates: Array<{ nodeId: string; requestId: string }> = []
  readonly stops: Array<{ nodeId: string; sessionId: string; requestId: string }> = []
  readonly offline = new Set<string>()

  nodeIds(): readonly string[] {
    return ['desk', 'laptop']
  }

  async call<T>(nodeId: string, method: string, params: unknown): Promise<T> {
    this.calls.push({ nodeId, method, params })
    if (this.offline.has(nodeId)) {
      throw Object.assign(new Error(`${nodeId} offline`), { code: 'network' })
    }
    const p = (params ?? {}) as Record<string, unknown>
    switch (method) {
      case 'connector.status':
        return {
          nodeId,
          label: nodeId === 'desk' ? 'Desk' : 'Laptop',
          workspaces: [{ id: 'w1', title: 'Project' }],
          presets: ['standard'],
        } satisfies ConnectorStatus as unknown as T
      case 'connector.list':
        return {
          sessions: [
            {
              sessionId: 's1',
              title: 'Desk task',
              running: false,
              archived: false,
            },
          ] satisfies MeshSessionRow[],
        } as unknown as T
      case 'connector.title':
        return { title: 'Desk task' } as unknown as T
      case 'connector.create': {
        const requestId = String(p.requestId)
        this.creates.push({ nodeId, requestId })
        return { sessionId: `created-${this.creates.length}` } as unknown as T
      }
      case 'connector.prompt': {
        const requestId = String(p.requestId)
        const sessionId = String(p.sessionId)
        this.prompts.push({
          nodeId,
          sessionId,
          requestId,
          text: typeof p.text === 'string' ? p.text : '',
        })
        return { accepted: true, outcome: 'delivered' } as unknown as T
      }
      case 'connector.stop': {
        this.stops.push({
          nodeId,
          sessionId: String(p.sessionId),
          requestId: String(p.requestId),
        })
        return { stopped: true, notice: 'Stop requested.' } as unknown as T
      }
      default:
        throw new Error(`unexpected ${method}`)
    }
  }
}

function lastButtons(telegram: FakeTelegram): Array<{ text: string; callback_data: string }> {
  const last = telegram.sent.at(-1)
  return (
    last?.replyMarkup
      ?.flat()
      .filter(
        (button): button is { text: string; callback_data: string } => 'callback_data' in button,
      ) ?? []
  )
}

interface HubNodeHandle {
  readonly manager: HubCapabilityManager
  readonly journal: EmergencyJournal
  readonly base: { state: HubState }
  readonly raftProposals: HubCommand[]
}

interface HubNetwork {
  readonly members: Map<string, HubCapabilityManager>
  readonly offline: Set<string>
  exchangeFor(id: string): HubCapabilityExchange
}

function makeHubNetwork(): HubNetwork {
  const members = new Map<string, HubCapabilityManager>()
  const offline = new Set<string>()
  return {
    members,
    offline,
    exchangeFor: (id) => ({
      exchange: async (peer) => {
        if (offline.has(id) || offline.has(peer)) throw new Error('peer offline')
        const target = members.get(peer)
        if (target === undefined) throw new Error('unknown peer')
        return target.exchangePayload()
      },
    }),
  }
}

function makeHubNode(options: {
  node: string
  voters: readonly string[]
  timeoutMs?: number
  clock?: ReturnType<typeof fakeClock>
  network?: HubNetwork
  connect?: boolean
  leader?: () => ActiveQuorumLeader | null
  stateDir?: string
}): HubNodeHandle {
  const clock = options.clock ?? fakeClock()
  const stateDir = options.stateDir ?? tempDir()
  const journal = new EmergencyJournal({ stateDir, nodeId: options.node })
  const base = { state: emptyHubState() }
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
      base.state = applyHubCommand(base.state, command)
      raftProposals.push(command)
    },
    ...(options.network !== undefined && options.connect !== false
      ? { exchange: options.network.exchangeFor(options.node) }
      : {}),
    refreshIntervalMs: 0,
    nowMono: clock.nowMono,
    nowWall: clock.nowWall,
    logger: noopLogger(),
  })
  const handle: HubNodeHandle = { manager, journal, base, raftProposals }
  options.network?.members.set(options.node, manager)
  return handle
}

function makeEmergencyRig(
  options: {
    readonly baseState?: HubState
    readonly stateDir?: string
    readonly clock?: ReturnType<typeof fakeClock>
    readonly activeLeader?: () => ActiveQuorumLeader | null
    readonly timeoutMs?: number
    readonly voters?: readonly string[]
  } = {},
) {
  const stateDir = options.stateDir ?? tempDir()
  const clock = options.clock ?? fakeClock()
  const journal = new EmergencyJournal({ stateDir, nodeId: 'desk' })
  const baseRef = { state: options.baseState ?? emptyHubState() }
  const manager = new HubCapabilityManager({
    localNodeId: 'desk',
    initialVoters: options.voters ?? ['desk', 'laptop'],
    timeoutMs: options.timeoutMs ?? 100,
    stateDir,
    journal,
    baseState: () => baseRef.state,
    activeLeader: options.activeLeader ?? (() => null),
    refreshIntervalMs: 0,
    nowMono: clock.nowMono,
    nowWall: clock.nowWall,
    logger: noopLogger(),
  })
  const overlay = new OverlayHubStateMachine(journal, () => baseRef.state)
  const peers = new FakePeers()
  const telegram = new FakeTelegram()
  const hub = new Hub({
    nodeId: 'desk',
    ownerId: OWNER,
    chatId: CHAT,
    pollTimeoutSec: 1,
    sleep: (ms) => delay(Math.min(ms, 5)),
    state: overlay,
    leadership: manager.leadership(),
    proposer: manager.proposer(),
    peers,
    telegram,
    logger: noopLogger(),
  })
  cleanups.push(() => hub.stop())
  return { stateDir, clock, journal, baseRef, manager, overlay, peers, telegram, hub }
}

class RecoveryLeadership implements HubLeadership {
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

class RecoveryProposer implements HubProposer {
  constructor(readonly machine: HubStateMachine) {}

  async propose(command: HubCommand): Promise<void> {
    this.machine.apply(0, 1, command)
  }
}

function makeRecoveryStore(dir: string, nodeId: string): EventRecoveryStore {
  return new EventRecoveryStore({ nodeId, stateDir: dir, now: () => 1000 })
}

function recoveryEvent(id: string, nodeId = 'desk', sessionId = 's1'): ConnectorEvent {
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

function makeRecoveryHub(recovery: EventRecoveryStore) {
  let initial: HubState = boundHubState()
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
    ownerId: OWNER,
    chatId: CHAT,
    pollTimeoutSec: 1,
    sleep: (ms) => delay(Math.min(ms, 6)),
    state: machine,
    leadership: new RecoveryLeadership(),
    proposer: new RecoveryProposer(machine),
    peers,
    telegram,
    recovery,
    logger: noopLogger(),
  })
  cleanups.push(() => hub.stop())
  return { hub, machine, telegram, peers }
}

describe('Telegram emergency Hub, durable journal and event recovery', () => {
  it('activates Telegram emergency ownership for a single remaining voter and by fixed priority', async () => {
    const singleClock = fakeClock()
    const single = makeHubNode({
      node: 'n3',
      voters: ['n1', 'n2', 'n3'],
      timeoutMs: 500,
      clock: singleClock,
      connect: false,
    })
    await single.manager.refresh()
    singleClock.advance(499)
    await single.manager.refresh()
    expect(single.manager.ownership().servingAllowed).toBe(false)
    singleClock.advance(1)
    const singleSnapshot = await single.manager.refresh()
    expect(singleSnapshot?.capabilities[MEMORY_WRITER_CAPABILITY]).toMatchObject({
      mode: 'none',
      reason: 'emergency-disabled',
    })
    expect(single.manager.ownership()).toMatchObject({
      mode: 'emergency',
      ownerNodeId: 'n3',
      localIsOwner: true,
      servingAllowed: true,
      emergency: true,
    })

    const direct = makeHubNode({ node: 'solo', voters: ['solo'], clock: fakeClock() })
    await direct.manager.refresh()
    expect(direct.manager.ownership()).toMatchObject({
      mode: 'direct',
      ownerNodeId: 'solo',
      localIsOwner: true,
      servingAllowed: true,
    })

    const clock = fakeClock()
    const network = makeHubNetwork()
    network.offline.add('n3')
    network.offline.add('n4')
    network.offline.add('n5')
    const voters = ['n2', 'n1', 'n3', 'n4', 'n5']
    const first = makeHubNode({ node: 'n2', voters, timeoutMs: 1000, clock, network })
    const second = makeHubNode({ node: 'n1', voters, timeoutMs: 1000, clock, network })
    await first.manager.refresh()
    await second.manager.refresh()
    clock.advance(500)
    // Peer contact keeps the minority connected but must not reset the timer.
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
    expect(firstSnapshot?.capabilities[MEMORY_WRITER_CAPABILITY]).toMatchObject({
      mode: 'none',
      reason: 'emergency-disabled',
      servingAllowed: false,
    })
    expect(first.manager.status().partition).toMatchObject({
      partitioned: true,
      unreachableVoters: ['n3', 'n4', 'n5'],
      possibleConcurrentOwners: true,
    })
  })

  it('serves emergency commands, questions, approvals and file sharing through the durable journal', async () => {
    let leader: ActiveQuorumLeader | null = null
    const rig = makeEmergencyRig({
      baseState: hubStateWithTopic(boundHubState()),
      activeLeader: () => leader,
    })
    rig.clock.advance(100)
    await rig.manager.refresh()
    expect(rig.manager.ownership().mode).toBe('emergency')
    rig.hub.start()

    rig.telegram.queue(messageUpdate(1, '/sessions'))
    rig.telegram.queue(messageUpdate(2, '/inbox'))
    rig.telegram.queue(messageUpdate(3, '/stop', 55))
    rig.telegram.queue(messageUpdate(4, '/verbose', 55))
    rig.telegram.queue(messageUpdate(5, '/quiet', 55))
    rig.telegram.queue(messageUpdate(6, '/new @desk Build the report'))
    await waitFor(() => rig.peers.prompts.some((prompt) => prompt.text === 'Build the report'))
    await waitFor(() =>
      rig.telegram.sent.some((entry) => entry.text.includes('Verbose streaming enabled')),
    )
    await waitFor(() =>
      rig.telegram.sent.some((entry) => entry.text.includes('Quiet mode enabled')),
    )
    expect(rig.telegram.sent.some((entry) => entry.text.includes('Sessions'))).toBe(true)
    expect(rig.telegram.sent.some((entry) => entry.text === '✅ Inbox is clear.')).toBe(true)
    expect(rig.telegram.sent.some((entry) => entry.text === 'Stop requested.')).toBe(true)
    expect(rig.peers.stops).toHaveLength(1)
    expect(rig.peers.stops[0]).toMatchObject({ nodeId: 'desk', sessionId: 's1' })
    expect(rig.peers.creates).toHaveLength(1)
    expect(rig.peers.creates[0]?.nodeId).toBe('desk')
    expect(
      rig.telegram.sent.some((entry) =>
        entry.text.includes('Session created on desk and idea queued'),
      ),
    ).toBe(true)
    expect(rig.overlay.state.topics[topicKey('desk', 's1')]?.verbose).toBe(false)
    expect(rig.overlay.state.topics[topicKey('desk', 'created-1')]?.threadId).toBeTypeOf('number')
    expect(rig.journal.totalCount).toBeGreaterThan(5)
    expect(rig.journal.status(rig.overlay.state).confirmedOffset).toBeGreaterThan(1)

    const report = questionReport('0123456789abcdef')
    const view = await rig.hub.handleRpc('desk', 'hub.interactionReport', {
      report,
      title: 'Desk task',
    })
    expect(view).toMatchObject({ state: 'open' })
    await waitFor(() => rig.telegram.sent.some((entry) => entry.text.includes('Which colour?')))
    const card = must(
      rig.telegram.sent.find((entry) => entry.text.includes('Which colour?')),
      'question card',
    )
    const questionButtons = lastButtons(rig.telegram)
    expect(questionButtons).toHaveLength(2)
    const blue = must(questionButtons[1], 'blue button')
    rig.telegram.queue(callbackUpdate(10, blue.callback_data, card))
    await waitFor(
      () =>
        rig.overlay.state.interactions[interactionKey('desk', report.callRef)]?.state ===
        'answered',
    )
    expect(
      rig.overlay.state.interactions[interactionKey('desk', report.callRef)]?.decision,
    ).toEqual({
      kind: 'question',
      answer: { answers: [{ id: 'q1', selected: ['Blue'] }] },
    })
    const red = must(questionButtons[0], 'red button')
    rig.telegram.queue(callbackUpdate(11, red.callback_data, card))
    await waitFor(() => rig.telegram.sent.some((entry) => entry.text.includes('already answered')))
    expect(
      rig.overlay.state.interactions[interactionKey('desk', report.callRef)]?.decision,
    ).toEqual({
      kind: 'question',
      answer: { answers: [{ id: 'q1', selected: ['Blue'] }] },
    })
    const polled = await rig.hub.handleRpc('desk', 'hub.interactionPoll', {
      nodeId: 'desk',
      callRef: report.callRef,
    })
    expect(polled).toMatchObject({ state: 'answered' })

    const approval: InteractionReport = {
      nodeId: 'desk',
      sessionId: 's1',
      title: 'Desk task',
      callRef: 'aaaabbbbccccdddd',
      copyId: 'abcdef',
      createdAt: Date.now(),
      expiresAt: Date.now() + 60_000,
      payload: { kind: 'approval', toolName: 'bash', reason: 'run tests' },
    }
    await rig.hub.handleRpc('desk', 'hub.interactionReport', {
      report: approval,
      title: 'Desk task',
    })
    await waitFor(() => rig.telegram.sent.some((entry) => entry.text.includes('Approval required')))
    const approvalCard = must(
      rig.telegram.sent.find((entry) => entry.text.includes('Approval required')),
      'approval card',
    )
    const approvalButtons = lastButtons(rig.telegram)
    const allow = must(
      approvalButtons.find((button) => button.text === 'Allow once'),
      'allow once button',
    )
    const reject = must(
      approvalButtons.find((button) => button.text === 'Reject'),
      'reject button',
    )
    rig.telegram.queue(callbackUpdate(13, allow.callback_data, approvalCard))
    await waitFor(
      () =>
        rig.overlay.state.interactions[interactionKey('desk', approval.callRef)]?.state ===
        'answered',
    )
    expect(
      rig.overlay.state.interactions[interactionKey('desk', approval.callRef)]?.decision,
    ).toEqual({ kind: 'approval', outcome: 'allowed-once' })
    rig.telegram.queue(callbackUpdate(14, reject.callback_data, approvalCard))
    await waitFor(
      () =>
        rig.telegram.sent.filter((entry) => entry.text.includes('already answered')).length >= 2,
    )
    expect(
      rig.overlay.state.interactions[interactionKey('desk', approval.callRef)]?.decision,
    ).toEqual({ kind: 'approval', outcome: 'allowed-once' })

    const accepted = await rig.hub.handleRpc('desk', 'hub.fileShare', {
      transferId: 'file-transfer-1',
      sessionId: 's1',
      name: 'demo.gif',
      mimeType: 'image/gif',
      index: 0,
      totalChunks: 1,
      totalBytes: 3,
      data: Buffer.from('abc').toString('base64'),
    })
    expect(accepted).toMatchObject({ done: true, messageId: expect.any(Number) })
    expect(rig.telegram.files).toHaveLength(1)
    expect(rig.telegram.files[0]?.threadId).toBe(55)

    const firstChunk = await rig.hub.handleRpc('desk', 'hub.fileShare', {
      transferId: 'file-transfer-2',
      sessionId: 's1',
      name: 'partial.pdf',
      index: 0,
      totalChunks: 2,
      totalBytes: 4,
      data: Buffer.from('ab').toString('base64'),
    })
    expect(firstChunk).toEqual({ done: false })
    expect(rig.telegram.files).toHaveLength(1)
    leader = { nodeId: 'laptop', term: 2, epoch: 1 }
    await rig.manager.refresh()
    expect(rig.manager.ownership()).toMatchObject({
      mode: 'raft-leader',
      ownerNodeId: 'laptop',
      servingAllowed: false,
    })
    await expect(
      rig.hub.handleRpc('desk', 'hub.fileShare', {
        transferId: 'file-transfer-2',
        sessionId: 's1',
        name: 'partial.pdf',
        index: 1,
        totalChunks: 2,
        totalBytes: 4,
        data: Buffer.from('cd').toString('base64'),
      }),
    ).rejects.toMatchObject({ code: 'not-leader' })
    expect(rig.telegram.files).toHaveLength(1)
  })

  it('reconciles the durable emergency journal into Raft in identity order and keeps unconfirmed branches', async () => {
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
      logger: noopLogger(),
    })
    await manager.refresh()
    clock.advance(100)
    await manager.refresh()
    expect(manager.ownership()).toMatchObject({
      mode: 'emergency',
      ownerNodeId: 'desk',
      localIsOwner: true,
      servingAllowed: true,
    })
    await manager.proposer().propose({ type: 'hub.bind', chatId: CHAT, ownerId: OWNER })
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
          chatId: CHAT,
          text: 'emergency',
          purpose: 'message',
          priority: 2,
          createdAt: 2,
        },
      ],
    })
    const pendingIds = journal.pendingCommands().map((record) => record.id)
    expect(pendingIds).toHaveLength(3)
    expect([...pendingIds].sort((left, right) => left.localeCompare(right))).toEqual(pendingIds)
    const orderedCommands = journal.pendingCommands().map((record) => record.command)

    const reloaded = new EmergencyJournal({ stateDir, nodeId: 'desk' })
    expect(reloaded.pendingCommands().map((record) => record.id)).toEqual(pendingIds)
    expect(reloaded.stateFor(base.state)).toEqual(journal.stateFor(base.state))

    // A newer replicated branch appears while the node is in emergency mode.
    base.state = applyHubCommand(base.state, {
      type: 'topic.bind',
      topic: {
        nodeId: 'desk',
        sessionId: 's1',
        threadId: 77,
        title: 'Committed topic',
        createdAt: 1,
        state: 'active',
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
    expect(proposals.map((command) => command.type)).toEqual(
      orderedCommands.map((command) => command.type),
    )
    expect(proposals.map((command) => command.type)).toEqual([
      'hub.bind',
      'topic.bind',
      'outbox.enqueue',
    ])
    expect(proposals[0]).toMatchObject({ type: 'hub.bind', chatId: CHAT, ownerId: OWNER })
    expect(proposals[1]).toMatchObject({
      type: 'topic.bind',
      topic: { nodeId: 'desk', sessionId: 's1', threadId: 88 },
    })
    expect(proposals[2]).toMatchObject({
      type: 'outbox.enqueue',
      items: [{ id: 'emergency-note' }],
    })
    expect(base.state.boundChatId).toBe(CHAT)
    expect(base.state.topics[topicKey('desk', 's1')]?.threadId).toBe(77)
    expect(base.state.supersededTopics.some((topic) => topic.threadId === 88)).toBe(true)
    expect(base.state.outbox.some((item) => item.id === 'emergency-note')).toBe(true)
  })

  it('copies events and receipts by identifier, merges overlapping copies and suppresses duplicate retries', async () => {
    const sourceDir = tempDir()
    const peerDir = tempDir()
    const source = makeRecoveryStore(sourceDir, 'desk')
    const peer = makeRecoveryStore(peerDir, 'laptop')
    const firstEvent = recoveryEvent('desk:s1:turn:1:done')
    source.addLocalEvent(firstEvent)
    expect(source.deliverableEvents().map((item) => item.id)).toEqual([firstEvent.id])

    const replicator = new EventRecoveryReplicator({
      nodeId: 'desk',
      recovery: source,
      peers: () => ['laptop'],
      request: async (peerId, method, params) => {
        expect(peerId).toBe('laptop')
        expect(method).toBe('recovery.exchange')
        const snapshot = must(
          (params as { snapshot?: EventRecoverySnapshot }).snapshot,
          'recovery snapshot',
        )
        peer.merge(snapshot)
        return { nodeId: 'laptop', snapshot: peer.snapshot() }
      },
      intervalMs: 0,
      logger: noopLogger(),
    })
    await replicator.syncOnce()
    expect(replicator.status().syncedPeers).toEqual(['laptop'])

    const reloadedPeer = makeRecoveryStore(peerDir, 'laptop')
    expect(reloadedPeer.hasEvent(firstEvent.id)).toBe(true)
    expect(reloadedPeer.deliverableEvents().map((item) => item.id)).toEqual([firstEvent.id])
    const delivered = makeRecoveryHub(reloadedPeer)
    await delivered.hub.ingestRecoveredEvents(reloadedPeer.deliverableEvents())
    delivered.hub.start()
    await waitFor(() => delivered.telegram.sent.length === 1)
    expect(delivered.telegram.sent[0]?.text).toBe('✅ Turn completed without assistant text.')
    await waitFor(() => reloadedPeer.isResolved(firstEvent.id))

    const receiptCopy = reloadedPeer.snapshot()
    const third = makeRecoveryStore(tempDir(), 'desk')
    third.merge(receiptCopy)
    expect(third.isResolved(firstEvent.id)).toBe(true)
    expect(third.deliverableEvents()).toEqual([])
    const suppressed = makeRecoveryHub(third)
    expect(await suppressed.hub.ingestRecoveredEvents(third.deliverableEvents())).toEqual([])
    suppressed.hub.start()
    await delay(60)
    expect(suppressed.telegram.sent).toEqual([])

    const dirA = tempDir()
    const dirB = tempDir()
    const a = makeRecoveryStore(dirA, 'desk')
    const b = makeRecoveryStore(dirB, 'laptop')
    a.addLocalEvent(recoveryEvent('e1'))
    a.addLocalEvent(recoveryEvent('e2'))
    a.recordPart({ partId: 'p1', eventId: 'e1', state: 'pending', updatedAt: 1 })
    a.recordReceipt({
      receiptId: 'r1',
      eventId: 'e1',
      ownerNodeId: 'desk',
      outcome: 'terminal',
      confirmedAt: 2,
    })
    b.addLocalEvent(recoveryEvent('e2'))
    b.addLocalEvent(recoveryEvent('e3'))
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
    const merged = a.snapshot()
    const ids = merged.events.map((record) => record.event.id).sort()
    expect(ids).toEqual(['e2', 'e3'])
    expect(new Set(ids).size).toBe(2)
    expect(merged.completedEvents).toContain('e1')
    expect(merged.parts.find((entry) => entry.partId === 'p1')).toBeUndefined()
    expect(merged.parts.find((entry) => entry.partId === 'p2')).toMatchObject({
      state: 'pending',
    })
    expect(merged.receipts.find((entry) => entry.receiptId === 'r1')?.outcome).toBe('delivered')
    expect(b.snapshot().events).toHaveLength(2)
    expect(b.snapshot().completedEvents).toContain('e1')
    const reloadedA = makeRecoveryStore(dirA, 'desk')
    expect(reloadedA.snapshot().events).toHaveLength(2)
    expect(reloadedA.snapshot().completedEvents).toContain('e1')
  })
})

const OLD_SECRET = 'sentinel-integration-webhook-secret-old'
const NEW_SECRET = 'sentinel-integration-webhook-secret-new'
const OLD_PASSWORD = 'sentinel-integration-webhook-password'
const OLD_QUERY = 'sentinel-integration-query-old'
const NEW_QUERY = 'sentinel-integration-query-new'
const OLD_URL = `https://owner:${OLD_PASSWORD}@hooks.example.test/old?token=${OLD_QUERY}`
const NEW_URL = `https://hooks.example.test/new?token=${NEW_QUERY}`
const OLD_AUTH = 'Bearer sentinel-integration-auth-old'
const NEW_AUTH = 'Bearer sentinel-integration-auth-new'
const LEAK_SECRET = 'sentinel-integration-winner-loser-secret'
const LEAK_URL =
  'https://owner:sentinel-integration-winner-loser-password@hooks.example.test/loser?token=sentinel-integration-winner-loser-query'
const ALL_SENTINELS = [
  OLD_SECRET,
  NEW_SECRET,
  OLD_URL,
  NEW_URL,
  OLD_AUTH,
  NEW_AUTH,
  OLD_PASSWORD,
  OLD_QUERY,
  NEW_QUERY,
]

class MemoryCredentialStore implements WebhookCredentialStoreLike {
  readonly records = new Map<string, WebhookCredentialRecord>()

  async readRecord(key: string): Promise<WebhookCredentialRecord | undefined> {
    const record = this.records.get(key)
    return record === undefined
      ? undefined
      : (JSON.parse(JSON.stringify(record)) as WebhookCredentialRecord)
  }

  async modifyRecord(
    key: string,
    mutate: (
      current: WebhookCredentialRecord | undefined,
    ) => Promise<WebhookCredentialRecord | undefined>,
  ): Promise<WebhookCredentialRecord | undefined> {
    const current = await this.readRecord(key)
    const next = await mutate(current)
    if (next === undefined) {
      this.records.delete(key)
      return undefined
    }
    const stored = JSON.parse(JSON.stringify(next)) as WebhookCredentialRecord
    this.records.set(key, stored)
    return JSON.parse(JSON.stringify(stored)) as WebhookCredentialRecord
  }
}

function sidecarSentinels(store: MemoryCredentialStore): string[] {
  const record = store.records.get(WEBHOOK_DELIVERY_RECORD_KEY)
  return (record?.payload as { redactionRegistry?: string[] } | undefined)?.redactionRegistry ?? []
}

function git(args: string[], cwd?: string) {
  const result = spawnSync('git', args, {
    cwd,
    env: { ...process.env },
    encoding: 'utf8',
  })
  return { code: result.status ?? 1, stdout: result.stdout ?? '', stderr: result.stderr ?? '' }
}

function gitOk(args: string[], cwd?: string): string {
  const result = git(args, cwd)
  if (result.code !== 0) throw new Error(`git ${args.join(' ')} failed: ${result.stderr}`)
  return result.stdout.trim()
}

function initRemote(path: string): void {
  mkdirSync(path, { recursive: true })
  gitOk(['init', '--bare', path])
}

function allGitBytes(repoDir: string): Buffer {
  const result = spawnSync(
    'git',
    ['--git-dir', repoDir, 'cat-file', '--batch-all-objects', '--batch'],
    { encoding: null },
  )
  if (result.status !== 0) throw new Error(String(result.stderr))
  return Buffer.isBuffer(result.stdout) ? result.stdout : Buffer.from(result.stdout ?? [])
}

function readTreeText(rootDir: string): string {
  const chunks: string[] = []
  const walk = (path: string): void => {
    for (const item of readdirSync(path, { withFileTypes: true })) {
      const full = join(path, item.name)
      if (item.isDirectory()) walk(full)
      else chunks.push(readFileSync(full).toString('utf8'))
    }
  }
  walk(rootDir)
  return chunks.join('\n')
}

function webhookRow(options: {
  url: string
  secret: string
  headers: Record<string, string>
  enabled?: boolean
}) {
  return {
    id: 'wh-1',
    bank_id: 'bank-1',
    url: options.url,
    secret: options.secret,
    event_types: ['retain.completed', 'consolidation.completed'],
    enabled: options.enabled ?? true,
    http_config: {
      method: 'POST',
      timeout_seconds: 30,
      headers: options.headers,
      params: {},
    },
    created_at: '2026-12-30T09:00:00Z',
    updated_at: '2026-12-30T09:05:00Z',
  }
}

function webhookOperationRow(options: {
  id: string
  status: 'pending' | 'processing' | 'completed' | 'failed'
  secret: string
  url: string
  auth: string
  retryCount?: number
  webhookId?: string
  eventId?: string
  errorMessage?: string
}) {
  const live = options.status === 'pending' || options.status === 'processing'
  return {
    operation_id: options.id,
    bank_id: 'bank-1',
    operation_type: 'webhook_delivery',
    status: options.status,
    created_at: '2026-12-30T09:10:00Z',
    updated_at: '2026-12-30T09:11:00Z',
    completed_at: live ? null : '2026-12-30T09:12:00Z',
    error_message: options.errorMessage ?? `retrying ${options.secret}`,
    result_metadata: { last_response_body: 'kept' },
    worker_id: null,
    claimed_at: null,
    retry_count: options.retryCount ?? 0,
    task_payload: {
      type: 'webhook_delivery',
      operation_id: options.id,
      event_id: options.eventId ?? 'evt-1',
      bank_id: 'bank-1',
      url: options.url,
      secret: options.secret,
      event_type: 'retain.completed',
      payload: JSON.stringify({ event: 'retain.completed' }),
      webhook_id: options.webhookId ?? 'wh-1',
      http_config: {
        method: 'POST',
        timeout_seconds: 30,
        headers: { Authorization: options.auth },
        params: {},
      },
    },
    next_retry_at: null,
    serialization_key: null,
  }
}

function bankArchiveEntries(options: {
  documents: Array<{ id: string; original_text?: string; deleted?: boolean }>
  webhook?: Record<string, unknown>
  operations?: Record<string, unknown>[]
  banks?: unknown[]
}): Map<string, Uint8Array> {
  const encoder = new TextEncoder()
  const manifest = {
    schema_version: 1,
    source_bank_id: 'bank-1',
    exported_at: '2026-12-30T10:00:00Z',
    archive_type: 'bank',
    document_count: options.documents.length,
    fact_count: 1,
    observation_count: 0,
    mental_model_count: 1,
    knowledge_page_count: 1,
    directive_count: 1,
    webhook_count: options.webhook === undefined ? 0 : 1,
    attachment_count: 1,
    operation_count: options.operations?.length ?? 0,
    includes_history: true,
    scope: { data: true, bank_config: true, history: true },
  }
  const entries = new Map<string, Uint8Array>()
  entries.set('manifest.json', encoder.encode(JSON.stringify(manifest)))
  options.documents.forEach((document, index) => {
    const full = {
      id: document.id,
      original_text: document.original_text ?? 'memory',
      ...(document.deleted === true ? { deleted: true } : {}),
    }
    entries.set(
      `documents/${String(index).padStart(6, '0')}.json`,
      encoder.encode(JSON.stringify(full)),
    )
  })
  entries.set('observations.json', encoder.encode('[]'))
  entries.set(
    'banks.json',
    encoder.encode(JSON.stringify(options.banks ?? [{ bank_id: 'bank-1' }])),
  )
  entries.set('directives.json', encoder.encode(JSON.stringify([{ id: 'dir-1' }])))
  entries.set('mental_models.json', encoder.encode(JSON.stringify([{ id: 'mm-1' }])))
  entries.set('mental_model_history.json', encoder.encode('[]'))
  entries.set('knowledge_pages.json', encoder.encode(JSON.stringify([{ id: 'page-1' }])))
  entries.set('attachments.json', encoder.encode(JSON.stringify([{ entry: 'blobs/000000.bin' }])))
  entries.set('blobs/000000.bin', new Uint8Array([1, 2, 3]))
  entries.set('history/audit_log.json', encoder.encode('[]'))
  entries.set('history/llm_requests.json', encoder.encode('[]'))
  if (options.webhook !== undefined) {
    entries.set('webhooks.json', encoder.encode(JSON.stringify([options.webhook])))
  }
  entries.set(
    'data/async_operations.json',
    encoder.encode(JSON.stringify(options.operations ?? [])),
  )
  return entries
}

async function buildBankGeneration(options: {
  store: MemoryCredentialStore
  sidecar: WebhookDeliverySidecar
  documents: Array<{ id: string; original_text?: string; deleted?: boolean }>
  webhook?: Record<string, unknown>
  operations?: Record<string, unknown>[]
  banks?: unknown[]
  parent?: GenerationBuild['snapshot']
  mutationCount?: number
  existingHistory?: OperationHistoryArtifact
  writer?: string
  writerGeneration?: number
  createdAt?: string
}): Promise<GenerationBuild> {
  const sanitized = await sanitizeTransferBackup({
    entries: bankArchiveEntries(options),
    bankId: 'bank-1',
    clusterId: 'home',
    sidecar: options.sidecar,
    ...(options.existingHistory === undefined
      ? {}
      : { existingOperationHistory: options.existingHistory }),
  })
  return buildGeneration({
    banks: [{ bankId: 'bank-1', sanitized }],
    writerNodeId: options.writer ?? 'pc-1',
    writerGeneration: options.writerGeneration ?? 1,
    ...(options.parent === undefined ? {} : { parent: options.parent }),
    ...(options.mutationCount === undefined ? {} : { mutationCount: options.mutationCount }),
    ...(options.existingHistory === undefined
      ? {}
      : { existingOperationHistory: options.existingHistory }),
    ...(options.createdAt === undefined ? {} : { createdAt: options.createdAt }),
  })
}

function makePublisher(options: {
  root: string
  remote: string
  store: MemoryCredentialStore
  branch?: string
}): GenerationPublisher {
  return new GenerationPublisher({
    repoDir: join(options.root, 'writer.git'),
    stateDir: join(options.root, 'state'),
    remote: options.remote,
    branch: options.branch ?? 'main',
    readSentinels: async () => sidecarSentinels(options.store),
  })
}

class FakeRuntime implements ActivationRuntime {
  readonly events: string[] = []
  readonly imports: Array<{ bankId: string; entries: ReadonlyMap<string, Uint8Array> }> = []
  readonly hindsightRows: Record<string, unknown>[] = []
  readonly queueRows: Record<string, unknown>[] = []
  readonly workerDeliveries: Record<string, unknown>[] = []
  expected: ExpectedComposition | undefined
  gatewayOpen = false
  exportEnabled = false
  closed = false

  async startClosed(_input: { instanceId: string }): Promise<void> {
    this.events.push('startClosed')
    this.closed = false
  }

  async importBank(input: { bankId: string; archive: Uint8Array }): Promise<void> {
    this.events.push(`import:${input.bankId}`)
    const entries = unpackArchive(input.archive)
    this.imports.push({ bankId: input.bankId, entries })
    const ops = entries.get('data/async_operations.json')
    if (ops !== undefined) {
      const parsed = JSON.parse(new TextDecoder().decode(ops)) as Record<string, unknown>[]
      this.hindsightRows.push(...parsed)
    }
  }

  async verifyComposition(
    expected: ExpectedComposition,
  ): Promise<{ ok: boolean; errors?: string[] }> {
    this.events.push('verifyComposition')
    this.expected = expected
    return { ok: true }
  }

  async openGateway(): Promise<void> {
    this.events.push('openGateway')
    this.gatewayOpen = true
  }

  async enableExportPush(): Promise<void> {
    this.events.push('enableExportPush')
    this.exportEnabled = true
  }

  async close(): Promise<void> {
    this.events.push('close')
    this.closed = true
    this.gatewayOpen = false
  }
}

class FakeWebhookApi implements HindsightWebhookApi {
  readonly created: Array<{ bankId: string; input: HindsightWebhookInput; id: string }> = []
  readonly updated: Array<{ bankId: string; id: string; input: HindsightWebhookInput }> = []
  readonly deliveries: string[] = []
  private sequence = 0

  async createWebhook(bankId: string, input: HindsightWebhookInput): Promise<{ id: string }> {
    const id = `api-wh-${++this.sequence}`
    this.created.push({ bankId, input, id })
    if (input.enabled) this.deliveries.push(id)
    return { id }
  }

  async updateWebhook(
    bankId: string,
    webhookId: string,
    input: HindsightWebhookInput,
  ): Promise<{ id: string }> {
    this.updated.push({ bankId, id: webhookId, input })
    if (input.enabled) this.deliveries.push(webhookId)
    return { id: webhookId }
  }
}

function makeActivationService(input: {
  root: string
  stateDirName: string
  mirror: FollowerMirror
  runtime: FakeRuntime
  sidecar: WebhookDeliverySidecar
  webhookApi: FakeWebhookApi
  mergeApi?: HindsightDocumentMergeApi
  resolveCommonAncestor?: HindsightActivationOptions['resolveCommonAncestor']
  localCandidates?: HindsightActivationOptions['localCandidates']
}): HindsightActivationService {
  return new HindsightActivationService({
    clusterId: 'home',
    nodeId: 'pc-1',
    writerGeneration: 1,
    stateDir: join(input.root, input.stateDirName),
    mirror: input.mirror,
    runtime: input.runtime,
    sidecar: input.sidecar,
    webhookApi: input.webhookApi,
    ...(input.mergeApi === undefined ? {} : { mergeApi: input.mergeApi }),
    ...(input.resolveCommonAncestor === undefined
      ? {}
      : { resolveCommonAncestor: input.resolveCommonAncestor }),
    ...(input.localCandidates === undefined ? {} : { localCandidates: input.localCandidates }),
  })
}

describe('Hindsight remote backup, restore and Settings integration', () => {
  it('publishes a sanitized full backup across rotation and deletion without credential leakage', async () => {
    const root = tempDir()
    const remote = join(root, 'remote.git')
    initRemote(remote)
    const store = new MemoryCredentialStore()
    const sidecar = new WebhookDeliverySidecar(store)
    const publisher = makePublisher({ root, remote, store })

    const first = await buildBankGeneration({
      store,
      sidecar,
      documents: [{ id: 'doc-1', original_text: 'first memory' }],
      webhook: webhookRow({
        url: OLD_URL,
        secret: OLD_SECRET,
        headers: { Authorization: OLD_AUTH },
      }),
      operations: [
        webhookOperationRow({
          id: 'op-pending-old',
          status: 'pending',
          secret: OLD_SECRET,
          url: OLD_URL,
          auth: OLD_AUTH,
          retryCount: 2,
          eventId: 'evt-old',
        }),
        webhookOperationRow({
          id: 'op-finished-old',
          status: 'completed',
          secret: OLD_SECRET,
          url: OLD_URL,
          auth: OLD_AUTH,
          errorMessage: `delivered with ${OLD_SECRET}`,
        }),
      ],
      mutationCount: 1,
      createdAt: '2026-12-30T10:00:00Z',
    })
    const published1 = await publisher.publish(first)
    expect(published1.status).toBe('published')
    const commit1 = must(published1.commit, 'first generation commit')
    expect(gitOk(['--git-dir', remote, 'rev-parse', 'refs/heads/main'])).toBe(commit1)

    const second = await buildBankGeneration({
      store,
      sidecar,
      documents: [{ id: 'doc-1', original_text: 'second memory' }],
      webhook: webhookRow({
        url: NEW_URL,
        secret: NEW_SECRET,
        headers: { Authorization: NEW_AUTH },
      }),
      operations: [
        webhookOperationRow({
          id: 'op-processing-new',
          status: 'processing',
          secret: NEW_SECRET,
          url: NEW_URL,
          auth: NEW_AUTH,
          retryCount: 1,
          eventId: 'evt-new',
        }),
        webhookOperationRow({
          id: 'op-finished-rotated',
          status: 'completed',
          secret: NEW_SECRET,
          url: NEW_URL,
          auth: NEW_AUTH,
          errorMessage: `done ${NEW_SECRET}`,
        }),
      ],
      parent: first.snapshot,
      mutationCount: 2,
      existingHistory: first.operationHistory,
      createdAt: '2026-12-30T10:05:00Z',
    })
    const rotatedPayload = await sidecar.readPayload()
    expect(Object.values(rotatedPayload.deliveries)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          url: OLD_URL,
          secret: OLD_SECRET,
          httpConfig: expect.objectContaining({ headers: { Authorization: OLD_AUTH } }),
        }),
        expect.objectContaining({
          url: NEW_URL,
          secret: NEW_SECRET,
          httpConfig: expect.objectContaining({ headers: { Authorization: NEW_AUTH } }),
        }),
      ]),
    )
    expect(rotatedPayload.redactionRegistry).toEqual(
      expect.arrayContaining([OLD_SECRET, NEW_SECRET, OLD_URL, NEW_URL, OLD_AUTH, NEW_AUTH]),
    )
    expect(second.manifest.banks[0]?.webhooks).toHaveLength(1)
    expect(second.manifest.banks[0]?.webhooks[0]).toMatchObject({
      id: 'wh-1',
      bankId: 'bank-1',
      enabled: true,
      eventTypes: ['retain.completed', 'consolidation.completed'],
    })
    const secondManifestText = JSON.stringify(second.manifest)
    for (const sentinel of ALL_SENTINELS) expect(secondManifestText).not.toContain(sentinel)
    const published2 = await publisher.publish(second)
    expect(published2.status).toBe('published')
    const commit2 = must(published2.commit, 'second generation commit')
    expect(gitOk(['--git-dir', remote, 'rev-parse', `${commit2}^`])).toBe(commit1)
    expect(gitOk(['--git-dir', remote, 'rev-parse', 'refs/heads/main'])).toBe(commit2)
    expect(second.manifest.snapshot.parentId).toBe(first.snapshot.generationId)
    gitOk(['--git-dir', remote, 'update-ref', 'refs/heads/rotate', commit2])

    const third = await buildBankGeneration({
      store,
      sidecar,
      documents: [{ id: 'doc-1', original_text: 'third memory' }],
      operations: [
        webhookOperationRow({
          id: 'op-finished-retired',
          status: 'completed',
          secret: OLD_SECRET,
          url: OLD_URL,
          auth: OLD_AUTH,
          eventId: 'evt-retired',
          errorMessage: `retired ${OLD_SECRET} and ${NEW_SECRET}`,
        }),
      ],
      parent: second.snapshot,
      mutationCount: 3,
      existingHistory: second.operationHistory,
      createdAt: '2026-12-30T10:10:00Z',
    })
    expect(third.manifest.banks[0]?.webhooks).toEqual([])
    expect(third.manifest.operationHistory.count).toBe(2)
    const published3 = await publisher.publish(third)
    expect(published3.status).toBe('published')
    const commit3 = must(published3.commit, 'third generation commit')
    expect(gitOk(['--git-dir', remote, 'rev-parse', `${commit3}^`])).toBe(commit2)
    expect(gitOk(['--git-dir', remote, 'rev-parse', 'refs/heads/main'])).toBe(commit3)
    expect(await listGenerationCommits(join(root, 'writer.git'), 'refs/heads/main')).toEqual([
      commit3,
      commit2,
      commit1,
    ])

    const current = await readGenerationAtCommit(join(root, 'writer.git'), commit3)
    expect(current.files.has(GENERATION_MANIFEST_FILE)).toBe(true)
    expect(current.manifest.banks[0]?.webhooks).toEqual([])
    expect(current.manifest.operationHistory).toMatchObject({ count: 2 })
    const historyBytes = must(current.files.get('operation-history.json'), 'operation history')
    const historyText = new TextDecoder().decode(historyBytes)
    const artifact = JSON.parse(historyText) as OperationHistoryArtifact
    expect(artifact.entries).toHaveLength(2)
    const pendingEntry = must(
      artifact.entries.find((entry) => entry.operationId === 'op-pending-old'),
      'pending history entry',
    )
    expect(pendingEntry).toMatchObject({
      operationId: 'op-pending-old',
      bankId: 'bank-1',
      taskType: 'webhook_delivery',
      status: 'pending',
      createdAt: '2026-12-30T09:10:00Z',
      updatedAt: '2026-12-30T09:11:00Z',
      completedAt: null,
      attempts: 3,
      webhookId: 'wh-1',
      eventId: 'evt-old',
      summary: { errorMessage: expect.stringContaining('[REDACTED:webhook]') },
    })
    const processingEntry = must(
      artifact.entries.find((entry) => entry.operationId === 'op-processing-new'),
      'processing history entry',
    )
    expect(processingEntry).toMatchObject({
      operationId: 'op-processing-new',
      bankId: 'bank-1',
      taskType: 'webhook_delivery',
      status: 'processing',
      attempts: 2,
      webhookId: 'wh-1',
      eventId: 'evt-new',
      summary: { errorMessage: expect.stringContaining('[REDACTED:webhook]') },
    })
    for (const sentinel of ALL_SENTINELS) expect(historyText).not.toContain(sentinel)
    expect(JSON.stringify(artifact.entries)).not.toContain(OLD_SECRET)
    expect(JSON.stringify(artifact.entries)).not.toContain(NEW_SECRET)

    const opsPath = must(
      [...current.files.keys()].find((path) => path.endsWith('/data/async_operations.json')),
      'sanitized operations file',
    )
    const opsText = new TextDecoder().decode(must(current.files.get(opsPath), 'operations bytes'))
    const ops = JSON.parse(opsText) as Array<Record<string, unknown>>
    expect(ops.map((row) => row.operation_id)).toEqual(['op-finished-retired'])
    expect(ops.every((row) => row.status !== 'pending' && row.status !== 'processing')).toBe(true)
    expect(ops.every((row) => row.task_payload === undefined)).toBe(true)
    expect(opsText).toContain('[REDACTED:webhook]')
    for (const sentinel of ALL_SENTINELS) expect(opsText).not.toContain(sentinel)
    expect([...current.files.keys()].some((path) => path.endsWith('webhooks.json'))).toBe(false)

    const archivedFirst = await readGenerationAtCommit(join(root, 'writer.git'), commit1)
    const firstOpsPath = must(
      [...archivedFirst.files.keys()].find((path) => path.endsWith('/data/async_operations.json')),
      'first generation operations file',
    )
    const firstOpsText = new TextDecoder().decode(
      must(archivedFirst.files.get(firstOpsPath), 'first operations bytes'),
    )
    const firstOps = JSON.parse(firstOpsText) as Array<Record<string, unknown>>
    expect(firstOps.map((row) => row.operation_id)).toEqual(['op-finished-old'])
    expect(firstOpsText).toContain('[REDACTED:webhook]')
    expect(firstOpsText).not.toContain(OLD_SECRET)

    const gitBytes = allGitBytes(remote).toString('utf8')
    const writerGitBytes = allGitBytes(join(root, 'writer.git')).toString('utf8')
    const retainedText = readTreeText(join(root, 'state', 'retained'))
    for (const sentinel of ALL_SENTINELS) {
      expect(gitBytes).not.toContain(sentinel)
      expect(writerGitBytes).not.toContain(sentinel)
      expect(retainedText).not.toContain(sentinel)
    }
    expect(gitBytes).not.toContain('webhooks.json')
    expect(gitBytes).not.toContain('redactionRegistry')
    expect(retainedText).not.toContain('webhooks.json')
    expect(retainedText).not.toContain('redactionRegistry')
    expect(publisher.listRetained()).toHaveLength(3)

    const finalPayload = await sidecar.readPayload()
    expect(Object.values(finalPayload.deliveries)).toHaveLength(2)
    expect(finalPayload.redactionRegistry).toEqual(
      expect.arrayContaining([OLD_SECRET, NEW_SECRET, OLD_URL, NEW_URL, OLD_AUTH, NEW_AUTH]),
    )
    expect(JSON.stringify(finalPayload)).toContain(OLD_SECRET)
    expect(JSON.stringify(finalPayload)).toContain(NEW_SECRET)
  })

  it('restores a published generation with matching or missing protected webhook sidecar entries', async () => {
    const root = tempDir()
    const remote = join(root, 'remote.git')
    initRemote(remote)
    const store = new MemoryCredentialStore()
    const sidecar = new WebhookDeliverySidecar(store)
    const publisher = makePublisher({ root, remote, store })
    const generation = await buildBankGeneration({
      store,
      sidecar,
      documents: [{ id: 'doc-1', original_text: 'restored memory' }],
      webhook: webhookRow({
        url: NEW_URL,
        secret: NEW_SECRET,
        headers: { Authorization: NEW_AUTH },
      }),
      operations: [
        webhookOperationRow({
          id: 'op-pending',
          status: 'pending',
          secret: NEW_SECRET,
          url: NEW_URL,
          auth: NEW_AUTH,
          retryCount: 2,
          errorMessage: `retrying ${NEW_SECRET}`,
        }),
        webhookOperationRow({
          id: 'op-processing',
          status: 'processing',
          secret: NEW_SECRET,
          url: NEW_URL,
          auth: NEW_AUTH,
          retryCount: 1,
          errorMessage: `processing ${NEW_SECRET}`,
        }),
        webhookOperationRow({
          id: 'op-finished',
          status: 'completed',
          secret: NEW_SECRET,
          url: NEW_URL,
          auth: NEW_AUTH,
          errorMessage: `done ${NEW_SECRET}`,
        }),
      ],
      mutationCount: 1,
    })
    const published = await publisher.publish(generation)
    expect(published.status).toBe('published')

    const runtimeMatching = new FakeRuntime()
    const webhookApiMatching = new FakeWebhookApi()
    const matching = makeActivationService({
      root,
      stateDirName: 'state-matching',
      mirror: new FollowerMirror({
        repoDir: join(root, 'mirror-matching.git'),
        remote,
        branch: 'main',
      }),
      runtime: runtimeMatching,
      sidecar,
      webhookApi: webhookApiMatching,
    })
    const matchingResult = await matching.activate()
    expect(matchingResult.status).toBe('ready')
    expect(matchingResult.source).toBe('remote')
    expect(matchingResult.historyEntries).toBe(2)
    expect(runtimeMatching.events).toEqual([
      'startClosed',
      'import:bank-1',
      'verifyComposition',
      'openGateway',
      'enableExportPush',
    ])
    expect(runtimeMatching.gatewayOpen).toBe(true)
    expect(runtimeMatching.exportEnabled).toBe(true)
    expect(runtimeMatching.expected).toMatchObject({ inertOperations: 2 })
    const matchedImport = must(runtimeMatching.imports[0], 'matching import')
    expect(matchedImport.bankId).toBe('bank-1')
    expect(matchedImport.entries.has('webhooks.json')).toBe(false)
    const matchedOps = JSON.parse(
      new TextDecoder().decode(matchedImport.entries.get('data/async_operations.json')),
    ) as Array<Record<string, unknown>>
    expect(matchedOps.map((row) => row.operation_id)).toEqual(['op-finished'])
    expect(matchedOps.every((row) => row.status !== 'pending' && row.status !== 'processing')).toBe(
      true,
    )
    expect(matchedOps[0]?.task_payload).toBeUndefined()
    expect(runtimeMatching.queueRows).toHaveLength(0)
    expect(runtimeMatching.workerDeliveries).toHaveLength(0)
    expect(
      runtimeMatching.hindsightRows.some(
        (row) => row.status === 'pending' || row.status === 'processing',
      ),
    ).toBe(false)
    const matchingHistory = new OperationHistoryStore(join(root, 'state-matching')).load()
    expect(
      matchingHistory.entries.map((entry) => [entry.operationId, entry.status, entry.attempts]),
    ).toEqual([
      ['op-pending', 'pending', 3],
      ['op-processing', 'processing', 2],
    ])
    const matchingHistoryText = JSON.stringify(matchingHistory)
    for (const sentinel of [NEW_SECRET, NEW_URL, NEW_AUTH, NEW_QUERY]) {
      expect(matchingHistoryText).not.toContain(sentinel)
    }
    expect(matchingHistoryText).toContain('[REDACTED:webhook]')
    expect(matchingResult.webhooks).toEqual([
      expect.objectContaining({ bankId: 'bank-1', webhookId: 'wh-1', status: 'attached' }),
    ])
    expect(webhookApiMatching.created).toHaveLength(1)
    expect(webhookApiMatching.updated).toHaveLength(0)
    expect(webhookApiMatching.deliveries).toHaveLength(1)
    expect(webhookApiMatching.created[0]?.input).toMatchObject({
      url: NEW_URL,
      secret: NEW_SECRET,
      enabled: true,
      eventTypes: ['retain.completed', 'consolidation.completed'],
      httpConfig: {
        method: 'POST',
        timeout_seconds: 30,
        headers: { Authorization: NEW_AUTH },
        params: {},
      },
    })
    expect(
      new OperationHistoryStore(join(root, 'state-matching'))
        .list()
        .map((entry) => [entry.operationId, entry.status]),
    ).toEqual([
      ['op-pending', 'pending'],
      ['op-processing', 'processing'],
    ])

    const missingSidecar = new WebhookDeliverySidecar(new MemoryCredentialStore())
    const runtimeMissing = new FakeRuntime()
    const webhookApiMissing = new FakeWebhookApi()
    const missing = makeActivationService({
      root,
      stateDirName: 'state-missing',
      mirror: new FollowerMirror({
        repoDir: join(root, 'mirror-missing.git'),
        remote,
        branch: 'main',
      }),
      runtime: runtimeMissing,
      sidecar: missingSidecar,
      webhookApi: webhookApiMissing,
    })
    const missingResult = await missing.activate()
    expect(missingResult.status).toBe('ready')
    expect(runtimeMissing.gatewayOpen).toBe(true)
    expect(runtimeMissing.expected).toMatchObject({ inertOperations: 2 })
    expect(missingResult.webhooks).toHaveLength(1)
    expect(missingResult.webhooks[0]).toMatchObject({
      bankId: 'bank-1',
      webhookId: 'wh-1',
      status: 'missing-reference',
      reason: expect.stringContaining('protected delivery configuration'),
    })
    expect(webhookApiMissing.created).toHaveLength(0)
    expect(webhookApiMissing.updated).toHaveLength(0)
    expect(webhookApiMissing.deliveries).toHaveLength(0)
    expect(runtimeMissing.queueRows).toHaveLength(0)
    expect(runtimeMissing.workerDeliveries).toHaveLength(0)
    expect(
      new OperationHistoryStore(join(root, 'state-missing'))
        .list()
        .map((entry) => [entry.operationId, entry.status]),
    ).toEqual([
      ['op-pending', 'pending'],
      ['op-processing', 'processing'],
    ])
    for (const sentinel of [NEW_SECRET, OLD_SECRET, NEW_URL, NEW_AUTH]) {
      expect(JSON.stringify(missingResult.webhooks)).not.toContain(sentinel)
    }
  })

  it('merges only genuinely new losing documents and keeps serving when the merge fails', async () => {
    const root = tempDir()
    const remote = join(root, 'remote.git')
    initRemote(remote)
    const remoteStore = new MemoryCredentialStore()
    const remoteSidecar = new WebhookDeliverySidecar(remoteStore)
    const publisher = makePublisher({ root, remote, store: remoteStore })
    const ancestor = await buildBankGeneration({
      store: new MemoryCredentialStore(),
      sidecar: new WebhookDeliverySidecar(new MemoryCredentialStore()),
      documents: [
        { id: 'doc-shared', original_text: 'ancestor version' },
        { id: 'doc-deleted-by-winner', original_text: 'was in ancestor' },
      ],
      mutationCount: 1,
    })
    const winner = await buildBankGeneration({
      store: remoteStore,
      sidecar: remoteSidecar,
      documents: [
        { id: 'doc-shared', original_text: 'winner version' },
        { id: 'doc-winner', original_text: 'only winner' },
      ],
      writer: 'pc-remote',
      mutationCount: 5,
    })
    const published = await publisher.publish(winner)
    expect(published.status).toBe('published')

    const loserStore = new MemoryCredentialStore()
    const loserSidecar = new WebhookDeliverySidecar(loserStore)
    const loser = await buildBankGeneration({
      store: loserStore,
      sidecar: loserSidecar,
      documents: [
        { id: 'doc-new', original_text: 'new unique document' },
        { id: 'doc-shared', original_text: 'loser conflicting edit' },
        { id: 'doc-deleted-by-winner', original_text: 'loser unchanged ancestor' },
        { id: 'doc-loser-deleted', deleted: true, original_text: 'deleted in loser' },
        { id: 'doc-winner', original_text: 'loser conflicting copy' },
      ],
      banks: [{ bank_id: 'bank-1', config: 'loser-config-marker' }],
      webhook: webhookRow({
        url: LEAK_URL,
        secret: LEAK_SECRET,
        headers: { Authorization: 'Bearer sentinel-integration-loser-header' },
      }),
      mutationCount: 1,
    })
    expect([...loser.files.keys()].some((path) => path.endsWith('/knowledge_pages.json'))).toBe(
      true,
    )
    expect([...loser.files.keys()].some((path) => path.endsWith('/mental_models.json'))).toBe(true)
    const loserFilesText = [...loser.files.values()]
      .map((bytes) => new TextDecoder().decode(bytes))
      .join('\n')
    expect(loserFilesText).toContain('loser-config-marker')
    expect(loserFilesText).not.toContain(LEAK_SECRET)
    expect(loserFilesText).not.toContain(LEAK_URL)

    const imported: Array<{
      bankId: string
      documentConflict: string
      entries: ReadonlyMap<string, Uint8Array>
    }> = []
    const mergeApi: HindsightDocumentMergeApi = {
      async importDocuments(input) {
        imported.push({
          bankId: input.bankId,
          documentConflict: input.documentConflict,
          entries: unpackArchive(input.archive),
        })
        return { documentsImported: 1 }
      },
    }
    const localCandidate = {
      files: loser.files,
      manifest: loser.manifest,
      queuePath: join(root, 'local-queue'),
    }
    const runtime = new FakeRuntime()
    const service = makeActivationService({
      root,
      stateDirName: 'state-merge',
      mirror: new FollowerMirror({
        repoDir: join(root, 'mirror-merge.git'),
        remote,
        branch: 'main',
      }),
      runtime,
      sidecar: new WebhookDeliverySidecar(new MemoryCredentialStore()),
      webhookApi: new FakeWebhookApi(),
      mergeApi,
      resolveCommonAncestor: async () => ancestor,
      localCandidates: async () => [localCandidate],
    })
    const result = await service.activate()
    expect(result.status).toBe('ready')
    expect(result.source).toBe('remote')
    expect(result.quarantinedLocalGenerations).toHaveLength(1)
    expect(result.mergeOutcomes).toEqual([
      expect.objectContaining({
        status: 'merged',
        documentIds: ['doc-new'],
        importedDocuments: 1,
        manualQueueRequired: false,
      }),
    ])
    expect(imported).toHaveLength(1)
    const importedArchive = must(imported[0], 'imported merge archive')
    expect(importedArchive).toMatchObject({ bankId: 'bank-1', documentConflict: 'skip' })
    expect([...importedArchive.entries.keys()].sort()).toEqual([
      'documents/000000.json',
      'manifest.json',
    ])
    const importedManifest = JSON.parse(
      new TextDecoder().decode(
        must(importedArchive.entries.get('manifest.json'), 'import manifest'),
      ),
    ) as Record<string, unknown>
    expect(importedManifest).toMatchObject({
      source_bank_id: 'bank-1',
      archive_type: 'bank',
      document_count: 1,
      webhook_count: 0,
      scope: { data: true, bank_config: false, history: false },
    })
    const importedDoc = JSON.parse(
      new TextDecoder().decode(
        must(importedArchive.entries.get('documents/000000.json'), 'imported document'),
      ),
    ) as Record<string, unknown>
    expect(importedDoc).toMatchObject({ id: 'doc-new', original_text: 'new unique document' })
    const importedText = [...importedArchive.entries.values()]
      .map((bytes) => new TextDecoder().decode(bytes))
      .join('\n')
    for (const forbidden of [
      'doc-shared',
      'doc-deleted-by-winner',
      'doc-loser-deleted',
      'doc-winner',
      'page-1',
      'mm-1',
      'loser-config-marker',
      LEAK_SECRET,
      LEAK_URL,
      '"deleted":true',
    ]) {
      expect(importedText).not.toContain(forbidden)
    }

    const retainedText = readTreeText(join(root, 'state-merge'))
    expect(retainedText).not.toContain(LEAK_SECRET)
    expect(retainedText).not.toContain(LEAK_URL)
    expect(JSON.stringify(await loserSidecar.readPayload())).toContain(LEAK_SECRET)

    const failedRuntime = new FakeRuntime()
    const failed = makeActivationService({
      root,
      stateDirName: 'state-merge-fail',
      mirror: new FollowerMirror({
        repoDir: join(root, 'mirror-merge-fail.git'),
        remote,
        branch: 'main',
      }),
      runtime: failedRuntime,
      sidecar: new WebhookDeliverySidecar(new MemoryCredentialStore()),
      webhookApi: new FakeWebhookApi(),
      mergeApi: {
        async importDocuments() {
          throw new Error('merge endpoint down')
        },
      },
      resolveCommonAncestor: async () => ancestor,
      localCandidates: async () => [localCandidate],
    })
    const failedResult = await failed.activate()
    expect(failedResult.status).toBe('ready')
    expect(failedRuntime.gatewayOpen).toBe(true)
    expect(failedResult.quarantinedLocalGenerations).toHaveLength(1)
    expect(failedResult.mergeOutcomes).toEqual([
      expect.objectContaining({
        status: 'failed',
        error: 'merge endpoint down',
        importedDocuments: 0,
        manualQueueRequired: false,
      }),
    ])
  })
})

function setupSettingsJourney(standalone = false) {
  const root = tempDir()
  const logs: string[] = []
  const h = makeWorkflowHarness(root, { standalone, log: (line) => logs.push(line) })
  if (!standalone && h.cluster !== undefined) h.cluster.entry = undefined
  const api = createWorkflowClientApi(h.workflow)
  const opened: string[] = []
  const store = createHindsightSettingsStore(api, {
    pollIntervalMs: 0,
    openPage: (url) => {
      opened.push(url)
      return { opened: true }
    },
  })
  cleanups.push(() => store.stop())
  return { root, h, api, store, opened, logs }
}

describe('Hindsight Settings first-run, owner confirmation, recovery and standalone journey', () => {
  it('runs validation, credentials, owner approval, initialization, reconfigure, recovery and read-only checks', async () => {
    const { h, api, store, opened, logs } = setupSettingsJourney()
    await store.refresh()
    expect(store.getSnapshot().status?.state).toBe('first-run')
    store.openWizard('setup')
    await store.refreshCredentials()
    expect(store.getSnapshot().savedDraft.repository).toBe('')
    expect(store.getSnapshot().draft.repository).toBe('')

    const invalidUrls = [
      'https://owner:sentinel-integration-pass@github.com/acme/memory.git',
      'https://github.com/acme/memory.git?token=sentinel-integration-token',
      'https://github.com/acme/memory.git#sentinel-integration-fragment',
    ]
    for (const url of invalidUrls) {
      store.editDraft('repository', url)
      store.editDraft('branch', 'main')
      expect(await store.nextWizardStep()).toBe(false)
      expect(store.getSnapshot().step).toBe('repository')
      expect(store.getSnapshot().draft.repository).toBe(url)
      expect(store.getSnapshot().draftErrors.repository).toBeDefined()
      expect(h.broker.beginCalls).toHaveLength(0)
      expect(opened).toHaveLength(0)
      expect(store.getSnapshot().owner).toBeUndefined()
      await expect(
        h.workflow.beginOwnerApproval({
          operation: 'initialize',
          settings: { ...VALID_SETTINGS, remote: { url, branch: 'main' } },
          expectedRevision: 0,
        }),
      ).rejects.toMatchObject({ code: 'invalid-request' })
      expect(h.broker.beginCalls).toHaveLength(0)
      expect(JSON.stringify(h.broker.beginCalls)).not.toContain('sentinel-integration-')
    }
    const logText = logs.join('\n')
    for (const invalidValue of [
      'sentinel-integration-pass',
      'sentinel-integration-token',
      'sentinel-integration-fragment',
    ]) {
      expect(logText).not.toContain(invalidValue)
    }

    store.editDraft('repository', 'git@github.com:acme/memory.git')
    store.editDraft('branch', 'main')
    store.editDraft('scheduleMinutes', 15)
    expect(await store.nextWizardStep()).toBe(true)
    expect(store.getSnapshot().step).toBe('credentials')
    expect(store.getSnapshot().draft).toEqual({
      repository: 'git@github.com:acme/memory.git',
      branch: 'main',
      scheduleMinutes: 15,
    })
    expect(await store.nextWizardStep()).toBe(false)
    expect(store.getSnapshot().step).toBe('credentials')
    expect(store.getSnapshot().wizardError?.code).toBe('credentials-required')

    store.openCredentialDialog()
    await store.refreshCredentials()
    store.beginCredentialEdit('llm')
    store.setCredentialValue('sentinel-integration-llm')
    await store.submitCredential()
    expect(store.getSnapshot().owner?.state).toBe('waiting')
    expect(h.credentials.values.has('llm')).toBe(false)
    expect(h.broker.beginCalls.at(-1)).toMatchObject({
      action: 'hindsight.credential.write',
      credentialKind: 'llm',
      credentialMode: 'set',
      revision: 0,
    })
    expect(JSON.stringify(h.broker.beginCalls)).not.toContain('sentinel-integration-llm')
    expect(opened).toHaveLength(1)
    expect(store.getSnapshot().credentialValue).toBe('sentinel-integration-llm')
    await store.cancelOwnerApproval()
    expect(store.getSnapshot().owner).toBeUndefined()
    expect(store.getSnapshot().credentialValue).toBe('')
    expect(h.credentials.values.has('llm')).toBe(false)
    expect(store.getSnapshot().step).toBe('credentials')
    expect(store.getSnapshot().draft.repository).toBe('git@github.com:acme/memory.git')

    for (const outcome of ['deny', 'expire'] as const) {
      store.beginCredentialEdit('llm')
      store.setCredentialValue('sentinel-integration-llm')
      await store.submitCredential()
      const owner = must(store.getSnapshot().owner, `${outcome} owner request`)
      if (outcome === 'deny') h.broker.deny(owner.requestId)
      else h.broker.expire(owner.requestId)
      await store.refreshOwner()
      expect(store.getSnapshot().owner?.state).toBe(outcome === 'deny' ? 'denied' : 'expired')
      expect(store.getSnapshot().credentialValue).toBe('')
      expect(h.credentials.values.has('llm')).toBe(false)
      expect(store.getSnapshot().draft.repository).toBe('git@github.com:acme/memory.git')
    }

    let releaseWrite: (() => void) | undefined
    h.credentials.writeGate = new Promise<void>((resolve) => {
      releaseWrite = resolve
    })
    store.beginCredentialEdit('llm')
    store.setCredentialValue('sentinel-integration-llm')
    await store.submitCredential()
    const llmOwner = must(store.getSnapshot().owner, 'llm owner request')
    const llmAttempts = h.credentials.writes.length
    h.broker.approve(llmOwner.requestId)
    const applying = store.refreshOwner()
    await delay(0)
    expect(store.getSnapshot().owner?.state).toBe('applying')
    await store.refreshOwner()
    expect(h.credentials.writes.length).toBe(llmAttempts + 1)
    releaseWrite?.()
    await applying
    h.credentials.writeGate = undefined
    expect(store.getSnapshot().owner).toBeUndefined()
    expect(store.getSnapshot().credentialValue).toBe('')
    expect(h.credentials.values.get('llm')).toBe('sentinel-integration-llm')
    expect(store.getSnapshot().notice?.text).toContain('The credential was saved')
    expect(JSON.stringify(store.getSnapshot())).not.toContain('sentinel-integration-llm')

    store.beginCredentialEdit('git')
    expect(store.getSnapshot().credentialEditMode).toBe('set')
    store.setCredentialValue('sentinel-integration-git')
    await store.submitCredential()
    const gitOwner = must(store.getSnapshot().owner, 'git owner request')
    h.broker.approve(gitOwner.requestId)
    await store.refreshOwner()
    expect(h.credentials.values.get('git')).toBe('sentinel-integration-git')

    store.beginCredentialEdit('llm')
    expect(store.getSnapshot().credentialEditMode).toBe('replace')
    expect(store.getSnapshot().credentialValue).toBe('')
    store.setCredentialValue('sentinel-integration-llm-2')
    await store.submitCredential()
    const replaceOwner = must(store.getSnapshot().owner, 'replace owner request')
    expect(h.broker.beginCalls.at(-1)).toMatchObject({ credentialMode: 'replace' })
    h.broker.approve(replaceOwner.requestId)
    await store.refreshOwner()
    expect(h.credentials.values.get('llm')).toBe('sentinel-integration-llm-2')
    await store.closeCredentialDialog()
    for (const secret of [
      'sentinel-integration-llm',
      'sentinel-integration-llm-2',
      'sentinel-integration-git',
    ]) {
      expect(logs.join('\n')).not.toContain(secret)
    }
    expect(store.getSnapshot().credentialDialogOpen).toBe(false)
    expect(store.getSnapshot().step).toBe('credentials')
    expect(await store.nextWizardStep()).toBe(true)
    expect(store.getSnapshot().step).toBe('summary')

    h.setInitializeResult({
      status: 'blocked',
      code: 'remote-unavailable',
      reason: 'remote unavailable; no empty database was opened',
      created: false,
      restored: false,
    })
    await store.saveLocalOrBegin()
    const failedOwner = must(store.getSnapshot().owner, 'failed initialize owner request')
    expect(h.initializeCalls).toHaveLength(0)
    h.broker.approve(failedOwner.requestId)
    await store.refreshOwner()
    expect(h.initializeCalls).toHaveLength(1)
    expect(h.broker.records.get(failedOwner.requestId)?.consumed).toBe(true)
    expect(store.getSnapshot().wizardOpen).toBe(true)
    expect(store.getSnapshot().step).toBe('summary')
    expect(store.getSnapshot().draft.repository).toBe('git@github.com:acme/memory.git')
    expect(store.getSnapshot().status?.state).toBe('first-run')
    expect(store.getSnapshot().status?.ready).toBe(false)
    expect(store.getSnapshot().wizardError?.message).toContain('Memory was not initialized')
    await store.refreshOwner()
    expect(h.initializeCalls).toHaveLength(1)
    await expect(
      api.consumeOwner(failedOwner.requestId, { operation: 'initialize' }),
    ).rejects.toMatchObject({ code: 'not-found' })

    h.setInitializeResult({
      status: 'ready',
      created: false,
      restored: true,
      generationId: 'snap-existing',
    })
    await store.saveLocalOrBegin()
    const restoreOwner = must(store.getSnapshot().owner, 'restore owner request')
    expect(restoreOwner.requestId).not.toBe(failedOwner.requestId)
    h.broker.approve(restoreOwner.requestId)
    h.statusSource.snapshot = {
      state: 'ready',
      ready: true,
      health: 'healthy',
      writer: { nodeId: 'pc-1', generation: 1, ownershipMode: 'normal' },
      unpushedCount: 0,
    }
    await store.refreshOwner()
    expect(h.cluster?.writes).toHaveLength(2)
    expect(h.cluster?.entry).toMatchObject({
      revision: 2,
      value: {
        ...VALID_SETTINGS,
        remote: { url: 'git@github.com:acme/memory.git', branch: 'main' },
        backup: { scheduleMinutes: 15 },
      },
    })
    expect(store.getSnapshot().wizardOpen).toBe(false)
    expect(store.getSnapshot().status?.state).toBe('ready')
    expect(store.getSnapshot().status?.ready).toBe(true)
    expect(store.getSnapshot().notice?.text).toContain('Memory initialized and verified')

    store.openWizard('edit')
    expect(store.getSnapshot().savedDraft).toEqual({
      repository: 'git@github.com:acme/memory.git',
      branch: 'main',
      scheduleMinutes: 15,
    })
    store.editDraft('branch', 'draft-branch')
    store.editDraft('scheduleMinutes', 60)
    expect(await store.nextWizardStep()).toBe(true)
    expect(store.getSnapshot().step).toBe('credentials')
    store.backWizardStep()
    expect(store.getSnapshot().step).toBe('repository')
    expect(store.getSnapshot().draft.branch).toBe('draft-branch')
    expect(store.getSnapshot().draft.scheduleMinutes).toBe(60)
    await store.closeWizard()
    expect(store.getSnapshot().wizardOpen).toBe(false)
    expect(store.getSnapshot().draft.branch).toBe('main')
    expect(store.getSnapshot().draft.scheduleMinutes).toBe(15)
    store.openWizard('edit')
    expect(store.getSnapshot().draft.branch).toBe('main')
    store.editDraft('branch', 'release-memory')
    expect(await store.nextWizardStep()).toBe(true)
    expect(await store.nextWizardStep()).toBe(true)
    expect(store.getSnapshot().step).toBe('summary')
    const revisionBefore = store.getSnapshot().status?.settingsRevision ?? 1
    await store.saveLocalOrBegin()
    const saveOwner = must(store.getSnapshot().owner, 'save owner request')
    h.broker.approve(saveOwner.requestId)
    await store.refreshOwner()
    expect(store.getSnapshot().wizardOpen).toBe(false)
    expect(store.getSnapshot().status?.state).toBe('ready')
    expect(store.getSnapshot().status?.ready).toBe(true)
    const savedView = await api.getStatus()
    expect(savedView.settingsRevision).toBe(revisionBefore + 1)
    expect(savedView.settings.remote.branch).toBe('release-memory')
    expect(h.cluster?.writes).toHaveLength(3)
    expect(store.getSnapshot().notice?.text).toContain('Settings saved.')

    h.statusSource.snapshot = {
      state: 'outage',
      ready: false,
      backupDelayed: true,
      unpushedCount: 2,
      health: 'unavailable',
    }
    await store.refresh()
    expect(store.getSnapshot().status?.state).toBe('outage')
    await store.runRecovery('backup-local')
    expect(store.getSnapshot().notice?.text).toContain('queued')
    expect(store.getSnapshot().status?.state).toBe('outage')
    expect(store.getSnapshot().status?.ready).toBe(false)
    expect(h.statusSource.backupCalls).toBeGreaterThan(0)
    h.statusSource.checkRemote = async () => {
      h.statusSource.snapshot = {
        state: 'ready',
        ready: true,
        health: 'healthy',
        unpushedCount: 0,
      }
      return { ok: true }
    }
    await store.runRecovery('check-remote')
    expect(store.getSnapshot().notice?.text).toContain('Remote check completed')
    expect(store.getSnapshot().status?.state).toBe('ready')

    h.statusSource.snapshot = {
      state: 'restore-blocked',
      ready: false,
      stateReason: 'missing snapshot',
    }
    await store.refresh()
    h.statusSource.restoreResult = {
      ok: false,
      code: 'restore-failed',
      message: 'restore still failing',
    }
    await store.runRecovery('retry-restore')
    expect(store.getSnapshot().notice?.kind).toBe('error')
    expect(store.getSnapshot().status?.state).toBe('restore-blocked')
    expect(store.getSnapshot().status?.ready).toBe(false)
    h.statusSource.retryRestore = async () => {
      h.statusSource.snapshot = { state: 'ready', ready: true, health: 'healthy' }
      return { ok: true }
    }
    await store.runRecovery('retry-restore')
    expect(store.getSnapshot().notice?.text).toContain('Restore retry completed')
    expect(store.getSnapshot().status?.state).toBe('ready')

    const beginsBefore = h.broker.beginCalls.length
    const writesBefore = h.cluster?.writes.length ?? 0
    h.authority.owner = false
    await store.refresh()
    expect(store.getSnapshot().status?.readOnly).toBe(true)
    store.openWizard('edit')
    expect(store.getSnapshot().wizardOpen).toBe(false)
    await store.runRecovery('backup-local')
    expect(h.broker.beginCalls).toHaveLength(beginsBefore)
    expect(h.cluster?.writes.length).toBe(writesBefore)
  })

  it('supports standalone local settings and credentials without a remote or owner ceremony', async () => {
    const { h, store } = setupSettingsJourney(true)
    await store.refresh()
    expect(store.getSnapshot().status).toMatchObject({
      state: 'standalone',
      ready: true,
      policy: 'standalone',
      readOnly: false,
    })
    store.openCredentialDialog()
    await store.refreshCredentials()
    store.beginCredentialEdit('llm')
    store.setCredentialValue('sentinel-integration-standalone-llm')
    await store.submitCredential()
    expect(h.broker.beginCalls).toHaveLength(0)
    expect(h.credentials.values.get('llm')).toBe('sentinel-integration-standalone-llm')
    expect(store.getSnapshot().credentialValue).toBe('')
    expect(store.getSnapshot().notice?.text).toContain('The credential was saved')
    store.beginCredentialEdit('git')
    store.setCredentialValue('sentinel-integration-standalone-git')
    await store.submitCredential()
    expect(h.broker.beginCalls).toHaveLength(0)
    expect(h.credentials.values.get('git')).toBe('sentinel-integration-standalone-git')
    expect(JSON.stringify(store.getSnapshot())).not.toContain('sentinel-integration-standalone-llm')
    const saved = await h.workflow.saveStandaloneSettings({
      settings: {
        ...VALID_SETTINGS,
        remote: { url: null, branch: null },
        backup: { scheduleMinutes: 5 },
      },
      expectedRevision: 0,
    })
    expect(saved).toMatchObject({
      revision: 1,
      initialized: true,
      settings: { remote: { url: null, branch: null }, backup: { scheduleMinutes: 5 } },
    })
    expect(h.broker.beginCalls).toHaveLength(0)
  })
})
