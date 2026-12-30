import { generateKeyPairSync, sign, verify } from 'node:crypto'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  canonicalOwnerProofMessage,
  type OwnerAuthorityConfig,
  type OwnerDeviceRecord,
  type OwnerProof,
  type OwnerProofVerifier,
  type OwnerTrustState,
} from '@dsh-studio/mesh-core'
import { afterEach, describe, expect, it, vi } from 'vitest'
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
const tempDirs: string[] = []

afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'root-session-transport-'))
  tempDirs.push(dir)
  return dir
}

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
  readonly workspaces?: readonly {
    readonly id: string
    readonly title?: string
    readonly path?: string
  }[]
  readonly trusted?: ReadonlySet<string>
  readonly revoked?: ReadonlySet<string>
  readonly allowedWorkspaceIds?: () => readonly string[] | undefined
  readonly allowedWorkspaceRoots?: () => readonly string[] | undefined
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
    allowedWorkspaceIds: options.allowedWorkspaceIds ?? (() => undefined),
    ...(options.allowedWorkspaceRoots === undefined
      ? {}
      : { allowedWorkspaceRoots: options.allowedWorkspaceRoots }),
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
    requestPeer: async <T>(_nodeId: string, method: string, params: unknown): Promise<T> => {
      if (offline) throw new ClusterError('node-offline', 'node is offline')
      if (timeout) throw new ClusterError('timeout', 'RPC timed out')
      const handler = target.bridge.rpcHandlers()[method]
      if (handler === undefined) throw new ClusterError('invalid-request', 'unknown method')
      return (await handler(params, 'n1')) as T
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

  it('allows spawn, prompt, wait, and stop for a caller grant carrying childPolicy', async () => {
    const target = targetBridge({})
    const caller = callerBridge({ target })
    const grantWithChild = forwardedGrant({ childPolicy: childPolicy() })
    expect(
      (
        await caller.bridge.transport.spawn({
          nodeId: 'n2',
          workspaceId: 'ws1',
          requestId: 'child-policy-spawn',
          callerSessionId: 's1',
          callerGrant: grantWithChild,
        })
      ).outcome,
    ).toBe('accepted')
    const promptResult = await caller.bridge.transport.prompt({
      nodeId: 'n2',
      sessionId: 'session-ts-child-policy-spawn',
      callerSessionId: 's1',
      callerGrant: grantWithChild,
      text: 'work',
      requestId: 'child-policy-prompt',
    })
    expect(promptResult).toMatchObject({ outcome: 'accepted' })
    const waitResult = await caller.bridge.transport.wait({
      nodeId: 'n2',
      sessionId: 'session-ts-child-policy-spawn',
      callerSessionId: 's1',
      callerGrant: grantWithChild,
      promptRequestId: 'child-policy-prompt',
      timeoutMs: 500,
    })
    expect(waitResult).toMatchObject({ reason: 'completed', answer: 'ok' })
    const stopResult = await caller.bridge.transport.stop({
      nodeId: 'n2',
      sessionId: 'session-ts-child-policy-spawn',
      callerSessionId: 's1',
      callerGrant: grantWithChild,
      requestId: 'child-policy-stop',
    })
    expect(stopResult).toMatchObject({ outcome: 'accepted' })
    expect(target.host.prompt).toHaveBeenCalledTimes(1)
    expect(target.host.wait).toHaveBeenCalledTimes(1)
    expect(target.host.stop).toHaveBeenCalledTimes(1)
  })

  it('enforces the target Host workspace access on prompt, wait, and stop, including after access changes', async () => {
    const allowed = ['ws1']
    const target = targetBridge({
      workspaces: [
        { id: 'ws1', title: 'Work' },
        { id: 'ws2', title: 'Other' },
      ],
      allowedWorkspaceIds: () => allowed,
    })
    const caller = callerBridge({ target })
    await caller.bridge.transport.spawn({
      nodeId: 'n2',
      workspaceId: 'ws1',
      requestId: 'workspace-spawn',
      callerSessionId: 's1',
      callerGrant: forwardedGrant(),
    })
    ;(target.host.sessionBinding as ReturnType<typeof vi.fn>).mockResolvedValue({
      sessionId: 'restricted',
      createdAt: NOW - 1,
      workspaceId: 'ws2',
    })
    const forbiddenGrant = forwardedGrant({ allowedWorkspaceIds: ['ws2'] })
    await expect(
      caller.bridge.transport.prompt({
        nodeId: 'n2',
        sessionId: 'restricted',
        text: 'work',
        requestId: 'forbidden-prompt',
        callerSessionId: 's1',
        callerGrant: forbiddenGrant,
      }),
    ).rejects.toMatchObject({ code: 'target-not-allowed' })
    await expect(
      caller.bridge.transport.wait({
        nodeId: 'n2',
        sessionId: 'restricted',
        promptRequestId: 'forbidden-prompt',
        callerSessionId: 's1',
        callerGrant: forbiddenGrant,
      }),
    ).rejects.toMatchObject({ code: 'target-not-allowed' })
    await expect(
      caller.bridge.transport.stop({
        nodeId: 'n2',
        sessionId: 'restricted',
        requestId: 'forbidden-stop',
        callerSessionId: 's1',
        callerGrant: forbiddenGrant,
      }),
    ).rejects.toMatchObject({ code: 'target-not-allowed' })
    expect(target.host.prompt).not.toHaveBeenCalled()
    expect(target.host.wait).not.toHaveBeenCalled()
    expect(target.host.stop).not.toHaveBeenCalled()

    ;(target.host.sessionBinding as ReturnType<typeof vi.fn>).mockResolvedValue({
      sessionId: 'session-ts-workspace-spawn',
      createdAt: NOW - 1,
      workspaceId: 'ws1',
    })
    allowed.splice(0, allowed.length, 'ws2')
    await expect(
      caller.bridge.transport.prompt({
        nodeId: 'n2',
        sessionId: 'session-ts-workspace-spawn',
        text: 'work',
        requestId: 'revoked-access-prompt',
        callerSessionId: 's1',
        callerGrant: forwardedGrant(),
      }),
    ).rejects.toMatchObject({ code: 'target-not-allowed' })
    await expect(
      caller.bridge.transport.wait({
        nodeId: 'n2',
        sessionId: 'session-ts-workspace-spawn',
        promptRequestId: 'revoked-access-prompt',
        callerSessionId: 's1',
        callerGrant: forwardedGrant(),
      }),
    ).rejects.toMatchObject({ code: 'target-not-allowed' })
    await expect(
      caller.bridge.transport.stop({
        nodeId: 'n2',
        sessionId: 'session-ts-workspace-spawn',
        requestId: 'revoked-access-stop',
        callerSessionId: 's1',
        callerGrant: forwardedGrant(),
      }),
    ).rejects.toMatchObject({ code: 'target-not-allowed' })
    expect(target.host.prompt).not.toHaveBeenCalled()
    expect(target.host.wait).not.toHaveBeenCalled()
    expect(target.host.stop).not.toHaveBeenCalled()
  })

  it('filters target workspaces by allowed workspace roots in addition to ids', async () => {
    const target = targetBridge({
      workspaces: [
        { id: 'ws1', title: 'Work', path: '/work' },
        { id: 'ws2', title: 'Other', path: '/other' },
      ],
      allowedWorkspaceIds: () => [],
      allowedWorkspaceRoots: () => ['/work'],
    })
    const caller = callerBridge({ target })
    const targets = await caller.bridge.transport.listTargets()
    expect(targets).toEqual([
      {
        nodeId: 'n2',
        label: 'Target PC',
        reachable: true,
        workspaces: [{ id: 'ws1', title: 'Work', path: '/work' }],
      },
    ])
    await expect(
      caller.bridge.transport.spawn({
        nodeId: 'n2',
        workspaceId: 'ws2',
        requestId: 'root-disallowed',
        callerSessionId: 's1',
        callerGrant: forwardedGrant(),
      }),
    ).rejects.toMatchObject({ code: 'workspace-not-found' })
    expect(target.host.spawn).not.toHaveBeenCalled()
    await expect(
      caller.bridge.transport.spawn({
        nodeId: 'n2',
        workspaceId: 'ws1',
        requestId: 'root-allowed',
        callerSessionId: 's1',
        callerGrant: forwardedGrant(),
      }),
    ).resolves.toMatchObject({ outcome: 'accepted' })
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

function makeOwnerBridge(
  options: { readonly proofStatePath?: string; readonly unavailableAuthority?: boolean } = {},
) {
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
  const bridgeOptions: RootSessionTransportOptions = {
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
    authority: () => (options.unavailableAuthority === true ? undefined : authority),
    allowedWorkspaceIds: () => undefined,
    now: () => now,
    ownerTrustView: () => ({ state: trustState, confirmation }),
    ownerConfig: () => config,
    verifier: ownerVerifier,
    maxOwnerTrustStalenessMs: 30_000,
    ...(options.proofStatePath === undefined ? {} : { proofStatePath: options.proofStatePath }),
  }
  const bridge = new RootSessionTransport(bridgeOptions)
  const signWith = (
    binding: ReturnType<typeof rootSessionOwnerCommandBinding>,
    proofId: string,
    overrides: Partial<OwnerProof> = {},
  ): OwnerProof => {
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
  const signCommand = (
    command: unknown,
    proofId: string,
    overrides: Partial<OwnerProof> = {},
  ): OwnerProof =>
    signWith(rootSessionOwnerCommandBinding(CLUSTER_ID, 'n2', command), proofId, overrides)
  return {
    bridge,
    authority,
    signCommand,
    signWith,
    ownerConfig: config,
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

  it('rejects an expired owner proof and fails closed when proof state cannot persist', async () => {
    const h = makeOwnerBridge()
    const command = { kind: 'revoke', sessionId: 'expired-session' }
    const expired = h.signCommand(command, 'expired-proof-1', {
      issuedAt: NOW - 10_000,
      expiresAt: NOW - 1,
    })
    await expect(h.bridge.applyOwnerCommand(command, expired)).rejects.toMatchObject({
      code: 'proof-expired',
    })
    expect(h.authority.revoke).not.toHaveBeenCalled()

    const blocker = join(tempDir(), 'blocked-parent')
    writeFileSync(blocker, 'not a directory', 'utf8')
    const blocked = makeOwnerBridge({ proofStatePath: join(blocker, 'owner-proofs.json') })
    const blockedCommand = { kind: 'grant', request: { sessionId: 'blocked-persist' } }
    await expect(
      blocked.bridge.applyOwnerCommand(
        blockedCommand,
        blocked.signCommand(blockedCommand, 'blocked-proof-1'),
      ),
    ).rejects.toMatchObject({ code: 'owner-proof-state-persist-failed' })
    expect(blocked.authority.grant).not.toHaveBeenCalled()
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

  it('persists proof replay protection across restart and blocks concurrent reuse', async () => {
    const proofStatePath = join(tempDir(), 'owner-proofs.json')
    const first = makeOwnerBridge({ proofStatePath })
    const command = { kind: 'grant', request: { sessionId: 'durable-session' } }
    const proof = first.signCommand(command, 'durable-proof-1')
    const results = await Promise.allSettled([
      first.bridge.applyOwnerCommand(command, proof),
      first.bridge.applyOwnerCommand(command, proof),
    ])
    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1)
    const rejected = results.find((result) => result.status === 'rejected')
    expect(rejected).toMatchObject({ status: 'rejected', reason: { code: 'proof-replayed' } })
    expect(first.authority.grant).toHaveBeenCalledTimes(1)
    const restarted = makeOwnerBridge({ proofStatePath })
    await expect(restarted.bridge.applyOwnerCommand(command, proof)).rejects.toMatchObject({
      code: 'proof-replayed',
    })
    expect(restarted.authority.grant).not.toHaveBeenCalled()
  })

  it('keeps active proof entries even when many are stored, prunes expired entries, and fails closed on corrupt state', async () => {
    const proofStatePath = join(tempDir(), 'owner-proofs.json')
    writeFileSync(
      proofStatePath,
      JSON.stringify({
        version: 1,
        consumed: [
          { proofId: 'persistent-active', expiresAt: NOW + 60_000 },
          { proofId: 'expired-old', expiresAt: NOW - 1 },
          ...Array.from({ length: 10_002 }, (_, index) => ({
            proofId: `other-${index}`,
            expiresAt: NOW + 60_000,
          })),
        ],
      }),
      'utf8',
    )
    const h = makeOwnerBridge({ proofStatePath })
    const command = { kind: 'grant', request: { sessionId: 'overflow-session' } }
    await expect(
      h.bridge.applyOwnerCommand(command, h.signCommand(command, 'persistent-active')),
    ).rejects.toMatchObject({ code: 'proof-replayed' })
    await h.bridge.applyOwnerCommand(command, h.signCommand(command, 'expired-old'))
    expect(h.authority.grant).toHaveBeenCalledTimes(1)

    const corruptPath = join(tempDir(), 'bad-proofs.json')
    writeFileSync(corruptPath, '{bad', 'utf8')
    const corrupt = makeOwnerBridge({ proofStatePath: corruptPath })
    await expect(
      corrupt.bridge.applyOwnerCommand(command, corrupt.signCommand(command, 'any-proof')),
    ).rejects.toMatchObject({ code: 'owner-proof-state-corrupt' })
    expect(corrupt.authority.grant).not.toHaveBeenCalled()
  })

  it('refuses wrong owning-node or cluster binding and unavailable owning authority without mutation', async () => {
    const h = makeOwnerBridge()
    const command = { kind: 'revoke', sessionId: 'bound-session' }
    const wrongTarget = h.signWith(
      rootSessionOwnerCommandBinding(CLUSTER_ID, 'n3', command),
      'wrong-target-proof',
    )
    await expect(h.bridge.applyOwnerCommand(command, wrongTarget)).rejects.toMatchObject({
      code: 'binding-mismatch',
    })
    const wrongCluster = h.signWith(
      rootSessionOwnerCommandBinding('other-cluster', 'n2', command),
      'wrong-cluster-proof',
    )
    await expect(h.bridge.applyOwnerCommand(command, wrongCluster)).rejects.toMatchObject({
      code: 'binding-mismatch',
    })
    expect(h.authority.revoke).not.toHaveBeenCalled()
    const unavailable = makeOwnerBridge({ unavailableAuthority: true })
    const grantCommand = { kind: 'grant', request: { sessionId: 'no-authority' } }
    await expect(
      unavailable.bridge.applyOwnerCommand(
        grantCommand,
        unavailable.signCommand(grantCommand, 'unavailable-proof'),
      ),
    ).rejects.toMatchObject({ code: 'session-service-unavailable' })
    expect(unavailable.authority.grant).not.toHaveBeenCalled()
  })
})
