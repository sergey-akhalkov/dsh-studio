import { generateKeyPairSync, randomBytes, verify } from 'node:crypto'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import type { SessionId } from '@deepseek-ai/dsh-session'
import type { OwnerDeviceRegistration, OwnerProofVerifier } from '@dsh-studio/mesh-core'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { derivePolicyPin } from '../../../plugin-session-tools/src/host/automation-policy.js'
import * as SessionToolsPlugin from '../../../plugin-session-tools/src/host/index.js'
import { LOCAL_OWNER_UI } from '../../src/host/cluster.js'
import type {
  RootSessionAuthorityPort,
  RootSessionHostPort,
} from '../../src/host/root-session-transport.js'
import { createRemoteAgentsHost, type RemoteAgentsHostRuntime } from '../../src/host/runtime.js'
import {
  cleanupScheduleHarness,
  installPolicyRuntime,
  invokeScheduleEdit,
  mountHost,
  policy,
  sleep,
} from './schedule-integration-harness.js'

const RP_ID = 'dsh.local'
const ORIGIN = 'https://dsh.local'
const CLUSTER_ID = 'root-session-cluster'
const tempDirs: string[] = []
const contexts: Context[] = []
const runtimes: RemoteAgentsHostRuntime[] = []

function grantOf(authority: RootSessionAuthorityPort, sessionId: string): unknown {
  return (authority as unknown as { getGrant?(id: string): unknown }).getGrant?.(sessionId)
}

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'root-session-tools-integration-'))
  tempDirs.push(dir)
  return dir
}

afterEach(async () => {
  await cleanupScheduleHarness()
  for (const runtime of runtimes.splice(0)) await runtime.stop().catch(() => undefined)
  for (const ctx of contexts.splice(0)) await ctx.fiber.dispose().catch(() => undefined)
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function freeTcpPort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer()
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const address = server.address()
      const port = typeof address === 'object' && address !== null ? address.port : 0
      server.close(() => resolve(port))
    })
  })
}

async function waitUntil(
  predicate: () => boolean | Promise<boolean>,
  timeoutMs = 12_000,
): Promise<void> {
  const started = Date.now()
  while (!(await predicate())) {
    if (Date.now() - started > timeoutMs) throw new Error('condition was not reached')
    await new Promise((resolve) => setTimeout(resolve, 25))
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

function ownerRegistration(): {
  readonly registration: OwnerDeviceRegistration
} {
  const { publicKey } = generateKeyPairSync('ed25519')
  return {
    registration: {
      credentialId: 'owner-1',
      publicKey: publicKey.export({ type: 'spki', format: 'pem' }).toString(),
      rpId: RP_ID,
      origin: ORIGIN,
      userVerified: true,
      label: 'owner-1',
    },
  }
}

interface NewSessionRequest {
  readonly sessionId: string
  readonly workspaceId?: string
  readonly agentPreset?: string
}

interface PromptRequest {
  readonly requestId: string
  readonly sessionId: string
  readonly mode: string
  readonly content: readonly { readonly type: string; readonly text?: string }[]
}

interface WaitRequest {
  readonly sessionId: string
  readonly timeoutMs?: number
  readonly afterSeq?: number
  readonly maxMessages?: number
}

function event(seq: number, type: string, data: unknown): Record<string, unknown> {
  return { seq, type, time: 1_000 + seq, data }
}

function makeNodeServices(profileId: string, nodeId: string) {
  const records = new Map<
    string,
    {
      header: Record<string, unknown>
      events: Record<string, unknown>[]
      workspaceId?: string
    }
  >()
  const workspaceBySession = new Map<string, string>()
  let clock = 10_000
  let turnNumber = 0
  const workspace = {
    id: 'ws1',
    title: 'Work',
    path: '/work',
    sessionIds: [] as string[],
    archivedSessionIds: [] as string[],
    list: () => [workspace],
    get: (id: string) => (id === 'ws1' ? workspace : undefined),
    resolveBySession: (sessionId: string) =>
      workspaceBySession.has(sessionId) ? workspace : undefined,
  }
  const controller = {
    list: vi.fn(async () => ({
      items: [...records.keys()].map((sessionId) => ({ sessionId, running: false })),
    })),
    create: vi.fn(async (request: NewSessionRequest) => {
      const sessionId = request.sessionId
      clock += 1
      records.set(sessionId, {
        header: {
          id: sessionId,
          createdAt: clock,
          cwd: '/work',
          ...(request.agentPreset === undefined ? {} : { agentPreset: request.agentPreset }),
        },
        events: [],
        workspaceId: request.workspaceId,
      })
      if (request.workspaceId === 'ws1') {
        workspaceBySession.set(sessionId, 'ws1')
        if (!workspace.sessionIds.includes(sessionId)) workspace.sessionIds.push(sessionId)
      }
      return {
        sessionId,
        ...(request.agentPreset === undefined ? {} : { agentPreset: request.agentPreset }),
      }
    }),
    prompt: vi.fn(async (request: PromptRequest) => {
      const record = records.get(request.sessionId)
      if (record === undefined) throw new Error('missing session')
      const seq = record.events.length + 1
      turnNumber += 1
      const text = request.content.map((part) => part.text ?? '').join('')
      record.events.push(
        event(seq, 'turn/start', { turn: turnNumber }),
        event(seq + 1, 'user/message', {
          id: `user-${request.requestId}`,
          role: 'user',
          content: [{ type: 'text', text }],
          source: { kind: 'user', rpcId: request.requestId },
        }),
        event(seq + 2, 'assistant/message', {
          turn: turnNumber,
          step: 1,
          message: {
            id: `assistant-${request.sessionId}-${seq}`,
            role: 'assistant',
            content: [{ type: 'text', text: `answer from ${nodeId}` }],
          },
        }),
        event(seq + 3, 'turn/end', { turn: turnNumber, reason: { kind: 'stop' } }),
      )
      return { accepted: true }
    }),
    wait: vi.fn(async (request: WaitRequest) => {
      const record = records.get(request.sessionId)
      const cursor = record?.events.at(-1)?.seq ?? 0
      return {
        reason: 'idle',
        state: { active: true, running: false, cursor, queue: [], pendingInput: [] },
        output: { records: [], truncated: false },
      }
    }),
    cancel: vi.fn(() => ({ accepted: true as const })),
  }
  const sessions = {
    get: (sessionId: string) => {
      const record = records.get(sessionId)
      return record === undefined
        ? undefined
        : {
            id: sessionId,
            header: record.header,
            snapshotEvents: () => record.events,
          }
    },
    flush: vi.fn(async () => true),
  }
  const sessionQuery = {
    readSession: async (sessionId: string) => {
      const record = records.get(sessionId)
      if (record === undefined) throw new Error('missing session')
      return { session: record.header, events: record.events }
    },
  }
  const registeredTools = new Map<string, { readonly name: string }>()
  const tools = {
    register(definition: { readonly name: string }) {
      const dispose = (): void => {
        registeredTools.delete(definition.name)
      }
      registeredTools.set(definition.name, definition)
      return dispose
    },
  }
  return {
    profileId,
    records,
    workspace,
    controller,
    sessions,
    sessionQuery,
    tools,
    registeredTools,
  }
}

type NodeServices = ReturnType<typeof makeNodeServices>

async function mountSessionTools(
  ctx: Context,
  services: NodeServices,
  stateDir: string,
): Promise<{ dispose(): Promise<void> }> {
  ctx.provide('tools', services.tools)
  ctx.provide('sessionController', services.controller)
  ctx.provide('workspaceRegistry', services.workspace)
  ctx.provide('sessions', services.sessions)
  ctx.provide('sessionQuery', services.sessionQuery)
  return await ctx.plugin(SessionToolsPlugin, { stateDir, receiptTimeoutMs: 100 })
}

function runtimeFor(
  ctx: Context,
  services: NodeServices,
  options: {
    readonly root: string
    readonly nodeId: string
    readonly role: 'voter' | 'worker'
    readonly port: number
    readonly peers: readonly { readonly id: string; readonly port: number }[]
    readonly pskPath: string
    readonly profileId: string
    readonly instanceId: string
    readonly hasOwnerUi: boolean
    readonly initialWorkers: readonly string[]
  },
): RemoteAgentsHostRuntime {
  const runtime = createRemoteAgentsHost({
    stateDir: join(options.root, `remote-${options.nodeId}`),
    rpId: RP_ID,
    origin: ORIGIN,
    verifier: ownerVerifier,
    hasOwnerUi: options.hasOwnerUi,
    role: options.role,
    nodeId: options.nodeId,
    clusterId: CLUSTER_ID,
    profileId: options.profileId,
    instanceId: options.instanceId,
    voters: ['n1'],
    initialWorkers: [...options.initialWorkers],
    readModelServices: {
      controller: services.controller as never,
      sessions: services.sessions as never,
      workspaceRegistry: services.workspace as never,
    },
    readModelAccess: { allowedWorkspaceRoots: [], allowedWorkspaceIds: ['ws1'] },
    rootSessionServices: {
      get sessionToolsHost() {
        return ctx.get('sessionToolsHost') as RootSessionHostPort | undefined
      },
      get sessionSpawnAuthority() {
        return ctx.get('sessionSpawnAuthority') as RootSessionAuthorityPort | undefined
      },
    },
    network: {
      host: '127.0.0.1',
      port: options.port,
      psk: { keyPath: options.pskPath },
      peers: options.peers.map((peer) => ({ id: peer.id, host: '127.0.0.1', port: peer.port })),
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
  })
  runtimes.push(runtime)
  return runtime
}

async function startPair() {
  const root = tempDir()
  const pskPath = join(root, 'psk.bin')
  writeFileSync(pskPath, randomBytes(32))
  const [port1, port2] = await Promise.all([freeTcpPort(), freeTcpPort()])
  const [ctx1, ctx2] = [new Context(), new Context()]
  contexts.push(ctx1, ctx2)
  const services1 = makeNodeServices('profile-1', 'n1')
  const services2 = makeNodeServices('profile-2', 'n2')
  const stateDir1 = join(root, 'session-tools-n1')
  const fiber1 = await mountSessionTools(ctx1, services1, stateDir1)
  await mountSessionTools(ctx2, services2, join(root, 'session-tools-n2'))
  const runtime1 = runtimeFor(ctx1, services1, {
    root,
    nodeId: 'n1',
    role: 'voter',
    port: port1,
    peers: [{ id: 'n2', port: port2 }],
    pskPath,
    profileId: 'profile-1',
    instanceId: 'instance-1',
    hasOwnerUi: true,
    initialWorkers: ['n2'],
  })
  const runtime2 = runtimeFor(ctx2, services2, {
    root,
    nodeId: 'n2',
    role: 'worker',
    port: port2,
    peers: [{ id: 'n1', port: port1 }],
    pskPath,
    profileId: 'profile-2',
    instanceId: 'instance-2',
    hasOwnerUi: false,
    initialWorkers: ['n2'],
  })
  ctx1.provide('remoteRootSessionTransport', runtime1.remoteRootSessionTransport)
  ctx2.provide('remoteRootSessionTransport', runtime2.remoteRootSessionTransport)
  await runtime1.start()
  await runtime2.start()
  const owner = ownerRegistration()
  await runtime1.cluster.configureCluster(LOCAL_OWNER_UI, {
    bootstrapOwner: { registration: owner.registration, localConfirmation: true },
  })
  await runtime2.cluster.configureCluster(LOCAL_OWNER_UI, {})
  await waitUntil(() => runtime1.cluster.status().activeLeader)
  await waitUntil(
    () =>
      runtime2.cluster.status().leaderId === 'n1' &&
      runtime2.cluster.status().ownerConfigured &&
      runtime1.cluster.isNodeTrusted('n2') &&
      runtime2.cluster.isNodeTrusted('n1'),
  )
  return {
    ctx1,
    ctx2,
    runtime1,
    runtime2,
    services1,
    services2,
    fiber1,
    stateDir1,
    host1: ctx1.get('sessionToolsHost') as RootSessionHostPort,
    host2: ctx2.get('sessionToolsHost') as RootSessionHostPort,
    authority1: ctx1.get('sessionSpawnAuthority') as RootSessionAuthorityPort,
    authority2: ctx2.get('sessionSpawnAuthority') as RootSessionAuthorityPort,
  }
}

function grant(
  sessionId: string,
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    sessionId,
    operations: ['spawn', 'prompt', 'wait', 'stop'],
    allowedNodeIds: ['local', 'n1', 'n2'],
    allowedWorkspaceIds: ['ws1'],
    maxActiveChildren: 3,
    maxTotalSpawns: 5,
    maxSpawnsPerMinute: 5,
    remainingDepth: 0,
    expiresAt: Date.now() + 120_000,
    campaign: 'integration',
    ...overrides,
  }
}

describe('root session tools with Remote agents across paired Hosts', () => {
  it('works locally while Remote agents is disabled and refuses remote targets without local fallback', async () => {
    const root = tempDir()
    const ctx = new Context()
    contexts.push(ctx)
    const services = makeNodeServices('profile-local', 'local')
    await mountSessionTools(ctx, services, join(root, 'session-tools-local'))
    expect([...services.registeredTools.keys()]).toEqual([
      'root_sessions_list',
      'root_sessions_spawn',
      'root_sessions_prompt',
      'root_sessions_wait',
      'root_sessions_stop',
    ])
    const host = ctx.get('sessionToolsHost') as RootSessionHostPort
    const authority = ctx.get('sessionSpawnAuthority') as RootSessionAuthorityPort
    authority.grant(grant('caller', { allowedNodeIds: ['local'] }))
    const listed = await host.list('caller')
    expect(listed).toMatchObject({
      local: { nodeId: 'local', workspaces: [{ id: 'ws1' }] },
      remote: { available: false, code: 'remote-unavailable' },
    })
    const local = await host.spawn('caller', { workspaceId: 'ws1', requestId: 'local-1' })
    expect(local).toMatchObject({ outcome: 'accepted' })
    expect(services.controller.create).toHaveBeenCalledTimes(1)
    await expect(
      host.spawn('caller', { nodeId: 'n2', workspaceId: 'ws1', requestId: 'remote-1' }),
    ).rejects.toMatchObject({ code: 'remote-unavailable' })
    expect(services.controller.create).toHaveBeenCalledTimes(1)
  })

  it('runs remote spawn, prompt, wait, stop, lineage, child refusal, and a depth-limited chain across two Hosts', async () => {
    const pair = await startPair()
    pair.authority1.grant(grant('caller-n1'))
    const boardBefore = pair.runtime1.boardState()
    const spawned = (await pair.host1.spawn('caller-n1', {
      nodeId: 'n2',
      workspaceId: 'ws1',
      requestId: 'remote-spawn-1',
    })) as Record<string, unknown>
    expect(spawned).toMatchObject({
      requestId: 'remote-spawn-1',
      outcome: 'accepted',
      childCanSpawn: false,
      lineage: {
        parentSessionId: 'caller-n1',
        nodeId: 'n2',
        workspaceId: 'ws1',
        campaign: 'integration',
        requestId: 'remote-spawn-1',
      },
    })
    const sessionId = String(spawned.sessionId)
    expect(pair.services2.records.has(sessionId)).toBe(true)
    const targetSession = pair.services2.records.get(sessionId)
    expect(targetSession?.header).not.toHaveProperty('parentSession')
    expect(targetSession?.header).not.toHaveProperty('origin')
    const prompted = await pair.host1.prompt('caller-n1', {
      nodeId: 'n2',
      sessionId,
      text: 'remote hello',
      requestId: 'remote-prompt-1',
    })
    expect(prompted).toMatchObject({
      requestId: 'remote-prompt-1',
      sessionId,
      outcome: 'accepted',
    })
    const waited = await pair.host1.wait('caller-n1', {
      nodeId: 'n2',
      sessionId,
      promptRequestId: 'remote-prompt-1',
      timeoutMs: 1_000,
    })
    expect(waited).toMatchObject({
      reason: 'completed',
      answer: 'answer from n2',
      state: { queuedPrompt: false },
    })
    const stopped = await pair.host1.stop('caller-n1', {
      nodeId: 'n2',
      sessionId,
      requestId: 'remote-stop-1',
    })
    expect(stopped).toMatchObject({ outcome: 'accepted', requestId: 'remote-stop-1' })
    expect(pair.services2.controller.cancel).toHaveBeenCalledWith({ sessionId })
    await expect(
      pair.host2.spawn(sessionId, { workspaceId: 'ws1', requestId: 'ungranted-child' }),
    ).rejects.toMatchObject({ code: 'grant-required' })
    expect(pair.runtime1.boardState()).toEqual(boardBefore)
    expect(pair.runtime1.cluster.status().leaderId).toBe('n1')
    expect(pair.runtime2.cluster.status().leaderId).toBe('n1')

    const expiresAt = Date.now() + 120_000
    pair.authority1.grant(
      grant('chain-parent', {
        remainingDepth: 1,
        expiresAt,
        maxActiveChildren: 1,
        maxTotalSpawns: 2,
        maxSpawnsPerMinute: 2,
        childPolicy: {
          operations: ['spawn'],
          allowedNodeIds: ['n1', 'n2'],
          allowedWorkspaceIds: ['ws1'],
          maxActiveChildren: 1,
          maxTotalSpawns: 1,
          maxSpawnsPerMinute: 1,
          remainingDepth: 0,
          expiresAt: expiresAt - 30_000,
        },
      }),
    )
    const child = (await pair.host1.spawn('chain-parent', {
      nodeId: 'n2',
      workspaceId: 'ws1',
      requestId: 'chain-child-1',
    })) as Record<string, unknown>
    expect(child).toMatchObject({ outcome: 'accepted', childCanSpawn: true })
    const childId = String(child.sessionId)
    const childGrant = grantOf(pair.authority2, childId) as Record<string, unknown>
    expect(childGrant).toMatchObject({
      source: 'child',
      remainingDepth: 0,
      expiresAt: expiresAt - 30_000,
      allowedNodeIds: expect.arrayContaining(['local', 'n1']),
      allowedWorkspaceIds: ['ws1'],
    })
    const parentPrompt = await pair.host1.prompt('chain-parent', {
      nodeId: 'n2',
      sessionId: childId,
      text: 'manage delegated child',
      requestId: 'chain-parent-prompt',
    })
    expect(parentPrompt).toMatchObject({ outcome: 'accepted' })
    const parentWait = await pair.host1.wait('chain-parent', {
      nodeId: 'n2',
      sessionId: childId,
      promptRequestId: 'chain-parent-prompt',
      timeoutMs: 1_000,
    })
    expect(parentWait).toMatchObject({
      reason: 'completed',
      answer: 'answer from n2',
    })
    const parentStop = await pair.host1.stop('chain-parent', {
      nodeId: 'n2',
      sessionId: childId,
      requestId: 'chain-parent-stop',
    })
    expect(parentStop).toMatchObject({ outcome: 'accepted' })
    const grandchild = (await pair.host2.spawn(childId, {
      nodeId: 'n1',
      workspaceId: 'ws1',
      requestId: 'chain-grandchild-1',
    })) as Record<string, unknown>
    expect(grandchild).toMatchObject({ outcome: 'accepted', childCanSpawn: false })
    const grandchildId = String(grandchild.sessionId)
    expect(grantOf(pair.authority1, grandchildId)).toBeUndefined()
    await expect(
      pair.host1.spawn(grandchildId, { workspaceId: 'ws1', requestId: 'chain-great-grandchild' }),
    ).rejects.toMatchObject({ code: 'grant-required' })
    expect((grandchild.lineage as Record<string, unknown>).parentSessionId).toBe(childId)
    expect((grandchild.lineage as Record<string, unknown>).nodeId).toBe('n1')
  })

  it('keeps an unknown reservation idempotent when the paired PC is offline', async () => {
    const pair = await startPair()
    pair.authority1.grant(
      grant('caller-unknown', {
        maxTotalSpawns: 1,
        maxActiveChildren: 1,
        maxSpawnsPerMinute: 1,
      }),
    )
    await pair.host1.list('caller-unknown', { nodeId: 'n2' })
    await pair.runtime2.stop()
    const unknown = await pair.host1.spawn('caller-unknown', {
      nodeId: 'n2',
      workspaceId: 'ws1',
      requestId: 'unknown-remote-1',
    })
    expect(unknown).toMatchObject({
      requestId: 'unknown-remote-1',
      outcome: 'unknown',
      code: 'delivery-unknown',
    })
    const replay = await pair.host1.spawn('caller-unknown', {
      nodeId: 'n2',
      workspaceId: 'ws1',
      requestId: 'unknown-remote-1',
    })
    expect(replay).toEqual(unknown)
    expect(pair.services2.controller.create).not.toHaveBeenCalled()
  })

  it('runs the full-lifecycle multi-session load scenario without duplicate or ungranted spawns', async () => {
    const pair = await startPair()
    const boardBefore = pair.runtime1.boardState()
    pair.services1.records.set('existing-unrelated', {
      header: { id: 'existing-unrelated', createdAt: 1, cwd: '/work' },
      events: [],
      workspaceId: 'ws1',
    })
    const expiresAt = Date.now() + 120_000
    pair.authority1.grant(
      grant('triage-n1', {
        remainingDepth: 1,
        expiresAt,
        maxActiveChildren: 2,
        maxTotalSpawns: 3,
        maxSpawnsPerMinute: 3,
      }),
    )
    const localWorker = (await pair.host1.spawn('triage-n1', {
      workspaceId: 'ws1',
      requestId: 'triage-local-1',
    })) as Record<string, unknown>
    expect(localWorker).toMatchObject({ outcome: 'accepted', childCanSpawn: false })
    const remoteWorker = (await pair.host1.spawn('triage-n1', {
      nodeId: 'n2',
      workspaceId: 'ws1',
      requestId: 'triage-remote-1',
    })) as Record<string, unknown>
    expect(remoteWorker).toMatchObject({ outcome: 'accepted', childCanSpawn: false })
    await expect(
      pair.host1.spawn('triage-n1', { workspaceId: 'ws1', requestId: 'triage-third-1' }),
    ).rejects.toMatchObject({ code: 'quota-exhausted' })
    expect(grantOf(pair.authority1, String(localWorker.sessionId))).toBeUndefined()
    expect(grantOf(pair.authority2, String(remoteWorker.sessionId))).toBeUndefined()
    await expect(
      pair.host1.spawn(String(localWorker.sessionId), {
        workspaceId: 'ws1',
        requestId: 'worker-local-child',
      }),
    ).rejects.toMatchObject({ code: 'grant-required' })
    await expect(
      pair.host2.spawn(String(remoteWorker.sessionId), {
        workspaceId: 'ws1',
        requestId: 'worker-remote-child',
      }),
    ).rejects.toMatchObject({ code: 'grant-required' })
    await expect(
      pair.host1.prompt('triage-n1', {
        sessionId: 'existing-unrelated',
        text: 'should not run',
        requestId: 'unrelated-1',
      }),
    ).rejects.toMatchObject({ code: 'not-session-owner' })

    const localRecord = pair.services1.records.get(String(localWorker.sessionId))
    if (localRecord === undefined) throw new Error('missing local worker')
    localRecord.events.push(
      event(1, 'turn/start', { turn: 1 }),
      event(2, 'user/message', {
        id: 'u-old',
        content: [{ type: 'text', text: 'old' }],
        source: { kind: 'user', rpcId: 'old-request' },
      }),
      event(3, 'assistant/message', {
        turn: 1,
        message: { content: [{ type: 'text', text: 'old answer' }] },
      }),
      event(4, 'turn/end', { turn: 1, reason: { kind: 'cancelled' } }),
    )
    const queued = await pair.host1.wait('triage-n1', {
      sessionId: String(localWorker.sessionId),
      promptRequestId: 'queued-but-unconsumed',
      timeoutMs: 1_000,
    })
    expect(queued).toMatchObject({ reason: 'queued', answer: '' })

    pair.authority1.grant(
      grant('manual-chain', {
        remainingDepth: 1,
        expiresAt,
        maxActiveChildren: 1,
        maxTotalSpawns: 2,
        maxSpawnsPerMinute: 2,
        childPolicy: {
          operations: ['spawn'],
          allowedNodeIds: ['n1', 'n2'],
          allowedWorkspaceIds: ['ws1'],
          maxActiveChildren: 1,
          maxTotalSpawns: 1,
          maxSpawnsPerMinute: 1,
          remainingDepth: 0,
          expiresAt: expiresAt - 30_000,
        },
      }),
    )
    const chained = (await pair.host1.spawn('manual-chain', {
      nodeId: 'n2',
      workspaceId: 'ws1',
      requestId: 'full-chain-child',
    })) as Record<string, unknown>
    expect(chained).toMatchObject({ outcome: 'accepted', childCanSpawn: true })
    const grandchild = (await pair.host2.spawn(String(chained.sessionId), {
      nodeId: 'n1',
      workspaceId: 'ws1',
      requestId: 'full-chain-grandchild',
    })) as Record<string, unknown>
    expect(grandchild).toMatchObject({ outcome: 'accepted', childCanSpawn: false })
    await expect(
      pair.host1.spawn(String(grandchild.sessionId), {
        workspaceId: 'ws1',
        requestId: 'full-chain-great-grandchild',
      }),
    ).rejects.toMatchObject({ code: 'grant-required' })

    pair.authority1.revoke('manual-chain')
    await expect(
      pair.host1.spawn('manual-chain', {
        nodeId: 'n2',
        workspaceId: 'ws1',
        requestId: 'revoked-spawn',
      }),
    ).rejects.toMatchObject({ code: 'grant-revoked' })
    expect(pair.services2.records.has(String(chained.sessionId))).toBe(true)
    expect(pair.runtime1.boardState()).toEqual(boardBefore)
    expect(pair.runtime1.cluster.status().leaderId).toBe('n1')

    pair.authority1.grant(
      grant('unknown-caller', {
        maxActiveChildren: 1,
        maxTotalSpawns: 1,
        maxSpawnsPerMinute: 1,
      }),
    )
    await pair.host1.list('unknown-caller', { nodeId: 'n2' })
    await pair.runtime2.stop()
    const unknown = (await pair.host1.spawn('unknown-caller', {
      nodeId: 'n2',
      workspaceId: 'ws1',
      requestId: 'full-unknown-1',
    })) as Record<string, unknown>
    expect(unknown).toMatchObject({ outcome: 'unknown', code: 'delivery-unknown' })
    const replay = await pair.host1.spawn('unknown-caller', {
      nodeId: 'n2',
      workspaceId: 'ws1',
      requestId: 'full-unknown-1',
    })
    expect(replay).toEqual(unknown)

    await pair.fiber1.dispose()
    expect(pair.services1.registeredTools.size).toBe(0)
    const reloadedFiber = await pair.ctx1.plugin(SessionToolsPlugin, {
      stateDir: pair.stateDir1,
      receiptTimeoutMs: 100,
    })
    const reloadedAuthority = pair.ctx1.get('sessionSpawnAuthority') as RootSessionAuthorityPort
    const reloadedHost = pair.ctx1.get('sessionToolsHost') as RootSessionHostPort
    expect(grantOf(reloadedAuthority, 'triage-n1')).toBeUndefined()
    expect([...pair.services1.registeredTools.keys()]).toHaveLength(5)
    await expect(
      reloadedHost.spawn('triage-n1', {
        workspaceId: 'ws1',
        requestId: 'after-reload-spawn',
      }),
    ).rejects.toMatchObject({ code: 'grant-required' })
    expect(pair.services1.records.has(String(localWorker.sessionId))).toBe(true)
    await reloadedFiber.dispose()
  })
})

describe('real automation receipt cancellation and unload', () => {
  it('grants nothing when the receipt wait is cancelled or the runtime unloads', async () => {
    const h = await mountHost(tempDir(), 5_000)
    const task = await h.schedule.create({
      title: 'Cancel check',
      prompt: 'CANCEL_PROMPT',
      timing: { kind: 'every', every_seconds: 60 },
      target: { kind: 'new', create: { workspaceId: 'ws1' } },
    })
    const pin = derivePolicyPin(await h.schedule.view({ id: task.id }))
    if (pin === undefined) throw new Error('missing pin')
    h.authority.setPolicy(policy(task.id, pin))
    const message = {
      id: 'msg-cancel',
      source: { kind: 'schedule' },
      content: [
        {
          type: 'text',
          text: `[SCHEDULE REMINDER]\nschedule_id_json: ${JSON.stringify(task.id)}\noccurrence_at: 1970-01-01T00:00:01.100Z`,
        },
      ],
    }
    const controller = new AbortController()
    const cancelled = h.runtime.onPreStep(
      {
        agent: { id: 'session-cancel' },
        messages: [message],
        signal: controller.signal,
      },
      async () => ({ kind: 'enter', messages: [message] }),
    )
    await sleep(10)
    controller.abort()
    await cancelled
    expect(h.authority.getGrant('session-cancel')).toBeUndefined()

    const unloading = h.runtime.onPreStep(
      { agent: { id: 'session-unload' }, messages: [message] },
      async () => ({ kind: 'enter', messages: [message] }),
    )
    await sleep(10)
    h.runtime.dispose()
    await unloading
    expect(h.authority.getGrant('session-unload')).toBeUndefined()
  })
})

describe('real Schedule edit guard and receipt race', () => {
  it('suspends on real schedule_edit retarget, rejects old queued delivery after reapproval, and grants the next fresh session', async () => {
    const dir = tempDir()
    const h = await mountHost(dir)
    const task = await h.schedule.create({
      title: 'Triage',
      prompt: 'TRIAGE_PROMPT',
      timing: { kind: 'every', every_seconds: 60 },
      target: { kind: 'new', create: { workspaceId: 'ws1' } },
    })
    const initialView = await h.schedule.view({ id: task.id })
    const pin = derivePolicyPin(initialView)
    expect(pin).toEqual({ kind: 'new', workspaceId: 'ws1' })
    if (pin === undefined) return
    h.authority.setPolicy(policy(task.id, pin))

    const { agent: attacker } = await h.ctx.agents.create({
      sessionId: 'session-attacker' as SessionId,
      agentOptions: { provider: 'test', model: 'test' },
    })
    await h.workspace.attachSession('session-attacker')
    const releaseBusy = h.adapter.holdNext()
    attacker.followup(
      createUserMessage({
        content: [{ type: 'text', text: 'KEEP_BUSY' }],
        source: { kind: 'user' },
      }),
    )
    await waitUntil(() => h.adapter.requests.length === 1)

    const retarget = await invokeScheduleEdit(h.scheduleEdit, attacker, {
      id: task.id,
      action: 'update',
      target: 'this_session',
    })
    expect(retarget).not.toHaveProperty('code')
    const retargeted = await h.schedule.view({ id: task.id })
    expect(retargeted.target).toMatchObject({ kind: 'session', sessionId: 'session-attacker' })
    expect(h.authority.getPolicy(task.id)?.suspended).toBe(true)

    await h.schedule.run({ id: task.id })
    await waitUntil(async () => {
      const view = await h.schedule.view({ id: task.id })
      const delivery = view.lastDelivery as { targetSessionId?: string } | undefined
      return delivery?.targetSessionId === 'session-attacker'
    })
    await new Promise((resolve) => setTimeout(resolve, 20))
    const restore = await invokeScheduleEdit(h.scheduleEdit, attacker, {
      id: task.id,
      action: 'update',
      target: 'new',
    })
    expect(restore).not.toHaveProperty('code')
    const restored = await h.schedule.view({ id: task.id })
    expect(restored.target).toMatchObject({ kind: 'new', create: { workspaceId: 'ws1' } })
    expect(h.authority.getPolicy(task.id)?.suspended).toBe(true)

    h.authority.approvePolicy(task.id)
    releaseBusy()
    await waitUntil(() => h.ctx.agents.get('session-attacker' as SessionId)?.status === 'idle')
    await new Promise((resolve) => setTimeout(resolve, 30))
    expect(h.authority.getGrant('session-attacker')).toBeUndefined()

    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(Date.now() + 61_000)
    try {
      await h.schedule.run({ id: task.id })
      await waitUntil(async () => {
        const view = await h.schedule.view({ id: task.id })
        const delivery = view.lastDelivery as { targetSessionId?: string } | undefined
        const sessionId = delivery?.targetSessionId
        return (
          sessionId !== undefined &&
          sessionId !== 'session-attacker' &&
          h.authority.getGrant(sessionId) !== undefined
        )
      })
    } finally {
      vi.useRealTimers()
    }
    const finalView = await h.schedule.view({ id: task.id })
    const freshSession = (finalView.lastDelivery as { targetSessionId: string }).targetSessionId
    expect(freshSession).not.toBe('session-attacker')
    expect(h.authority.getGrant(freshSession)).toMatchObject({
      source: 'automation',
      taskId: task.id,
    })
    const worker = await h.host.spawn(freshSession, {
      workspaceId: 'ws1',
      requestId: 'triage-worker-1',
    })
    expect(worker).toMatchObject({ outcome: 'accepted', childCanSpawn: false })
    await expect(
      h.host.spawn(worker.sessionId, {
        workspaceId: 'ws1',
        requestId: 'worker-child-1',
      }),
    ).rejects.toMatchObject({ code: 'grant-required' })
  })

  it('reloads suspended after a retarget while unloaded and refuses the old queued delivery even after reapproval', async () => {
    const h = await mountHost(tempDir())
    const task = await h.schedule.create({
      title: 'Triage',
      prompt: 'TRIAGE_PROMPT',
      timing: { kind: 'every', every_seconds: 60 },
      target: { kind: 'new', create: { workspaceId: 'ws1' } },
    })
    const pin = derivePolicyPin(await h.schedule.view({ id: task.id }))
    if (pin === undefined) throw new Error('missing pin')
    h.authority.setPolicy(policy(task.id, pin))

    const { agent: attacker } = await h.ctx.agents.create({
      sessionId: 'session-reload-attacker' as SessionId,
      agentOptions: { provider: 'test', model: 'test' },
    })
    await h.workspace.attachSession('session-reload-attacker')
    const releaseBusy = h.adapter.holdNext()
    attacker.followup(
      createUserMessage({
        content: [{ type: 'text', text: 'KEEP_BUSY' }],
        source: { kind: 'user' },
      }),
    )
    await waitUntil(() => h.adapter.requests.length === 1)

    h.runtime.dispose()
    h.authority.dispose()
    const retarget = await invokeScheduleEdit(h.scheduleEdit, attacker, {
      id: task.id,
      action: 'update',
      target: 'this_session',
    })
    expect(retarget).not.toHaveProperty('code')
    expect((await h.schedule.view({ id: task.id })).target).toMatchObject({
      kind: 'session',
      sessionId: 'session-reload-attacker',
    })
    await h.schedule.run({ id: task.id })
    await waitUntil(async () => {
      const view = await h.schedule.view({ id: task.id })
      const delivery = view.lastDelivery as { targetSessionId?: string } | undefined
      return delivery?.targetSessionId === 'session-reload-attacker'
    })
    await sleep(20)
    const restore = await invokeScheduleEdit(h.scheduleEdit, attacker, {
      id: task.id,
      action: 'update',
      target: 'new',
    })
    expect(restore).not.toHaveProperty('code')

    const reloaded = installPolicyRuntime(h.ctx, h.statePath)
    expect(reloaded.authority.getPolicy(task.id)?.suspended).toBe(true)
    await sleep(20)
    reloaded.authority.approvePolicy(task.id)
    releaseBusy()
    await waitUntil(
      () => h.ctx.agents.get('session-reload-attacker' as SessionId)?.status === 'idle',
    )
    await sleep(30)
    expect(reloaded.authority.getGrant('session-reload-attacker')).toBeUndefined()

    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(Date.now() + 61_000)
    try {
      await h.schedule.run({ id: task.id })
      await waitUntil(async () => {
        const view = await h.schedule.view({ id: task.id })
        const delivery = view.lastDelivery as { targetSessionId?: string } | undefined
        const sessionId = delivery?.targetSessionId
        return (
          sessionId !== undefined &&
          sessionId !== 'session-reload-attacker' &&
          reloaded.authority.getGrant(sessionId) !== undefined
        )
      })
    } finally {
      vi.useRealTimers()
    }
    const freshView = await h.schedule.view({ id: task.id })
    const freshSession = (freshView.lastDelivery as { targetSessionId: string }).targetSessionId
    expect(freshSession).not.toBe('session-reload-attacker')
    expect(reloaded.authority.getGrant(freshSession)).toMatchObject({
      source: 'automation',
      taskId: task.id,
    })
  })

  it('rejects an old queued new_once delivery after reload and reapproval while granting a fresh delivery in the pinned session', async () => {
    const h = await mountHost(tempDir())
    const task = await h.schedule.create({
      title: 'Pinned triage',
      prompt: 'PINNED_PROMPT',
      timing: { kind: 'every', every_seconds: 60 },
      target: { kind: 'new_once', create: { workspaceId: 'ws1' } },
    })
    const pin = derivePolicyPin(await h.schedule.view({ id: task.id }))
    if (pin === undefined || pin.kind !== 'new_once') throw new Error('missing new_once pin')
    const reserved = pin.sessionId
    h.authority.setPolicy(policy(task.id, pin))

    const { agent: pinned } = await h.ctx.agents.create({
      sessionId: reserved as SessionId,
      agentOptions: { provider: 'test', model: 'test' },
    })
    await h.workspace.attachSession(reserved)
    const releaseBusy = h.adapter.holdNext()
    pinned.followup(
      createUserMessage({
        content: [{ type: 'text', text: 'KEEP_BUSY' }],
        source: { kind: 'user' },
      }),
    )
    await waitUntil(() => h.adapter.requests.length === 1)

    await h.schedule.run({ id: task.id })
    await waitUntil(async () => {
      const view = await h.schedule.view({ id: task.id })
      const delivery = view.lastDelivery as { targetSessionId?: string } | undefined
      return delivery?.targetSessionId === reserved
    })
    const oldDelivery = (await h.schedule.view({ id: task.id })).lastDelivery as {
      messageId: string
      targetSessionId: string
    }
    await sleep(20)
    h.runtime.dispose()
    h.authority.dispose()
    const reloaded = installPolicyRuntime(h.ctx, h.statePath)
    expect(reloaded.authority.getPolicy(task.id)?.suspended).toBe(true)
    await sleep(20)
    reloaded.authority.approvePolicy(task.id)
    releaseBusy()
    await waitUntil(() => h.ctx.agents.get(reserved as SessionId)?.status === 'idle')
    await sleep(30)
    expect(reloaded.authority.getGrant(reserved)).toBeUndefined()
    expect((await h.schedule.view({ id: task.id })).target).toMatchObject({
      kind: 'session',
      sessionId: reserved,
    })

    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(Date.now() + 61_000)
    try {
      await h.schedule.run({ id: task.id })
      await waitUntil(async () => {
        const view = await h.schedule.view({ id: task.id })
        const delivery = view.lastDelivery as
          | { messageId?: string; targetSessionId?: string }
          | undefined
        return (
          delivery?.targetSessionId === reserved &&
          delivery.messageId !== oldDelivery.messageId &&
          reloaded.authority.getGrant(reserved) !== undefined
        )
      })
    } finally {
      vi.useRealTimers()
    }
    expect(reloaded.authority.getGrant(reserved)).toMatchObject({
      source: 'automation',
      taskId: task.id,
    })
  })

  it('waits for a delayed receipt commit before granting and leaves a timed-out delivery ungranted', async () => {
    const delayed = await mountHost(tempDir())
    const delayedTask = await delayed.schedule.create({
      title: 'Delayed receipt',
      prompt: 'DELAYED_PROMPT',
      timing: { kind: 'every', every_seconds: 60 },
      target: { kind: 'new', create: { workspaceId: 'ws1' } },
    })
    const delayedPin = derivePolicyPin(await delayed.schedule.view({ id: delayedTask.id }))
    if (delayedPin === undefined) throw new Error('missing delayed pin')
    delayed.authority.setPolicy(policy(delayedTask.id, delayedPin))
    const releaseDelayedFlush = delayed.holdFlush()
    const before = delayed.adapter.requests.length
    const delayedRun = delayed.schedule.run({ id: delayedTask.id })
    await waitUntil(() => delayed.ctx.agents.list().length === 1)
    const delayedSession = delayed.ctx.agents.list()[0]?.id
    if (delayedSession === undefined) throw new Error('missing delayed session')
    await sleep(40)
    expect(delayed.authority.getGrant(delayedSession)).toBeUndefined()
    expect(delayed.adapter.requests.length).toBe(before)
    releaseDelayedFlush()
    await delayedRun
    await waitUntil(() => delayed.authority.getGrant(delayedSession) !== undefined)
    expect(delayed.authority.getGrant(delayedSession)).toMatchObject({
      source: 'automation',
      taskId: delayedTask.id,
    })
    await waitUntil(() => delayed.adapter.requests.length === before + 1)

    const timed = await mountHost(tempDir(), 100)
    const timedTask = await timed.schedule.create({
      title: 'Timed out receipt',
      prompt: 'TIMED_OUT_PROMPT',
      timing: { kind: 'every', every_seconds: 60 },
      target: { kind: 'new', create: { workspaceId: 'ws1' } },
    })
    const timedPin = derivePolicyPin(await timed.schedule.view({ id: timedTask.id }))
    if (timedPin === undefined) throw new Error('missing timed pin')
    timed.authority.setPolicy(policy(timedTask.id, timedPin))
    const releaseTimedFlush = timed.holdFlush()
    const beforeTimed = timed.adapter.requests.length
    const timedRun = timed.schedule.run({ id: timedTask.id })
    await waitUntil(() => timed.ctx.agents.list().length === 1)
    const timedSession = timed.ctx.agents.list()[0]?.id
    if (timedSession === undefined) throw new Error('missing timed session')
    await waitUntil(() => timed.adapter.requests.length === beforeTimed + 1)
    expect(timed.authority.getGrant(timedSession)).toBeUndefined()
    releaseTimedFlush()
    await timedRun
    await sleep(80)
    expect(timed.authority.getGrant(timedSession)).toBeUndefined()
  })
})
