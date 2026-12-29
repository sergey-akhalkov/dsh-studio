import { generateKeyPairSync, randomBytes, sign, verify } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  canonicalOwnerProofMessage,
  MeshTransport,
  type OwnerDeviceRegistration,
  type OwnerProof,
  type OwnerProofBinding,
  type OwnerProofVerifier,
} from '@dsh-studio/mesh-core'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ROUTES, registerRemoteAgentsRoutes } from '../../src/host/api.js'
import { LOCAL_OWNER_UI, nodeRevokeProofBinding } from '../../src/host/cluster.js'
import { REMOTE_AGENTS_RPC_METHODS } from '../../src/host/network.js'
import {
  createRemoteAgentsHost,
  type RemoteAgentsHostOptions,
  type RemoteAgentsHostRuntime,
} from '../../src/host/runtime.js'

const RP_ID = 'dsh.local'
const ORIGIN = 'https://dsh.local'
const CLUSTER_ID = 'host-network-actions'

const tempDirs: string[] = []
const activeRuntimes: RemoteAgentsHostRuntime[] = []

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-remote-gateway-'))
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

async function waitUntil(predicate: () => boolean, timeoutMs = 12_000): Promise<void> {
  const started = Date.now()
  while (!predicate()) {
    if (Date.now() - started > timeoutMs) throw new Error('condition was not reached')
    await new Promise<void>((resolve) => setTimeout(resolve, 40))
  }
}

interface TestOwner {
  readonly publicKey: string
  readonly sign: (message: string) => string
}

function makeOwner(): TestOwner {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519')
  return {
    publicKey: publicKey.export({ type: 'spki', format: 'pem' }).toString(),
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
    expiresAt: now + 60000,
    userVerified: true,
    signature: '',
  }
  return { ...unsigned, signature: owner.sign(canonicalOwnerProofMessage(unsigned)) }
}

interface NodeFixture {
  readonly services: NonNullable<RemoteAgentsHostOptions['readModelServices']>
  readonly rename: ReturnType<typeof vi.fn>
  readonly prompt: ReturnType<typeof vi.fn>
  readonly controller: {
    readonly create: ReturnType<typeof vi.fn>
  }
}

function makeServices(
  node: string,
  sessionId: string,
  onPrompt: (node: string, sessionId: string, text: string) => Promise<void>,
): NodeFixture {
  const workspaces = [
    {
      id: `ws-${node}`,
      title: `Work ${node}`,
      defaultEnvironmentId: `env-${node}`,
      sessionIds: [sessionId],
    },
  ]
  const items: { sessionId: string; running: boolean }[] = [{ sessionId, running: false }]
  const live = { id: sessionId, header: {}, events: [], snapshotEvents: () => [] }
  const rename = vi.fn(async ({ title }: { title: string }) => ({
    title: title.trim(),
    seq: items.length,
  }))
  const prompt = vi.fn(
    async (request: { sessionId: string; content: readonly { readonly text?: string }[] }) => {
      await onPrompt(
        node,
        request.sessionId,
        request.content.map((part) => part.text ?? '').join(''),
      )
      return { accepted: true as const }
    },
  )
  const controller = {
    list: vi.fn(async () => ({ items })),
    rename,
    prompt,
    cancel: vi.fn(() => ({ accepted: true as const })),
    create: vi.fn(async (request: { sessionId?: string }) => {
      const created = request.sessionId ?? `created-${node}`
      items.push({ sessionId: created, running: false })
      workspaces[0]?.sessionIds.push(created)
      return { sessionId: created }
    }),
  }
  const registry = {
    list: () => workspaces,
    archivedSessionIds: [],
    pinnedSessionIds: [],
    resolveBySession: (id: string) => workspaces.find((item) => item.sessionIds.includes(id)),
    environments: {
      mainDirectory: (id: string) => `/remote/${node}/${id}`,
      get: (id: string) => ({ id, resources: [{ kind: 'dir', path: `/remote/${node}/${id}` }] }),
    },
    archiveSession: vi.fn(async () => undefined),
    unarchiveSession: vi.fn(async () => undefined),
    pinSession: vi.fn(async () => undefined),
    unpinSession: vi.fn(async () => undefined),
    insertSessionBefore: vi.fn(async () => ({ id: `ws-${node}` })),
  }
  const services: NonNullable<RemoteAgentsHostOptions['readModelServices']> = {
    controller: controller as never,
    sessions: {
      get: (id: string) => (id === sessionId ? (live as never) : undefined),
      flush: vi.fn(async () => true),
    } as never,
    workspaceRegistry: registry as never,
  }
  return { services, rename, prompt, controller }
}

interface Address {
  readonly clusterId: string
  readonly profileId: string
  readonly instanceId: string
}

function createRuntime(
  nodeId: string,
  options: {
    readonly stateDir: string
    readonly pskPath: string
    readonly port: number
    readonly peers: readonly { readonly id: string; readonly port: number }[]
    readonly role: 'voter' | 'worker'
    readonly initialWorkers: readonly string[]
    readonly address: Address
    readonly services: NodeFixture['services']
    readonly hasOwnerUi: boolean
    readonly maxBodyBytes?: number
    readonly allowedWorkspaceIds?: readonly string[]
  },
): RemoteAgentsHostRuntime {
  const runtime = createRemoteAgentsHost({
    stateDir: options.stateDir,
    rpId: RP_ID,
    origin: ORIGIN,
    verifier,
    hasOwnerUi: options.hasOwnerUi,
    role: options.role,
    nodeId,
    clusterId: CLUSTER_ID,
    voters: ['n1'],
    initialWorkers: options.initialWorkers,
    profileId: options.address.profileId,
    instanceId: options.address.instanceId,
    readModelServices: options.services,
    ...(options.allowedWorkspaceIds === undefined
      ? {}
      : {
          readModelAccess: {
            allowedWorkspaceRoots: [],
            allowedWorkspaceIds: options.allowedWorkspaceIds,
          },
        }),
    network: {
      host: '127.0.0.1',
      port: options.port,
      psk: { keyPath: options.pskPath },
      peers: options.peers.map((peer) => ({ id: peer.id, host: '127.0.0.1', port: peer.port })),
      requestTimeoutMs: 2500,
      ...(options.maxBodyBytes === undefined ? {} : { maxBodyBytes: options.maxBodyBytes }),
    },
    raft: {
      heartbeatIntervalMs: 50,
      electionTimeoutMs: 200,
      leaseDurationMs: 150,
      handoffDelayMs: 0,
      rpcTimeoutMs: 500,
    },
    peerCheckIntervalMs: 50,
  })
  activeRuntimes.push(runtime)
  return runtime
}

interface RegisteredRoutes {
  call(body: Record<string, unknown>): Promise<{
    readonly status: number
    readonly body: Record<string, unknown>
  }>
}

function registerActionRoute(runtime: RemoteAgentsHostRuntime): RegisteredRoutes {
  const routes = new Map<string, { fetch(request: Request): Promise<Response> }>()
  const ctx = {
    get(name: string) {
      if (name !== 'connection') return undefined
      return {
        fetch: {
          register(route: { path: string; fetch(request: Request): Promise<Response> }) {
            routes.set(route.path, route)
            return () => routes.delete(route.path)
          },
        },
      }
    },
    effect(callback: () => () => void) {
      callback()
      return () => undefined
    },
  }
  registerRemoteAgentsRoutes(ctx as never, runtime, {} as never)
  return {
    call: async (body) => {
      const route = routes.get(ROUTES.action)
      if (route === undefined) throw new Error('action route was not registered')
      const response = await route.fetch(
        new Request(`http://127.0.0.1${ROUTES.action}`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(body),
        }),
      )
      return {
        status: response.status,
        body: (await response.json()) as Record<string, unknown>,
      }
    },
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

describe('remote-agents Host gateway multi-PC session actions', () => {
  it('routes concurrent local and remote sessions, and refuses offline, revoked, stale and oversized targets', async () => {
    const root = tempDir()
    const pskPath = join(root, 'psk.bin')
    writeFileSync(pskPath, randomBytes(32))
    const [port1, port2, port3] = await Promise.all([freeTcpPort(), freeTcpPort(), freeTcpPort()])
    const owner = makeOwner()
    const state1 = join(root, 'n1')
    const state2 = join(root, 'n2')
    const state3 = join(root, 'n3')
    const addr1: Address = {
      clusterId: CLUSTER_ID,
      profileId: 'profile-1',
      instanceId: 'instance-1',
    }
    const addr2: Address = {
      clusterId: CLUSTER_ID,
      profileId: 'profile-2',
      instanceId: 'instance-2-a',
    }
    const addr2Next: Address = {
      clusterId: CLUSTER_ID,
      profileId: 'profile-2',
      instanceId: 'instance-2-b',
    }
    const addr3: Address = {
      clusterId: CLUSTER_ID,
      profileId: 'profile-3',
      instanceId: 'instance-3',
    }

    const arrived: { readonly node: string; readonly sessionId: string; readonly text: string }[] =
      []
    let releasePrompts: () => void = () => undefined
    const promptGate = new Promise<void>((resolve) => {
      releasePrompts = resolve
    })
    const onPrompt = async (node: string, sessionId: string, text: string): Promise<void> => {
      arrived.push({ node, sessionId, text })
      if (arrived.length >= 3) releasePrompts()
      await promptGate
    }
    const fixture1 = makeServices('n1', 'local-1', onPrompt)
    const fixture2 = makeServices('n2', 'remote-2', onPrompt)
    const fixture3 = makeServices('n3', 'remote-3', onPrompt)

    const n1 = createRuntime('n1', {
      stateDir: state1,
      pskPath,
      port: port1,
      peers: [
        { id: 'n2', port: port2 },
        { id: 'n3', port: port3 },
      ],
      role: 'voter',
      initialWorkers: ['n2', 'n3'],
      address: addr1,
      services: fixture1.services,
      hasOwnerUi: true,
      maxBodyBytes: 64 * 1024,
      allowedWorkspaceIds: ['ws-n1'],
    })
    const n2 = createRuntime('n2', {
      stateDir: state2,
      pskPath,
      port: port2,
      peers: [
        { id: 'n1', port: port1 },
        { id: 'n3', port: port3 },
      ],
      role: 'worker',
      initialWorkers: ['n2'],
      address: addr2,
      services: fixture2.services,
      hasOwnerUi: false,
    })
    const n3 = createRuntime('n3', {
      stateDir: state3,
      pskPath,
      port: port3,
      peers: [
        { id: 'n1', port: port1 },
        { id: 'n2', port: port2 },
      ],
      role: 'worker',
      initialWorkers: ['n3'],
      address: addr3,
      services: fixture3.services,
      hasOwnerUi: false,
    })
    await n1.start()
    await n2.start()
    await n3.start()
    await n1.cluster.configureCluster(LOCAL_OWNER_UI, {
      bootstrapOwner: {
        registration: registration(owner, 'owner-1'),
        localConfirmation: true,
      },
    })
    await n2.cluster.configureCluster(LOCAL_OWNER_UI, {})
    await n3.cluster.configureCluster(LOCAL_OWNER_UI, {})
    await waitUntil(() => n1.cluster.status().activeLeader)
    await waitUntil(
      () =>
        n2.cluster.status().leaderId === 'n1' &&
        n3.cluster.status().leaderId === 'n1' &&
        n2.cluster.status().ownerConfigured &&
        n3.cluster.status().ownerConfigured,
    )
    const routes = registerActionRoute(n1)
    const cluster = { clusterId: CLUSTER_ID }
    expect(n1.readModel).toBe(n1.readModel)

    const pending = [
      routes.call({
        node: 'local',
        action: 'prompt',
        requestId: 'prompt-local-1',
        sessionId: 'local-1',
        text: 'local task',
        ...cluster,
        profileId: addr1.profileId,
        instanceId: addr1.instanceId,
      }),
      routes.call({
        node: 'n2',
        action: 'prompt',
        requestId: 'prompt-n2-1',
        sessionId: 'remote-2',
        text: 'n2 task',
        ...cluster,
        profileId: addr2.profileId,
        instanceId: addr2.instanceId,
      }),
      routes.call({
        node: 'n3',
        action: 'prompt',
        requestId: 'prompt-n3-1',
        sessionId: 'remote-3',
        text: 'n3 task',
        ...cluster,
        profileId: addr3.profileId,
        instanceId: addr3.instanceId,
      }),
    ]
    await waitUntil(() => arrived.length === 3, 8000)
    releasePrompts()
    const promptResults = await Promise.all(pending)
    for (const result of promptResults) {
      expect(result.status).toBe(200)
      expect(result.body).toMatchObject({ ok: true, outcome: { outcome: 'accepted' } })
    }
    expect([...arrived].sort((left, right) => left.node.localeCompare(right.node))).toEqual([
      { node: 'n1', sessionId: 'local-1', text: 'local task' },
      { node: 'n2', sessionId: 'remote-2', text: 'n2 task' },
      { node: 'n3', sessionId: 'remote-3', text: 'n3 task' },
    ])

    const localAddress = {
      ...cluster,
      profileId: addr1.profileId,
      instanceId: addr1.instanceId,
    }
    const localA = {
      node: 'local',
      action: 'rename',
      requestId: 'local-rename-a',
      sessionId: 'local-1',
      title: 'Local A',
      ...localAddress,
    }
    const [localAResult, localBResult] = await Promise.all([
      routes.call(localA),
      routes.call({ ...localA, requestId: 'local-rename-b', title: 'Local B' }),
    ])
    expect(localAResult.body).toMatchObject({
      ok: true,
      outcome: { requestId: 'local-rename-a', outcome: 'accepted' },
    })
    expect(localBResult.body).toMatchObject({
      ok: true,
      outcome: { requestId: 'local-rename-b', outcome: 'accepted' },
    })
    const retriedLocalA = await routes.call(localA)
    expect(retriedLocalA.body).toMatchObject({
      ok: true,
      outcome: {
        requestId: 'local-rename-a',
        outcome: 'accepted',
        result: { title: 'Local A' },
      },
    })
    expect(fixture1.rename).toHaveBeenCalledTimes(2)
    const created = await routes.call({
      node: 'local',
      action: 'create',
      requestId: 'create-local-1',
      workspaceId: 'ws-n1',
      sessionId: 'ra-candidate-local',
      ...localAddress,
    })
    expect(created.body).toMatchObject({
      ok: true,
      outcome: {
        requestId: 'create-local-1',
        sessionId: 'ra-candidate-local',
        outcome: 'accepted',
        result: { sessionId: 'ra-candidate-local' },
      },
    })
    expect(fixture1.controller.create).toHaveBeenCalledTimes(1)

    const renameBody = {
      node: 'n2',
      action: 'rename',
      requestId: 'rename-n2-1',
      sessionId: 'remote-2',
      title: 'Renamed on n2',
      ...cluster,
      profileId: addr2.profileId,
      instanceId: addr2.instanceId,
    }
    const firstRename = await routes.call(renameBody)
    expect(firstRename.body).toMatchObject({
      ok: true,
      outcome: {
        requestId: 'rename-n2-1',
        sessionId: 'remote-2',
        outcome: 'accepted',
        result: { title: 'Renamed on n2', seq: 1 },
      },
    })
    const repeatedRename = await routes.call(renameBody)
    expect(repeatedRename.body).toEqual(firstRename.body)
    expect(fixture2.rename).toHaveBeenCalledTimes(1)
    const conflictingRename = await routes.call({ ...renameBody, title: 'Different title' })
    expect(conflictingRename.body).toMatchObject({
      ok: true,
      outcome: { outcome: 'refused', code: 'request-id-conflict' },
    })
    expect(fixture2.rename).toHaveBeenCalledTimes(1)

    await n2.stop()
    const offline = await routes.call({
      node: 'n2',
      action: 'rename',
      requestId: 'rename-offline-1',
      sessionId: 'remote-2',
      title: 'Offline write',
      ...cluster,
      profileId: addr2.profileId,
      instanceId: addr2.instanceId,
    })
    expect(offline.status).toBe(200)
    expect(offline.body).toMatchObject({
      ok: true,
      outcome: { outcome: 'unknown', code: 'delivery-unknown' },
    })
    expect(fixture2.rename).toHaveBeenCalledTimes(1)

    const fixture2Next = makeServices('n2', 'remote-2', onPrompt)
    const n2Next = createRuntime('n2', {
      stateDir: state2,
      pskPath,
      port: port2,
      peers: [
        { id: 'n1', port: port1 },
        { id: 'n3', port: port3 },
      ],
      role: 'worker',
      initialWorkers: ['n2'],
      address: addr2Next,
      services: fixture2Next.services,
      hasOwnerUi: false,
    })
    await n2Next.start()
    await waitUntil(
      () => n2Next.cluster.status().leaderId === 'n1' && n2Next.cluster.status().ownerConfigured,
    )
    const staleTarget = await routes.call({
      node: 'n2',
      action: 'rename',
      requestId: 'rename-stale-1',
      sessionId: 'remote-2',
      title: 'Stale instance',
      ...cluster,
      profileId: addr2.profileId,
      instanceId: addr2.instanceId,
    })
    expect(staleTarget.body).toMatchObject({
      ok: true,
      outcome: { outcome: 'refused', code: 'address-mismatch' },
    })
    const recreated = await routes.call({
      node: 'n2',
      action: 'rename',
      requestId: 'rename-recreated-1',
      sessionId: 'remote-2',
      title: 'Recreated instance',
      ...cluster,
      profileId: addr2Next.profileId,
      instanceId: addr2Next.instanceId,
    })
    expect(recreated.body).toMatchObject({
      ok: true,
      outcome: {
        outcome: 'accepted',
        result: { title: 'Recreated instance', seq: 1 },
      },
    })
    expect(fixture2Next.rename).toHaveBeenCalledTimes(1)

    const revokeProof = makeProof(
      owner,
      'owner-1',
      nodeRevokeProofBinding(CLUSTER_ID, 'n3'),
      'revoke-n3-gateway',
      Date.now(),
    )
    await n1.cluster.revokeNode(LOCAL_OWNER_UI, 'n3', revokeProof)
    await waitUntil(() => n1.cluster.isNodeRevoked('n3') && n2Next.cluster.isNodeRevoked('n3'))
    const revokedRoute = await routes.call({
      node: 'n3',
      action: 'rename',
      requestId: 'rename-revoked-1',
      sessionId: 'remote-3',
      title: 'Revoked write',
      ...cluster,
      profileId: addr3.profileId,
      instanceId: addr3.instanceId,
    })
    expect(revokedRoute.body).toMatchObject({
      ok: true,
      outcome: { outcome: 'refused', code: 'not-trusted' },
    })
    expect(fixture3.rename).not.toHaveBeenCalled()
    await expect(
      requestFromPeer({
        nodeId: 'n3',
        pskPath,
        targetId: 'n2',
        targetPort: port2,
        method: REMOTE_AGENTS_RPC_METHODS.remoteSessionAction,
        params: {
          node: 'n2',
          action: 'rename',
          requestId: 'revoked-direct-1',
          sessionId: 'remote-2',
          title: 'Revoked direct',
          ...cluster,
          profileId: addr2Next.profileId,
          instanceId: addr2Next.instanceId,
        },
      }),
    ).rejects.toMatchObject({ code: 'node-revoked' })
    expect(fixture2Next.rename).toHaveBeenCalledTimes(1)

    const oversized = await routes.call({
      node: 'n2',
      action: 'rename',
      requestId: 'rename-oversized-1',
      sessionId: 'remote-2',
      title: 'x'.repeat(70 * 1024),
      ...cluster,
      profileId: addr2Next.profileId,
      instanceId: addr2Next.instanceId,
    })
    expect(oversized.body).toMatchObject({
      ok: true,
      outcome: { outcome: 'refused', code: 'payload-too-large' },
    })
    expect(fixture2Next.rename).toHaveBeenCalledTimes(1)

    await n1.stop()
    await n2Next.stop()
    await n3.stop()
  })
})
