import { generateKeyPairSync, randomBytes, sign as signBytes, verify } from 'node:crypto'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { createUserMessage, type StreamChunk } from '@deepseek-ai/dsh-llm'
import type { SessionId } from '@deepseek-ai/dsh-session'
import { defineTool } from '@deepseek-ai/dsh-tools'
import {
  canonicalOwnerProofMessage,
  InteractionAuthority,
  NodeAdapter,
  NodeEventQueue,
  type OwnerDeviceRegistration,
  type OwnerProof,
  type OwnerProofVerifier,
} from '@dsh-studio/mesh-core'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { derivePolicyPin } from '../../../plugin-session-tools/src/host/automation-policy.js'
import * as SessionToolsPlugin from '../../../plugin-session-tools/src/host/index.js'
import { ROUTES } from '../../src/host/api.js'
import { LOCAL_OWNER_UI } from '../../src/host/cluster.js'
import * as RemoteAgentsPlugin from '../../src/host/index.js'
import { leadBindProofBinding } from '../../src/host/lead.js'
import type {
  RootSessionAuthorityPort,
  RootSessionHostPort,
} from '../../src/host/root-session-transport.js'
import {
  createRemoteAgentsHost,
  type RemoteAgentsHostOptions,
  type RemoteAgentsHostRuntime,
} from '../../src/host/runtime.js'
import { WorkerSupervisor } from '../../src/host/worker.js'
import {
  cleanupScheduleHarness,
  installPolicyRuntime,
  invokeScheduleEdit,
  mountDshBase,
  mountHost,
  policy,
  type SessionsSnapshot,
  type StorageSnapshot,
  sleep,
} from './schedule-integration-harness.js'

const RP_ID = 'dsh.local'
const ORIGIN = 'https://dsh.local'
const CLUSTER_ID = 'root-session-cluster'
const tempDirs: string[] = []
const contexts: Context[] = []
const runtimes: RemoteAgentsHostRuntime[] = []

interface RegisteredRoute {
  readonly path: string
  fetch(request: Request): Promise<Response>
}

interface ToolDefinitionLike {
  execute(
    args: unknown,
    exec: { readonly agent?: unknown; readonly signal?: AbortSignal },
  ): Promise<unknown>
}

function toolCallChunks(callId: string, name: string, args: unknown): StreamChunk[] {
  const argumentsJson = JSON.stringify(args)
  return [
    { type: 'block-start', index: 0, blockType: 'tool-call' },
    {
      type: 'tool-call-delta',
      index: 0,
      id: callId as never,
      name,
      argumentsDelta: argumentsJson,
    },
    {
      type: 'block-end',
      index: 0,
      block: { type: 'tool-call', id: callId as never, name, arguments: argumentsJson },
    },
    { type: 'usage', usage: { inputTokens: 1, outputTokens: 1 } },
    { type: 'finish', reason: { kind: 'tool-calls' } },
  ]
}

function registerHoldTool(ctx: Context): {
  readonly started: Promise<void>
  readonly release: () => void
} {
  let markStarted: () => void = () => undefined
  let release: () => void = () => undefined
  const started = new Promise<void>((resolve) => {
    markStarted = resolve
  })
  const released = new Promise<void>((resolve) => {
    release = resolve
  })
  const tools = ctx.get('tools') as {
    register(definition: unknown): unknown
  }
  tools.register(
    defineTool({
      name: 'test_hold',
      description: 'Hold this model tool call until the lifecycle test releases it.',
      parameters: {},
      output: {
        schema: {
          type: 'object',
          properties: { released: { type: 'boolean' } },
          additionalProperties: false,
        },
        render: () => [{ type: 'text' as const, text: 'released' }],
      },
      async execute(_args, exec) {
        markStarted()
        await Promise.race([
          released,
          new Promise<void>((resolve) => {
            if (exec.signal.aborted) resolve()
            else exec.signal.addEventListener('abort', () => resolve(), { once: true })
          }),
        ])
        return { released: true }
      },
    }),
  )
  return { started, release }
}

interface RealPluginHost {
  readonly ctx: Context
  readonly adapter: Awaited<ReturnType<typeof mountDshBase>>['adapter']
  readonly workspace: Awaited<ReturnType<typeof mountDshBase>>['workspace']
  readonly schedule: Awaited<ReturnType<typeof mountDshBase>>['schedule']
  readonly scheduleEdit: Awaited<ReturnType<typeof mountDshBase>>['scheduleEdit']
  readonly routes: Map<string, RegisteredRoute>
  readonly sessionFiber: { dispose(): Promise<void> }
  readonly remoteFiber: { dispose(): Promise<void> }
  readonly sessionToolsDir: string
  readonly remoteStateDir: string
  readonly nodeId: string
  readonly options: RealPluginHostOptions
}

type AuthorityTestPort = RootSessionAuthorityPort & {
  getGrant(sessionId: string): unknown
  getPolicy(taskId: string): { readonly suspended?: boolean } | undefined
  lineageChildren(sessionId: string): readonly {
    readonly sessionId: string
    readonly nodeId: string
  }[]
}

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

function ownerIdentity(): {
  readonly registration: OwnerDeviceRegistration
  readonly sign: (message: string) => string
} {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519')
  return {
    registration: {
      credentialId: 'owner-1',
      publicKey: publicKey.export({ type: 'spki', format: 'pem' }).toString(),
      rpId: RP_ID,
      origin: ORIGIN,
      userVerified: true,
      label: 'owner-1',
    },
    sign: (message) =>
      signBytes(null, Buffer.from(message, 'utf8'), privateKey).toString('base64url'),
  }
}

function leadProof(
  owner: ReturnType<typeof ownerIdentity>,
  sessionId: string,
  lease: { readonly term: number; readonly epoch: number | null },
  proofId: string,
): OwnerProof {
  if (lease.epoch === null) throw new Error('missing leader lease epoch')
  const binding = leadBindProofBinding(CLUSTER_ID, {
    nodeId: 'n1',
    sessionId,
    term: lease.term,
    epoch: lease.epoch,
  })
  const unsigned: OwnerProof = {
    version: 1,
    proofId,
    nonce: `nonce-${proofId}`,
    credentialId: 'owner-1',
    ...binding,
    issuedAt: Date.now() - 1_000,
    expiresAt: Date.now() + 60_000,
    userVerified: true,
    signature: '',
  }
  return { ...unsigned, signature: owner.sign(canonicalOwnerProofMessage(unsigned)) }
}

function storedOwnerRegistration(origin: string, rpId: string): OwnerDeviceRegistration {
  const { publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' })
  const jwk = publicKey.export({ format: 'jwk' })
  return {
    credentialId: 'owner-1',
    publicKey: JSON.stringify({ version: 1, algorithm: -7, jwk }),
    rpId,
    origin,
    userVerified: true,
    label: 'owner-1',
  }
}

async function callRoute(
  host: RealPluginHost,
  path: string,
  options: {
    readonly method?: 'GET' | 'POST'
    readonly body?: Record<string, unknown>
    readonly query?: Record<string, string>
  } = {},
): Promise<{ readonly status: number; readonly json: Record<string, unknown> }> {
  const route = host.routes.get(path)
  if (route === undefined) throw new Error(`route is not registered: ${path}`)
  const url = new URL(path, 'http://localhost')
  for (const [key, value] of Object.entries(options.query ?? {})) {
    url.searchParams.set(key, value)
  }
  const response = await route.fetch(
    new Request(url, {
      method: options.method ?? 'GET',
      ...(options.body === undefined
        ? {}
        : {
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(options.body),
          }),
    }),
  )
  return { status: response.status, json: (await response.json()) as Record<string, unknown> }
}

interface RealPluginHostOptions {
  readonly root: string
  readonly nodeId: string
  readonly role: 'voter' | 'worker'
  readonly port: number
  readonly peerId: string
  readonly peerPort: number
  readonly pskPath: string
  readonly ownerOrigin: string
  readonly hasOwnerUi: boolean
  readonly profileId: string
  readonly instanceId: string
  readonly stateDir: string
  readonly storageSnapshot?: StorageSnapshot
  readonly sessionsSnapshot?: SessionsSnapshot
}

async function attachRealPlugins(
  base: Pick<RealPluginHost, 'ctx' | 'adapter' | 'workspace' | 'schedule' | 'scheduleEdit'>,
  options: RealPluginHostOptions,
): Promise<RealPluginHost> {
  const existing = base.ctx.get('connection') as
    | { readonly routes?: Map<string, RegisteredRoute> }
    | undefined
  let routes: Map<string, RegisteredRoute>
  if (existing?.routes !== undefined) {
    routes = existing.routes
    routes.clear()
  } else {
    routes = new Map()
    base.ctx.provide('connection', {
      routes,
      fetch: {
        register(route: RegisteredRoute) {
          routes.set(route.path, route)
          return () => routes.delete(route.path)
        },
      },
    })
  }
  const workspacePath = join(options.root, 'workspace')
  mkdirSync(workspacePath, { recursive: true })
  const sessionToolsDir = join(options.root, `session-tools-${options.nodeId}`)
  const remoteStateDir = join(options.root, `remote-${options.nodeId}`)
  const sessionFiber = await base.ctx.plugin(SessionToolsPlugin, {
    stateDir: sessionToolsDir,
    receiptTimeoutMs: 100,
    profileId: options.profileId,
    instanceId: options.instanceId,
  })
  const remoteFiber = await base.ctx.plugin(RemoteAgentsPlugin, {
    stateDir: remoteStateDir,
    rpId: 'localhost',
    origin: options.ownerOrigin,
    hasOwnerUi: options.hasOwnerUi,
    role: options.role,
    nodeId: options.nodeId,
    clusterId: CLUSTER_ID,
    profileId: options.profileId,
    instanceId: options.instanceId,
    voters: ['n1'],
    workers: ['n2'],
    workspaces: [{ id: 'ws1', title: 'Work', path: workspacePath }],
    network: {
      host: '127.0.0.1',
      port: options.port,
      psk: { keyPath: options.pskPath },
      peers: [{ id: options.peerId, host: '127.0.0.1', port: options.peerPort }],
      requestTimeoutMs: 2500,
    },
    peerCheckIntervalMs: 50,
  })
  const tools = base.ctx.get('tools') as {
    get(name: string): unknown
  }
  await waitUntil(() =>
    [
      'root_sessions_list',
      'root_sessions_spawn',
      'root_sessions_prompt',
      'root_sessions_wait',
      'root_sessions_stop',
      'remote_agents_create_task',
      'remote_agents_status',
    ].every((name) => tools.get(name) !== undefined),
  )
  return {
    ctx: base.ctx,
    adapter: base.adapter,
    workspace: base.workspace,
    schedule: base.schedule,
    scheduleEdit: base.scheduleEdit,
    routes,
    sessionFiber,
    remoteFiber,
    sessionToolsDir,
    remoteStateDir,
    nodeId: options.nodeId,
    options,
  }
}

async function mountRealPluginHost(options: RealPluginHostOptions): Promise<RealPluginHost> {
  const base = await mountDshBase(options.stateDir, {
    ...(options.storageSnapshot === undefined ? {} : { storageSnapshot: options.storageSnapshot }),
    ...(options.sessionsSnapshot === undefined
      ? {}
      : { sessionsSnapshot: options.sessionsSnapshot }),
  })
  return await attachRealPlugins(base, options)
}

async function disposeRealHost(host: RealPluginHost): Promise<void> {
  await host.ctx.fiber.dispose()
  await waitUntil(async () => {
    try {
      const state = await callRoute(host, ROUTES.state)
      const cluster = state.json.cluster as Record<string, unknown> | undefined
      const owner = state.json.owner as Record<string, unknown> | undefined
      return (
        state.status !== 200 ||
        (cluster?.state === 'disabled' &&
          (owner?.state === 'stopped' || owner?.state === 'unavailable'))
      )
    } catch {
      return true
    }
  })
  await sleep(20)
}

async function restartRealHosts(
  host1: RealPluginHost,
  host2: RealPluginHost,
): Promise<readonly [RealPluginHost, RealPluginHost]> {
  await disposeRealHost(host1)
  await disposeRealHost(host2)
  const first = await mountRealPluginHost(host1.options)
  const second = await mountRealPluginHost(host2.options)
  await waitUntil(async () => {
    const [state1, state2] = await Promise.all([
      callRoute(first, ROUTES.state),
      callRoute(second, ROUTES.state),
    ])
    const cluster1 = state1.json.cluster as Record<string, unknown>
    const cluster2 = state2.json.cluster as Record<string, unknown>
    return (
      cluster1?.activeLeader === true && cluster1?.leaderId === 'n1' && cluster2?.leaderId === 'n1'
    )
  })
  return [first, second]
}

async function startRealPluginPair() {
  const root = tempDir()
  const pskPath = join(root, 'psk.bin')
  writeFileSync(pskPath, randomBytes(32))
  const [port1, port2, ownerPort] = await Promise.all([freeTcpPort(), freeTcpPort(), freeTcpPort()])
  const ownerOrigin = `http://localhost:${String(ownerPort)}`
  const storageSnapshot1: StorageSnapshot = { units: {} }
  const sessionsSnapshot1: SessionsSnapshot = { sessions: {}, workspaces: {} }
  const storageSnapshot2: StorageSnapshot = { units: {} }
  const sessionsSnapshot2: SessionsSnapshot = { sessions: {}, workspaces: {} }
  const host1 = await mountRealPluginHost({
    root,
    nodeId: 'n1',
    role: 'voter',
    port: port1,
    peerId: 'n2',
    peerPort: port2,
    pskPath,
    ownerOrigin,
    hasOwnerUi: true,
    profileId: 'profile-1',
    instanceId: 'instance-1',
    stateDir: join(root, 'dsh-n1'),
    storageSnapshot: storageSnapshot1,
    sessionsSnapshot: sessionsSnapshot1,
  })
  const host2 = await mountRealPluginHost({
    root,
    nodeId: 'n2',
    role: 'worker',
    port: port2,
    peerId: 'n1',
    peerPort: port1,
    pskPath,
    ownerOrigin,
    hasOwnerUi: false,
    profileId: 'profile-2',
    instanceId: 'instance-2',
    stateDir: join(root, 'dsh-n2'),
    storageSnapshot: storageSnapshot2,
    sessionsSnapshot: sessionsSnapshot2,
  })
  const owner = storedOwnerRegistration(ownerOrigin, 'localhost')
  const configured1 = await callRoute(host1, ROUTES.admin, {
    method: 'POST',
    body: {
      action: 'configure',
      bootstrapOwner: { registration: owner, localConfirmation: true },
    },
  })
  expect(configured1).toMatchObject({ status: 200, json: { ok: true } })
  const configured2 = await callRoute(host2, ROUTES.admin, {
    method: 'POST',
    body: { action: 'configure' },
  })
  expect(configured2).toMatchObject({ status: 200, json: { ok: true } })
  await waitUntil(async () => {
    const [state1, state2] = await Promise.all([
      callRoute(host1, ROUTES.state),
      callRoute(host2, ROUTES.state),
    ])
    const cluster1 = state1.json.cluster as Record<string, unknown>
    const cluster2 = state2.json.cluster as Record<string, unknown>
    const admin1 = state1.json.admin as { owners?: unknown[] } | undefined
    const admin2 = state2.json.admin as { owners?: unknown[] } | undefined
    return (
      cluster1?.activeLeader === true &&
      cluster1?.leaderId === 'n1' &&
      cluster2?.leaderId === 'n1' &&
      (admin1?.owners?.length ?? 0) > 0 &&
      (admin2?.owners?.length ?? 0) > 0
    )
  })
  return { root, host1, host2, owner }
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
  const registeredTools = new Map<
    string,
    {
      readonly name: string
      execute?(args: unknown, exec: unknown): Promise<unknown>
    }
  >()
  const tools = {
    register(definition: {
      readonly name: string
      execute?(args: unknown, exec: unknown): Promise<unknown>
    }) {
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
  services: Pick<NodeServices, 'controller' | 'sessions' | 'workspace'>,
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
    readonly voters?: readonly string[]
    readonly localWorkerInfo?: RemoteAgentsHostOptions['localWorkerInfo']
    readonly workerFactory?: RemoteAgentsHostOptions['workerFactory']
    readonly sessionUiServices?: RemoteAgentsHostOptions['sessionUiServices']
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
    voters: [...(options.voters ?? ['n1'])],
    initialWorkers: [...options.initialWorkers],
    ...(options.localWorkerInfo === undefined ? {} : { localWorkerInfo: options.localWorkerInfo }),
    ...(options.workerFactory === undefined ? {} : { workerFactory: options.workerFactory }),
    ...(options.sessionUiServices === undefined
      ? {}
      : { sessionUiServices: options.sessionUiServices }),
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
  const owner = ownerIdentity()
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
    owner,
  }
}

async function startRealBasePair() {
  const root = tempDir()
  const pskPath = join(root, 'psk.bin')
  writeFileSync(pskPath, randomBytes(32))
  const [port1, port2] = await Promise.all([freeTcpPort(), freeTcpPort()])
  const base1 = await mountDshBase(join(root, 'dsh-n1'))
  const base2 = await mountDshBase(join(root, 'dsh-n2'))
  const ctx1 = base1.ctx
  const ctx2 = base2.ctx
  await ctx1.plugin(SessionToolsPlugin, {
    stateDir: join(root, 'session-tools-n1'),
    receiptTimeoutMs: 100,
    profileId: 'profile-1',
    instanceId: 'instance-1',
  })
  await ctx2.plugin(SessionToolsPlugin, {
    stateDir: join(root, 'session-tools-n2'),
    receiptTimeoutMs: 100,
    profileId: 'profile-2',
    instanceId: 'instance-2',
  })
  const serviceView = (ctx: Context) => ({
    get controller() {
      return ctx.get('sessionController') as never
    },
    get sessions() {
      return ctx.get('sessions') as never
    },
    get workspace() {
      return ctx.get('workspaceRegistry') as never
    },
  })
  const workerDir = join(root, 'worker-n2')
  mkdirSync(workerDir, { recursive: true })
  const workspacePath = join(root, 'workspace')
  mkdirSync(workspacePath, { recursive: true })
  const runtime1 = runtimeFor(ctx1, serviceView(ctx1), {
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
  const runtime2 = runtimeFor(ctx2, serviceView(ctx2), {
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
    localWorkerInfo: {
      os: 'test-os',
      labels: [],
      workspaces: ['ws1'],
      presets: ['standard'],
      resources: [],
    },
    workerFactory: (context: { readonly nodeId: string }) => {
      const sessionQuery = ctx2.get('sessionQuery')
      const adapter = new NodeAdapter({
        nodeId: context.nodeId,
        label: context.nodeId,
        statePath: join(workerDir, 'adapter.json'),
        controller: ctx2.get('sessionController') as never,
        sessions: ctx2.get('sessions') as never,
        ...(sessionQuery === undefined ? {} : { sessionQuery: sessionQuery as never }),
        workspaceRegistry: ctx2.get('workspaceRegistry') as never,
        workspaces: [{ id: 'ws1', title: 'Work', path: workspacePath }],
        allowedWorkspaceRoots: [workspacePath],
        capacity: { maxConcurrentRuns: 2 },
      })
      return new WorkerSupervisor({
        nodeId: context.nodeId,
        statePath: join(workerDir, 'supervisor.json'),
        adapter,
        events: new NodeEventQueue({
          statePath: join(workerDir, 'events.json'),
          maxEntries: 64,
          maxBytes: 1_000_000,
          reserveBytesPerEvent: 4096,
        }),
        interactions: new InteractionAuthority({
          nodeId: context.nodeId,
          statePath: join(workerDir, 'interactions.json'),
        }),
        workspaces: [{ id: 'ws1', title: 'Work', path: workspacePath }],
        allowedWorkspaceRoots: [workspacePath],
        maxConcurrentRuns: 2,
        defaultTimeBudgetMs: 60_000,
        defaultCostBudget: 100_000,
      })
    },
  })
  ctx1.provide('remoteRootSessionTransport', runtime1.remoteRootSessionTransport)
  ctx2.provide('remoteRootSessionTransport', runtime2.remoteRootSessionTransport)
  await runtime1.start()
  await runtime2.start()
  const owner = ownerIdentity()
  await runtime1.cluster.configureCluster(LOCAL_OWNER_UI, {
    bootstrapOwner: { registration: owner.registration, localConfirmation: true },
  })
  await runtime2.cluster.configureCluster(LOCAL_OWNER_UI, {})
  await waitUntil(
    () =>
      runtime1.cluster.status().activeLeader &&
      runtime2.cluster.status().leaderId === 'n1' &&
      runtime2.cluster.status().ownerConfigured &&
      runtime1.cluster.isNodeTrusted('n2') &&
      runtime2.cluster.isNodeTrusted('n1'),
  )
  return { ctx1, ctx2, runtime1, runtime2, owner }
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
  it('loads both real plugin entries and runs remote sessions, native routes, and board refusal', async () => {
    const pair = await startRealPluginPair()
    const authority1 = pair.host1.ctx.get('sessionSpawnAuthority') as RootSessionAuthorityPort
    const host1 = pair.host1.ctx.get('sessionToolsHost') as RootSessionHostPort
    authority1.grant(grant('caller-real-plugin'))
    const listed = await host1.list('caller-real-plugin', { nodeId: 'n2' })
    expect(listed).toMatchObject({
      remote: {
        available: true,
        targets: [
          {
            nodeId: 'n2',
            workspaces: [{ id: 'ws1', title: 'Work' }],
          },
        ],
      },
    })
    const spawned = (await host1.spawn('caller-real-plugin', {
      nodeId: 'n2',
      workspaceId: 'ws1',
      requestId: 'real-plugin-spawn-1',
    })) as Record<string, unknown>
    expect(spawned).toMatchObject({ outcome: 'accepted' })
    const sessionId = String(spawned.sessionId)
    expect(pair.host2.ctx.agents.get(sessionId as SessionId)).toBeDefined()
    expect(
      (
        await host1.prompt('caller-real-plugin', {
          nodeId: 'n2',
          sessionId,
          text: 'hello across real plugin entries',
          requestId: 'real-plugin-prompt-1',
        })
      ).outcome,
    ).toBe('accepted')
    expect(
      await host1.wait('caller-real-plugin', {
        nodeId: 'n2',
        sessionId,
        promptRequestId: 'real-plugin-prompt-1',
        timeoutMs: 2_000,
      }),
    ).toMatchObject({ reason: 'completed', answer: 'OK' })
    expect(
      (
        await host1.stop('caller-real-plugin', {
          nodeId: 'n2',
          sessionId,
          requestId: 'real-plugin-stop-1',
        })
      ).outcome,
    ).toBe('accepted')

    const catalog = await callRoute(pair.host1, ROUTES.catalog)
    expect(catalog.status).toBe(200)
    expect(catalog.json).toMatchObject({
      ok: true,
      configured: true,
      peers: [
        {
          nodeId: 'n2',
          reachable: true,
          catalog: { sessions: expect.arrayContaining([expect.objectContaining({ sessionId })]) },
        },
      ],
    })
    const opened = await callRoute(pair.host1, ROUTES.session, {
      query: { node: 'n2', sessionId },
    })
    expect(opened).toMatchObject({
      status: 200,
      json: { ok: true, nodeId: 'n2', result: { sessionId } },
    })
    const streamed = await callRoute(pair.host1, ROUTES.stream, {
      query: { node: 'n2', sessionId },
    })
    expect(streamed).toMatchObject({
      status: 200,
      json: { ok: true, nodeId: 'n2', result: { sessionId } },
    })
    pair.host2.ctx.provide('worktreeUi', {
      async *follow() {
        yield { directory: '/remote/work', worktree: { created: null } }
      },
      async revisit() {
        return { directory: '/remote/work', worktree: { created: { branch: 'restored' } } }
      },
    })
    pair.host2.ctx.provide('forgePanel', {
      async *follow() {
        yield { directory: '/remote/work', checkout: { state: 'ready' } }
      },
    })
    const ui = await callRoute(pair.host1, ROUTES.sessionUi, {
      query: { node: 'n2', sessionId, kind: 'worktree' },
    })
    expect(ui).toMatchObject({
      status: 200,
      json: {
        ok: true,
        nodeId: 'n2',
        snapshot: {
          available: true,
          state: { directory: '/remote/work', worktree: { created: null } },
        },
      },
    })
    const revisitedUi = await callRoute(pair.host1, ROUTES.sessionUi, {
      query: { node: 'n2', sessionId, kind: 'worktree', revisit: '1' },
    })
    expect(revisitedUi).toMatchObject({
      status: 200,
      json: {
        ok: true,
        nodeId: 'n2',
        snapshot: {
          available: true,
          state: { worktree: { created: { branch: 'restored' } } },
        },
      },
    })
    const forgeUi = await callRoute(pair.host1, ROUTES.sessionUi, {
      query: { node: 'n2', sessionId, kind: 'forge' },
    })
    expect(forgeUi).toMatchObject({
      status: 200,
      json: {
        ok: true,
        nodeId: 'n2',
        snapshot: { available: true, state: { checkout: { state: 'ready' } } },
      },
    })
    const relations = await callRoute(pair.host1, ROUTES.relations, {
      query: { sessionId },
    })
    expect(relations).toMatchObject({ status: 200, json: { ok: true } })

    const { agent: leadAgent } = await pair.host1.ctx.agents.create({
      sessionId: 'unbound-lead-session' as SessionId,
      agentOptions: { provider: 'test', model: 'test' },
    })
    const tools = pair.host1.ctx.get('tools') as {
      get(name: string): ToolDefinitionLike | undefined
    }
    const createTask = tools.get('remote_agents_create_task')
    if (createTask === undefined) throw new Error('missing remote agents tool')
    await expect(
      createTask.execute(
        { taskId: 'refused-task', title: 'Refused', commandId: 'refused-create' },
        { agent: leadAgent, signal: new AbortController().signal },
      ),
    ).rejects.toMatchObject({ code: 'lead-not-bound' })
  })

  it('binds a real lead, creates and starts a board task, and runs a helper through the live worker', async () => {
    const pair = await startRealBasePair()
    await waitUntil(async () => {
      const listed = await pair.runtime1.workers.list()
      return listed.some((worker) => worker.nodeId === 'n2' && worker.online === true)
    })
    const lease = pair.runtime1.lead.leaseStatus()
    expect(lease).toMatchObject({ active: true, quorum: true })
    const bound = await pair.runtime1.lead.bindLead(LOCAL_OWNER_UI, {
      sessionId: 'lead-session-1',
      proof: leadProof(pair.owner, 'lead-session-1', lease, 'bind-real-board'),
    })
    expect(bound.binding).toMatchObject({
      nodeId: 'n1',
      sessionId: 'lead-session-1',
      active: true,
    })
    const toolService = pair.ctx1.get('tools') as {
      get(name: string): ToolDefinitionLike | undefined
    }
    pair.runtime1.registerTools(toolService as never)
    expect(toolService.get('root_sessions_list')).toBeDefined()
    expect(toolService.get('remote_agents_create_task')).toBeDefined()
    const { agent: leadAgent } = await pair.ctx1.agents.create({
      sessionId: 'lead-session-1' as SessionId,
      agentOptions: { provider: 'test', model: 'test' },
    })
    const exec = {
      agent: leadAgent,
      signal: new AbortController().signal,
    }
    const createTool = toolService.get('remote_agents_create_task')
    const assignTool = toolService.get('remote_agents_assign_task')
    const statusTool = toolService.get('remote_agents_status')
    if (
      createTool?.execute === undefined ||
      assignTool?.execute === undefined ||
      statusTool?.execute === undefined
    ) {
      throw new Error('missing orchestration tools')
    }
    const created = (await createTool.execute(
      { taskId: 'board-task-1', title: 'Board task', commandId: 'create-board-1' },
      exec,
    )) as Record<string, unknown>
    expect(created).toMatchObject({
      ok: true,
      taskId: 'board-task-1',
      task: { id: 'board-task-1', title: 'Board task' },
    })
    expect(pair.runtime1.boardState().tasks['board-task-1']).toBeDefined()
    const started = (await assignTool.execute(
      {
        taskId: 'board-task-1',
        workerId: 'n2',
        workspaceId: 'ws1',
        prompt: 'run the helper work',
        attemptId: 'attempt-board-1',
        commandId: 'assign-board-1',
      },
      exec,
    )) as Record<string, unknown>
    expect(started).toMatchObject({
      ok: true,
      started: true,
      workerId: 'n2',
      attemptId: 'attempt-board-1',
    })
    const helperSessionId = String(started.helperSessionId)
    expect(helperSessionId).not.toBe('')
    await waitUntil(() => pair.ctx2.agents.get(helperSessionId as SessionId)?.status === 'idle')
    const helperAgent = pair.ctx2.agents.get(helperSessionId as SessionId)
    expect(helperAgent).toBeDefined()
    const events = helperAgent?.session.snapshotEvents() ?? []
    const userEvent = events.find((item) => item.type === 'user/message') as
      | {
          readonly data?: {
            readonly content?: readonly { readonly type?: string; readonly text?: string }[]
          }
        }
      | undefined
    expect(userEvent?.data?.content?.map((part) => part.text ?? '')).toContain(
      'run the helper work',
    )
    const assistantEvent = events.find((item) => item.type === 'assistant/message')
    expect(assistantEvent).toBeDefined()
    expect(JSON.stringify(assistantEvent?.data)).toContain('OK')
    expect(events.some((item) => item.type === 'turn/end')).toBe(true)
    expect(pair.runtime1.boardState().tasks['board-task-1']).toMatchObject({
      status: 'running',
      assignment: { workerId: 'n2', attemptId: 'attempt-board-1' },
    })
    const status = (await statusTool.execute({ taskId: 'board-task-1' }, exec)) as Record<
      string,
      unknown
    >
    expect(status).toMatchObject({
      ok: true,
      role: 'lead',
      tasks: [
        expect.objectContaining({
          id: 'board-task-1',
          assignment: expect.objectContaining({
            workerId: 'n2',
            attemptId: 'attempt-board-1',
          }),
        }),
      ],
    })
    expect(pair.runtime2.workers.get('n2')).toBeDefined()
    expect(pair.runtime1.workers.get('n2')).toBeDefined()
  })

  it('keeps ordinary remote sessions working without leader or quorum while board tools are refused', async () => {
    const root = tempDir()
    const pskPath = join(root, 'psk.bin')
    writeFileSync(pskPath, randomBytes(32))
    const [port1, port2, port3] = await Promise.all([freeTcpPort(), freeTcpPort(), freeTcpPort()])
    const [ctx1, ctx2, ctx3] = [new Context(), new Context(), new Context()]
    contexts.push(ctx1, ctx2, ctx3)
    const services1 = makeNodeServices('profile-1', 'n1')
    const services2 = makeNodeServices('profile-2', 'n2')
    const services3 = makeNodeServices('profile-3', 'n3')
    await mountSessionTools(ctx1, services1, join(root, 'session-tools-n1'))
    await mountSessionTools(ctx2, services2, join(root, 'session-tools-n2'))
    await mountSessionTools(ctx3, services3, join(root, 'session-tools-n3'))
    const common = {
      root,
      pskPath,
      hasOwnerUi: false,
      voters: ['n1', 'n3'],
      initialWorkers: ['n2'],
    } as const
    const runtime1 = runtimeFor(ctx1, services1, {
      ...common,
      nodeId: 'n1',
      role: 'voter',
      port: port1,
      peers: [
        { id: 'n2', port: port2 },
        { id: 'n3', port: port3 },
      ],
      profileId: 'profile-1',
      instanceId: 'instance-1',
      hasOwnerUi: true,
    })
    const runtime2 = runtimeFor(ctx2, services2, {
      ...common,
      nodeId: 'n2',
      role: 'worker',
      port: port2,
      peers: [
        { id: 'n1', port: port1 },
        { id: 'n3', port: port3 },
      ],
      profileId: 'profile-2',
      instanceId: 'instance-2',
    })
    const runtime3 = runtimeFor(ctx3, services3, {
      ...common,
      nodeId: 'n3',
      role: 'voter',
      port: port3,
      peers: [
        { id: 'n1', port: port1 },
        { id: 'n2', port: port2 },
      ],
      profileId: 'profile-3',
      instanceId: 'instance-3',
    })
    ctx1.provide('remoteRootSessionTransport', runtime1.remoteRootSessionTransport)
    ctx2.provide('remoteRootSessionTransport', runtime2.remoteRootSessionTransport)
    ctx3.provide('remoteRootSessionTransport', runtime3.remoteRootSessionTransport)
    await runtime1.start()
    await runtime2.start()
    await runtime3.start()
    const owner = ownerIdentity()
    await runtime1.cluster.configureCluster(LOCAL_OWNER_UI, {
      bootstrapOwner: { registration: owner.registration, localConfirmation: true },
    })
    await runtime2.cluster.configureCluster(LOCAL_OWNER_UI, {})
    await runtime3.cluster.configureCluster(LOCAL_OWNER_UI, {})
    await waitUntil(
      () =>
        runtime1.cluster.status().activeLeader &&
        runtime2.cluster.status().leaderId === 'n1' &&
        runtime3.cluster.status().leaderId === 'n1' &&
        runtime1.cluster.status().ownerConfigured &&
        runtime2.cluster.status().ownerConfigured &&
        runtime3.cluster.status().ownerConfigured,
    )
    const lease = runtime1.lead.leaseStatus()
    await runtime1.lead.bindLead(LOCAL_OWNER_UI, {
      sessionId: 'quorum-lead-session',
      proof: leadProof(owner, 'quorum-lead-session', lease, 'bind-before-quorum-loss'),
    })
    runtime1.registerTools(services1.tools as never)
    const tools = services1.registeredTools
    const createTool = tools.get('remote_agents_create_task')
    if (createTool?.execute === undefined) throw new Error('missing create task tool')
    const exec = {
      agent: { session: { id: 'quorum-lead-session' } },
      signal: new AbortController().signal,
    }
    const createdBefore = (await createTool.execute(
      { taskId: 'before-loss', title: 'Before loss', commandId: 'before-loss-create' },
      exec,
    )) as Record<string, unknown>
    expect(createdBefore).toMatchObject({ ok: true, taskId: 'before-loss' })
    await runtime3.stop()
    await waitUntil(() => {
      const status = runtime1.lead.leaseStatus()
      return status.active !== true || status.quorum !== true
    })
    const lostLease = runtime1.lead.leaseStatus()
    expect(lostLease.active && lostLease.quorum).toBe(false)

    const authority1 = ctx1.get('sessionSpawnAuthority') as RootSessionAuthorityPort
    const host1 = ctx1.get('sessionToolsHost') as RootSessionHostPort
    authority1.grant(grant('ordinary-no-quorum', { allowedNodeIds: ['local', 'n1', 'n2'] }))
    const spawned = (await host1.spawn('ordinary-no-quorum', {
      nodeId: 'n2',
      workspaceId: 'ws1',
      requestId: 'no-quorum-spawn-1',
    })) as Record<string, unknown>
    expect(spawned).toMatchObject({ outcome: 'accepted' })
    const sessionId = String(spawned.sessionId)
    expect(
      (
        await host1.prompt('ordinary-no-quorum', {
          nodeId: 'n2',
          sessionId,
          text: 'work without quorum',
          requestId: 'no-quorum-prompt-1',
        })
      ).outcome,
    ).toBe('accepted')
    expect(
      await host1.wait('ordinary-no-quorum', {
        nodeId: 'n2',
        sessionId,
        promptRequestId: 'no-quorum-prompt-1',
        timeoutMs: 1_500,
      }),
    ).toMatchObject({ reason: 'completed', answer: 'answer from n2' })

    const boardBefore = JSON.stringify(runtime1.boardState())
    const refusal = await createTool
      .execute({ taskId: 'after-loss', title: 'After loss', commandId: 'after-loss-create' }, exec)
      .then(
        () => undefined,
        (error: unknown) => error as { readonly code?: string },
      )
    expect(['no-quorum', 'no-active-lease']).toContain(refusal?.code)
    expect(JSON.stringify(runtime1.boardState())).toBe(boardBefore)
  })

  it('runs the combined real-entry lifecycle with Schedule grants, pending tool work, retargets, restart, and fresh occurrences', async () => {
    const pair = await startRealPluginPair()
    let host1 = pair.host1
    let host2 = pair.host2
    const ctx1 = host1.ctx
    const adapter1 = host1.adapter
    const observed: {
      readonly sessionId: string
      readonly texts: readonly string[]
      readonly kinds: readonly string[]
      readonly decisionKind: unknown
      readonly messageCount: number
    }[] = []
    ctx1.on('agent/pre-step', (async (
      payload: {
        readonly agent?: { readonly id?: string }
        readonly messages?: readonly {
          readonly source?: { readonly kind?: string }
          readonly content?: readonly { readonly type?: string; readonly text?: string }[]
        }[]
      },
      next: () => Promise<{
        readonly kind?: string
        readonly messages?: readonly unknown[]
      }>,
    ) => {
      const decision = await next()
      observed.push({
        sessionId: String(payload.agent?.id ?? ''),
        texts: (payload.messages ?? [])
          .flatMap((message) => message.content ?? [])
          .filter((block) => block.type === 'text' && typeof block.text === 'string')
          .map((block) => block.text as string),
        kinds: (payload.messages ?? []).map((message) => String(message.source?.kind ?? 'unknown')),
        decisionKind: decision.kind,
        messageCount: decision.messages?.length ?? 0,
      })
      return decision
    }) as never)
    const hold = registerHoldTool(ctx1)
    const { agent: attacker } = await ctx1.agents.create({
      sessionId: 'session-attacker' as SessionId,
      agentOptions: { provider: 'test', model: 'test' },
    })
    await host1.workspace.attachSession('session-attacker')
    adapter1.scriptFor('session-attacker', toolCallChunks('call-attacker-hold', 'test_hold', {}))
    attacker.followup(
      createUserMessage({
        content: [{ type: 'text', text: 'KEEP_BUSY' }],
        source: { kind: 'user' },
      }),
    )
    await hold.started
    await waitUntil(() => attacker.status === 'running')

    const expiresAt = Date.now() + 600_000
    const triageTask = await host1.schedule.create({
      title: 'Combined triage',
      prompt: 'TRIAGE_PROMPT',
      timing: { kind: 'every', every_seconds: 60 },
      target: { kind: 'new', create: { workspaceId: 'ws1' } },
    })
    const triagePin = derivePolicyPin(await host1.schedule.view({ id: triageTask.id }))
    if (triagePin === undefined) throw new Error('missing triage pin')
    const authorityBefore = ctx1.get('sessionSpawnAuthority') as AuthorityTestPort
    authorityBefore.setPolicy(
      policy(triageTask.id, triagePin, {
        allowedNodeIds: ['local', 'n1', 'n2'],
        allowedWorkspaceIds: ['ws1'],
        maxActiveChildren: 3,
        maxTotalSpawns: 4,
        maxSpawnsPerMinute: 3,
        remainingDepth: 0,
        expiresAt,
        grantTtlMs: 300_000,
      }),
    )
    adapter1.scriptNext(
      toolCallChunks('call-triage-local', 'root_sessions_spawn', {
        workspaceId: 'ws1',
        requestId: 'triage-local-1',
      }),
    )
    adapter1.scriptNext(
      toolCallChunks('call-triage-remote', 'root_sessions_spawn', {
        nodeId: 'n2',
        workspaceId: 'ws1',
        requestId: 'triage-remote-1',
      }),
    )
    await host1.schedule.run({ id: triageTask.id })
    await waitUntil(async () => {
      const view = await host1.schedule.view({ id: triageTask.id })
      const delivery = view.lastDelivery as { targetSessionId?: string } | undefined
      return (
        delivery?.targetSessionId !== undefined &&
        authorityBefore.getGrant(delivery.targetSessionId) !== undefined
      )
    })
    const triageView = await host1.schedule.view({ id: triageTask.id })
    const triageDelivery = triageView.lastDelivery as {
      readonly targetSessionId: string
      readonly messageId: string
    }
    const triageSession = triageDelivery.targetSessionId
    expect(authorityBefore.getGrant(triageSession)).toMatchObject({
      source: 'automation',
      taskId: triageTask.id,
    })
    const authority1 = authorityBefore
    await waitUntil(() => authority1.lineageChildren(triageSession).length === 2)
    const children = authority1.lineageChildren(triageSession)
    const localChild = children.find((child) => child.nodeId === 'local')
    const remoteChild = children.find((child) => child.nodeId === 'n2')
    expect(localChild).toBeDefined()
    expect(remoteChild).toBeDefined()
    if (localChild === undefined || remoteChild === undefined) throw new Error('missing children')
    expect(ctx1.agents.get(localChild.sessionId as SessionId)).toBeDefined()
    expect(host2.ctx.agents.get(remoteChild.sessionId as SessionId)).toBeDefined()
    expect(authority1.getGrant(localChild.sessionId)).toBeUndefined()
    expect(
      (host2.ctx.get('sessionSpawnAuthority') as AuthorityTestPort).getGrant(remoteChild.sessionId),
    ).toBeUndefined()
    await waitUntil(() => ctx1.agents.get(triageSession as SessionId)?.status === 'idle')

    const retargetTask = await host1.schedule.create({
      title: 'Combined retarget',
      prompt: 'RETARGET_PROMPT',
      timing: { kind: 'every', every_seconds: 60 },
      target: { kind: 'new', create: { workspaceId: 'ws1' } },
    })
    const retargetPin = derivePolicyPin(await host1.schedule.view({ id: retargetTask.id }))
    if (retargetPin === undefined) throw new Error('missing retarget pin')
    authority1.setPolicy(
      policy(retargetTask.id, retargetPin, {
        allowedNodeIds: ['local', 'n1', 'n2'],
        allowedWorkspaceIds: ['ws1'],
        maxActiveChildren: 3,
        maxTotalSpawns: 4,
        maxSpawnsPerMinute: 3,
        remainingDepth: 0,
        expiresAt,
        grantTtlMs: 60_000,
      }),
    )
    const retarget = await invokeScheduleEdit(host1.scheduleEdit, attacker, {
      id: retargetTask.id,
      action: 'update',
      target: 'this_session',
    })
    expect(retarget).not.toHaveProperty('code')
    expect(authority1.getPolicy(retargetTask.id)?.suspended).toBe(true)
    await host1.schedule.run({ id: retargetTask.id })
    await waitUntil(async () => {
      const view = await host1.schedule.view({ id: retargetTask.id })
      const delivery = view.lastDelivery as { targetSessionId?: string } | undefined
      return delivery?.targetSessionId === 'session-attacker'
    })
    const oldSessionDelivery = (await host1.schedule.view({ id: retargetTask.id }))
      .lastDelivery as {
      readonly targetSessionId: string
      readonly messageId: string
    }
    await sleep(20)
    expect(authority1.getGrant('session-attacker')).toBeUndefined()
    const restore = await invokeScheduleEdit(host1.scheduleEdit, attacker, {
      id: retargetTask.id,
      action: 'update',
      target: 'new',
    })
    expect(restore).not.toHaveProperty('code')
    expect((await host1.schedule.view({ id: retargetTask.id })).target).toMatchObject({
      kind: 'new',
      create: { workspaceId: 'ws1' },
    })
    expect(authority1.getPolicy(retargetTask.id)?.suspended).toBe(true)
    expect((await host1.schedule.view({ id: retargetTask.id })).lastDelivery).toMatchObject({
      targetSessionId: oldSessionDelivery.targetSessionId,
      messageId: oldSessionDelivery.messageId,
    })
    hold.release()
    await waitUntil(() => attacker.status === 'idle')
    await sleep(30)
    expect(authority1.getGrant('session-attacker')).toBeUndefined()

    const pinnedTask = await host1.schedule.create({
      title: 'Combined pinned',
      prompt: 'PINNED_PROMPT',
      timing: { kind: 'every', every_seconds: 60 },
      target: { kind: 'new_once', create: { workspaceId: 'ws1' } },
    })
    const pinnedPin = derivePolicyPin(await host1.schedule.view({ id: pinnedTask.id }))
    if (pinnedPin === undefined || pinnedPin.kind !== 'new_once') {
      throw new Error('missing new_once pin')
    }
    const pinnedId = pinnedPin.sessionId
    authority1.setPolicy(
      policy(pinnedTask.id, pinnedPin, {
        allowedNodeIds: ['local', 'n1', 'n2'],
        allowedWorkspaceIds: ['ws1'],
        maxActiveChildren: 3,
        maxTotalSpawns: 4,
        maxSpawnsPerMinute: 3,
        remainingDepth: 0,
        expiresAt,
        grantTtlMs: 60_000,
      }),
    )
    const { agent: pinned } = await ctx1.agents.create({
      sessionId: pinnedId as SessionId,
      agentOptions: { provider: 'test', model: 'test' },
    })
    await host1.workspace.attachSession(pinnedId)
    const releasePinnedRequest = adapter1.holdNext()
    pinned.followup(
      createUserMessage({
        content: [{ type: 'text', text: 'PINNED_BUSY' }],
        source: { kind: 'user' },
      }),
    )
    await waitUntil(() =>
      adapter1.requests.some((request) => String(request.sessionId) === pinnedId),
    )
    await host1.schedule.run({ id: pinnedTask.id })
    await waitUntil(async () => {
      const view = await host1.schedule.view({ id: pinnedTask.id })
      const delivery = view.lastDelivery as { targetSessionId?: string } | undefined
      return delivery?.targetSessionId === pinnedId
    })
    const oldPinnedDelivery = (await host1.schedule.view({ id: pinnedTask.id })).lastDelivery as {
      readonly targetSessionId: string
      readonly messageId: string
      readonly deliveredAt: string
    }
    expect(authority1.getGrant(pinnedId)).toBeUndefined()
    await sleep(30)
    authority1.suspendPolicy(pinnedTask.id, 'queued-delivery-check')
    authority1.approvePolicy(pinnedTask.id)
    releasePinnedRequest()
    await waitUntil(() => pinned.status === 'idle')
    await sleep(30)
    expect(authority1.getGrant(pinnedId)).toBeUndefined()
    expect(oldSessionDelivery).toMatchObject({ targetSessionId: 'session-attacker' })
    expect(oldPinnedDelivery.targetSessionId).toBe(pinnedId)
    expect(observed).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          sessionId: 'session-attacker',
          texts: expect.arrayContaining(['KEEP_BUSY']),
          decisionKind: 'enter',
        }),
        expect.objectContaining({
          sessionId: triageSession,
          kinds: expect.arrayContaining(['schedule']),
          texts: expect.arrayContaining([expect.stringContaining('TRIAGE_PROMPT')]),
          decisionKind: 'enter',
        }),
        expect.objectContaining({
          sessionId: 'session-attacker',
          kinds: expect.arrayContaining(['schedule']),
          decisionKind: 'enter',
        }),
      ]),
    )

    const restartExpiresAt = Date.now() + 180_000
    const sessionToolsHost1 = host1.ctx.get('sessionToolsHost') as RootSessionHostPort
    authority1.grant(
      grant('restart-owner-caller', {
        expiresAt: restartExpiresAt,
        maxActiveChildren: 2,
        maxTotalSpawns: 2,
        maxSpawnsPerMinute: 2,
        remainingDepth: 1,
        childPolicy: {
          operations: ['spawn'],
          allowedNodeIds: ['local', 'n1', 'n2'],
          allowedWorkspaceIds: ['ws1'],
          maxActiveChildren: 1,
          maxTotalSpawns: 1,
          maxSpawnsPerMinute: 1,
          remainingDepth: 0,
          expiresAt: restartExpiresAt - 30_000,
        },
      }),
    )
    const activeLocalChild = (await sessionToolsHost1.spawn('restart-owner-caller', {
      workspaceId: 'ws1',
      requestId: 'restart-local-child',
    })) as Record<string, unknown>
    const activeRemoteChild = (await sessionToolsHost1.spawn('restart-owner-caller', {
      nodeId: 'n2',
      workspaceId: 'ws1',
      requestId: 'restart-remote-child',
    })) as Record<string, unknown>
    expect(activeLocalChild).toMatchObject({ outcome: 'accepted' })
    expect(activeRemoteChild).toMatchObject({ outcome: 'accepted' })
    const localRestartChildId = String(activeLocalChild.sessionId)
    const remoteRestartChildId = String(activeRemoteChild.sessionId)
    const oldAuthority2 = host2.ctx.get('sessionSpawnAuthority') as AuthorityTestPort
    expect(authority1.getGrant('restart-owner-caller')).toMatchObject({
      source: 'owner',
    })
    expect(authority1.getGrant(localRestartChildId)).toMatchObject({ source: 'child' })
    expect(oldAuthority2.getGrant(remoteRestartChildId)).toMatchObject({ source: 'child' })
    expect(authority1.getGrant(triageSession)).toMatchObject({
      source: 'automation',
      taskId: triageTask.id,
    })
    expect(authority1.getPolicy(triageTask.id)?.suspended).toBe(false)
    expect(authority1.getPolicy(retargetTask.id)?.suspended).toBe(true)
    expect(authority1.getPolicy(pinnedTask.id)?.suspended).toBe(false)

    const oldCtx1 = ctx1
    const oldCtx2 = host2.ctx
    const [restartedHost1, restartedHost2] = await restartRealHosts(host1, host2)
    host1 = restartedHost1
    host2 = restartedHost2
    expect(host1.ctx).not.toBe(oldCtx1)
    expect(host2.ctx).not.toBe(oldCtx2)
    const restoredObserved: { readonly sessionId: string; readonly kinds: readonly string[] }[] = []
    host1.ctx.on('agent/pre-step', (async (
      payload: {
        readonly agent?: { readonly id?: string }
        readonly messages?: readonly { readonly source?: { readonly kind?: string } }[]
      },
      next: () => Promise<unknown>,
    ) => {
      const decision = await next()
      restoredObserved.push({
        sessionId: String(payload.agent?.id ?? ''),
        kinds: (payload.messages ?? []).map((message) => String(message.source?.kind ?? 'unknown')),
      })
      return decision
    }) as never)
    const reloadedAuthority = host1.ctx.get('sessionSpawnAuthority') as AuthorityTestPort
    expect(reloadedAuthority).not.toBe(authority1)
    expect(host1.ctx.agents.get(pinnedId as SessionId)).toBeUndefined()
    expect(reloadedAuthority.getGrant('restart-owner-caller')).toBeUndefined()
    expect(reloadedAuthority.getGrant(localRestartChildId)).toBeUndefined()
    expect(reloadedAuthority.getGrant(triageSession)).toBeUndefined()
    expect(reloadedAuthority.getGrant(pinnedId)).toBeUndefined()
    expect(reloadedAuthority.getPolicy(triageTask.id)?.suspended).toBe(true)
    expect(reloadedAuthority.getPolicy(retargetTask.id)?.suspended).toBe(true)
    expect(reloadedAuthority.getPolicy(pinnedTask.id)?.suspended).toBe(true)
    const reloadedAuthority2 = host2.ctx.get('sessionSpawnAuthority') as AuthorityTestPort
    expect(reloadedAuthority2).not.toBe(oldAuthority2)
    expect(reloadedAuthority2.getGrant(remoteRestartChildId)).toBeUndefined()

    reloadedAuthority.approvePolicy(retargetTask.id)
    reloadedAuthority.approvePolicy(pinnedTask.id)
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(Date.now() + 61_000)
    await host1.schedule.run({ id: retargetTask.id })
    await waitUntil(async () => {
      const view = await host1.schedule.view({ id: retargetTask.id })
      const delivery = view.lastDelivery as { targetSessionId?: string } | undefined
      const sessionId = delivery?.targetSessionId
      return (
        sessionId !== undefined &&
        sessionId !== triageSession &&
        reloadedAuthority.getGrant(sessionId) !== undefined
      )
    })
    await host1.schedule.run({ id: pinnedTask.id })
    await waitUntil(async () => {
      const view = await host1.schedule.view({ id: pinnedTask.id })
      const delivery = view.lastDelivery as
        | { messageId?: string; targetSessionId?: string }
        | undefined
      return (
        delivery?.targetSessionId === pinnedId &&
        delivery.messageId !== oldPinnedDelivery.messageId &&
        reloadedAuthority.getGrant(pinnedId) !== undefined
      )
    })
    const freshView = await host1.schedule.view({ id: retargetTask.id })
    const freshSession = (freshView.lastDelivery as { targetSessionId: string }).targetSessionId
    expect(freshSession).not.toBe(triageSession)
    expect(freshSession).not.toBe('session-attacker')
    expect(reloadedAuthority.getGrant(freshSession)).toMatchObject({
      source: 'automation',
      taskId: retargetTask.id,
    })
    expect(reloadedAuthority.getGrant(pinnedId)).toMatchObject({
      source: 'automation',
      taskId: pinnedTask.id,
    })
    const resumedPinned = host1.ctx.agents.get(pinnedId as SessionId)
    expect(resumedPinned).toBeDefined()
    expect(
      resumedPinned?.session
        .snapshotEvents()
        .some(
          (event) =>
            event.type === 'user/message' && JSON.stringify(event.data).includes('PINNED_BUSY'),
        ),
    ).toBe(true)
    expect(restoredObserved).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          sessionId: pinnedId,
          kinds: expect.arrayContaining(['schedule']),
        }),
      ]),
    )
    const freshHost = host1.ctx.get('sessionToolsHost') as RootSessionHostPort
    const freshWorker = await freshHost.spawn(freshSession, {
      workspaceId: 'ws1',
      requestId: 'fresh-triage-worker-1',
    })
    expect(freshWorker).toMatchObject({ outcome: 'accepted' })
    vi.useRealTimers()
  })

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
