import { generateKeyPairSync, sign, verify } from 'node:crypto'
import {
  canonicalOwnerProofMessage,
  type OwnerAuthorityConfig,
  type OwnerDeviceRecord,
  type OwnerProof,
  type OwnerProofVerifier,
  type OwnerTrustState,
} from '@dsh-studio/mesh-core'
import { describe, expect, it, vi } from 'vitest'
import { ClusterError } from '../../src/host/cluster.js'
import { REMOTE_AGENTS_RPC_METHODS } from '../../src/host/network.js'
import {
  type RootSessionAuthorityPort,
  type RootSessionHostPort,
  RootSessionTransport,
  type RootSessionTransportOptions,
  rootSessionOwnerCommandBinding,
} from '../../src/host/root-session-transport.js'

const CLUSTER_ID = 'root-cluster'
const NOW = 1_000_000

interface GrantShape {
  readonly operations: readonly string[]
  readonly allowedNodeIds: readonly string[]
  readonly allowedWorkspaceIds: readonly string[]
  readonly maxActiveChildren: number
  readonly maxTotalSpawns: number
  readonly maxSpawnsPerMinute: number
  readonly remainingDepth: number
  readonly expiresAt: number
  readonly campaign?: string
  readonly childPolicy?: GrantShape
}

function forwardedGrant(overrides: Partial<GrantShape> = {}): GrantShape {
  return {
    operations: ['spawn', 'prompt', 'wait', 'stop'],
    allowedNodeIds: ['n2'],
    allowedWorkspaceIds: ['ws1'],
    maxActiveChildren: 2,
    maxTotalSpawns: 3,
    maxSpawnsPerMinute: 2,
    remainingDepth: 1,
    expiresAt: NOW + 60_000,
    campaign: 'campaign-1',
    ...overrides,
  }
}

function childPolicy(overrides: Partial<GrantShape> = {}): GrantShape {
  return {
    operations: ['spawn'],
    allowedNodeIds: ['n2'],
    allowedWorkspaceIds: ['ws1'],
    maxActiveChildren: 1,
    maxTotalSpawns: 1,
    maxSpawnsPerMinute: 1,
    remainingDepth: 0,
    expiresAt: NOW + 30_000,
    ...overrides,
  }
}

function fakeAuthority() {
  const grants = new Map<string, Record<string, unknown>>()
  const authority: RootSessionAuthorityPort = {
    grant: vi.fn((request: unknown) => {
      const record = request as Record<string, unknown>
      grants.set(String(record.sessionId), structuredClone(record))
      return record
    }),
    revoke: vi.fn(() => true),
    setPolicy: vi.fn((policy: unknown) => policy),
    approvePolicy: vi.fn((taskId: string) => ({ taskId })),
    suspendPolicy: vi.fn((taskId: string, reason?: string) => ({ taskId, reason })),
    clearPolicy: vi.fn(() => true),
  }
  return { authority, grants }
}

function fakeHost(
  workspaces: readonly { readonly id: string; readonly title?: string; readonly path?: string }[],
) {
  const host: RootSessionHostPort = {
    list: vi.fn(async () => ({
      local: { nodeId: 'local', workspaces: [...workspaces], sessions: [] },
      remote: { available: false, code: 'remote-unavailable', targets: [] },
    })),
    spawn: vi.fn(async (_caller, input) => ({
      requestId: input.requestId,
      sessionId: `session-ts-${String(input.requestId)}`,
      outcome: 'accepted',
      childCanSpawn: false,
    })),
    prompt: vi.fn(async (_caller, input) => ({
      requestId: input.requestId,
      sessionId: input.sessionId,
      outcome: 'accepted',
      cursorBeforePrompt: 1,
    })),
    wait: vi.fn(async (_caller, input) => ({
      requestId: input.promptRequestId,
      sessionId: input.sessionId,
      reason: 'completed',
      state: { active: true, running: false, cursor: 2, queuedPrompt: false, pendingInput: [] },
      answer: 'ok',
      events: [],
      cursor: 2,
      truncated: false,
    })),
    stop: vi.fn(async (_caller, input) => ({
      sessionId: input.sessionId,
      ...(input.requestId === undefined ? {} : { requestId: input.requestId }),
      outcome: 'accepted',
    })),
    sessionBinding: vi.fn(async (sessionId: string) => ({
      sessionId,
      createdAt: NOW - 10_000,
      workspaceId: workspaces[0]?.id,
    })),
  }
  return host
}

function targetBridge(options: {
  readonly nodeId?: string
  readonly workspaces?: readonly { readonly id: string; readonly title?: string }[]
  readonly trusted?: ReadonlySet<string>
  readonly revoked?: ReadonlySet<string>
}) {
  const nodeId = options.nodeId ?? 'n2'
  const workspaces = options.workspaces ?? [{ id: 'ws1', title: 'Work' }]
  const trusted = new Set(options.trusted ?? ['n1'])
  const revoked = new Set(options.revoked ?? [])
  const { authority, grants } = fakeAuthority()
  const host = fakeHost(workspaces)
  const bridge = new RootSessionTransport({
    status: () => ({ configured: true, nodeId, clusterId: CLUSTER_ID }),
    peerNodeIds: () => [],
    isTrustedNode: (id) => trusted.has(id),
    isRevokedNode: (id) => revoked.has(id),
    assertPeerAuthorized: (from) => {
      if (revoked.has(from)) throw new ClusterError('node-revoked', `node ${from} has been revoked`)
      if (!trusted.has(from)) throw new ClusterError('unknown-node', `node ${from} is not trusted`)
    },
    requestPeer: async () => {
      throw new ClusterError('internal', 'target does not call peers')
    },
    targetAddress: () => ({
      nodeId,
      clusterId: CLUSTER_ID,
      profileId: 'target-profile',
      instanceId: 'target-instance',
    }),
    assertTargetAddress: (expected) => {
      if (
        (expected.nodeId !== undefined && expected.nodeId !== nodeId) ||
        (expected.clusterId !== undefined && expected.clusterId !== CLUSTER_ID) ||
        (expected.profileId !== undefined && expected.profileId !== 'target-profile') ||
        (expected.instanceId !== undefined && expected.instanceId !== 'target-instance')
      ) {
        throw new ClusterError('address-mismatch', 'target address does not match this Host')
      }
    },
    host: () => host,
    authority: () => authority,
    allowedWorkspaceIds: () => undefined,
    label: () => 'Target PC',
    now: () => NOW,
    ownerTrustView: () => ({
      state: {
        clusterId: CLUSTER_ID,
        configured: false,
        revision: 0,
        ownerDevices: [],
        consumedProofIds: [],
      },
      confirmation: null,
    }),
    ownerConfig: () => ({ clusterId: CLUSTER_ID, rpId: 'dsh.local', origin: 'https://dsh.local' }),
    verifier: { verify: () => false },
    maxOwnerTrustStalenessMs: 30_000,
  })
  return { bridge, host, authority, grants, trusted, revoked, nodeId }
}

function callerBridge(options: {
  readonly target: ReturnType<typeof targetBridge>
  readonly offline?: boolean
  readonly timeout?: boolean
  readonly revokedTarget?: boolean
  readonly untrustedTarget?: boolean
}) {
  const target = options.target
  let offline = options.offline ?? false
  let timeout = options.timeout ?? false
  let revokedTarget = options.revokedTarget ?? false
  let untrustedTarget = options.untrustedTarget ?? false
  const bridge = new RootSessionTransport({
    status: () => ({ configured: true, nodeId: 'n1', clusterId: CLUSTER_ID }),
    peerNodeIds: () => [target.nodeId],
    isTrustedNode: (id) => id === target.nodeId && !untrustedTarget,
    isRevokedNode: (id) => id === target.nodeId && revokedTarget,
    assertPeerAuthorized: () => undefined,
    requestPeer: async (_nodeId, method, params) => {
      if (offline) throw new ClusterError('node-offline', 'node is offline')
      if (timeout) throw new ClusterError('timeout', 'RPC timed out')
      const handler = target.bridge.rpcHandlers()[method]
      if (handler === undefined) throw new ClusterError('invalid-request', 'unknown method')
      return await handler(params, 'n1')
    },
    targetAddress: () => ({
      nodeId: 'n1',
      clusterId: CLUSTER_ID,
      profileId: 'caller-profile',
      instanceId: 'caller-instance',
    }),
    assertTargetAddress: () => undefined,
    host: () => undefined,
    authority: () => undefined,
    allowedWorkspaceIds: () => undefined,
    now: () => NOW,
    ownerTrustView: () => ({
      state: {
        clusterId: CLUSTER_ID,
        configured: false,
        revision: 0,
        ownerDevices: [],
        consumedProofIds: [],
      },
      confirmation: null,
    }),
    ownerConfig: () => ({ clusterId: CLUSTER_ID, rpId: 'dsh.local', origin: 'https://dsh.local' }),
    verifier: { verify: () => false },
    maxOwnerTrustStalenessMs: 30_000,
  })
  return {
    bridge,
    setOffline: (value: boolean) => {
      offline = value
    },
    setTimeout: (value: boolean) => {
      timeout = value
    },
    setRevokedTarget: (value: boolean) => {
      revokedTarget = value
    },
    setUntrustedTarget: (value: boolean) => {
      untrustedTarget = value
    },
  }
}

describe('root session remote transport', () => {
  it('lists paired targets and forwards spawn, prompt, wait, and stop through authenticated handlers', async () => {
    const target = targetBridge({})
    const caller = callerBridge({ target })
    const targets = await caller.bridge.transport.listTargets()
    expect(targets).toEqual([
      {
        nodeId: 'n2',
        label: 'Target PC',
        reachable: true,
        workspaces: [{ id: 'ws1', title: 'Work' }],
      },
    ])
    const spawned = await caller.bridge.transport.spawn({
      nodeId: 'n2',
      workspaceId: 'ws1',
      requestId: 'spawn-1',
      sessionId: 'session-ts-spawn-1',
      callerSessionId: 's1',
      callerGrant: forwardedGrant(),
    })
    expect(spawned).toMatchObject({
      outcome: 'accepted',
      sessionId: 'session-ts-spawn-1',
    })
    expect(target.host.spawn).toHaveBeenCalledWith('remote-root:n1:s1', {
      workspaceId: 'ws1',
      requestId: 'spawn-1',
    })
    expect(target.grants.get('remote-root:n1:s1')).toMatchObject({
      operations: ['spawn', 'prompt', 'wait', 'stop'],
      allowedNodeIds: ['local'],
      allowedWorkspaceIds: ['ws1'],
      remainingDepth: 1,
      expiresAt: NOW + 60_000,
      campaign: 'campaign-1',
    })
    const prompted = await caller.bridge.transport.prompt({
      nodeId: 'n2',
      sessionId: 'session-ts-spawn-1',
      text: 'work',
      requestId: 'prompt-1',
      callerSessionId: 's1',
      callerGrant: forwardedGrant(),
    })
    expect(prompted).toMatchObject({ outcome: 'accepted', requestId: 'prompt-1' })
    const waited = await caller.bridge.transport.wait({
      nodeId: 'n2',
      sessionId: 'session-ts-spawn-1',
      promptRequestId: 'prompt-1',
      timeoutMs: 500,
      callerSessionId: 's1',
      callerGrant: forwardedGrant(),
    })
    expect(waited).toMatchObject({ reason: 'completed', answer: 'ok' })
    const stopped = await caller.bridge.transport.stop({
      nodeId: 'n2',
      sessionId: 'session-ts-spawn-1',
      requestId: 'stop-1',
      callerSessionId: 's1',
      callerGrant: forwardedGrant(),
    })
    expect(stopped).toMatchObject({ outcome: 'accepted', requestId: 'stop-1' })
    expect(target.host.prompt).toHaveBeenCalledTimes(1)
    expect(target.host.wait).toHaveBeenCalledTimes(1)
    expect(target.host.stop).toHaveBeenCalledTimes(1)
  })

  it('maps a reduced depth-zero child grant and refuses inflated depth, expiry, or scope without side effects', async () => {
    const target = targetBridge({})
    const caller = callerBridge({ target })
    const valid = await caller.bridge.transport.spawn({
      nodeId: 'n2',
      workspaceId: 'ws1',
      requestId: 'delegated-1',
      callerSessionId: 's1',
      callerGrant: forwardedGrant({ childPolicy: childPolicy() }),
    })
    expect(valid).toMatchObject({ outcome: 'accepted' })
    expect(target.grants.get('remote-root:n1:s1')?.childPolicy).toMatchObject({
      remainingDepth: 0,
      expiresAt: NOW + 30_000,
      allowedNodeIds: ['local'],
      allowedWorkspaceIds: ['ws1'],
    })
    const spawnCalls = (target.host.spawn as ReturnType<typeof vi.fn>).mock.calls.length
    const grantCalls = (target.authority.grant as ReturnType<typeof vi.fn>).mock.calls.length
    for (const [name, grant] of [
      ['depth', forwardedGrant({ childPolicy: childPolicy({ remainingDepth: 1 }) })],
      ['expiry', forwardedGrant({ childPolicy: childPolicy({ expiresAt: NOW + 90_000 }) })],
      ['scope', forwardedGrant({ childPolicy: childPolicy({ allowedWorkspaceIds: ['ws2'] }) })],
      [
        'nodes',
        forwardedGrant({
          allowedNodeIds: ['n2'],
          childPolicy: childPolicy({ allowedNodeIds: ['n2', 'n3'] }),
        }),
      ],
    ] as const) {
      await expect(
        caller.bridge.transport.spawn({
          nodeId: 'n2',
          workspaceId: 'ws1',
          requestId: `inflated-${name}`,
          callerSessionId: 's1',
          callerGrant: grant,
        }),
      ).rejects.toMatchObject({ code: 'invalid-delegation' })
    }
    await expect(
      caller.bridge.transport.spawn({
        nodeId: 'n2',
        workspaceId: 'ws1',
        requestId: 'expired-grant',
        callerSessionId: 's1',
        callerGrant: forwardedGrant({ expiresAt: NOW - 1 }),
      }),
    ).rejects.toMatchObject({ code: 'grant-expired' })
    expect((target.host.spawn as ReturnType<typeof vi.fn>).mock.calls.length).toBe(spawnCalls)
    expect((target.authority.grant as ReturnType<typeof vi.fn>).mock.calls.length).toBe(grantCalls)
  })

  it('refuses offline, revoked, untrusted, mismatched, unknown-workspace, and peer failures without local fallback', async () => {
    const target = targetBridge({})
    const caller = callerBridge({ target, offline: true })
    await expect(
      caller.bridge.transport.spawn({
        nodeId: 'n2',
        workspaceId: 'ws1',
        requestId: 'offline-1',
        callerSessionId: 's1',
        callerGrant: forwardedGrant(),
      }),
    ).rejects.toMatchObject({ code: 'node-offline' })
    caller.setOffline(false)
    caller.setRevokedTarget(true)
    await expect(
      caller.bridge.transport.spawn({
        nodeId: 'n2',
        workspaceId: 'ws1',
        requestId: 'revoked-1',
        callerSessionId: 's1',
        callerGrant: forwardedGrant(),
      }),
    ).rejects.toMatchObject({ code: 'node-revoked' })
    caller.setRevokedTarget(false)
    caller.setUntrustedTarget(true)
    await expect(
      caller.bridge.transport.spawn({
        nodeId: 'n2',
        workspaceId: 'ws1',
        requestId: 'untrusted-1',
        callerSessionId: 's1',
        callerGrant: forwardedGrant(),
      }),
    ).rejects.toMatchObject({ code: 'not-trusted' })
    caller.setUntrustedTarget(false)
    await expect(
      caller.bridge.transport.spawn({
        nodeId: 'n2',
        workspaceId: 'ws-missing',
        requestId: 'missing-workspace',
        callerSessionId: 's1',
        callerGrant: forwardedGrant({ allowedWorkspaceIds: ['ws-missing'] }),
      }),
    ).rejects.toMatchObject({ code: 'workspace-not-found' })
    const handlers = target.bridge.rpcHandlers()
    await expect(
      handlers[REMOTE_AGENTS_RPC_METHODS.rootSessionSpawn]!(
        {
          nodeId: 'n2',
          clusterId: CLUSTER_ID,
          profileId: 'wrong-profile',
          instanceId: 'target-instance',
          workspaceId: 'ws1',
          requestId: 'mismatch-1',
          callerSessionId: 's1',
          callerGrant: forwardedGrant(),
        },
        'n1',
      ),
    ).rejects.toMatchObject({ code: 'address-mismatch' })
    await expect(
      handlers[REMOTE_AGENTS_RPC_METHODS.rootSessionCatalog]!(
        { nodeId: 'n2', clusterId: CLUSTER_ID },
        'unknown-peer',
      ),
    ).rejects.toMatchObject({ code: 'unknown-node' })
    target.revoked.add('n1')
    await expect(
      handlers[REMOTE_AGENTS_RPC_METHODS.rootSessionCatalog]!(
        { nodeId: 'n2', clusterId: CLUSTER_ID },
        'n1',
      ),
    ).rejects.toMatchObject({ code: 'node-revoked' })
    expect(target.host.spawn).not.toHaveBeenCalled()
    expect(target.authority.grant).not.toHaveBeenCalled()
  })

  it('reports an unconfirmed remote delivery as an uncertain timeout error', async () => {
    const target = targetBridge({})
    const caller = callerBridge({ target })
    await caller.bridge.transport.listTargets()
    caller.setTimeout(true)
    await expect(
      caller.bridge.transport.spawn({
        nodeId: 'n2',
        workspaceId: 'ws1',
        requestId: 'unknown-1',
        callerSessionId: 's1',
        callerGrant: forwardedGrant(),
      }),
    ).rejects.toMatchObject({ name: 'TimeoutError' })
  })
})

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

const ownerVerifier: OwnerProofVerifier = {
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

function makeOwnerBridge() {
  let now = NOW
  const owner = makeOwner()
  const device: OwnerDeviceRecord = {
    credentialId: 'owner-1',
    publicKey: owner.publicKey,
    rpId: 'dsh.local',
    origin: 'https://dsh.local',
    addedAt: NOW - 10_000,
  }
  const trust: OwnerTrustState = {
    clusterId: CLUSTER_ID,
    configured: true,
    revision: 1,
    ownerDevices: [device],
    consumedProofIds: [],
  }
  let confirmation: { revision: number; confirmedAt: number } | null = {
    revision: 1,
    confirmedAt: NOW - 100,
  }
  let trustState: OwnerTrustState = trust
  const { authority } = fakeAuthority()
  const config: OwnerAuthorityConfig = {
    clusterId: CLUSTER_ID,
    rpId: 'dsh.local',
    origin: 'https://dsh.local',
  }
  const options: RootSessionTransportOptions = {
    status: () => ({ configured: true, nodeId: 'n2', clusterId: CLUSTER_ID }),
    peerNodeIds: () => ['n1'],
    isTrustedNode: () => true,
    isRevokedNode: () => false,
    assertPeerAuthorized: (from) => {
      if (from !== 'n1') throw new ClusterError('unknown-node', 'peer is not trusted')
    },
    requestPeer: async () => {
      throw new ClusterError('internal', 'owner bridge does not call peers')
    },
    targetAddress: () => ({
      nodeId: 'n2',
      clusterId: CLUSTER_ID,
      profileId: 'target-profile',
      instanceId: 'target-instance',
    }),
    assertTargetAddress: () => undefined,
    host: () => undefined,
    authority: () => authority,
    allowedWorkspaceIds: () => undefined,
    now: () => now,
    ownerTrustView: () => ({ state: trustState, confirmation }),
    ownerConfig: () => config,
    verifier: ownerVerifier,
    maxOwnerTrustStalenessMs: 30_000,
  }
  const bridge = new RootSessionTransport(options)
  const signCommand = (
    command: unknown,
    proofId: string,
    overrides: Partial<OwnerProof> = {},
  ): OwnerProof => {
    const binding = rootSessionOwnerCommandBinding(CLUSTER_ID, 'n2', command)
    const unsigned: OwnerProof = {
      version: 1,
      proofId,
      nonce: `nonce-${proofId}`,
      credentialId: 'owner-1',
      ...binding,
      issuedAt: now - 1_000,
      expiresAt: now + 60_000,
      userVerified: true,
      signature: '',
    }
    const signed = { ...unsigned, signature: owner.sign(canonicalOwnerProofMessage(unsigned)) }
    return { ...signed, ...overrides }
  }
  return {
    bridge,
    authority,
    signCommand,
    setNow: (value: number) => {
      now = value
    },
    setTrust: (state: OwnerTrustState, nextConfirmation: typeof confirmation) => {
      trustState = state
      confirmation = nextConfirmation
    },
    trust,
  }
}

describe('remote owner grant management', () => {
  it('verifies a current owner proof and applies the bounded command exactly once', async () => {
    const h = makeOwnerBridge()
    const command = {
      kind: 'grant',
      request: { sessionId: 'remote-session', operations: ['spawn'] },
    }
    const proof = h.signCommand(command, 'proof-grant-1')
    await h.bridge.applyOwnerCommand(command, proof)
    expect(h.authority.grant).toHaveBeenCalledTimes(1)
    expect(h.authority.grant).toHaveBeenCalledWith(command.request)
    await expect(h.bridge.applyOwnerCommand(command, proof)).rejects.toMatchObject({
      code: 'proof-replayed',
    })
    expect(h.authority.grant).toHaveBeenCalledTimes(1)
  })

  it('refuses altered, stale, untrusted, revoked-owner, peer, and missing proof without mutation', async () => {
    const h = makeOwnerBridge()
    const command = { kind: 'revoke', sessionId: 'remote-session' }
    const proof = h.signCommand(command, 'proof-revoke-1')
    await expect(
      h.bridge.applyOwnerCommand({ kind: 'revoke', sessionId: 'another-session' }, proof),
    ).rejects.toMatchObject({ code: 'binding-mismatch' })
    expect(h.authority.revoke).not.toHaveBeenCalled()
    const badSignature = h.signCommand(command, 'proof-revoke-2')
    await expect(
      h.bridge.applyOwnerCommand(command, { ...badSignature, signature: 'AAAA' }),
    ).rejects.toMatchObject({ code: 'invalid-proof' })
    expect(h.authority.revoke).not.toHaveBeenCalled()

    const stale = h.signCommand(command, 'proof-revoke-stale')
    h.setTrust(h.trust, { revision: 1, confirmedAt: NOW - 60_000 })
    await expect(h.bridge.applyOwnerCommand(command, stale)).rejects.toMatchObject({
      code: 'trust-unconfirmed',
    })
    expect(h.authority.revoke).not.toHaveBeenCalled()

    const unconfigured = h.signCommand(command, 'proof-revoke-unconfigured')
    h.setTrust(
      { ...h.trust, configured: false, ownerDevices: [], revision: 2 },
      { revision: 2, confirmedAt: NOW - 100 },
    )
    await expect(h.bridge.applyOwnerCommand(command, unconfigured)).rejects.toMatchObject({
      code: 'unconfigured',
    })
    expect(h.authority.revoke).not.toHaveBeenCalled()

    const removed = h.signCommand(command, 'proof-revoke-removed')
    h.setTrust(
      { ...h.trust, configured: true, ownerDevices: [], revision: 3 },
      { revision: 3, confirmedAt: NOW - 100 },
    )
    await expect(h.bridge.applyOwnerCommand(command, removed)).rejects.toMatchObject({
      code: 'unknown-owner-device',
    })
    expect(h.authority.revoke).not.toHaveBeenCalled()

    await expect(h.bridge.applyOwnerCommand(command, undefined)).rejects.toMatchObject({
      code: 'owner-proof-required',
    })
    const peerHandler = h.bridge.rpcHandlers()[REMOTE_AGENTS_RPC_METHODS.rootSessionOwnerCommand]!
    await expect(
      peerHandler({ command, proof: h.signCommand(command, 'proof-peer-1') }, 'untrusted-peer'),
    ).rejects.toMatchObject({ code: 'unknown-node' })
    expect(h.authority.revoke).not.toHaveBeenCalled()
  })
})
