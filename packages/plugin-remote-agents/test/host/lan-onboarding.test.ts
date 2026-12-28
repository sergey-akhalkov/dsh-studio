import { generateKeyPairSync, sign, verify } from 'node:crypto'
import { createSocket } from 'node:dgram'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  canonicalOwnerProofMessage,
  type MembershipChangeKind,
  type OwnerDeviceRegistration,
  type OwnerProof,
  type OwnerProofBinding,
  type OwnerProofVerifier,
  type RaftPeerEndpoint,
} from '@dsh-studio/mesh-core'
import { afterEach, describe, expect, it } from 'vitest'
import {
  ClusterError,
  LOCAL_OWNER_UI,
  membershipProofBinding,
  nodeRevokeProofBinding,
  type RemoteAgentsCluster,
} from '../../src/host/cluster.js'
import {
  createRemoteAgentsHost,
  type RemoteAgentsHostOptions,
  type RemoteAgentsHostRuntime,
} from '../../src/host/runtime.js'

const RP_ID = 'dsh.local'
const ORIGIN = 'https://dsh.local'

const tempDirs: string[] = []
const runtimes: RemoteAgentsHostRuntime[] = []

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-lan-onboarding-'))
  tempDirs.push(dir)
  return dir
}

afterEach(async () => {
  for (const runtime of runtimes.splice(0).reverse()) {
    await runtime.stop().catch(() => undefined)
  }
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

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

async function waitUntil(predicate: () => boolean, timeoutMs = 15_000): Promise<void> {
  const started = Date.now()
  while (!predicate()) {
    if (Date.now() - started > timeoutMs) throw new Error('condition was not reached')
    await new Promise<void>((resolve) => setTimeout(resolve, 40))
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
  return {
    ...unsigned,
    signature: owner.sign(canonicalOwnerProofMessage(unsigned)),
  }
}

interface PairOptions {
  readonly now?: () => number
  readonly invitationTtlMs?: number
  readonly trustedId?: string
  readonly freshId?: string
}

interface OnboardingPair {
  readonly trusted: RemoteAgentsHostRuntime
  readonly fresh: RemoteAgentsHostRuntime
  readonly trustedDir: string
  readonly freshDir: string
  readonly trustedOptions: RemoteAgentsHostOptions
  readonly freshOptions: RemoteAgentsHostOptions
  readonly owner: TestOwner
  readonly walletNow: () => number
  readonly startFresh: (dir?: string) => Promise<RemoteAgentsHostRuntime>
}

async function createPair(options: PairOptions = {}): Promise<OnboardingPair> {
  const root = tempDir()
  const trustedDir = join(root, 'trusted')
  const freshDir = join(root, 'fresh')
  mkdirSync(trustedDir, { recursive: true })
  mkdirSync(freshDir, { recursive: true })
  const [trustedDiscoveryPort, scanPort] = await Promise.all([freeUdpPort(), freeUdpPort()])
  const nowFn = options.now ?? Date.now
  const owner = makeOwner()
  const raft = {
    heartbeatIntervalMs: 40,
    electionTimeoutMs: 120,
    leaseDurationMs: 100,
    handoffDelayMs: 0,
    rpcTimeoutMs: 500,
  }
  const trustedId = options.trustedId ?? 'pc-a'
  const freshId = options.freshId ?? 'pc-b'
  const trustedOptions: RemoteAgentsHostOptions = {
    stateDir: trustedDir,
    rpId: RP_ID,
    origin: ORIGIN,
    verifier,
    hasOwnerUi: true,
    role: 'voter',
    nodeId: trustedId,
    now: nowFn,
    wallClock: nowFn,
    ...(options.invitationTtlMs === undefined ? {} : { invitationTtlMs: options.invitationTtlMs }),
    discovery: {
      port: trustedDiscoveryPort,
      targets: ['127.0.0.1'],
      targetPorts: [scanPort],
      announceIntervalMs: 100,
    },
    raft,
  }
  const freshOptions: RemoteAgentsHostOptions = {
    stateDir: freshDir,
    rpId: RP_ID,
    origin: ORIGIN,
    verifier,
    hasOwnerUi: true,
    role: 'worker',
    nodeId: freshId,
    now: nowFn,
    wallClock: nowFn,
    discovery: {
      port: scanPort,
      targets: ['127.0.0.1'],
      targetPorts: [scanPort],
      announceIntervalMs: 100,
    },
    raft,
  }
  const trusted = createRemoteAgentsHost(trustedOptions)
  const fresh = createRemoteAgentsHost(freshOptions)
  runtimes.push(trusted, fresh)
  await trusted.start()
  await fresh.start()
  await trusted.cluster.configureCluster(LOCAL_OWNER_UI, {
    role: 'voter',
    bootstrapOwner: {
      registration: registration(owner, 'owner-1'),
      localConfirmation: true,
    },
  })
  await waitUntil(() => trusted.cluster.status().activeLeader)
  const startFresh = async (dir = freshDir): Promise<RemoteAgentsHostRuntime> => {
    const restarted = createRemoteAgentsHost({ ...freshOptions, stateDir: dir })
    runtimes.push(restarted)
    await restarted.start()
    return restarted
  }
  return {
    trusted,
    fresh,
    trustedDir,
    freshDir,
    trustedOptions,
    freshOptions,
    owner,
    walletNow: nowFn,
    startFresh,
  }
}

async function discoverAndRequest(pair: OnboardingPair): Promise<{
  readonly invitationId: string
  readonly code: string
}> {
  await pair.fresh.onboarding.startScan(LOCAL_OWNER_UI)
  await waitUntil(() =>
    pair.fresh.onboarding.joinTargetsView().some((target) => target.nodeId === 'pc-a'),
  )
  const requested = await pair.fresh.onboarding.requestJoin('pc-a')
  if (requested.code === undefined || requested.invitationId === undefined) {
    throw new Error('join request returned no code')
  }
  return { invitationId: requested.invitationId, code: requested.code }
}

function workerProof(
  cluster: RemoteAgentsCluster,
  owner: TestOwner,
  nodeId: string,
  endpoint: RaftPeerEndpoint,
  proofId: string,
  now: number,
): { readonly proof: OwnerProof; readonly kind: MembershipChangeKind } {
  const clusterId = cluster.status().clusterId
  if (clusterId === undefined) throw new Error('trusted cluster has no cluster id')
  const kind: MembershipChangeKind = 'worker.add'
  return {
    kind,
    proof: makeProof(
      owner,
      'owner-1',
      membershipProofBinding(clusterId, { kind, nodeId, endpoint }),
      proofId,
      now,
    ),
  }
}

describe('console-free LAN onboarding over real loopback', () => {
  it('discovers only a target, creates no trust on request, and provisions a code-confirmed joiner after restart', async () => {
    const clock = { value: 1_000_000 }
    const pair = await createPair({ now: () => clock.value, invitationTtlMs: 60_000 })
    const { trusted, fresh } = pair
    expect(fresh.cluster.status().state).toBe('enabled-unconfigured')
    expect(existsSync(join(pair.freshDir, 'identity.json'))).toBe(false)

    await fresh.onboarding.startScan(LOCAL_OWNER_UI)
    await waitUntil(() =>
      fresh.onboarding.joinTargetsView().some((target) => target.nodeId === 'pc-a'),
    )
    const targets = fresh.onboarding.joinTargetsView()
    expect(targets).toHaveLength(1)
    expect(targets[0]).toMatchObject({
      nodeId: 'pc-a',
      label: 'pc-a',
    })
    expect(existsSync(join(pair.freshDir, 'identity.json'))).toBe(false)
    expect(trusted.cluster.trustedNodes(LOCAL_OWNER_UI)).toEqual([])
    expect(fresh.cluster.status().configured).toBe(false)
    expect(JSON.stringify(targets)).not.toMatch(/psk|clusterId|privateKey|owner/i)

    const requested = await fresh.onboarding.requestJoin('pc-a')
    expect(requested.stage).toBe('requested')
    expect(requested.code).toBeDefined()
    const invitationId = requested.invitationId
    const code = requested.code
    if (invitationId === undefined || code === undefined) throw new Error('missing join code')
    const pending = trusted.cluster
      .pendingPairings(LOCAL_OWNER_UI)
      .find((item) => item.invitationId === invitationId)
    expect(pending).toMatchObject({ joinerNodeId: 'pc-b', code, joinerConfirmed: false })
    expect(trusted.cluster.trustedNodes(LOCAL_OWNER_UI)).toEqual([])
    expect(fresh.cluster.trustedNodes(LOCAL_OWNER_UI)).toEqual([])
    expect(trusted.cluster.status().workers).toEqual([])
    expect(fresh.cluster.status().configured).toBe(false)

    await expect(fresh.onboarding.confirmJoin('0000-0000-0000-0000')).rejects.toMatchObject({
      code: 'confirmation-mismatch',
    })
    const target = trusted.onboarding.approvalTarget(invitationId)
    if (target === undefined) throw new Error('missing approval target')
    const { proof } = workerProof(
      trusted.cluster,
      pair.owner,
      'pc-b',
      target.endpoint,
      'proof-pc-b',
      clock.value,
    )
    await expect(trusted.onboarding.approveJoin(invitationId, code, proof)).rejects.toMatchObject({
      code: 'confirmation-required',
    })
    expect(trusted.cluster.trustedNodes(LOCAL_OWNER_UI)).toEqual([])
    expect(trusted.cluster.status().workers).toEqual([])

    const confirmed = await fresh.onboarding.confirmJoin(code)
    expect(confirmed.stage).toBe('awaiting-approval')
    expect(trusted.cluster.pendingPairings(LOCAL_OWNER_UI)[0]?.joinerConfirmed).toBe(true)
    expect(trusted.cluster.trustedNodes(LOCAL_OWNER_UI)).toEqual([])

    const approved = await trusted.onboarding.approveJoin(invitationId, code, proof)
    expect(approved.stage).toBe('joined')
    await waitUntil(() => trusted.cluster.status().workers.includes('pc-b'))
    expect(trusted.cluster.trustedNodes(LOCAL_OWNER_UI).map((node) => node.nodeId)).toEqual([
      'pc-b',
    ])
    expect(trusted.onboarding.admissionViews()).toMatchObject([
      { invitationId, joinerNodeId: 'pc-b', state: 'approved' },
    ])

    // Approved admission survives invitation expiry and trusted restart.
    clock.value += 120_000
    await trusted.stop()
    const trustedRestarted = createRemoteAgentsHost(pair.trustedOptions)
    runtimes.push(trustedRestarted)
    await trustedRestarted.start()
    await waitUntil(() => trustedRestarted.cluster.status().activeLeader)
    const admissionAfterRestart = trustedRestarted.onboarding.admissionViews()
    expect(admissionAfterRestart).toMatchObject([
      { invitationId, joinerNodeId: 'pc-b', state: 'approved' },
    ])

    let joined = await fresh.onboarding.pollJoin()
    for (let attempt = 0; attempt < 100 && joined.stage !== 'joined'; attempt += 1) {
      if (joined.stage === 'awaiting-approval' || joined.stage === 'syncing') {
        await waitUntil(
          () =>
            fresh.cluster.status().configured &&
            fresh.cluster.status().ownerConfigured &&
            fresh.cluster.status().leaderId === 'pc-a',
          1000,
        ).catch(() => undefined)
        joined = await fresh.onboarding.pollJoin()
        continue
      }
      joined = await fresh.onboarding.pollJoin()
    }
    expect(joined.stage).toBe('joined')
    await waitUntil(() => {
      const status = fresh.cluster.status()
      return (
        status.configured &&
        status.ownerConfigured &&
        status.voters.join(',') === 'pc-a' &&
        status.workers.includes('pc-b') &&
        status.leaderId === 'pc-a'
      )
    })
    const freshAdmin = fresh.cluster.adminStatus(LOCAL_OWNER_UI)
    expect(freshAdmin.clusterId).toBe(trustedRestarted.cluster.status().clusterId)
    expect(freshAdmin.owners.map((device) => device.credentialId)).toEqual(['owner-1'])
    expect(freshAdmin.trustedNodes.map((node) => node.nodeId)).toContain('pc-a')
    expect(freshAdmin.voters).toEqual(['pc-a'])
    expect(freshAdmin.workers).toContain('pc-b')

    // Retrying approval or completion cannot duplicate enrollment or credentials.
    await expect(
      trustedRestarted.onboarding.approveJoin(invitationId, code, proof),
    ).resolves.toMatchObject({ stage: 'joined' })
    await expect(fresh.onboarding.pollJoin()).resolves.toMatchObject({ stage: 'joined' })
    const trustedAdmin = trustedRestarted.cluster.adminStatus(LOCAL_OWNER_UI)
    expect(trustedAdmin.workers.filter((id) => id === 'pc-b')).toHaveLength(1)
    expect(trustedAdmin.trustedNodes.filter((node) => node.nodeId === 'pc-b')).toHaveLength(1)
    expect(trustedRestarted.onboarding.admissionViews()).toHaveLength(1)

    // Secrets never appear in discovery/admin status, only in owner-protected files.
    const network = JSON.parse(readFileSync(join(pair.trustedDir, 'network.json'), 'utf8')) as {
      readonly psk: string
    }
    expect(network.psk.length).toBeGreaterThan(20)
    const adminJson = JSON.stringify(trustedAdmin)
    expect(adminJson).not.toContain(network.psk)
    expect(adminJson).not.toContain('privateKey')
    expect(adminJson).not.toContain('sessionKey')
    expect(JSON.stringify(freshAdmin)).not.toContain(network.psk)
    expect(JSON.stringify(freshAdmin)).not.toContain('privateKey')
    expect(JSON.stringify(fresh.onboarding.joinStatus())).not.toContain('sessionKey')
  })

  it('denies, expires and mismatches pending requests without committing trust or membership', async () => {
    const clock = { value: 2_000_000 }
    const first = await createPair({ now: () => clock.value, invitationTtlMs: 30_000 })
    const deniedBeforeConfirm = await discoverAndRequest(first)
    await first.trusted.onboarding.denyJoin(deniedBeforeConfirm.invitationId)
    const deniedView = await first.fresh.onboarding.confirmJoin(deniedBeforeConfirm.code)
    expect(deniedView.stage).toBe('denied')
    expect(first.trusted.cluster.trustedNodes(LOCAL_OWNER_UI)).toEqual([])
    expect(first.fresh.cluster.trustedNodes(LOCAL_OWNER_UI)).toEqual([])
    expect(first.fresh.cluster.status().configured).toBe(false)

    const second = await createPair({ now: () => clock.value, invitationTtlMs: 30_000 })
    const deniedAfterConfirm = await discoverAndRequest(second)
    await second.fresh.onboarding.confirmJoin(deniedAfterConfirm.code)
    await second.trusted.onboarding.denyJoin(deniedAfterConfirm.invitationId)
    await expect(second.fresh.onboarding.pollJoin()).resolves.toMatchObject({
      stage: 'denied',
    })
    expect(second.trusted.cluster.trustedNodes(LOCAL_OWNER_UI)).toEqual([])
    expect(second.trusted.cluster.status().workers).toEqual([])
    expect(second.fresh.cluster.status().configured).toBe(false)

    const third = await createPair({ now: () => clock.value, invitationTtlMs: 30_000 })
    const expiring = await discoverAndRequest(third)
    await third.fresh.onboarding.confirmJoin(expiring.code)
    const target = third.trusted.onboarding.approvalTarget(expiring.invitationId)
    if (target === undefined) throw new Error('missing approval target')
    clock.value += 60_000
    const { proof } = workerProof(
      third.trusted.cluster,
      third.owner,
      'pc-b',
      target.endpoint,
      'proof-expired',
      clock.value,
    )
    await expect(
      third.trusted.onboarding.approveJoin(expiring.invitationId, expiring.code, proof),
    ).rejects.toMatchObject({ code: 'invitation-expired' })
    await expect(third.fresh.onboarding.pollJoin()).resolves.toMatchObject({
      stage: 'expired',
    })
    expect(third.trusted.cluster.trustedNodes(LOCAL_OWNER_UI)).toEqual([])
    expect(third.trusted.cluster.status().workers).toEqual([])
    expect(third.fresh.cluster.status().configured).toBe(false)
    expect(third.fresh.cluster.trustedNodes(LOCAL_OWNER_UI)).toEqual([])
  })

  it('keeps an uncertain admission unresolved and reconciles after a delayed commit without duplicates', async () => {
    const pair = await createPair()
    const { trusted, fresh } = pair
    const requested = await discoverAndRequest(pair)
    await fresh.onboarding.confirmJoin(requested.code)
    const target = trusted.onboarding.approvalTarget(requested.invitationId)
    if (target === undefined) throw new Error('missing approval target')
    const { proof } = workerProof(
      trusted.cluster,
      pair.owner,
      'pc-b',
      target.endpoint,
      'proof-delayed',
      Date.now(),
    )

    const cluster = trusted.cluster as unknown as {
      addNodeWorker: (
        caller: typeof LOCAL_OWNER_UI,
        nodeId: string,
        endpoint: RaftPeerEndpoint,
        proof?: OwnerProof,
      ) => Promise<unknown>
      membershipOperationState: (nodeId: string, proofId: string) => string
    }
    const originalAddWorker = cluster.addNodeWorker.bind(cluster)
    const originalOperationState = cluster.membershipOperationState.bind(trusted.cluster)
    let dropped = false
    let operationPending = true
    cluster.addNodeWorker = async () => {
      if (!dropped) {
        dropped = true
        throw new ClusterError('timeout', 'simulated uncertain membership commit')
      }
      return await originalAddWorker(LOCAL_OWNER_UI, 'pc-b', target.endpoint, proof)
    }
    cluster.membershipOperationState = (nodeId, proofId) =>
      operationPending ? 'pending' : originalOperationState(nodeId, proofId)

    await expect(
      trusted.onboarding.approveJoin(requested.invitationId, requested.code, proof),
    ).rejects.toMatchObject({ code: 'admission-unresolved' })
    expect(trusted.onboarding.admissionViews()).toMatchObject([
      { invitationId: requested.invitationId, state: 'unresolved' },
    ])
    expect(trusted.cluster.status().workers).not.toContain('pc-b')
    // Pairing trust stays preserved while the correlated operation may commit.
    expect(trusted.cluster.trustedNodes(LOCAL_OWNER_UI).map((node) => node.nodeId)).toContain(
      'pc-b',
    )
    // A fresh prepare from the same PC is blocked instead of creating duplicate state.
    await expect(fresh.onboarding.requestJoin('pc-a')).rejects.toMatchObject({
      code: 'admission-unresolved',
    })
    await expect(fresh.onboarding.pollJoin()).resolves.toMatchObject({
      stage: 'awaiting-approval',
    })
    expect(trusted.onboarding.admissionViews()).toMatchObject([
      { invitationId: requested.invitationId, state: 'unresolved' },
    ])

    await waitUntil(() => trusted.cluster.status().activeLeader)
    operationPending = false
    await cluster.addNodeWorker(LOCAL_OWNER_UI, 'pc-b', target.endpoint, proof)
    await waitUntil(() => trusted.cluster.status().workers.includes('pc-b'))
    await trusted.onboarding.reconcileAdmissions()
    expect(trusted.onboarding.admissionViews()).toMatchObject([
      { invitationId: requested.invitationId, state: 'approved' },
    ])

    let joined = await fresh.onboarding.pollJoin()
    for (let attempt = 0; attempt < 100 && joined.stage !== 'joined'; attempt += 1) {
      await waitUntil(
        () =>
          fresh.cluster.status().configured &&
          fresh.cluster.status().ownerConfigured &&
          fresh.cluster.status().leaderId === 'pc-a',
        1000,
      ).catch(() => undefined)
      joined = await fresh.onboarding.pollJoin()
    }
    expect(joined.stage).toBe('joined')
    const admin = trusted.cluster.adminStatus(LOCAL_OWNER_UI)
    expect(admin.workers.filter((id) => id === 'pc-b')).toHaveLength(1)
    expect(admin.trustedNodes.filter((node) => node.nodeId === 'pc-b')).toHaveLength(1)
  })

  it('defers rollback and re-enrollment with unresolved admission while quorum is unavailable', async () => {
    const pair = await createPair()
    const { trusted, fresh } = pair
    const requested = await discoverAndRequest(pair)
    await fresh.onboarding.confirmJoin(requested.code)
    const target = trusted.onboarding.approvalTarget(requested.invitationId)
    if (target === undefined) throw new Error('missing approval target')
    const { proof } = workerProof(
      trusted.cluster,
      pair.owner,
      'pc-b',
      target.endpoint,
      'proof-quorum',
      Date.now(),
    )
    const cluster = trusted.cluster as unknown as {
      addNodeWorker: (
        caller: typeof LOCAL_OWNER_UI,
        nodeId: string,
        endpoint: RaftPeerEndpoint,
        proof?: OwnerProof,
      ) => Promise<unknown>
      membershipOperationState: (nodeId: string, proofId: string) => string
    }
    const originalAddWorker = cluster.addNodeWorker.bind(cluster)
    const originalOperationState = cluster.membershipOperationState.bind(trusted.cluster)
    let unavailable = true
    let operationPending = true
    cluster.addNodeWorker = async () => {
      if (unavailable) {
        throw new ClusterError('leader-unavailable', 'cluster has no active quorum')
      }
      return await originalAddWorker(LOCAL_OWNER_UI, 'pc-b', target.endpoint, proof)
    }
    cluster.membershipOperationState = (nodeId, proofId) =>
      operationPending ? 'pending' : originalOperationState(nodeId, proofId)
    await expect(
      trusted.onboarding.approveJoin(requested.invitationId, requested.code, proof),
    ).rejects.toMatchObject({ code: 'admission-unresolved' })
    expect(trusted.onboarding.admissionViews()).toMatchObject([
      { invitationId: requested.invitationId, state: 'unresolved' },
    ])
    expect(trusted.cluster.trustedNodes(LOCAL_OWNER_UI).map((node) => node.nodeId)).toContain(
      'pc-b',
    )
    expect(trusted.cluster.status().workers).not.toContain('pc-b')
    await expect(fresh.onboarding.requestJoin('pc-a')).rejects.toMatchObject({
      code: 'admission-unresolved',
    })

    unavailable = false
    operationPending = false
    await cluster.addNodeWorker(LOCAL_OWNER_UI, 'pc-b', target.endpoint, proof)
    await waitUntil(() => trusted.cluster.status().workers.includes('pc-b'))
    await trusted.onboarding.reconcileAdmissions()
    expect(trusted.onboarding.admissionViews()).toMatchObject([
      { invitationId: requested.invitationId, state: 'approved' },
    ])
    let joined = await fresh.onboarding.pollJoin()
    for (let attempt = 0; attempt < 100 && joined.stage !== 'joined'; attempt += 1) {
      await waitUntil(
        () =>
          fresh.cluster.status().configured &&
          fresh.cluster.status().ownerConfigured &&
          fresh.cluster.status().leaderId === 'pc-a',
        1000,
      ).catch(() => undefined)
      joined = await fresh.onboarding.pollJoin()
    }
    expect(joined.stage).toBe('joined')
    expect(
      trusted.cluster.adminStatus(LOCAL_OWNER_UI).workers.filter((id) => id === 'pc-b'),
    ).toHaveLength(1)
  })

  it('releases a conclusively uncommitted admission so a fresh request can succeed', async () => {
    const pair = await createPair()
    const { trusted, fresh } = pair
    const requested = await discoverAndRequest(pair)
    await fresh.onboarding.confirmJoin(requested.code)
    const target = trusted.onboarding.approvalTarget(requested.invitationId)
    if (target === undefined) throw new Error('missing approval target')
    const { proof } = workerProof(
      trusted.cluster,
      pair.owner,
      'pc-b',
      target.endpoint,
      'proof-absent',
      Date.now(),
    )
    const cluster = trusted.cluster as unknown as {
      addNodeWorker: (
        caller: typeof LOCAL_OWNER_UI,
        nodeId: string,
        endpoint: RaftPeerEndpoint,
        proof?: OwnerProof,
      ) => Promise<unknown>
    }
    const originalAddWorker = cluster.addNodeWorker.bind(cluster)
    cluster.addNodeWorker = async () => {
      throw new ClusterError('timeout', 'simulated crash before proposing membership')
    }
    await expect(
      trusted.onboarding.approveJoin(requested.invitationId, requested.code, proof),
    ).rejects.toMatchObject({ code: 'admission-unresolved' })
    expect(trusted.onboarding.admissionViews()).toMatchObject([
      { invitationId: requested.invitationId, state: 'unresolved' },
    ])

    const retried = await fresh.onboarding.requestJoin('pc-a')
    expect(retried.stage).toBe('requested')
    expect(retried.invitationId).not.toBe(requested.invitationId)
    expect(trusted.cluster.trustedNodes(LOCAL_OWNER_UI)).toEqual([])
    expect(trusted.cluster.status().workers).not.toContain('pc-b')
    if (retried.invitationId === undefined || retried.code === undefined) {
      throw new Error('fresh request returned no code')
    }
    await fresh.onboarding.confirmJoin(retried.code)
    const freshTarget = trusted.onboarding.approvalTarget(retried.invitationId)
    if (freshTarget === undefined) throw new Error('missing fresh approval target')
    const next = workerProof(
      trusted.cluster,
      pair.owner,
      'pc-b',
      freshTarget.endpoint,
      'proof-absent-retry',
      Date.now(),
    )
    cluster.addNodeWorker = originalAddWorker
    await expect(
      trusted.onboarding.approveJoin(retried.invitationId, retried.code, next.proof),
    ).resolves.toMatchObject({ stage: 'joined' })
    expect(trusted.cluster.status().workers.filter((id) => id === 'pc-b')).toHaveLength(1)
  })

  it('invalidates approved provisioning when the joining PC is revoked before fetch', async () => {
    const pair = await createPair()
    const { trusted, fresh } = pair
    const requested = await discoverAndRequest(pair)
    await fresh.onboarding.confirmJoin(requested.code)
    const target = trusted.onboarding.approvalTarget(requested.invitationId)
    if (target === undefined) throw new Error('missing approval target')
    const { proof } = workerProof(
      trusted.cluster,
      pair.owner,
      'pc-b',
      target.endpoint,
      'proof-revoked',
      Date.now(),
    )
    await trusted.onboarding.approveJoin(requested.invitationId, requested.code, proof)
    await waitUntil(() => trusted.cluster.status().workers.includes('pc-b'))
    const clusterId = trusted.cluster.status().clusterId
    if (clusterId === undefined) throw new Error('missing cluster id')
    const revokeProof = makeProof(
      pair.owner,
      'owner-1',
      nodeRevokeProofBinding(clusterId, 'pc-b'),
      'revoke-joiner',
      Date.now(),
    )
    await trusted.cluster.revokeNode(LOCAL_OWNER_UI, 'pc-b', revokeProof)
    await waitUntil(
      () =>
        trusted.cluster.isNodeRevoked('pc-b') && !trusted.cluster.status().workers.includes('pc-b'),
    )
    const network = JSON.parse(readFileSync(join(pair.trustedDir, 'network.json'), 'utf8')) as {
      readonly joinPort: number
    }
    const attacker = generateKeyPairSync('ed25519')
    const attackerPublicKey = Buffer.from(
      attacker.publicKey.export({ format: 'der', type: 'spki' }),
    ).toString('base64')
    const timestamp = Date.now()
    const nonce = 'cross-session-attacker'
    const signature = sign(
      null,
      Buffer.from(
        [
          'remote-agents-join-v1',
          'complete',
          requested.invitationId,
          'pc-b',
          attackerPublicKey,
          String(timestamp),
          nonce,
        ].join('\n'),
        'utf8',
      ),
      attacker.privateKey,
    ).toString('base64')
    const forged = await fetch(`http://127.0.0.1:${network.joinPort}/remote-agents/join`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        type: 'complete',
        protocol: 'remote-agents-join-v1',
        invitationId: requested.invitationId,
        joinerNodeId: 'pc-b',
        joinerPublicKey: attackerPublicKey,
        timestamp,
        nonce,
        signature,
      }),
    })
    await expect(forged.json()).resolves.toMatchObject({
      ok: false,
      error: { code: 'node-revoked' },
    })
    expect(trusted.onboarding.admissionViews()).toMatchObject([
      { invitationId: requested.invitationId, state: 'approved' },
    ])
    await trusted.stop()
    const restarted = createRemoteAgentsHost(pair.trustedOptions)
    runtimes.push(restarted)
    await restarted.start()
    await waitUntil(() => restarted.cluster.status().activeLeader)

    const view = await fresh.onboarding.pollJoin()
    expect(view.stage).toBe('denied')
    expect(view.error?.code).toBe('node-revoked')
    expect(fresh.cluster.status().configured).toBe(false)
    expect(restarted.onboarding.admissionViews()).toEqual([])
    expect(restarted.cluster.trustedNodes(LOCAL_OWNER_UI)).toEqual([])
  })

  it('recovers an approved join session after a provisioning startup failure and restart', async () => {
    const pair = await createPair()
    const { trusted, fresh } = pair
    const requested = await discoverAndRequest(pair)
    await fresh.onboarding.confirmJoin(requested.code)
    const target = trusted.onboarding.approvalTarget(requested.invitationId)
    if (target === undefined) throw new Error('missing approval target')
    const { proof } = workerProof(
      trusted.cluster,
      pair.owner,
      'pc-b',
      target.endpoint,
      'proof-retry-startup',
      Date.now(),
    )
    await trusted.onboarding.approveJoin(requested.invitationId, requested.code, proof)
    await waitUntil(() => trusted.cluster.status().workers.includes('pc-b'))
    const saved = JSON.parse(readFileSync(join(pair.freshDir, 'join-session.json'), 'utf8')) as {
      readonly meshPort: number
    }
    const blocker = createServer((socket) => socket.destroy())
    await new Promise<void>((resolve, reject) => {
      blocker.once('error', reject)
      blocker.listen(saved.meshPort, '0.0.0.0', () => resolve())
    })
    try {
      const failed = await fresh.onboarding.pollJoin()
      expect(failed.stage).toBe('error')
      expect(existsSync(join(pair.freshDir, 'join-session.json'))).toBe(true)
      expect(fresh.cluster.status().configured).toBe(false)
    } finally {
      await new Promise<void>((resolve) => blocker.close(() => resolve()))
    }
    await fresh.stop()
    const restarted = await pair.startFresh()
    let view = await restarted.onboarding.pollJoin()
    for (let attempt = 0; attempt < 100 && view.stage !== 'joined'; attempt += 1) {
      if (view.stage === 'syncing') {
        await waitUntil(
          () =>
            restarted.cluster.status().configured &&
            restarted.cluster.status().ownerConfigured &&
            restarted.cluster.status().leaderId === 'pc-a',
          1000,
        ).catch(() => undefined)
      }
      view = await restarted.onboarding.pollJoin()
    }
    expect(view.stage).toBe('joined')
    expect(
      restarted.cluster.adminStatus(LOCAL_OWNER_UI).owners.map((item) => item.credentialId),
    ).toEqual(['owner-1'])
    expect(
      trusted.cluster.adminStatus(LOCAL_OWNER_UI).workers.filter((id) => id === 'pc-b'),
    ).toHaveLength(1)
    expect(trusted.onboarding.admissionViews()).toHaveLength(1)
  })

  it('keeps syncing state across joiner restart and reports success only after replicated trust arrives', async () => {
    const pair = await createPair()
    const { trusted, fresh } = pair
    const requested = await discoverAndRequest(pair)
    await fresh.onboarding.confirmJoin(requested.code)
    const target = trusted.onboarding.approvalTarget(requested.invitationId)
    if (target === undefined) throw new Error('missing approval target')
    const { proof } = workerProof(
      trusted.cluster,
      pair.owner,
      'pc-b',
      target.endpoint,
      'proof-sync',
      Date.now(),
    )
    await trusted.onboarding.approveJoin(requested.invitationId, requested.code, proof)
    await waitUntil(() => trusted.cluster.status().workers.includes('pc-b'))

    const originalStatus = fresh.cluster.status.bind(fresh.cluster)
    ;(
      fresh.cluster as unknown as { status: () => ReturnType<RemoteAgentsCluster['status']> }
    ).status = () => {
      const status = originalStatus()
      return status.configured ? { ...status, ownerConfigured: false } : status
    }
    const syncing = await fresh.onboarding.pollJoin()
    expect(syncing.stage).toBe('syncing')
    expect(fresh.cluster.status().configured).toBe(true)
    await fresh.stop()

    const restarted = await pair.startFresh()
    await waitUntil(() => {
      const status = restarted.cluster.status()
      return (
        status.configured &&
        status.ownerConfigured &&
        status.voters.join(',') === 'pc-a' &&
        status.workers.includes('pc-b') &&
        status.leaderId === 'pc-a'
      )
    })
    await expect(restarted.onboarding.pollJoin()).resolves.toMatchObject({
      stage: 'joined',
    })
    const admin = restarted.cluster.adminStatus(LOCAL_OWNER_UI)
    expect(admin.owners.map((device) => device.credentialId)).toEqual(['owner-1'])
    expect(admin.workers.filter((id) => id === 'pc-b')).toHaveLength(1)
    expect(
      trusted.cluster
        .adminStatus(LOCAL_OWNER_UI)
        .trustedNodes.filter((node) => node.nodeId === 'pc-b'),
    ).toHaveLength(1)
  })
})
