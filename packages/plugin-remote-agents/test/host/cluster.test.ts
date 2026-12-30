import { createHash, generateKeyPairSync, type KeyObject, sign, verify } from 'node:crypto'
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  type AppendEntriesRequest,
  assertSnapshotSafe,
  bootstrapOwnerTrust,
  canonicalOwnerProofMessage,
  clusterSetupStatusPath,
  deriveNodeFingerprint,
  derivePairingCode,
  emptyOwnerTrustState,
  type MembershipChange,
  type NodeCredential,
  type NodeRole,
  type OwnerAuthorityConfig,
  type OwnerDeviceRegistration,
  type OwnerProof,
  type OwnerProofBinding,
  type OwnerProofVerifier,
  type OwnerTrustCommand,
  ownerTrustCommandBinding,
  type RaftClock,
  type RaftPeerEndpoint,
  type RaftPersistedState,
  type RaftPersistedStateV2,
  type RaftStorage,
  type RaftTransport,
  type RequestVoteRequest,
  readClusterSetupStatus,
  type TrustedNode,
} from '@dsh-studio/mesh-core'
import { afterEach, describe, expect, it } from 'vitest'
import * as clusterModule from '../../src/host/cluster.js'
import {
  type AdminCaller,
  applyClusterCommand,
  ClusterError,
  type ClusterRaftOptions,
  type ClusterReplicatedState,
  type ClusterRuntimeContext,
  type ClusterRuntimeFactory,
  createRemoteAgentsMembershipPolicy,
  initialClusterState,
  LOCAL_OWNER_UI,
  membershipProofBinding,
  nodeRevokeProofBinding,
  type OwnerRegistrationVerifier,
  RemoteAgentsCluster,
  type RemoteAgentsClusterOptions,
} from '../../src/host/cluster.js'

const RP_ID = 'dsh.local'
const ORIGIN = 'https://dsh.local'
const CLUSTER_ID = 'cluster-1'
const ENDPOINTS: Readonly<Record<string, RaftPeerEndpoint>> = {
  n1: { host: '127.0.0.1', port: 4101 },
  n2: { host: '127.0.0.1', port: 4102 },
  n3: { host: '127.0.0.1', port: 4103 },
  w1: { host: '127.0.0.1', port: 4111 },
  w2: { host: '127.0.0.1', port: 4112 },
}

const tempDirs: string[] = []

function tempDir(prefix = 'dsh-remote-agents-'): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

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
    issuedAt: options.issuedAt ?? 1000,
    expiresAt: options.expiresAt ?? 5000,
    userVerified: options.userVerified ?? true,
    signature: '',
  }
  return { ...unsigned, signature: owner.sign(canonicalOwnerProofMessage(unsigned)) }
}

function errorCode(run: () => unknown): string | undefined {
  try {
    run()
    return undefined
  } catch (error) {
    return error instanceof ClusterError ? error.code : undefined
  }
}

async function rejectionCode(promise: Promise<unknown>): Promise<string | undefined> {
  try {
    await promise
    return undefined
  } catch (error) {
    return error instanceof ClusterError ? error.code : undefined
  }
}

interface ManualTimer {
  readonly id: number
  readonly at: number
  readonly run: () => void
}

async function settle(): Promise<void> {
  await new Promise<void>((resolve) => setImmediate(resolve))
}

async function waitFor(predicate: () => boolean, attempts = 800): Promise<void> {
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    if (predicate()) return
    // File-backed Raft storage and election persistence cross real I/O; give
    // queued writes a real-time turn instead of only microtask turns.
    if (attempt % 25 === 24) {
      await new Promise<void>((resolve) => setTimeout(resolve, 2))
    } else {
      await settle()
    }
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
  private readonly services = new Map<string, RemoteAgentsCluster>()
  private readonly isolated = new Set<string>()

  attach(id: string, service: RemoteAgentsCluster): void {
    this.services.set(id, service)
  }

  isolate(id: string, value = true): void {
    if (value) this.isolated.add(id)
    else this.isolated.delete(id)
  }

  transportFor(from: string): RaftTransport {
    const target = (peer: string, signal?: AbortSignal): RemoteAgentsCluster => {
      if (signal?.aborted) throw new Error('aborted')
      if (this.isolated.has(from) || this.isolated.has(peer)) throw new Error('unreachable')
      const service = this.services.get(peer)
      if (service === undefined) throw new Error('unreachable')
      const status = service.status()
      if (!status.running || status.state !== 'configured') throw new Error('unreachable')
      return service
    }
    return {
      requestVote: (peer: string, request: RequestVoteRequest, signal?: AbortSignal) =>
        target(peer, signal).handleRequestVote(request),
      appendEntries: (peer: string, request: AppendEntriesRequest, signal?: AbortSignal) =>
        target(peer, signal).handleAppendEntries(request),
    }
  }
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

interface ServiceOptions {
  readonly stateDir?: string
  readonly clusterId?: string
  readonly nodeId?: string
  readonly role?: NodeRole
  readonly hasOwnerUi?: boolean
  readonly now?: () => number
  readonly wallClock?: () => number
  readonly raft?: ClusterRaftOptions
  readonly runtime?: ClusterRuntimeFactory
  readonly verifier?: OwnerProofVerifier
  readonly registrationVerifier?: OwnerRegistrationVerifier
}

function makeService(options: ServiceOptions = {}): {
  service: RemoteAgentsCluster
  dir: string
} {
  const dir = options.stateDir ?? tempDir()
  const clusterOptions: RemoteAgentsClusterOptions = {
    stateDir: dir,
    verifier: options.verifier ?? verifier,
    ...(options.registrationVerifier === undefined
      ? {}
      : { registrationVerifier: options.registrationVerifier }),
    rpId: RP_ID,
    origin: ORIGIN,
    hasOwnerUi: options.hasOwnerUi ?? true,
    clusterId: options.clusterId ?? CLUSTER_ID,
    ...(options.nodeId === undefined ? {} : { nodeId: options.nodeId }),
    ...(options.role === undefined ? {} : { role: options.role }),
    ...(options.now === undefined ? {} : { now: options.now }),
    ...(options.wallClock === undefined ? {} : { wallClock: options.wallClock }),
    ...(options.raft === undefined ? {} : { raft: options.raft }),
    ...(options.runtime === undefined ? {} : { runtime: options.runtime }),
  }
  return { service: new RemoteAgentsCluster(clusterOptions), dir }
}

function singleRaft(
  clock: ManualClock,
  wallClock?: () => number,
  overrides: ClusterRaftOptions = {},
): ClusterRaftOptions {
  return {
    clock,
    random: () => 0,
    ...SINGLE_TIMING,
    ...(wallClock === undefined ? {} : { wallClock }),
    ...overrides,
  }
}

async function leaderService(
  options: ServiceOptions & {
    readonly owner?: TestOwner
    readonly credentialId?: string
  } = {},
): Promise<{
  service: RemoteAgentsCluster
  dir: string
  owner: TestOwner
  clock: ManualClock
}> {
  const clock = new ManualClock()
  const wallClock = options.wallClock ?? (() => 1000)
  const owner = options.owner ?? makeOwner()
  const { service, dir } = makeService({
    ...options,
    wallClock,
    raft: options.raft ?? singleRaft(clock, wallClock),
  })
  await service.start()
  await service.configureCluster(LOCAL_OWNER_UI, {
    ...(options.role === undefined ? {} : { role: options.role }),
    bootstrapOwner: {
      registration: registration(owner, options.credentialId ?? 'owner-1'),
      localConfirmation: true,
    },
  })
  await clock.advance(150)
  await waitFor(() => service.status().activeLeader)
  expect(service.status().activeLeader).toBe(true)
  return { service, dir, owner, clock }
}

function pair(
  trusted: RemoteAgentsCluster,
  joiner: RemoteAgentsCluster,
): { readonly trustedNode: TrustedNode; readonly credential: NodeCredential } {
  const invitation = trusted.createPairingInvitation(LOCAL_OWNER_UI)
  const request = joiner.beginJoin(LOCAL_OWNER_UI, invitation)
  const pending = trusted.registerJoinRequest(request)
  trusted.confirmPairingOnTrusted(LOCAL_OWNER_UI, invitation.id, pending.code)
  const confirmation = joiner.confirmJoin(LOCAL_OWNER_UI, invitation.id, pending.code)
  trusted.acceptJoinerConfirmation(invitation.id, confirmation)
  const result = trusted.completePairingInvitation(LOCAL_OWNER_UI, invitation.id)
  joiner.acceptPairingCompletion(invitation.id, result.credential)
  return result
}

function ownerAddCommand(
  config: OwnerAuthorityConfig,
  device: OwnerDeviceRegistration,
  proof?: OwnerProof,
): OwnerTrustCommand {
  return {
    clusterId: config.clusterId,
    kind: 'owner.add',
    targetNode: config.clusterId,
    device,
    ...(proof === undefined ? {} : { proof }),
  }
}

function ownerRemoveCommand(
  config: OwnerAuthorityConfig,
  credentialId: string,
  proof?: OwnerProof,
): OwnerTrustCommand {
  return {
    clusterId: config.clusterId,
    kind: 'owner.remove',
    targetNode: config.clusterId,
    credentialId,
    ...(proof === undefined ? {} : { proof }),
  }
}

describe('cluster activation states and lifecycle', () => {
  it('starts no network services while disabled or unconfigured and stops them cleanly on disable', async () => {
    const created: string[] = []
    const started: string[] = []
    const stopped: string[] = []
    const runtime: ClusterRuntimeFactory = {
      createListener: () => {
        created.push('listener')
        return {
          start: () => {
            started.push('listener')
          },
          stop: () => {
            stopped.push('listener')
          },
        }
      },
      createDiscovery: () => {
        created.push('discovery')
        return {
          start: () => {
            started.push('discovery')
          },
          stop: () => {
            stopped.push('discovery')
          },
        }
      },
    }
    const dir = tempDir()
    const { service } = makeService({ stateDir: dir, runtime })
    expect(service.activationState).toBe('disabled')
    expect(service.status()).toMatchObject({
      state: 'disabled',
      adminAvailable: false,
      configured: false,
      running: false,
    })
    expect(errorCode(() => service.adminStatus(LOCAL_OWNER_UI))).toBe('admin-unavailable')
    expect(errorCode(() => service.createPairingInvitation(LOCAL_OWNER_UI))).toBe(
      'pairing-unavailable',
    )
    expect(
      await rejectionCode(
        service.configureCluster(LOCAL_OWNER_UI, {
          bootstrapOwner: {
            registration: registration(makeOwner(), 'owner-1'),
            localConfirmation: true,
          },
        }),
      ),
    ).toBe('admin-unavailable')
    expect(created).toEqual([])
    expect(started).toEqual([])
    expect(readdirSync(dir)).toEqual([])

    const startedStatus = await service.start()
    expect(startedStatus.state).toBe('enabled-unconfigured')
    expect(service.status()).toMatchObject({
      state: 'enabled-unconfigured',
      adminAvailable: true,
      configured: false,
      running: false,
    })
    const unconfigured = service.adminStatus(LOCAL_OWNER_UI)
    expect(unconfigured.owners).toEqual([])
    expect(unconfigured.trustedNodes).toEqual([])
    expect(errorCode(() => service.createPairingInvitation(LOCAL_OWNER_UI))).toBe('not-configured')
    const unconfiguredOwner = makeOwner()
    const unconfiguredDevice = registration(unconfiguredOwner, 'owner-1')
    const unconfiguredProof = makeProof(
      unconfiguredOwner,
      'owner-1',
      ownerTrustCommandBinding(
        ownerAddCommand({ clusterId: CLUSTER_ID, rpId: RP_ID, origin: ORIGIN }, unconfiguredDevice),
      ),
      { proofId: 'unconfigured-owner' },
    )
    expect(
      await rejectionCode(
        service.addOwnerDevice(LOCAL_OWNER_UI, unconfiguredDevice, unconfiguredProof),
      ),
    ).toBe('not-configured')
    expect(created).toEqual([])
    expect(existsSync(join(dir, 'identity.json'))).toBe(false)

    const owner = makeOwner()
    const configured = await service.configureCluster(LOCAL_OWNER_UI, {
      bootstrapOwner: { registration: registration(owner, 'owner-1'), localConfirmation: true },
    })
    expect(configured.state).toBe('configured')
    expect(configured.running).toBe(true)
    expect(configured.nodeId).toBeDefined()
    expect(configured.fingerprint).toBeDefined()
    expect(configured.ownerConfigured).toBe(true)
    expect(created).toEqual(['listener', 'discovery'])
    expect(started).toEqual(['listener', 'discovery'])
    expect(existsSync(join(dir, 'identity.json'))).toBe(true)
    if (process.platform !== 'win32') {
      expect(statSync(dir).mode & 0o077).toBe(0)
      expect(statSync(join(dir, 'identity.json')).mode & 0o077).toBe(0)
    }
    const identityFile = JSON.parse(readFileSync(join(dir, 'identity.json'), 'utf8')) as {
      readonly publicKey: string
      readonly privateKey: string
    }
    expect(configured.fingerprint).toBe(deriveNodeFingerprint(identityFile.publicKey))
    const adminJson = JSON.stringify(service.adminStatus(LOCAL_OWNER_UI))
    expect(adminJson).not.toContain('PRIVATE KEY')
    expect(adminJson).not.toContain(identityFile.privateKey)
    expect(adminJson).not.toContain('privateKey')

    await service.disable()
    expect(service.activationState).toBe('enabled-unconfigured')
    expect(service.status()).toMatchObject({ running: false, configured: false })
    expect(stopped).toEqual(['discovery', 'listener'])

    const reconfigured = await service.configureCluster(LOCAL_OWNER_UI, {})
    expect(reconfigured.state).toBe('configured')
    expect(reconfigured.nodeId).toBe(configured.nodeId)
    expect(created).toEqual(['listener', 'discovery', 'listener', 'discovery'])
    expect(started).toHaveLength(4)

    await service.stop()
    expect(service.activationState).toBe('disabled')
    expect(service.status().running).toBe(false)
    expect(stopped).toHaveLength(4)
    expect(errorCode(() => service.adminStatus(LOCAL_OWNER_UI))).toBe('admin-unavailable')

    const restarted = makeService({ stateDir: dir, runtime }).service
    const restartedStatus = await restarted.start()
    expect(restartedStatus.state).toBe('configured')
    expect(restartedStatus.nodeId).toBe(configured.nodeId)
    expect(restartedStatus.running).toBe(true)
    await restarted.stop()
  })

  it('starts only the runtime services that are configured', async () => {
    const started: string[] = []
    const stopped: string[] = []
    const runtime: ClusterRuntimeFactory = {
      createDiscovery: () => ({
        start: () => {
          started.push('discovery')
        },
        stop: () => {
          stopped.push('discovery')
        },
      }),
    }
    const clock = new ManualClock()
    const { service } = makeService({
      runtime,
      raft: singleRaft(clock, () => 1000),
    })
    await service.start()
    await service.configureCluster(LOCAL_OWNER_UI, {
      bootstrapOwner: {
        registration: registration(makeOwner(), 'owner-1'),
        localConfirmation: true,
      },
    })
    expect(started).toEqual(['discovery'])
    await service.disable()
    expect(stopped).toEqual(['discovery'])
  })

  it('maintains durable cluster setup status across configure, disable, reset, and restart', async () => {
    const clock = new ManualClock()
    const { service, dir } = makeService({ raft: singleRaft(clock, () => 1000) })
    expect(readClusterSetupStatus(dir)).toEqual({
      status: 'unconfigured',
      previouslyConfigured: false,
    })
    await service.start()
    await service.resetLocalCluster(LOCAL_OWNER_UI)
    expect(readClusterSetupStatus(dir)).toEqual({
      status: 'unconfigured',
      previouslyConfigured: false,
    })
    expect(existsSync(clusterSetupStatusPath(dir))).toBe(true)
    await service.configureCluster(LOCAL_OWNER_UI, {})
    expect(readClusterSetupStatus(dir)).toEqual({
      status: 'configured',
      previouslyConfigured: true,
      clusterId: CLUSTER_ID,
    })
    expect(existsSync(clusterSetupStatusPath(dir))).toBe(true)

    await service.disable()
    const firstRemoval = readClusterSetupStatus(dir)
    expect(firstRemoval).toMatchObject({
      status: 'unconfigured',
      previouslyConfigured: true,
      clusterId: CLUSTER_ID,
    })
    expect(firstRemoval.removalId).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/,
    )
    expect(existsSync(clusterSetupStatusPath(dir))).toBe(true)

    await service.configureCluster(LOCAL_OWNER_UI, {})
    expect(readClusterSetupStatus(dir)).toEqual({
      status: 'configured',
      previouslyConfigured: true,
      clusterId: CLUSTER_ID,
    })
    await service.disable()
    const secondRemoval = readClusterSetupStatus(dir)
    expect(secondRemoval.removalId).toBeDefined()
    expect(secondRemoval.removalId).not.toBe(firstRemoval.removalId)

    await service.configureCluster(LOCAL_OWNER_UI, {})
    const configuredRecord = readFileSync(clusterSetupStatusPath(dir), 'utf8')
    await service.stop()
    expect(readClusterSetupStatus(dir)).toMatchObject({
      status: 'configured',
      previouslyConfigured: true,
      clusterId: CLUSTER_ID,
    })
    await service.start()
    expect(readFileSync(clusterSetupStatusPath(dir), 'utf8')).toBe(configuredRecord)
    expect(readClusterSetupStatus(dir)).toMatchObject({
      status: 'configured',
      previouslyConfigured: true,
      clusterId: CLUSTER_ID,
    })

    await service.resetLocalCluster(LOCAL_OWNER_UI)
    const reset = readClusterSetupStatus(dir)
    expect(reset).toMatchObject({
      status: 'unconfigured',
      previouslyConfigured: true,
      clusterId: CLUSTER_ID,
    })
    expect(reset.removalId).toBeDefined()
    expect(reset.removalId).not.toBe(secondRemoval.removalId)
    expect(existsSync(clusterSetupStatusPath(dir))).toBe(true)
    expect(existsSync(join(dir, 'cluster.json'))).toBe(false)
    await service.stop()
  })

  it('treats discovery announcements only as admin candidates and never enrolls or changes membership', async () => {
    let discoveryContext: ClusterRuntimeContext | undefined
    let discoveryStopped = false
    const runtime: ClusterRuntimeFactory = {
      createDiscovery: (context) => {
        discoveryContext = context
        return {
          start: () => undefined,
          stop: () => {
            discoveryStopped = true
          },
        }
      },
    }
    const clock = new ManualClock()
    const { service } = makeService({
      runtime,
      raft: singleRaft(clock, () => 1000),
    })
    await service.start()
    await service.configureCluster(LOCAL_OWNER_UI, {
      bootstrapOwner: {
        registration: registration(makeOwner(), 'owner-1'),
        localConfirmation: true,
      },
    })
    await clock.advance(150)
    await waitFor(() => service.status().activeLeader)
    const before = service.status()
    expect(discoveryContext?.nodeId).toBe(before.nodeId)
    discoveryContext?.onCandidate({
      nodeId: 'pc-forged',
      label: 'forged',
      host: '192.168.1.99',
      port: 5555,
      joinPort: 5556,
      publicKey: 'Zm9yZ2VkLWtleQ==',
      seenAt: 1000,
      ...({ role: 'voter' } as object),
    } as never)
    discoveryContext?.onMember({
      nodeId: 'pc-forged',
      label: 'forged',
      host: '192.168.1.99',
      port: 5555,
    })
    expect(service.discoveredCandidates(LOCAL_OWNER_UI).map((item) => item.nodeId)).toEqual([
      'pc-forged',
    ])
    expect(service.trustedNodes(LOCAL_OWNER_UI)).toEqual([])
    expect(service.authorizeNode('pc-forged', 'Zm9yZ2VkLWtleQ==')).toBe(false)
    const after = service.status()
    expect(after.voters).toEqual(before.voters)
    expect(after.workers).toEqual(before.workers)
    expect(after.leaderId).toBe(before.leaderId)
    expect(after.quorum).toBe(before.quorum)
    expect(service.pendingPairings(LOCAL_OWNER_UI)).toEqual([])
    expect(service.adminStatus(LOCAL_OWNER_UI).owners).toHaveLength(1)
    await service.disable()
    expect(discoveryStopped).toBe(true)
  })

  it('requires local confirmation and an owner UI for the first owner key', async () => {
    const noUi = makeService({ hasOwnerUi: false })
    await noUi.service.start()
    expect(
      await rejectionCode(
        noUi.service.configureCluster(LOCAL_OWNER_UI, {
          bootstrapOwner: {
            registration: registration(makeOwner(), 'owner-1'),
            localConfirmation: true,
          },
        }),
      ),
    ).toBe('owner-ui-required')
    expect(existsSync(join(noUi.dir, 'identity.json'))).toBe(false)

    const clock = new ManualClock()
    const { service, dir } = makeService({
      raft: singleRaft(clock),
    })
    await service.start()
    const owner = makeOwner()
    expect(
      await rejectionCode(
        service.configureCluster(LOCAL_OWNER_UI, {
          bootstrapOwner: {
            registration: registration(owner, 'owner-1'),
            localConfirmation: false,
          },
        }),
      ),
    ).toBe('local-confirmation-required')
    expect(service.activationState).toBe('enabled-unconfigured')
    expect(readdirSync(dir)).toEqual([])

    await service.configureCluster(LOCAL_OWNER_UI, {})
    expect(service.activationState).toBe('configured')
    expect(service.status().ownerConfigured).toBe(false)
    expect(errorCode(() => service.trustedOwners(LOCAL_OWNER_UI))).toBeUndefined()
    expect(service.adminStatus(LOCAL_OWNER_UI).owners).toEqual([])
  })

  it('rejects non-verified, origin-mismatched and unverifiable owner registrations', async () => {
    const clock = new ManualClock()
    const owner = makeOwner()
    const badUser = makeService({ raft: singleRaft(clock) })
    await badUser.service.start()
    expect(
      await rejectionCode(
        badUser.service.configureCluster(LOCAL_OWNER_UI, {
          bootstrapOwner: {
            registration: registration(owner, 'owner-1', { userVerified: false }),
            localConfirmation: true,
          },
        }),
      ),
    ).toBe('user-verification-required')

    const badOrigin = makeService({ raft: singleRaft(clock) })
    await badOrigin.service.start()
    expect(
      await rejectionCode(
        badOrigin.service.configureCluster(LOCAL_OWNER_UI, {
          bootstrapOwner: {
            registration: registration(owner, 'owner-1', { origin: 'https://evil.local' }),
            localConfirmation: true,
          },
        }),
      ),
    ).toBe('origin-mismatch')

    const badRp = makeService({ raft: singleRaft(clock) })
    await badRp.service.start()
    expect(
      await rejectionCode(
        badRp.service.configureCluster(LOCAL_OWNER_UI, {
          bootstrapOwner: {
            registration: registration(owner, 'owner-1', { rpId: 'other.local' }),
            localConfirmation: true,
          },
        }),
      ),
    ).toBe('origin-mismatch')

    const rejecting = makeService({
      raft: singleRaft(clock),
      registrationVerifier: { verify: () => false },
    })
    await rejecting.service.start()
    expect(
      await rejectionCode(
        rejecting.service.configureCluster(LOCAL_OWNER_UI, {
          bootstrapOwner: {
            registration: registration(owner, 'owner-1'),
            localConfirmation: true,
          },
        }),
      ),
    ).toBe('invalid-registration')
    expect(rejecting.service.activationState).toBe('enabled-unconfigured')
    expect(existsSync(join(rejecting.dir, 'identity.json'))).toBe(false)

    const accepting = makeService({
      raft: singleRaft(clock),
      registrationVerifier: {
        verify: (item, config) =>
          item.userVerified && item.rpId === config.rpId && item.origin === config.origin,
      },
    })
    await accepting.service.start()
    await accepting.service.configureCluster(LOCAL_OWNER_UI, {
      bootstrapOwner: {
        registration: registration(owner, 'owner-1'),
        localConfirmation: true,
      },
    })
    expect(accepting.service.status().ownerConfigured).toBe(true)
  })

  it('keeps the stable relying-party origin across restarts', async () => {
    const dir = tempDir()
    const clock = new ManualClock()
    const { service } = makeService({
      stateDir: dir,
      raft: singleRaft(clock),
    })
    await service.start()
    await service.configureCluster(LOCAL_OWNER_UI, {
      bootstrapOwner: {
        registration: registration(makeOwner(), 'owner-1'),
        localConfirmation: true,
      },
    })
    await service.stop()
    const mismatched = new RemoteAgentsCluster({
      stateDir: dir,
      verifier,
      rpId: RP_ID,
      origin: 'https://other.local',
      hasOwnerUi: true,
    })
    expect(await rejectionCode(mismatched.start())).toBe('origin-mismatch')
  })
})

describe('independent node identity, pairing and revocation', () => {
  it('pairs two PCs with matching human confirmation and persists only public trust state', async () => {
    const now = { value: 1000 }
    const clockA = new ManualClock()
    const clockB = new ManualClock()
    const a = makeService({
      nodeId: 'pc-a',
      now: () => now.value,
      raft: singleRaft(clockA),
    })
    const b = makeService({
      nodeId: 'pc-b',
      now: () => now.value,
      raft: singleRaft(clockB),
    })
    await a.service.start()
    await a.service.configureCluster(LOCAL_OWNER_UI, {
      bootstrapOwner: {
        registration: registration(makeOwner(), 'owner-1'),
        localConfirmation: true,
      },
    })
    await b.service.start()
    await b.service.configureCluster(LOCAL_OWNER_UI, {})

    const invitation = a.service.createPairingInvitation(LOCAL_OWNER_UI)
    const request = b.service.beginJoin(LOCAL_OWNER_UI, invitation)
    const pending = a.service.registerJoinRequest(request)
    const aStatus = a.service.status()
    const bStatus = b.service.status()
    expect(pending.inviterNodeId).toBe('pc-a')
    expect(pending.joinerNodeId).toBe('pc-b')
    expect(pending.inviterFingerprint).toBe(aStatus.fingerprint)
    expect(pending.joinerFingerprint).toBe(bStatus.fingerprint)
    const bPublicKey = JSON.parse(readFileSync(join(b.dir, 'identity.json'), 'utf8')) as {
      readonly publicKey: string
    }
    const aPublicKey = JSON.parse(readFileSync(join(a.dir, 'identity.json'), 'utf8')) as {
      readonly publicKey: string
    }
    expect(pending.inviterFingerprint).toBe(deriveNodeFingerprint(aPublicKey.publicKey))
    expect(pending.joinerFingerprint).toBe(deriveNodeFingerprint(bPublicKey.publicKey))
    expect(pending.code).toBe(
      derivePairingCode({
        invitationId: invitation.id,
        inviterPublicKey: aPublicKey.publicKey,
        joinerPublicKey: bPublicKey.publicKey,
      }),
    )

    expect(
      errorCode(() =>
        a.service.confirmPairingOnTrusted(LOCAL_OWNER_UI, invitation.id, '0000-0000-0000-0000'),
      ),
    ).toBe('confirmation-mismatch')
    expect(
      errorCode(() => b.service.confirmJoin(LOCAL_OWNER_UI, invitation.id, '0000-0000-0000-0000')),
    ).toBe('confirmation-mismatch')
    expect(
      errorCode(() => a.service.completePairingInvitation(LOCAL_OWNER_UI, invitation.id)),
    ).toBe('confirmation-required')
    expect(a.service.trustedNodes(LOCAL_OWNER_UI)).toEqual([])
    expect(b.service.trustedNodes(LOCAL_OWNER_UI)).toEqual([])

    a.service.confirmPairingOnTrusted(LOCAL_OWNER_UI, invitation.id, pending.code)
    const confirmation = b.service.confirmJoin(LOCAL_OWNER_UI, invitation.id, pending.code)
    a.service.acceptJoinerConfirmation(invitation.id, confirmation)
    const result = a.service.completePairingInvitation(LOCAL_OWNER_UI, invitation.id)
    expect(result.trustedNode).toMatchObject({
      nodeId: 'pc-b',
      publicKey: bPublicKey.publicKey,
      fingerprint: bStatus.fingerprint,
      invitationId: invitation.id,
    })
    const trustedOnB = b.service.acceptPairingCompletion(invitation.id, result.credential)
    expect(trustedOnB).toMatchObject({
      nodeId: 'pc-a',
      publicKey: aPublicKey.publicKey,
      fingerprint: aStatus.fingerprint,
    })
    expect(a.service.trustedNodes(LOCAL_OWNER_UI).map((node) => node.nodeId)).toEqual(['pc-b'])
    expect(b.service.trustedNodes(LOCAL_OWNER_UI).map((node) => node.nodeId)).toEqual(['pc-a'])
    expect(a.service.authorizeCredential(result.credential)).toBe(true)
    expect(a.service.authorizeNode('pc-b', bPublicKey.publicKey)).toBe(true)
    expect(b.service.authorizeNode('pc-a', aPublicKey.publicKey)).toBe(true)
    expect(a.service.authorizeNode('pc-b', 'wrong-key')).toBe(false)

    for (const dir of [a.dir, b.dir]) {
      const adminJson = JSON.stringify(
        (dir === a.dir ? a.service : b.service).adminStatus(LOCAL_OWNER_UI),
      )
      expect(adminJson).not.toContain('PRIVATE KEY')
      expect(adminJson).not.toContain('privateKey')
      const identity = JSON.parse(readFileSync(join(dir, 'identity.json'), 'utf8')) as {
        readonly privateKey: string
      }
      expect(adminJson).not.toContain(identity.privateKey)
      const trustJson = readFileSync(join(dir, 'trust.json'), 'utf8')
      expect(trustJson).not.toContain('PRIVATE KEY')
      expect(trustJson).not.toContain(identity.privateKey)
      if (process.platform !== 'win32') {
        expect(statSync(join(dir, 'trust.json')).mode & 0o077).toBe(0)
      }
    }

    const nodeA = a.service.status().nodeId
    await a.service.stop()
    const reopenedA = makeService({
      stateDir: a.dir,
      nodeId: 'pc-a',
      now: () => now.value,
      raft: singleRaft(clockA),
    }).service
    const reopenedStatus = await reopenedA.start()
    expect(reopenedStatus.nodeId).toBe(nodeA)
    expect(reopenedA.trustedNodes(LOCAL_OWNER_UI).map((node) => node.nodeId)).toEqual(['pc-b'])
    await reopenedA.stop()
    await b.service.stop()
  })

  it('refuses expired, reused or mismatched invitations and commits no trust on failed joins', async () => {
    const now = { value: 1000 }
    const a = makeService({
      nodeId: 'pc-a',
      now: () => now.value,
      raft: singleRaft(new ManualClock()),
    })
    const b = makeService({
      nodeId: 'pc-b',
      now: () => now.value,
      raft: singleRaft(new ManualClock()),
    })
    const c = makeService({
      nodeId: 'pc-c',
      now: () => now.value,
      raft: singleRaft(new ManualClock()),
    })
    for (const item of [a, b, c]) {
      await item.service.start()
      await item.service.configureCluster(LOCAL_OWNER_UI, {})
    }

    const expiring = a.service.createPairingInvitation(LOCAL_OWNER_UI, { ttlMs: 500 })
    const expiringRequest = b.service.beginJoin(LOCAL_OWNER_UI, expiring)
    now.value = 2000
    expect(errorCode(() => a.service.registerJoinRequest(expiringRequest))).toBe(
      'invitation-expired',
    )
    expect(
      errorCode(() => b.service.confirmJoin(LOCAL_OWNER_UI, expiring.id, 'AAAA-BBBB-CCCC-DDDD')),
    ).toBe('invitation-expired')
    expect(a.service.trustedNodes(LOCAL_OWNER_UI)).toEqual([])
    expect(b.service.trustedNodes(LOCAL_OWNER_UI)).toEqual([])

    const invitation = a.service.createPairingInvitation(LOCAL_OWNER_UI)
    const request = b.service.beginJoin(LOCAL_OWNER_UI, invitation)
    const pending = a.service.registerJoinRequest(request)
    expect(
      errorCode(() => b.service.confirmJoin(LOCAL_OWNER_UI, invitation.id, '0000-0000-0000-0000')),
    ).toBe('confirmation-mismatch')
    expect(
      errorCode(() =>
        a.service.confirmPairingOnTrusted(LOCAL_OWNER_UI, invitation.id, pending.code),
      ),
    ).toBeUndefined()
    expect(
      errorCode(() => b.service.confirmJoin(LOCAL_OWNER_UI, invitation.id, pending.code)),
    ).toBeUndefined()
    expect(a.service.trustedNodes(LOCAL_OWNER_UI)).toEqual([])
    expect(
      errorCode(() => a.service.completePairingInvitation(LOCAL_OWNER_UI, invitation.id)),
    ).toBe('confirmation-required')
    expect(a.service.trustedNodes(LOCAL_OWNER_UI)).toEqual([])

    const fresh = a.service.createPairingInvitation(LOCAL_OWNER_UI)
    const freshRequest = b.service.beginJoin(LOCAL_OWNER_UI, fresh)
    const freshPending = a.service.registerJoinRequest(freshRequest)
    a.service.confirmPairingOnTrusted(LOCAL_OWNER_UI, fresh.id, freshPending.code)
    const confirmation = b.service.confirmJoin(LOCAL_OWNER_UI, fresh.id, freshPending.code)
    a.service.acceptJoinerConfirmation(fresh.id, confirmation)
    const result = a.service.completePairingInvitation(LOCAL_OWNER_UI, fresh.id)
    b.service.acceptPairingCompletion(fresh.id, result.credential)
    expect(a.service.trustedNodes(LOCAL_OWNER_UI).map((node) => node.nodeId)).toEqual(['pc-b'])

    expect(errorCode(() => a.service.completePairingInvitation(LOCAL_OWNER_UI, fresh.id))).toBe(
      'invitation-used',
    )
    expect(
      errorCode(() =>
        a.service.confirmPairingOnTrusted(LOCAL_OWNER_UI, fresh.id, freshPending.code),
      ),
    ).toBe('invitation-used')
    const reusedRequest = c.service.beginJoin(LOCAL_OWNER_UI, fresh)
    expect(errorCode(() => a.service.registerJoinRequest(reusedRequest))).toBe('invitation-used')
    expect(a.service.trustedNodes(LOCAL_OWNER_UI).map((node) => node.nodeId)).toEqual(['pc-b'])
    expect(c.service.trustedNodes(LOCAL_OWNER_UI)).toEqual([])
    await a.service.stop()
    await b.service.stop()
    await c.service.stop()
  })

  it('denies a pending pairing without committing trust and blocks invitation reuse', async () => {
    const { service: a } = await leaderService({ nodeId: 'pc-a' })
    const b = makeService({ nodeId: 'pc-b', raft: singleRaft(new ManualClock()) })
    await b.service.start()
    await b.service.configureCluster(LOCAL_OWNER_UI, {})
    const invitation = a.createPairingInvitation(LOCAL_OWNER_UI)
    const request = b.service.beginJoin(LOCAL_OWNER_UI, invitation)
    const pending = a.registerJoinRequest(request)
    expect(a.pendingPairings(LOCAL_OWNER_UI).map((item) => item.invitationId)).toEqual([
      invitation.id,
    ])
    a.denyPairingInvitation(LOCAL_OWNER_UI, invitation.id)
    expect(a.pendingPairings(LOCAL_OWNER_UI)).toEqual([])
    expect(a.trustedNodes(LOCAL_OWNER_UI)).toEqual([])
    expect(b.service.trustedNodes(LOCAL_OWNER_UI)).toEqual([])
    expect(
      errorCode(() => a.confirmPairingOnTrusted(LOCAL_OWNER_UI, invitation.id, pending.code)),
    ).toBe('invitation-used')
    expect(errorCode(() => a.completePairingInvitation(LOCAL_OWNER_UI, invitation.id))).toBe(
      'invitation-used',
    )
    await a.stop()
    await b.service.stop()
  })

  it('rejects revoked nodes, gives them no further access and allows only fresh pairing to re-add them', async () => {
    let { service: a, owner, clock, dir } = await leaderService({ nodeId: 'pc-a' })
    const b = makeService({ nodeId: 'pc-b', raft: singleRaft(new ManualClock()) })
    await b.service.start()
    await b.service.configureCluster(LOCAL_OWNER_UI, {})
    const paired = pair(a, b.service)
    const bPublicKey = paired.trustedNode.publicKey
    expect(a.authorizeNode('pc-b', bPublicKey)).toBe(true)

    const binding = nodeRevokeProofBinding(CLUSTER_ID, 'pc-b')
    const proof = makeProof(owner, 'owner-1', binding, { proofId: 'revoke-pc-b' })
    const status = await a.revokeNode(LOCAL_OWNER_UI, 'pc-b', proof)
    expect(status.trustedNodes.map((node) => node.nodeId)).toEqual([])
    expect(status.revokedNodes.map((node) => node.nodeId)).toContain('pc-b')
    expect(status.replicatedRevokedNodeIds).toContain('pc-b')
    expect(errorCode(() => a.assertNodeAuthorized('pc-b', bPublicKey))).toBe('node-revoked')
    expect(a.authorizeNode('pc-b', bPublicKey)).toBe(false)
    expect(a.authorizeCredential(paired.credential)).toBe(false)
    expect(a.pendingPairings(LOCAL_OWNER_UI)).toEqual([])
    expect(await rejectionCode(a.revokeNode(LOCAL_OWNER_UI, 'pc-b', proof))).toBe('already-revoked')
    expect(errorCode(() => a.adminStatus({ kind: 'model-session', sessionId: 's' }))).toBe(
      'admin-forbidden',
    )
    expect(a.status().activeLeader).toBe(true)
    expect(clock.now()).toBeGreaterThan(0)

    await a.stop()
    a = makeService({
      stateDir: dir,
      nodeId: 'pc-a',
      wallClock: () => 1000,
      raft: singleRaft(clock, () => 1000),
    }).service
    await a.start()
    expect(a.trustedNodes(LOCAL_OWNER_UI)).toEqual([])
    expect(a.adminStatus(LOCAL_OWNER_UI).revokedNodes.map((node) => node.nodeId)).toContain('pc-b')
    expect(a.authorizeNode('pc-b', bPublicKey)).toBe(false)
    expect(errorCode(() => a.assertNodeAuthorized('pc-b', bPublicKey))).toBe('node-revoked')
    await clock.advance(150)
    await waitFor(() => a.status().activeLeader)

    const fresh = pair(a, b.service)
    expect(fresh.trustedNode.nodeId).toBe('pc-b')
    expect(a.trustedNodes(LOCAL_OWNER_UI).map((node) => node.nodeId)).toEqual(['pc-b'])
    expect(a.authorizeNode('pc-b', bPublicKey)).toBe(true)
    expect(a.authorizeCredential(fresh.credential)).toBe(true)
    await a.stop()
    await b.service.stop()
  })

  it('never accepts Telegram-derived credentials or writes a Telegram token to state', async () => {
    const secret = '123456789:AAHtelegram-secret-token-value-should-never-appear'
    const dir = tempDir()
    const clock = new ManualClock()
    const { service } = makeService({
      stateDir: dir,
      raft: singleRaft(clock),
    })
    await service.start()
    await service.configureCluster(LOCAL_OWNER_UI, {
      bootstrapOwner: {
        registration: registration(makeOwner(), 'owner-1'),
        localConfirmation: true,
      },
    })
    await clock.advance(150)
    const derived = createHash('sha256').update(secret).digest('hex')
    const nodeId = service.status().nodeId ?? 'missing-node-id'
    const forged = {
      nodeId: 'telegram-node',
      publicKey: derived,
      credentialId: 'telegram-credential',
      invitationId: 'telegram-invitation',
      issuerNodeId: nodeId,
      issuerPublicKey: derived,
      issuedAt: 1000,
      signature: createHash('sha256').update(`token:${secret}`).digest('base64url'),
    } satisfies NodeCredential
    expect(service.authorizeCredential(forged)).toBe(false)
    expect(service.authorizeNode('telegram-node', derived)).toBe(false)
    expect(errorCode(() => service.assertNodeAuthorized('telegram-node', derived))).toBe(
      'unknown-node',
    )
    for (const file of readdirSync(dir)) {
      expect(readFileSync(join(dir, file), 'utf8')).not.toContain(secret)
    }
    expect(JSON.stringify(service.adminStatus(LOCAL_OWNER_UI))).not.toContain(secret)
    await service.stop()
  })
})

describe('owner-device authority and replicated owner trust', () => {
  it('bootstraps owner trust on explicit local confirmation even on a worker-role PC and keeps no owner key or signer', async () => {
    const owner = makeOwner()
    const clock = new ManualClock()
    const { service, dir } = makeService({
      nodeId: 'pc-w',
      role: 'worker',
      raft: singleRaft(clock, () => 1000, {
        voters: ['n1'],
        workers: ['pc-w'],
        learner: true,
      }),
    })
    await service.start()
    await service.configureCluster(LOCAL_OWNER_UI, {
      role: 'worker',
      bootstrapOwner: {
        registration: registration(owner, 'owner-1'),
        localConfirmation: true,
      },
    })
    const status = service.adminStatus(LOCAL_OWNER_UI)
    expect(status.role).toBe('worker')
    expect(status.ownerConfigured).toBe(true)
    expect(status.owners).toHaveLength(1)
    expect(status.owners[0]).toMatchObject({
      credentialId: 'owner-1',
      publicKey: owner.publicKey,
      rpId: RP_ID,
      origin: ORIGIN,
    })
    const statusJson = JSON.stringify(status)
    expect(statusJson).not.toContain('PRIVATE KEY')
    expect(statusJson).not.toContain('privateKey')
    expect(Object.keys(clusterModule).filter((name) => /sign|private|secret/i.test(name))).toEqual(
      [],
    )
    const ownerPrivatePem = owner.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString()
    expect(statusJson).not.toContain(ownerPrivatePem)
    for (const file of readdirSync(dir)) {
      const text = readFileSync(join(dir, file), 'utf8')
      expect(text).not.toContain(ownerPrivatePem)
    }
    await service.stop()
  })

  it('requires proof from an already-trusted owner for later owner-device add and remove', async () => {
    const { service, owner } = await leaderService()
    const owner2 = makeOwner()
    const owner3 = makeOwner()
    const config: OwnerAuthorityConfig = {
      clusterId: CLUSTER_ID,
      rpId: RP_ID,
      origin: ORIGIN,
    }
    const device2 = registration(owner2, 'owner-2')
    const add2 = ownerAddCommand(config, device2)
    const bindingAdd2 = ownerTrustCommandBinding(add2)

    expect(await rejectionCode(service.addOwnerDevice(LOCAL_OWNER_UI, device2))).toBe(
      'owner-proof-required',
    )
    expect(
      await rejectionCode(
        service.addOwnerDevice(
          LOCAL_OWNER_UI,
          device2,
          makeProof(owner2, 'owner-2', bindingAdd2, { proofId: 'self-enroll' }),
        ),
      ),
    ).toBe('unknown-owner-device')
    const device3 = registration(owner3, 'owner-3')
    const proofForDevice2 = makeProof(owner, 'owner-1', bindingAdd2, {
      proofId: 'wrong-binding',
    })
    expect(
      await rejectionCode(service.addOwnerDevice(LOCAL_OWNER_UI, device3, proofForDevice2)),
    ).toBe('binding-mismatch')
    expect(
      await rejectionCode(
        service.addOwnerDevice(
          LOCAL_OWNER_UI,
          device2,
          makeProof(owner, 'owner-1', bindingAdd2, {
            proofId: 'no-user-verification',
            userVerified: false,
          }),
        ),
      ),
    ).toBe('user-verification-required')
    expect(service.adminStatus(LOCAL_OWNER_UI).owners.map((item) => item.credentialId)).toEqual([
      'owner-1',
    ])
    const beforeAdd = service.adminStatus(LOCAL_OWNER_UI).lastLogIndex

    const addProof = makeProof(owner, 'owner-1', bindingAdd2, { proofId: 'add-owner-2' })
    const added = await service.addOwnerDevice(LOCAL_OWNER_UI, device2, addProof)
    expect(added.owners.map((item) => item.credentialId)).toEqual(['owner-1', 'owner-2'])
    expect(added.ownerRevision).toBe(2)
    expect(added.lastLogIndex).toBeGreaterThan(beforeAdd)

    const afterAdd = service.adminStatus(LOCAL_OWNER_UI).lastLogIndex
    expect(await rejectionCode(service.addOwnerDevice(LOCAL_OWNER_UI, device2, addProof))).toBe(
      'proof-replayed',
    )
    expect(service.adminStatus(LOCAL_OWNER_UI).lastLogIndex).toBe(afterAdd)

    const remove1 = ownerRemoveCommand(config, 'owner-1')
    const removeProof = makeProof(owner2, 'owner-2', ownerTrustCommandBinding(remove1), {
      proofId: 'remove-owner-1',
    })
    const removed = await service.removeOwnerDevice(LOCAL_OWNER_UI, 'owner-1', removeProof)
    expect(removed.owners.map((item) => item.credentialId)).toEqual(['owner-2'])
    expect(
      await rejectionCode(service.removeOwnerDevice(LOCAL_OWNER_UI, 'owner-1', removeProof)),
    ).toBe('proof-replayed')

    const add3 = ownerAddCommand(config, device3)
    const revokedKeyProof = makeProof(owner, 'owner-1', ownerTrustCommandBinding(add3), {
      proofId: 'revoked-key-add',
    })
    expect(
      await rejectionCode(service.addOwnerDevice(LOCAL_OWNER_UI, device3, revokedKeyProof)),
    ).toBe('unknown-owner-device')
    expect(service.adminStatus(LOCAL_OWNER_UI).owners.map((item) => item.credentialId)).toEqual([
      'owner-2',
    ])

    const badOriginDevice = registration(owner3, 'owner-3', {
      origin: 'https://other.local',
    })
    const badOriginCommand = ownerAddCommand(config, badOriginDevice)
    expect(
      await rejectionCode(
        service.addOwnerDevice(
          LOCAL_OWNER_UI,
          badOriginDevice,
          makeProof(owner2, 'owner-2', ownerTrustCommandBinding(badOriginCommand), {
            proofId: 'bad-origin',
          }),
        ),
      ),
    ).toBe('origin-mismatch')
    const unverifiedDevice = registration(owner3, 'owner-3', { userVerified: false })
    const unverifiedCommand = ownerAddCommand(config, unverifiedDevice)
    expect(
      await rejectionCode(
        service.addOwnerDevice(
          LOCAL_OWNER_UI,
          unverifiedDevice,
          makeProof(owner2, 'owner-2', ownerTrustCommandBinding(unverifiedCommand), {
            proofId: 'bad-uv',
          }),
        ),
      ),
    ).toBe('user-verification-required')
    await service.stop()
  })

  it('runs the injected proof verifier and refuses an invalid assertion', async () => {
    const clock = new ManualClock()
    let calls = 0
    const rejectingVerifier: OwnerProofVerifier = {
      verify: () => {
        calls += 1
        return false
      },
    }
    const owner = makeOwner()
    const { service } = makeService({
      raft: singleRaft(clock, () => 1000),
      wallClock: () => 1000,
      verifier: rejectingVerifier,
    })
    await service.start()
    await service.configureCluster(LOCAL_OWNER_UI, {
      bootstrapOwner: {
        registration: registration(owner, 'owner-1'),
        localConfirmation: true,
      },
    })
    await clock.advance(150)
    await waitFor(() => service.status().activeLeader)
    const owner2 = makeOwner()
    const config: OwnerAuthorityConfig = {
      clusterId: CLUSTER_ID,
      rpId: RP_ID,
      origin: ORIGIN,
    }
    const device2 = registration(owner2, 'owner-2')
    const command = ownerAddCommand(config, device2)
    const proof = makeProof(owner, 'owner-1', ownerTrustCommandBinding(command), {
      proofId: 'fake-verifier-reject',
    })
    expect(await rejectionCode(service.addOwnerDevice(LOCAL_OWNER_UI, device2, proof))).toBe(
      'invalid-proof',
    )
    expect(calls).toBeGreaterThan(0)
    expect(service.adminStatus(LOCAL_OWNER_UI).owners.map((item) => item.credentialId)).toEqual([
      'owner-1',
    ])
    await service.stop()
  })

  it('blocks owner administration after the last owner key is removed and recovers only by local reset', async () => {
    const { service, owner, dir, clock } = await leaderService()
    const config: OwnerAuthorityConfig = {
      clusterId: CLUSTER_ID,
      rpId: RP_ID,
      origin: ORIGIN,
    }
    const selfRemove = ownerRemoveCommand(config, 'owner-1')
    const removeProof = makeProof(owner, 'owner-1', ownerTrustCommandBinding(selfRemove), {
      proofId: 'remove-last-owner',
    })
    const after = await service.removeOwnerDevice(LOCAL_OWNER_UI, 'owner-1', removeProof)
    expect(after.owners).toEqual([])

    const owner2 = makeOwner()
    const device2 = registration(owner2, 'owner-2')
    const add2 = ownerAddCommand(config, device2)
    expect(
      await rejectionCode(
        service.addOwnerDevice(
          LOCAL_OWNER_UI,
          device2,
          makeProof(owner2, 'owner-2', ownerTrustCommandBinding(add2), {
            proofId: 'after-owner-loss',
          }),
        ),
      ),
    ).toBe('unknown-owner-device')

    expect(await rejectionCode(service.resetLocalCluster({ kind: 'peer', nodeId: 'n1' }))).toBe(
      'admin-forbidden',
    )
    expect(await rejectionCode(service.resetLocalCluster({ kind: 'owner-device' }))).toBe(
      'admin-forbidden',
    )
    await service.resetLocalCluster(LOCAL_OWNER_UI)
    expect(service.activationState).toBe('enabled-unconfigured')
    expect(service.status().running).toBe(false)
    expect(existsSync(join(dir, 'cluster.json'))).toBe(false)
    expect(readdirSync(dir).some((name) => name.includes('.bak-'))).toBe(true)

    const newOwner = makeOwner()
    const reconfigured = await service.configureCluster(LOCAL_OWNER_UI, {
      bootstrapOwner: {
        registration: registration(newOwner, 'owner-new'),
        localConfirmation: true,
      },
    })
    expect(reconfigured.ownerConfigured).toBe(true)
    expect(reconfigured.owners.map((item) => item.credentialId)).toEqual(['owner-new'])
    await clock.advance(150)
    await waitFor(() => service.status().activeLeader)
    await service.stop()
  })

  it('refuses admin calls from peers, model sessions, helpers and anonymous callers', async () => {
    const { service, owner } = await leaderService()
    const owner2 = makeOwner()
    const config: OwnerAuthorityConfig = {
      clusterId: CLUSTER_ID,
      rpId: RP_ID,
      origin: ORIGIN,
    }
    const device2 = registration(owner2, 'owner-2')
    const addProof = makeProof(
      owner,
      'owner-1',
      ownerTrustCommandBinding(ownerAddCommand(config, device2)),
      { proofId: 'owner-device-caller' },
    )
    const callers: AdminCaller[] = [
      { kind: 'peer', nodeId: 'pc-b' },
      { kind: 'model-session', sessionId: 'session-1' },
      { kind: 'helper-session', sessionId: 'helper-1' },
      { kind: 'anonymous' },
    ]
    for (const caller of callers) {
      expect(errorCode(() => service.adminStatus(caller))).toBe('admin-forbidden')
      expect(errorCode(() => service.trustedNodes(caller))).toBe('admin-forbidden')
      expect(errorCode(() => service.trustedOwners(caller))).toBe('admin-forbidden')
      expect(errorCode(() => service.discoveredCandidates(caller))).toBe('admin-forbidden')
      expect(errorCode(() => service.createPairingInvitation(caller))).toBe('admin-forbidden')
      expect(errorCode(() => service.pendingPairings(caller))).toBe('admin-forbidden')
      expect(await rejectionCode(service.addOwnerDevice(caller, device2, addProof))).toBe(
        'admin-forbidden',
      )
      expect(
        await rejectionCode(
          service.revokeNode(
            caller,
            'pc-b',
            makeProof(owner, 'owner-1', nodeRevokeProofBinding(CLUSTER_ID, 'pc-b'), {
              proofId: 'denied-revoke',
            }),
          ),
        ),
      ).toBe('admin-forbidden')
      expect(await rejectionCode(service.changeNodeRole(caller, 'pc-b', 'worker', {}))).toBe(
        'admin-forbidden',
      )
    }
    expect(service.adminStatus(LOCAL_OWNER_UI).owners.map((item) => item.credentialId)).toEqual([
      'owner-1',
    ])

    const added = await service.addOwnerDevice(
      { kind: 'owner-device', nodeId: 'pc-a' },
      device2,
      addProof,
    )
    expect(added.owners.map((item) => item.credentialId)).toEqual(['owner-1', 'owner-2'])
    expect(await rejectionCode(service.configureCluster(LOCAL_OWNER_UI, {}))).toBe(
      'already-configured',
    )

    const headlessClock = new ManualClock()
    const headless = makeService({
      hasOwnerUi: false,
      raft: singleRaft(headlessClock),
    }).service
    await headless.start()
    await headless.configureCluster(LOCAL_OWNER_UI, {})
    const headlessProof = makeProof(
      owner,
      'owner-1',
      ownerTrustCommandBinding(ownerAddCommand(config, registration(owner2, 'owner-headless'))),
      { proofId: 'headless-proof' },
    )
    expect(
      await rejectionCode(
        headless.addOwnerDevice(
          LOCAL_OWNER_UI,
          registration(owner2, 'owner-headless'),
          headlessProof,
        ),
      ),
    ).toBe('owner-ui-required')
    expect(headless.adminStatus(LOCAL_OWNER_UI).owners).toEqual([])
    await headless.stop()
    await service.stop()
  })

  it('reduces tampered or unproven leader proposals without changing replicated state', async () => {
    const owner = makeOwner()
    const config: OwnerAuthorityConfig = {
      clusterId: CLUSTER_ID,
      rpId: RP_ID,
      origin: ORIGIN,
    }
    const bootstrapped = bootstrapOwnerTrust(
      emptyOwnerTrustState(CLUSTER_ID),
      config,
      registration(owner, 'owner-1'),
      { hasOwnerUi: true, nodeRole: 'voter' },
      { localConfirmation: true, now: 1000 },
    )
    const state = await applyClusterCommand(
      initialClusterState(CLUSTER_ID),
      {
        index: 1,
        command: {
          type: 'cluster.genesis',
          id: 'genesis',
          clusterId: CLUSTER_ID,
          nodeId: 'n1',
          ownerTrust: bootstrapped,
          localConfirmation: true,
        },
      },
      config,
      verifier,
    )
    expect(state.ownerTrust.configured).toBe(true)
    expect(state.ownerTrust.ownerDevices.map((item) => item.credentialId)).toEqual(['owner-1'])
    expect(() => assertSnapshotSafe(state)).not.toThrow()

    const owner2 = makeOwner()
    const device2 = registration(owner2, 'owner-2')
    const unproven = ownerAddCommand(config, device2)
    expect(
      await applyClusterCommand(
        state,
        { index: 2, command: { type: 'owner-trust', id: 'cmd-1', command: unproven } },
        config,
        verifier,
      ),
    ).toBe(state)

    const tamperedProof = makeProof(
      owner,
      'owner-1',
      ownerTrustCommandBinding(ownerAddCommand(config, registration(owner2, 'owner-other'))),
      { proofId: 'tampered-owner-add' },
    )
    expect(
      await applyClusterCommand(
        state,
        {
          index: 2,
          command: {
            type: 'owner-trust',
            id: 'cmd-2',
            command: ownerAddCommand(config, device2, tamperedProof),
          },
        },
        config,
        verifier,
      ),
    ).toBe(state)
    expect(
      await applyClusterCommand(
        state,
        {
          index: 2,
          command: {
            type: 'owner-trust',
            id: 'cmd-3',
            command: ownerAddCommand(
              config,
              device2,
              makeProof(owner, 'owner-1', ownerTrustCommandBinding(unproven), {
                proofId: 'no-uv-owner-add',
                userVerified: false,
              }),
            ),
          },
        },
        config,
        verifier,
      ),
    ).toBe(state)
    expect(
      await applyClusterCommand(
        state,
        { index: 2, command: { type: 'node.revoke', id: 'cmd-4', nodeId: 'pc-b' } },
        config,
        verifier,
      ),
    ).toBe(state)

    const policy = createRemoteAgentsMembershipPolicy(config, verifier)
    const change: MembershipChange = { kind: 'worker.add', nodeId: 'pc-b' }
    expect(await policy.authorizeApply(change, state)).toMatchObject({
      ok: false,
      code: 'owner-proof-required',
    })
    const wrongProof = makeProof(
      owner,
      'owner-1',
      membershipProofBinding(CLUSTER_ID, { kind: 'worker.add', nodeId: 'pc-c' }),
      { proofId: 'wrong-membership-binding' },
    )
    const wrongChange: MembershipChange = { ...change, authorization: wrongProof }
    expect(await policy.authorizeApply(wrongChange, state)).toMatchObject({
      ok: false,
      code: 'binding-mismatch',
    })
    expect(
      await applyClusterCommand(state, { index: 2, command: wrongChange }, config, verifier),
    ).toBe(state)
    const validProof = makeProof(owner, 'owner-1', membershipProofBinding(CLUSTER_ID, change), {
      proofId: 'valid-membership',
    })
    const validChange: MembershipChange = { ...change, authorization: validProof }
    expect(await policy.authorizeApply(validChange, state)).toEqual({ ok: true })
    const applied = await applyClusterCommand(
      state,
      { index: 2, command: validChange },
      config,
      verifier,
    )
    expect(applied.ownerTrust.consumedProofIds).toContain('valid-membership')
    expect(await policy.authorizeApply(validChange, applied)).toMatchObject({
      ok: false,
      code: 'proof-replayed',
    })
  })

  it('persists owner trust in transcript-free snapshots and restores consumed proof ids', async () => {
    const clock = new ManualClock()
    const owner = makeOwner()
    const dir = tempDir()
    const { service } = makeService({
      stateDir: dir,
      raft: singleRaft(clock, () => 1000, { snapshotThreshold: 1 }),
    })
    await service.start()
    await service.configureCluster(LOCAL_OWNER_UI, {
      bootstrapOwner: {
        registration: registration(owner, 'owner-1'),
        localConfirmation: true,
      },
    })
    await clock.advance(150)
    await waitFor(() => service.status().activeLeader)
    const identityFile = JSON.parse(readFileSync(join(dir, 'identity.json'), 'utf8')) as {
      readonly privateKey: string
    }
    const owner2 = makeOwner()
    const config: OwnerAuthorityConfig = {
      clusterId: CLUSTER_ID,
      rpId: RP_ID,
      origin: ORIGIN,
    }
    const device2 = registration(owner2, 'owner-2')
    const proof = makeProof(
      owner,
      'owner-1',
      ownerTrustCommandBinding(ownerAddCommand(config, device2)),
      { proofId: 'snapshot-owner-add' },
    )
    await service.addOwnerDevice(LOCAL_OWNER_UI, device2, proof)
    expect(service.adminStatus(LOCAL_OWNER_UI).owners.map((item) => item.credentialId)).toEqual([
      'owner-1',
      'owner-2',
    ])
    await waitFor(() => {
      if (!existsSync(join(dir, 'raft-state.json'))) return false
      const parsed = JSON.parse(readFileSync(join(dir, 'raft-state.json'), 'utf8')) as {
        readonly snapshot?: { readonly index?: number } | null
      }
      return (
        parsed.snapshot !== null &&
        parsed.snapshot !== undefined &&
        (parsed.snapshot.index ?? 0) >= 3
      )
    })
    const persisted = JSON.parse(
      readFileSync(join(dir, 'raft-state.json'), 'utf8'),
    ) as RaftPersistedStateV2<ClusterReplicatedState>
    expect(persisted.snapshot).not.toBeNull()
    const snapshotState = persisted.snapshot?.state as ClusterReplicatedState
    expect(() => assertSnapshotSafe(snapshotState)).not.toThrow()
    expect(snapshotState.ownerTrust.ownerDevices.map((item) => item.credentialId)).toEqual([
      'owner-1',
      'owner-2',
    ])
    expect(snapshotState.ownerTrust.ownerDevices[1]?.publicKey).toBe(owner2.publicKey)
    expect(snapshotState.ownerTrust.consumedProofIds).toContain('snapshot-owner-add')
    const snapshotJson = JSON.stringify(snapshotState)
    expect(snapshotJson).not.toMatch(/PRIVATE KEY|privateKey|transcript|attachment/i)
    expect(snapshotJson).not.toContain(identityFile.privateKey)

    await service.stop()
    const restarted = makeService({
      stateDir: dir,
      raft: singleRaft(clock, () => 1000, { snapshotThreshold: 1 }),
    }).service
    await restarted.start()
    const status = restarted.adminStatus(LOCAL_OWNER_UI)
    expect(status.ownerConfigured).toBe(true)
    expect(status.owners.map((item) => item.credentialId)).toEqual(['owner-1', 'owner-2'])
    expect(status.snapshotIndex).toBeGreaterThan(0)
    await clock.advance(150)
    await waitFor(() => restarted.status().activeLeader)
    expect(await rejectionCode(restarted.addOwnerDevice(LOCAL_OWNER_UI, device2, proof))).toBe(
      'proof-replayed',
    )
    await restarted.stop()
  })
})

interface ServiceClusterOptions {
  readonly wallClocks?: Readonly<Record<string, () => number>>
  readonly randoms?: Readonly<Record<string, number>>
  readonly now?: () => number
  readonly snapshotThreshold?: number
}

/** Deterministic synchronous storage: no real file I/O interleaves with ManualClock steps. */
class MemoryClusterStorage implements RaftStorage<ClusterReplicatedState> {
  private value: RaftPersistedState<ClusterReplicatedState> | null = null

  load(): RaftPersistedState<ClusterReplicatedState> | null {
    return this.value === null
      ? null
      : (structuredClone(this.value) as RaftPersistedState<ClusterReplicatedState>)
  }

  save(state: RaftPersistedState<ClusterReplicatedState>): void {
    this.value = structuredClone(state) as RaftPersistedState<ClusterReplicatedState>
  }
}

class ServiceCluster {
  readonly clock = new ManualClock()
  readonly network = new InProcessNetwork()
  readonly owner = makeOwner()
  readonly owner2 = makeOwner()
  readonly services = new Map<string, RemoteAgentsCluster>()
  readonly dirs = new Map<string, string>()
  readonly roles = new Map<string, NodeRole>()
  readonly raftConfigs = new Map<string, ClusterRaftOptions>()
  private readonly raftStorages = new Map<string, MemoryClusterStorage>()
  private readonly wallClocks: Readonly<Record<string, () => number>>
  private readonly randoms: Readonly<Record<string, number>>
  private readonly now: () => number
  private readonly snapshotThreshold: number | undefined

  constructor(options: ServiceClusterOptions = {}) {
    this.wallClocks = options.wallClocks ?? {}
    this.randoms = options.randoms ?? { n1: 0, n2: 0.1, n3: 0.4, w1: 0.6, w2: 0.7 }
    this.now = options.now ?? (() => 1000)
    this.snapshotThreshold = options.snapshotThreshold
  }

  wallClock(id: string): () => number {
    const clock = this.wallClocks[id]
    return clock ?? (() => 1000)
  }

  proof(
    signer: TestOwner,
    credentialId: string,
    binding: OwnerProofBinding,
    proofId: string,
    times: { readonly issuedAt?: number; readonly expiresAt?: number } = {},
  ): OwnerProof {
    return makeProof(signer, credentialId, binding, {
      proofId,
      issuedAt: times.issuedAt ?? 900,
      expiresAt: times.expiresAt ?? 5000,
    })
  }

  private optionsFor(
    id: string,
    role: NodeRole,
    raft: ClusterRaftOptions,
  ): RemoteAgentsClusterOptions {
    const dir = this.dirs.get(id)
    if (dir === undefined) throw new Error(`missing state dir for ${id}`)
    let storage = this.raftStorages.get(id)
    if (storage === undefined) {
      storage = new MemoryClusterStorage()
      this.raftStorages.set(id, storage)
    }
    return {
      stateDir: dir,
      verifier,
      rpId: RP_ID,
      origin: ORIGIN,
      hasOwnerUi: true,
      clusterId: CLUSTER_ID,
      nodeId: id,
      role,
      now: this.now,
      wallClock: this.wallClock(id),
      raft: {
        clock: this.clock,
        endpoints: ENDPOINTS,
        transport: this.network.transportFor(id),
        random: () => this.randoms[id] ?? 0.9,
        ...CLUSTER_TIMING,
        ...(raft.storage === undefined ? { storage } : {}),
        ...(this.snapshotThreshold === undefined
          ? {}
          : { snapshotThreshold: this.snapshotThreshold }),
        ...raft,
      },
    }
  }

  async configureNode(
    id: string,
    role: NodeRole,
    raft: ClusterRaftOptions = {},
    bootstrapOwner?: { readonly owner: TestOwner; readonly credentialId: string },
  ): Promise<RemoteAgentsCluster> {
    this.dirs.set(id, tempDir())
    this.roles.set(id, role)
    this.raftConfigs.set(id, raft)
    const service = new RemoteAgentsCluster(this.optionsFor(id, role, raft))
    this.network.attach(id, service)
    this.services.set(id, service)
    await service.start()
    await service.configureCluster(LOCAL_OWNER_UI, {
      role,
      ...(bootstrapOwner === undefined
        ? {}
        : {
            bootstrapOwner: {
              registration: registration(bootstrapOwner.owner, bootstrapOwner.credentialId),
              localConfirmation: true,
            },
          }),
    })
    return service
  }

  service(id: string): RemoteAgentsCluster {
    const service = this.services.get(id)
    if (service === undefined) throw new Error(`missing service ${id}`)
    return service
  }

  dir(id: string): string {
    const dir = this.dirs.get(id)
    if (dir === undefined) throw new Error(`missing dir ${id}`)
    return dir
  }

  async restart(id: string): Promise<RemoteAgentsCluster> {
    const old = this.service(id)
    await old.stop()
    const role = this.roles.get(id) ?? 'voter'
    const service = new RemoteAgentsCluster(
      this.optionsFor(id, role, this.raftConfigs.get(id) ?? {}),
    )
    this.network.attach(id, service)
    this.services.set(id, service)
    await service.start()
    return service
  }

  private async tick(delta: number): Promise<void> {
    await this.clock.advance(delta)
    await settle()
    const active = [...this.services.values()].filter((service) => {
      const status = service.status()
      return status.state === 'configured' && status.activeLeader
    })
    expect(active.length, `two active leaders at ${this.clock.now()}ms`).toBeLessThanOrEqual(1)
  }

  async advance(ms: number, step = 10): Promise<void> {
    let remaining = ms
    while (remaining > 0) {
      const delta = Math.min(step, remaining)
      await this.tick(delta)
      remaining -= delta
    }
  }

  async waitFor(predicate: () => boolean, attempts = 600): Promise<void> {
    for (let attempt = 0; attempt < attempts; attempt += 1) {
      if (predicate()) return
      if (attempt > 0 && attempt % 40 === 0) await this.tick(50)
      else await settle()
    }
    throw new Error('condition was not reached')
  }

  async createVoterCluster(): Promise<void> {
    await this.configureNode('n1', 'voter', {}, { owner: this.owner, credentialId: 'owner-1' })
    await this.advance(600)
    await this.waitFor(() => this.service('n1').status().activeLeader)
    expect(this.service('n1').status().activeLeader).toBe(true)
    for (const id of ['n2', 'n3']) {
      const existingVoters = id === 'n2' ? ['n1'] : ['n1', 'n2']
      const service = await this.configureNode(id, 'voter', {
        voters: existingVoters,
        learner: true,
      })
      pair(this.service('n1'), service)
      const endpoint = ENDPOINTS[id]
      if (endpoint === undefined) throw new Error(`missing endpoint ${id}`)
      const binding = membershipProofBinding(CLUSTER_ID, {
        kind: 'voter.add',
        nodeId: id,
        endpoint,
      })
      const proof = this.proof(this.owner, 'owner-1', binding, `add-${id}`)
      await this.service('n1').addNodeVoter(LOCAL_OWNER_UI, id, endpoint, proof)
      await this.waitFor(() => service.status().voters.includes(id))
    }
    await this.waitFor(() =>
      ['n1', 'n2', 'n3'].every(
        (id) =>
          this.service(id).status().voters.join(',') === 'n1,n2,n3' &&
          this.service(id).status().ownerConfigured,
      ),
    )
  }

  async addWorker(id = 'w1'): Promise<RemoteAgentsCluster> {
    const service = await this.configureNode(id, 'worker', {
      voters: ['n1', 'n2', 'n3'],
      workers: [],
      learner: true,
    })
    pair(this.service('n1'), service)
    const endpoint = ENDPOINTS[id]
    if (endpoint === undefined) throw new Error(`missing endpoint ${id}`)
    const binding = membershipProofBinding(CLUSTER_ID, { kind: 'worker.add', nodeId: id, endpoint })
    const proof = this.proof(this.owner, 'owner-1', binding, `add-${id}`)
    await this.service('n1').addNodeWorker(LOCAL_OWNER_UI, id, endpoint, proof)
    await this.waitFor(
      () =>
        service.status().activeRole === 'worker' &&
        this.service('n1').status().workers.includes(id),
    )
    return service
  }

  async addOwnerDevice(
    nodeId: string,
    deviceOwner: TestOwner,
    credentialId: string,
    proofId: string,
    times: { readonly issuedAt?: number; readonly expiresAt?: number } = {},
    signer: { readonly owner: TestOwner; readonly credentialId: string } = {
      owner: this.owner,
      credentialId: 'owner-1',
    },
  ): Promise<void> {
    const config: OwnerAuthorityConfig = { clusterId: CLUSTER_ID, rpId: RP_ID, origin: ORIGIN }
    const device = registration(deviceOwner, credentialId)
    const command = ownerAddCommand(config, device)
    const proof = this.proof(
      signer.owner,
      signer.credentialId,
      ownerTrustCommandBinding(command),
      proofId,
      times,
    )
    await this.service(nodeId).addOwnerDevice(LOCAL_OWNER_UI, device, proof)
  }

  async stopAll(): Promise<void> {
    await Promise.all([...this.services.values()].map((service) => service.stop()))
  }
}

function identityPublicKey(dir: string): string {
  const parsed = JSON.parse(readFileSync(join(dir, 'identity.json'), 'utf8')) as {
    readonly publicKey: string
  }
  return parsed.publicKey
}

describe('cluster membership and roles', () => {
  it('adds and removes workers and changes roles through proof-carrying Raft membership without changing quorum', async () => {
    const cluster = new ServiceCluster()
    await cluster.createVoterCluster()
    const n1 = cluster.service('n1')
    const n2 = cluster.service('n2')
    const n3 = cluster.service('n3')
    expect(n1.status()).toMatchObject({
      activeLeader: true,
      voters: ['n1', 'n2', 'n3'],
      workers: [],
      quorum: 2,
      activeRole: 'voter',
    })
    const w1 = await cluster.addWorker('w1')
    await cluster.waitFor(
      () =>
        ['n1', 'n2', 'n3'].every((id) => cluster.service(id).status().workers.includes('w1')) &&
        w1.status().activeRole === 'worker',
    )
    expect(n1.status()).toMatchObject({
      voters: ['n1', 'n2', 'n3'],
      workers: ['w1'],
      quorum: 2,
    })
    expect(w1.status()).toMatchObject({
      voters: ['n1', 'n2', 'n3'],
      workers: ['w1'],
      quorum: 2,
      activeRole: 'worker',
      activeLeader: false,
      leaderId: 'n1',
    })
    const w1Term = w1.status().term
    const workerVote = await w1.handleRequestVote({
      term: w1Term + 1,
      candidateId: 'w1',
      lastLogIndex: w1.adminStatus(LOCAL_OWNER_UI).lastLogIndex,
      lastLogTerm: w1Term,
    })
    expect(workerVote.voteGranted).toBe(false)
    const workerLeaderAttempt = await n1.handleRequestVote({
      term: n1.status().term + 5,
      candidateId: 'w1',
      lastLogIndex: w1.adminStatus(LOCAL_OWNER_UI).lastLogIndex,
      lastLogTerm: w1Term,
    })
    expect(workerLeaderAttempt.voteGranted).toBe(false)

    const bothProof = cluster.proof(
      cluster.owner,
      'owner-1',
      membershipProofBinding(CLUSTER_ID, {
        kind: 'worker.add',
        nodeId: 'n2',
        endpoint: ENDPOINTS.n2,
      }),
      'role-n2-both',
    )
    await n1.changeNodeRole(LOCAL_OWNER_UI, 'n2', 'both', { 'worker.add': bothProof }, ENDPOINTS.n2)
    await cluster.waitFor(() =>
      ['n1', 'n2', 'n3'].every(
        (id) => cluster.service(id).status().activeRole === (id === 'n2' ? 'both' : 'voter'),
      ),
    )
    expect(n1.status()).toMatchObject({
      voters: ['n1', 'n2', 'n3'],
      workers: ['w1', 'n2'],
      quorum: 2,
    })
    const voterProof = cluster.proof(
      cluster.owner,
      'owner-1',
      membershipProofBinding(CLUSTER_ID, { kind: 'worker.remove', nodeId: 'n2' }),
      'role-n2-voter',
    )
    await n1.changeNodeRole(LOCAL_OWNER_UI, 'n2', 'voter', { 'worker.remove': voterProof })
    await cluster.waitFor(
      () => n2.status().activeRole === 'voter' && !n3.status().workers.includes('n2'),
    )
    expect(n1.status()).toMatchObject({
      voters: ['n1', 'n2', 'n3'],
      workers: ['w1'],
      quorum: 2,
    })
    expect(await rejectionCode(n1.changeNodeRole(LOCAL_OWNER_UI, 'n2', 'both', {}))).toBe(
      'owner-proof-required',
    )
    await cluster.stopAll()
  })

  it('keeps quorum stable for a saturated worker and blocks removed workers and voters', async () => {
    const cluster = new ServiceCluster()
    await cluster.createVoterCluster()
    const n1 = cluster.service('n1')
    const n2 = cluster.service('n2')
    const n3 = cluster.service('n3')
    const w1 = await cluster.addWorker('w1')
    await cluster.waitFor(() => n3.status().workers.includes('w1'))

    cluster.network.isolate('w1')
    await cluster.advance(600)
    expect(n1.status()).toMatchObject({
      activeLeader: true,
      voters: ['n1', 'n2', 'n3'],
      quorum: 2,
    })
    expect(n2.status().quorum).toBe(2)
    const frozenBefore = w1.adminStatus(LOCAL_OWNER_UI).lastLogIndex
    await cluster.addOwnerDevice('n1', cluster.owner2, 'owner-2', 'add-owner-2')
    await cluster.waitFor(() =>
      n3.adminStatus(LOCAL_OWNER_UI).owners.some((item) => item.credentialId === 'owner-2'),
    )
    expect(w1.adminStatus(LOCAL_OWNER_UI).owners.map((item) => item.credentialId)).toEqual([
      'owner-1',
    ])
    expect(w1.adminStatus(LOCAL_OWNER_UI).lastLogIndex).toBe(frozenBefore)
    cluster.network.isolate('w1', false)
    await cluster.advance(300)
    await cluster.waitFor(() =>
      w1.adminStatus(LOCAL_OWNER_UI).owners.some((item) => item.credentialId === 'owner-2'),
    )
    expect(n1.status()).toMatchObject({
      voters: ['n1', 'n2', 'n3'],
      quorum: 2,
    })

    const removeWorkerProof = cluster.proof(
      cluster.owner,
      'owner-1',
      membershipProofBinding(CLUSTER_ID, { kind: 'worker.remove', nodeId: 'w1' }),
      'remove-w1',
    )
    await n1.removeNodeWorker(LOCAL_OWNER_UI, 'w1', removeWorkerProof)
    await cluster.waitFor(
      () =>
        n1.status().workers.length === 0 &&
        ['n2', 'n3'].every((id) => !cluster.service(id).status().workers.includes('w1')) &&
        w1.status().activeRole === undefined,
    )
    const frozenWorker = w1.adminStatus(LOCAL_OWNER_UI).lastLogIndex
    const owner3 = makeOwner()
    await cluster.addOwnerDevice('n1', owner3, 'owner-3', 'add-owner-3')
    await cluster.waitFor(() =>
      n3.adminStatus(LOCAL_OWNER_UI).owners.some((item) => item.credentialId === 'owner-3'),
    )
    await settle()
    expect(w1.adminStatus(LOCAL_OWNER_UI).lastLogIndex).toBe(frozenWorker)
    const removeWorkerAgain = cluster.proof(
      cluster.owner,
      'owner-1',
      membershipProofBinding(CLUSTER_ID, { kind: 'worker.remove', nodeId: 'w1' }),
      'remove-w1-again',
    )
    expect(await rejectionCode(n1.removeNodeWorker(LOCAL_OWNER_UI, 'w1', removeWorkerAgain))).toBe(
      'not-a-member',
    )

    const removeVoterProof = cluster.proof(
      cluster.owner,
      'owner-1',
      membershipProofBinding(CLUSTER_ID, { kind: 'voter.remove', nodeId: 'n3' }),
      'remove-n3',
    )
    await n1.removeNodeVoter(LOCAL_OWNER_UI, 'n3', removeVoterProof)
    await cluster.waitFor(
      () => n2.status().voters.join(',') === 'n1,n2' && n3.status().voters.join(',') === 'n1,n2',
    )
    expect(n1.status()).toMatchObject({ voters: ['n1', 'n2'], quorum: 2 })
    expect(n3.status().activeRole).toBeUndefined()
    const frozenVoter = n3.adminStatus(LOCAL_OWNER_UI).lastLogIndex
    const n2BothProof = cluster.proof(
      cluster.owner,
      'owner-1',
      membershipProofBinding(CLUSTER_ID, {
        kind: 'worker.add',
        nodeId: 'n2',
        endpoint: ENDPOINTS.n2,
      }),
      'n2-both-after-removal',
    )
    await n1.changeNodeRole(
      LOCAL_OWNER_UI,
      'n2',
      'both',
      { 'worker.add': n2BothProof },
      ENDPOINTS.n2,
    )
    await cluster.waitFor(() => n2.status().activeRole === 'both')
    await settle()
    expect(n3.adminStatus(LOCAL_OWNER_UI).lastLogIndex).toBe(frozenVoter)
    const removedVote = await n1.handleRequestVote({
      term: n1.status().term + 5,
      candidateId: 'n3',
      lastLogIndex: frozenVoter,
      lastLogTerm: n3.status().term,
    })
    expect(removedVote.voteGranted).toBe(false)
    const removeVoterAgain = cluster.proof(
      cluster.owner,
      'owner-1',
      membershipProofBinding(CLUSTER_ID, { kind: 'voter.remove', nodeId: 'n3' }),
      'remove-n3-again',
    )
    expect(await rejectionCode(n1.removeNodeVoter(LOCAL_OWNER_UI, 'n3', removeVoterAgain))).toBe(
      'not-a-member',
    )
    await cluster.stopAll()
  })

  it('revokes a worker and a voter through proof-carrying commands and blocks them until fresh pairing', async () => {
    const cluster = new ServiceCluster()
    await cluster.createVoterCluster()
    const n1 = cluster.service('n1')
    const n2 = cluster.service('n2')
    const n3 = cluster.service('n3')
    const w1 = await cluster.addWorker('w1')
    await cluster.waitFor(() => n3.status().workers.includes('w1'))
    const w1PublicKey = identityPublicKey(cluster.dir('w1'))
    expect(n1.authorizeNode('w1', w1PublicKey)).toBe(true)

    const revokeWorkerProof = cluster.proof(
      cluster.owner,
      'owner-1',
      nodeRevokeProofBinding(CLUSTER_ID, 'w1'),
      'revoke-w1',
    )
    await n1.revokeNode(LOCAL_OWNER_UI, 'w1', revokeWorkerProof)
    await cluster.waitFor(() =>
      ['n1', 'n2', 'n3'].every((id) => {
        const status = cluster.service(id).adminStatus(LOCAL_OWNER_UI)
        return (
          !cluster.service(id).status().workers.includes('w1') &&
          status.replicatedRevokedNodeIds.includes('w1') &&
          status.trustedNodes.every((node) => node.nodeId !== 'w1') &&
          status.revokedNodes.some((node) => node.nodeId === 'w1')
        )
      }),
    )
    expect(n1.status()).toMatchObject({ voters: ['n1', 'n2', 'n3'], quorum: 2 })
    expect(errorCode(() => n1.assertNodeAuthorized('w1', w1PublicKey))).toBe('node-revoked')
    expect(n1.authorizeNode('w1', w1PublicKey)).toBe(false)
    await cluster.waitFor(() => !n3.status().workers.includes('w1'))
    const frozenWorker = w1.adminStatus(LOCAL_OWNER_UI).lastLogIndex
    await cluster.addOwnerDevice('n1', cluster.owner2, 'owner-2', 'add-owner-after-revoke')
    await cluster.waitFor(() =>
      n3.adminStatus(LOCAL_OWNER_UI).owners.some((item) => item.credentialId === 'owner-2'),
    )
    await settle()
    expect(w1.adminStatus(LOCAL_OWNER_UI).lastLogIndex).toBe(frozenWorker)

    pair(n1, w1)
    expect(n1.authorizeNode('w1', w1PublicKey)).toBe(true)
    expect(n1.trustedNodes(LOCAL_OWNER_UI).some((node) => node.nodeId === 'w1')).toBe(true)
    expect(n1.adminStatus(LOCAL_OWNER_UI).replicatedRevokedNodeIds).toContain('w1')
    const readdProof = cluster.proof(
      cluster.owner,
      'owner-1',
      membershipProofBinding(CLUSTER_ID, {
        kind: 'worker.add',
        nodeId: 'w1',
        endpoint: ENDPOINTS.w1,
      }),
      'readd-w1',
    )
    await n1.addNodeWorker(LOCAL_OWNER_UI, 'w1', ENDPOINTS.w1, readdProof)
    await cluster.waitFor(
      () =>
        n1.status().workers.includes('w1') &&
        w1.status().activeRole === 'worker' &&
        !n1.adminStatus(LOCAL_OWNER_UI).replicatedRevokedNodeIds.includes('w1'),
    )
    expect(n1.status()).toMatchObject({ voters: ['n1', 'n2', 'n3'], quorum: 2 })

    const n2PublicKey = identityPublicKey(cluster.dir('n2'))
    const revokeVoterProof = cluster.proof(
      cluster.owner,
      'owner-1',
      nodeRevokeProofBinding(CLUSTER_ID, 'n2'),
      'revoke-n2',
    )
    await n1.revokeNode(LOCAL_OWNER_UI, 'n2', revokeVoterProof)
    await cluster.waitFor(
      () => n1.status().voters.join(',') === 'n1,n3' && n3.status().voters.join(',') === 'n1,n3',
    )
    expect(n1.status()).toMatchObject({ voters: ['n1', 'n3'], quorum: 2 })
    expect(n1.authorizeNode('n2', n2PublicKey)).toBe(false)
    expect(errorCode(() => n1.assertNodeAuthorized('n2', n2PublicKey))).toBe('node-revoked')
    expect(n2.status().activeLeader).toBe(false)
    const frozenVoter = n2.adminStatus(LOCAL_OWNER_UI).lastLogIndex
    const owner3 = makeOwner()
    await cluster.addOwnerDevice('n1', owner3, 'owner-3', 'add-owner-after-voter-revoke')
    await cluster.waitFor(() =>
      n3.adminStatus(LOCAL_OWNER_UI).owners.some((item) => item.credentialId === 'owner-3'),
    )
    await settle()
    expect(n2.adminStatus(LOCAL_OWNER_UI).lastLogIndex).toBe(frozenVoter)
    await cluster.stopAll()
  })

  it('rejects missing, tampered, expired and replayed membership and owner-trust commands', async () => {
    const { service: leader, owner } = await leaderService({ nodeId: 'pc-a' })
    const bClock = new ManualClock()
    const b = makeService({ nodeId: 'pc-b', raft: singleRaft(bClock) })
    await b.service.start()
    await b.service.configureCluster(LOCAL_OWNER_UI, {})
    pair(leader, b.service)
    const bId = 'pc-b'
    const bEndpoint: RaftPeerEndpoint = { host: '127.0.0.1', port: 4202 }
    const config: OwnerAuthorityConfig = {
      clusterId: CLUSTER_ID,
      rpId: RP_ID,
      origin: ORIGIN,
    }

    const beforeAdd = leader.adminStatus(LOCAL_OWNER_UI).lastLogIndex
    expect(await rejectionCode(leader.addNodeWorker(LOCAL_OWNER_UI, bId, bEndpoint))).toBe(
      'owner-proof-required',
    )
    expect(leader.status().workers).toEqual([])
    const validBinding = membershipProofBinding(CLUSTER_ID, {
      kind: 'worker.add',
      nodeId: bId,
      endpoint: bEndpoint,
    })
    const validProof = makeProof(owner, 'owner-1', validBinding, { proofId: 'worker-add-b' })
    const tamperedEndpoint: RaftPeerEndpoint = { host: '127.0.0.1', port: 4299 }
    expect(
      await rejectionCode(leader.addNodeWorker(LOCAL_OWNER_UI, bId, tamperedEndpoint, validProof)),
    ).toBe('binding-mismatch')
    expect(leader.adminStatus(LOCAL_OWNER_UI).lastLogIndex).toBe(beforeAdd)
    const expiredProof = makeProof(owner, 'owner-1', validBinding, {
      proofId: 'expired-worker-add',
      issuedAt: 400,
      expiresAt: 500,
    })
    expect(
      await rejectionCode(leader.addNodeWorker(LOCAL_OWNER_UI, bId, bEndpoint, expiredProof)),
    ).toBe('proof-expired')
    const attacker = makeOwner()
    const untrustedProof = makeProof(attacker, 'owner-attacker', validBinding, {
      proofId: 'untrusted-owner',
    })
    expect(
      await rejectionCode(leader.addNodeWorker(LOCAL_OWNER_UI, bId, bEndpoint, untrustedProof)),
    ).toBe('unknown-owner-device')
    expect(leader.status().workers).toEqual([])
    expect(leader.adminStatus(LOCAL_OWNER_UI).lastLogIndex).toBe(beforeAdd)

    await leader.addNodeWorker(LOCAL_OWNER_UI, bId, bEndpoint, validProof)
    expect(leader.status().workers).toEqual([bId])
    const afterAdd = leader.adminStatus(LOCAL_OWNER_UI).lastLogIndex
    expect(
      await rejectionCode(leader.addNodeWorker(LOCAL_OWNER_UI, bId, bEndpoint, validProof)),
    ).toBe('proof-replayed')
    expect(leader.adminStatus(LOCAL_OWNER_UI).lastLogIndex).toBe(afterAdd)

    const ghostRemoveProof = makeProof(
      owner,
      'owner-1',
      membershipProofBinding(CLUSTER_ID, { kind: 'worker.remove', nodeId: 'ghost' }),
      { proofId: 'remove-ghost' },
    )
    expect(
      await rejectionCode(leader.removeNodeWorker(LOCAL_OWNER_UI, 'ghost', ghostRemoveProof)),
    ).toBe('not-a-member')
    const ghostAddProof = makeProof(
      owner,
      'owner-1',
      membershipProofBinding(CLUSTER_ID, { kind: 'worker.add', nodeId: 'ghost' }),
      { proofId: 'add-ghost' },
    )
    expect(
      await rejectionCode(leader.addNodeWorker(LOCAL_OWNER_UI, 'ghost', undefined, ghostAddProof)),
    ).toBe('not-trusted')
    const removeProof = makeProof(
      owner,
      'owner-1',
      membershipProofBinding(CLUSTER_ID, { kind: 'worker.remove', nodeId: bId }),
      { proofId: 'remove-b' },
    )
    await leader.removeNodeWorker(LOCAL_OWNER_UI, bId, removeProof)
    expect(leader.status().workers).toEqual([])

    const owner2 = makeOwner()
    const device2 = registration(owner2, 'owner-2')
    const addCmd = ownerAddCommand(config, device2)
    const beforeOwner = leader.adminStatus(LOCAL_OWNER_UI).lastLogIndex
    expect(await rejectionCode(leader.addOwnerDevice(LOCAL_OWNER_UI, device2))).toBe(
      'owner-proof-required',
    )
    const wrongDevice = registration(owner2, 'owner-x')
    const wrongDeviceProof = makeProof(
      owner,
      'owner-1',
      ownerTrustCommandBinding(ownerAddCommand(config, wrongDevice)),
      { proofId: 'tampered-owner-add' },
    )
    expect(
      await rejectionCode(leader.addOwnerDevice(LOCAL_OWNER_UI, device2, wrongDeviceProof)),
    ).toBe('binding-mismatch')
    const expiredOwnerProof = makeProof(owner, 'owner-1', ownerTrustCommandBinding(addCmd), {
      proofId: 'expired-owner-add',
      issuedAt: 400,
      expiresAt: 500,
    })
    expect(
      await rejectionCode(leader.addOwnerDevice(LOCAL_OWNER_UI, device2, expiredOwnerProof)),
    ).toBe('proof-expired')
    expect(leader.adminStatus(LOCAL_OWNER_UI).owners).toHaveLength(1)
    expect(leader.adminStatus(LOCAL_OWNER_UI).lastLogIndex).toBe(beforeOwner)
    const goodOwnerProof = makeProof(owner, 'owner-1', ownerTrustCommandBinding(addCmd), {
      proofId: 'add-owner-2',
    })
    await leader.addOwnerDevice(LOCAL_OWNER_UI, device2, goodOwnerProof)
    expect(leader.adminStatus(LOCAL_OWNER_UI).owners).toHaveLength(2)
    expect(
      await rejectionCode(leader.addOwnerDevice(LOCAL_OWNER_UI, device2, goodOwnerProof)),
    ).toBe('proof-replayed')
    const removeUnknownCommand = ownerRemoveCommand(config, 'nobody')
    const removeUnknownProof = makeProof(
      owner2,
      'owner-2',
      ownerTrustCommandBinding(removeUnknownCommand),
      { proofId: 'remove-nobody' },
    )
    expect(
      await rejectionCode(leader.removeOwnerDevice(LOCAL_OWNER_UI, 'nobody', removeUnknownProof)),
    ).toBe('unknown-owner-device')
    await leader.stop()
    await b.service.stop()
  })

  it('replicates owner trust and membership proofs across clock skew, failover and restart', async () => {
    const cluster = new ServiceCluster({
      wallClocks: {
        n1: () => 1000,
        n2: () => 1_000_000,
        n3: () => 10_000_000,
      },
    })
    await cluster.createVoterCluster()
    const n1 = cluster.service('n1')
    const n2 = cluster.service('n2')
    const n3 = cluster.service('n3')
    const config: OwnerAuthorityConfig = {
      clusterId: CLUSTER_ID,
      rpId: RP_ID,
      origin: ORIGIN,
    }
    const device2 = registration(cluster.owner2, 'owner-2')
    const add2Command = ownerAddCommand(config, device2)
    const add2Proof = cluster.proof(
      cluster.owner,
      'owner-1',
      ownerTrustCommandBinding(add2Command),
      'add-owner-2',
      { issuedAt: 900, expiresAt: 5000 },
    )
    await n1.addOwnerDevice(LOCAL_OWNER_UI, device2, add2Proof)
    await cluster.waitFor(() =>
      ['n1', 'n2', 'n3'].every((id) =>
        cluster
          .service(id)
          .adminStatus(LOCAL_OWNER_UI)
          .owners.some((item) => item.credentialId === 'owner-2'),
      ),
    )
    expect(n2.adminStatus(LOCAL_OWNER_UI).ownerRevision).toBe(2)
    expect(n3.adminStatus(LOCAL_OWNER_UI).ownerRevision).toBe(2)

    await n1.stop()
    await cluster.advance(1500)
    await cluster.waitFor(() => n2.status().activeLeader || n3.status().activeLeader)
    const leader = n2.status().activeLeader ? n2 : n3
    expect(leader.status().leaderId).toBe(leader === n2 ? 'n2' : 'n3')
    expect(await rejectionCode(leader.addOwnerDevice(LOCAL_OWNER_UI, device2, add2Proof))).toBe(
      'proof-replayed',
    )
    expect(leader.adminStatus(LOCAL_OWNER_UI).owners.map((item) => item.credentialId)).toEqual([
      'owner-1',
      'owner-2',
    ])

    const roleBinding = membershipProofBinding(CLUSTER_ID, {
      kind: 'worker.add',
      nodeId: 'n3',
      endpoint: ENDPOINTS.n3,
    })
    const roleProof = cluster.proof(cluster.owner, 'owner-1', roleBinding, 'n3-both', {
      issuedAt: 999_000,
      expiresAt: 2_000_000,
    })
    await leader.changeNodeRole(
      LOCAL_OWNER_UI,
      'n3',
      'both',
      { 'worker.add': roleProof },
      ENDPOINTS.n3,
    )
    await cluster.waitFor(() => n3.status().activeRole === 'both')
    expect(leader.status().quorum).toBe(2)
    expect(
      await rejectionCode(leader.addNodeWorker(LOCAL_OWNER_UI, 'n3', ENDPOINTS.n3, roleProof)),
    ).toBe('proof-replayed')

    const remove1Command = ownerRemoveCommand(config, 'owner-1')
    const remove1Proof = cluster.proof(
      cluster.owner2,
      'owner-2',
      ownerTrustCommandBinding(remove1Command),
      'remove-owner-1',
      { issuedAt: 999_000, expiresAt: 2_000_000 },
    )
    await leader.removeOwnerDevice(LOCAL_OWNER_UI, 'owner-1', remove1Proof)
    await cluster.waitFor(
      () =>
        n3
          .adminStatus(LOCAL_OWNER_UI)
          .owners.map((item) => item.credentialId)
          .join(',') === 'owner-2',
    )
    expect(leader.adminStatus(LOCAL_OWNER_UI).owners.map((item) => item.credentialId)).toEqual([
      'owner-2',
    ])

    const owner3 = makeOwner()
    const device3 = registration(owner3, 'owner-3')
    const removedOwnerProof = cluster.proof(
      cluster.owner,
      'owner-1',
      ownerTrustCommandBinding(ownerAddCommand(config, device3)),
      'removed-owner-key',
      { issuedAt: 999_000, expiresAt: 2_000_000 },
    )
    expect(
      await rejectionCode(leader.addOwnerDevice(LOCAL_OWNER_UI, device3, removedOwnerProof)),
    ).toBe('unknown-owner-device')
    expect(
      await rejectionCode(leader.removeOwnerDevice(LOCAL_OWNER_UI, 'owner-1', remove1Proof)),
    ).toBe('proof-replayed')

    await cluster.restart('n2')
    await cluster.advance(1200)
    await cluster.waitFor(
      () => cluster.service('n2').status().activeLeader || n3.status().activeLeader,
    )
    const restartedN2 = cluster.service('n2')
    const afterRestartLeader = restartedN2.status().activeLeader ? restartedN2 : n3
    expect(restartedN2.adminStatus(LOCAL_OWNER_UI).owners.map((item) => item.credentialId)).toEqual(
      ['owner-2'],
    )
    expect(
      await rejectionCode(
        afterRestartLeader.addOwnerDevice(LOCAL_OWNER_UI, device3, removedOwnerProof),
      ),
    ).toBe('unknown-owner-device')
    expect(
      await rejectionCode(
        afterRestartLeader.removeOwnerDevice(LOCAL_OWNER_UI, 'owner-1', remove1Proof),
      ),
    ).toBe('proof-replayed')
    expect(
      await rejectionCode(
        afterRestartLeader.addNodeWorker(LOCAL_OWNER_UI, 'n3', ENDPOINTS.n3, roleProof),
      ),
    ).toBe('proof-replayed')
    await cluster.stopAll()
  })

  it('enrolls an owner device on a worker-role PC with an owner UI and accepts its administration proof', async () => {
    const cluster = new ServiceCluster()
    await cluster.createVoterCluster()
    const n1 = cluster.service('n1')
    const n2 = cluster.service('n2')
    const w1 = await cluster.addWorker('w1')
    await cluster.waitFor(() => n2.status().workers.includes('w1'))
    expect(w1.status()).toMatchObject({ role: 'worker', activeRole: 'worker' })
    expect(w1.adminStatus(LOCAL_OWNER_UI).hasOwnerUi).toBe(true)

    const workerOwner = makeOwner()
    const config: OwnerAuthorityConfig = {
      clusterId: CLUSTER_ID,
      rpId: RP_ID,
      origin: ORIGIN,
    }
    const workerDevice = registration(workerOwner, 'owner-worker', { label: 'worker-pc' })
    const addCommand = ownerAddCommand(config, workerDevice)
    const unprovenProof = cluster.proof(
      workerOwner,
      'owner-worker',
      ownerTrustCommandBinding(addCommand),
      'worker-prefix',
    )
    expect(
      await rejectionCode(n1.addOwnerDevice(LOCAL_OWNER_UI, workerDevice, unprovenProof)),
    ).toBe('unknown-owner-device')
    const enrollProof = cluster.proof(
      cluster.owner,
      'owner-1',
      ownerTrustCommandBinding(addCommand),
      'enroll-worker-owner',
    )
    await n1.addOwnerDevice(LOCAL_OWNER_UI, workerDevice, enrollProof)
    await cluster.waitFor(() =>
      w1.adminStatus(LOCAL_OWNER_UI).owners.some((item) => item.credentialId === 'owner-worker'),
    )
    expect(
      w1.adminStatus(LOCAL_OWNER_UI).owners.find((item) => item.credentialId === 'owner-worker'),
    ).toMatchObject({ label: 'worker-pc', publicKey: workerOwner.publicKey })

    const changeBinding = membershipProofBinding(CLUSTER_ID, {
      kind: 'worker.add',
      nodeId: 'n2',
      endpoint: ENDPOINTS.n2,
    })
    const changeProof = cluster.proof(
      workerOwner,
      'owner-worker',
      changeBinding,
      'worker-owner-change',
    )
    await n1.changeNodeRole(
      LOCAL_OWNER_UI,
      'n2',
      'both',
      { 'worker.add': changeProof },
      ENDPOINTS.n2,
    )
    await cluster.waitFor(() => n2.status().activeRole === 'both')
    expect(n1.status().quorum).toBe(2)
    await cluster.stopAll()
  })
})
